import { z } from "zod";
import {
  DebtIdSchema,
  GitCommitShaSchema,
  ScenarioIdSchema,
  SessionIdSchema,
  Sha256HexSchema,
} from "./ids.ts";

/** Strictly three-state acceptance verdict: silent SKIP is impossible. */
export const ACCEPTANCE_VERDICTS = ["PASS", "FAIL", "BLOCKED"] as const;
export const AcceptanceVerdictSchema = z.enum(ACCEPTANCE_VERDICTS);
export type AcceptanceVerdict = z.infer<typeof AcceptanceVerdictSchema>;

export const AUDIT_STATUSES = [
  "verified",
  "verified_with_debt",
  "gate_failed",
  "stale_gate",
  "stale_scenario",
  "unverified_commit",
  "open_blocking_findings",
  "protected_violation",
] as const;
export const AuditStatusSchema = z.enum(AUDIT_STATUSES);
export type AuditStatus = z.infer<typeof AuditStatusSchema>;

export const FINDING_SEVERITIES = ["P0", "P1", "P2", "P3"] as const;
export const FindingSeveritySchema = z.enum(FINDING_SEVERITIES);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

export const MIN_BLOCKING_SEVERITIES = ["P0", "P1", "P2"] as const;
export const MinBlockingSeveritySchema = z.enum(MIN_BLOCKING_SEVERITIES);
export type MinBlockingSeverity = z.infer<typeof MinBlockingSeveritySchema>;

export const ArtifactFingerprintSchema = z.strictObject({
  headSha: GitCommitShaSchema.nullable(),
  treeSha: GitCommitShaSchema.nullable(),
  statusDigest: Sha256HexSchema,
  untrackedDigest: Sha256HexSchema,
  ignoredDigest: Sha256HexSchema,
  gitMetaDigest: Sha256HexSchema,
  dirty: z.boolean(),
  /** True Git tree SHA of tracked + non-ignored untracked working-tree bytes (Option 2A). */
  worktreeTreeSha: GitCommitShaSchema.nullable().optional(),
  /** Deterministic SHA-256 of dirty submodule state under `diff.ignoreSubmodules=none`. */
  submoduleDigest: Sha256HexSchema.optional(),
});
export type ArtifactFingerprint = z.infer<typeof ArtifactFingerprintSchema>;

/** Canonical digest of an empty submodule-state record list (`hashCanonicalJson([])`). */
export const EMPTY_SUBMODULE_DIGEST =
  "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";

/**
 * Canonical tree content anchor: excludes headSha, branch, ignoredDigest, gitMetaDigest and dirty.
 * Content-addressed `(worktreeTreeSha, submoduleDigest)` is byte-equal across dirty tree → commit.
 * Legacy/synthetic fingerprints fall back to `(treeSha, statusDigest, untrackedDigest)`.
 */
export const CanonicalTreeContentAnchorSchema = z.union([
  z.strictObject({
    worktreeTreeSha: GitCommitShaSchema.nullable(),
    submoduleDigest: Sha256HexSchema,
  }),
  z.strictObject({
    treeSha: GitCommitShaSchema.nullable(),
    statusDigest: Sha256HexSchema,
    untrackedDigest: Sha256HexSchema,
  }),
]);
export type CanonicalTreeContentAnchor = z.infer<typeof CanonicalTreeContentAnchorSchema>;

/** Fingerprint fields required to derive the canonical tree content anchor. */
export type CanonicalTreeAnchorSource = Pick<
  ArtifactFingerprint,
  "treeSha" | "statusDigest" | "untrackedDigest"
> &
  Partial<Pick<ArtifactFingerprint, "worktreeTreeSha" | "submoduleDigest">>;

export function extractCanonicalTreeAnchor(
  fp: CanonicalTreeAnchorSource,
): CanonicalTreeContentAnchor {
  if (fp.worktreeTreeSha !== undefined) {
    return CanonicalTreeContentAnchorSchema.parse({
      worktreeTreeSha: fp.worktreeTreeSha,
      submoduleDigest: fp.submoduleDigest ?? EMPTY_SUBMODULE_DIGEST,
    });
  }
  return CanonicalTreeContentAnchorSchema.parse({
    treeSha: fp.treeSha,
    statusDigest: fp.statusDigest,
    untrackedDigest: fp.untrackedDigest,
  });
}

export const BENCHMARK_DIRECTIONS = ["lower", "higher"] as const;
export const BenchmarkDirectionSchema = z.enum(BENCHMARK_DIRECTIONS);
export type BenchmarkDirection = z.infer<typeof BenchmarkDirectionSchema>;

export const BenchmarkRequirementSchema = z.strictObject({
  metric: z.string().trim().min(1).max(120),
  direction: BenchmarkDirectionSchema,
  minSamples: z.number().int().min(1).max(10_000),
  maxSpreadPct: z.number().finite().nonnegative().max(1000).optional(),
  allowUnchanged: z.boolean().optional(),
});
export type BenchmarkRequirement = z.infer<typeof BenchmarkRequirementSchema>;

export const BENCHMARK_STATUSES = ["faster", "slower", "unchanged", "inconclusive"] as const;
export const BenchmarkStatusSchema = z.enum(BENCHMARK_STATUSES);
export type BenchmarkStatus = z.infer<typeof BenchmarkStatusSchema>;

export const AcceptBenchmarkReportSchema = z.strictObject({
  status: BenchmarkStatusSchema,
  samples: z.number().int().nonnegative().max(1_000_000),
  medianMs: z.number().finite().nonnegative(),
  spreadPct: z.number().finite().nonnegative().max(100_000).optional(),
  limiter: z.string().trim().min(1).max(200).optional(),
  metric: z.string().trim().min(1).max(120).optional(),
  direction: BenchmarkDirectionSchema.optional(),
});
export type AcceptBenchmarkReport = z.infer<typeof AcceptBenchmarkReportSchema>;

export const AcceptanceScenarioSchema = z.strictObject({
  scenarioId: ScenarioIdSchema,
  sessionId: SessionIdSchema,
  repoPath: z.string().trim().min(1).max(4096),
  title: z.string().trim().min(1).max(240),
  expectedProducer: z.string().trim().min(1).max(120),
  requiredChecks: z.array(z.string().trim().min(1).max(120)).min(1).max(64),
  seam: z.string().trim().min(1).max(120).optional(),
  catches: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  misses: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  benchmarkRequirement: BenchmarkRequirementSchema.optional(),
  verdict: AcceptanceVerdictSchema,
  lastReceiptDigest: Sha256HexSchema.nullable(),
  updatedAt: z.number().int().nonnegative(),
});
export type AcceptanceScenario = z.infer<typeof AcceptanceScenarioSchema>;

export const ReceiptSignatureSchema = z.strictObject({
  keyId: z.string().trim().min(1).max(120),
  value: z.string().trim().min(1).max(4096),
});
export type ReceiptSignature = z.infer<typeof ReceiptSignatureSchema>;

export const ExternalEvidenceReceiptSchema = z.strictObject({
  scenarioId: ScenarioIdSchema,
  producer: z.string().trim().min(1).max(120),
  candidateSha: GitCommitShaSchema,
  treeFingerprintDigest: Sha256HexSchema,
  artifactDigest: Sha256HexSchema,
  controlPassed: z.boolean(),
  checks: z.record(z.string().trim().min(1).max(120), z.boolean()),
  durationMs: z.number().int().nonnegative(),
  logPath: z.string().trim().min(1).max(4096).optional(),
  benchmark: AcceptBenchmarkReportSchema.optional(),
  signature: ReceiptSignatureSchema.optional(),
});
export type ExternalEvidenceReceipt = z.infer<typeof ExternalEvidenceReceiptSchema>;

export const DEBT_KINDS = ["deferred_review", "deferred_gate", "deferred_scenario"] as const;
export const DebtKindSchema = z.enum(DEBT_KINDS);
export type DebtKind = z.infer<typeof DebtKindSchema>;

/** Cross-session debt indexed by `(repoPath, targetBranch)` to block merge wash-laundering. */
export const DebtRecordSchema = z.strictObject({
  debtId: DebtIdSchema,
  repoPath: z.string().trim().min(1).max(4096),
  targetBranch: z.string().trim().min(1).max(200),
  originSessionId: SessionIdSchema,
  kind: DebtKindSchema,
  scopeRef: z.string().trim().min(1).max(256),
  reason: z.string().trim().min(8).max(2000),
  createdAt: z.number().int().nonnegative(),
  resolvedBy: z.string().trim().min(1).max(256).nullable(),
  resolvedAt: z.number().int().nonnegative().nullable(),
});
export type DebtRecord = z.infer<typeof DebtRecordSchema>;

export const SessionStatusSchema = z.enum(["active", "paused", "completed", "abandoned"]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const SessionRecordSchema = z.strictObject({
  sessionId: SessionIdSchema,
  repoPath: z.string().trim().min(1).max(4096),
  targetBranch: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(240),
  status: SessionStatusSchema,
  baseSha: GitCommitShaSchema.nullable(),
  checkpointSha: GitCommitShaSchema.nullable(),
  /** Last guarded wave boundary (init base, main-branch commit, or worktree merge). */
  waveBaseSha: GitCommitShaSchema.nullable().optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type SessionRecord = z.infer<typeof SessionRecordSchema>;
