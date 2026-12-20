import { z } from "zod";
import {
  GATE_TIERS, RelaxationWarningSchema, UiOnlyLockKindSchema,
  type RelaxationWarning, type UiOnlyLockKind,
} from "./domain-types.ts";
/** Global / Project monotonic policy schemas and merge rule. */
export const WORKSPACE_ROOT_MODES = ["repo_sibling", "cache", "custom"] as const;
export const WorkspaceRootModeSchema = z.enum(WORKSPACE_ROOT_MODES);
export type WorkspaceRootMode = z.infer<typeof WorkspaceRootModeSchema>;
export const DEFAULT_WORKSPACE_SIBLING_DIR = ".wh-workspaces";
export const WorkspaceSiblingDirNameSchema = z.string().trim().min(1).max(64)
  .regex(/^[A-Za-z0-9._-]+$/u, "safe directory name")
  .refine((v) => v !== "." && v !== ".." && v !== ".git", "reserved directory name");
export const WorkspaceCustomRootSchema = z.string().trim().min(1).max(4096);
export const PolicyCommandListSchema = z.array(z.string().trim().min(1).max(1000)).min(1).max(32);
export const GateCommandsSchema = z.strictObject({
  fast: PolicyCommandListSchema.optional(),
  milestone: PolicyCommandListSchema.optional(),
  holdout: PolicyCommandListSchema.optional(),
});
export type GateCommands = z.infer<typeof GateCommandsSchema>;
export const GlobalPolicySchema = z.strictObject({
  gates: GateCommandsSchema,
  protectedGlobs: z.array(z.string().trim().min(1).max(512)).max(256),
  uiOnlyLocks: z.array(UiOnlyLockKindSchema).max(8),
  maxReviewSeats: z.number().int().min(1).max(16),
  maxOpenWorktrees: z.number().int().min(1).max(32),
  maxActiveDurationMin: z.number().int().min(1).max(100_000),
  gateReuseMaxAgeMin: z.number().int().min(0).max(1440).default(60),
  blockTestDeletion: z.boolean().default(false),
  workspaceRootMode: WorkspaceRootModeSchema.default("repo_sibling"),
  workspaceSiblingDirName: WorkspaceSiblingDirNameSchema.default(DEFAULT_WORKSPACE_SIBLING_DIR),
  workspaceCustomRoot: WorkspaceCustomRootSchema.nullable().default(null),
});
export type GlobalPolicy = z.infer<typeof GlobalPolicySchema>;
export const ProjectPolicySchema = z.strictObject({
  gates: GateCommandsSchema.optional(),
  protectedGlobs: z.array(z.string().trim().min(1).max(512)).max(256).optional(),
  uiOnlyLocks: z.array(UiOnlyLockKindSchema).max(8).optional(),
  maxReviewSeats: z.number().int().min(1).max(16).optional(),
  maxOpenWorktrees: z.number().int().min(1).max(32).optional(),
  maxActiveDurationMin: z.number().int().min(1).max(100_000).optional(),
  gateReuseMaxAgeMin: z.number().int().min(0).max(1440).optional(),
  blockTestDeletion: z.boolean().optional(),
  workspaceRootMode: WorkspaceRootModeSchema.optional(),
  workspaceSiblingDirName: WorkspaceSiblingDirNameSchema.optional(),
  workspaceCustomRoot: WorkspaceCustomRootSchema.nullable().optional(),
  allowRelaxation: z.boolean().optional(),
});
export type ProjectPolicy = z.infer<typeof ProjectPolicySchema>;
export const EffectivePolicySchema = GlobalPolicySchema.extend({
  relaxationWarnings: z.array(RelaxationWarningSchema).max(32),
});
export type EffectivePolicy = z.infer<typeof EffectivePolicySchema>;
/** By default ONLY `p0_waiver` and `policy_relaxation` are UI-locked; `delivery_signoff` is opt-in. */
export const DEFAULT_GLOBAL_POLICY: GlobalPolicy = GlobalPolicySchema.parse({
  gates: {},
  protectedGlobs: ["package-lock.json", "pnpm-lock.yaml", ".git/**"],
  uiOnlyLocks: ["p0_waiver", "policy_relaxation"],
  maxReviewSeats: 6, maxOpenWorktrees: 6, maxActiveDurationMin: 240,
  gateReuseMaxAgeMin: 60, blockTestDeletion: false,
  workspaceRootMode: "repo_sibling", workspaceSiblingDirName: DEFAULT_WORKSPACE_SIBLING_DIR, workspaceCustomRoot: null,
});
export const DEFAULT_PROJECT_POLICY: ProjectPolicy = {};
export function workspaceRootConfigOf(policy: Pick<GlobalPolicy, "workspaceRootMode" | "workspaceSiblingDirName" | "workspaceCustomRoot">) {
  return {
    mode: policy.workspaceRootMode,
    siblingDirName: policy.workspaceSiblingDirName,
    ...(policy.workspaceCustomRoot ? { customRoot: policy.workspaceCustomRoot } : {}),
  };
}
const dedupe = <T extends string>(values: readonly T[]): T[] => [...new Set(values)];
const copyGates = (gates: GateCommands): GateCommands => ({
  ...(gates.fast ? { fast: [...gates.fast] } : {}),
  ...(gates.milestone ? { milestone: [...gates.milestone] } : {}),
  ...(gates.holdout ? { holdout: [...gates.holdout] } : {}),
});
function warning(field: RelaxationWarning["field"], applied: boolean, requested: unknown, effective: unknown): RelaxationWarning {
  return {
    field, applied, requested: String(requested), effective: String(effective),
    message: applied ? `project policy loosened ${field} with explicit allowRelaxation` : `project policy attempted to loosen ${field}; global floor was kept`,
  };
}
const CAP_KEYS = ["maxReviewSeats", "maxOpenWorktrees", "maxActiveDurationMin", "gateReuseMaxAgeMin"] as const;
export function mergePoliciesMonotonic(globalPolicy: GlobalPolicy, projectPolicy: ProjectPolicy | null = null): EffectivePolicy {
  const warnings: RelaxationWarning[] = [];
  const effective: GlobalPolicy = {
    gates: copyGates(globalPolicy.gates), protectedGlobs: [...globalPolicy.protectedGlobs], uiOnlyLocks: [...globalPolicy.uiOnlyLocks],
    maxReviewSeats: globalPolicy.maxReviewSeats, maxOpenWorktrees: globalPolicy.maxOpenWorktrees,
    maxActiveDurationMin: globalPolicy.maxActiveDurationMin, gateReuseMaxAgeMin: globalPolicy.gateReuseMaxAgeMin,
    blockTestDeletion: globalPolicy.blockTestDeletion, workspaceRootMode: globalPolicy.workspaceRootMode,
    workspaceSiblingDirName: globalPolicy.workspaceSiblingDirName, workspaceCustomRoot: globalPolicy.workspaceCustomRoot,
  };
  if (!projectPolicy) return { ...effective, relaxationWarnings: warnings };
  const allow = projectPolicy.allowRelaxation === true;
  for (const key of CAP_KEYS) {
    const requested = projectPolicy[key];
    if (requested === undefined) continue;
    const current = effective[key];
    if (requested <= current) effective[key] = requested;
    else if (allow) { effective[key] = requested; warnings.push(warning(key, true, requested, current)); }
    else warnings.push(warning(key, false, requested, current));
  }
  if (projectPolicy.blockTestDeletion !== undefined && projectPolicy.blockTestDeletion !== effective.blockTestDeletion) {
    if (projectPolicy.blockTestDeletion) effective.blockTestDeletion = true;
    else if (allow) { effective.blockTestDeletion = false; warnings.push(warning("blockTestDeletion", true, projectPolicy.blockTestDeletion, true)); }
    else warnings.push(warning("blockTestDeletion", false, projectPolicy.blockTestDeletion, true));
  }
  if (projectPolicy.protectedGlobs) {
    const requested = dedupe(projectPolicy.protectedGlobs);
    const missing = effective.protectedGlobs.filter((g) => !requested.includes(g));
    if (allow && missing.length > 0) { effective.protectedGlobs = requested; warnings.push(warning("protectedGlobs", true, requested.length, missing.length)); }
    else effective.protectedGlobs = dedupe([...effective.protectedGlobs, ...requested]);
  }
  if (projectPolicy.uiOnlyLocks) {
    const requested = dedupe(projectPolicy.uiOnlyLocks);
    const missing = effective.uiOnlyLocks.filter((k) => !requested.includes(k));
    if (allow && missing.length > 0) { effective.uiOnlyLocks = requested as UiOnlyLockKind[]; warnings.push(warning("uiOnlyLocks", true, requested.length, missing.length)); }
    else effective.uiOnlyLocks = dedupe([...effective.uiOnlyLocks, ...requested]) as UiOnlyLockKind[];
  }
  for (const tier of GATE_TIERS) {
    const base = globalPolicy.gates[tier];
    const overlay = projectPolicy.gates?.[tier];
    if (!overlay) { if (base) effective.gates[tier] = [...base]; continue; }
    if (allow) { effective.gates[tier] = [...overlay]; if (base) warnings.push(warning("gates", true, tier, tier)); }
    else effective.gates[tier] = dedupe([...(base ?? []), ...overlay]);
  }
  if (projectPolicy.workspaceRootMode !== undefined) effective.workspaceRootMode = projectPolicy.workspaceRootMode;
  if (projectPolicy.workspaceSiblingDirName !== undefined) effective.workspaceSiblingDirName = projectPolicy.workspaceSiblingDirName;
  if (projectPolicy.workspaceCustomRoot !== undefined) effective.workspaceCustomRoot = projectPolicy.workspaceCustomRoot;
  return { ...effective, relaxationWarnings: warnings };
}
