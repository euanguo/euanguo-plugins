import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import {
  type ProjectChangesData,
  type ProjectWorkspaceInfoData,
  type SpecHarnessRpcLike,
  getSpecHarnessClientStore,
} from "../lib/client-cache.ts";
import type { SpecHarnessRpcContract } from "../lib/contract.ts";
import {
  SPEC_HARNESS_GATE_PROGRESS_CHANNEL,
  SPEC_HARNESS_RUN_CHANNEL,
  SPEC_HARNESS_SETTINGS_CHANNEL,
} from "../lib/realtime-channels.ts";
import type {
  AvailableSkillItem,
  DashboardData,
  GateProgressPayload,
  ProviderCatalogEntry,
  RunDetail,
  RunWorkspacePreview,
  ThreadHarnessSnapshot,
} from "../lib/schemas.ts";

// Single-leader realtime election across all mounted slots (Badge + Sidebar + Workbench + ThreadTab + Settings).
// Prevents duplicate getDashboard calls and duplicate realtime listeners when multiple slots mount together.
const realtimeBridgeOwners = new Set<symbol>();

function isBridgeLeader(token: symbol | null): boolean {
  return token !== null && realtimeBridgeOwners.values().next().value === token;
}

function useHarnessRealtimeBridge(): void {
  const store = getSpecHarnessClientStore();
  const rpc = useRpc<SpecHarnessRpcContract>() as unknown as SpecHarnessRpcLike;
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const tokenRef = useRef<symbol | null>(null);
  const runTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settingsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRunIdRef = useRef<string | null>(null);
  const lastFocusRef = useRef(0);

  useEffect(() => {
    const token = Symbol("sh-realtime-bridge");
    tokenRef.current = token;
    realtimeBridgeOwners.add(token);

    const onFocusOrVisible = () => {
      if (!isBridgeLeader(token)) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      const now = Date.now();
      if (now - lastFocusRef.current < 8_000) return;
      lastFocusRef.current = now;
      void store.ensureDashboard(rpcRef.current, false);
    };

    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocusOrVisible);
      document.addEventListener("visibilitychange", onFocusOrVisible);
    }

    return () => {
      realtimeBridgeOwners.delete(token);
      if (tokenRef.current === token) tokenRef.current = null;
      if (runTimerRef.current) {
        clearTimeout(runTimerRef.current);
        runTimerRef.current = null;
      }
      if (settingsTimerRef.current) {
        clearTimeout(settingsTimerRef.current);
        settingsTimerRef.current = null;
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocusOrVisible);
        document.removeEventListener("visibilitychange", onFocusOrVisible);
      }
    };
  }, [store]);

  const connectionState = useRealtimeConnectionState();
  const prevConnRef = useRef(connectionState);
  useEffect(() => {
    const prev = prevConnRef.current;
    prevConnRef.current = connectionState;
    if (
      prev === "reconnecting" &&
      connectionState === "connected" &&
      isBridgeLeader(tokenRef.current)
    ) {
      store.handleRunRealtime(rpcRef.current, null);
    }
  }, [connectionState, store]);

  useRealtime(SPEC_HARNESS_RUN_CHANNEL, (payload) => {
    if (!isBridgeLeader(tokenRef.current)) return;
    const runId =
      payload && typeof payload === "object" && "runId" in payload
        ? String((payload as { runId?: unknown }).runId ?? "") || null
        : null;
    if (runId) pendingRunIdRef.current = runId;
    if (runTimerRef.current !== null) return;
    runTimerRef.current = setTimeout(() => {
      runTimerRef.current = null;
      const targetRunId = pendingRunIdRef.current;
      pendingRunIdRef.current = null;
      store.handleRunRealtime(rpcRef.current, targetRunId);
    }, 200);
  });

  useRealtime(SPEC_HARNESS_SETTINGS_CHANNEL, () => {
    if (!isBridgeLeader(tokenRef.current)) return;
    if (settingsTimerRef.current !== null) return;
    settingsTimerRef.current = setTimeout(() => {
      settingsTimerRef.current = null;
      store.handleSettingsRealtime(rpcRef.current);
    }, 200);
  });
}

export function useHarnessDashboard(): {
  readonly data: DashboardData | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  useHarnessRealtimeBridge();
  const store = getSpecHarnessClientStore();
  const rpc = useRpc<SpecHarnessRpcContract>() as unknown as SpecHarnessRpcLike;

  const slice = useSyncExternalStore(
    store.subscribe,
    () => store.getDashboardSlice(),
    () => store.getDashboardSlice(),
  );

  useEffect(() => {
    void store.ensureDashboard(rpc, false);
  }, [rpc, store]);

  const refresh = useCallback(() => {
    void store.ensureDashboard(rpc, true);
  }, [rpc, store]);

  return {
    data: slice.data,
    loading: slice.loading && slice.data === null,
    refreshing: slice.refreshing,
    error: slice.error,
    refresh,
  };
}

export function useHarnessRunDetail(runId: string | null): {
  readonly data: RunDetail | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  useHarnessRealtimeBridge();
  const store = getSpecHarnessClientStore();
  const rpc = useRpc<SpecHarnessRpcContract>() as unknown as SpecHarnessRpcLike;

  const slice = useSyncExternalStore(
    store.subscribe,
    () => store.getRunDetailSlice(runId),
    () => store.getRunDetailSlice(runId),
  );

  useEffect(() => {
    if (runId) {
      void store.ensureRunDetail(rpc, runId, false);
    }
  }, [rpc, runId, store]);

  const refresh = useCallback(() => {
    if (runId) void store.ensureRunDetail(rpc, runId, true);
  }, [rpc, runId, store]);

  return {
    data: slice.data,
    loading: Boolean(runId) && slice.loading && slice.data === null,
    refreshing: slice.refreshing,
    error: slice.error,
    refresh,
  };
}

export function useHarnessThreadSnapshot(params: {
  readonly threadId: string | null | undefined;
  readonly projectId?: string | null | undefined;
}): {
  readonly data: ThreadHarnessSnapshot | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  useHarnessRealtimeBridge();
  const store = getSpecHarnessClientStore();
  const rpc = useRpc<SpecHarnessRpcContract>() as unknown as SpecHarnessRpcLike;
  const threadId = params.threadId ?? null;
  const projectId = params.projectId ?? null;

  const slice = useSyncExternalStore(
    store.subscribe,
    () => store.getThreadSnapshotSlice(threadId, projectId),
    () => store.getThreadSnapshotSlice(threadId, projectId),
  );

  useEffect(() => {
    if (threadId) {
      void store.ensureThreadSnapshot(rpc, { threadId, projectId }, false);
    }
  }, [projectId, rpc, store, threadId]);

  const refresh = useCallback(() => {
    if (threadId) {
      void store.ensureThreadSnapshot(rpc, { threadId, projectId }, true);
    }
  }, [projectId, rpc, store, threadId]);

  return {
    data: slice.data,
    loading: Boolean(threadId) && slice.loading && slice.data === null,
    refreshing: slice.refreshing,
    error: slice.error,
    refresh,
  };
}

export function useProviderCatalog(hostId?: string | null): {
  readonly providers: ProviderCatalogEntry[];
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  const store = getSpecHarnessClientStore();
  const rpc = useRpc<SpecHarnessRpcContract>() as unknown as SpecHarnessRpcLike;

  const slice = useSyncExternalStore(
    store.subscribe,
    () => store.getProviderCatalogSlice(hostId),
    () => store.getProviderCatalogSlice(hostId),
  );

  useEffect(() => {
    void store.ensureProviderCatalog(rpc, hostId, false);
  }, [hostId, rpc, store]);

  const refresh = useCallback(() => {
    void store.ensureProviderCatalog(rpc, hostId, true);
  }, [hostId, rpc, store]);

  return {
    providers: slice.data ?? [],
    loading: slice.loading && slice.data === null,
    refreshing: slice.refreshing,
    error: slice.error,
    refresh,
  };
}

export function useAvailableSkills(bbProjectId?: string | null): {
  readonly skills: AvailableSkillItem[];
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly refresh: () => void;
} {
  const store = getSpecHarnessClientStore();
  const rpc = useRpc<SpecHarnessRpcContract>() as unknown as SpecHarnessRpcLike;

  const slice = useSyncExternalStore(
    store.subscribe,
    () => store.getAvailableSkillsSlice(bbProjectId),
    () => store.getAvailableSkillsSlice(bbProjectId),
  );

  useEffect(() => {
    void store.ensureAvailableSkills(rpc, bbProjectId, false);
  }, [bbProjectId, rpc, store]);

  const refresh = useCallback(() => {
    void store.ensureAvailableSkills(rpc, bbProjectId, true);
  }, [bbProjectId, rpc, store]);

  return {
    skills: slice.data ?? [],
    loading: slice.loading && slice.data === null,
    refreshing: slice.refreshing,
    refresh,
  };
}

export function useProjectWorkspaceInfo(
  bbProjectId: string | null,
  enabled = true,
): {
  readonly data: ProjectWorkspaceInfoData | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<ProjectWorkspaceInfoData | null>;
} {
  const store = getSpecHarnessClientStore();
  const rpc = useRpc<SpecHarnessRpcContract>() as unknown as SpecHarnessRpcLike;

  const slice = useSyncExternalStore(
    store.subscribe,
    () => store.getProjectWorkspaceInfoSlice(bbProjectId),
    () => store.getProjectWorkspaceInfoSlice(bbProjectId),
  );

  useEffect(() => {
    if (enabled && bbProjectId) {
      void store.ensureProjectWorkspaceInfo(rpc, bbProjectId, false);
    }
  }, [bbProjectId, enabled, rpc, store]);

  const refresh = useCallback(
    () => store.ensureProjectWorkspaceInfo(rpc, bbProjectId, true),
    [bbProjectId, rpc, store],
  );

  return {
    data: slice.data,
    loading: Boolean(enabled && bbProjectId) && slice.loading && slice.data === null,
    refreshing: slice.refreshing,
    error: slice.error,
    refresh,
  };
}

export function useProjectChanges(
  bbProjectId: string | null,
  enabled = true,
): {
  readonly data: ProjectChangesData | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<ProjectChangesData | null>;
} {
  const store = getSpecHarnessClientStore();
  const rpc = useRpc<SpecHarnessRpcContract>() as unknown as SpecHarnessRpcLike;

  const slice = useSyncExternalStore(
    store.subscribe,
    () => store.getProjectChangesSlice(bbProjectId),
    () => store.getProjectChangesSlice(bbProjectId),
  );

  useEffect(() => {
    if (enabled && bbProjectId) {
      void store.ensureProjectChanges(rpc, bbProjectId, false);
    }
  }, [bbProjectId, enabled, rpc, store]);

  const refresh = useCallback(
    () => store.ensureProjectChanges(rpc, bbProjectId, true),
    [bbProjectId, rpc, store],
  );

  return {
    data: slice.data,
    loading: Boolean(enabled && bbProjectId) && slice.loading && slice.data === null,
    refreshing: slice.refreshing,
    error: slice.error,
    refresh,
  };
}

export function useLiveGateProgress(runId: string | null) {
  const [latest, setLatest] = useState<GateProgressPayload | null>(null);
  useRealtime(SPEC_HARNESS_GATE_PROGRESS_CHANNEL, (payload) => {
    if (!runId || !payload || typeof payload !== "object") return;
    const item = payload as GateProgressPayload;
    if (item.runId === runId) {
      setLatest(item);
    }
  });
  return latest && latest.runId === runId ? latest : null;
}

export function useRunWorkspacePreview(
  runId: string | null,
  enabled = true,
): {
  readonly data: RunWorkspacePreview | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly refresh: () => void;
} {
  const store = getSpecHarnessClientStore();
  const rpc = useRpc<SpecHarnessRpcContract>() as unknown as SpecHarnessRpcLike;

  const slice = useSyncExternalStore(
    store.subscribe,
    () => store.getWorkspacePreviewSlice(runId),
    () => store.getWorkspacePreviewSlice(runId),
  );

  useEffect(() => {
    if (enabled && runId) {
      void store.ensureWorkspacePreview(rpc, runId, false);
    }
  }, [enabled, rpc, runId, store]);

  const refresh = useCallback(() => {
    if (runId) void store.ensureWorkspacePreview(rpc, runId, true);
  }, [rpc, runId, store]);

  return {
    data: slice.data,
    loading: Boolean(enabled && runId) && slice.loading && slice.data === null,
    refreshing: slice.refreshing,
    refresh,
  };
}
