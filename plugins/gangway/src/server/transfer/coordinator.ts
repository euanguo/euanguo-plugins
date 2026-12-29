import { randomUUID } from "node:crypto";
import {
  buildGangwayRef,
  DEFAULT_MAX_FILE_MB,
  FAST_LANE_BYTES,
  isSecretPath,
  isValidGangwayRef,
  MIB,
} from "../../shared/policy-rules.ts";
import { delayWithAbort, normalizeComparePath } from "../../shared/runtime-utils.ts";
import type {
  GangwaySettingsSnapshot,
  JobDestination,
  MigrationStrategy,
  PayloadEncoding,
  SupportedEncoding,
  ThrottleProfile,
  TransferDestination,
  TransferDirection,
  TransferEstimate,
  TransferJobRecord,
  TransferMode,
  TransferTransportKind,
  WorkingFileEntry,
} from "../../shared/types.ts";
import {
  ApprovalBridge,
  type ApprovalOperationBinding,
  type ApprovalRequestResult,
} from "../policy/approval.ts";
import {
  buildClassifiedError,
  classifyError,
  type ClassifiedError,
} from "../policy/error-classifier.ts";
import {
  type PolicyCaller,
  type PolicyDecision,
  PolicyGate,
} from "../policy/gate.ts";
import type { GangwayStore, JobResumeRefUpdate, JobResumeState } from "../storage.ts";
import {
  AdaptiveCongestionController,
  computeCallTimeoutMs,
  MIN_AIMD_RATE_BPS,
  negotiateEncoding,
} from "./congestion.ts";
import type {
  HostRpcClient,
  HostRpcOutput,
  TransferTransport,
  TransportProbeResult,
} from "./transport.ts";

export interface ProjectsSourceAdapter {
  listSources?(projectId: string, signal?: AbortSignal): Promise<
    readonly { readonly hostId: string; readonly path: string; readonly type?: string }[]
  >;
  addLocalPathSource(input: {
    readonly projectId: string;
    readonly hostId: string;
    readonly path: string;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly sourceId?: string | null; readonly added: boolean }>;
}

export interface TransferCoordinatorDeps {
  readonly store: GangwayStore;
  readonly transport: TransferTransport;
  readonly hostClient: HostRpcClient;
  readonly policyGate: PolicyGate;
  readonly approvalBridge?: ApprovalBridge | null;
  readonly projectsAdapter?: ProjectsSourceAdapter | null;
  readonly settingsProvider: () => GangwaySettingsSnapshot | Promise<GangwaySettingsSnapshot>;
  readonly isDoubleHop?: (sourceHostId: string, targetHostId: string) => boolean;
  readonly pollIntervalMs?: number;
  readonly maxPollIntervalMs?: number;
  readonly maxBundlePollMs?: number;
  readonly maxBundlePollAttempts?: number;
  readonly now?: () => number;
  readonly generateId?: (prefix: string) => string;
}

export interface EstimateTransferRequest {
  readonly sourceHostId: string;
  readonly sourceRepoPath: string;
  readonly targetHostId: string;
  readonly targetRepoPath: string;
  readonly mode: TransferMode;
  readonly sourceBranch?: string | null;
  readonly paths?: readonly string[];
  readonly profile?: ThrottleProfile;
  readonly signal?: AbortSignal;
}

export interface ExecuteSyncRequest {
  readonly direction: TransferDirection;
  readonly mode: TransferMode;
  readonly destination: TransferDestination;
  readonly sourceHostId: string;
  readonly sourceRepoPath: string;
  readonly targetHostId: string;
  readonly targetRepoPath: string;
  readonly sourceBranch?: string | null;
  readonly targetBranch?: string | null;
  readonly paths?: readonly string[];
  readonly dryRun?: boolean;
  readonly caller: PolicyCaller;
  readonly threadId?: string | null;
  readonly includeSecrets?: boolean;
  readonly directOverwrite?: boolean;
  readonly profile?: ThrottleProfile;
  readonly approvalRequestId?: string | null;
  readonly approvalAlreadyGranted?: boolean;
  readonly signal?: AbortSignal;
}

export interface ExecuteMigrationRequest {
  readonly strategy: MigrationStrategy;
  readonly sourceHostId: string;
  readonly sourceRepoPath: string;
  readonly targetHostId: string;
  readonly targetRepoPath: string;
  readonly sourceBranch?: string | null;
  readonly projectId?: string | null;
  readonly shallowDepth?: number;
  readonly dryRun?: boolean;
  readonly caller: PolicyCaller;
  readonly threadId?: string | null;
  readonly profile?: ThrottleProfile;
  readonly approvalRequestId?: string | null;
  readonly approvalAlreadyGranted?: boolean;
  readonly signal?: AbortSignal;
}

export type TransferExecutionStatus =
  | "completed"
  | "noop"
  | "dry_run"
  | "paused"
  | "failed"
  | "cancelled"
  | "denied"
  | "rejected"
  | "requires_ui_dialog";

export interface TransferExecutionResult {
  readonly status: TransferExecutionStatus;
  readonly job: TransferJobRecord | null;
  readonly estimate: TransferEstimate | null;
  readonly decision: PolicyDecision | null;
  readonly approval: ApprovalRequestResult | null;
  readonly error: ClassifiedError | null;
  readonly sourceRegistered: boolean;
  readonly message: string;
}

const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_MAX_POLL_INTERVAL_MS = 2_000;
const DEFAULT_MAX_BUNDLE_POLL_MS = 10 * 60 * 1000;
const DEFAULT_TRANSFER_GC_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TRANSFER_GC_MAX_BYTES = 512 * MIB;
const MAX_INSPECT_REFS = 500;
const ESTIMATE_CACHE_TTL_MS = 15_000;
const ESTIMATE_CACHE_MAX_ENTRIES = 32;
const BINARY_WIRE_OVERHEAD_ESTIMATE = 1.02;

function approxJsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return 0;
  }
}

interface CachedSyncEstimate {
  readonly estimate: TransferEstimate;
  readonly probe: TransportProbeResult;
  readonly deltaEncoding: SupportedEncoding;
  readonly srcHeadInfo: HostRpcOutput<"inspectRepo"> | null;
  readonly dstInfo: HostRpcOutput<"inspectRepo"> | null;
  readonly srcManifest: HostRpcOutput<"collectFileManifest"> | null;
  readonly controlBytes: number;
  readonly expiresAtMs: number;
}

function resolveWantRef(
  branch: string | null | undefined,
  headSha: string | null,
): string | null {
  if (!headSha) return null;
  const trimmed = branch?.trim();
  if (!trimmed || trimmed === "HEAD") return "HEAD";
  return trimmed.startsWith("refs/") ? trimmed : `refs/heads/${trimmed}`;
}

function collectProbePathsFromManifest(entries: readonly WorkingFileEntry[]): string[] {
  const out = new Set<string>();
  for (const entry of entries) {
    if (entry.isSubmodule || isSecretPath(entry.relativePathNfc)) continue;
    out.add(entry.relativePathNfc);
    if (entry.status === "R" && entry.originalPathNfc && !isSecretPath(entry.originalPathNfc)) {
      out.add(entry.originalPathNfc);
    }
  }
  return [...out];
}

function assertNoApplyConflicts(conflicts: readonly string[]): void {
  if (conflicts.length === 0) return;
  const sample = conflicts.slice(0, 10).join(", ");
  const more = conflicts.length > 10 ? ` (+${conflicts.length - 10} more)` : "";
  throw new Error(
    `CONFLICT_CAS: ${conflicts.length} file conflict(s) prevented apply: ${sample}${more}`,
  );
}

function formatErrorMessage(classified: ClassifiedError): string {
  if (classified.category === "conflict_cas" && classified.technicalDetail) {
    return `${classified.plainCause} (${classified.technicalDetail})`;
  }
  return classified.plainCause;
}

function splitIgnoreGlobs(settings: GangwaySettingsSnapshot): string[] {
  return settings.defaultIgnoreGlobs
    .map((g) => g.trim())
    .filter((g) => g.length > 0);
}

function estimateCompressedRatio(encoding: SupportedEncoding, isBundle: boolean): number {
  if (isBundle) return 1;
  if (encoding === "zstd") return 0.45;
  if (encoding === "gzip") return 0.55;
  return 1;
}

function isResumableCategory(category: ClassifiedError["category"]): boolean {
  return category === "offline" || category === "timeout";
}

function diffFileManifests(
  sourceEntries: readonly WorkingFileEntry[],
  targetEntries: readonly WorkingFileEntry[],
  options: { readonly authoritativeTarget?: boolean } = {},
): {
  readonly changedPaths: string[];
  readonly changedRawBytes: number;
  readonly knownTargetBaseOids: Record<string, string>;
  readonly expectedTargetHashes: Record<string, string | null>;
} {
  const targetByPath = new Map<string, WorkingFileEntry>();
  for (const entry of targetEntries) {
    targetByPath.set(entry.relativePathNfc, entry);
  }
  const liveSourcePaths = new Set<string>();
  for (const src of sourceEntries) {
    if (src.status !== "D" && !src.isSubmodule) {
      liveSourcePaths.add(src.relativePathNfc);
    }
  }

  const changedPaths: string[] = [];
  const changedSet = new Set<string>();
  let changedRawBytes = 0;
  const knownTargetBaseOids: Record<string, string> = {};
  const expectedTargetHashes: Record<string, string | null> = {};

  const pushChanged = (p: string) => {
    if (!changedSet.has(p)) {
      changedSet.add(p);
      changedPaths.push(p);
    }
  };

  for (const src of sourceEntries) {
    if (src.isSubmodule || isSecretPath(src.relativePathNfc)) continue;
    const dst = targetByPath.get(src.relativePathNfc);

    if (src.status === "D") {
      if (dst && dst.status === "D") {
        continue;
      }
      if (!dst && options.authoritativeTarget) {
        continue;
      }
      pushChanged(src.relativePathNfc);
      expectedTargetHashes[src.relativePathNfc] = dst?.sha256 ?? null;
      continue;
    }

    const sameOnTarget =
      dst &&
      dst.status !== "D" &&
      src.sha256 !== null &&
      dst.sha256 === src.sha256 &&
      src.mode === dst.mode;

    if (!sameOnTarget) {
      pushChanged(src.relativePathNfc);
      changedRawBytes += src.sizeBytes;
      if (dst?.baseBlobOid) {
        knownTargetBaseOids[src.relativePathNfc] = dst.baseBlobOid;
      }
      expectedTargetHashes[src.relativePathNfc] = dst?.sha256 ?? null;
    }

    // Rename records must also delete the previous path on the target unless
    // another live source entry now occupies it.
    if (
      src.status === "R" &&
      src.originalPathNfc &&
      !isSecretPath(src.originalPathNfc) &&
      !liveSourcePaths.has(src.originalPathNfc)
    ) {
      const dstOrig = targetByPath.get(src.originalPathNfc);
      const shouldDeleteOrig =
        (dstOrig && dstOrig.status !== "D") ||
        (!dstOrig && !options.authoritativeTarget);
      if (shouldDeleteOrig) {
        pushChanged(src.originalPathNfc);
        expectedTargetHashes[src.originalPathNfc] = dstOrig?.sha256 ?? null;
      }
    }
  }

  return {
    changedPaths,
    changedRawBytes,
    knownTargetBaseOids,
    expectedTargetHashes,
  };
}

function toFileDeltaDestination(
  destination: TransferDestination,
): "isolated_worktree" | "staging_patch" {
  // Never overwrite a working tree directly via generic sync destination;
  // `isolated_ref` maps safely to a non-destructive `staging_patch`.
  return destination === "isolated_worktree" ? "isolated_worktree" : "staging_patch";
}

function isAbortError(err: unknown): boolean {
  if (err instanceof Error && err.name === "AbortError") return true;
  if (err instanceof Error && /cancelled|canceled|aborted/i.test(err.message)) return true;
  return false;
}

/**
 * Unified directed `SourceHost -> TargetHost` coordinator for incremental
 * commit bundles, deduplicated working-tree deltas, zero-GitHub migrations,
 * exact chunk resume, cancellation, traffic accounting, and safe GC.
 */
export class TransferCoordinator {
  private readonly store: GangwayStore;
  private readonly transport: TransferTransport;
  private readonly hostClient: HostRpcClient;
  private readonly policyGate: PolicyGate;
  private readonly approvalBridge: ApprovalBridge | null;
  private readonly projectsAdapter: ProjectsSourceAdapter | null;
  private readonly settingsProvider: () => GangwaySettingsSnapshot | Promise<GangwaySettingsSnapshot>;
  private readonly isDoubleHop: (sourceHostId: string, targetHostId: string) => boolean;
  private readonly pollIntervalMs: number;
  private readonly maxPollIntervalMs: number;
  private readonly maxBundlePollMs: number;
  private readonly maxBundlePollAttempts: number | null;
  private readonly now: () => number;
  private readonly generateId: (prefix: string) => string;

  private readonly activeControllers = new Map<string, AbortController>();
  private readonly estimateCache = new Map<string, CachedSyncEstimate>();

  private buildEstimateCacheKey(req: EstimateTransferRequest): string {
    const pathsKey = req.paths ? [...req.paths].sort().join("\0") : "";
    return [
      req.sourceHostId,
      normalizeComparePath(req.sourceRepoPath),
      req.targetHostId,
      normalizeComparePath(req.targetRepoPath),
      req.mode,
      req.sourceBranch ?? "",
      req.profile ?? "",
      pathsKey,
    ].join("|");
  }

  private getWireOverheadMultiplier(sourceHostId: string, targetHostId: string): number | undefined {
    if (this.transport.kind !== "http-binary-relay") return undefined;
    if (
      this.transport.isBinaryLikelyActive &&
      !this.transport.isBinaryLikelyActive(sourceHostId, targetHostId)
    ) {
      return undefined;
    }
    return BINARY_WIRE_OVERHEAD_ESTIMATE;
  }

  private getEstimatedTransportKind(
    sourceHostId: string,
    targetHostId: string,
  ): TransferTransportKind {
    if (
      this.transport.kind === "http-binary-relay" &&
      (!this.transport.isBinaryLikelyActive ||
        this.transport.isBinaryLikelyActive(sourceHostId, targetHostId))
    ) {
      return "http-binary-relay";
    }
    return "bb-host-rpc";
  }

  private async estimateTransferInternal(
    req: EstimateTransferRequest,
    options: { readonly useCache?: boolean } = {},
  ): Promise<CachedSyncEstimate> {
    const cacheKey = this.buildEstimateCacheKey(req);
    const nowMs = this.now();
    if (options.useCache) {
      const hit = this.estimateCache.get(cacheKey);
      if (hit && hit.expiresAtMs > nowMs) {
        return hit;
      }
      if (hit) {
        this.estimateCache.delete(cacheKey);
      }
    }

    const settings = await this.settingsProvider();
    let controlBytes = 0;
    const probe = await this.transport.probe({
      sourceHostId: req.sourceHostId,
      targetHostId: req.targetHostId,
      signal: req.signal,
    });
    controlBytes += approxJsonBytes(probe.sourceCaps) + approxJsonBytes(probe.targetCaps) + 128;

    const deltaEncoding = negotiateEncoding(probe.sourceCaps, probe.targetCaps);
    const estimateEncoding: PayloadEncoding =
      req.mode === "commits" ? "git-zlib" : deltaEncoding;
    const doubleHop = this.isDoubleHop(req.sourceHostId, req.targetHostId);
    const targetMachine = this.store.getMachine(req.targetHostId);
    const wireOverheadMultiplier = this.getWireOverheadMultiplier(
      req.sourceHostId,
      req.targetHostId,
    );

    const previewDecision = this.policyGate.evaluate({
      action: "pull",
      caller: "ui",
      sourceHostId: req.sourceHostId,
      targetHostId: req.targetHostId,
      doubleHop,
      wireOverheadMultiplier,
      profile: req.profile,
      settings,
      targetMetered: targetMachine?.metered,
      rawBytes: 0,
    });

    let commitRawBytes = 0;
    let commitCount = 0;
    let approximate = false;
    let srcHeadInfo: HostRpcOutput<"inspectRepo"> | null = null;
    let dstInfo: HostRpcOutput<"inspectRepo"> | null = null;

    if (req.mode === "commits" || req.mode === "both") {
      const rpcTimeout = computeCallTimeoutMs(64 * 1024, MIN_AIMD_RATE_BPS);
      const srcReq = { repoPath: req.sourceRepoPath, includeRefs: true, maxRefs: MAX_INSPECT_REFS };
      const dstReq = { repoPath: req.targetRepoPath, includeRefs: true, maxRefs: MAX_INSPECT_REFS };
      [srcHeadInfo, dstInfo] = await Promise.all([
        this.hostClient.call(
          "inspectRepo",
          srcReq,
          { hostId: req.sourceHostId, signal: req.signal, timeoutMs: rpcTimeout },
        ),
        this.hostClient.call(
          "inspectRepo",
          dstReq,
          { hostId: req.targetHostId, signal: req.signal, timeoutMs: rpcTimeout },
        ),
      ]);
      controlBytes +=
        approxJsonBytes(srcReq) +
        approxJsonBytes(dstReq) +
        approxJsonBytes(srcHeadInfo) +
        approxJsonBytes(dstInfo);

      const srcBranch = req.sourceBranch ?? srcHeadInfo.repo.fingerprint.currentBranch ?? null;
      const wantRef = resolveWantRef(srcBranch, srcHeadInfo.repo.fingerprint.headSha);
      if (wantRef) {
        const estReq = {
          repoPath: req.sourceRepoPath,
          includeRefs: false,
          maxRefs: MAX_INSPECT_REFS,
          estimateWantRef: wantRef,
          estimateHaveShas: dstInfo.haveShas,
        };
        const estimated = await this.hostClient.call(
          "inspectRepo",
          estReq,
          { hostId: req.sourceHostId, signal: req.signal, timeoutMs: rpcTimeout },
        );
        controlBytes += approxJsonBytes(estReq) + approxJsonBytes(estimated);
        if (estimated.estimatedCommitBytes !== undefined) {
          commitRawBytes = estimated.estimatedCommitBytes;
          commitCount = estimated.estimatedCommitCount ?? (commitRawBytes > 0 ? 1 : 0);
          approximate = Boolean(estimated.estimatedCommitApproximate);
        } else {
          const srcRefEntry =
            wantRef === "HEAD"
              ? srcHeadInfo.repo.fingerprint.headSha
              : (srcHeadInfo.refs.find((r) => r.name === wantRef)?.sha ??
                srcHeadInfo.repo.fingerprint.headSha);
          const dstHasRef = srcRefEntry ? dstInfo.haveShas.includes(srcRefEntry) : true;
          if (srcRefEntry && !dstHasRef) {
            commitCount = 1;
            commitRawBytes = 4096;
            approximate = true;
          }
        }
      }
    }

    let fileRawBytes = 0;
    let fileCount = 0;
    let skippedSecretCount = 0;
    let skippedIgnoredCount = 0;
    let srcManifest: HostRpcOutput<"collectFileManifest"> | null = null;

    if (req.mode === "files" || req.mode === "both") {
      const rpcTimeout = computeCallTimeoutMs(64 * 1024, MIN_AIMD_RATE_BPS);
      const extraIgnoreGlobs = splitIgnoreGlobs(settings);
      const srcManifestReq = {
        repoPath: req.sourceRepoPath,
        ...(req.paths ? { paths: [...req.paths] } : {}),
        extraIgnoreGlobs,
        includeUntracked: true,
      };
      srcManifest = await this.hostClient.call(
        "collectFileManifest",
        srcManifestReq,
        { hostId: req.sourceHostId, signal: req.signal, timeoutMs: rpcTimeout },
      );
      controlBytes += approxJsonBytes(srcManifestReq) + approxJsonBytes(srcManifest);
      const probePaths = collectProbePathsFromManifest(srcManifest.entries);
      const dstManifest =
        probePaths.length > 0
          ? await this.hostClient.call(
              "collectFileManifest",
              {
                repoPath: req.targetRepoPath,
                baseRef: "HEAD",
                probePaths,
                extraIgnoreGlobs,
                includeUntracked: true,
              },
              { hostId: req.targetHostId, signal: req.signal, timeoutMs: rpcTimeout },
            )
          : {
              repoPath: req.targetRepoPath,
              headSha: null,
              entries: [] as WorkingFileEntry[],
              skippedSecretCount: 0,
              skippedIgnoredCount: 0,
              skippedSubmoduleCount: 0,
              truncated: false,
            };
      if (probePaths.length > 0) {
        controlBytes += approxJsonBytes(probePaths) + approxJsonBytes(dstManifest);
      }
      const diff = diffFileManifests(srcManifest.entries, dstManifest.entries, {
        authoritativeTarget: true,
      });
      fileRawBytes = diff.changedRawBytes;
      fileCount = diff.changedPaths.length;
      skippedSecretCount = srcManifest.skippedSecretCount;
      skippedIgnoredCount = srcManifest.skippedIgnoredCount;
    }

    const rawBytes = commitRawBytes + fileRawBytes;
    const estCompressed =
      Math.ceil(commitRawBytes * estimateCompressedRatio(deltaEncoding, true)) +
      Math.ceil(fileRawBytes * estimateCompressedRatio(deltaEncoding, false));

    const wireDecision = this.policyGate.evaluate({
      action: "pull",
      caller: "ui",
      sourceHostId: req.sourceHostId,
      targetHostId: req.targetHostId,
      doubleHop,
      wireOverheadMultiplier,
      profile: req.profile,
      settings,
      targetMetered: targetMachine?.metered,
      estimatedCompressedBytes: estCompressed,
    });

    const estimate: TransferEstimate = {
      rawBytes,
      estimatedCompressedBytes: estCompressed,
      estimatedWireBytes: wireDecision.estimatedWireBytes,
      encoding: estimateEncoding,
      doubleHop,
      commitCount,
      fileCount,
      skippedSecretCount,
      skippedIgnoredCount,
      fastLane: rawBytes < FAST_LANE_BYTES,
      exceedsWireGuard: wireDecision.estimatedWireBytes > previewDecision.wireGuardBytes,
      wireGuardBytes: previewDecision.wireGuardBytes,
      ...(approximate ? { approximate: true } : {}),
      transportKind: this.getEstimatedTransportKind(req.sourceHostId, req.targetHostId),
    };

    const cached: CachedSyncEstimate = {
      estimate,
      probe,
      deltaEncoding,
      srcHeadInfo,
      dstInfo,
      srcManifest,
      controlBytes,
      expiresAtMs: this.now() + ESTIMATE_CACHE_TTL_MS,
    };
    if (this.estimateCache.size >= ESTIMATE_CACHE_MAX_ENTRIES) {
      const oldestKey = this.estimateCache.keys().next().value;
      if (oldestKey !== undefined) this.estimateCache.delete(oldestKey);
    }
    this.estimateCache.set(cacheKey, cached);
    return cached;
  }

  constructor(deps: TransferCoordinatorDeps) {
    this.store = deps.store;
    this.transport = deps.transport;
    this.hostClient = deps.hostClient;
    this.policyGate = deps.policyGate;
    this.approvalBridge = deps.approvalBridge ?? null;
    this.projectsAdapter = deps.projectsAdapter ?? null;
    this.settingsProvider = deps.settingsProvider;
    this.isDoubleHop = deps.isDoubleHop ?? ((src, dst) => src !== dst);
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxPollIntervalMs =
      deps.maxPollIntervalMs ?? Math.max(this.pollIntervalMs, DEFAULT_MAX_POLL_INTERVAL_MS);
    this.maxBundlePollMs = deps.maxBundlePollMs ?? DEFAULT_MAX_BUNDLE_POLL_MS;
    this.maxBundlePollAttempts = deps.maxBundlePollAttempts ?? null;
    this.now = deps.now ?? (() => Date.now());
    this.generateId = deps.generateId ?? ((prefix) => `${prefix}_${randomUUID().slice(0, 12)}`);
  }

  async estimateTransfer(req: EstimateTransferRequest): Promise<TransferEstimate> {
    const cached = await this.estimateTransferInternal(req, { useCache: false });
    return cached.estimate;
  }

  async executeSync(req: ExecuteSyncRequest): Promise<TransferExecutionResult> {
    const settings = await this.settingsProvider();
    const doubleHop = this.isDoubleHop(req.sourceHostId, req.targetHostId);
    const targetMachine = this.store.getMachine(req.targetHostId);

    // Gate 1: upfront structural policy check (blocks agent directOverwrite/secrets immediately).
    const initialDecision = this.policyGate.evaluate({
      action: req.direction,
      caller: req.caller,
      sourceHostId: req.sourceHostId,
      targetHostId: req.targetHostId,
      targetRepoPath: req.targetRepoPath,
      destination: req.directOverwrite ? "direct_worktree" : req.destination,
      directOverwrite: req.directOverwrite,
      includeSecrets: req.includeSecrets,
      paths: req.paths,
      doubleHop,
      profile: req.profile,
      settings,
      targetMetered: targetMachine?.metered,
      approvalAlreadyGranted: req.approvalAlreadyGranted,
      rawBytes: 0,
    });

    if (!initialDecision.allowed && !initialDecision.requiresApproval) {
      return {
        status: "denied",
        job: null,
        estimate: null,
        decision: initialDecision,
        approval: null,
        error: initialDecision.classifiedError,
        sourceRegistered: false,
        message: initialDecision.reasons.join(" ") || "Action denied by policy.",
      };
    }

    const estimateReq: EstimateTransferRequest = {
      sourceHostId: req.sourceHostId,
      sourceRepoPath: req.sourceRepoPath,
      targetHostId: req.targetHostId,
      targetRepoPath: req.targetRepoPath,
      mode: req.mode,
      sourceBranch: req.sourceBranch,
      paths: req.paths,
      profile: req.profile,
      signal: req.signal,
    };
    let cachedEst: CachedSyncEstimate;
    try {
      // Reuse a fresh dryRun estimate (<=15s TTL) on non-dryRun syncs to avoid duplicate RPCs.
      cachedEst = await this.estimateTransferInternal(estimateReq, {
        useCache: !req.dryRun,
      });
    } catch (err) {
      const classified = classifyError(err);
      return {
        status: "failed",
        job: null,
        estimate: null,
        decision: initialDecision,
        approval: null,
        error: classified,
        sourceRegistered: false,
        message: formatErrorMessage(classified),
      };
    }
    const estimate = cachedEst.estimate;
    const wireOverheadMultiplier = this.getWireOverheadMultiplier(
      req.sourceHostId,
      req.targetHostId,
    );

    let effectiveDestination: JobDestination = req.directOverwrite
      ? "direct_worktree"
      : req.destination;
    let effectiveDirectOverwrite =
      Boolean(req.directOverwrite) && req.caller !== "agent";

    const wireDecision = this.policyGate.evaluate({
      action: req.direction,
      caller: req.caller,
      sourceHostId: req.sourceHostId,
      targetHostId: req.targetHostId,
      targetRepoPath: req.targetRepoPath,
      destination: effectiveDestination,
      directOverwrite: effectiveDirectOverwrite,
      includeSecrets: req.includeSecrets,
      paths: req.paths,
      doubleHop,
      wireOverheadMultiplier,
      profile: req.profile,
      settings,
      targetMetered: targetMachine?.metered,
      estimatedCompressedBytes: estimate.estimatedCompressedBytes,
      approvalAlreadyGranted: req.approvalAlreadyGranted,
    });

    if (req.dryRun) {
      return {
        status: "dry_run",
        job: null,
        estimate,
        decision: wireDecision,
        approval: null,
        error: null,
        sourceRegistered: false,
        message: `Dry run complete: ${estimate.commitCount} commit ref(s), ${estimate.fileCount} file(s), ~${estimate.estimatedWireBytes} wire bytes.`,
      };
    }

    if (!wireDecision.allowed) {
      if (wireDecision.requiresApproval && this.approvalBridge) {
        const approvalBinding: ApprovalOperationBinding = {
          action: effectiveDirectOverwrite ? "direct_apply" : req.direction,
          sourceHostId: req.sourceHostId,
          sourceRepoPath: req.sourceRepoPath,
          targetHostId: req.targetHostId,
          targetRepoPath: req.targetRepoPath,
          mode: req.mode,
          destination: effectiveDestination,
          sourceBranch: req.sourceBranch ?? null,
          targetBranch: req.targetBranch ?? null,
          paths: req.paths ?? null,
          directOverwrite: effectiveDirectOverwrite,
          includeSecrets: req.includeSecrets,
        };
        if (req.approvalRequestId) {
          const consumed = this.approvalBridge.consumeApprovedRequest({
            requestId: req.approvalRequestId,
            binding: approvalBinding,
          });
          if (!consumed.ok) {
            const err = buildClassifiedError("policy_denied", consumed.message);
            return {
              status: "denied",
              job: null,
              estimate,
              decision: wireDecision,
              approval: null,
              error: err,
              sourceRegistered: false,
              message: consumed.message,
            };
          }
          if (consumed.fallbackIsolated) {
            effectiveDestination = "isolated_worktree";
            effectiveDirectOverwrite = false;
          }
        } else {
          const approval = await this.approvalBridge.requestApproval({
            action: effectiveDirectOverwrite ? "direct_apply" : "transfer",
            tier: wireDecision.tier,
            sourceHostId: req.sourceHostId,
            targetHostId: req.targetHostId,
            destination: effectiveDestination,
            summary: `${req.direction.toUpperCase()} (${req.mode}) from ${req.sourceHostId} to ${req.targetHostId}`,
            estimatedWireBytes: wireDecision.estimatedWireBytes,
            fileCount: estimate.fileCount,
            commitCount: estimate.commitCount,
            samplePaths: req.paths ?? [],
            reasons: wireDecision.reasons,
            threadId: req.threadId,
            binding: approvalBinding,
            signal: req.signal,
          });
          if (approval.status !== "approved") {
            if (approval.fallbackIsolated && effectiveDirectOverwrite) {
              return this.executeSync({
                ...req,
                destination: "isolated_worktree",
                directOverwrite: false,
                approvalRequestId: undefined,
                approvalAlreadyGranted: true,
              });
            }
            return {
              status: approval.status,
              job: null,
              estimate,
              decision: wireDecision,
              approval,
              error: wireDecision.classifiedError,
              sourceRegistered: false,
              message: approval.decision.reason ?? `Transfer ${approval.status}.`,
            };
          }
        }
      } else {
        return {
          status: "denied",
          job: null,
          estimate,
          decision: wireDecision,
          approval: null,
          error: wireDecision.classifiedError,
          sourceRegistered: false,
          message: wireDecision.reasons.join(" ") || "Transfer requires approval.",
        };
      }
    }

    // Begin actual sync job (consume/invalidate cached estimate so subsequent syncs re-probe).
    this.estimateCache.delete(this.buildEstimateCacheKey(estimateReq));
    const jobId = this.generateId("job");
    const startedAtMs = this.now();
    const probe = cachedEst.probe;
    const deltaEncoding = cachedEst.deltaEncoding;
    let jobEncoding: PayloadEncoding = req.mode === "commits" ? "git-zlib" : deltaEncoding;
    let usedTransportKind: TransferTransportKind = this.transport.kind;
    let controlBytesAcc = cachedEst.controlBytes;
    const congestion = new AdaptiveCongestionController({
      profile: wireDecision.effectiveProfile,
      doubleHop,
      sourceMaxChunkBytes: probe.sourceCaps.maxChunkBytes,
      targetMaxChunkBytes: probe.targetCaps.maxChunkBytes,
      meteredSoftConfirmMb: settings.meteredWireGuardMb,
    });
    congestion.recordProbe({ rttMs: probe.rttMs, throughputBps: probe.throughputBps });

    const initialResumeState: JobResumeState = {
      kind: "sync",
      doubleHop,
      commitPending: req.mode === "commits" || req.mode === "both",
      filePending: req.mode === "files" || req.mode === "both",
      deltaEncoding,
      ledgerRecorded: false,
    };

    const job = this.store.createSyncJob(
      {
        jobId,
        direction: req.direction,
        mode: req.mode,
        destination: effectiveDestination,
        sourceHostId: req.sourceHostId,
        sourceRepoPath: req.sourceRepoPath,
        targetHostId: req.targetHostId,
        targetRepoPath: req.targetRepoPath,
        sourceBranch: req.sourceBranch ?? null,
        targetRef: null,
        worktreePath: null,
        phase: "probing",
        encoding: jobEncoding,
        transportKind: usedTransportKind,
        chunkSizeBytes: congestion.getPlan(estimate.rawBytes).chunkSizeBytes,
        totalChunks: 0,
        completedChunks: 0,
        rawBytes: 0,
        wireBytesTransferred: 0,
        errorCategory: null,
        errorMessage: null,
        createdAtMs: startedAtMs,
        updatedAtMs: startedAtMs,
        completedAtMs: null,
      },
      initialResumeState,
    );

    const controller = new AbortController();
    const onParentAbort = () => controller.abort(req.signal?.reason);
    if (req.signal?.aborted) {
      controller.abort(req.signal.reason);
    }
    req.signal?.addEventListener("abort", onParentAbort, { once: true });
    this.activeControllers.set(jobId, controller);

    let accumulatedRawBytes = 0;
    let accumulatedPayloadBytes = 0;
    let accumulatedWireBytes = 0;
    let inflightRawBytes = 0;
    let inflightWireBytes = 0;
    let totalChunksAcc = 0;
    let completedChunksAcc = 0;
    let ledgerRecorded = false;
    let state: JobResumeState = initialResumeState;
    let targetRefFinal: string | null = null;
    let worktreePathFinal: string | null = null;
    let commitNoop = true;
    let fileNoop = true;
    let terminalJobCleanup = false;

    try {
      // ---- Commit Layer ----
      if (req.mode === "commits" || req.mode === "both") {
        this.store.updateSyncJob(jobId, { phase: "packing" });
        const rpcTimeout = computeCallTimeoutMs(64 * 1024, MIN_AIMD_RATE_BPS);
        let targetInfo = cachedEst.dstInfo;
        let sourceInfo = cachedEst.srcHeadInfo;
        if (!targetInfo || !sourceInfo) {
          [targetInfo, sourceInfo] = await Promise.all([
            this.hostClient.call(
              "inspectRepo",
              { repoPath: req.targetRepoPath, includeRefs: true, maxRefs: MAX_INSPECT_REFS },
              { hostId: req.targetHostId, signal: controller.signal, timeoutMs: rpcTimeout },
            ),
            this.hostClient.call(
              "inspectRepo",
              { repoPath: req.sourceRepoPath, includeRefs: true, maxRefs: MAX_INSPECT_REFS },
              { hostId: req.sourceHostId, signal: controller.signal, timeoutMs: rpcTimeout },
            ),
          ]);
          controlBytesAcc += approxJsonBytes(targetInfo) + approxJsonBytes(sourceInfo) + 256;
        }

        const sourceBranch =
          req.sourceBranch ?? sourceInfo.repo.fingerprint.currentBranch ?? null;
        const shortSha =
          sourceInfo.repo.fingerprint.headSha?.slice(0, 12) ?? "0000000";
        const wantRef = resolveWantRef(sourceBranch, sourceInfo.repo.fingerprint.headSha);

        let bundleRawBytes = 0;
        let bundleUncompressedBytes = 0;
        let bundleEmpty = wantRef === null;
        let bundleSha256: string | null = null;

        if (wantRef !== null) {
          const startBundleReq = {
            jobId,
            repoPath: req.sourceRepoPath,
            wantRefs: [wantRef],
            haveShas: targetInfo.haveShas,
          };
          const startBundle = await this.hostClient.call(
            "startBundleJob",
            startBundleReq,
            { hostId: req.sourceHostId, signal: controller.signal, timeoutMs: rpcTimeout },
          );
          controlBytesAcc += approxJsonBytes(startBundleReq) + approxJsonBytes(startBundle);

          bundleRawBytes = startBundle.rawBytes;
          bundleUncompressedBytes = startBundle.rawBytes;
          bundleEmpty = startBundle.empty;

          if (!bundleEmpty) {
            const finalStatus = await this.pollBundleJob(
              req.sourceHostId,
              jobId,
              controller.signal,
            );
            bundleRawBytes = finalStatus.rawBytes;
            bundleUncompressedBytes = finalStatus.uncompressedBytes ?? finalStatus.rawBytes;
            bundleEmpty = finalStatus.empty || bundleRawBytes === 0;
            bundleSha256 = finalStatus.bundleSha256;
          }
        }

        if (bundleEmpty) {
          state = {
            ...state,
            commitPending: false,
            bundleTransferred: true,
            bundleApplied: true,
            bundleRawBytes: 0,
            bundleUncompressedBytes: 0,
            bundleSha256: null,
          };
          this.store.setJobResumeState(jobId, state);
        } else {
          if (!bundleSha256) {
            throw new Error(`Bundle job ${jobId} finished without a bundleSha256 digest.`);
          }
          commitNoop = false;
          const targetRef = buildGangwayRef(req.sourceHostId, sourceBranch, shortSha);
          if (!isValidGangwayRef(targetRef)) {
            throw new Error(`Invalid target Gangway ref: ${targetRef}`);
          }
          targetRefFinal = targetRef;
          const existingTargetRef = targetInfo.refs.find((r) => r.name === targetRef);
          const refUpdates: JobResumeRefUpdate[] = [
            {
              sourceRef: wantRef!,
              targetRef,
              expectedOldSha: existingTargetRef?.sha ?? null,
            },
          ];

          state = {
            ...state,
            bundleTransferred: false,
            bundleApplied: false,
            bundleRawBytes,
            bundleUncompressedBytes,
            bundleSha256,
            refUpdates,
          };
          this.store.updateSyncJob(jobId, {
            phase: "transferring",
            targetRef,
            encoding: "git-zlib",
            resumeState: state,
          });
          jobEncoding = "git-zlib";

          const xfer = await this.transport.transferArtifact({
            jobId,
            artifactKind: "bundle",
            sourceHostId: req.sourceHostId,
            targetHostId: req.targetHostId,
            totalBytes: bundleRawBytes,
            doubleHop,
            store: this.store,
            congestion,
            signal: controller.signal,
            onProgress: (p) => {
              inflightRawBytes = p.rawBytesTransferred;
              inflightWireBytes = p.wireBytesTransferred;
              this.store.updateSyncJob(jobId, {
                phase: "transferring",
                totalChunks: totalChunksAcc + p.totalChunks,
                completedChunks: completedChunksAcc + p.completedChunks,
                rawBytes: accumulatedPayloadBytes + p.rawBytesTransferred,
                wireBytesTransferred: accumulatedWireBytes + p.wireBytesTransferred,
                chunkSizeBytes: p.chunkSizeBytes,
              });
            },
          });

          usedTransportKind = xfer.transportKind ?? this.transport.kind;
          accumulatedPayloadBytes += xfer.rawBytesTransferred;
          accumulatedRawBytes +=
            xfer.rawBytesTransferred > 0
              ? Math.max(bundleUncompressedBytes, xfer.rawBytesTransferred)
              : 0;
          accumulatedWireBytes += xfer.wireBytesTransferred;
          inflightRawBytes = 0;
          inflightWireBytes = 0;
          totalChunksAcc += xfer.totalChunks;
          completedChunksAcc += xfer.completedChunks;

          state = { ...state, bundleTransferred: true };
          this.store.updateSyncJob(jobId, {
            phase: "applying",
            transportKind: usedTransportKind,
            rawBytes: accumulatedPayloadBytes,
            wireBytesTransferred: accumulatedWireBytes,
            totalChunks: totalChunksAcc,
            completedChunks: completedChunksAcc,
            chunkSizeBytes: xfer.chunkSizeBytes,
            resumeState: state,
          });

          const applyTimeout = computeCallTimeoutMs(bundleRawBytes, MIN_AIMD_RATE_BPS);
          const applyReq = {
            jobId,
            repoPath: req.targetRepoPath,
            expectedBundleSha256: bundleSha256,
            refUpdates: [...refUpdates],
          };
          const applyRes = await this.hostClient.call(
            "applyBundle",
            applyReq,
            { hostId: req.targetHostId, signal: controller.signal, timeoutMs: applyTimeout },
          );
          controlBytesAcc += approxJsonBytes(applyReq) + approxJsonBytes(applyRes);

          state = { ...state, bundleApplied: true };
          this.store.setJobResumeState(jobId, state);
        }
      }

      // ---- File Layer ----
      if (req.mode === "files" || req.mode === "both") {
        this.store.updateSyncJob(jobId, { phase: "packing" });
        const rpcTimeout = computeCallTimeoutMs(64 * 1024, MIN_AIMD_RATE_BPS);
        const extraIgnoreGlobs = splitIgnoreGlobs(settings);

        const srcManifest =
          cachedEst.srcManifest ??
          (await this.hostClient.call(
            "collectFileManifest",
            {
              repoPath: req.sourceRepoPath,
              ...(req.paths ? { paths: [...req.paths] } : {}),
              extraIgnoreGlobs,
              includeUntracked: true,
            },
            { hostId: req.sourceHostId, signal: controller.signal, timeoutMs: rpcTimeout },
          ));
        const probePaths = collectProbePathsFromManifest(srcManifest.entries);
        const targetBaseRef =
          effectiveDestination === "isolated_worktree" ? (targetRefFinal ?? "HEAD") : undefined;
        const dstManifest =
          probePaths.length > 0
            ? await this.hostClient.call(
                "collectFileManifest",
                {
                  repoPath: req.targetRepoPath,
                  ...(targetBaseRef ? { baseRef: targetBaseRef } : {}),
                  probePaths,
                  extraIgnoreGlobs,
                  includeUntracked: true,
                },
                { hostId: req.targetHostId, signal: controller.signal, timeoutMs: rpcTimeout },
              )
            : {
                repoPath: req.targetRepoPath,
                headSha: null,
                entries: [] as WorkingFileEntry[],
                skippedSecretCount: 0,
                skippedIgnoredCount: 0,
                skippedSubmoduleCount: 0,
                truncated: false,
              };
        if (probePaths.length > 0) {
          controlBytesAcc += approxJsonBytes(probePaths) + approxJsonBytes(dstManifest);
        }

        const diff = diffFileManifests(srcManifest.entries, dstManifest.entries, {
          authoritativeTarget: true,
        });
        if (diff.changedPaths.length === 0) {
          state = {
            ...state,
            filePending: false,
            deltaTransferred: true,
            deltaApplied: true,
          };
          this.store.setJobResumeState(jobId, state);
        } else {
          fileNoop = false;
          const packReq = {
            jobId,
            repoPath: req.sourceRepoPath,
            paths: diff.changedPaths,
            knownTargetBaseOids: diff.knownTargetBaseOids,
            preferredEncoding: deltaEncoding,
            maxFileBytes: Math.floor((settings.maxFileMb || DEFAULT_MAX_FILE_MB) * MIB),
          };
          const packed = await this.hostClient.call(
            "packFileDelta",
            packReq,
            { hostId: req.sourceHostId, signal: controller.signal, timeoutMs: rpcTimeout },
          );
          controlBytesAcc += approxJsonBytes(packReq) + approxJsonBytes(packed);
          jobEncoding = packed.encoding;

          state = {
            ...state,
            deltaTransferred: false,
            deltaApplied: false,
            deltaRawBytes: packed.rawBytes,
            deltaPackedBytes: packed.packedBytes,
            deltaSha256: packed.artifactSha256,
            deltaEncoding: packed.encoding,
            filePaths: diff.changedPaths,
            expectedTargetHashes: diff.expectedTargetHashes,
          };
          this.store.updateSyncJob(jobId, {
            phase: "transferring",
            encoding: packed.encoding,
            resumeState: state,
          });

          const xfer = await this.transport.transferArtifact({
            jobId,
            artifactKind: "delta",
            sourceHostId: req.sourceHostId,
            targetHostId: req.targetHostId,
            totalBytes: packed.packedBytes,
            doubleHop,
            store: this.store,
            congestion,
            signal: controller.signal,
            onProgress: (p) => {
              inflightRawBytes = p.rawBytesTransferred;
              inflightWireBytes = p.wireBytesTransferred;
              this.store.updateSyncJob(jobId, {
                phase: "transferring",
                totalChunks: totalChunksAcc + p.totalChunks,
                completedChunks: completedChunksAcc + p.completedChunks,
                rawBytes: accumulatedPayloadBytes + p.rawBytesTransferred,
                wireBytesTransferred: accumulatedWireBytes + p.wireBytesTransferred,
                chunkSizeBytes: p.chunkSizeBytes,
              });
            },
          });

          usedTransportKind = xfer.transportKind ?? this.transport.kind;
          accumulatedPayloadBytes += xfer.rawBytesTransferred;
          accumulatedRawBytes +=
            xfer.rawBytesTransferred > 0 ? packed.rawBytes : 0;
          accumulatedWireBytes += xfer.wireBytesTransferred;
          inflightRawBytes = 0;
          inflightWireBytes = 0;
          totalChunksAcc += xfer.totalChunks;
          completedChunksAcc += xfer.completedChunks;

          state = { ...state, deltaTransferred: true };
          this.store.updateSyncJob(jobId, {
            phase: "applying",
            transportKind: usedTransportKind,
            rawBytes: accumulatedPayloadBytes,
            wireBytesTransferred: accumulatedWireBytes,
            totalChunks: totalChunksAcc,
            completedChunks: completedChunksAcc,
            chunkSizeBytes: xfer.chunkSizeBytes,
            resumeState: state,
          });

          if (effectiveDestination === "isolated_worktree") {
            const worktreeId = this.generateId("wt");
            const baseRef = targetRefFinal ?? "HEAD";
            const createdWt = await this.hostClient.call(
              "createIsolatedWorktree",
              {
                worktreeId,
                jobId,
                repoPath: req.targetRepoPath,
                baseRef,
              },
              { hostId: req.targetHostId, signal: controller.signal, timeoutMs: rpcTimeout },
            );
            worktreePathFinal = createdWt.worktreePath;
            this.store.upsertWorktree({
              worktreeId: createdWt.worktreeId,
              jobId,
              hostId: req.targetHostId,
              repoPath: createdWt.repoPath,
              worktreePath: createdWt.worktreePath,
              refName: createdWt.refName,
              headSha: createdWt.headSha,
              createdAtMs: createdWt.createdAtMs,
              managedByGangway: true,
            });
            state = { ...state, targetWorktreePath: worktreePathFinal };
            this.store.updateSyncJob(jobId, {
              worktreePath: worktreePathFinal,
              resumeState: state,
            });
          }

          const applyResult = await this.hostClient.call(
            "applyFileDelta",
            {
              jobId,
              repoPath: req.targetRepoPath,
              ...(worktreePathFinal ? { targetWorktreePath: worktreePathFinal } : {}),
              expectedArtifactSha256: packed.artifactSha256,
              encoding: packed.encoding,
              destination: effectiveDirectOverwrite
                ? "direct_worktree"
                : toFileDeltaDestination(
                    effectiveDestination === "direct_worktree"
                      ? "staging_patch"
                      : effectiveDestination,
                  ),
              expectedTargetHashes: diff.expectedTargetHashes,
            },
            { hostId: req.targetHostId, signal: controller.signal, timeoutMs: rpcTimeout },
          );
          controlBytesAcc += approxJsonBytes(applyResult) + 256;
          assertNoApplyConflicts(applyResult.conflicts);

          state = { ...state, deltaApplied: true };
          this.store.setJobResumeState(jobId, state);
        }
      }

      // Completed!
      terminalJobCleanup = true;
      const finishedMs = this.now();
      const updatedJob = this.store.updateSyncJob(jobId, {
        phase: "completed",
        encoding: jobEncoding,
        transportKind: usedTransportKind,
        targetRef: targetRefFinal,
        worktreePath: worktreePathFinal,
        rawBytes: accumulatedPayloadBytes,
        wireBytesTransferred: accumulatedWireBytes,
        totalChunks: totalChunksAcc,
        completedChunks: completedChunksAcc,
        completedAtMs: finishedMs,
        errorCategory: null,
        errorMessage: null,
        resumeState: { ...state, ledgerRecorded: true },
      })!;

      this.store.recordTraffic({
        jobId,
        sourceHostId: req.sourceHostId,
        targetHostId: req.targetHostId,
        mode: req.mode,
        encoding: updatedJob.encoding,
        transportKind: usedTransportKind,
        doubleHop,
        rawBytes: accumulatedRawBytes,
        payloadBytes: accumulatedPayloadBytes,
        wireBytes: accumulatedWireBytes,
        controlBytes: controlBytesAcc,
        durationMs: Math.max(0, finishedMs - startedAtMs),
      });
      ledgerRecorded = true;

      const isNoop = commitNoop && fileNoop;
      return {
        status: isNoop ? "noop" : "completed",
        job: updatedJob,
        estimate,
        decision: wireDecision,
        approval: null,
        error: null,
        sourceRegistered: false,
        message: isNoop
          ? "Already up to date (0 B transferred)."
          : `Sync completed (${accumulatedPayloadBytes} payload B / ${accumulatedWireBytes} wire B, ${usedTransportKind}).`,
      };
    } catch (err) {
      const classified = classifyError(err);
      const isCancelled = isAbortError(err) || classified.category === "cancelled";
      const hasResumeArtifact = Boolean(state.bundleSha256 || state.deltaSha256);
      const nextPhase = isCancelled
        ? "cancelled"
        : isResumableCategory(classified.category) && hasResumeArtifact
          ? "paused"
          : "failed";
      if (nextPhase === "cancelled") {
        terminalJobCleanup = true;
      }

      const currentJob = this.store.getSyncJob(jobId);
      const loggedPayload = Math.max(
        accumulatedPayloadBytes + inflightRawBytes,
        currentJob?.rawBytes ?? 0,
      );
      const loggedRaw = Math.max(accumulatedRawBytes + inflightRawBytes, loggedPayload);
      const loggedWire = Math.max(
        accumulatedWireBytes + inflightWireBytes,
        currentJob?.wireBytesTransferred ?? 0,
      );
      const errorMessage = formatErrorMessage(classified);

      const updatedJob = this.store.updateSyncJob(jobId, {
        phase: nextPhase,
        transportKind: usedTransportKind,
        rawBytes: loggedPayload,
        wireBytesTransferred: loggedWire,
        errorCategory: isCancelled ? "cancelled" : classified.category,
        errorMessage,
        resumeState: { ...state, ledgerRecorded: true },
      });

      if (!ledgerRecorded) {
        this.store.recordTraffic({
          jobId,
          sourceHostId: req.sourceHostId,
          targetHostId: req.targetHostId,
          mode: req.mode,
          encoding: updatedJob?.encoding ?? job.encoding,
          transportKind: usedTransportKind,
          doubleHop,
          rawBytes: loggedRaw,
          payloadBytes: loggedPayload,
          wireBytes: loggedWire,
          controlBytes: controlBytesAcc,
          durationMs: Math.max(0, this.now() - startedAtMs),
        });
      }

      return {
        status: nextPhase,
        job: updatedJob,
        estimate,
        decision: wireDecision,
        approval: null,
        error: classified,
        sourceRegistered: false,
        message: errorMessage,
      };
    } finally {
      req.signal?.removeEventListener("abort", onParentAbort);
      this.activeControllers.delete(jobId);
      await this.runGarbageCollection(
        [req.sourceHostId, req.targetHostId],
        terminalJobCleanup ? [jobId] : [],
      );
    }
  }

  async executeMigration(req: ExecuteMigrationRequest): Promise<TransferExecutionResult> {
    const settings = await this.settingsProvider();
    const doubleHop = this.isDoubleHop(req.sourceHostId, req.targetHostId);
    const targetMachine = this.store.getMachine(req.targetHostId);
    const effectiveRoots =
      targetMachine && targetMachine.allowedCloneRoots.length > 0
        ? targetMachine.allowedCloneRoots
        : settings.allowedCloneRoots;

    const initialDecision = this.policyGate.evaluate({
      action: "migrate",
      caller: req.caller,
      sourceHostId: req.sourceHostId,
      targetHostId: req.targetHostId,
      targetRepoPath: req.targetRepoPath,
      destination: "isolated_worktree",
      doubleHop,
      profile: req.profile,
      settings,
      machineAllowedCloneRoots: effectiveRoots,
      targetMetered: targetMachine?.metered,
      approvalAlreadyGranted: req.approvalAlreadyGranted,
      rawBytes: 0,
    });

    if (!initialDecision.allowed && !initialDecision.requiresApproval) {
      return {
        status: "denied",
        job: null,
        estimate: null,
        decision: initialDecision,
        approval: null,
        error: initialDecision.classifiedError,
        sourceRegistered: false,
        message: initialDecision.reasons.join(" ") || "Migration target path denied.",
      };
    }

    const rpcTimeoutEst = computeCallTimeoutMs(64 * 1024, MIN_AIMD_RATE_BPS);
    let probe;
    let encoding: SupportedEncoding;
    let estRawBytes = 0;
    let estCompressedBytes: number | undefined;
    let estCommitCount = 0;
    let estFileCount = 0;
    let estSamplePaths: string[] = [req.targetRepoPath];
    let prefetchedCodeOnlyPaths: string[] | null = null;
    let prefetchedBranch: string | null = null;
    let prefetchedWantRef: string | null = null;
    let prefetchedHeadSha: string | null = null;

    try {
      probe = await this.transport.probe({
        sourceHostId: req.sourceHostId,
        targetHostId: req.targetHostId,
        signal: req.signal,
      });
      encoding = negotiateEncoding(probe.sourceCaps, probe.targetCaps);

      if (req.strategy === "code_only") {
        const extraIgnoreGlobs = splitIgnoreGlobs(settings);
        const srcManifest = await this.hostClient.call(
          "collectFileManifest",
          {
            repoPath: req.sourceRepoPath,
            mode: "code_only_snapshot",
            extraIgnoreGlobs,
            includeUntracked: true,
          },
          { hostId: req.sourceHostId, signal: req.signal, timeoutMs: rpcTimeoutEst },
        );
        const safeEntries = srcManifest.entries.filter(
          (e) => !e.isSubmodule && e.status !== "D" && !isSecretPath(e.relativePathNfc),
        );
        prefetchedCodeOnlyPaths = safeEntries.map((e) => e.relativePathNfc);
        estFileCount = safeEntries.length;
        estRawBytes = safeEntries.reduce((sum, e) => sum + e.sizeBytes, 0);
        estCompressedBytes = Math.ceil(estRawBytes * estimateCompressedRatio(encoding, false));
        estSamplePaths = prefetchedCodeOnlyPaths.slice(0, 20);
      } else {
        const srcInfo = await this.hostClient.call(
          "inspectRepo",
          { repoPath: req.sourceRepoPath, includeRefs: true, maxRefs: MAX_INSPECT_REFS },
          { hostId: req.sourceHostId, signal: req.signal, timeoutMs: rpcTimeoutEst },
        );
        prefetchedHeadSha = srcInfo.repo.fingerprint.headSha;
        prefetchedBranch =
          req.sourceBranch ??
          srcInfo.repo.fingerprint.currentBranch ??
          srcInfo.repo.fingerprint.defaultBranch ??
          null;
        prefetchedWantRef = resolveWantRef(prefetchedBranch, prefetchedHeadSha);
        if (prefetchedWantRef) {
          const estimated = await this.hostClient.call(
            "inspectRepo",
            {
              repoPath: req.sourceRepoPath,
              includeRefs: false,
              maxRefs: MAX_INSPECT_REFS,
              estimateWantRef: prefetchedWantRef,
              estimateHaveShas: [],
              ...(req.strategy === "shallow" ? { estimateShallowDepth: req.shallowDepth ?? 1 } : {}),
            },
            { hostId: req.sourceHostId, signal: req.signal, timeoutMs: rpcTimeoutEst },
          );
          estRawBytes = estimated.estimatedCommitBytes ?? 0;
          estCommitCount = estimated.estimatedCommitCount ?? (estRawBytes > 0 ? 1 : 0);
        }
      }
    } catch (err) {
      const classified = classifyError(err);
      return {
        status: "failed",
        job: null,
        estimate: null,
        decision: initialDecision,
        approval: null,
        error: classified,
        sourceRegistered: false,
        message: formatErrorMessage(classified),
      };
    }

    const wireOverheadMultiplier = this.getWireOverheadMultiplier(
      req.sourceHostId,
      req.targetHostId,
    );

    const decision = this.policyGate.evaluate({
      action: "migrate",
      caller: req.caller,
      sourceHostId: req.sourceHostId,
      targetHostId: req.targetHostId,
      targetRepoPath: req.targetRepoPath,
      destination: "isolated_worktree",
      doubleHop,
      wireOverheadMultiplier,
      profile: req.profile,
      settings,
      machineAllowedCloneRoots: effectiveRoots,
      targetMetered: targetMachine?.metered,
      approvalAlreadyGranted: req.approvalAlreadyGranted,
      ...(estCompressedBytes !== undefined
        ? { estimatedCompressedBytes: estCompressedBytes }
        : { rawBytes: estRawBytes }),
    });

    const migrateEstimate: TransferEstimate = {
      rawBytes: estRawBytes,
      estimatedCompressedBytes: estCompressedBytes ?? estRawBytes,
      estimatedWireBytes: decision.estimatedWireBytes,
      encoding: req.strategy === "code_only" ? encoding : "git-zlib",
      doubleHop,
      commitCount: estCommitCount,
      fileCount: estFileCount,
      skippedSecretCount: 0,
      skippedIgnoredCount: 0,
      fastLane: estRawBytes < FAST_LANE_BYTES,
      exceedsWireGuard: decision.estimatedWireBytes > decision.wireGuardBytes,
      wireGuardBytes: decision.wireGuardBytes,
      transportKind: this.getEstimatedTransportKind(req.sourceHostId, req.targetHostId),
    };

    // Short-circuit strictly before approval, job creation, packing, writing, or source registration.
    if (req.dryRun) {
      return {
        status: "dry_run",
        job: null,
        estimate: migrateEstimate,
        decision,
        approval: null,
        error: null,
        sourceRegistered: false,
        message: `Dry run complete: ${estCommitCount} commit ref(s), ${estFileCount} file(s), ~${decision.estimatedWireBytes} wire bytes.`,
      };
    }

    if (!decision.allowed && decision.requiresApproval) {
      if (this.approvalBridge) {
        const approvalBinding: ApprovalOperationBinding = {
          action: "migrate",
          sourceHostId: req.sourceHostId,
          sourceRepoPath: req.sourceRepoPath,
          targetHostId: req.targetHostId,
          targetRepoPath: req.targetRepoPath,
          strategy: req.strategy,
          destination: "isolated_worktree",
          sourceBranch: req.sourceBranch ?? null,
        };
        if (req.approvalRequestId) {
          const consumed = this.approvalBridge.consumeApprovedRequest({
            requestId: req.approvalRequestId,
            binding: approvalBinding,
          });
          if (!consumed.ok) {
            const err = buildClassifiedError("policy_denied", consumed.message);
            return {
              status: "denied",
              job: null,
              estimate: migrateEstimate,
              decision,
              approval: null,
              error: err,
              sourceRegistered: false,
              message: consumed.message,
            };
          }
        } else {
          const approval = await this.approvalBridge.requestApproval({
            action: "migrate",
            tier: decision.tier,
            sourceHostId: req.sourceHostId,
            targetHostId: req.targetHostId,
            destination: "isolated_worktree",
            summary: `Migrate (${req.strategy}) from ${req.sourceHostId} to ${req.targetHostId}:${req.targetRepoPath}`,
            estimatedWireBytes: decision.estimatedWireBytes,
            fileCount: estFileCount,
            commitCount: estCommitCount,
            samplePaths: estSamplePaths,
            reasons: decision.reasons,
            threadId: req.threadId,
            binding: approvalBinding,
            signal: req.signal,
          });
          if (approval.status !== "approved") {
            return {
              status: approval.status,
              job: null,
              estimate: migrateEstimate,
              decision,
              approval,
              error: decision.classifiedError,
              sourceRegistered: false,
              message: approval.decision.reason ?? `Migration ${approval.status}.`,
            };
          }
        }
      } else {
        return {
          status: "denied",
          job: null,
          estimate: migrateEstimate,
          decision,
          approval: null,
          error: decision.classifiedError,
          sourceRegistered: false,
          message: decision.reasons.join(" ") || "Migration requires approval.",
        };
      }
    }

    const jobId = this.generateId("mig");
    const startedAtMs = this.now();
    const congestion = new AdaptiveCongestionController({
      profile: decision.effectiveProfile,
      doubleHop,
      sourceMaxChunkBytes: probe.sourceCaps.maxChunkBytes,
      targetMaxChunkBytes: probe.targetCaps.maxChunkBytes,
      meteredSoftConfirmMb: settings.meteredWireGuardMb,
    });
    congestion.recordProbe({ rttMs: probe.rttMs, throughputBps: probe.throughputBps });

    const mode: TransferMode = req.strategy === "code_only" ? "files" : "commits";
    const migrationEncoding: PayloadEncoding =
      req.strategy === "code_only" ? encoding : "git-zlib";
    const initialBranchForClone =
      prefetchedBranch && prefetchedBranch !== "HEAD" ? prefetchedBranch : undefined;
    const initialState: JobResumeState = {
      kind: "migrate",
      doubleHop,
      migrateStrategy: req.strategy,
      allowedCloneRoots: [...effectiveRoots],
      projectId: req.projectId ?? null,
      initialBranch: initialBranchForClone,
      dietMode: req.strategy === "shallow" || req.strategy === "code_only",
      commitPending: mode === "commits",
      filePending: mode === "files",
      deltaEncoding: encoding,
    };

    const job = this.store.createSyncJob(
      {
        jobId,
        direction: "push",
        mode,
        destination: "isolated_worktree",
        sourceHostId: req.sourceHostId,
        sourceRepoPath: req.sourceRepoPath,
        targetHostId: req.targetHostId,
        targetRepoPath: req.targetRepoPath,
        sourceBranch: req.sourceBranch ?? null,
        targetRef: null,
        worktreePath: req.targetRepoPath,
        phase: "probing",
        encoding: migrationEncoding,
        transportKind: this.transport.kind,
        chunkSizeBytes: congestion.getPlan(MIB).chunkSizeBytes,
        totalChunks: 0,
        completedChunks: 0,
        rawBytes: 0,
        wireBytesTransferred: 0,
        errorCategory: null,
        errorMessage: null,
        createdAtMs: startedAtMs,
        updatedAtMs: startedAtMs,
        completedAtMs: null,
      },
      initialState,
    );

    const controller = new AbortController();
    const onParentAbort = () => controller.abort(req.signal?.reason);
    if (req.signal?.aborted) controller.abort(req.signal.reason);
    req.signal?.addEventListener("abort", onParentAbort, { once: true });
    this.activeControllers.set(jobId, controller);

    let accumulatedRawBytes = 0;
    let accumulatedPayloadBytes = 0;
    let accumulatedWireBytes = 0;
    let usedTransportKind: TransferTransportKind = this.transport.kind;
    let totalChunksAcc = 0;
    let completedChunksAcc = 0;
    let state = initialState;
    let terminalJobCleanup = false;

    try {
      const rpcTimeout = computeCallTimeoutMs(64 * 1024, MIN_AIMD_RATE_BPS);

      if (req.strategy === "code_only") {
        const safePaths = prefetchedCodeOnlyPaths ?? [];

        if (safePaths.length > 0) {
          const packed = await this.hostClient.call(
            "packFileDelta",
            {
              jobId,
              repoPath: req.sourceRepoPath,
              paths: safePaths,
              preferredEncoding: encoding,
              maxFileBytes: Math.floor((settings.maxFileMb || DEFAULT_MAX_FILE_MB) * MIB),
            },
            { hostId: req.sourceHostId, signal: controller.signal, timeoutMs: rpcTimeout },
          );
          state = {
            ...state,
            deltaTransferred: false,
            deltaApplied: false,
            deltaRawBytes: packed.rawBytes,
            deltaPackedBytes: packed.packedBytes,
            deltaSha256: packed.artifactSha256,
            deltaEncoding: packed.encoding,
            filePaths: safePaths,
          };
          this.store.updateSyncJob(jobId, {
            phase: "transferring",
            encoding: packed.encoding,
            resumeState: state,
          });

          const xfer = await this.transport.transferArtifact({
            jobId,
            artifactKind: "delta",
            sourceHostId: req.sourceHostId,
            targetHostId: req.targetHostId,
            totalBytes: packed.packedBytes,
            doubleHop,
            store: this.store,
            congestion,
            signal: controller.signal,
            onProgress: (p) => {
              this.store.updateSyncJob(jobId, {
                phase: "transferring",
                totalChunks: p.totalChunks,
                completedChunks: p.completedChunks,
                rawBytes: p.rawBytesTransferred,
                wireBytesTransferred: p.wireBytesTransferred,
                chunkSizeBytes: p.chunkSizeBytes,
              });
            },
          });
          accumulatedPayloadBytes = xfer.rawBytesTransferred;
          accumulatedRawBytes = xfer.rawBytesTransferred > 0 ? packed.rawBytes : 0;
          accumulatedWireBytes = xfer.wireBytesTransferred;
          usedTransportKind = xfer.transportKind ?? this.transport.kind;
          totalChunksAcc = xfer.totalChunks;
          completedChunksAcc = xfer.completedChunks;

          state = { ...state, deltaTransferred: true };
          this.store.updateSyncJob(jobId, {
            phase: "applying",
            transportKind: usedTransportKind,
            chunkSizeBytes: xfer.chunkSizeBytes,
            resumeState: state,
          });

          const applyResult = await this.hostClient.call(
            "applyFileDelta",
            {
              jobId,
              repoPath: req.targetRepoPath,
              expectedArtifactSha256: packed.artifactSha256,
              encoding: packed.encoding,
              destination: "direct_worktree",
              createTargetDir: true,
              allowedCloneRoots: [...effectiveRoots],
              initGitRepo: true,
              dietMode: true,
            },
            { hostId: req.targetHostId, signal: controller.signal, timeoutMs: rpcTimeout },
          );
          assertNoApplyConflicts(applyResult.conflicts);
          state = { ...state, deltaApplied: true };
        }
      } else {
        if (prefetchedWantRef !== null) {
          const startBundle = await this.hostClient.call(
            "startBundleJob",
            {
              jobId,
              repoPath: req.sourceRepoPath,
              wantRefs: [prefetchedWantRef],
              haveShas: [],
              ...(req.strategy === "shallow" ? { shallowDepth: req.shallowDepth ?? 1 } : {}),
            },
            { hostId: req.sourceHostId, signal: controller.signal, timeoutMs: rpcTimeout },
          );

          const status = startBundle.empty
            ? {
                rawBytes: 0,
                uncompressedBytes: 0,
                empty: true,
                bundleSha256: null as string | null,
              }
            : await this.pollBundleJob(req.sourceHostId, jobId, controller.signal);

          if (!status.empty && status.rawBytes > 0) {
            if (!status.bundleSha256) {
              throw new Error(`Migration bundle job ${jobId} missing bundleSha256.`);
            }
            state = {
              ...state,
              bundleTransferred: false,
              bundleApplied: false,
              bundleRawBytes: status.rawBytes,
              bundleUncompressedBytes: status.uncompressedBytes ?? status.rawBytes,
              bundleSha256: status.bundleSha256,
            };
            this.store.updateSyncJob(jobId, { phase: "transferring", resumeState: state });

            const xfer = await this.transport.transferArtifact({
              jobId,
              artifactKind: "bundle",
              sourceHostId: req.sourceHostId,
              targetHostId: req.targetHostId,
              totalBytes: status.rawBytes,
              doubleHop,
              store: this.store,
              congestion,
              signal: controller.signal,
              onProgress: (p) => {
                this.store.updateSyncJob(jobId, {
                  phase: "transferring",
                  totalChunks: p.totalChunks,
                  completedChunks: p.completedChunks,
                  rawBytes: p.rawBytesTransferred,
                  wireBytesTransferred: p.wireBytesTransferred,
                  chunkSizeBytes: p.chunkSizeBytes,
                });
              },
            });
            accumulatedPayloadBytes = xfer.rawBytesTransferred;
            accumulatedRawBytes =
              xfer.rawBytesTransferred > 0
                ? Math.max(status.uncompressedBytes ?? status.rawBytes, xfer.rawBytesTransferred)
                : 0;
            accumulatedWireBytes = xfer.wireBytesTransferred;
            usedTransportKind = xfer.transportKind ?? this.transport.kind;
            totalChunksAcc = xfer.totalChunks;
            completedChunksAcc = xfer.completedChunks;

            state = { ...state, bundleTransferred: true };
            this.store.updateSyncJob(jobId, {
              phase: "applying",
              transportKind: usedTransportKind,
              chunkSizeBytes: xfer.chunkSizeBytes,
              resumeState: state,
            });

            const cloneTimeout = computeCallTimeoutMs(status.rawBytes, MIN_AIMD_RATE_BPS);
            await this.hostClient.call(
              "cloneFromBundle",
              {
                jobId,
                targetRepoPath: req.targetRepoPath,
                allowedCloneRoots: [...effectiveRoots],
                expectedBundleSha256: status.bundleSha256,
                ...(initialBranchForClone ? { initialBranch: initialBranchForClone } : {}),
                dietMode: req.strategy === "shallow",
              },
              { hostId: req.targetHostId, signal: controller.signal, timeoutMs: cloneTimeout },
            );
            state = { ...state, bundleApplied: true };
          }
        }
      }

      const sourceRegistered = await this.registerProjectSourceDedup(
        req.projectId ?? null,
        req.targetHostId,
        req.targetRepoPath,
        controller.signal,
      );

      terminalJobCleanup = true;
      const finishedMs = this.now();
      const updatedJob = this.store.updateSyncJob(jobId, {
        phase: "completed",
        transportKind: usedTransportKind,
        rawBytes: accumulatedPayloadBytes,
        wireBytesTransferred: accumulatedWireBytes,
        totalChunks: totalChunksAcc,
        completedChunks: completedChunksAcc,
        completedAtMs: finishedMs,
        errorCategory: null,
        errorMessage: null,
        resumeState: { ...state, ledgerRecorded: true },
      })!;

      this.store.recordTraffic({
        jobId,
        sourceHostId: req.sourceHostId,
        targetHostId: req.targetHostId,
        mode,
        encoding: updatedJob.encoding,
        transportKind: usedTransportKind,
        doubleHop,
        rawBytes: accumulatedRawBytes,
        payloadBytes: accumulatedPayloadBytes,
        wireBytes: accumulatedWireBytes,
        durationMs: Math.max(0, finishedMs - startedAtMs),
      });

      return {
        status: "completed",
        job: updatedJob,
        estimate: null,
        decision,
        approval: null,
        error: null,
        sourceRegistered,
        message: sourceRegistered
          ? `Migration (${req.strategy}) completed and project source registered.`
          : `Migration (${req.strategy}) completed.`,
      };
    } catch (err) {
      const classified = classifyError(err);
      const isCancelled = isAbortError(err) || classified.category === "cancelled";
      const hasResumeArtifact = Boolean(state.bundleSha256 || state.deltaSha256);
      const nextPhase = isCancelled
        ? "cancelled"
        : isResumableCategory(classified.category) && hasResumeArtifact
          ? "paused"
          : "failed";
      if (nextPhase === "cancelled") {
        terminalJobCleanup = true;
      }
      const currentJob = this.store.getSyncJob(jobId);
      const loggedPayload = Math.max(accumulatedPayloadBytes, currentJob?.rawBytes ?? 0);
      const loggedRaw = Math.max(accumulatedRawBytes, loggedPayload);
      const loggedWire = Math.max(accumulatedWireBytes, currentJob?.wireBytesTransferred ?? 0);

      const updatedJob = this.store.updateSyncJob(jobId, {
        phase: nextPhase,
        transportKind: usedTransportKind,
        errorCategory: isCancelled ? "cancelled" : classified.category,
        errorMessage: classified.plainCause,
        resumeState: { ...state, ledgerRecorded: true },
      });

      this.store.recordTraffic({
        jobId,
        sourceHostId: req.sourceHostId,
        targetHostId: req.targetHostId,
        mode,
        encoding: updatedJob?.encoding ?? job.encoding,
        transportKind: usedTransportKind,
        doubleHop,
        rawBytes: loggedRaw,
        payloadBytes: loggedPayload,
        wireBytes: loggedWire,
        durationMs: Math.max(0, this.now() - startedAtMs),
      });

      return {
        status: nextPhase,
        job: updatedJob,
        estimate: migrateEstimate,
        decision,
        approval: null,
        error: classified,
        sourceRegistered: false,
        message: classified.plainCause,
      };
    } finally {
      req.signal?.removeEventListener("abort", onParentAbort);
      this.activeControllers.delete(jobId);
      await this.runGarbageCollection(
        [req.sourceHostId, req.targetHostId],
        terminalJobCleanup ? [jobId] : [],
      );
    }
  }

  async resumeJob(
    jobId: string,
    options: { readonly signal?: AbortSignal; readonly profile?: ThrottleProfile } = {},
  ): Promise<TransferExecutionResult> {
    if (this.activeControllers.has(jobId)) {
      const current = this.store.getSyncJob(jobId);
      return {
        status: "paused",
        job: current,
        estimate: null,
        decision: null,
        approval: null,
        error: null,
        sourceRegistered: false,
        message: `Job "${jobId}" is already actively running.`,
      };
    }

    const job = this.store.getSyncJob(jobId);
    if (!job) {
      const err = classifyError(new Error(`Transfer job "${jobId}" was not found.`));
      return {
        status: "failed",
        job: null,
        estimate: null,
        decision: null,
        approval: null,
        error: err,
        sourceRegistered: false,
        message: `Job "${jobId}" not found.`,
      };
    }
    if (job.phase === "completed" || job.phase === "cancelled") {
      return {
        status: job.phase,
        job,
        estimate: null,
        decision: null,
        approval: null,
        error: null,
        sourceRegistered: false,
        message: `Job "${jobId}" is already ${job.phase}.`,
      };
    }

    const resumeState = this.store.getJobResumeState(jobId);
    if (!resumeState) {
      const err = classifyError(new Error(`Job "${jobId}" has no persisted resume checkpoint.`));
      const failedJob = this.store.updateSyncJob(jobId, {
        phase: "failed",
        errorCategory: err.category,
        errorMessage: err.plainCause,
      }) ?? job;
      return {
        status: "failed",
        job: failedJob,
        estimate: null,
        decision: null,
        approval: null,
        error: err,
        sourceRegistered: false,
        message: err.plainCause,
      };
    }

    const missingPreparedBundle =
      Boolean(resumeState.commitPending) &&
      !resumeState.bundleApplied &&
      (!resumeState.bundleRawBytes || !resumeState.bundleSha256);
    const missingPreparedDelta =
      Boolean(resumeState.filePending) &&
      !resumeState.deltaApplied &&
      (!resumeState.deltaPackedBytes || !resumeState.deltaSha256);
    if (missingPreparedBundle || missingPreparedDelta) {
      const err = classifyError(
        new Error(`Job "${jobId}" failed before artifacts were prepared; start a new job.`),
      );
      const failedJob = this.store.updateSyncJob(jobId, {
        phase: "failed",
        errorCategory: err.category,
        errorMessage: err.plainCause,
      }) ?? job;
      return {
        status: "failed",
        job: failedJob,
        estimate: null,
        decision: null,
        approval: null,
        error: err,
        sourceRegistered: false,
        message: err.plainCause,
      };
    }

    // Reserve synchronously before any await so concurrent resumeJob calls cannot double-enter.
    const controller = new AbortController();
    const onParentAbort = () => controller.abort(options.signal?.reason);
    if (options.signal?.aborted) controller.abort(options.signal.reason);
    options.signal?.addEventListener("abort", onParentAbort, { once: true });
    this.activeControllers.set(jobId, controller);

    const startedAtMs = this.now();
    let settings: GangwaySettingsSnapshot;
    let probe;
    try {
      settings = await this.settingsProvider();
      probe = await this.transport.probe({
        sourceHostId: job.sourceHostId,
        targetHostId: job.targetHostId,
        signal: controller.signal,
      });
    } catch (err) {
      options.signal?.removeEventListener("abort", onParentAbort);
      this.activeControllers.delete(jobId);
      const classified = classifyError(err);
      const isCancelled = isAbortError(err) || classified.category === "cancelled";
      const nextPhase = isCancelled
        ? "cancelled"
        : isResumableCategory(classified.category)
          ? "paused"
          : "failed";
      const updated = this.store.updateSyncJob(jobId, {
        phase: nextPhase,
        errorCategory: isCancelled ? "cancelled" : classified.category,
        errorMessage: formatErrorMessage(classified),
      });
      return {
        status: nextPhase,
        job: updated,
        estimate: null,
        decision: null,
        approval: null,
        error: classified,
        sourceRegistered: false,
        message: formatErrorMessage(classified),
      };
    }
    const congestion = new AdaptiveCongestionController({
      profile: options.profile ?? settings.throttleProfile,
      doubleHop: resumeState.doubleHop,
      sourceMaxChunkBytes: probe.sourceCaps.maxChunkBytes,
      targetMaxChunkBytes: probe.targetCaps.maxChunkBytes,
      meteredSoftConfirmMb: settings.meteredWireGuardMb,
    });
    congestion.recordProbe({ rttMs: probe.rttMs, throughputBps: probe.throughputBps });

    let committedDeltaRaw = 0;
    let committedDeltaWire = 0;
    let inflightDeltaRaw = 0;
    let inflightDeltaWire = 0;
    let totalChunksAcc = 0;
    let completedChunksAcc = 0;
    let state = resumeState;
    let sourceRegistered = false;

    const priorBundleChunks = state.commitPending
      ? this.store.getJobChunks(jobId, "bundle")
      : [];

    let terminalJobCleanup = false;
    try {
      const rpcTimeout = computeCallTimeoutMs(64 * 1024, MIN_AIMD_RATE_BPS);

      // Resume bundle transfer/apply if pending.
      const bundleRawBytes = state.bundleRawBytes;
      const bundleSha256 = state.bundleSha256;
      if (state.commitPending && bundleRawBytes && bundleSha256) {
        if (!state.bundleTransferred) {
          this.store.updateSyncJob(jobId, { phase: "transferring" });
          const xfer = await this.transport.transferArtifact({
            jobId,
            artifactKind: "bundle",
            sourceHostId: job.sourceHostId,
            targetHostId: job.targetHostId,
            totalBytes: bundleRawBytes,
            doubleHop: state.doubleHop,
            store: this.store,
            congestion,
            signal: controller.signal,
            onProgress: (p) => {
              inflightDeltaRaw = p.rawBytesTransferred;
              inflightDeltaWire = p.wireBytesTransferred;
              this.store.updateSyncJob(jobId, {
                phase: "transferring",
                totalChunks: p.totalChunks,
                completedChunks: p.completedChunks,
                rawBytes: job.rawBytes + committedDeltaRaw + inflightDeltaRaw,
                wireBytesTransferred:
                  job.wireBytesTransferred + committedDeltaWire + inflightDeltaWire,
                chunkSizeBytes: p.chunkSizeBytes,
              });
            },
          });
          committedDeltaRaw += xfer.rawBytesTransferred;
          committedDeltaWire += xfer.wireBytesTransferred;
          inflightDeltaRaw = 0;
          inflightDeltaWire = 0;
          totalChunksAcc += xfer.totalChunks;
          completedChunksAcc += xfer.completedChunks;
          state = { ...state, bundleTransferred: true };
          this.store.setJobResumeState(jobId, state);
        } else if (priorBundleChunks.length > 0) {
          totalChunksAcc = priorBundleChunks.length;
          completedChunksAcc = priorBundleChunks.filter((c) => c.completed).length;
        }

        if (!state.bundleApplied) {
          this.store.updateSyncJob(jobId, { phase: "applying" });
          const applyTimeout = computeCallTimeoutMs(bundleRawBytes, MIN_AIMD_RATE_BPS);
          if (state.kind === "migrate") {
            await this.hostClient.call(
              "cloneFromBundle",
              {
                jobId,
                targetRepoPath: job.targetRepoPath,
                allowedCloneRoots: [...(state.allowedCloneRoots ?? [])],
                expectedBundleSha256: bundleSha256,
                ...(state.initialBranch ? { initialBranch: state.initialBranch } : {}),
                ...(state.dietMode !== undefined ? { dietMode: state.dietMode } : {}),
              },
              { hostId: job.targetHostId, signal: controller.signal, timeoutMs: applyTimeout },
            );
          } else {
            await this.hostClient.call(
              "applyBundle",
              {
                jobId,
                repoPath: job.targetRepoPath,
                expectedBundleSha256: bundleSha256,
                refUpdates: [...(state.refUpdates ?? [])],
              },
              { hostId: job.targetHostId, signal: controller.signal, timeoutMs: applyTimeout },
            );
          }
          state = { ...state, bundleApplied: true };
          this.store.setJobResumeState(jobId, state);
        }
      }

      // Resume delta transfer/apply if pending.
      const deltaPackedBytes = state.deltaPackedBytes;
      const deltaSha256 = state.deltaSha256;
      if (state.filePending && deltaPackedBytes && deltaSha256) {
        if (!state.deltaTransferred) {
          this.store.updateSyncJob(jobId, { phase: "transferring" });
          const xfer = await this.transport.transferArtifact({
            jobId,
            artifactKind: "delta",
            sourceHostId: job.sourceHostId,
            targetHostId: job.targetHostId,
            totalBytes: deltaPackedBytes,
            doubleHop: state.doubleHop,
            store: this.store,
            congestion,
            signal: controller.signal,
            onProgress: (p) => {
              inflightDeltaRaw = p.rawBytesTransferred;
              inflightDeltaWire = p.wireBytesTransferred;
              this.store.updateSyncJob(jobId, {
                phase: "transferring",
                totalChunks: totalChunksAcc + p.totalChunks,
                completedChunks: completedChunksAcc + p.completedChunks,
                rawBytes: job.rawBytes + committedDeltaRaw + inflightDeltaRaw,
                wireBytesTransferred:
                  job.wireBytesTransferred + committedDeltaWire + inflightDeltaWire,
                chunkSizeBytes: p.chunkSizeBytes,
              });
            },
          });
          committedDeltaRaw += xfer.rawBytesTransferred;
          committedDeltaWire += xfer.wireBytesTransferred;
          inflightDeltaRaw = 0;
          inflightDeltaWire = 0;
          totalChunksAcc += xfer.totalChunks;
          completedChunksAcc += xfer.completedChunks;
          state = { ...state, deltaTransferred: true };
          this.store.setJobResumeState(jobId, state);
        }

        if (!state.deltaApplied) {
          this.store.updateSyncJob(jobId, { phase: "applying" });
          let worktreePath = state.targetWorktreePath ?? job.worktreePath;
          if (state.kind === "sync" && job.destination === "isolated_worktree" && !worktreePath) {
            const createdWt = await this.hostClient.call(
              "createIsolatedWorktree",
              {
                worktreeId: this.generateId("wt"),
                jobId,
                repoPath: job.targetRepoPath,
                baseRef: job.targetRef ?? "HEAD",
              },
              { hostId: job.targetHostId, signal: controller.signal, timeoutMs: rpcTimeout },
            );
            worktreePath = createdWt.worktreePath;
            this.store.upsertWorktree({
              worktreeId: createdWt.worktreeId,
              jobId,
              hostId: job.targetHostId,
              repoPath: createdWt.repoPath,
              worktreePath: createdWt.worktreePath,
              refName: createdWt.refName,
              headSha: createdWt.headSha,
              createdAtMs: createdWt.createdAtMs,
              managedByGangway: true,
            });
            state = { ...state, targetWorktreePath: worktreePath };
          }

          const applyResult = await this.hostClient.call(
            "applyFileDelta",
            {
              jobId,
              repoPath: job.targetRepoPath,
              ...(state.kind !== "migrate" && worktreePath ? { targetWorktreePath: worktreePath } : {}),
              expectedArtifactSha256: deltaSha256,
              encoding:
                state.deltaEncoding ??
                (job.encoding === "git-zlib" ? "identity" : job.encoding),
              destination:
                state.kind === "migrate" || job.destination === "direct_worktree"
                  ? "direct_worktree"
                  : toFileDeltaDestination(job.destination),
              ...(state.expectedTargetHashes
                ? { expectedTargetHashes: { ...state.expectedTargetHashes } }
                : {}),
              ...(state.kind === "migrate" && state.migrateStrategy === "code_only"
                ? {
                    createTargetDir: true,
                    allowedCloneRoots: [...(state.allowedCloneRoots ?? [])],
                    initGitRepo: true,
                    dietMode: true,
                  }
                : {}),
            },
            { hostId: job.targetHostId, signal: controller.signal, timeoutMs: rpcTimeout },
          );
          assertNoApplyConflicts(applyResult.conflicts);
          state = { ...state, deltaApplied: true };
          this.store.setJobResumeState(jobId, state);
        }
      }

      if (state.kind === "migrate" && state.projectId) {
        sourceRegistered = await this.registerProjectSourceDedup(
          state.projectId,
          job.targetHostId,
          job.targetRepoPath,
          controller.signal,
        );
      }

      terminalJobCleanup = true;
      const runRaw = committedDeltaRaw + inflightDeltaRaw;
      const runWire = committedDeltaWire + inflightDeltaWire;
      const finishedMs = this.now();
      const updatedJob = this.store.updateSyncJob(jobId, {
        phase: "completed",
        transportKind: this.transport.kind,
        ...(totalChunksAcc > 0
          ? { totalChunks: totalChunksAcc, completedChunks: completedChunksAcc }
          : {}),
        rawBytes: job.rawBytes + runRaw,
        wireBytesTransferred: job.wireBytesTransferred + runWire,
        worktreePath: state.targetWorktreePath ?? job.worktreePath,
        completedAtMs: finishedMs,
        errorCategory: null,
        errorMessage: null,
        resumeState: state,
      })!;

      this.store.recordTraffic({
        jobId,
        sourceHostId: job.sourceHostId,
        targetHostId: job.targetHostId,
        mode: job.mode,
        encoding: updatedJob.encoding,
        transportKind: this.transport.kind,
        doubleHop: state.doubleHop,
        rawBytes: runRaw,
        payloadBytes: runRaw,
        wireBytes: runWire,
        durationMs: Math.max(0, finishedMs - startedAtMs),
      });

      return {
        status: "completed",
        job: updatedJob,
        estimate: null,
        decision: null,
        approval: null,
        error: null,
        sourceRegistered,
        message: `Resumed job completed (${runRaw} incremental raw B).`,
      };
    } catch (err) {
      const classified = classifyError(err);
      const isCancelled = isAbortError(err) || classified.category === "cancelled";
      const hasResumeArtifact = Boolean(state.bundleSha256 || state.deltaSha256);
      const nextPhase = isCancelled
        ? "cancelled"
        : isResumableCategory(classified.category) && hasResumeArtifact
          ? "paused"
          : "failed";
      if (nextPhase === "cancelled") {
        terminalJobCleanup = true;
      }
      const runRaw = committedDeltaRaw + inflightDeltaRaw;
      const runWire = committedDeltaWire + inflightDeltaWire;
      const errorMessage = formatErrorMessage(classified);

      const updatedJob = this.store.updateSyncJob(jobId, {
        phase: nextPhase,
        rawBytes: job.rawBytes + runRaw,
        wireBytesTransferred: job.wireBytesTransferred + runWire,
        errorCategory: isCancelled ? "cancelled" : classified.category,
        errorMessage,
        resumeState: state,
      });

      this.store.recordTraffic({
        jobId,
        sourceHostId: job.sourceHostId,
        targetHostId: job.targetHostId,
        mode: job.mode,
        encoding: updatedJob?.encoding ?? job.encoding,
        transportKind: this.transport.kind,
        doubleHop: state.doubleHop,
        rawBytes: runRaw,
        payloadBytes: runRaw,
        wireBytes: runWire,
        durationMs: Math.max(0, this.now() - startedAtMs),
      });

      return {
        status: nextPhase,
        job: updatedJob,
        estimate: null,
        decision: null,
        approval: null,
        error: classified,
        sourceRegistered: false,
        message: errorMessage,
      };
    } finally {
      options.signal?.removeEventListener("abort", onParentAbort);
      this.activeControllers.delete(jobId);
      await this.runGarbageCollection(
        [job.sourceHostId, job.targetHostId],
        terminalJobCleanup ? [jobId] : [],
      );
    }
  }

  cancelJob(jobId: string): TransferJobRecord | null {
    const active = this.activeControllers.get(jobId);
    if (active) {
      const err = new Error("Transfer cancelled by user.");
      err.name = "AbortError";
      active.abort(err);
    }
    const job = this.store.getSyncJob(jobId);
    if (!job || job.phase === "completed" || job.phase === "cancelled") {
      return job;
    }
    return this.store.updateSyncJob(jobId, {
      phase: "cancelled",
      errorCategory: "cancelled",
      errorMessage: "Cancelled by user.",
    });
  }

  async cleanupWorktree(input: {
    readonly hostId: string;
    readonly worktreeId: string;
    readonly repoPath?: string;
    readonly worktreePath?: string;
    readonly force?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly removed: boolean; readonly pruned: boolean }> {
    const record = this.store.getWorktree(input.worktreeId);
    const repoPath = input.repoPath ?? record?.repoPath;
    const worktreePath = input.worktreePath ?? record?.worktreePath;
    if (!repoPath || !worktreePath) {
      throw new Error(`Worktree "${input.worktreeId}" not found.`);
    }
    const res = await this.hostClient.call(
      "removeIsolatedWorktree",
      {
        worktreeId: input.worktreeId,
        repoPath,
        worktreePath,
        force: input.force ?? true,
      },
      { hostId: input.hostId, signal: input.signal, timeoutMs: 120_000 },
    );
    if (res.removed) {
      this.store.deleteWorktree(input.worktreeId);
    }
    return { removed: res.removed, pruned: res.pruned };
  }

  async cleanupRef(input: {
    readonly hostId: string;
    readonly repoPath: string;
    readonly refName: string;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly refName: string; readonly deleted: boolean }> {
    if (!isValidGangwayRef(input.refName)) {
      throw new Error(
        `Refusal: cleanupRef only deletes valid refs/gangway/* references (got "${input.refName}").`,
      );
    }
    const res = await this.hostClient.call(
      "deleteRef",
      {
        repoPath: input.repoPath,
        refName: input.refName,
      },
      { hostId: input.hostId, signal: input.signal, timeoutMs: 120_000 },
    );
    return { refName: res.refName, deleted: res.deleted };
  }

  private async pollBundleJob(
    hostId: string,
    jobId: string,
    signal: AbortSignal,
  ): Promise<{
    rawBytes: number;
    uncompressedBytes?: number;
    bundleSha256: string | null;
    empty: boolean;
  }> {
    const rpcTimeout = computeCallTimeoutMs(16 * 1024, MIN_AIMD_RATE_BPS);
    const deadlineMs = this.now() + this.maxBundlePollMs;
    let currentIntervalMs = Math.max(0, this.pollIntervalMs);
    let attempt = 0;

    while (true) {
      const status = await this.hostClient.call(
        "bundleJobStatus",
        { jobId },
        { hostId, signal, timeoutMs: rpcTimeout },
      );
      if (status.phase === "completed" || status.empty) {
        return {
          rawBytes: status.rawBytes,
          uncompressedBytes: status.uncompressedBytes,
          bundleSha256: status.bundleSha256,
          empty: status.empty,
        };
      }
      if (status.phase === "failed") {
        throw new Error(status.errorMessage ?? `Bundle job ${jobId} failed.`);
      }
      if (status.phase === "cancelled") {
        const err = new Error(`Bundle job ${jobId} was cancelled.`);
        err.name = "AbortError";
        throw err;
      }

      attempt += 1;
      if (
        (this.maxBundlePollAttempts !== null && attempt >= this.maxBundlePollAttempts) ||
        this.now() >= deadlineMs
      ) {
        break;
      }
      const remainingMs = Math.max(0, deadlineMs - this.now());
      const waitMs = Math.min(currentIntervalMs, remainingMs);
      await delayWithAbort(waitMs, signal);
      currentIntervalMs = Math.min(this.maxPollIntervalMs, Math.max(1, currentIntervalMs * 2));
    }

    const err = new Error(`Bundle job ${jobId} timed out while packing.`);
    err.name = "TimeoutError";
    throw err;
  }

  private async registerProjectSourceDedup(
    projectId: string | null,
    hostId: string,
    repoPath: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!projectId || !this.projectsAdapter) return false;
    const normalizedTarget = normalizeComparePath(repoPath);
    if (this.projectsAdapter.listSources) {
      const existing = await this.projectsAdapter.listSources(projectId, signal);
      const duplicate = existing.some(
        (s) => s.hostId === hostId && normalizeComparePath(s.path) === normalizedTarget,
      );
      if (duplicate) return false;
    }
    const added = await this.projectsAdapter.addLocalPathSource({
      projectId,
      hostId,
      path: repoPath,
      signal,
    });
    return added.added;
  }

  private async runGarbageCollection(
    hostIds: readonly string[],
    removeJobIds: readonly string[] = [],
  ): Promise<void> {
    const preserveJobIds = this.store.listActiveOrPausedJobIds();
    const preserveSet = new Set(preserveJobIds);
    const safeRemoveIds = removeJobIds.filter((id) => !preserveSet.has(id));
    const uniqueHosts = [...new Set(hostIds)];
    await Promise.all(
      uniqueHosts.map(async (hostId) => {
        try {
          await this.hostClient.call(
            "cleanupTransfers",
            {
              preserveJobIds,
              ...(safeRemoveIds.length > 0 ? { removeJobIds: safeRemoveIds } : {}),
              maxAgeMs: DEFAULT_TRANSFER_GC_MAX_AGE_MS,
              maxTotalBytes: DEFAULT_TRANSFER_GC_MAX_BYTES,
            },
            { hostId, timeoutMs: 120_000 },
          );
        } catch {
          // Best-effort GC must never overwrite the job outcome.
        }
      }),
    );
  }
}
