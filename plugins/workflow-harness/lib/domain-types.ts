import { z } from "zod";
import { FindingSeveritySchema, type FindingSeverity } from "./condition.ts";
import { ArtifactKindSchema, CapabilityProfileIdSchema, NodeIdSchema, PresetIdSchema } from "./ids.ts";

/** Typed domain payloads shared by the kernel, the store, and the host. */
export const WorkspaceModeSchema = z.enum(["repo_tree_readonly", "worktree", "scoped_inplace", "shared_checkout"]);
export type WorkspaceMode = z.infer<typeof WorkspaceModeSchema>;

export const GateTierSchema = z.enum(["fast", "milestone", "holdout"]);
export type GateTier = z.infer<typeof GateTierSchema>;

export const RunStatusSchema = z.enum(["draft", "awaiting_graph_approval", "queued", "running", "paused", "awaiting_human", "blocked", "failed", "succeeded", "cancelled", "rolled_back"]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const NodeExecStatusSchema = z.enum(["pending", "ready", "running", "passed", "failed", "skipped", "awaiting_human", "stale", "cancelled"]);
export type NodeExecStatus = z.infer<typeof NodeExecStatusSchema>;

export const WorktreeStateSchema = z.enum(["creating", "active", "kept", "merged", "cleaned"]);
export type WorktreeState = z.infer<typeof WorktreeStateSchema>;

export const ArtifactStatusSchema = z.enum(["open", "waived", "closed", "pinned"]);
export type ArtifactStatus = z.infer<typeof ArtifactStatusSchema>;

export const HumanGateKindSchema = z.enum(["approve_graph", "approval", "clarification", "p0_waiver", "dispute", "delivery_signoff", "input_form"]);
export type HumanGateKind = z.infer<typeof HumanGateKindSchema>;

export const PresetScopeSchema = z.enum(["builtin", "global", "project_external", "project_repo", "dynamic"]);
export type PresetScope = z.infer<typeof PresetScopeSchema>;

export const WritablePresetScopeSchema = z.enum(["global", "project_external", "project_repo"]);
export type WritablePresetScope = z.infer<typeof WritablePresetScopeSchema>;

export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/u, "expected a lowercase sha256 hex digest");
export const GitObjectIdSchema = z.string().regex(/^[0-9a-f]{7,64}$/u, "expected a git object id");
export const GitRefSchema = z.string().trim().min(1).max(200)
  .regex(/^[A-Za-z0-9._/~^@-]+$/u, "expected a safe git ref or commit")
  .refine((ref) => !ref.startsWith("-") && !ref.includes(".."), "unsafe git ref");
export const RepoScopePatternSchema = z.string().trim().min(1).max(512);
export const EpochMsSchema = z.number().int().nonnegative();

export const TreeFingerprintSchema = z.strictObject({
  algorithm: z.literal("sha256"), statusDigest: Sha256HexSchema, ignoredDigest: Sha256HexSchema,
  untrackedDigest: Sha256HexSchema, gitMetaDigest: Sha256HexSchema,
  externalSpecDigest: Sha256HexSchema.optional(),
  entryCount: z.number().int().nonnegative(), capturedAt: EpochMsSchema,
});
export type TreeFingerprint = z.infer<typeof TreeFingerprintSchema>;

/** Which part of a tree fingerprint moved between two captures. */
export type FingerprintDriftField = "status" | "untracked" | "gitMeta" | "externalSpec" | "ignored" | "entryCount";
/**
 * Compare two captures. Ignored content is excluded by default: a background
 * dev server writing a `.gitignore`d database or cache is not a tree mutation
 * for a read-only agent or a gate ledger (#P0-1). Pass `includeIgnored` when the
 * comparison really is about ignored bytes.
 */
export function diffTreeFingerprints(
  before: TreeFingerprint, after: TreeFingerprint,
  options: { readonly includeIgnored?: boolean } = {},
): readonly FingerprintDriftField[] {
  const drift: FingerprintDriftField[] = [];
  if (before.statusDigest !== after.statusDigest) drift.push("status");
  if (before.untrackedDigest !== after.untrackedDigest) drift.push("untracked");
  if (before.gitMetaDigest !== after.gitMetaDigest) drift.push("gitMeta");
  if (before.externalSpecDigest !== after.externalSpecDigest) drift.push("externalSpec");
  if (options.includeIgnored === true) {
    if (before.ignoredDigest !== after.ignoredDigest) drift.push("ignored");
    if (before.entryCount !== after.entryCount) drift.push("entryCount");
  }
  return drift;
}

export const GitMetaSnapshotSchema = z.strictObject({
  configDigest: Sha256HexSchema, hooksDigest: Sha256HexSchema,
  infoDigest: Sha256HexSchema, attributesDigest: Sha256HexSchema, capturedAt: EpochMsSchema,
});
export type GitMetaSnapshot = z.infer<typeof GitMetaSnapshotSchema>;

export const CheckLedgerEntrySchema = z.strictObject({
  checkKey: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u, "check key"),
  kind: z.enum(["fast", "milestone", "holdout", "probe"]),
  command: z.string().min(1).max(1000), commandSetHash: Sha256HexSchema,
  treeFingerprint: TreeFingerprintSchema, exitCode: z.number().int(),
  durationMs: z.number().int().nonnegative(), timedOut: z.boolean(),
  outputDigest: Sha256HexSchema.optional(), executedAt: EpochMsSchema,
});
export type CheckLedgerEntry = z.infer<typeof CheckLedgerEntrySchema>;

export const FindingPayloadSchema = z.strictObject({
  findingKey: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,127}$/u, "finding key"),
  chainKey: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,127}$/u, "finding chain key").optional(),
  severity: FindingSeveritySchema, status: z.enum(["open", "waived", "closed"]),
  title: z.string().trim().min(1).max(240), detail: z.string().trim().min(1).max(8000),
  file: z.string().min(1).max(1024).optional(), line: z.number().int().min(1).optional(),
  proof: z.string().max(8000).optional(),
});
export type FindingPayload = z.infer<typeof FindingPayloadSchema>;

export const ReviewClosureSchema = z.strictObject({
  findingKey: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,127}$/u, "finding key"),
  proof: z.string().trim().min(8).max(8000),
});

export const ReviewVerdictOutputSchema = z.strictObject({
  verdict: z.enum(["pass", "fail"]), summary: z.string().trim().min(1).max(4000),
  findings: z.array(FindingPayloadSchema).max(256), closures: z.array(ReviewClosureSchema).max(256),
});
export type ReviewVerdictOutput = z.infer<typeof ReviewVerdictOutputSchema>;

export const WavePlanSliceSchema = z.strictObject({
  sliceKey: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/u, "slice key"),
  title: z.string().trim().min(1).max(160),
  dependsOn: z.array(z.string().min(1).max(64)).max(24),
  workspaceMode: z.enum(["scoped_inplace", "worktree"]),
  profile: CapabilityProfileIdSchema,
  skills: z.array(z.string().trim().min(1).max(200)).max(32).optional(),
  allowedScope: z.array(RepoScopePatternSchema).max(64),
  verifyCommands: z.array(z.string().trim().min(1).max(1000)).max(16),
  instructions: z.string().trim().max(8000).optional(),
}).superRefine((slice, context) => {
  if (slice.workspaceMode === "scoped_inplace" && slice.allowedScope.length === 0) {
    context.addIssue({ code: "custom", path: ["allowedScope"], message: "scoped_inplace slices need a static, non-empty allowedScope" });
  }
});
export type WavePlanSlice = z.infer<typeof WavePlanSliceSchema>;

export const WavePlanSchema = z.strictObject({
  planKey: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "plan key"),
  summary: z.string().trim().min(1).max(4000),
  slices: z.array(WavePlanSliceSchema).min(1).max(24),
}).superRefine((plan, context) => {
  const keys = new Set<string>();
  for (const [index, slice] of plan.slices.entries()) {
    if (keys.has(slice.sliceKey)) {
      context.addIssue({ code: "custom", path: ["slices", index, "sliceKey"], message: `duplicate sliceKey ${JSON.stringify(slice.sliceKey)}` });
    }
    keys.add(slice.sliceKey);
  }
  for (const [index, slice] of plan.slices.entries()) {
    for (const dependency of slice.dependsOn) {
      if (dependency === slice.sliceKey) {
        context.addIssue({ code: "custom", path: ["slices", index, "dependsOn"], message: "a slice may not depend on itself" });
      } else if (!keys.has(dependency)) {
        context.addIssue({ code: "custom", path: ["slices", index, "dependsOn"], message: `unknown dependency ${JSON.stringify(dependency)}` });
      }
    }
  }
});
export type WavePlan = z.infer<typeof WavePlanSchema>;

export const ReplacementSliceSchema = z.strictObject({
  sliceKey: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/u, "slice key"),
  title: z.string().trim().min(1).max(160),
  workspaceMode: z.enum(["scoped_inplace", "worktree"]).optional(),
  allowedScope: z.array(RepoScopePatternSchema).min(1).max(64),
  profile: CapabilityProfileIdSchema,
  skills: z.array(z.string().trim().min(1).max(200)).max(32).optional(),
  verifyCommands: z.array(z.string().trim().min(1).max(1000)).min(1).max(16),
});

export const SliceReplanSchema = z.strictObject({
  sliceKey: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/u, "slice key"),
  reason: z.string().trim().min(1).max(4000),
  replacements: z.array(ReplacementSliceSchema).min(2).max(3),
});
export type SliceReplan = z.infer<typeof SliceReplanSchema>;

export const ReasoningLevelSchema = z.enum(["none", "low", "medium", "high", "xhigh", "max"]);
export const ModelCandidateSchema = z.strictObject({
  providerId: z.string().trim().min(1).max(120), model: z.string().trim().min(1).max(200),
  reasoningLevel: ReasoningLevelSchema.optional(),
});
export type ModelCandidate = z.infer<typeof ModelCandidateSchema>;

export const CapabilityProfileSchema = z.strictObject({
  id: CapabilityProfileIdSchema, label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional(),
  modelCascade: z.array(ModelCandidateSchema).min(1).max(12),
  skills: z.array(z.string().trim().min(1).max(200)).max(32),
  quotaPoolKey: z.string().trim().min(1).max(120).optional(),
  maxConcurrency: z.number().int().min(1).max(32).optional(),
});
export type CapabilityProfile = z.infer<typeof CapabilityProfileSchema>;

export const PresetNodeSummarySchema = z.strictObject({
  id: NodeIdSchema, label: z.string().trim().min(1).max(160), description: z.string().trim().max(500).optional(),
  kind: z.enum(["agent", "fanout", "host_exec", "human_gate", "router"]),
  profile: CapabilityProfileIdSchema.nullable(), workspaceMode: WorkspaceModeSchema.nullable(),
  skillCount: z.number().int().nonnegative(), skills: z.array(z.string().trim().min(1).max(200)).max(32),
});
export type PresetNodeSummary = z.infer<typeof PresetNodeSummarySchema>;

export const PresetSummarySchema = z.strictObject({
  id: PresetIdSchema, title: z.string().trim().min(1).max(160), description: z.string().trim().max(2000).optional(),
  scope: PresetScopeSchema, nodeCount: z.number().int().nonnegative(),
  nodes: z.array(PresetNodeSummarySchema).max(64),
});
export type PresetSummary = z.infer<typeof PresetSummarySchema>;

export const ArtifactSummarySchema = z.strictObject({
  artifactId: z.string().min(1).max(120), runId: z.string().min(1).max(120),
  nodeExecId: z.string().min(1).max(120).optional(), kind: ArtifactKindSchema,
  artifactKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u),
  status: ArtifactStatusSchema, createdAt: EpochMsSchema, updatedAt: EpochMsSchema,
});
export type ArtifactSummary = z.infer<typeof ArtifactSummarySchema>;

export const RELAXATION_WARNING_FIELDS = ["maxTotalNodes", "maxFanoutWidth", "maxLoopVisits", "maxCostUsd", "maxActiveDurationMin", "protectedGlobs", "uiOnlyGateKinds", "gates"] as const;
export const RelaxationWarningSchema = z.strictObject({
  field: z.enum(RELAXATION_WARNING_FIELDS), applied: z.boolean(),
  requested: z.string().max(2000), effective: z.string().max(2000), message: z.string().min(1).max(2000),
});
export type RelaxationWarning = z.infer<typeof RelaxationWarningSchema>;
export type FindingSeverityRank = Readonly<Record<FindingSeverity, number>>;
