import type {
  AvailableSkillItem,
  DashboardData,
  DetectedGateSuggestion,
  HoldoutSlot,
  OpenSpecChangeInfo,
  ProjectConfig,
  ProviderCatalogEntry,
  RunDetail,
  RunWorkspacePreview,
  StageModelCascades,
  StageSkillsConfig,
  ThreadHarnessSnapshot,
} from "./schemas.ts";

export interface ProjectWorkspaceInfoData {
  readonly project: ProjectConfig;
  readonly holdouts: HoldoutSlot[];
  readonly effectiveCascades: StageModelCascades;
  readonly effectiveStageSkills: StageSkillsConfig;
  readonly detectedGates: DetectedGateSuggestion[];
  readonly openspecDetected: boolean;
  readonly openspecCliAvailable: boolean;
  readonly changes: OpenSpecChangeInfo[];
}

export interface ProjectChangesData {
  readonly project: ProjectConfig;
  readonly openspecDetected: boolean;
  readonly openspecCliAvailable: boolean;
  readonly changes: OpenSpecChangeInfo[];
}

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

const STORAGE_DASHBOARD_KEY = "sh:cache:v1:dashboard";
const STORAGE_LAST_RUN_KEY = "sh:cache:v1:lastRun";
const STORAGE_CATALOG_KEY = "sh:cache:v1:catalog";
const WARM_START_MAX_AGE_MS = 24 * 60 * 60_000;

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

function readWarmJson<T>(
  storage: SimpleStorageLike | null,
  key: string,
  now: number,
): { readonly data: T; readonly savedAt: number } | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { readonly savedAt?: unknown; readonly data?: T };
    if (
      typeof parsed?.savedAt !== "number" ||
      now - parsed.savedAt > WARM_START_MAX_AGE_MS ||
      parsed.data === undefined ||
      parsed.data === null
    ) {
      return null;
    }
    return { data: parsed.data, savedAt: parsed.savedAt };
  } catch {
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

function putBounded<T>(map: Map<string, CacheSlice<T>>, key: string, value: CacheSlice<T>, max: number): void {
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

export function createSpecHarnessClientStore(options?: {
  readonly storage?: SimpleStorageLike | null;
  readonly now?: () => number;
}) {
  const storage = options?.storage === undefined ? getDefaultStorage() : options.storage;
  const nowFn = options?.now ?? (() => Date.now());
  const listeners = new Set<() => void>();
  const inFlight = new Map<string, Promise<unknown>>();
  let version = 0;

  const initNow = nowFn();
  const warmDashboard = readWarmJson<DashboardData>(storage, STORAGE_DASHBOARD_KEY, initNow);
  let dashboardSlice: CacheSlice<DashboardData> = warmDashboard
    ? {
        data: warmDashboard.data,
        // Mark fetchedAt as 0 so first mount renders 0ms warm data AND silently refreshes once.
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
  const warmLastRun = readWarmJson<RunDetail>(storage, STORAGE_LAST_RUN_KEY, initNow);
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
  const warmCatalog = readWarmJson<{
    readonly key: string;
    readonly providers: ProviderCatalogEntry[];
  }>(storage, STORAGE_CATALOG_KEY, initNow);
  if (warmCatalog?.data?.key && Array.isArray(warmCatalog.data.providers)) {
    providerCatalogs.set(warmCatalog.data.key, {
      data: warmCatalog.data.providers,
      fetchedAt: warmCatalog.savedAt,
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

  function isFresh(fetchedAt: number, ttlMs: number): boolean {
    return fetchedAt > 0 && nowFn() - fetchedAt < ttlMs;
  }

  async function runDeduped<T>(
    flightKey: string,
    getCurrent: () => CacheSlice<T>,
    setSlice: (next: CacheSlice<T>) => void,
    ttlMs: number,
    force: boolean,
    fetcher: () => Promise<T>,
    onPersist?: (data: T, ts: number) => void,
  ): Promise<T | null> {
    const cur = getCurrent();
    if (!force && cur.data !== null && isFresh(cur.fetchedAt, ttlMs)) {
      return cur.data;
    }
    const existing = inFlight.get(flightKey);
    if (existing) {
      return (await existing) as T | null;
    }

    setSlice({
      ...cur,
      loading: cur.data === null,
      refreshing: cur.data !== null,
      error: null,
    });
    notify();

    const promise = (async (): Promise<T | null> => {
      try {
        const data = await fetcher();
        const ts = nowFn();
        setSlice({
          data,
          fetchedAt: ts,
          loading: false,
          refreshing: false,
          error: null,
        });
        onPersist?.(data, ts);
        notify();
        return data;
      } catch (err) {
        const latest = getCurrent();
        setSlice({
          ...latest,
          loading: false,
          refreshing: false,
          error: err instanceof Error ? err.message : String(err),
        });
        notify();
        return latest.data;
      } finally {
        inFlight.delete(flightKey);
      }
    })();

    inFlight.set(flightKey, promise);
    return promise;
  }

  function getSlice<T>(map: Map<string, CacheSlice<T>>, key: string | null): CacheSlice<T> {
    if (!key) return EMPTY_SLICE as CacheSlice<T>;
    return map.get(key) ?? (EMPTY_SLICE as CacheSlice<T>);
  }

  return {
    subscribe,
    getVersion: () => version,

    getDashboardSlice: () => dashboardSlice,
    ensureDashboard(rpc: SpecHarnessRpcLike, force = false) {
      return runDeduped(
        "dashboard",
        () => dashboardSlice,
        (next) => {
          dashboardSlice = next;
        },
        CACHE_TTLS.dashboardMs,
        force,
        () => rpc.call("getDashboard", {}),
        (data, ts) => writeWarmJson(storage, STORAGE_DASHBOARD_KEY, data, ts),
      );
    },

    getRunDetailSlice: (runId: string | null) => getSlice(runDetails, runId),
    ensureRunDetail(rpc: SpecHarnessRpcLike, runId: string | null, force = false) {
      if (!runId) return Promise.resolve(null);
      return runDeduped(
        `run:${runId}`,
        () => getSlice(runDetails, runId),
        (next) => putBounded(runDetails, runId, next, LRU_LIMITS.runDetails),
        CACHE_TTLS.runDetailMs,
        force,
        () => rpc.call("getRunDetail", { runId }),
        (data, ts) => writeWarmJson(storage, STORAGE_LAST_RUN_KEY, data, ts),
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
        (providers, ts) =>
          writeWarmJson(storage, STORAGE_CATALOG_KEY, { key, providers }, ts),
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

    getThreadSnapshotSlice(threadId: string | null | undefined, projectId?: string | null) {
      if (!threadId) return EMPTY_SLICE as CacheSlice<ThreadHarnessSnapshot>;
      return getSlice(threadSnapshots, `${threadId}:${projectId ?? ""}`);
    },
    ensureThreadSnapshot(
      rpc: SpecHarnessRpcLike,
      params: { readonly threadId: string | null | undefined; readonly projectId?: string | null },
      force = false,
    ) {
      if (!params.threadId) return Promise.resolve(null);
      const tid = params.threadId;
      const pid = params.projectId ?? null;
      const key = `${tid}:${pid ?? ""}`;
      return runDeduped(
        `thread:${key}`,
        () => getSlice(threadSnapshots, key),
        (next) => putBounded(threadSnapshots, key, next, LRU_LIMITS.threadSnapshots),
        CACHE_TTLS.threadSnapshotMs,
        force,
        () => rpc.call("getThreadSnapshot", { threadId: tid, projectId: pid }),
      );
    },

    /**
     * Coalesced realtime invalidation: silently refreshes dashboard and only the
     * affected run / preview / latest thread snapshot without ever blanking UI.
     */
    handleRunRealtime(rpc: SpecHarnessRpcLike, runId?: string | null) {
      void this.ensureDashboard(rpc, true);
      if (runId && runDetails.has(runId)) {
        void this.ensureRunDetail(rpc, runId, true);
      } else {
        const keys = Array.from(runDetails.keys());
        const latestKey = keys[keys.length - 1];
        if (latestKey) void this.ensureRunDetail(rpc, latestKey, true);
      }
      if (runId && workspacePreviews.has(runId)) {
        // Mark preview stale so next view silently refreshes without firing eager git diff
        const prev = workspacePreviews.get(runId);
        if (prev) workspacePreviews.set(runId, { ...prev, fetchedAt: 0 });
      }
      const snapshotKeys = Array.from(threadSnapshots.keys());
      const latestSnapKey = snapshotKeys[snapshotKeys.length - 1];
      for (const [key, slice] of threadSnapshots.entries()) {
        const matchesRun = Boolean(runId && slice.data?.activeRun?.run.id === runId);
        if (matchesRun || key === latestSnapKey) {
          const sep = key.indexOf(":");
          const tid = sep >= 0 ? key.slice(0, sep) : key;
          const pid = sep >= 0 ? key.slice(sep + 1) || null : null;
          void this.ensureThreadSnapshot(rpc, { threadId: tid, projectId: pid }, true);
        } else if (slice.fetchedAt > 0) {
          threadSnapshots.set(key, { ...slice, fetchedAt: 0 });
        }
      }
    },

    handleSettingsRealtime(rpc: SpecHarnessRpcLike) {
      void this.ensureDashboard(rpc, true);
      const projKeys = Array.from(projectInfos.keys());
      const latestProjKey = projKeys[projKeys.length - 1];
      for (const [bbId, slice] of projectInfos.entries()) {
        if (bbId === latestProjKey) {
          void this.ensureProjectWorkspaceInfo(rpc, bbId, true);
        } else if (slice.fetchedAt > 0) {
          projectInfos.set(bbId, { ...slice, fetchedAt: 0 });
        }
      }
      const keys = Array.from(runDetails.keys());
      const latestKey = keys[keys.length - 1];
      if (latestKey) void this.ensureRunDetail(rpc, latestKey, true);
    },

    evictRun(runId: string) {
      runDetails.delete(runId);
      workspacePreviews.delete(runId);
      if (dashboardSlice.data) {
        dashboardSlice = {
          ...dashboardSlice,
          data: {
            ...dashboardSlice.data,
            runs: dashboardSlice.data.runs.filter((item) => item.run.id !== runId),
          },
        };
        writeWarmJson(storage, STORAGE_DASHBOARD_KEY, dashboardSlice.data, nowFn());
      }
      const savedLast = readWarmJson<RunDetail>(storage, STORAGE_LAST_RUN_KEY, nowFn());
      if (savedLast?.data?.run?.id === runId) {
        try {
          storage?.removeItem(STORAGE_LAST_RUN_KEY);
        } catch {
          // Ignore storage errors
        }
      }
      notify();
    },
  };
}

export type SpecHarnessClientStore = ReturnType<typeof createSpecHarnessClientStore>;

let singletonStore: SpecHarnessClientStore | null = null;

export function getSpecHarnessClientStore(): SpecHarnessClientStore {
  if (!singletonStore) {
    singletonStore = createSpecHarnessClientStore();
  }
  return singletonStore;
}
