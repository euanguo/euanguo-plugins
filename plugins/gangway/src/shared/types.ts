/**
 * Shared domain types for Gangway (frozen M0 contract).
 * Both host, server, and UI layers depend on these types.
 */

export type SupportedEncoding = "zstd" | "gzip" | "identity";
export type PayloadEncoding = SupportedEncoding | "git-zlib";
export type TransferTransportKind = "bb-host-rpc" | "http-binary-relay";

export interface HostCapabilities {
  readonly nodeVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly supportedEncodings: readonly SupportedEncoding[];
  readonly gitVersion: string | null;
  readonly maxChunkBytes: number;
}

export type MachineRole = "primary" | "worker" | "archive" | "mobile-edge" | "peer";

export interface MachineInfo {
  readonly hostId: string;
  readonly label: string;
  readonly role: MachineRole;
  readonly online: boolean;
  readonly lastSeenAtMs: number | null;
  readonly rttMs: number | null;
  readonly capabilities: HostCapabilities | null;
  readonly allowedCloneRoots: readonly string[];
  readonly metered: boolean;
}

export interface RepoFingerprint {
  readonly rootCommitShas: readonly string[];
  readonly normalizedRemoteUrl: string | null;
  readonly isShallow: boolean;
  readonly dietMode: boolean;
  readonly headSha: string | null;
  readonly currentBranch: string | null;
  readonly defaultBranch: string | null;
}

export interface RepoInstance {
  readonly instanceId: string;
  readonly hostId: string;
  readonly repoPath: string;
  readonly displayName: string;
  readonly managedEnvironmentId: string | null;
  readonly projectId: string | null;
  readonly fingerprint: RepoFingerprint;
  readonly dirtyCount: number;
  readonly untrackedCount: number;
  readonly lastScannedAtMs: number;
  readonly stale: boolean;
}

export type PeerMatchStatus = "matched" | "ambiguous" | "unmatched";

export interface PeerRepoMatch {
  readonly repoKey: string;
  readonly status: PeerMatchStatus;
  readonly reason: string;
  readonly manualLinkId: string | null;
  readonly instances: readonly RepoInstance[];
}

export interface WorktreeInfo {
  readonly worktreeId: string;
  readonly jobId: string | null;
  readonly hostId: string;
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly refName: string | null;
  readonly headSha: string | null;
  readonly createdAtMs: number;
  readonly managedByGangway: boolean;
}

export type WorkingFileStatus = "M" | "A" | "D" | "R";

export interface WorkingFileEntry {
  readonly relativePathNfc: string;
  readonly status: WorkingFileStatus;
  readonly mode: string;
  readonly sizeBytes: number;
  readonly baseBlobOid: string | null;
  readonly sha256: string | null;
  readonly isBinary: boolean;
  readonly isUntracked: boolean;
  readonly isSubmodule: boolean;
  readonly isLfs: boolean;
  readonly originalPathNfc?: string;
}

export type TransferMode = "commits" | "files" | "both";

export type TransferDirection = "pull" | "push";

export type TransferDestination =
  | "isolated_ref"
  | "isolated_worktree"
  | "staging_patch";

export type JobDestination = TransferDestination | "direct_worktree";

export type MigrationStrategy = "full" | "shallow" | "code_only";

export type ThrottleProfile =
  | "auto"
  | "lan-fast"
  | "metered-cellular"
  | "relay-safe";

export type TransferJobPhase =
  | "queued"
  | "probing"
  | "packing"
  | "transferring"
  | "applying"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export type ErrorCategory =
  | "offline"
  | "timeout"
  | "conflict_cas"
  | "policy_denied"
  | "path_outside_root"
  | "secret_blocked"
  | "size_guard"
  | "disk_full"
  | "git_error"
  | "not_implemented"
  | "cancelled"
  | "unknown";

export interface TransferEstimate {
  readonly rawBytes: number;
  readonly estimatedCompressedBytes: number;
  readonly estimatedWireBytes: number;
  readonly encoding: PayloadEncoding;
  readonly doubleHop: boolean;
  readonly commitCount: number;
  readonly fileCount: number;
  readonly skippedSecretCount: number;
  readonly skippedIgnoredCount: number;
  readonly fastLane: boolean;
  readonly exceedsWireGuard: boolean;
  readonly wireGuardBytes: number;
  readonly approximate?: boolean;
  readonly transportKind?: TransferTransportKind;
}

export interface TransferJobRecord {
  readonly jobId: string;
  readonly direction: TransferDirection;
  readonly mode: TransferMode;
  readonly destination: JobDestination;
  readonly sourceHostId: string;
  readonly sourceRepoPath: string;
  readonly targetHostId: string;
  readonly targetRepoPath: string;
  readonly sourceBranch: string | null;
  readonly targetRef: string | null;
  readonly worktreePath: string | null;
  readonly phase: TransferJobPhase;
  readonly encoding: PayloadEncoding;
  readonly transportKind?: TransferTransportKind;
  readonly chunkSizeBytes: number;
  readonly totalChunks: number;
  readonly completedChunks: number;
  readonly rawBytes: number;
  readonly wireBytesTransferred: number;
  readonly errorCategory: ErrorCategory | null;
  readonly errorMessage: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly completedAtMs: number | null;
}

export interface TrafficLedgerEntry {
  readonly entryId: string;
  readonly jobId: string;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly mode: TransferMode;
  readonly encoding: PayloadEncoding;
  readonly transportKind?: TransferTransportKind;
  readonly doubleHop: boolean;
  readonly rawBytes: number;
  readonly payloadBytes?: number;
  readonly wireBytes: number;
  readonly controlBytes?: number;
  readonly durationMs: number;
  readonly recordedAtMs: number;
}

export interface TrafficLedgerSummary {
  readonly windowDays: number;
  readonly totalJobs: number;
  readonly totalRawBytes: number;
  readonly totalPayloadBytes?: number;
  readonly totalWireBytes: number;
  readonly totalControlBytes?: number;
  readonly savedBytes: number;
  readonly byHostPair: readonly {
    readonly sourceHostId: string;
    readonly targetHostId: string;
    readonly jobCount: number;
    readonly rawBytes: number;
    readonly wireBytes: number;
  }[];
  readonly recentEntries: readonly TrafficLedgerEntry[];
}

export interface ThreadPeerBinding {
  readonly threadId: string;
  readonly repoKey: string;
  readonly peerHostId: string;
  readonly peerRepoPath: string;
  readonly peerBranch: string | null;
  readonly sticky: boolean;
  readonly updatedAtMs: number;
}

export type PolicyTier =
  | "tier0_readonly"
  | "tier1_isolated"
  | "tier2_approval";

export type DiffTarget = "commits" | "working_tree" | "file";

export interface ApprovalSummary {
  readonly requestId: string;
  readonly action: "transfer" | "migrate" | "offload_verify" | "direct_apply";
  readonly tier: PolicyTier;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly destination: TransferDestination | "direct_worktree";
  readonly summary: string;
  readonly estimatedWireBytes: number;
  readonly fileCount: number;
  readonly commitCount: number;
  readonly samplePaths: readonly string[];
  readonly reasons: readonly string[];
  readonly alternativeIsolatedOption: string | null;
}

export interface GangwaySettingsSnapshot {
  readonly throttleProfile: ThrottleProfile;
  readonly wireGuardMb: number;
  readonly meteredWireGuardMb: number;
  readonly maxFileMb: number;
  readonly defaultIgnoreGlobs: readonly string[];
  readonly allowedCloneRoots: readonly string[];
}
