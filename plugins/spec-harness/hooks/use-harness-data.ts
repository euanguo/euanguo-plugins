import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { SpecHarnessRpcContract } from "../lib/contract.ts";
import {
  SPEC_HARNESS_GATE_PROGRESS_CHANNEL,
  SPEC_HARNESS_RUN_CHANNEL,
  SPEC_HARNESS_SETTINGS_CHANNEL,
} from "../lib/realtime-channels.ts";
import type {
  DashboardData,
  GateProgressPayload,
  ProviderCatalogEntry,
  RunDetail,
  RunWorkspacePreview,
  ThreadHarnessSnapshot,
} from "../lib/schemas.ts";

let dashboardCache: DashboardData | null = null;
const runDetailCache = new Map<string, RunDetail>();

function useCoalescedTrigger(
  channels: readonly string[],
  onTrigger: () => void,
  delayMs = 200,
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef(onTrigger);
  triggerRef.current = onTrigger;

  const schedule = useCallback(() => {
    if (timerRef.current !== null) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      triggerRef.current();
    }, delayMs);
  }, [delayMs]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  useRealtime(channels[0] ?? SPEC_HARNESS_RUN_CHANNEL, schedule);
  useRealtime(channels[1] ?? SPEC_HARNESS_SETTINGS_CHANNEL, schedule);
}

export function useHarnessDashboard() {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [data, setData] = useState<DashboardData | null>(() => dashboardCache);
  const [loading, setLoading] = useState(() => dashboardCache === null);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    if (!dashboardCache) setLoading(true);
    try {
      const res = await rpc.call("getDashboard", {});
      if (seq !== seqRef.current) return;
      dashboardCache = res;
      setData(res);
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedTrigger(
    [SPEC_HARNESS_RUN_CHANNEL, SPEC_HARNESS_SETTINGS_CHANNEL],
    refresh,
  );

  return { data, loading, error, refresh };
}

export function useHarnessRunDetail(runId: string | null) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [data, setData] = useState<RunDetail | null>(() =>
    runId ? (runDetailCache.get(runId) ?? null) : null,
  );
  const [loading, setLoading] = useState(() =>
    Boolean(runId && !runDetailCache.has(runId)),
  );
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    if (!runId) {
      setData(null);
      setLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    if (!runDetailCache.has(runId)) setLoading(true);
    try {
      const res = await rpc.call("getRunDetail", { runId });
      if (seq !== seqRef.current) return;
      runDetailCache.set(runId, res);
      setData(res);
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [rpc, runId]);

  useEffect(() => {
    setData(runId ? (runDetailCache.get(runId) ?? null) : null);
    setError(null);
    void load();
  }, [load, runId]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedTrigger(
    [SPEC_HARNESS_RUN_CHANNEL, SPEC_HARNESS_SETTINGS_CHANNEL],
    refresh,
  );

  return { data, loading, error, refresh };
}

export function useHarnessThreadSnapshot(params: {
  readonly threadId: string | null | undefined;
  readonly projectId?: string | null | undefined;
}) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [data, setData] = useState<ThreadHarnessSnapshot | null>(null);
  const [loading, setLoading] = useState(Boolean(params.threadId));
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    if (!params.threadId) {
      setData(null);
      setLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    try {
      const res = await rpc.call("getThreadSnapshot", {
        threadId: params.threadId,
        projectId: params.projectId ?? null,
      });
      if (seq !== seqRef.current) return;
      setData(res);
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [params.projectId, params.threadId, rpc]);

  useEffect(() => {
    setData(null);
    setError(null);
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedTrigger(
    [SPEC_HARNESS_RUN_CHANNEL, SPEC_HARNESS_SETTINGS_CHANNEL],
    refresh,
  );

  return { data, loading, error, refresh };
}

export function useProviderCatalog(hostId?: string | null) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [providers, setProviders] = useState<ProviderCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await rpc.call("listProviderCatalog", {
        hostId: hostId ?? null,
      });
      setProviders(res.providers);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [hostId, rpc]);

  useEffect(() => {
    setError(null);
    void load();
  }, [load]);

  return { providers, loading, error, refresh: load };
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

export function useRunWorkspacePreview(runId: string | null) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [data, setData] = useState<RunWorkspacePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    if (!runId) {
      setData(null);
      setLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const res = await rpc.call("getRunWorkspacePreview", { runId });
      if (seq !== seqRef.current) return;
      setData(res);
    } catch {
      if (seq !== seqRef.current) return;
      setData(null);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [rpc, runId]);

  useEffect(() => {
    setData(null);
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedTrigger([SPEC_HARNESS_RUN_CHANNEL], refresh, 500);

  return { data, loading, refresh };
}
