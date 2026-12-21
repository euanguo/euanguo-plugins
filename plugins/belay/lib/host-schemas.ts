import { z } from "zod";
import {
  AcceptBenchmarkReportSchema,
  ArtifactFingerprintSchema,
  BelayConfigSchema,
  BelayProducerConfigSchema,
  DiffFileSummarySchema,
  DiffModeSchema,
  GateCommandResultSchema,
  GateLedgerIdSchema,
  GateStatusSchema,
  GateTierSchema,
  GitCommitShaSchema,
  GitRefSchema,
  HostJobProgressSchema,
  ResolvedSkillBundleSchema,
  Sha256HexSchema,
  SkillFrontmatterSchema,
  VerifyTreeInvariantInputSchema,
  VerifyTreeInvariantResultSchema,
} from "../belay-core/domain/index.ts";

export interface HostMethodContract {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly experimental_description?: string;
  readonly experimental_retryable?: boolean;
}

export const RepoPathSchema = z.string().trim().min(1).max(4096);
export const RelativePathSchema = z.string().trim().min(1).max(4096);
export const WorktreePathSchema = z.string().trim().min(1).max(4096);
export const JobIdSchema = z.string().trim().min(1).max(128);
export const OutputTailSchema = z.string().max(200_000);
export const EpochMsSchema = z.number().int().nonnegative();

export const HostJobCommandSchema = z.union([
  z.string().trim().min(1).max(1000),
  z.array(z.string().min(1).max(1000)).min(1).max(64),
]);

export const inspectWorkspaceInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  diffBaseRef: GitRefSchema.optional(),
  baseBranch: z.string().trim().min(1).max(200).optional(),
});

export const inspectWorkspaceOutputSchema = z.strictObject({
  path: RepoPathSchema,
  exists: z.boolean(),
  isGitRepo: z.boolean(),
  repositoryRoot: z.string().nullable(),
  commonDir: z.string().nullable(),
  branch: z.string().nullable(),
  headSha: GitCommitShaSchema.nullable(),
  remoteUrl: z.string().nullable(),
  dirtyPaths: z.array(RelativePathSchema).max(10_000),
  hasUnmergedPaths: z.boolean(),
  resolvedDiffBaseSha: GitCommitShaSchema.nullable().optional(),
});

export const captureFingerprintInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  excludeIgnoredPaths: z.array(RelativePathSchema).max(256).optional(),
});

export const captureScopedFileHashesInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  relPaths: z.array(RelativePathSchema).min(1).max(4096),
});

export const captureScopedFileHashesOutputSchema = z.strictObject({
  hashes: z.record(RelativePathSchema, z.string().nullable()),
  digest: Sha256HexSchema,
});

export const loadTrustedConfigInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  baseRef: GitRefSchema.nullable().optional(),
});

export const loadTrustedConfigOutputSchema = z.strictObject({
  config: BelayConfigSchema,
  dirty: z.boolean(),
});

export const evaluateAntiGoodhartInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  baseRef: GitRefSchema.nullable().optional(),
  config: BelayConfigSchema.optional(),
  scopeGlobs: z.array(z.string().trim().min(1).max(256)).max(64).optional(),
  strictLangs: z.boolean().optional(),
});

export const listSkillsInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  presetDirs: z.array(RelativePathSchema).max(32).optional(),
  includeGlobal: z.boolean().optional(),
});

export const listedSkillSummarySchema = z.strictObject({
  name: z.string().trim().min(1).max(64),
  rootDir: z.string().trim().min(1).max(4096),
  entryPath: z.string().trim().min(1).max(4096),
  frontmatter: SkillFrontmatterSchema,
  source: ResolvedSkillBundleSchema.shape.source,
});

export const listSkillsOutputSchema = z.strictObject({
  skills: z.array(listedSkillSummarySchema).max(1_000),
});

export const resolveSkillBundlesInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  names: z.array(z.string().trim().min(1).max(64)).max(256),
  presetDirs: z.array(RelativePathSchema).max(32).optional(),
});

export const resolveSkillBundlesOutputSchema = z.strictObject({
  bundles: z.array(ResolvedSkillBundleSchema).max(256),
});

export const auditSkillDirectoryInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  dirPath: z.string().trim().min(1).max(4096),
});

export const hostJobStartInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  ledgerId: GateLedgerIdSchema,
  commands: z.array(HostJobCommandSchema).min(1).max(32),
  timeoutSec: z.number().int().positive().max(21_600).optional(),
});

export const hostJobStartOutputSchema = z.strictObject({
  jobId: JobIdSchema,
});

export const hostJobStatusInputSchema = z.strictObject({
  jobId: JobIdSchema,
});

export const hostJobStatusOutputSchema = z.strictObject({
  jobId: JobIdSchema,
  ledgerId: z.string().max(128),
  status: GateStatusSchema,
  progressPct: z.number().min(0).max(100),
  exitCode: z.number().int().nullable(),
  outputTail: OutputTailSchema,
  logPath: z.string().trim().min(1).max(4096).optional(),
  startedAt: EpochMsSchema,
  finishedAt: EpochMsSchema.optional(),
  timedOut: z.boolean(),
  commandResults: z.array(GateCommandResultSchema).max(32),
});

export const hostJobCancelInputSchema = z.strictObject({
  jobId: JobIdSchema,
});

export const hostJobCancelOutputSchema = z.strictObject({
  cancelled: z.boolean(),
});

export const createReviewSnapshotInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  roundId: z.string().trim().min(1).max(96),
  sessionId: z.string().trim().min(1).max(96).optional(),
  maxUntrackedFileBytes: z.number().int().positive().max(100_000_000).optional(),
  maxUntrackedTotalBytes: z.number().int().positive().max(500_000_000).optional(),
});

export const createReviewSnapshotOutputSchema = z.strictObject({
  snapshotPath: WorktreePathSchema,
  headSha: GitCommitShaSchema,
  snapshotTreeSha: GitCommitShaSchema,
  snapshotDigest: Sha256HexSchema,
  /** Canonical live-tree content digest captured for disprove-round anchor parity. */
  snapshotTreeContentDigest: Sha256HexSchema.optional(),
  skippedUntrackedCount: z.number().int().nonnegative(),
});

export const cleanupReviewSnapshotInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  snapshotPath: WorktreePathSchema,
  sessionId: z.string().trim().min(1).max(96).optional(),
  roundId: z.string().trim().min(1).max(96).optional(),
  deleteRef: z.boolean().optional(),
});

export const cleanupReviewSnapshotOutputSchema = z.strictObject({
  cleaned: z.boolean(),
});

export const pruneReviewSnapshotsInputSchema = z.strictObject({
  maxAgeMs: z.number().int().nonnegative(),
  activeRoundIds: z.array(z.string().trim().min(1).max(96)).max(5_000),
  repoPath: RepoPathSchema.optional(),
});

export const pruneReviewSnapshotsOutputSchema = z.strictObject({
  prunedCount: z.number().int().nonnegative(),
});

export const createWorktreeInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  sessionId: z.string().trim().min(1).max(96),
  label: z.string().trim().min(1).max(120),
  baseRef: GitRefSchema.optional(),
  seedMode: z.enum(["head", "working_tree_snapshot"]).optional(),
});

export const createWorktreeOutputSchema = z.strictObject({
  worktreePath: WorktreePathSchema,
  branch: GitRefSchema,
  baseSha: GitCommitShaSchema,
  headSha: GitCommitShaSchema,
});

export const mergeWorktreeInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  worktreePath: WorktreePathSchema,
  message: z.string().trim().min(1).max(4000),
  expectedHeadSha: GitCommitShaSchema.optional(),
  strategy: z.enum(["reverse_merge_self_heal", "fail_fast"]).optional(),
});

export const mergeWorktreeOutputSchema = z.strictObject({
  merged: z.boolean(),
  headSha: GitCommitShaSchema.nullable(),
  conflicts: z.array(RelativePathSchema).max(10_000),
});

export const cleanupWorktreeInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  worktreePath: WorktreePathSchema,
  deleteBranch: z.boolean().optional(),
});

export const cleanupWorktreeOutputSchema = z.strictObject({
  cleaned: z.boolean(),
  branchDeleted: z.boolean(),
});

export const prepareCheckpointInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  label: z.string().trim().min(1).max(200).optional(),
});

export const rollbackToShaInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  targetSha: GitCommitShaSchema,
});

export const rollbackToShaOutputSchema = z.strictObject({
  headSha: GitCommitShaSchema,
});

export const localCommitInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  message: z.string().trim().min(1).max(4000),
  paths: z.array(RelativePathSchema).max(100_000).optional(),
  expectedHeadSha: GitCommitShaSchema.optional(),
});

export const localCommitOutputSchema = z.strictObject({
  sha: GitCommitShaSchema,
  parentSha: GitCommitShaSchema.nullable(),
  paths: z.array(RelativePathSchema).max(100_000),
});

export const diffBaseSpecSchema = z.union([
  z.enum(["run_base", "last_checkpoint", "head"]),
  z.strictObject({
    kind: z.literal("commit"),
    sha: GitCommitShaSchema,
  }),
]);

export const readDiffInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  base: diffBaseSpecSchema,
  baseSha: GitCommitShaSchema.nullable().optional(),
  mode: DiffModeSchema.optional(),
  scopes: z.array(RelativePathSchema).max(64).optional(),
  maxPatchChars: z.number().int().positive().max(4_000_000).optional(),
  maxStatChars: z.number().int().positive().max(200_000).optional(),
});

export const readTreeDiffInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  fromTreeSha: GitCommitShaSchema,
  toTreeSha: GitCommitShaSchema,
  maxPatchChars: z.number().int().positive().max(4_000_000).optional(),
  maxStatChars: z.number().int().positive().max(200_000).optional(),
});

export const readDiffOutputSchema = z.strictObject({
  stat: z.string().max(200_000),
  patch: z.string().max(4_000_000),
  filesChanged: z.array(RelativePathSchema).max(100_000),
  fileSummaries: z.array(DiffFileSummarySchema).max(100_000),
  truncated: z.boolean(),
});

export const readBoundedTextFileInputSchema = z
  .strictObject({
    repoPath: RepoPathSchema,
    relPath: RelativePathSchema,
    maxBytes: z.number().int().min(1).max(262_144).optional(),
    allowedExtensions: z.array(z.string().trim().min(2).max(32)).min(1).max(32).optional(),
    /** Allows common source/text extensions for snapshot evidence quote verification. */
    allowSourceText: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    const limit = value.allowSourceText === true ? 262_144 : 16_384;
    if (value.maxBytes !== undefined && value.maxBytes > limit) {
      ctx.addIssue({
        code: "custom",
        path: ["maxBytes"],
        message: `maxBytes must be <= ${limit} unless allowSourceText is true`,
      });
    }
  });

export const readBoundedTextFileOutputSchema = z.strictObject({
  content: z.string().max(262_144),
  truncated: z.boolean(),
  bytes: z.number().int().nonnegative().max(262_144),
  totalBytes: z.number().int().nonnegative(),
  contentSha256: Sha256HexSchema,
});

export const detectedGateSchema = z.strictObject({
  tier: GateTierSchema,
  commands: z.array(z.string().trim().min(1).max(1000)).min(1).max(32),
  source: z.string().trim().min(1).max(120),
});

export const detectProjectGatesInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
});

export const detectProjectGatesOutputSchema = z.strictObject({
  gates: z.array(detectedGateSchema).max(16),
});

export const verifyTreeInvariantInputSchema = VerifyTreeInvariantInputSchema;
export const verifyTreeInvariantOutputSchema = VerifyTreeInvariantResultSchema;

export const acceptReportSchema = z.strictObject({
  controlPassed: z.boolean(),
  checks: z.record(z.string().trim().min(1).max(120), z.boolean()),
  benchmark: AcceptBenchmarkReportSchema.optional(),
});

export const runRegisteredProducerInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  sessionBaseSha: GitCommitShaSchema.nullable().optional(),
  producerId: z.string().trim().min(1).max(120),
  artifactPath: z.string().trim().min(1).max(4096).optional(),
  policyProducers: z
    .record(z.string().trim().min(1).max(120), BelayProducerConfigSchema)
    .optional(),
});

export const runRegisteredProducerOutputSchema = z.strictObject({
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  report: acceptReportSchema.nullable(),
  artifactDigest: Sha256HexSchema.nullable(),
  preFp: ArtifactFingerprintSchema,
  postFp: ArtifactFingerprintSchema,
  drifted: z.boolean(),
  malformedOutput: z.boolean().optional(),
  logPath: z.string().trim().min(1).max(4096).nullable().optional(),
});

export const verifySignedReceiptInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  receiptPath: z.string().trim().max(4096).min(1),
  artifactPath: z.string().trim().min(1).max(4096).optional(),
});

export const belayHostSignals = {
  jobProgress: { payload: HostJobProgressSchema },
} as const;

export type BelayHostSignals = typeof belayHostSignals;
