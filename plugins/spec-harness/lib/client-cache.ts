import { z } from "zod";
import type { specHarnessRpcContract } from "./contract.ts";
import {
  type AvailableSkillItem,
  type DashboardData,
  type GateProgressPayload,
  type ProviderCatalogEntry,
  type RunDetail,
  type RunSummary,
  type RunWorkspacePreview,
  type ThreadHarnessSnapshot,
  dashboardDataSchema,
  providerCatalogEntrySchema,
  runDetailSchema,
} from "./schemas.ts";

export type ProjectWorkspaceInfoData = z.infer<
  typeof specHarnessRpcContract.getProjectWorkspaceInfo.output
>;

export type ProjectChangesData = z.infer<
  typeof specHarnessRpcContract.listProjectChanges.output
>;

export interface CacheSlice<T> {
  readonly data: T | null;
  readonly fetchedAt: number;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
}

export const EMPTY_SLICE: CacheSlice<never> = Object.freeze({
  data: null,
  fetchedAt: 0,
  loading: false,
  refreshing: false,
  error: null,
});

export interface SpecHarnessRpcLike {
  call(method: "getDashboard", input: Record<string, never>): Promise<DashboardData>;
  call(method: "getRunDetail", input: { readonly runId: string }): Promise<RunDetail>;
  call(
    method: "getThreadSnapshot",
    input: { readonly threadId: string; readonly projectId?: string | null },
  ): Promise<ThreadHarnessSnapshot>;
  call(
    method: "listProviderCatalog",
    input: { readonly hostId?: string | null },
  ): Promise<{ readonly hostId: string | null; readonly providers: ProviderCatalogEntry[] }>;
  call(
    method: "listAvailableSkills",
    input: { readonly bbProjectId?: string | null },
  ): Promise<{ readonly skills: AvailableSkillItem[] }>;
  call(
    method: "getRunWorkspacePreview",
    input: { readonly runId: string },
  ): Promise<RunWorkspacePreview>;
  call(
    method: "getProjectWorkspaceInfo",
    input: { readonly bbProjectId: string },
  ): Promise<ProjectWorkspaceInfoData>;
  call(
    method: "listProjectChanges",
    input: { readonly bbProjectId: string; readonly environmentId?: string | null },
  ): Promise<ProjectChangesData>;
}

export interface SimpleStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type ActiveResourceKind = "run" | "preview" | "thread" | "projectInfo";

const STORAGE_DASHBOARD_KEY = "sh:cache:v1:dashboard";
const STORAGE_LAST_RUN_KEY = "sh:cache:v1:lastRun";
const STORAGE_CATALOG_KEY = "sh:cache:v1:catalog";
const WARM_START_MAX_AGE_MS = 24 * 60 * 60_000;
const REALTIME_COALESCE_MS = 200;

const warmCatalogSchema = z.object({
  key: z.string().min(1),
  providers: z.array(providerCatalogEntrySchema),
});

export const CACHE_TTLS = {
  dashboardMs: 10_000,
  runDetailMs: 10_000,
  threadSnapshotMs: 12_000,
  workspacePreviewMs: 20_000,
  projectInfoMs: 30_000,
  projectChangesMs: 20_000,
  providerCatalogMs: 5 * 60_000,
  availableSkillsMs: 5 * 60_000,
} as const;

const LRU_LIMITS = {
  runDetails: 20,
  workspacePreviews: 16,
  threadSnapshots: 30,
  projectInfos: 12,
  projectChanges: 12,
  providerCatalogs: 8,
  availableSkills: 12,
} as const;

function computeTotalNeedsAttention(runs: readonly RunSummary[]): number {
  return runs.reduce((acc, item) => {
    if (
      item.run.status === "blocked" ||
      item.run.status === "waiting_approval" ||
      item.run.status === "failed"
    ) {
      return acc + 1;
    }
    return acc + item.pendingAmendments + item.pendingClarifications;
  }, 0);
}

function safeRemoveStorage(storage: SimpleStorageLike | null, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function readWarmJson<T>(
  storage: SimpleStorageLike | null,
  key: string,
  now: number,
  schema: z.ZodType<T>,
): { readonly data: T; readonly savedAt: number } | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { readonly savedAt?: unknown; readonly data?: unknown };
    const savedAt = parsed?.savedAt;
    if (
      typeof savedAt !== "number" ||
      !Number.isFinite(savedAt) ||
      savedAt > now ||
      now - savedAt > WARM_START_MAX_AGE_MS ||
      parsed.data === undefined ||
      parsed.data === null
    ) {
      safeRemoveStorage(storage, key);
      return null;
    }
    const validated = schema.safeParse(parsed.data);
    if (!validated.success) {
      safeRemoveStorage(storage, key);
      return null;
    }
    return { data: validated.data, savedAt };
  } catch {
    safeRemoveStorage(storage, key);
    return null;
  }
}

function writeWarmJson(
  storage: SimpleStorageLike | null,
  key: string,
  data: unknown,
  now: number,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify({ savedAt: now, data }));
  } catch {
    // Ignore quota or private-browsing storage errors
  }
}

function putBounded<T>(
  map: Map<string, CacheSlice<T>>,
  key: string,
  value: CacheSlice<T>,
  max: number,
): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
    else break;
  }
}

function getDefaultStorage(): SimpleStorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore SSR or restricted contexts
  }
  return null;
}

function isNotFoundErrorMessage(msg: string): boolean {
  return /\b(?:spec harness )?run not found\b/i.test(msg);
}

export function createSpecHarnessClientStore(options?: {
  readonly storage?: SimpleStorageLike | null;
  readonly now?: () => number;
  readonly coalesceMs?: number;
}) {
  const storage = options?.storage === undefined ? getDefaultStorage() : options.storage;
  const nowFn = options?.now ?? (() => Date.now());
  const coalesceMs = options?.coalesceMs ?? REALTIME_COALESCE_MS;
  const listeners = new Set<() => void>();
  const inFlight = new Map<string, Promise<unknown>>();
  const flightGen = new Map<string, number>();
  const evictedRunIds = new Set<string>();
  const MAX_EVICTED_TOMBSTONES = 100;
  const MAX_FLIGHT_GEN_ENTRIES = 250;
  let version = 0;

  // Refcounted active resources so realtime & reconnect always refresh what is
  // currently mounted/viewed rather than guessing from Map insertion order.
  const activeRefs: Record<ActiveResourceKind, Map<string, number>> = {
    run: new Map(),
    preview: new Map(),
    thread: new Map(),
    projectInfo: new Map(),
  };
  const threadProjectHints = new Map<string, string | null>();

  function recordEvictedRunTombstone(runId: string): void {
    if (evictedRunIds.has(runId)) evictedRunIds.delete(runId);
    evictedRunIds.add(runId);
    while (evictedRunIds.size > MAX_EVICTED_TOMBSTONES) {
      const oldest = evictedRunIds.values().next().value;
      if (oldest !== undefined) evictedRunIds.delete(oldest);
      else break;
    }
  }

  function rememberThreadProjectHint(tid: string, pid: string): void {
    if (threadProjectHints.has(tid)) threadProjectHints.delete(tid);
    threadProjectHints.set(tid, pid);
    while (threadProjectHints.size > LRU_LIMITS.threadSnapshots) {
      const oldest = threadProjectHints.keys().next().value;
      if (oldest !== undefined) threadProjectHints.delete(oldest);
      else break;
    }
  }

  // Store-owned coalesced realtime queue (survives individual Leader component unmounts).
  let latestRpc: SpecHarnessRpcLike | null = null;
  let runRealtimeTimer: ReturnType<typeof setTimeout> | null = null;
  let settingsRealtimeTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingRunIds = new Set<string>();
  let pendingAllRuns = false;

  const initNow = nowFn();

  const warmDashboard = readWarmJson(
    storage,
    STORAGE_DASHBOARD_KEY,
    initNow,
    dashboardDataSchema,
  );
  let dashboardSlice: CacheSlice<DashboardData> = warmDashboard
    ? {
        data: warmDashboard.data,
        // fetchedAt=0 renders warm snapshot in 0ms while triggering one silent refresh on mount.
        fetchedAt: 0,
        loading: false,
        refreshing: false,
        error: null,
      }
    : {
        data: null,
        fetchedAt: 0,
        loading: false,
        refreshing: false,
        error: null,
      };

  const runDetails = new Map<string, CacheSlice<RunDetail>>();
  const warmLastRun = readWarmJson(storage, STORAGE_LAST_RUN_KEY, initNow, runDetailSchema);
  if (warmLastRun?.data?.run?.id) {
    runDetails.set(warmLastRun.data.run.id, {
      data: warmLastRun.data,
      fetchedAt: 0,
      loading: false,
      refreshing: false,
      error: null,
    });
  }

  const providerCatalogs = new Map<string, CacheSlice<ProviderCatalogEntry[]>>();
  const warmCatalog = readWarmJson(
    storage,
    STORAGE_CATALOG_KEY,
    initNow,
    warmCatalogSchema,
  );
  if (warmCatalog) {
    providerCatalogs.set(warmCatalog.data.key, {
      data: warmCatalog.data.providers,
      // fetchedAt=0 renders warm catalog at 0ms while revalidating live providers once.
      fetchedAt: 0,
      loading: false,
      refreshing: false,
      error: null,
    });
  }

  const availableSkills = new Map<string, CacheSlice<AvailableSkillItem[]>>();
  const workspacePreviews = new Map<string, CacheSlice<RunWorkspacePreview>>();
  const projectInfos = new Map<string, CacheSlice<ProjectWorkspaceInfoData>>();
  const projectChanges = new Map<string, CacheSlice<ProjectChangesData>>();
  const threadSnapshots = new Map<string, CacheSlice<ThreadHarnessSnapshot>>();
  const gateProgressByRun = new Map<string, GateProgressPayload>();

  function notify(): void {
    version += 1;
    for (const listener of listeners) {
      listener();
    }
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function bumpGen(flightKey: string): number {
    const next = (flightGen.get(flightKey) ?? 0) + 1;
    if (flightGen.has(flightKey)) flightGen.delete(flightKey);
    flightGen.set(flightKey, next);
    while (flightGen.size > MAX_FLIGHT_GEN_ENTRIES) {
      const oldest = flightGen.keys().next().value;
      if (oldest !== undefined && !inFlight.has(oldest)) {
        flightGen.delete(oldest);
      } else {
        break;
      }
    }
    return next;
  }

  function isFresh(fetchedAt: number, ttlMs: number): boolean {
    const now = nowFn();
    return fetchedAt > 0 && fetchedAt <= now && now - fetchedAt < ttlMs;
  }

  async function runDeduped<T>(
    flightKey: string,
    getCurrent: () => CacheSlice<T>,
    setSlice: (next: CacheSlice<T>) => void,
    ttlMs: number,
    force: boolean,
    fetcher: () => Promise<T>,
    opts?: {
      readonly onPersist?: (data: T, ts: number) => void;
      readonly onError?: (errMsg: string) => boolean;
    },
  ): Promise<T | null> {
    const cur = getCurrent();
    if (!force && cur.data !== null && isFresh(cur.fetchedAt, ttlMs)) {
      return cur.data;
    }
    if (!force) {
      const existing = inFlight.get(flightKey);
      if (existing) {
        return (await existing) as T | null;
      }
    }

    const gen = bumpGen(flightKey);

    setSlice({
      ...cur,
      loading: cur.data === null,
      refreshing: cur.data !== null,
      error: null,
    });
    notify();

    let promise: Promise<T | null> | null = null;
    const execPromise = (async (): Promise<T | null> => {
      try {
        let rawPromise: Promise<T>;
        try {
          rawPromise = Promise.resolve(fetcher());
        } catch (syncErr) {
          rawPromise = Promise.reject(syncErr);
        }
        const data = await rawPromise;
        // Discard stale response superseded by a newer force refresh or eviction.
        if (flightGen.get(flightKey) !== gen) {
          return getCurrent().data;
        }
        const ts = nowFn();
        setSlice({
          data,
          fetchedAt: ts,
          loading: false,
          refreshing: false,
          error: null,
        });
        opts?.onPersist?.(data, ts);
        notify();
        return data;
      } catch (err) {
        if (flightGen.get(flightKey) !== gen) {
          return getCurrent().data;
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        const clearData = opts?.onError?.(errMsg) ?? false;
        const latest = getCurrent();
        setSlice({
          data: clearData ? null : latest.data,
          fetchedAt: clearData ? 0 : latest.fetchedAt,
          loading: false,
          refreshing: false,
          error: errMsg,
        });
        notify();
        return clearData ? null : latest.data;
      } finally {
        if (promise && inFlight.get(flightKey) === promise) {
          inFlight.delete(flightKey);
        }
      }
    })();
    promise = execPromise;

    inFlight.set(flightKey, execPromise);
    return execPromise;
  }

  function getSlice<T>(map: Map<string, CacheSlice<T>>, key: string | null): CacheSlice<T> {
    if (!key) return EMPTY_SLICE as CacheSlice<T>;
    return map.get(key) ?? (EMPTY_SLICE as CacheSlice<T>);
  }

  function markMapStale<T>(
    map: Map<string, CacheSlice<T>>,
    skipKeys?: ReadonlySet<string>,
  ): boolean {
    let changed = false;
    for (const [k, slice] of Array.from(map.entries())) {
      if (skipKeys?.has(k)) continue;
      if (slice.fetchedAt > 0) {
        map.set(k, { ...slice, fetchedAt: 0 });
        changed = true;
      }
    }
    return changed;
  }

  const store = {
    subscribe,
    getVersion: () => version,

    retainActive(kind: ActiveResourceKind, key: string | null | undefined): () => void {
      if (!key) return () => {};
      const bucket = activeRefs[kind];
      bucket.set(key, (bucket.get(key) ?? 0) + 1);
      return () => {
        const cur = bucket.get(key) ?? 0;
        if (cur <= 1) bucket.delete(key);
        else bucket.set(key, cur - 1);
      };
    },

    getDashboardSlice: () => dashboardSlice,
    ensureDashboard(rpc: SpecHarnessRpcLike, force = false) {
      latestRpc = rpc;
      return runDeduped(
        "dashboard",
        () => dashboardSlice,
        (next) => {
          dashboardSlice = next;
        },
        CACHE_TTLS.dashboardMs,
        force,
        () => rpc.call("getDashboard", {}),
        {
          onPersist: (data, ts) => writeWarmJson(storage, STORAGE_DASHBOARD_KEY, data, ts),
        },
      );
    },

    getRunDetailSlice: (runId: string | null) => getSlice(runDetails, runId),
    ensureRunDetail(rpc: SpecHarnessRpcLike, runId: string | null, force = false) {
      latestRpc = rpc;
      if (!runId) return Promise.resolve(null);
      return runDeduped(
        `run:${runId}`,
        () => getSlice(runDetails, runId),
        (next) => putBounded(runDetails, runId, next, LRU_LIMITS.runDetails),
        CACHE_TTLS.runDetailMs,
        force,
        () => rpc.call("getRunDetail", { runId }),
        {
          onPersist: (data, ts) => writeWarmJson(storage, STORAGE_LAST_RUN_KEY, data, ts),
          onError: (errMsg) => {
            if (isNotFoundErrorMessage(errMsg)) {
              const savedLast = readWarmJson(
                storage,
                STORAGE_LAST_RUN_KEY,
                nowFn(),
                runDetailSchema,
              );
              if (savedLast?.data?.run?.id === runId) {
                safeRemoveStorage(storage, STORAGE_LAST_RUN_KEY);
              }
              return true;
            }
            return false;
          },
        },
      );
    },

    getProviderCatalogSlice(hostId?: string | null) {
      return getSlice(providerCatalogs, hostId?.trim() || "default");
    },
    ensureProviderCatalog(
      rpc: SpecHarnessRpcLike,
      hostId?: string | null,
      force = false,
    ) {
      latestRpc = rpc;
      const key = hostId?.trim() || "default";
      return runDeduped(
        `catalog:${key}`,
        () => getSlice(providerCatalogs, key),
        (next) => putBounded(providerCatalogs, key, next, LRU_LIMITS.providerCatalogs),
        CACHE_TTLS.providerCatalogMs,
        force,
        async () => {
          const res = await rpc.call("listProviderCatalog", { hostId: hostId ?? null });
          return res.providers;
        },
        {
          onPersist: (providers, ts) =>
            writeWarmJson(storage, STORAGE_CATALOG_KEY, { key, providers }, ts),
        },
      );
    },

    getAvailableSkillsSlice(bbProjectId?: string | null) {
      return getSlice(availableSkills, bbProjectId?.trim() || "global");
    },
    ensureAvailableSkills(
      rpc: SpecHarnessRpcLike,
      bbProjectId?: string | null,
      force = false,
    ) {
      latestRpc = rpc;
      const key = bbProjectId?.trim() || "global";
      return runDeduped(
        `skills:${key}`,
        () => getSlice(availableSkills, key),
        (next) => putBounded(availableSkills, key, next, LRU_LIMITS.availableSkills),
        CACHE_TTLS.availableSkillsMs,
        force,
        async () => {
          const res = await rpc.call("listAvailableSkills", {
            bbProjectId: bbProjectId ?? null,
          });
          return res.skills;
        },
      );
    },

    getWorkspacePreviewSlice: (runId: string | null) => getSlice(workspacePreviews, runId),
    ensureWorkspacePreview(
      rpc: SpecHarnessRpcLike,
      runId: string | null,
      force = false,
    ) {
      latestRpc = rpc;
      if (!runId) return Promise.resolve(null);
      return runDeduped(
        `preview:${runId}`,
        () => getSlice(workspacePreviews, runId),
        (next) => putBounded(workspacePreviews, runId, next, LRU_LIMITS.workspacePreviews),
        CACHE_TTLS.workspacePreviewMs,
        force,
        () => rpc.call("getRunWorkspacePreview", { runId }),
      );
    },

    getProjectWorkspaceInfoSlice: (bbProjectId: string | null) =>
      getSlice(projectInfos, bbProjectId),
    ensureProjectWorkspaceInfo(
      rpc: SpecHarnessRpcLike,
      bbProjectId: string | null,
      force = false,
    ) {
      latestRpc = rpc;
      if (!bbProjectId) return Promise.resolve(null);
      return runDeduped(
        `projinfo:${bbProjectId}`,
        () => getSlice(projectInfos, bbProjectId),
        (next) => putBounded(projectInfos, bbProjectId, next, LRU_LIMITS.projectInfos),
        CACHE_TTLS.projectInfoMs,
        force,
        () => rpc.call("getProjectWorkspaceInfo", { bbProjectId }),
      );
    },

    getProjectChangesSlice: (bbProjectId: string | null) =>
      getSlice(projectChanges, bbProjectId),
    ensureProjectChanges(
      rpc: SpecHarnessRpcLike,
      bbProjectId: string | null,
      force = false,
    ) {
      latestRpc = rpc;
      if (!bbProjectId) return Promise.resolve(null);
      return runDeduped(
        `changes:${bbProjectId}`,
        () => getSlice(projectChanges, bbProjectId),
        (next) => putBounded(projectChanges, bbProjectId, next, LRU_LIMITS.projectChanges),
        CACHE_TTLS.projectChangesMs,
        force,
        () => rpc.call("listProjectChanges", { bbProjectId }),
      );
    },

    // Indexed strictly by threadId so ThreadTab, ContextCardRow & InfoSummaryRow share 1 cache entry.
    getThreadSnapshotSlice(threadId: string | null | undefined) {
      if (!threadId) return EMPTY_SLICE as CacheSlice<ThreadHarnessSnapshot>;
      return getSlice(threadSnapshots, threadId);
    },
    ensureThreadSnapshot(
      rpc: SpecHarnessRpcLike,
      params: { readonly threadId: string | null | undefined; readonly projectId?: string | null },
      force = false,
    ) {
      latestRpc = rpc;
      if (!params.threadId) return Promise.resolve(null);
      const tid = params.threadId;
      const pid = params.projectId ?? threadProjectHints.get(tid) ?? null;
      if (params.projectId) {
        rememberThreadProjectHint(tid, params.projectId);
      }
      return runDeduped(
        `thread:${tid}`,
        () => getSlice(threadSnapshots, tid),
        (next) => putBounded(threadSnapshots, tid, next, LRU_LIMITS.threadSnapshots),
        CACHE_TTLS.threadSnapshotMs,
        force,
        async () => {
          const snap = await rpc.call("getThreadSnapshot", { threadId: tid, projectId: pid });
          // Never resurrect an already-evicted deleted run from a slow thread snapshot response.
          if (snap.activeRun && evictedRunIds.has(snap.activeRun.run.id)) {
            return { ...snap, activeRun: null };
          }
          return snap;
        },
      );
    },

    getGateProgress(runId: string | null): GateProgressPayload | null {
      if (!runId) return null;
      return gateProgressByRun.get(runId) ?? null;
    },
    setGateProgress(payload: GateProgressPayload): void {
      if (payload.phase === "finished") {
        gateProgressByRun.delete(payload.runId);
      } else {
        gateProgressByRun.set(payload.runId, payload);
      }
      notify();
    },

    evictRun(runId: string) {
      // Record permanent session tombstone & bump flight generations so pre-delete in-flight
      // responses for run, preview, AND thread snapshots cannot resurrect the deleted run.
      recordEvictedRunTombstone(runId);
      bumpGen(`run:${runId}`);
      bumpGen(`preview:${runId}`);
      pendingRunIds.delete(runId);
      runDetails.delete(runId);
      workspacePreviews.delete(runId);
      gateProgressByRun.delete(runId);

      if (dashboardSlice.data) {
        const nextRuns = dashboardSlice.data.runs.filter((item) => item.run.id !== runId);
        const totalNeedsAttention = computeTotalNeedsAttention(nextRuns);
        dashboardSlice = {
          ...dashboardSlice,
          data: {
            ...dashboardSlice.data,
            runs: nextRuns,
            totalNeedsAttention,
          },
        };
        writeWarmJson(storage, STORAGE_DASHBOARD_KEY, dashboardSlice.data, nowFn());
      }

      const savedLast = readWarmJson(
        storage,
        STORAGE_LAST_RUN_KEY,
        nowFn(),
        runDetailSchema,
      );
      if (savedLast?.data?.run?.id === runId) {
        safeRemoveStorage(storage, STORAGE_LAST_RUN_KEY);
      }

      // Bump generation for any in-flight thread snapshot AND clear activeRun from cached matches.
      for (const flightKey of inFlight.keys()) {
        if (flightKey.startsWith("thread:")) {
          bumpGen(flightKey);
        }
      }
      for (const [tid, slice] of Array.from(threadSnapshots.entries())) {
        if (slice.data?.activeRun?.run.id === runId) {
          bumpGen(`thread:${tid}`);
          threadSnapshots.set(tid, {
            ...slice,
            data: {
              ...slice.data,
              activeRun: null,
            },
            fetchedAt: 0,
          });
        }
      }

      notify();
    },

    /**
     * Immediate realtime batch handler (also called by store-owned coalesced timers).
     */
    handleRunRealtime(
      rpc: SpecHarnessRpcLike,
      runIds: string | readonly string[] | null = null,
    ) {
      latestRpc = rpc;
      const targetSet =
        typeof runIds === "string"
          ? new Set([runIds])
          : Array.isArray(runIds) && runIds.length > 0
            ? new Set(runIds)
            : null;

      void store.ensureDashboard(rpc, true);

      const refreshedRuns = new Set<string>();
      for (const activeRunId of activeRefs.run.keys()) {
        if (evictedRunIds.has(activeRunId)) continue;
        if (!targetSet || targetSet.has(activeRunId)) {
          refreshedRuns.add(activeRunId);
          void store.ensureRunDetail(rpc, activeRunId, true);
        }
      }
      // If no active run refs registered (e.g. unit test), refresh explicitly targeted cached runs.
      if (activeRefs.run.size === 0 && targetSet) {
        for (const id of targetSet) {
          if (!evictedRunIds.has(id) && runDetails.has(id)) {
            refreshedRuns.add(id);
            void store.ensureRunDetail(rpc, id, true);
          }
        }
      }
      const runsMarkedStale = markMapStale(runDetails, refreshedRuns);

      const refreshedPreviews = new Set<string>();
      for (const activePreviewRunId of activeRefs.preview.keys()) {
        if (evictedRunIds.has(activePreviewRunId)) continue;
        if (!targetSet || targetSet.has(activePreviewRunId)) {
          refreshedPreviews.add(activePreviewRunId);
          void store.ensureWorkspacePreview(rpc, activePreviewRunId, true);
        }
      }
      const previewsMarkedStale = markMapStale(workspacePreviews, refreshedPreviews);

      const refreshedThreads = new Set<string>();
      for (const activeThreadId of activeRefs.thread.keys()) {
        refreshedThreads.add(activeThreadId);
        void store.ensureThreadSnapshot(rpc, { threadId: activeThreadId }, true);
      }
      if (activeRefs.thread.size === 0 && targetSet) {
        for (const [tid, slice] of Array.from(threadSnapshots.entries())) {
          const boundRunId = slice.data?.activeRun?.run.id;
          if (boundRunId && targetSet.has(boundRunId)) {
            refreshedThreads.add(tid);
            void store.ensureThreadSnapshot(rpc, { threadId: tid }, true);
          }
        }
      }
      const threadsMarkedStale = markMapStale(threadSnapshots, refreshedThreads);

      if (runsMarkedStale || previewsMarkedStale || threadsMarkedStale) {
        notify();
      }
    },

    handleSettingsRealtime(rpc: SpecHarnessRpcLike) {
      latestRpc = rpc;
      void store.ensureDashboard(rpc, true);

      const refreshedProjects = new Set<string>();
      for (const bbId of activeRefs.projectInfo.keys()) {
        refreshedProjects.add(bbId);
        void store.ensureProjectWorkspaceInfo(rpc, bbId, true);
      }
      const projStale = markMapStale(projectInfos, refreshedProjects);

      const refreshedRuns = new Set<string>();
      for (const activeRunId of activeRefs.run.keys()) {
        if (evictedRunIds.has(activeRunId)) continue;
        refreshedRuns.add(activeRunId);
        void store.ensureRunDetail(rpc, activeRunId, true);
      }
      const runStale = markMapStale(runDetails, refreshedRuns);
      const changesStale = markMapStale(projectChanges);

      if (projStale || runStale || changesStale) {
        notify();
      }
    },

    /**
     * Store-owned coalesced realtime ingestion: survives leader unmounts, handles
     * `run.deleted` immediately without 404 loops, and batches multi-run bursts.
     */
    scheduleRunRealtime(
      rpc: SpecHarnessRpcLike,
      event: { readonly runId?: string | null; readonly reason?: string | null },
    ) {
      latestRpc = rpc;
      const runId = event.runId?.trim() || null;
      const reason = event.reason?.trim() || null;

      if (reason === "run.deleted" && runId) {
        store.evictRun(runId);
        // Refresh dashboard & active threads cleanly without fetching the deleted runId
        if (runRealtimeTimer === null) {
          runRealtimeTimer = setTimeout(() => {
            runRealtimeTimer = null;
            const activeRpc = latestRpc;
            const batch = pendingAllRuns ? null : Array.from(pendingRunIds);
            pendingRunIds.clear();
            pendingAllRuns = false;
            if (!activeRpc) return;
            if (batch && batch.length > 0) {
              store.handleRunRealtime(activeRpc, batch);
            } else {
              void store.ensureDashboard(activeRpc, true);
              for (const tid of activeRefs.thread.keys()) {
                void store.ensureThreadSnapshot(activeRpc, { threadId: tid }, true);
              }
            }
          }, coalesceMs);
        }
        return;
      }

      if (runId && gateProgressByRun.has(runId) && reason?.startsWith("gate.")) {
        gateProgressByRun.delete(runId);
      }

      if (runId) {
        pendingRunIds.add(runId);
      } else {
        pendingAllRuns = true;
      }

      if (runRealtimeTimer !== null) return;
      runRealtimeTimer = setTimeout(() => {
        runRealtimeTimer = null;
        const activeRpc = latestRpc;
        const batch = pendingAllRuns ? null : Array.from(pendingRunIds);
        pendingRunIds.clear();
        pendingAllRuns = false;
        if (!activeRpc) return;
        store.handleRunRealtime(activeRpc, batch);
      }, coalesceMs);
    },

    scheduleSettingsRealtime(rpc: SpecHarnessRpcLike) {
      latestRpc = rpc;
      if (settingsRealtimeTimer !== null) return;
      settingsRealtimeTimer = setTimeout(() => {
        settingsRealtimeTimer = null;
        const activeRpc = latestRpc;
        if (!activeRpc) return;
        store.handleSettingsRealtime(activeRpc);
      }, coalesceMs);
    },

    handleReconnect(rpc: SpecHarnessRpcLike) {
      latestRpc = rpc;
      gateProgressByRun.clear();
      store.handleRunRealtime(rpc, null);
      store.handleSettingsRealtime(rpc);
    },

    handleFocusRefresh(rpc: SpecHarnessRpcLike) {
      latestRpc = rpc;
      void store.ensureDashboard(rpc, false);
      for (const activeRunId of activeRefs.run.keys()) {
        if (evictedRunIds.has(activeRunId)) continue;
        void store.ensureRunDetail(rpc, activeRunId, false);
      }
      for (const activeThreadId of activeRefs.thread.keys()) {
        void store.ensureThreadSnapshot(rpc, { threadId: activeThreadId }, false);
      }
    },

    bindRpc(rpc: SpecHarnessRpcLike) {
      latestRpc = rpc;
    },
  };

  return store;
}

export type SpecHarnessClientStore = ReturnType<typeof createSpecHarnessClientStore>;

let singletonStore: SpecHarnessClientStore | null = null;

export function getSpecHarnessClientStore(): SpecHarnessClientStore {
  if (!singletonStore) {
    singletonStore = createSpecHarnessClientStore();
  }
  return singletonStore;
}
