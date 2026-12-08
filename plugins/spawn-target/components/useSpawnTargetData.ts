import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_showErrorToast,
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

export function useSpawnTargetState() {
  const rpc = useRpc<SpawnTargetRpcContract>();
  const [state, setState] = useState<SpawnTargetStateSnapshot>({
    presets: [],
    recents: [],
    settings: DEFAULT_SETTINGS,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(async () => {
    try {
      const next = await rpc.call("state_get", null);
      setState(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }, [rpc]);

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
        setState((prev) => ({ ...prev, recents: res.recents }));
      } catch {
        // Non-blocking: inserting the pill already succeeded locally.
      }
    },
    [rpc],
  );

  const togglePreset = useCallback(
    async (input: {
      spec: SpawnTargetSpec;
      alias?: string;
      label?: string;
    }) => {
      try {
        const res = await rpc.call("preset_toggle", input);
        setState((prev) => ({ ...prev, presets: res.presets }));
        return res.pinned;
      } catch (err) {
        experimental_showErrorToast({
          error: err,
          fallbackMessage: "更新置顶预设失败",
        });
        throw err;
      }
    },
    [rpc],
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
        setState((prev) => ({ ...prev, presets: res.presets }));
        return res.preset;
      } catch (err) {
        experimental_showErrorToast({
          error: err,
          fallbackMessage: "保存预设失败",
        });
        throw err;
      }
    },
    [rpc],
  );

  const removePreset = useCallback(
    async (id: string) => {
      try {
        const res = await rpc.call("preset_remove", { id });
        setState((prev) => ({ ...prev, presets: res.presets }));
      } catch (err) {
        experimental_showErrorToast({
          error: err,
          fallbackMessage: "删除预设失败",
        });
        throw err;
      }
    },
    [rpc],
  );

  const clearRecents = useCallback(async () => {
    try {
      const res = await rpc.call("recent_clear", null);
      setState((prev) => ({ ...prev, recents: res.recents }));
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "清空最近记录失败",
      });
      throw err;
    }
  }, [rpc]);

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

export function useSpawnTargetCatalog(scope?: {
  threadId?: string | null;
  projectId?: string | null;
  environmentId?: string | null;
}) {
  const rpc = useRpc<SpawnTargetRpcContract>();
  const providerDirectory = experimental_useProviders();
  const [providers, setProviders] = useState<CatalogProviderEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const threadId = scope?.threadId ?? null;
  const projectId = scope?.projectId ?? null;
  const environmentId = scope?.environmentId ?? null;

  const loadCatalog = useCallback(
    async (forceRefresh = false) => {
      const reqId = ++requestSeqRef.current;
      if (forceRefresh) {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }
      try {
        const res = await rpc.call("catalog_get", {
          threadId,
          projectId,
          environmentId,
          forceRefresh,
        });
        if (requestSeqRef.current !== reqId) return;
        setProviders(res.providers);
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
    [environmentId, projectId, rpc, threadId],
  );

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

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
