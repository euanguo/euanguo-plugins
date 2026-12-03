import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import {
  CONCIERGE_BRIEFING_CHANNEL,
  CONCIERGE_CHANNEL_CHANNEL,
  CONCIERGE_CHAT_CHANNEL,
  CONCIERGE_STATE_CHANNEL,
  CONCIERGE_TODAY_CHANNEL,
} from "../lib/realtime-channels.ts";
import type {
  AgentDetailDto,
  BriefingHorizon,
  BriefingItemDto,
  ChannelDetailDto,
  DataSourceDto,
  ProviderCatalogItemDto,
  RoutineDto,
  TasksInboxDto,
  TodaySnapshotDto,
  UsageOverviewDto,
  WorkspaceOverviewDto,
} from "../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../server/contract.ts";
import { useCoalescedRealtime } from "./use-coalesced-realtime.ts";
import { useRetryingRead } from "./use-retrying-read.ts";

export function useConciergeWorkspace() {
  const rpc = useRpc<ConciergeRpcContract>();
  const [data, setData] = useState<WorkspaceOverviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await rpc.call("getWorkspace", {});
      setData(result);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, refresh);
  useCoalescedRealtime(CONCIERGE_TODAY_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, error, refresh };
}

export function useConciergeToday() {
  const rpc = useRpc<ConciergeRpcContract>();
  const [data, setData] = useState<TodaySnapshotDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await rpc.call("getToday", {});
      setData(result);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(CONCIERGE_TODAY_CHANNEL, refresh);
  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, error, refresh };
}

export function useConciergeAgentDetail(agentId: string | null) {
  const rpc = useRpc<ConciergeRpcContract>();
  const [data, setData] = useState<AgentDetailDto | null>(null);
  const [loading, setLoading] = useState(Boolean(agentId));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!agentId) {
      setData(null);
      setLoading(false);
      return;
    }
    try {
      const result = await rpc.call("getAgentDetail", { agentId });
      setData(result);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [agentId, rpc]);

  useEffect(() => {
    setLoading(Boolean(agentId));
    void load();
  }, [agentId, load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(CONCIERGE_CHAT_CHANNEL, refresh);
  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, error, refresh };
}

export function useConciergeBriefings(horizon?: BriefingHorizon) {
  const rpc = useRpc<ConciergeRpcContract>();
  const [items, setItems] = useState<BriefingItemDto[]>([]);
  const [sources, setSources] = useState<DataSourceDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await rpc.call("listBriefings", horizon ? { horizon } : {});
      setItems(res.items);
      setSources(res.sources);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [horizon, rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(CONCIERGE_BRIEFING_CHANNEL, refresh);
  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { items, sources, loading, error, refresh };
}

export function useConciergeRoutines(agentId?: string) {
  const rpc = useRpc<ConciergeRpcContract>();
  const [routines, setRoutines] = useState<RoutineDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await rpc.call("listRoutines", agentId ? { agentId } : {});
      setRoutines(res.routines);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [agentId, rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { routines, loading, error, refresh };
}

export function useProvidersCatalog() {
  const rpc = useRpc<ConciergeRpcContract>();
  const [providers, setProviders] = useState<ProviderCatalogItemDto[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await rpc.call("listProvidersCatalog", {});
      setProviders(res.providers);
    } catch {
      setProviders([]);
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  return { providers, loading, refresh: load };
}

export function useConciergeTasksInbox() {
  const rpc = useRpc<ConciergeRpcContract>();
  const [data, setData] = useState<TasksInboxDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await rpc.call("getTasksInbox", {});
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, refresh);
  useCoalescedRealtime(CONCIERGE_TODAY_CHANNEL, refresh);
  useCoalescedRealtime(CONCIERGE_CHANNEL_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, error, refresh };
}

export function useConciergeUsage(days: 7 | 30 = 7) {
  const rpc = useRpc<ConciergeRpcContract>();
  const [data, setData] = useState<UsageOverviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await rpc.call("getUsageOverview", { days });
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [days, rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, error, refresh };
}

export function useConciergeChannelDetail(channelId: string | null) {
  const rpc = useRpc<ConciergeRpcContract>();
  const [data, setData] = useState<ChannelDetailDto | null>(null);
  const [loading, setLoading] = useState(Boolean(channelId));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!channelId) {
      setData(null);
      setLoading(false);
      return;
    }
    try {
      const res = await rpc.call("getChannelDetail", { channelId });
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [channelId, rpc]);

  useEffect(() => {
    setLoading(Boolean(channelId));
    void load();
  }, [channelId, load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(CONCIERGE_CHANNEL_CHANNEL, refresh);
  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, error, refresh };
}
