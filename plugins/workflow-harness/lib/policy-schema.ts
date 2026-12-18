import { z } from "zod";
import {
  GateTierSchema,
  HumanGateKindSchema,
  RelaxationWarningSchema,
  type RelaxationWarning,
} from "./domain-types.ts";

/**
 * Policy shapes and the monotonic global -> project merge.
 *
 * Caps tighten by default. A project may loosen one only behind an explicit
 * `allowRelaxation` unlock, and every attempted or applied loosening is
 * recorded so the UI can show it in red.
 */

export const PolicyCommandListSchema = z
  .array(z.string().trim().min(1).max(1000))
  .min(1)
  .max(32);

export const GateCommandsSchema = z.strictObject({
  fast: PolicyCommandListSchema.optional(),
  milestone: PolicyCommandListSchema.optional(),
  holdout: PolicyCommandListSchema.optional(),
});

export type GateCommands = z.infer<typeof GateCommandsSchema>;

export const GlobalPolicySchema = z.strictObject({
  maxTotalNodes: z.number().int().min(1).max(256),
  maxFanoutWidth: z.number().int().min(1).max(32),
  maxLoopVisits: z.number().int().min(1).max(100),
  maxCostUsd: z.number().nonnegative().max(1_000_000),
  maxActiveDurationMin: z.number().int().min(1).max(100_000),
  protectedGlobs: z.array(z.string().trim().min(1).max(512)).max(256),
  uiOnlyGateKinds: z.array(HumanGateKindSchema).max(16),
  gates: GateCommandsSchema,
});

export type GlobalPolicy = z.infer<typeof GlobalPolicySchema>;

/** A project overlay may mention any subset; absent means "inherit". */
export const ProjectPolicySchema = z.strictObject({
  maxTotalNodes: z.number().int().min(1).max(256).optional(),
  maxFanoutWidth: z.number().int().min(1).max(32).optional(),
  maxLoopVisits: z.number().int().min(1).max(100).optional(),
  maxCostUsd: z.number().nonnegative().max(1_000_000).optional(),
  maxActiveDurationMin: z.number().int().min(1).max(100_000).optional(),
  protectedGlobs: z.array(z.string().trim().min(1).max(512)).max(256).optional(),
  uiOnlyGateKinds: z.array(HumanGateKindSchema).max(16).optional(),
  gates: GateCommandsSchema.optional(),
  /** Explicit, visibly flagged unlock: project values may loosen global caps. */
  allowRelaxation: z.boolean().optional(),
});

export type ProjectPolicy = z.infer<typeof ProjectPolicySchema>;

export const EffectivePolicySchema = GlobalPolicySchema.extend({
  relaxationWarnings: z.array(RelaxationWarningSchema).max(32),
});

export type EffectivePolicy = z.infer<typeof EffectivePolicySchema>;

export const DEFAULT_GLOBAL_POLICY: GlobalPolicy = GlobalPolicySchema.parse({
  maxTotalNodes: 48,
  maxFanoutWidth: 6,
  maxLoopVisits: 5,
  maxCostUsd: 25,
  maxActiveDurationMin: 240,
  protectedGlobs: ["package-lock.json", "pnpm-lock.yaml", ".git/**"],
  uiOnlyGateKinds: ["approve_graph", "delivery_signoff", "p0_waiver"],
  gates: {},
});

export const DEFAULT_PROJECT_POLICY: ProjectPolicy = {};

/** Leaf agents may never mount these: they would recurse into orchestration. */
export const CLASS_B_ORCHESTRATOR_SKILLS = [
  "interrogate",
  "arena",
  "swarm",
  "poteto-mode",
  "figure-it-out",
] as const;

export type ClassBOrchestratorSkill =
  (typeof CLASS_B_ORCHESTRATOR_SKILLS)[number];

/** `arena`, `plugin:arena`, `plugin/arena`, and `poteto_mode` all match. */
export function isClassBOrchestratorSkill(skill: string): boolean {
  const tail = skill.trim().toLowerCase().split(/[:/]/u).pop() ?? "";
  const normalized = tail.replace(/_/gu, "-");
  return (CLASS_B_ORCHESTRATOR_SKILLS as readonly string[]).includes(normalized);
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function copyGateCommands(gates: GateCommands): GateCommands {
  const copy: GateCommands = {};
  if (gates.fast) copy.fast = [...gates.fast];
  if (gates.milestone) copy.milestone = [...gates.milestone];
  if (gates.holdout) copy.holdout = [...gates.holdout];
  return copy;
}

const NUMERIC_CAP_KEYS = [
  "maxTotalNodes",
  "maxFanoutWidth",
  "maxLoopVisits",
  "maxCostUsd",
  "maxActiveDurationMin",
] as const;

type NumericCapKey = (typeof NUMERIC_CAP_KEYS)[number];

function relaxationWarning(
  field: RelaxationWarning["field"],
  applied: boolean,
  requested: unknown,
  effective: unknown,
): RelaxationWarning {
  return {
    field,
    applied,
    requested: String(requested),
    effective: String(effective),
    message: applied
      ? `project policy loosened ${field} with an explicit allowRelaxation unlock`
      : `project policy attempted to loosen ${field}; the global value was kept`,
  };
}

/**
 * Merge a project overlay into the global policy.
 *
 * The default is monotonic tightening: lower caps, extra protected globs, extra
 * `ui_only` gate kinds, and unioned gate commands. A project may only loosen a
 * cap when it sets `allowRelaxation: true`, and every such move is recorded in
 * `relaxationWarnings` so the UI can show it in red.
 */
export function mergePoliciesMonotonic(
  globalPolicy: GlobalPolicy,
  projectPolicy: ProjectPolicy | null = null,
): EffectivePolicy {
  const warnings: RelaxationWarning[] = [];
  const effective: GlobalPolicy = {
    maxTotalNodes: globalPolicy.maxTotalNodes,
    maxFanoutWidth: globalPolicy.maxFanoutWidth,
    maxLoopVisits: globalPolicy.maxLoopVisits,
    maxCostUsd: globalPolicy.maxCostUsd,
    maxActiveDurationMin: globalPolicy.maxActiveDurationMin,
    protectedGlobs: [...globalPolicy.protectedGlobs],
    uiOnlyGateKinds: [...globalPolicy.uiOnlyGateKinds],
    gates: copyGateCommands(globalPolicy.gates),
  };

  if (!projectPolicy) {
    return { ...effective, relaxationWarnings: warnings };
  }

  const allowRelaxation = projectPolicy.allowRelaxation === true;

  const caps = effective as unknown as Record<NumericCapKey, number>;
  for (const key of NUMERIC_CAP_KEYS) {
    const requested = projectPolicy[key];
    if (requested === undefined) continue;
    const current = caps[key];
    if (requested <= current) {
      caps[key] = requested;
      continue;
    }
    if (allowRelaxation) {
      caps[key] = requested;
      warnings.push(relaxationWarning(key, true, requested, current));
    } else {
      warnings.push(relaxationWarning(key, false, requested, current));
    }
  }

  if (projectPolicy.protectedGlobs) {
    const requested = dedupeStrings(projectPolicy.protectedGlobs);
    const missing = effective.protectedGlobs.filter(
      (glob) => !requested.includes(glob),
    );
    if (allowRelaxation && missing.length > 0) {
      effective.protectedGlobs = requested;
      warnings.push(
        relaxationWarning(
          "protectedGlobs",
          true,
          requested.length,
          missing.length,
        ),
      );
    } else {
      effective.protectedGlobs = dedupeStrings([
        ...effective.protectedGlobs,
        ...requested,
      ]);
    }
  }

  if (projectPolicy.uiOnlyGateKinds) {
    const requested = dedupeStrings(projectPolicy.uiOnlyGateKinds);
    const missing = effective.uiOnlyGateKinds.filter(
      (kind) => !requested.includes(kind),
    );
    if (allowRelaxation && missing.length > 0) {
      effective.uiOnlyGateKinds = requested as GlobalPolicy["uiOnlyGateKinds"];
      warnings.push(
        relaxationWarning("uiOnlyGateKinds", true, requested.length, missing.length),
      );
    } else {
      effective.uiOnlyGateKinds = dedupeStrings([
        ...effective.uiOnlyGateKinds,
        ...requested,
      ]) as GlobalPolicy["uiOnlyGateKinds"];
    }
  }

  for (const tier of GateTierSchema.options) {
    const globalCommands = globalPolicy.gates[tier];
    const requested = projectPolicy.gates?.[tier];
    if (!requested) {
      if (globalCommands) effective.gates[tier] = [...globalCommands];
      continue;
    }
    if (allowRelaxation) {
      effective.gates[tier] = [...requested];
      if (globalCommands) {
        warnings.push(relaxationWarning("gates", true, tier, tier));
      }
    } else {
      effective.gates[tier] = dedupeStrings([
        ...(globalCommands ?? []),
        ...requested,
      ]);
    }
  }

  return { ...effective, relaxationWarnings: warnings };
}

