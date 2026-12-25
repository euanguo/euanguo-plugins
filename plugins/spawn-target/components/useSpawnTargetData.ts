import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_showErrorToast,
  experimental_usePluginId,
  experimental_useProviders,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type {
  CatalogProviderEntry,
  SpawnTargetSettingsSnapshot,
  SpawnTargetSpec,
  SpawnTargetStateSnapshot,
} from "../lib/target-spec.ts";
import type { SpawnTargetRpcContract } from "../server/contract.ts";

const DEFAULT_SETTINGS: SpawnTargetSettingsSnapshot = {
  mentionTrigger: "!",
  enableSpawnTool: true,
  defaultToolPermissionMode: "inherit",
  enforceStrictChildSpawn: true,
};

const DEFAULT_STATE: SpawnTargetStateSnapshot = {
  presets: [],
  recents: [],
  settings: DEFAULT_SETTINGS,
};

const MAX_CLIENT_CATALOG_SCOPES = 12;

interface StoredCatalogEntry {
  providers: CatalogProviderEntry[];
  fetchedAt: string;
  scopeKey: string;
  updatedAt: number;
}

interface StoredCatalogSnapshot {
  version: 1;
  lastScopeKey: string;
  scopes: Record<string, StoredCatalogEntry>;
}

const rawJsonMemo = new Map<string, { raw: string; value: unknown }>();

function readLocalStorageJson<T>(
  key: string,
  validate: (raw: unknown) => T | null,
): T | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const cached = rawJsonMemo.get(key);
    if (cached && cached.raw === raw) {
      return cached.value as T;
    }
    const parsed = validate(JSON.parse(raw));
    if (!parsed) return null;
    rawJsonMemo.set(key, { raw, value: parsed });
    return parsed;
  } catch {
    return null;
  }
}

function writeLocalStorageJson(key: string, value: unknown): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const raw = JSON.stringify(value);
    window.localStorage.setItem(key, raw);
    rawJsonMemo.set(key, { raw, value });
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function stateCacheKey(pluginId: string): string {
  return `bb:plugin:${pluginId}:state-cache:v1`;
}

function catalogCacheKey(pluginId: string): string {
  return `bb:plugin:${pluginId}:catalog-cache:v1`;
}

function validateStateSnapshot(raw: unknown): SpawnTargetStateSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<SpawnTargetStateSnapshot>;
  if (!Array.isArray(obj.presets) || !Array.isArray(obj.recents)) return null;
  if (!obj.settings || typeof obj.settings !== "object") return null;
  return obj as SpawnTargetStateSnapshot;
}

function validateCatalogSnapshot(raw: unknown): StoredCatalogSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<StoredCatalogSnapshot>;
  if (obj.version !== 1 || !obj.scopes || typeof obj.scopes !== "object") {
    return null;
  }
  return obj as StoredCatalogSnapshot;
}

function readCachedState(pluginId: string): SpawnTargetStateSnapshot | null {
  return readLocalStorageJson(stateCacheKey(pluginId), validateStateSnapshot);
}

function writeCachedState(
  pluginId: string,
  state: SpawnTargetStateSnapshot,
): void {
  writeLocalStorageJson(stateCacheKey(pluginId), state);
}

function readCachedCatalog(
  pluginId: string,
  preferredScopeKey: string,
): StoredCatalogEntry | null {
  const snapshot = readLocalStorageJson(
    catalogCacheKey(pluginId),
    validateCatalogSnapshot,
  );
  if (!snapshot) return null;

  const exact = snapshot.scopes[preferredScopeKey];
  if (exact && Array.isArray(exact.providers) && exact.providers.length > 0) {
    return exact;
  }

  const last = snapshot.scopes[snapshot.lastScopeKey];
  if (last && Array.isArray(last.providers) && last.providers.length > 0) {
    return last;
  }

  const entries = Object.values(snapshot.scopes)
    .filter((entry) => Array.isArray(entry.providers) && entry.providers.length > 0)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return entries[0] ?? null;
}

function writeCachedCatalog(
  pluginId: string,
  clientScopeKey: string,
  entry: {
    providers: CatalogProviderEntry[];
    fetchedAt: string;
    scopeKey: string;
  },
): void {
  const existing =
    readLocalStorageJson(catalogCacheKey(pluginId), validateCatalogSnapshot) ?? {
      version: 1 as const,
      lastScopeKey: entry.scopeKey,
      scopes: {},
    };

  const nowMs = Date.now();
  const nextEntry: StoredCatalogEntry = {
    providers: entry.providers,
    fetchedAt: entry.fetchedAt,
    scopeKey: entry.scopeKey,
    updatedAt: nowMs,
  };

  const nextScopes: Record<string, StoredCatalogEntry> = {
    ...existing.scopes,
    [entry.scopeKey]: nextEntry,
    ...(clientScopeKey !== entry.scopeKey
      ? { [clientScopeKey]: nextEntry }
      : {}),
  };

  const keys = Object.keys(nextScopes);
  if (keys.length > MAX_CLIENT_CATALOG_SCOPES) {
    const sorted = keys.sort(
      (a, b) =>
        (nextScopes[b]?.updatedAt ?? 0) - (nextScopes[a]?.updatedAt ?? 0),
    );
    for (const staleKey of sorted.slice(MAX_CLIENT_CATALOG_SCOPES)) {
      delete nextScopes[staleKey];
    }
  }

  writeLocalStorageJson(catalogCacheKey(pluginId), {
    version: 1 as const,
    lastScopeKey: entry.scopeKey,
    scopes: nextScopes,
  });
}

function computeClientCatalogFingerprint(
  providers: readonly CatalogProviderEntry[],
): string {
  return JSON.stringify(
    providers.map((p) => ({
      id: p.id,
      displayName: p.displayName,
      available: p.available,
      supportsServiceTier: p.supportsServiceTier,
      modelLoadError: p.modelLoadError,
      models: p.models.map((m) => ({
        id: m.id,
        model: m.model,
        displayName: m.displayName,
        isDefault: m.isDefault,
        defaultReasoningEffort: m.defaultReasoningEffort,
        efforts: m.supportedReasoningEfforts.map((e) => e.id),
        tiers: m.supportedServiceTiers.map((t) => t.id),
      })),
    })),
  );
}

export function useSpawnTargetState() {
  const rpc = useRpc<SpawnTargetRpcContract>();
  const pluginId = experimental_usePluginId();
  const initialCachedState = useMemo(
    () => readCachedState(pluginId),
    [pluginId],
  );
  const [state, setState] = useState<SpawnTargetStateSnapshot>(
    () => initialCachedState ?? DEFAULT_STATE,
  );
  const [isLoading, setIsLoading] = useState(() => initialCachedState === null);
  const [error, setError] = useState<string | null>(null);
  const stateJsonRef = useRef<string>(
    initialCachedState ? JSON.stringify(initialCachedState) : "",
  );

  const commitState = useCallback(
    (next: SpawnTargetStateSnapshot) => {
      const serialized = JSON.stringify(next);
      if (serialized !== stateJsonRef.current) {
        stateJsonRef.current = serialized;
        setState(next);
      }
      writeCachedState(pluginId, next);
    },
    [pluginId],
  );

  const refetch = useCallback(async () => {
    try {
      const next = await rpc.call("state_get", null);
      commitState(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }, [commitState, rpc]);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  useRealtime("state-changed", () => {
    void refetch();
  });

  const recordRecent = useCallback(
    async (spec: SpawnTargetSpec) => {
      try {
        const res = await rpc.call("record_recent", { spec });
        setState((prev) => {
          const next = { ...prev, recents: res.recents };
          stateJsonRef.current = JSON.stringify(next);
          writeCachedState(pluginId, next);
          return next;
        });
      } catch {
        // Non-blocking: inserting the pill already succeeded locally.
      }
    },
    [pluginId, rpc],
  );

  const togglePreset = useCallback(
    async (input: {
      spec: SpawnTargetSpec;
      alias?: string;
      label?: string;
    }) => {
      try {
        const res = await rpc.call("preset_toggle", input);
        setState((prev) => {
          const next = { ...prev, presets: res.presets };
          stateJsonRef.current = JSON.stringify(next);
          writeCachedState(pluginId, next);
          return next;
        });
        return res.pinned;
      } catch (err) {
        experimental_showErrorToast({
          error: err,
          fallbackMessage: "更新置顶预设失败",
        });
        throw err;
      }
    },
    [pluginId, rpc],
  );

  const upsertPreset = useCallback(
    async (input: {
      id?: string;
      alias?: string;
      label?: string;
      spec: SpawnTargetSpec;
    }) => {
      try {
        const res = await rpc.call("preset_upsert", input);
        setState((prev) => {
          const next = { ...prev, presets: res.presets };
          stateJsonRef.current = JSON.stringify(next);
          writeCachedState(pluginId, next);
          return next;
        });
        return res.preset;
      } catch (err) {
        experimental_showErrorToast({
          error: err,
          fallbackMessage: "保存预设失败",
        });
        throw err;
      }
    },
    [pluginId, rpc],
  );

  const removePreset = useCallback(
    async (id: string) => {
      try {
        const res = await rpc.call("preset_remove", { id });
        setState((prev) => {
          const next = { ...prev, presets: res.presets };
          stateJsonRef.current = JSON.stringify(next);
          writeCachedState(pluginId, next);
          return next;
        });
      } catch (err) {
        experimental_showErrorToast({
          error: err,
          fallbackMessage: "删除预设失败",
        });
        throw err;
      }
    },
    [pluginId, rpc],
  );

  const clearRecents = useCallback(async () => {
    try {
      const res = await rpc.call("recent_clear", null);
      setState((prev) => {
        const next = { ...prev, recents: res.recents };
        stateJsonRef.current = JSON.stringify(next);
        writeCachedState(pluginId, next);
        return next;
      });
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "清空最近记录失败",
      });
      throw err;
    }
  }, [pluginId, rpc]);

  return {
    state,
    isLoading,
    error,
    refetch,
    recordRecent,
    togglePreset,
    upsertPreset,
    removePreset,
    clearRecents,
  };
}

export function shouldPreserveCachedCatalogOnResponse(
  res: { stale?: boolean; providers: readonly CatalogProviderEntry[] },
  existingProviderCount: number,
): boolean {
  return (
    res.stale === true &&
    res.providers.length === 0 &&
    existingProviderCount > 0
  );
}

export function useSpawnTargetCatalog(scope?: {
  threadId?: string | null;
  projectId?: string | null;
  environmentId?: string | null;
}) {
  const rpc = useRpc<SpawnTargetRpcContract>();
  const pluginId = experimental_usePluginId();
  const providerDirectory = experimental_useProviders();

  const threadId = scope?.threadId ?? null;
  const projectId = scope?.projectId ?? null;
  const environmentId = scope?.environmentId ?? null;

  const clientScopeKey = environmentId
    ? `env:${environmentId}`
    : projectId
      ? `proj:${projectId}`
      : threadId
        ? `thr:${threadId}`
        : "default";

  const initialCached = useMemo(
    () => readCachedCatalog(pluginId, clientScopeKey),
    // Read initial snapshot once on mount; scope changes handle incremental updates below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pluginId],
  );

  const [providers, setProviders] = useState<CatalogProviderEntry[]>(
    () => initialCached?.providers ?? [],
  );
  const [isLoading, setIsLoading] = useState(() => initialCached === null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const providersRef = useRef<CatalogProviderEntry[]>(providers);
  providersRef.current = providers;
  const isRefreshingRef = useRef(false);
  isRefreshingRef.current = isRefreshing;
  const fingerprintRef = useRef<string>(
    initialCached ? computeClientCatalogFingerprint(initialCached.providers) : "",
  );

  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      const reqId = ++requestSeqRef.current;
      if (forceRefresh) {
        setIsRefreshing(true);
      } else if (providersRef.current.length === 0) {
        setIsLoading(true);
      }

      // If switching scopes while mounted, seed immediately from any exact cached snapshot
      // without blanking existing providers.
      if (!forceRefresh) {
        const scoped = readCachedCatalog(pluginId, clientScopeKey);
        if (scoped && scoped.providers.length > 0) {
          const nextFp = computeClientCatalogFingerprint(scoped.providers);
          if (nextFp !== fingerprintRef.current || providersRef.current.length === 0) {
            fingerprintRef.current = nextFp;
            providersRef.current = scoped.providers;
            setProviders(scoped.providers);
          }
          setIsLoading(false);
        }
      }

      try {
        const res = await rpc.call("catalog_get", {
          threadId,
          projectId,
          environmentId,
          forceRefresh,
        });
        if (requestSeqRef.current !== reqId) return;

        if (
          shouldPreserveCachedCatalogOnResponse(res, providersRef.current.length)
        ) {
          setError(null);
          return;
        }

        writeCachedCatalog(pluginId, clientScopeKey, {
          providers: res.providers,
          fetchedAt: res.fetchedAt,
          scopeKey: res.scopeKey,
        });

        const nextFp = computeClientCatalogFingerprint(res.providers);
        if (
          nextFp !== fingerprintRef.current ||
          providersRef.current.length === 0
        ) {
          fingerprintRef.current = nextFp;
          setProviders(res.providers);
        }
        setError(null);
      } catch (err) {
        if (requestSeqRef.current !== reqId) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (requestSeqRef.current === reqId) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [clientScopeKey, environmentId, pluginId, projectId, rpc, threadId],
  );

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

  useRealtime("catalog-updated", () => {
    if (!isRefreshingRef.current) {
      void loadCatalog(false);
    }
  });

  const providerMetaMap = useMemo(() => {
    const map = new Map<
      string,
      (typeof providerDirectory.providers)[number]
    >();
    for (const item of providerDirectory.providers) {
      map.set(item.id, item);
    }
    return map;
  }, [providerDirectory.providers]);

  const sortedProviders = useMemo(() => {
    const base =
      providers.length > 0
        ? providers
        : providerDirectory.providers.map(
            (item): CatalogProviderEntry => ({
              id: item.id,
              displayName: item.displayName,
              available: item.available,
              supportsServiceTier: item.capabilities.supportsServiceTier,
              fallbackReasoningLevels: (item.reasoningLevels ?? []).map((r) => ({
                id: r.id,
                label: r.label,
                ...(r.description ? { description: r.description } : {}),
              })),
              fallbackServiceTiers: (item.serviceTiers ?? []).map((t) => ({
                id: t.id,
                label: t.label,
                ...(t.description ? { description: t.description } : {}),
              })),
              models: [],
              modelLoadError: null,
            }),
          );

    return [...base].sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
    });
  }, [providerDirectory.providers, providers]);

  return {
    providers: sortedProviders,
    providerMetaMap,
    isLoading: isLoading && providers.length === 0,
    isRefreshing,
    error,
    refresh: () => loadCatalog(true),
  };
}
