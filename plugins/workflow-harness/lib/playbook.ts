import { z } from "zod";
import {
  BlockingSeveritySchema, GateTierSchema, PhaseKindSchema, TierScopeSchema,
  type TierScope,
} from "./domain-types.ts";
import { PhaseIdSchema, PlaybookIdSchema, SkillPackIdSchema } from "./ids.ts";
import type { GlobalPolicy } from "./policy-schema.ts";
import type { SkillPackSpec } from "./skill-pack.ts";

/** Isomorphic Routing Skill (soft Playbook) and mention wire codecs. */

export const PlaybookReviewPresetSchema = z.strictObject({
  seats: z.array(z.string().trim().min(1).max(64)).min(1).max(6),
  profile: z.string().trim().min(1).max(48).optional(),
  minBlockingSeverity: BlockingSeveritySchema.optional(),
  heterogeneity: z.enum(["prefer", "require", "none"]).optional(),
});
export type PlaybookReviewPreset = z.infer<typeof PlaybookReviewPresetSchema>;

export const PlaybookPhaseSchema = z.strictObject({
  id: PhaseIdSchema,
  title: z.string().trim().min(1).max(160),
  kind: PhaseKindSchema,
  description: z.string().trim().max(1000).optional(),
  skillPackId: SkillPackIdSchema.optional(),
  optional: z.boolean().optional(),
  guidance: z.string().trim().min(1).max(4000),
  exitHint: z.string().trim().max(500).optional(),
  requireGateTier: GateTierSchema.optional(),
  reviewPreset: PlaybookReviewPresetSchema.optional(),
  requireZeroBlockingFindings: z.boolean().optional(),
  requireHumanSignoff: z.boolean().optional(),
  allowMultiCommit: z.boolean().optional(),
});
export type PlaybookPhase = z.infer<typeof PlaybookPhaseSchema>;

export const PlaybookSpecSchema = z.strictObject({
  schemaVersion: z.literal(2),
  id: PlaybookIdSchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).optional(),
  routingRules: z.string().trim().min(1).max(4000),
  phases: z.array(PlaybookPhaseSchema).min(1).max(12),
}).superRefine((playbook, ctx) => {
  const seen = new Set<string>();
  for (const [index, phase] of playbook.phases.entries()) {
    if (seen.has(phase.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["phases", index, "id"],
        message: `duplicate phase id ${JSON.stringify(phase.id)}`,
      });
    }
    seen.add(phase.id);
  }
});
export type PlaybookSpec = z.infer<typeof PlaybookSpecSchema>;

export const PlaybookSummarySchema = z.strictObject({
  id: PlaybookIdSchema,
  title: z.string().min(1).max(160),
  description: z.string().max(2000).optional(),
  scope: TierScopeSchema,
  phaseCount: z.number().int().min(1).max(12),
  phaseIds: z.array(PhaseIdSchema).max(12),
  overriddenScopes: z.array(TierScopeSchema).max(4),
});
export type PlaybookSummary = z.infer<typeof PlaybookSummarySchema>;

export interface RoutingSkillContext {
  readonly packs: readonly Pick<SkillPackSpec, "id" | "title" | "skills">[];
  readonly policy: Pick<GlobalPolicy, "uiOnlyLocks" | "gates">;
  readonly phaseId?: string;
  readonly mode?: "full" | "single_phase" | "resume_from";
}

export const ROUTING_SKILL_MAX_BYTES = 1400;

function byteLen(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function clipLine(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/**
 * Compile a Playbook into a crisp `< 1.4 KB` Routing Skill Markdown block
 * pointing the strong parent model to its phase map and 4 primitive tools.
 */
export function compilePlaybookToRoutingSkill(
  playbook: PlaybookSpec,
  ctx: RoutingSkillContext,
): string {
  const mode = ctx.mode ?? "full";
  const startIdx = ctx.phaseId ? playbook.phases.findIndex((phase) => phase.id === ctx.phaseId) : -1;
  const activePhases = mode === "single_phase" && startIdx >= 0
    ? [playbook.phases[startIdx]!]
    : mode === "resume_from" && startIdx >= 0
      ? playbook.phases.slice(startIdx)
      : playbook.phases;
  const packMap = new Map(ctx.packs.map((pack) => [pack.id, pack]));

  const phaseLines = activePhases.map((phase) => {
    const reqs: string[] = [];
    if (phase.skillPackId) reqs.push(packMap.has(phase.skillPackId) ? `pack:${phase.skillPackId}` : `pack:${phase.skillPackId}(?)`);
    if (phase.requireGateTier) reqs.push(`gate:${phase.requireGateTier}`);
    if (phase.reviewPreset) reqs.push(`review:${phase.reviewPreset.seats.length}seats`);
    if (phase.requireZeroBlockingFindings) reqs.push("0-blocking");
    if (phase.requireHumanSignoff) reqs.push("ui-signoff");
    if (phase.optional) reqs.push("opt");
    return `- ${phase.id}[${phase.kind}]${reqs.length ? ` (${reqs.join(",")})` : ""}: ${clipLine(phase.title, 42)}`;
  });

  const uiLocks = ctx.policy.uiOnlyLocks.join(",") || "none";
  const header = `# Playbook: ${clipLine(playbook.title, 48)} (${playbook.id}, ${mode})`;
  const tools = "Tools: wh_session | wh_gate | wh_review | wh_workspace";
  const recover = 'Recovery: after /compact or restart, call wh_session(action="status") first.';
  const locks = `UI-only locks: ${uiLocks}. Never push.`;
  const rules = `Rules: ${clipLine(playbook.routingRules, 220)}`;
  const startHint = mode === "single_phase" && activePhases[0]
    ? `Start: wh_session(action="start", playbookId="${playbook.id}", phaseId="${activePhases[0].id}")`
    : mode === "resume_from" && activePhases[0]
      ? `Start: wh_session(action="start", playbookId="${playbook.id}", phaseId="${activePhases[0].id}")`
      : `Start: wh_session(action="start", playbookId="${playbook.id}")`;

  let lines = [header, tools, startHint, recover, locks, rules, "Phases:", ...phaseLines];
  let out = lines.join("\n");
  if (byteLen(out) <= ROUTING_SKILL_MAX_BYTES) return out;

  lines = [header, tools, startHint, recover, locks, `Rules: ${clipLine(playbook.routingRules, 96)}`, "Phases:", ...phaseLines];
  out = lines.join("\n");
  if (byteLen(out) <= ROUTING_SKILL_MAX_BYTES) return out;

  while (byteLen(out) > ROUTING_SKILL_MAX_BYTES && out.length > 64) {
    out = `${out.slice(0, out.length - 32)}…`;
  }
  return out;
}

/** Composer `@` mention wire codecs: `playbook:<scope>:<id>[@<projectKey>]`, `phase:<scope>:<playbookId>:<phaseId>:<single|resume>[@<projectKey>]`, `pack:<scope>:<id>[@<projectKey>]`. */
export type WorkflowMentionRef =
  | { readonly kind: "playbook"; readonly scope: TierScope; readonly id: string; readonly projectKey?: string }
  | { readonly kind: "phase"; readonly scope: TierScope; readonly playbookId: string; readonly phaseId: string; readonly mode: "single" | "resume"; readonly projectKey?: string }
  | { readonly kind: "pack"; readonly scope: TierScope; readonly id: string; readonly projectKey?: string };

const SAFE_SCOPE = /^(?:builtin|global|project_external|project_repo)$/u;
const SAFE_PLAYBOOK_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const SAFE_ITEM_ID = /^[a-z][a-z0-9_-]{0,47}$/u;
const SAFE_PROJECT_KEY = /^[a-zA-Z0-9._-]{1,128}$/u;

export function encodeWorkflowMentionId(ref: WorkflowMentionRef): string {
  const suffix = (ref.scope === "project_external" || ref.scope === "project_repo") &&
    ref.projectKey && SAFE_PROJECT_KEY.test(ref.projectKey)
    ? `@${ref.projectKey}`
    : "";
  if (ref.kind === "playbook") return `playbook:${ref.scope}:${ref.id}${suffix}`;
  if (ref.kind === "pack") return `pack:${ref.scope}:${ref.id}${suffix}`;
  return `phase:${ref.scope}:${ref.playbookId}:${ref.phaseId}:${ref.mode}${suffix}`;
}

export function parseWorkflowMentionId(raw: string): WorkflowMentionRef | null {
  const trimmed = raw.trim();
  const atIndex = trimmed.indexOf("@");
  const base = atIndex === -1 ? trimmed : trimmed.slice(0, atIndex);
  const projectKey = atIndex === -1 ? undefined : trimmed.slice(atIndex + 1);
  if (projectKey !== undefined && !SAFE_PROJECT_KEY.test(projectKey)) return null;
  const parts = base.split(":");
  const kind = parts[0];
  const scope = parts[1];
  if (!scope || !SAFE_SCOPE.test(scope)) return null;
  const projectPart = projectKey ? { projectKey } : {};
  if (kind === "playbook" && parts.length === 3 && parts[2] && SAFE_PLAYBOOK_ID.test(parts[2])) {
    return { kind: "playbook", scope: scope as TierScope, id: parts[2], ...projectPart };
  }
  if (kind === "pack" && parts.length === 3 && parts[2] && SAFE_ITEM_ID.test(parts[2])) {
    return { kind: "pack", scope: scope as TierScope, id: parts[2], ...projectPart };
  }
  if (
    kind === "phase" &&
    parts.length === 5 &&
    parts[2] && SAFE_PLAYBOOK_ID.test(parts[2]) &&
    parts[3] && SAFE_ITEM_ID.test(parts[3]) &&
    (parts[4] === "single" || parts[4] === "resume")
  ) {
    return {
      kind: "phase",
      scope: scope as TierScope,
      playbookId: parts[2],
      phaseId: parts[3],
      mode: parts[4],
      ...projectPart,
    };
  }
  return null;
}
