import { z } from "zod";
import {
  DEFAULT_LAN_CHUNK_BYTES,
  MAX_LAN_CHUNK_BYTES,
} from "./policy-rules.ts";

/** Shared contract shape matching `@get-bb/plugin-sdk/host`'s `PluginRpcContract`. */
export interface HostMethodContract {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly experimental_description?: string;
  readonly experimental_retryable?: boolean;
}

export const RepoPathSchema = z.string().trim().min(1).max(4096);
export const RelativePathSchema = z.string().trim().min(1).max(4096);
export const HostIdSchema = z.string().trim().min(1).max(128);
export const JobIdSchema = z.string().trim().min(1).max(128);
export const RefNameSchema = z.string().trim().min(1).max(512);
export const ShaSchema = z.string().trim().regex(/^[0-9a-f]{7,64}$/i);
export const Sha256HexSchema = z.string().trim().regex(/^[0-9a-f]{64}$/i);
export const EpochMsSchema = z.number().int().nonnegative();
export const SupportedEncodingSchema = z.enum(["zstd", "gzip", "identity"]);
export const PayloadEncodingSchema = z.enum(["git-zlib", "zstd", "gzip", "identity"]);
export const TransferTransportKindSchema = z.enum(["bb-host-rpc", "http-binary-relay"]);
export const WorkingFileStatusSchema = z.enum(["M", "A", "D", "R"]);
export const JobPhaseSchema = z.enum([
  "queued",
  "probing",
  "packing",
  "transferring",
  "applying",
  "paused",
  "completed",
  "failed",
  "cancelled",
]);

export const HostCapabilitiesSchema = z.strictObject({
  nodeVersion: z.string().min(1).max(64),
  platform: z.string().min(1).max(64),
  arch: z.string().min(1).max(64),
  supportedEncodings: z.array(SupportedEncodingSchema).min(1).max(8),
  gitVersion: z.string().max(128).nullable(),
  maxChunkBytes: z.number().int().positive().max(MAX_LAN_CHUNK_BYTES).default(DEFAULT_LAN_CHUNK_BYTES),
});

export const RepoFingerprintSchema = z.strictObject({
  rootCommitShas: z.array(ShaSchema).max(64),
  normalizedRemoteUrl: z.string().max(1024).nullable(),
  isShallow: z.boolean(),
  dietMode: z.boolean(),
  headSha: ShaSchema.nullable(),
  currentBranch: z.string().max(256).nullable(),
  defaultBranch: z.string().max(256).nullable(),
});

export const ScannedRepoSchema = z.strictObject({
  repoPath: RepoPathSchema,
  displayName: z.string().min(1).max(256),
  fingerprint: RepoFingerprintSchema,
  dirtyCount: z.number().int().nonnegative(),
  untrackedCount: z.number().int().nonnegative(),
  scannedAtMs: EpochMsSchema,
});

export const WorkingFileEntrySchema = z.strictObject({
  relativePathNfc: RelativePathSchema,
  status: WorkingFileStatusSchema,
  mode: z.string().min(1).max(16),
  sizeBytes: z.number().int().nonnegative(),
  baseBlobOid: ShaSchema.nullable(),
  sha256: Sha256HexSchema.nullable(),
  isBinary: z.boolean(),
  isUntracked: z.boolean(),
  isSubmodule: z.boolean(),
  isLfs: z.boolean(),
  originalPathNfc: RelativePathSchema.optional(),
});

export const ManagedWorktreeSchema = z.strictObject({
  worktreeId: JobIdSchema,
  jobId: JobIdSchema.nullable(),
  repoPath: RepoPathSchema,
  worktreePath: RepoPathSchema,
  refName: RefNameSchema.nullable(),
  headSha: ShaSchema.nullable(),
  createdAtMs: EpochMsSchema,
});

export const gangwayHostSignals = {
  repoChanged: {
    payload: z.strictObject({
      watchId: z.string().min(1).max(128),
      repoPath: RepoPathSchema,
      kind: z.enum(["changed", "rescan-required", "watch-error"]),
      changedPaths: z.array(RelativePathSchema).max(256).optional(),
      message: z.string().max(512).optional(),
      atMs: EpochMsSchema,
    }),
  },
  jobProgress: {
    payload: z.strictObject({
      jobId: JobIdSchema,
      phase: JobPhaseSchema,
      completedBytes: z.number().int().nonnegative(),
      totalBytes: z.number().int().nonnegative().nullable(),
      completedChunks: z.number().int().nonnegative().optional(),
      totalChunks: z.number().int().nonnegative().optional(),
      message: z.string().max(512).optional(),
      atMs: EpochMsSchema,
    }),
  },
} as const;

export type GangwayHostSignals = typeof gangwayHostSignals;

/**
 * Frozen Host Entry RPC contract (20 methods).
 * Read-only methods mark `experimental_retryable: true`.
 * All write, stateful, and chunk methods strictly set `experimental_retryable: false`.
 */
export const gangwayHostContract = {
  probeCapabilities: {
    input: z.strictObject({}),
    output: HostCapabilitiesSchema,
    experimental_retryable: true,
    experimental_description:
      "Probe host Node version, platform, arch, supported compression encodings, and git version.",
  },
  scanRepos: {
    input: z.strictObject({
      searchRoots: z.array(RepoPathSchema).min(1).max(32),
      maxDepth: z.number().int().min(1).max(8).optional(),
      maxRepos: z.number().int().min(1).max(200).optional(),
    }),
    output: z.strictObject({
      repos: z.array(ScannedRepoSchema).max(200),
      truncated: z.boolean(),
    }),
    experimental_retryable: true,
    experimental_description:
      "Scan configured roots for Git repositories and collect composite fingerprints.",
  },
  inspectRepo: {
    input: z.strictObject({
      repoPath: RepoPathSchema,
      includeRefs: z.boolean().optional(),
      includeHaveShas: z.boolean().optional(),
      maxRefs: z.number().int().min(1).max(500).optional(),
      estimateWantRef: RefNameSchema.optional(),
      estimateHaveShas: z.array(ShaSchema).max(2048).optional(),
      estimateShallowDepth: z.number().int().positive().max(1000).optional(),
    }),
    output: z.strictObject({
      repo: ScannedRepoSchema,
      refs: z.array(
        z.strictObject({
          name: RefNameSchema,
          sha: ShaSchema,
          isHead: z.boolean(),
        }),
      ).max(500),
      haveShas: z.array(ShaSchema).max(500),
      haveShasTruncated: z.boolean().optional(),
      estimatedCommitCount: z.number().int().nonnegative().optional(),
      estimatedCommitBytes: z.number().int().nonnegative().optional(),
      estimatedCommitApproximate: z.boolean().optional(),
    }),
    experimental_retryable: true,
    experimental_description:
      "Inspect a single repository's fingerprint, refs, dirty counts, compact have-list, and optional commit byte estimate.",
  },
  startBundleJob: {
    input: z.strictObject({
      jobId: JobIdSchema,
      repoPath: RepoPathSchema,
      wantRefs: z.array(RefNameSchema).min(1).max(64),
      haveShas: z.array(ShaSchema).max(2048),
      shallowDepth: z.number().int().positive().max(1000).optional(),
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      phase: JobPhaseSchema,
      bundlePath: RepoPathSchema.nullable(),
      rawBytes: z.number().int().nonnegative(),
      empty: z.boolean(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Start an async git bundle creation job retained with experimental_retainWorker().",
  },
  bundleJobStatus: {
    input: z.strictObject({
      jobId: JobIdSchema,
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      phase: JobPhaseSchema,
      rawBytes: z.number().int().nonnegative(),
      uncompressedBytes: z.number().int().nonnegative().optional(),
      bundleSha256: Sha256HexSchema.nullable(),
      empty: z.boolean(),
      errorMessage: z.string().max(1024).nullable(),
      updatedAtMs: EpochMsSchema,
    }),
    experimental_retryable: true,
    experimental_description: "Poll status and digest of an async git bundle job.",
  },
  readChunk: {
    input: z.strictObject({
      jobId: JobIdSchema,
      artifactKind: z.enum(["bundle", "delta"]),
      chunkIndex: z.number().int().nonnegative(),
      offsetBytes: z.number().int().nonnegative(),
      lengthBytes: z.number().int().positive().max(MAX_LAN_CHUNK_BYTES),
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      chunkIndex: z.number().int().nonnegative(),
      byteLength: z.number().int().nonnegative(),
      chunkSha256: Sha256HexSchema,
      payloadBase64: z.string().max(MAX_LAN_CHUNK_BYTES * 2),
      eof: z.boolean(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Read one positional chunk from a prepared transfer artifact (never auto-retried).",
  },
  writeChunk: {
    input: z.strictObject({
      jobId: JobIdSchema,
      artifactKind: z.enum(["bundle", "delta"]),
      chunkIndex: z.number().int().nonnegative(),
      totalChunks: z.number().int().positive(),
      chunkSha256: Sha256HexSchema,
      payloadBase64: z.string().max(MAX_LAN_CHUNK_BYTES * 2),
      allowTailResize: z.boolean().optional(),
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      chunkIndex: z.number().int().nonnegative(),
      accepted: z.boolean(),
      alreadyPresent: z.boolean(),
      completedChunks: z.number().int().nonnegative(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Atomically write one verified transfer chunk (part -> fsync -> rename; never auto-retried).",
  },
  applyBundle: {
    input: z.strictObject({
      jobId: JobIdSchema,
      repoPath: RepoPathSchema,
      expectedBundleSha256: Sha256HexSchema,
      refUpdates: z.array(
        z.strictObject({
          sourceRef: RefNameSchema,
          targetRef: RefNameSchema,
          expectedOldSha: ShaSchema.nullable(),
        }),
      ).min(1).max(64),
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      appliedRefs: z.array(
        z.strictObject({
          targetRef: RefNameSchema,
          newSha: ShaSchema,
        }),
      ),
      empty: z.boolean(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Verify and apply a received bundle into refs/gangway/* using compare-and-swap.",
  },
  collectFileManifest: {
    input: z.strictObject({
      repoPath: RepoPathSchema,
      mode: z.enum(["working_tree", "code_only_snapshot"]).optional(),
      baseRef: RefNameSchema.optional(),
      probePaths: z.array(RelativePathSchema).max(5000).optional(),
      paths: z.array(RelativePathSchema).max(512).optional(),
      extraIgnoreGlobs: z.array(z.string().max(256)).max(64).optional(),
      includeUntracked: z.boolean().optional(),
      maxFiles: z.number().int().min(1).max(5000).optional(),
    }),
    output: z.strictObject({
      repoPath: RepoPathSchema,
      headSha: ShaSchema.nullable(),
      entries: z.array(WorkingFileEntrySchema).max(5000),
      skippedSecretCount: z.number().int().nonnegative(),
      skippedIgnoredCount: z.number().int().nonnegative(),
      skippedSubmoduleCount: z.number().int().nonnegative(),
      truncated: z.boolean(),
    }),
    experimental_retryable: true,
    experimental_description:
      "Collect normalized NFC manifest (working-tree delta, full code-only snapshot, or target baseRef/disk baseline probes).",
  },
  packFileDelta: {
    input: z.strictObject({
      jobId: JobIdSchema,
      repoPath: RepoPathSchema,
      paths: z.array(RelativePathSchema).min(1).max(5000),
      knownTargetBaseOids: z.record(RelativePathSchema, ShaSchema).optional(),
      preferredEncoding: SupportedEncodingSchema.optional(),
      maxFileBytes: z.number().int().positive().optional(),
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      encoding: SupportedEncodingSchema,
      rawBytes: z.number().int().nonnegative(),
      packedBytes: z.number().int().nonnegative(),
      artifactSha256: Sha256HexSchema,
      fileCount: z.number().int().nonnegative(),
      patchCount: z.number().int().nonnegative(),
      skippedSecretPaths: z.array(RelativePathSchema).max(512),
    }),
    experimental_retryable: false,
    experimental_description:
      "Pack changed files (baseBlobOid patch when smaller) into a single compressed delta frame.",
  },
  applyFileDelta: {
    input: z.strictObject({
      jobId: JobIdSchema,
      repoPath: RepoPathSchema,
      targetWorktreePath: RepoPathSchema.optional(),
      expectedArtifactSha256: Sha256HexSchema,
      encoding: SupportedEncodingSchema,
      destination: z.enum(["isolated_worktree", "staging_patch", "direct_worktree"]),
      expectedTargetHashes: z.record(RelativePathSchema, Sha256HexSchema.nullable()).optional(),
      createTargetDir: z.boolean().optional(),
      allowedCloneRoots: z.array(RepoPathSchema).max(32).optional(),
      initGitRepo: z.boolean().optional(),
      dietMode: z.boolean().optional(),
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      appliedCount: z.number().int().nonnegative(),
      deletedCount: z.number().int().nonnegative(),
      stagingPatchPath: RepoPathSchema.nullable(),
      targetPath: RepoPathSchema,
      conflicts: z.array(RelativePathSchema).max(512),
    }),
    experimental_retryable: false,
    experimental_description:
      "Verify and apply a packed file delta with parent realpath checks, chmod, and CAS verification.",
  },
  createIsolatedWorktree: {
    input: z.strictObject({
      worktreeId: JobIdSchema,
      jobId: JobIdSchema.nullable(),
      repoPath: RepoPathSchema,
      baseRef: RefNameSchema,
    }),
    output: ManagedWorktreeSchema,
    experimental_retryable: false,
    experimental_description:
      "Create an isolated git worktree under host dataDir/worktrees/<worktreeId>.",
  },
  removeIsolatedWorktree: {
    input: z.strictObject({
      worktreeId: JobIdSchema,
      repoPath: RepoPathSchema,
      worktreePath: RepoPathSchema,
      force: z.boolean().optional(),
    }),
    output: z.strictObject({
      worktreeId: JobIdSchema,
      removed: z.boolean(),
      pruned: z.boolean(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Terminate cwd processes and remove a Gangway-managed isolated worktree.",
  },
  listManagedWorktrees: {
    input: z.strictObject({
      repoPath: RepoPathSchema.optional(),
    }),
    output: z.strictObject({
      worktrees: z.array(ManagedWorktreeSchema).max(500),
    }),
    experimental_retryable: true,
    experimental_description: "List managed isolated worktrees under host dataDir/worktrees.",
  },
  watchRepo: {
    input: z.strictObject({
      watchId: z.string().min(1).max(128),
      repoPath: RepoPathSchema,
      ignoredPaths: z.array(z.string().max(256)).max(64).optional(),
    }),
    output: z.strictObject({
      watchId: z.string().min(1).max(128),
      active: z.boolean(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Start a bounded native watcher for a repo while a UI consumer is actively subscribed.",
  },
  unwatchRepo: {
    input: z.strictObject({
      watchId: z.string().min(1).max(128),
    }),
    output: z.strictObject({
      watchId: z.string().min(1).max(128),
      disposed: z.boolean(),
    }),
    experimental_retryable: false,
    experimental_description: "Dispose a previously registered repo watcher.",
  },
  cleanupTransfers: {
    input: z.strictObject({
      preserveJobIds: z.array(JobIdSchema).max(500),
      removeJobIds: z.array(JobIdSchema).max(500).optional(),
      maxAgeMs: z.number().int().nonnegative().optional(),
      maxTotalBytes: z.number().int().nonnegative().optional(),
    }),
    output: z.strictObject({
      removedCount: z.number().int().nonnegative(),
      reclaimedBytes: z.number().int().nonnegative(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Garbage-collect expired or completed transfer artifacts while preserving active/paused jobs.",
  },
  readDiff: {
    input: z.strictObject({
      repoPath: RepoPathSchema,
      target: z.enum(["commits", "working_tree", "file"]),
      sourceRef: RefNameSchema.optional(),
      baseShas: z.array(ShaSchema).max(500).optional(),
      filePath: RelativePathSchema.optional(),
      paths: z.array(RelativePathSchema).max(500).optional(),
      statOnly: z.boolean().optional(),
      maxBytes: z.number().int().min(1024).max(1_000_000).optional(),
    }),
    output: z.strictObject({
      target: z.enum(["commits", "working_tree", "file"]),
      aheadCount: z.number().int().nonnegative(),
      behindCount: z.number().int().nonnegative(),
      commits: z.array(
        z.strictObject({
          sha: ShaSchema,
          subject: z.string().max(512),
          authorDateIso: z.string().max(64),
        }),
      ).max(200),
      patch: z.string().max(1_000_000).nullable(),
      isBinary: z.boolean(),
      truncated: z.boolean(),
    }),
    experimental_retryable: true,
    experimental_description:
      "Read commit list or unified diff (NUL-safe, quotepath-off) for commits, working tree, or a single file.",
  },
  cloneFromBundle: {
    input: z.strictObject({
      jobId: JobIdSchema,
      targetRepoPath: RepoPathSchema,
      allowedCloneRoots: z.array(RepoPathSchema).min(1).max(32),
      expectedBundleSha256: Sha256HexSchema,
      initialBranch: z.string().max(256).optional(),
      dietMode: z.boolean().optional(),
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      targetRepoPath: RepoPathSchema,
      headSha: ShaSchema.nullable(),
      currentBranch: z.string().max(256).nullable(),
      dietMode: z.boolean(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Clone a received verified bundle into a new directory strictly inside allowedCloneRoots.",
  },
  deleteRef: {
    input: z.strictObject({
      repoPath: RepoPathSchema,
      refName: RefNameSchema,
    }),
    output: z.strictObject({
      refName: RefNameSchema,
      deleted: z.boolean(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Delete a refs/gangway/* isolated reference safely.",
  },
  probeHttpRelay: {
    input: z.strictObject({
      url: z.string().trim().min(8).max(2048),
      ticket: z.string().trim().min(16).max(512),
      timeoutMs: z.number().int().min(500).max(30_000).optional(),
    }),
    output: z.strictObject({
      reachable: z.boolean(),
      statusCode: z.number().int().nonnegative(),
      rttMs: z.number().nonnegative(),
      maxChunkBytes: z.number().int().positive().optional(),
      error: z.string().max(512).optional(),
    }),
    experimental_retryable: true,
    experimental_description:
      "Probe whether this host can reach Gangway's authenticated HTTP binary relay endpoint.",
  },
  pushChunkHttp: {
    input: z.strictObject({
      jobId: JobIdSchema,
      artifactKind: z.enum(["bundle", "delta"]),
      chunkIndex: z.number().int().nonnegative(),
      offsetBytes: z.number().int().nonnegative(),
      lengthBytes: z.number().int().positive().max(MAX_LAN_CHUNK_BYTES),
      url: z.string().trim().min(8).max(2048),
      ticket: z.string().trim().min(16).max(512),
      timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      chunkIndex: z.number().int().nonnegative(),
      byteLength: z.number().int().nonnegative(),
      chunkSha256: Sha256HexSchema,
      eof: z.boolean(),
      statusCode: z.number().int().nonnegative(),
      accepted: z.boolean(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Stream one raw binary chunk slice directly to Gangway's authenticated HTTP relay endpoint without Base64 encoding.",
  },
  pullChunkHttp: {
    input: z.strictObject({
      jobId: JobIdSchema,
      artifactKind: z.enum(["bundle", "delta"]),
      chunkIndex: z.number().int().nonnegative(),
      totalChunks: z.number().int().positive(),
      chunkSha256: Sha256HexSchema,
      url: z.string().trim().min(8).max(2048),
      ticket: z.string().trim().min(16).max(512),
      timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
      allowTailResize: z.boolean().optional(),
    }),
    output: z.strictObject({
      jobId: JobIdSchema,
      chunkIndex: z.number().int().nonnegative(),
      accepted: z.boolean(),
      alreadyPresent: z.boolean(),
      completedChunks: z.number().int().nonnegative(),
      byteLength: z.number().int().nonnegative(),
      statusCode: z.number().int().nonnegative(),
    }),
    experimental_retryable: false,
    experimental_description:
      "Download one raw binary chunk directly from Gangway's authenticated HTTP relay endpoint without Base64 encoding, skipping download when already verified on disk.",
  },
} as const satisfies Readonly<Record<string, HostMethodContract>>;

export type GangwayHostContract = typeof gangwayHostContract;
