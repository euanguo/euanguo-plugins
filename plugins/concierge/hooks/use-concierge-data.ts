import { useCallback, useMemo } from "react";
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
  HostSummaryDto,
  ProviderCatalogItemDto,
  RoutineDto,
  TasksInboxDto,
  TodaySnapshotDto,
  UsageOverviewDto,
  WorkspaceOverviewDto,
} from "../lib/schemas/concierge.ts";
import {
  prefetchConciergeCached,
  useConciergeSwr,
} from "../lib/ui/concierge-cache.ts";
import type { ConciergeRpcContract } from "../server/contract.ts";
import { useCoalescedRealtime } from "./use-coalesced-realtime.ts";
import { useRetryingRead } from "./use-retrying-read.ts";

export function useConciergeWorkspace() {
  const rpc = useRpc<ConciergeRpcContract>();
  const fetcher = useCallback(
    () => rpc.call("getWorkspace", {}),
    [rpc],
  );
  const swr = useConciergeSwr<WorkspaceOverviewDto>("workspace", fetcher, {
    staleTimeMs: 12_000,
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, triggerRefresh);
  useCoalescedRealtime(CONCIERGE_TODAY_CHANNEL, triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    data: swr.data,
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    error: swr.error?.message ?? null,
    refresh: swr.refresh,
  };
}

export function useConciergeToday() {
  const rpc = useRpc<ConciergeRpcContract>();
  const fetcher = useCallback(() => rpc.call("getToday", {}), [rpc]);
  const swr = useConciergeSwr<TodaySnapshotDto>("today", fetcher, {
    staleTimeMs: 15_000,
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useCoalescedRealtime(CONCIERGE_TODAY_CHANNEL, triggerRefresh);
  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    data: swr.data,
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    error: swr.error?.message ?? null,
    refresh: swr.refresh,
  };
}

export function useConciergeAgentDetail(agentId: string | null) {
  const rpc = useRpc<ConciergeRpcContract>();
  const cacheKey = agentId ? `agentDetail:${agentId}` : null;
  const fetcher = useCallback(async () => {
    if (!agentId) throw new Error("Missing agentId");
    return rpc.call("getAgentDetail", { agentId });
  }, [agentId, rpc]);
  const swr = useConciergeSwr<AgentDetailDto>(cacheKey, fetcher, {
    staleTimeMs: 10_000,
    enabled: Boolean(agentId),
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useCoalescedRealtime(CONCIERGE_CHAT_CHANNEL, triggerRefresh);
  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    data: swr.data,
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    error: swr.error?.message ?? null,
    refresh: swr.refresh,
  };
}

export function useConciergeBriefings(horizon?: BriefingHorizon) {
  const rpc = useRpc<ConciergeRpcContract>();
  const cacheKey = `briefings:${horizon ?? "all"}`;
  const fetcher = useCallback(
    () => rpc.call("listBriefings", horizon ? { horizon } : {}),
    [horizon, rpc],
  );
  const swr = useConciergeSwr<{
    readonly items: BriefingItemDto[];
    readonly sources: DataSourceDto[];
  }>(cacheKey, fetcher, { staleTimeMs: 25_000 });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useCoalescedRealtime(CONCIERGE_BRIEFING_CHANNEL, triggerRefresh);
  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    items: Array.isArray(swr.data?.items) ? swr.data.items : [],
    sources: Array.isArray(swr.data?.sources) ? swr.data.sources : [],
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    error: swr.error?.message ?? null,
    refresh: swr.refresh,
  };
}

export function useConciergeRoutines(agentId?: string) {
  const rpc = useRpc<ConciergeRpcContract>();
  const cacheKey = `routines:${agentId ?? "all"}`;
  const fetcher = useCallback(async () => {
    const res = await rpc.call("listRoutines", agentId ? { agentId } : {});
    return res.routines;
  }, [agentId, rpc]);
  const swr = useConciergeSwr<RoutineDto[]>(cacheKey, fetcher, {
    staleTimeMs: 25_000,
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    routines: Array.isArray(swr.data) ? swr.data : [],
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    error: swr.error?.message ?? null,
    refresh: swr.refresh,
  };
}

export function useProvidersCatalog(hostId?: string | null) {
  const rpc = useRpc<ConciergeRpcContract>();
  const cacheKey = `providersCatalog:${hostId ?? "local"}`;
  const fetcher = useCallback(async () => {
    const res = await rpc.call(
      "listProvidersCatalog",
      hostId ? { hostId } : {},
    );
    return res.providers;
  }, [hostId, rpc]);
  const swr = useConciergeSwr<ProviderCatalogItemDto[]>(cacheKey, fetcher, {
    staleTimeMs: 45_000,
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    providers: Array.isArray(swr.data) ? swr.data : [],
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    refresh: swr.refresh,
  };
}

export function useConciergeHosts() {
  const rpc = useRpc<ConciergeRpcContract>();
  const fetcher = useCallback(async () => {
    const res = await rpc.call("listHosts", {});
    return res.hosts;
  }, [rpc]);
  const swr = useConciergeSwr<HostSummaryDto[]>("hosts", fetcher, {
    staleTimeMs: 15_000,
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    hosts: Array.isArray(swr.data) ? swr.data : [],
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    error: swr.error?.message ?? null,
    refresh: swr.refresh,
  };
}

export function useConciergeTasksInbox() {
  const rpc = useRpc<ConciergeRpcContract>();
  const fetcher = useCallback(() => rpc.call("getTasksInbox", {}), [rpc]);
  const swr = useConciergeSwr<TasksInboxDto>("tasksInbox", fetcher, {
    staleTimeMs: 15_000,
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, triggerRefresh);
  useCoalescedRealtime(CONCIERGE_TODAY_CHANNEL, triggerRefresh);
  useCoalescedRealtime(CONCIERGE_CHANNEL_CHANNEL, triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    data: swr.data,
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    error: swr.error?.message ?? null,
    refresh: swr.refresh,
  };
}

export function useConciergeUsage(days: 7 | 30 = 7) {
  const rpc = useRpc<ConciergeRpcContract>();
  const cacheKey = `usage:${days}`;
  const fetcher = useCallback(
    () => rpc.call("getUsageOverview", { days }),
    [days, rpc],
  );
  const swr = useConciergeSwr<UsageOverviewDto>(cacheKey, fetcher, {
    staleTimeMs: 30_000,
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    data: swr.data,
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    error: swr.error?.message ?? null,
    refresh: swr.refresh,
  };
}

export function useConciergeChannelDetail(channelId: string | null) {
  const rpc = useRpc<ConciergeRpcContract>();
  const cacheKey = channelId ? `channelDetail:${channelId}` : null;
  const fetcher = useCallback(async () => {
    if (!channelId) throw new Error("Missing channelId");
    return rpc.call("getChannelDetail", { channelId });
  }, [channelId, rpc]);
  const swr = useConciergeSwr<ChannelDetailDto>(cacheKey, fetcher, {
    staleTimeMs: 10_000,
    enabled: Boolean(channelId),
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  useCoalescedRealtime(CONCIERGE_CHANNEL_CHANNEL, triggerRefresh);
  useCoalescedRealtime(CONCIERGE_STATE_CHANNEL, triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  return {
    data: swr.data,
    loading: swr.loading,
    isRefreshing: swr.isRefreshing,
    error: swr.error?.message ?? null,
    refresh: swr.refresh,
  };
}

export function useConciergePrefetch() {
  const rpc = useRpc<ConciergeRpcContract>();
  return useMemo(
    () => ({
      today: () =>
        prefetchConciergeCached("today", () => rpc.call("getToday", {}), 15_000),
      tasksInbox: () =>
        prefetchConciergeCached(
          "tasksInbox",
          () => rpc.call("getTasksInbox", {}),
          15_000,
        ),
      briefings: (horizon?: BriefingHorizon) =>
        prefetchConciergeCached(
          `briefings:${horizon ?? "all"}`,
          () => rpc.call("listBriefings", horizon ? { horizon } : {}),
          25_000,
        ),
      routines: (agentId?: string) =>
        prefetchConciergeCached(
          `routines:${agentId ?? "all"}`,
          async () =>
            (await rpc.call("listRoutines", agentId ? { agentId } : {}))
              .routines,
          25_000,
        ),
      usage: (days: 7 | 30 = 7) =>
        prefetchConciergeCached(
          `usage:${days}`,
          () => rpc.call("getUsageOverview", { days }),
          30_000,
        ),
      hosts: () =>
        prefetchConciergeCached(
          "hosts",
          async () => (await rpc.call("listHosts", {})).hosts,
          15_000,
        ),
      agentDetail: (agentId: string) =>
        prefetchConciergeCached(
          `agentDetail:${agentId}`,
          () => rpc.call("getAgentDetail", { agentId }),
          10_000,
        ),
      channelDetail: (channelId: string) =>
        prefetchConciergeCached(
          `channelDetail:${channelId}`,
          () => rpc.call("getChannelDetail", { channelId }),
          10_000,
        ),
    }),
    [rpc],
  );
}
