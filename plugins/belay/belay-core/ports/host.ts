import type {
  AntiGoodhartReport,
  ArtifactFingerprint,
  BelayConfig,
  CheckpointRecord,
  DiffFileSummary,
  DiffMode,
  GateCommandResult,
  GateStatus,
  HostJobProgress,
  ResolvedSkillBundle,
  SkillAuditFinding,
  VerifyTreeInvariantInput,
  VerifyTreeInvariantResult,
} from "../domain/index.ts";

/** Argv array (`shell: false`) or a pre-configured gate command string from `.belay/config.json`. */
export type HostJobCommand = string | readonly string[];

export interface HostJobStartInput {
  readonly repoPath: string;
  readonly ledgerId: string;
  readonly commands: readonly HostJobCommand[];
  readonly timeoutSec?: number;
  readonly hostDataDir?: string;
  readonly onProgress?: (event: HostJobProgress) => void;
}

export interface HostJobStatusInput {
  readonly jobId: string;
  readonly hostDataDir?: string;
  readonly onProgress?: (event: HostJobProgress) => void;
}

export interface HostJobCancelInput {
  readonly jobId: string;
  readonly hostDataDir?: string;
}

export interface HostJobSnapshot {
  readonly jobId: string;
  readonly ledgerId: string;
  readonly status: GateStatus;
  readonly progressPct: number;
  readonly exitCode: number | null;
  readonly outputTail: string;
  readonly logPath?: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly timedOut: boolean;
  readonly commandResults: readonly GateCommandResult[];
}

export interface CreateReviewSnapshotInput {
  readonly repoPath: string;
  readonly roundId: string;
  readonly sessionId?: string;
  readonly hostDataDir?: string;
  readonly maxUntrackedFileBytes?: number;
  readonly maxUntrackedTotalBytes?: number;
}

export interface ReviewSnapshotResult {
  readonly snapshotPath: string;
  readonly headSha: string;
  readonly snapshotTreeSha: string;
  readonly snapshotDigest: string;
  /** Canonical tree content digest of the live tree captured into the snapshot. */
  readonly snapshotTreeContentDigest?: string;
  readonly skippedUntrackedCount: number;
}

export interface CleanupReviewSnapshotInput {
  readonly repoPath: string;
  readonly snapshotPath: string;
  readonly sessionId?: string;
  readonly roundId?: string;
  readonly deleteRef?: boolean;
  readonly hostDataDir?: string;
}

export interface PruneReviewSnapshotsInput {
  readonly maxAgeMs: number;
  readonly activeRoundIds: readonly string[];
  readonly hostDataDir?: string;
  readonly repoPath?: string;
}

export interface CreateWorktreeInput {
  readonly repoPath: string;
  readonly sessionId: string;
  readonly label: string;
  readonly baseRef?: string;
  readonly seedMode?: "head" | "working_tree_snapshot";
  readonly hostDataDir?: string;
}

export interface CreatedWorktreeResult {
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseSha: string;
  readonly headSha: string;
}

export interface MergeWorktreeInput {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly message: string;
  readonly expectedHeadSha?: string;
  readonly strategy?: "reverse_merge_self_heal" | "fail_fast";
}

export interface MergeWorktreeResult {
  readonly merged: boolean;
  readonly headSha: string | null;
  readonly conflicts: readonly string[];
}

export interface CleanupWorktreeInput {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly deleteBranch?: boolean;
  readonly hostDataDir?: string;
}

export interface PrepareCheckpointInput {
  readonly repoPath: string;
  readonly label?: string;
  readonly hostDataDir?: string;
}

export interface RollbackToShaInput {
  readonly repoPath: string;
  readonly targetSha: string;
}

export interface LocalCommitInput {
  readonly repoPath: string;
  readonly message: string;
  readonly paths?: readonly string[];
  readonly expectedHeadSha?: string;
}

export interface LocalCommitResult {
  readonly sha: string;
  readonly parentSha: string | null;
  readonly paths: readonly string[];
}

export type DiffBaseSpec =
  "run_base" | "last_checkpoint" | "head" | { readonly kind: "commit"; readonly sha: string };

export interface ReadDiffInput {
  readonly repoPath: string;
  readonly base: DiffBaseSpec;
  readonly baseSha?: string | null;
  readonly mode?: DiffMode;
  readonly scopes?: readonly string[];
  readonly maxPatchChars?: number;
  readonly maxStatChars?: number;
  readonly hostDataDir?: string;
}

export interface ReadTreeDiffInput {
  readonly repoPath: string;
  readonly fromTreeSha: string;
  readonly toTreeSha: string;
  readonly maxPatchChars?: number;
  readonly maxStatChars?: number;
}

export interface ReadDiffResult {
  readonly stat: string;
  readonly patch: string;
  readonly filesChanged: readonly string[];
  readonly fileSummaries: readonly DiffFileSummary[];
  readonly truncated: boolean;
}

export interface ReadBoundedTextFileInput {
  readonly repoPath: string;
  readonly relPath: string;
  readonly maxBytes?: number;
  readonly allowedExtensions?: readonly string[];
  /** Allows common source/text extensions for snapshot evidence quote verification. */
  readonly allowSourceText?: boolean;
}

export interface ReadBoundedTextFileResult {
  readonly content: string;
  readonly truncated: boolean;
  readonly bytes: number;
  readonly totalBytes: number;
  readonly contentSha256: string;
}

export interface EvaluateAntiGoodhartPortInput {
  readonly repoPath: string;
  readonly baseRef?: string | null;
  readonly config?: BelayConfig;
  readonly scopeGlobs?: readonly string[];
  readonly strictLangs?: boolean;
}

/**
 * Single machine-physics boundary routed explicitly by `hostId`.
 * Preserves multi-host separation (e.g. remote IDE/cloud workers never read repo disk on server).
 */
export interface HostPort {
  captureFingerprint(input: { readonly repoPath: string }): Promise<ArtifactFingerprint>;
  readCurrentBranch(input: { readonly repoPath: string }): Promise<string | null>;
  loadTrustedConfig(input: {
    readonly repoPath: string;
    readonly baseRef?: string | null;
  }): Promise<{ readonly config: BelayConfig; readonly dirty: boolean }>;
  evaluateAntiGoodhart(input: EvaluateAntiGoodhartPortInput): Promise<AntiGoodhartReport>;
  listSkills(input: {
    readonly repoPath: string;
    readonly presetDirs?: readonly string[];
    readonly includeGlobal?: boolean;
  }): Promise<
    readonly Pick<
      ResolvedSkillBundle,
      "name" | "rootDir" | "entryPath" | "frontmatter" | "source"
    >[]
  >;
  resolveSkillBundles(input: {
    readonly repoPath: string;
    readonly names: readonly string[];
    readonly presetDirs?: readonly string[];
  }): Promise<readonly ResolvedSkillBundle[]>;
  auditSkillDirectory(input: {
    readonly repoPath: string;
    readonly dirPath: string;
  }): Promise<readonly SkillAuditFinding[]>;
  hostJobStart(input: HostJobStartInput): Promise<{ readonly jobId: string }>;
  hostJobStatus(input: HostJobStatusInput): Promise<HostJobSnapshot>;
  hostJobCancel(input: HostJobCancelInput): Promise<{ readonly cancelled: boolean }>;
  createReviewSnapshot(input: CreateReviewSnapshotInput): Promise<ReviewSnapshotResult>;
  cleanupReviewSnapshot(input: CleanupReviewSnapshotInput): Promise<{ readonly cleaned: boolean }>;
  pruneReviewSnapshots(input: PruneReviewSnapshotsInput): Promise<{ readonly prunedCount: number }>;
  createWorktree(input: CreateWorktreeInput): Promise<CreatedWorktreeResult>;
  mergeWorktree(input: MergeWorktreeInput): Promise<MergeWorktreeResult>;
  cleanupWorktree(
    input: CleanupWorktreeInput,
  ): Promise<{ readonly cleaned: boolean; readonly branchDeleted: boolean }>;
  prepareCheckpoint(input: PrepareCheckpointInput): Promise<CheckpointRecord>;
  rollbackToSha(input: RollbackToShaInput): Promise<{ readonly headSha: string }>;
  localCommit(input: LocalCommitInput): Promise<LocalCommitResult>;
  readDiff(input: ReadDiffInput): Promise<ReadDiffResult>;
  readTreeDiff(input: ReadTreeDiffInput): Promise<ReadDiffResult>;
  readBoundedTextFile(input: ReadBoundedTextFileInput): Promise<ReadBoundedTextFileResult>;
  verifyTreeInvariant(input: VerifyTreeInvariantInput): Promise<VerifyTreeInvariantResult>;
}

export interface HostRouter {
  forHost(hostId: string): HostPort;
  /** Explicit host wins; fail-closed if multiple active hosts exist with no anchor. */
  resolveDefaultHostId(preferredHostId?: string | null): Promise<string>;
}
