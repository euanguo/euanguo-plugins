import type {
  BlockingSeverity, GateTier, PackWorkspaceMode, PhaseKind, WritableScope,
} from "../lib/domain-types.ts";
import {
  ROUTING_SKILL_MAX_BYTES, PlaybookSpecSchema, compilePlaybookToRoutingSkill,
  type PlaybookPhase, type PlaybookSpec,
} from "../lib/playbook.ts";
import type { GlobalPolicy } from "../lib/policy-schema.ts";
import { SkillPackSpecSchema, type SkillPackSpec } from "../lib/skill-pack.ts";
import type { PlaybookSummaryView, SkillPackSummaryView } from "./use-workflow-data.ts";

/** Pure Studio draft helpers, phase reordering, validation, and live routing skill preview. */

export interface PhaseDraft {
  readonly id: string;
  readonly title: string;
  readonly kind: PhaseKind;
  readonly description: string;
  readonly skillPackId: string;
  readonly optional: boolean;
  readonly guidance: string;
  readonly exitHint: string;
  readonly requireGateTier: GateTier | "";
  readonly reviewSeatsCsv: string;
  readonly reviewProfile: string;
  readonly reviewMinSeverity: BlockingSeverity;
  readonly reviewHeterogeneity: "prefer" | "require" | "none";
  readonly requireZeroBlockingFindings: boolean;
  readonly requireHumanSignoff: boolean;
  readonly allowMultiCommit: boolean;
}

export interface PlaybookDraft {
  readonly id: string;
  readonly title: string;
  readonly scope: WritableScope;
  readonly description: string;
  readonly routingRules: string;
  readonly phases: readonly PhaseDraft[];
}

export interface SkillPackDraft {
  readonly id: string;
  readonly title: string;
  readonly scope: WritableScope;
  readonly description: string;
  readonly profile: string;
  readonly workspaceMode: PackWorkspaceMode;
  readonly skills: readonly string[];
  readonly instructions: string;
}

export type StudioFilterKind = "all" | "playbook" | "pack";

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function parseSeatsCsv(csv: string): string[] {
  return [...new Set(csv.split(/[,，\n]/u).map((s) => s.trim()).filter(Boolean))].slice(0, 6);
}

export function createEmptyPhaseDraft(index: number): PhaseDraft {
  return {
    id: `step_${index}`,
    title: `阶段 ${index}`,
    kind: index === 1 ? "think" : "build",
    description: "",
    skillPackId: "",
    optional: false,
    guidance: "明确目标与验收条件，完成改动后运行对应门禁。",
    exitHint: "",
    requireGateTier: "",
    reviewSeatsCsv: "",
    reviewProfile: "",
    reviewMinSeverity: "P1",
    reviewHeterogeneity: "prefer",
    requireZeroBlockingFindings: false,
    requireHumanSignoff: false,
    allowMultiCommit: false,
  };
}

export function createEmptyPlaybookDraft(scope: WritableScope = "global"): PlaybookDraft {
  return {
    id: "custom-playbook",
    title: "自定义路由工作流",
    scope,
    description: "",
    routingRules: "按任务复杂度灵活跳过可选阶段；改代码后先跑 wh_gate 再发起异构盲审。",
    phases: [createEmptyPhaseDraft(1)],
  };
}

export function createEmptySkillPackDraft(scope: WritableScope = "global", defaultProfile = "builder_fast"): SkillPackDraft {
  return {
    id: "custom-pack",
    title: "自定义单节点技能包",
    scope,
    description: "",
    profile: defaultProfile,
    workspaceMode: "repo_tree_readonly",
    skills: [],
    instructions: "遵循目标仓库约定，给出可验证的证据与最小可执行结论。",
  };
}

export function draftFromPlaybook(spec: PlaybookSpec, scope: WritableScope): PlaybookDraft {
  return {
    id: spec.id,
    title: spec.title,
    scope,
    description: spec.description ?? "",
    routingRules: spec.routingRules,
    phases: spec.phases.map((p) => ({
      id: p.id,
      title: p.title,
      kind: p.kind,
      description: p.description ?? "",
      skillPackId: p.skillPackId ?? "",
      optional: p.optional === true,
      guidance: p.guidance,
      exitHint: p.exitHint ?? "",
      requireGateTier: p.requireGateTier ?? "",
      reviewSeatsCsv: p.reviewPreset ? p.reviewPreset.seats.join(", ") : "",
      reviewProfile: p.reviewPreset?.profile ?? "",
      reviewMinSeverity: p.reviewPreset?.minBlockingSeverity ?? "P1",
      reviewHeterogeneity: p.reviewPreset?.heterogeneity ?? "prefer",
      requireZeroBlockingFindings: p.requireZeroBlockingFindings === true,
      requireHumanSignoff: p.requireHumanSignoff === true,
      allowMultiCommit: p.allowMultiCommit === true,
    })),
  };
}

export function draftFromSkillPack(spec: SkillPackSpec, scope: WritableScope): SkillPackDraft {
  return {
    id: spec.id,
    title: spec.title,
    scope,
    description: spec.description ?? "",
    profile: spec.profile,
    workspaceMode: spec.workspaceMode,
    skills: [...spec.skills],
    instructions: spec.instructions,
  };
}

export function movePhase(phases: readonly PhaseDraft[], index: number, delta: -1 | 1): readonly PhaseDraft[] {
  const target = index + delta;
  if (index < 0 || index >= phases.length || target < 0 || target >= phases.length) return phases;
  const next = [...phases];
  const current = next[index];
  const swapped = next[target];
  if (!current || !swapped) return phases;
  next[index] = swapped;
  next[target] = current;
  return next;
}

export function removePhase(phases: readonly PhaseDraft[], index: number): readonly PhaseDraft[] {
  if (phases.length <= 1) return phases;
  return phases.filter((_, i) => i !== index);
}

export function buildPlaybookSpecCandidate(draft: PlaybookDraft): PlaybookSpec {
  const phases: PlaybookPhase[] = draft.phases.map((p) => {
    const seats = parseSeatsCsv(p.reviewSeatsCsv);
    return {
      id: p.id.trim() || "phase",
      title: p.title.trim() || "未命名阶段",
      kind: p.kind,
      ...(p.description.trim() ? { description: p.description.trim() } : {}),
      ...(p.skillPackId.trim() ? { skillPackId: p.skillPackId.trim() } : {}),
      ...(p.optional ? { optional: true } : {}),
      guidance: p.guidance.trim() || " ",
      ...(p.exitHint.trim() ? { exitHint: p.exitHint.trim() } : {}),
      ...(p.requireGateTier ? { requireGateTier: p.requireGateTier } : {}),
      ...(seats.length > 0 ? {
        reviewPreset: {
          seats,
          ...(p.reviewProfile.trim() ? { profile: p.reviewProfile.trim() } : {}),
          minBlockingSeverity: p.reviewMinSeverity,
          heterogeneity: p.reviewHeterogeneity,
        },
      } : {}),
      ...(p.requireZeroBlockingFindings ? { requireZeroBlockingFindings: true } : {}),
      ...(p.requireHumanSignoff ? { requireHumanSignoff: true } : {}),
      ...(p.allowMultiCommit ? { allowMultiCommit: true } : {}),
    };
  });
  return {
    schemaVersion: 2,
    id: draft.id.trim() || "playbook",
    title: draft.title.trim() || "未命名路由",
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    routingRules: draft.routingRules.trim() || " ",
    phases,
  };
}

export function validatePlaybookDraft(draft: PlaybookDraft): { spec: PlaybookSpec | null; error: string | null } {
  const candidate = buildPlaybookSpecCandidate(draft);
  const parsed = PlaybookSpecSchema.safeParse(candidate);
  if (parsed.success) return { spec: parsed.data, error: null };
  const issue = parsed.error.issues[0];
  return { spec: null, error: `${issue?.path.join(".") || "playbook"}: ${issue?.message ?? "格式错误"}` };
}

export function validateSkillPackDraft(draft: SkillPackDraft): { spec: SkillPackSpec | null; error: string | null } {
  const candidate = {
    schemaVersion: 2 as const,
    id: draft.id.trim(),
    title: draft.title.trim(),
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    profile: draft.profile.trim(),
    workspaceMode: draft.workspaceMode,
    skills: [...draft.skills],
    instructions: draft.instructions.trim(),
  };
  const parsed = SkillPackSpecSchema.safeParse(candidate);
  if (parsed.success) return { spec: parsed.data, error: null };
  const issue = parsed.error.issues[0];
  return { spec: null, error: `${issue?.path.join(".") || "skill_pack"}: ${issue?.message ?? "格式错误"}` };
}

export function compileLiveRoutingSkill(
  draft: PlaybookDraft,
  packs: readonly Pick<SkillPackSummaryView, "id" | "title" | "skills">[],
  policy: Pick<GlobalPolicy, "uiOnlyLocks" | "gates">,
): { readonly markdown: string; readonly bytes: number; readonly maxBytes: number; readonly overBudget: boolean } {
  const candidate = buildPlaybookSpecCandidate(draft);
  const markdown = compilePlaybookToRoutingSkill(candidate, { packs, policy, mode: "full" });
  const bytes = utf8ByteLength(markdown);
  return { markdown, bytes, maxBytes: ROUTING_SKILL_MAX_BYTES, overBudget: bytes > ROUTING_SKILL_MAX_BYTES };
}

export function filterStudioCatalog(
  playbooks: readonly PlaybookSummaryView[],
  packs: readonly SkillPackSummaryView[],
  query: string,
  filter: StudioFilterKind,
): { readonly playbooks: readonly PlaybookSummaryView[]; readonly packs: readonly SkillPackSummaryView[] } {
  const needle = query.trim().toLowerCase();
  const match = (fields: readonly (string | undefined)[]) =>
    !needle || fields.some((f) => f?.toLowerCase().includes(needle) ?? false);
  return {
    playbooks: filter === "pack" ? [] : playbooks.filter((p) => match([p.id, p.title, p.description, ...p.phaseIds])),
    packs: filter === "playbook" ? [] : packs.filter((p) => match([p.id, p.title, p.description, p.profile, ...p.skills])),
  };
}

export function writableScopeOf(scope: string): WritableScope {
  return scope === "project_repo" || scope === "project_external" ? scope : "global";
}
