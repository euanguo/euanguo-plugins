import { z } from "zod";
import {
  EpochMsSchema,
  HostCapabilitiesSchema,
  HostIdSchema,
  JobIdSchema,
  JobPhaseSchema,
  PayloadEncodingSchema,
  RefNameSchema,
  RelativePathSchema,
  RepoFingerprintSchema,
  RepoPathSchema,
  TransferTransportKindSchema,
  WorkingFileEntrySchema,
} from "./contract.ts";

export const MachineRoleSchema = z.enum([
  "primary",
  "worker",
  "archive",
  "mobile-edge",
  "peer",
]);

export const PeerMatchStatusSchema = z.enum(["matched", "ambiguous", "unmatched"]);

export const TransferModeSchema = z.enum(["commits", "files", "both"]);
export const TransferDirectionSchema = z.enum(["pull", "push"]);
export const TransferDestinationSchema = z.enum([
  "isolated_ref",
  "isolated_worktree",
  "staging_patch",
]);
export const JobDestinationSchema = z.enum([
  "isolated_ref",
  "isolated_worktree",
  "staging_patch",
  "direct_worktree",
]);
export const PolicyTierSchema = z.enum([
  "tier0_readonly",
  "tier1_isolated",
  "tier2_approval",
]);
export const ApprovalActionSchema = z.enum([
  "transfer",
  "migrate",
  "offload_verify",
  "direct_apply",
]);
export const ApprovalPayloadSchema = z.strictObject({
  requestId: z.string().min(1).max(128),
  action: ApprovalActionSchema,
  tier: PolicyTierSchema,
  sourceHostId: HostIdSchema,
  targetHostId: HostIdSchema,
  destination: JobDestinationSchema,
  summary: z.string().max(1024),
  estimatedWireBytes: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  commitCount: z.number().int().nonnegative(),
  samplePaths: z.array(z.string().max(512)).max(200),
  reasons: z.array(z.string().max(512)).max(12),
  alternativeIsolatedOption: z.string().max(256).nullable(),
  moreCount: z.number().int().nonnegative(),
});
export const MigrationStrategySchema = z.enum(["full", "shallow", "code_only"]);
export const ThrottleProfileSchema = z.enum([
  "auto",
  "lan-fast",
  "metered-cellular",
  "relay-safe",
]);
export const ErrorCategorySchema = z.enum([
  "offline",
  "timeout",
  "conflict_cas",
  "policy_denied",
  "path_outside_root",
  "secret_blocked",
  "size_guard",
  "disk_full",
  "git_error",
  "not_implemented",
  "cancelled",
  "unknown",
]);
export const DiffTargetSchema = z.enum(["commits", "working_tree", "file"]);

export const MachineInfoSchema = z.strictObject({
  hostId: HostIdSchema,
  label: z.string().min(1).max(128),
  role: MachineRoleSchema,
  online: z.boolean(),
  lastSeenAtMs: EpochMsSchema.nullable(),
  rttMs: z.number().nonnegative().nullable(),
  capabilities: HostCapabilitiesSchema.nullable(),
  allowedCloneRoots: z.array(RepoPathSchema).max(32),
  metered: z.boolean(),
});

export const RepoInstanceSchema = z.strictObject({
  instanceId: z.string().min(1).max(256),
  hostId: HostIdSchema,
  repoPath: RepoPathSchema,
  displayName: z.string().min(1).max(256),
  managedEnvironmentId: z.string().max(128).nullable(),
  projectId: z.string().max(128).nullable(),
  fingerprint: RepoFingerprintSchema,
  dirtyCount: z.number().int().nonnegative(),
  untrackedCount: z.number().int().nonnegative(),
  lastScannedAtMs: EpochMsSchema,
  stale: z.boolean(),
});

export const PeerRepoMatchSchema = z.strictObject({
  repoKey: z.string().min(1).max(256),
  status: PeerMatchStatusSchema,
  reason: z.string().max(512),
  manualLinkId: z.string().max(128).nullable(),
  instances: z.array(RepoInstanceSchema).max(64),
});

export const ThreadPeerBindingSchema = z.strictObject({
  threadId: z.string().min(1).max(128),
  repoKey: z.string().min(1).max(256),
  peerHostId: HostIdSchema,
  peerRepoPath: RepoPathSchema,
  peerBranch: z.string().max(256).nullable(),
  sticky: z.boolean(),
  updatedAtMs: EpochMsSchema,
});

export const TransferJobRecordSchema = z.strictObject({
  jobId: JobIdSchema,
  direction: TransferDirectionSchema,
  mode: TransferModeSchema,
  destination: JobDestinationSchema,
  sourceHostId: HostIdSchema,
  sourceRepoPath: RepoPathSchema,
  targetHostId: HostIdSchema,
  targetRepoPath: RepoPathSchema,
  sourceBranch: z.string().max(256).nullable(),
  targetRef: RefNameSchema.nullable(),
  worktreePath: RepoPathSchema.nullable(),
  phase: JobPhaseSchema,
  encoding: PayloadEncodingSchema,
  transportKind: TransferTransportKindSchema.optional(),
  chunkSizeBytes: z.number().int().positive(),
  totalChunks: z.number().int().nonnegative(),
  completedChunks: z.number().int().nonnegative(),
  rawBytes: z.number().int().nonnegative(),
  wireBytesTransferred: z.number().int().nonnegative(),
  errorCategory: ErrorCategorySchema.nullable(),
  errorMessage: z.string().max(1024).nullable(),
  createdAtMs: EpochMsSchema,
  updatedAtMs: EpochMsSchema,
  completedAtMs: EpochMsSchema.nullable(),
});

export const TrafficLedgerEntrySchema = z.strictObject({
  entryId: z.string().min(1).max(128),
  jobId: JobIdSchema,
  sourceHostId: HostIdSchema,
  targetHostId: HostIdSchema,
  mode: TransferModeSchema,
  encoding: PayloadEncodingSchema,
  transportKind: TransferTransportKindSchema.optional(),
  doubleHop: z.boolean(),
  rawBytes: z.number().int().nonnegative(),
  payloadBytes: z.number().int().nonnegative().optional(),
  wireBytes: z.number().int().nonnegative(),
  controlBytes: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative(),
  recordedAtMs: EpochMsSchema,
});

export const TrafficLedgerSummarySchema = z.strictObject({
  windowDays: z.number().int().positive(),
  totalJobs: z.number().int().nonnegative(),
  totalRawBytes: z.number().int().nonnegative(),
  totalPayloadBytes: z.number().int().nonnegative().optional(),
  totalWireBytes: z.number().int().nonnegative(),
  totalControlBytes: z.number().int().nonnegative().optional(),
  savedBytes: z.number().int(),
  byHostPair: z.array(
    z.strictObject({
      sourceHostId: HostIdSchema,
      targetHostId: HostIdSchema,
      jobCount: z.number().int().nonnegative(),
      rawBytes: z.number().int().nonnegative(),
      wireBytes: z.number().int().nonnegative(),
    }),
  ),
  recentEntries: z.array(TrafficLedgerEntrySchema).max(200),
});

export const WorktreeRecordSchema = z.strictObject({
  worktreeId: JobIdSchema,
  jobId: JobIdSchema.nullable(),
  hostId: HostIdSchema,
  repoPath: RepoPathSchema,
  worktreePath: RepoPathSchema,
  refName: RefNameSchema.nullable(),
  headSha: z.string().max(64).nullable(),
  createdAtMs: EpochMsSchema,
  managedByGangway: z.boolean(),
});

/**
 * Frozen Server <-> App UI RPC contract.
 * Kept separate from Agent ACI tools per `docs/AGENT_TOOL_DESIGN.md`.
 */
export const gangwayUiContract = {
  topologyGet: {
    input: z.strictObject({
      forceRefresh: z.boolean().optional(),
      hostId: HostIdSchema.optional(),
    }),
    output: z.strictObject({
      machines: z.array(MachineInfoSchema).max(64),
      repos: z.array(PeerRepoMatchSchema).max(200),
      defaultAllowedCloneRoots: z.array(RepoPathSchema).max(32),
      scannedAtMs: EpochMsSchema,
      stale: z.boolean(),
    }),
  },
  threadRepoSummary: {
    input: z.strictObject({
      threadId: z.string().min(1).max(128),
      forceRefresh: z.boolean().optional(),
    }),
    output: z.strictObject({
      repoKey: z.string().max(256).nullable(),
      localInstance: RepoInstanceSchema.nullable(),
      peers: z.array(RepoInstanceSchema).max(64),
      binding: ThreadPeerBindingSchema.nullable(),
      stale: z.boolean(),
    }),
  },
  threadPeerBindingGet: {
    input: z.strictObject({
      threadId: z.string().min(1).max(128),
    }),
    output: z.strictObject({
      binding: ThreadPeerBindingSchema.nullable(),
    }),
  },
  threadPeerBindingSet: {
    input: z.strictObject({
      threadId: z.string().min(1).max(128),
      binding: z.strictObject({
        repoKey: z.string().min(1).max(256),
        peerHostId: HostIdSchema,
        peerRepoPath: RepoPathSchema,
        peerBranch: z.string().max(256).nullable(),
        sticky: z.boolean(),
      }).nullable(),
    }),
    output: z.strictObject({
      binding: ThreadPeerBindingSchema.nullable(),
    }),
  },
  diffGet: {
    input: z.strictObject({
      localHostId: HostIdSchema,
      localRepoPath: RepoPathSchema,
      peerHostId: HostIdSchema,
      peerRepoPath: RepoPathSchema,
      target: DiffTargetSchema,
      sourceBranch: z.string().max(256).optional(),
      filePath: RelativePathSchema.optional(),
      statOnly: z.boolean().optional(),
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    output: z.strictObject({
      target: DiffTargetSchema,
      aheadCount: z.number().int().nonnegative(),
      behindCount: z.number().int().nonnegative(),
      files: z.array(WorkingFileEntrySchema).max(200),
      patch: z.string().max(200_000).nullable(),
      isBinary: z.boolean(),
      truncated: z.boolean(),
    }),
  },
  transferStart: {
    input: z.strictObject({
      action: z.enum(["pull", "push", "migrate", "offload"]),
      sourceHostId: HostIdSchema,
      sourceRepoPath: RepoPathSchema,
      targetHostId: HostIdSchema,
      targetRepoPath: RepoPathSchema,
      mode: TransferModeSchema,
      destination: TransferDestinationSchema,
      sourceBranch: z.string().max(256).optional(),
      targetBranch: z.string().max(256).optional(),
      paths: z.array(RelativePathSchema).max(512).optional(),
      migrationStrategy: MigrationStrategySchema.optional(),
      dryRun: z.boolean().optional(),
      threadId: z.string().min(1).max(128).optional(),
      projectId: z.string().min(1).max(128).optional(),
      verifyPrompt: z.string().trim().min(1).max(4000).optional(),
      approvalRequestId: z.string().min(1).max(128).optional(),
    }),
    output: z.strictObject({
      job: TransferJobRecordSchema.nullable(),
      estimatedWireBytes: z.number().int().nonnegative(),
      requiresApproval: z.boolean(),
      approval: z
        .strictObject({
          requestId: z.string().min(1).max(128),
          summary: ApprovalPayloadSchema,
        })
        .nullable()
        .optional(),
      message: z.string().max(512),
    }),
  },
  approvalResolve: {
    input: z.strictObject({
      requestId: z.string().min(1).max(128),
      decision: z.enum(["approved", "rejected", "fallback_isolated"]),
    }),
    output: z.strictObject({
      requestId: z.string().min(1).max(128),
      outcome: z.enum(["approved", "rejected", "cancelled"]),
      fallbackIsolated: z.boolean(),
      message: z.string().max(512),
    }),
  },
  manualRepoLinkSet: {
    input: z.discriminatedUnion("action", [
      z.strictObject({
        action: z.literal("link"),
        instanceAId: z.string().min(1).max(256),
        instanceBId: z.string().min(1).max(256),
        repoKey: z.string().min(1).max(256).optional(),
      }),
      z.strictObject({
        action: z.literal("unlink"),
        linkId: z.string().min(1).max(128),
      }),
    ]),
    output: z.strictObject({
      linked: z.boolean(),
      linkId: z.string().max(128).nullable(),
      repoKey: z.string().max(256).nullable(),
      message: z.string().max(512),
    }),
  },
  jobsList: {
    input: z.strictObject({
      phase: JobPhaseSchema.optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    output: z.strictObject({
      jobs: z.array(TransferJobRecordSchema).max(200),
    }),
  },
  jobControl: {
    input: z.strictObject({
      jobId: JobIdSchema,
      action: z.enum(["resume", "cancel"]),
    }),
    output: z.strictObject({
      job: TransferJobRecordSchema.nullable(),
      message: z.string().max(512),
    }),
  },
  worktreesList: {
    input: z.strictObject({
      hostId: HostIdSchema.optional(),
      repoPath: RepoPathSchema.optional(),
    }),
    output: z.strictObject({
      worktrees: z.array(WorktreeRecordSchema).max(500),
    }),
  },
  worktreeCleanup: {
    input: z.strictObject({
      hostId: HostIdSchema,
      worktreeId: JobIdSchema,
      repoPath: RepoPathSchema,
      worktreePath: RepoPathSchema,
      force: z.boolean().optional(),
    }),
    output: z.strictObject({
      removed: z.boolean(),
      message: z.string().max(512),
    }),
  },
  trafficLedgerGet: {
    input: z.strictObject({
      windowDays: z.number().int().min(1).max(365).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    output: TrafficLedgerSummarySchema,
  },
  machineConfigGet: {
    input: z.strictObject({
      hostId: HostIdSchema.optional(),
    }),
    output: z.strictObject({
      machines: z.array(MachineInfoSchema).max(64),
      defaultAllowedCloneRoots: z.array(RepoPathSchema).max(32),
    }),
  },
  machineConfigSet: {
    input: z.strictObject({
      hostId: HostIdSchema,
      role: MachineRoleSchema.optional(),
      allowedCloneRoots: z.array(RepoPathSchema).max(32).optional(),
      metered: z.boolean().optional(),
    }),
    output: z.strictObject({
      machine: MachineInfoSchema,
    }),
  },
} as const;

export type GangwayUiContract = typeof gangwayUiContract;
export type ApprovalPayloadDto = z.infer<typeof ApprovalPayloadSchema>;
