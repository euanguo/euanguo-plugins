import path from "node:path";
import type { z } from "zod";
import type { gangwayHostContract } from "../../shared/contract.ts";
import { normalizeRemoteUrl } from "../../shared/policy-rules.ts";
import type {
  MachineInfo,
  PeerRepoMatch,
  RepoInstance,
  ThreadPeerBinding,
} from "../../shared/types.ts";
import { buildRepoInstanceId, type GangwayStore } from "../storage.ts";
import { matchPeerRepos } from "./fingerprint.ts";

export type ScanReposOutput = z.infer<typeof gangwayHostContract.scanRepos.output>;
export type InspectRepoOutput = z.infer<typeof gangwayHostContract.inspectRepo.output>;

export interface TopologyHostClient {
  call<M extends "probeCapabilities" | "scanRepos" | "inspectRepo">(
    method: M,
    input: z.input<(typeof gangwayHostContract)[M]["input"]>,
    options: { readonly hostId: string; readonly signal?: AbortSignal; readonly timeoutMs?: number },
  ): Promise<z.infer<(typeof gangwayHostContract)[M]["output"]>>;
}

export interface TopologyProjectSource {
  readonly id?: string;
  readonly hostId: string;
  readonly path: string;
  readonly type: "local_path";
}

export interface TopologyProject {
  readonly id: string;
  readonly name: string;
  readonly gitRemoteUrl: string | null;
  readonly sources: readonly TopologyProjectSource[];
}

export interface TopologyDiscoveredRepo {
  readonly path: string;
  readonly name: string;
  readonly originUrl: string | null;
  readonly projectId: string | null;
}

export interface TopologyGitStatusSupplement {
  readonly dirtyCount?: number;
  readonly untrackedCount?: number;
  readonly currentBranch?: string | null;
  readonly managedEnvironmentId?: string | null;
}

export interface TopologySdkAdapter {
  listProjects?(options: {
    readonly includePersonal: true;
    readonly signal?: AbortSignal;
  }): Promise<readonly TopologyProject[]>;
  listHosts?(options?: { readonly signal?: AbortSignal }): Promise<
    readonly { readonly id: string; readonly name?: string; readonly connected?: boolean }[]
  >;
  discoverRepos?(options: {
    readonly hostId: string;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly repos: readonly TopologyDiscoveredRepo[] }>;
  getGitStatusSupplement?(options: {
    readonly hostId: string;
    readonly repoPath: string;
    readonly signal?: AbortSignal;
  }): Promise<TopologyGitStatusSupplement | null>;
}

export interface TopologyRegistryOptions {
  readonly ttlMs?: number;
  readonly remoteTimeoutMs?: number;
  readonly defaultSearchRoots?: (hostId: string) => readonly string[];
  readonly now?: () => number;
}

export interface TopologySnapshot {
  readonly machines: readonly MachineInfo[];
  readonly repos: readonly PeerRepoMatch[];
  readonly scannedAtMs: number;
  readonly stale: boolean;
}

export interface ThreadRepoSummary {
  readonly repoKey: string | null;
  readonly localInstance: RepoInstance | null;
  readonly peers: readonly RepoInstance[];
  readonly binding: ThreadPeerBinding | null;
  readonly stale: boolean;
}

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAtMs: number;
  readonly stale: boolean;
}

const DEFAULT_TTL_MS = 15_000;
const DEFAULT_REMOTE_TIMEOUT_MS = 3_000;

function repoCacheKey(hostId: string, repoPath: string): string {
  return buildRepoInstanceId(hostId, repoPath);
}

/**
 * Distinguish single-path non-Git / deleted directory errors from true host
 * or transport failures so online machines never flip stale/offline because of
 * one personal non-Git workspace or removed path.
 */
function isNonGitOrMissingPathError(err: unknown): boolean {
  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : String(err);
  const lower = `${name} ${message}`.toLowerCase();
  if (
    name === "TimeoutError" ||
    name === "AbortError" ||
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("offline") ||
    lower.includes("disconnected") ||
    lower.includes("worker exited") ||
    lower.includes("econn") ||
    lower.includes("ehostunreach") ||
    lower.includes("enetunreach")
  ) {
    return false;
  }
  return (
    lower.includes("not a git repository") ||
    lower.includes("enoent") ||
    lower.includes("enotdir") ||
    lower.includes("no such file or directory") ||
    lower.includes("does not exist")
  );
}

async function withBoundedTimeout<T>(
  timeoutMs: number,
  parentSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error("Operation aborted."));
  };

  if (parentSignal?.aborted) {
    throw parentSignal.reason ?? new Error("Operation aborted.");
  }
  parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Remote topology probe timed out after ${timeoutMs}ms.`);
      err.name = "TimeoutError";
      controller.abort(err);
      reject(err);
    }, timeoutMs);
  });

  try {
    return await Promise.race([run(controller.signal), timeoutPromise]);
  } finally {
    if (timer !== null) clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Multi-machine repository topology registry combining project sources,
 * optional `experimental_discoverRepos`, Host Entry probes, and optional
 * `bb--git` status supplements behind a 15s TTL single-flight cache with
 * 3s bounded remote timeouts and stale SQLite fallback.
 */
export class TopologyRegistry {
  private readonly store: GangwayStore;
  private readonly hostClient: TopologyHostClient;
  private readonly sdk: TopologySdkAdapter;
  private readonly ttlMs: number;
  private readonly remoteTimeoutMs: number;
  private readonly defaultSearchRoots: (hostId: string) => readonly string[];
  private readonly now: () => number;

  private readonly repoCache = new Map<string, CacheEntry<RepoInstance>>();
  private readonly hostCache = new Map<string, CacheEntry<readonly RepoInstance[]>>();
  private readonly inFlightRepo = new Map<string, Promise<RepoInstance | null>>();
  private readonly inFlightHost = new Map<string, Promise<{ repos: RepoInstance[]; stale: boolean }>>();

  constructor(deps: {
    readonly store: GangwayStore;
    readonly hostClient: TopologyHostClient;
    readonly sdk?: TopologySdkAdapter;
    readonly options?: TopologyRegistryOptions;
  }) {
    this.store = deps.store;
    this.hostClient = deps.hostClient;
    this.sdk = deps.sdk ?? {};
    this.ttlMs = deps.options?.ttlMs ?? DEFAULT_TTL_MS;
    this.remoteTimeoutMs = deps.options?.remoteTimeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
    this.defaultSearchRoots = deps.options?.defaultSearchRoots ?? (() => []);
    this.now = deps.options?.now ?? (() => Date.now());
  }

  /**
   * Targeted invalidation invoked on `repoChanged` host signals.
   * Only clears the affected repo and host TTL entries.
   */
  handleRepoChanged(hostId: string, repoPath: string): void {
    const key = repoCacheKey(hostId, repoPath);
    this.repoCache.delete(key);
    this.hostCache.delete(hostId);
  }

  invalidateHost(hostId: string): void {
    this.hostCache.delete(hostId);
    const prefix = `${hostId}:`;
    for (const key of this.repoCache.keys()) {
      if (key.startsWith(prefix)) {
        this.repoCache.delete(key);
      }
    }
  }

  clearCache(): void {
    this.repoCache.clear();
    this.hostCache.clear();
  }

  async inspectRepo(input: {
    readonly hostId: string;
    readonly repoPath: string;
    readonly projectId?: string | null;
    readonly displayName?: string | null;
    readonly fallbackRemoteUrl?: string | null;
    readonly forceRefresh?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<{ instance: RepoInstance | null; stale: boolean }> {
    const key = repoCacheKey(input.hostId, input.repoPath);
    const nowMs = this.now();

    if (!input.forceRefresh) {
      const cached = this.repoCache.get(key);
      if (cached && cached.expiresAtMs > nowMs) {
        return { instance: cached.value, stale: cached.stale };
      }
    }

    let promise = this.inFlightRepo.get(key);
    if (!promise) {
      promise = this.probeSingleRepo(input).finally(() => {
        this.inFlightRepo.delete(key);
      });
      this.inFlightRepo.set(key, promise);
    }

    const result = await promise;
    return {
      instance: result,
      stale: result ? result.stale : true,
    };
  }

  async getTopology(
    input: {
      readonly forceRefresh?: boolean;
      readonly hostId?: string;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<TopologySnapshot> {
    const nowMs = this.now();
    const projectTargetsByHost = new Map<
      string,
      Array<{ repoPath: string; projectId: string | null; displayName: string; remoteUrl: string | null }>
    >();

    // Source 1: bb.sdk.hosts.list() + bb.sdk.projects.list({ includePersonal: true })
    if (this.sdk.listHosts) {
      try {
        const hosts = await withBoundedTimeout(this.remoteTimeoutMs, input.signal, (sig) =>
          this.sdk.listHosts!({ signal: sig }),
        );
        for (const h of hosts) {
          this.store.updateMachineRuntime({
            hostId: h.id,
            label: h.name ?? h.id,
            online: h.connected ?? true,
          });
        }
      } catch {
        // Degrade gracefully to cached machines.
      }
    }

    if (this.sdk.listProjects) {
      try {
        const projects = await withBoundedTimeout(this.remoteTimeoutMs, input.signal, (sig) =>
          this.sdk.listProjects!({ includePersonal: true, signal: sig }),
        );
        for (const project of projects) {
          for (const source of project.sources) {
            if (source.type !== "local_path") continue;
            if (input.hostId && source.hostId !== input.hostId) continue;
            const list = projectTargetsByHost.get(source.hostId) ?? [];
            list.push({
              repoPath: source.path,
              projectId: project.id,
              displayName: project.name,
              remoteUrl: normalizeRemoteUrl(project.gitRemoteUrl),
            });
            projectTargetsByHost.set(source.hostId, list);
          }
        }
      } catch {
        // Degrade gracefully to cached repos & configured machine roots.
      }
    }

    const machines = this.store.listMachines(input.hostId);
    const hostIds = new Set<string>(machines.map((m) => m.hostId));
    for (const hostId of projectTargetsByHost.keys()) {
      hostIds.add(hostId);
    }
    if (input.hostId) {
      hostIds.add(input.hostId);
    }

    let anyStale = false;
    const allInstancesById = new Map<string, RepoInstance>();
    // Only seed stored instances for hosts not included in this scan pass.
    // Scanned hosts return fresh instances (or stale SQLite fallback on host errors).
    for (const inst of this.store.listRepoInstances(input.hostId ? { hostId: input.hostId } : {})) {
      if (!hostIds.has(inst.hostId)) {
        allInstancesById.set(inst.instanceId, inst);
      }
    }

    await Promise.all(
      [...hostIds].map(async (hostId) => {
        const result = await this.scanHostWithCache({
          hostId,
          projectTargets: projectTargetsByHost.get(hostId) ?? [],
          forceRefresh: Boolean(input.forceRefresh),
          signal: input.signal,
        });
        if (result.stale) anyStale = true;
        for (const inst of result.repos) {
          allInstancesById.set(inst.instanceId, inst);
        }
      }),
    );

    const allInstances = [...allInstancesById.values()];
    const manualLinks = this.store.listManualRepoLinks();
    const matched = matchPeerRepos(allInstances, manualLinks);

    return {
      machines: this.store.listMachines(input.hostId),
      repos: matched,
      scannedAtMs: nowMs,
      stale: anyStale,
    };
  }

  async getThreadRepoSummary(input: {
    readonly threadId: string;
    readonly localHostId: string;
    readonly localRepoPath: string;
    readonly forceRefresh?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<ThreadRepoSummary> {
    const binding = this.store.getThreadPeerBinding(input.threadId);
    const localProbe = await this.inspectRepo({
      hostId: input.localHostId,
      repoPath: input.localRepoPath,
      forceRefresh: input.forceRefresh,
      signal: input.signal,
    });
    const topology = await this.getTopology({
      forceRefresh: input.forceRefresh,
      signal: input.signal,
    });

    const localId = buildRepoInstanceId(input.localHostId, input.localRepoPath);
    const match = topology.repos.find((group) =>
      group.instances.some((inst) => inst.instanceId === localId),
    );
    const localInstance =
      localProbe.instance ??
      match?.instances.find((inst) => inst.instanceId === localId) ??
      null;
    const peers =
      match && match.status === "matched"
        ? match.instances.filter((inst) => inst.instanceId !== localId)
        : [];

    return {
      repoKey: match?.repoKey ?? binding?.repoKey ?? null,
      localInstance,
      peers,
      binding,
      stale: topology.stale || localProbe.stale,
    };
  }

  private async scanHostWithCache(input: {
    readonly hostId: string;
    readonly projectTargets: readonly {
      repoPath: string;
      projectId: string | null;
      displayName: string;
      remoteUrl: string | null;
    }[];
    readonly forceRefresh: boolean;
    readonly signal?: AbortSignal;
  }): Promise<{ repos: RepoInstance[]; stale: boolean }> {
    const nowMs = this.now();
    if (!input.forceRefresh) {
      const cached = this.hostCache.get(input.hostId);
      if (cached && cached.expiresAtMs > nowMs) {
        return { repos: [...cached.value], stale: cached.stale };
      }
    }

    let promise = this.inFlightHost.get(input.hostId);
    if (!promise) {
      promise = this.performHostScan(input).finally(() => {
        this.inFlightHost.delete(input.hostId);
      });
      this.inFlightHost.set(input.hostId, promise);
    }
    return promise;
  }

  private async performHostScan(input: {
    readonly hostId: string;
    readonly projectTargets: readonly {
      repoPath: string;
      projectId: string | null;
      displayName: string;
      remoteUrl: string | null;
    }[];
    readonly signal?: AbortSignal;
  }): Promise<{ repos: RepoInstance[]; stale: boolean }> {
    const targetMap = new Map<
      string,
      { repoPath: string; projectId: string | null; displayName: string; remoteUrl: string | null }
    >();
    for (const t of input.projectTargets) {
      targetMap.set(repoCacheKey(input.hostId, t.repoPath), t);
    }

    // Source 2: optional bb.sdk.hosts.experimental_discoverRepos (fault-tolerant).
    let hadHostError = false;
    if (this.sdk.discoverRepos) {
      try {
        const discovered = await withBoundedTimeout(this.remoteTimeoutMs, input.signal, (sig) =>
          this.sdk.discoverRepos!({ hostId: input.hostId, signal: sig }),
        );
        for (const repo of discovered.repos) {
          const key = repoCacheKey(input.hostId, repo.path);
          if (!targetMap.has(key)) {
            targetMap.set(key, {
              repoPath: repo.path,
              projectId: repo.projectId,
              displayName: repo.name || path.basename(repo.path),
              remoteUrl: normalizeRemoteUrl(repo.originUrl),
            });
          }
        }
      } catch {
        // Optional source; do not fail scan if host does not support or times out.
      }
    }

    // Source 3: Host Entry scanRepos across configured allowedCloneRoots / defaultSearchRoots.
    const machine = this.store.getMachine(input.hostId);
    const searchRoots = [
      ...new Set([
        ...(machine?.allowedCloneRoots ?? []),
        ...this.defaultSearchRoots(input.hostId),
      ]),
    ].filter((r) => r.trim().length > 0);

    const collected = new Map<string, RepoInstance>();
    const startMs = this.now();
    let probedCaps = false;
    let probeFailed = false;
    let hostResponded = false;

    // Source 0: best-effort host capabilities probe (Node version, encodings/zstd, git version).
    try {
      const caps = await withBoundedTimeout(this.remoteTimeoutMs, input.signal, (sig) =>
        this.hostClient.call(
          "probeCapabilities",
          {},
          { hostId: input.hostId, signal: sig, timeoutMs: this.remoteTimeoutMs },
        ),
      );
      if (caps && typeof caps === "object" && Array.isArray(caps.supportedEncodings)) {
        probedCaps = true;
        hostResponded = true;
        this.store.updateMachineRuntime({
          hostId: input.hostId,
          online: true,
          lastSeenAtMs: this.now(),
          rttMs: Math.max(0, this.now() - startMs),
          capabilities: caps,
        });
      }
    } catch {
      probeFailed = true;
      // Fault-tolerant: continue scanning repos even if probeCapabilities is unsupported or times out.
    }

    if (searchRoots.length > 0) {
      try {
        const scanned = await withBoundedTimeout(this.remoteTimeoutMs, input.signal, (sig) =>
          this.hostClient.call(
            "scanRepos",
            { searchRoots, maxDepth: 3, maxRepos: 200 },
            { hostId: input.hostId, signal: sig, timeoutMs: this.remoteTimeoutMs },
          ),
        );
        hostResponded = true;
        const rttMs = Math.max(0, this.now() - startMs);
        this.store.updateMachineRuntime({
          hostId: input.hostId,
          online: true,
          lastSeenAtMs: this.now(),
          rttMs,
        });
        for (const repo of scanned.repos) {
          const id = repoCacheKey(input.hostId, repo.repoPath);
          const known = targetMap.get(id);
          const instance: RepoInstance = {
            instanceId: id,
            hostId: input.hostId,
            repoPath: repo.repoPath,
            displayName: known?.displayName ?? repo.displayName,
            managedEnvironmentId: null,
            projectId: known?.projectId ?? null,
            fingerprint: {
              ...repo.fingerprint,
              normalizedRemoteUrl:
                normalizeRemoteUrl(repo.fingerprint.normalizedRemoteUrl) ??
                known?.remoteUrl ??
                null,
            },
            dirtyCount: repo.dirtyCount,
            untrackedCount: repo.untrackedCount,
            lastScannedAtMs: repo.scannedAtMs,
            stale: false,
          };
          collected.set(id, instance);
        }
      } catch {
        hadHostError = true;
      }
    }

    // Source 3b: inspectRepo for project/discovered targets not yet returned by scanRepos.
    // Cap concurrency to avoid git subprocess stampedes tripping the bounded timeout on hosts with many repos.
    const missingTargets = [...targetMap.entries()].filter(([id]) => !collected.has(id));
    const maxConcurrency = Math.min(4, missingTargets.length);
    let nextIdx = 0;
    const worker = async () => {
      while (nextIdx < missingTargets.length) {
        const idx = nextIdx;
        nextIdx += 1;
        const [id, target] = missingTargets[idx]!;
        const outcome = await this.probeSingleRepoDetailed({
          hostId: input.hostId,
          repoPath: target.repoPath,
          projectId: target.projectId,
          displayName: target.displayName,
          fallbackRemoteUrl: target.remoteUrl,
          signal: input.signal,
          markOfflineOnError: false,
        });
        if (outcome.instance) {
          collected.set(id, outcome.instance);
          if (outcome.instance.stale) hadHostError = true;
          else hostResponded = true;
        } else if (!outcome.pathMissingOrNotGit) {
          hadHostError = true;
        }
      }
    };
    await Promise.all(Array.from({ length: maxConcurrency }, () => worker()));

    // Never treat an unprobed / offline remote host with empty searchRoots as a healthy empty scan.
    if (!hostResponded && collected.size === 0 && (probeFailed || machine?.online === false)) {
      hadHostError = true;
    }

    // If host scan failed and we got no fresh repos (nor any healthy response), fall back to SQLite marked stale.
    if (collected.size === 0 && hadHostError && !hostResponded) {
      this.store.updateMachineRuntime({ hostId: input.hostId, online: false });
      this.store.markHostReposStale(input.hostId);
      const staleCached = this.store.listRepoInstances({ hostId: input.hostId });
      this.hostCache.set(input.hostId, {
        value: staleCached,
        expiresAtMs: this.now() + Math.min(this.ttlMs, 5_000),
        stale: true,
      });
      return { repos: staleCached, stale: true };
    }

    const repos = [...collected.values()];
    if (repos.length > 0) {
      const fresh = repos.filter((r) => !r.stale);
      if (fresh.length > 0) {
        this.store.upsertRepoInstances(fresh);
      }
      const expiresAtMs = this.now() + this.ttlMs;
      for (const inst of repos) {
        this.repoCache.set(inst.instanceId, {
          value: inst,
          expiresAtMs,
          stale: inst.stale,
        });
      }
    }

    // When the host scan completed without host/transport errors AND we received
    // an explicit healthy host response, prune DB rows for repositories that no longer exist.
    if (!hadHostError && (probedCaps || hostResponded || collected.size > 0)) {
      const keepIds = [...collected.keys()];
      this.store.deleteMissingRepoInstances(input.hostId, keepIds);
      const prefix = `${input.hostId}:`;
      for (const cachedKey of [...this.repoCache.keys()]) {
        if (cachedKey.startsWith(prefix) && !collected.has(cachedKey)) {
          this.repoCache.delete(cachedKey);
        }
      }
    }

    const anyStale = hadHostError || repos.some((r) => r.stale);
    this.hostCache.set(input.hostId, {
      value: repos,
      expiresAtMs: this.now() + this.ttlMs,
      stale: anyStale,
    });
    return { repos, stale: anyStale };
  }

  private async probeSingleRepo(input: {
    readonly hostId: string;
    readonly repoPath: string;
    readonly projectId?: string | null;
    readonly displayName?: string | null;
    readonly fallbackRemoteUrl?: string | null;
    readonly signal?: AbortSignal;
    readonly markOfflineOnError?: boolean;
  }): Promise<RepoInstance | null> {
    const res = await this.probeSingleRepoDetailed(input);
    return res.instance;
  }

  private async probeSingleRepoDetailed(input: {
    readonly hostId: string;
    readonly repoPath: string;
    readonly projectId?: string | null;
    readonly displayName?: string | null;
    readonly fallbackRemoteUrl?: string | null;
    readonly signal?: AbortSignal;
    readonly markOfflineOnError?: boolean;
  }): Promise<{ readonly instance: RepoInstance | null; readonly pathMissingOrNotGit: boolean }> {
    const key = repoCacheKey(input.hostId, input.repoPath);
    const startMs = this.now();

    try {
      const inspected = await withBoundedTimeout(this.remoteTimeoutMs, input.signal, (sig) =>
        this.hostClient.call(
          "inspectRepo",
          { repoPath: input.repoPath, includeRefs: false },
          { hostId: input.hostId, signal: sig, timeoutMs: this.remoteTimeoutMs },
        ),
      );
      const rttMs = Math.max(0, this.now() - startMs);
      this.store.updateMachineRuntime({
        hostId: input.hostId,
        online: true,
        lastSeenAtMs: this.now(),
        rttMs,
      });

      // Source 4: optional bb--git status supplement.
      let supplement: TopologyGitStatusSupplement | null = null;
      if (this.sdk.getGitStatusSupplement) {
        try {
          supplement = await withBoundedTimeout(
            Math.min(this.remoteTimeoutMs, 1_500),
            input.signal,
            (sig) =>
              this.sdk.getGitStatusSupplement!({
                hostId: input.hostId,
                repoPath: input.repoPath,
                signal: sig,
              }),
          );
        } catch {
          supplement = null;
        }
      }

      const instance: RepoInstance = {
        instanceId: key,
        hostId: input.hostId,
        repoPath: inspected.repo.repoPath,
        displayName:
          input.displayName ??
          inspected.repo.displayName ??
          path.basename(inspected.repo.repoPath),
        managedEnvironmentId: supplement?.managedEnvironmentId ?? null,
        projectId: input.projectId ?? null,
        fingerprint: {
          ...inspected.repo.fingerprint,
          normalizedRemoteUrl:
            normalizeRemoteUrl(inspected.repo.fingerprint.normalizedRemoteUrl) ??
            normalizeRemoteUrl(input.fallbackRemoteUrl) ??
            null,
          currentBranch:
            supplement?.currentBranch !== undefined
              ? supplement.currentBranch
              : inspected.repo.fingerprint.currentBranch,
        },
        dirtyCount: supplement?.dirtyCount ?? inspected.repo.dirtyCount,
        untrackedCount: supplement?.untrackedCount ?? inspected.repo.untrackedCount,
        lastScannedAtMs: inspected.repo.scannedAtMs,
        stale: false,
      };

      this.store.upsertRepoInstance(instance);
      this.repoCache.set(key, {
        value: instance,
        expiresAtMs: this.now() + this.ttlMs,
        stale: false,
      });
      return { instance, pathMissingOrNotGit: false };
    } catch (err) {
      if (isNonGitOrMissingPathError(err)) {
        this.repoCache.delete(key);
        return { instance: null, pathMissingOrNotGit: true };
      }
      this.store.markRepoInstanceStale(input.hostId, input.repoPath);
      if (input.markOfflineOnError !== false) {
        this.store.updateMachineRuntime({ hostId: input.hostId, online: false });
      }
      const cached = this.store.getRepoInstance(input.hostId, input.repoPath);
      if (cached) {
        const staleInstance: RepoInstance = { ...cached, stale: true };
        this.repoCache.set(key, {
          value: staleInstance,
          expiresAtMs: this.now() + Math.min(this.ttlMs, 5_000),
          stale: true,
        });
        return { instance: staleInstance, pathMissingOrNotGit: false };
      }
      return { instance: null, pathMissingOrNotGit: false };
    }
  }
}
