import { useMemo } from "react";
import {
  type PluginRpcClient,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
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
import { prefetchConciergeCached } from "../lib/ui/concierge-cache.ts";
import type { ConciergeRpcContract } from "../server/contract.ts";
import {
  type ConciergeResourceSpec,
  useConciergeQuery,
} from "./use-concierge-swr.ts";

export type ConciergeRpcClient = Pick<
  PluginRpcClient<ConciergeRpcContract>,
  "call"
>;

/**
 * Single source of truth for Concierge SWR cache keys, stale times, and RPC
 * response normalization shared across data hooks and `useConciergePrefetch`.
 */
export function createConciergeResourceSpecs(rpc: ConciergeRpcClient) {
  return {
    workspace: (): ConciergeResourceSpec<WorkspaceOverviewDto> => ({
      key: "workspace",
      fetcher: () => rpc.call("getWorkspace", {}),
      staleTimeMs: 12_000,
    }),

    today: (): ConciergeResourceSpec<TodaySnapshotDto> => ({
      key: "today",
      fetcher: () => rpc.call("getToday", {}),
      staleTimeMs: 15_000,
    }),

    agentDetail: (
      agentId: string | null,
    ): ConciergeResourceSpec<AgentDetailDto> => ({
      key: agentId ? `agentDetail:${agentId}` : null,
      fetcher: agentId ? () => rpc.call("getAgentDetail", { agentId }) : null,
      staleTimeMs: 10_000,
      enabled: Boolean(agentId),
    }),

    briefings: (
      horizon?: BriefingHorizon,
    ): ConciergeResourceSpec<{
      readonly items: BriefingItemDto[];
      readonly sources: DataSourceDto[];
    }> => ({
      key: `briefings:${horizon ?? "all"}`,
      fetcher: () => rpc.call("listBriefings", horizon ? { horizon } : {}),
      staleTimeMs: 25_000,
    }),

    routines: (agentId?: string): ConciergeResourceSpec<RoutineDto[]> => ({
      key: `routines:${agentId ?? "all"}`,
      fetcher: async () =>
        (await rpc.call("listRoutines", agentId ? { agentId } : {})).routines,
      staleTimeMs: 25_000,
    }),

    providersCatalog: (
      hostId?: string | null,
    ): ConciergeResourceSpec<ProviderCatalogItemDto[]> => ({
      key: `providersCatalog:${hostId ?? "local"}`,
      fetcher: async () =>
        (await rpc.call("listProvidersCatalog", hostId ? { hostId } : {}))
          .providers,
      staleTimeMs: 45_000,
    }),

    hosts: (options?: {
      readonly enabled?: boolean;
    }): ConciergeResourceSpec<HostSummaryDto[]> => ({
      key: "hosts",
      fetcher: async () => (await rpc.call("listHosts", {})).hosts,
      staleTimeMs: 15_000,
      enabled: options?.enabled ?? true,
    }),

    tasksInbox: (): ConciergeResourceSpec<TasksInboxDto> => ({
      key: "tasksInbox",
      fetcher: () => rpc.call("getTasksInbox", {}),
      staleTimeMs: 15_000,
    }),

    usage: (days: 7 | 30 = 7): ConciergeResourceSpec<UsageOverviewDto> => ({
      key: `usage:${days}`,
      fetcher: () => rpc.call("getUsageOverview", { days }),
      staleTimeMs: 30_000,
    }),

    channelDetail: (
      channelId: string | null,
    ): ConciergeResourceSpec<ChannelDetailDto> => ({
      key: channelId ? `channelDetail:${channelId}` : null,
      fetcher: channelId
        ? () => rpc.call("getChannelDetail", { channelId })
        : null,
      staleTimeMs: 10_000,
      enabled: Boolean(channelId),
    }),
  } as const;
}

export function useConciergeWorkspace() {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).workspace();
  const query = useConciergeQuery(spec);

  useRealtime(CONCIERGE_STATE_CHANNEL, query.coalescedRefresh);
  useRealtime(CONCIERGE_TODAY_CHANNEL, query.coalescedRefresh);

  return query.result;
}

export function useConciergeToday() {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).today();
  const query = useConciergeQuery(spec);

  useRealtime(CONCIERGE_TODAY_CHANNEL, query.coalescedRefresh);
  useRealtime(CONCIERGE_STATE_CHANNEL, query.coalescedRefresh);

  return query.result;
}

export function useConciergeAgentDetail(agentId: string | null) {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).agentDetail(agentId);
  const query = useConciergeQuery(spec);

  useRealtime(CONCIERGE_CHAT_CHANNEL, query.coalescedRefresh);
  useRealtime(CONCIERGE_STATE_CHANNEL, query.coalescedRefresh);

  return query.result;
}

export function useConciergeBriefings(horizon?: BriefingHorizon) {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).briefings(horizon);
  const query = useConciergeQuery(spec);

  useRealtime(CONCIERGE_BRIEFING_CHANNEL, query.coalescedRefresh);
  useRealtime(CONCIERGE_STATE_CHANNEL, query.coalescedRefresh);

  return {
    items: Array.isArray(query.result.data?.items) ? query.result.data.items : [],
    sources: Array.isArray(query.result.data?.sources)
      ? query.result.data.sources
      : [],
    loading: query.result.loading,
    isRefreshing: query.result.isRefreshing,
    error: query.result.error,
    refresh: query.result.refresh,
  };
}

export function useConciergeRoutines(agentId?: string) {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).routines(agentId);
  const query = useConciergeQuery(spec);

  useRealtime(CONCIERGE_STATE_CHANNEL, query.coalescedRefresh);

  return {
    routines: Array.isArray(query.result.data) ? query.result.data : [],
    loading: query.result.loading,
    isRefreshing: query.result.isRefreshing,
    error: query.result.error,
    refresh: query.result.refresh,
  };
}

export function useProvidersCatalog(hostId?: string | null) {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).providersCatalog(hostId);
  const query = useConciergeQuery(spec);

  return {
    providers: Array.isArray(query.result.data) ? query.result.data : [],
    loading: query.result.loading,
    isRefreshing: query.result.isRefreshing,
    error: query.result.error,
    refresh: query.result.refresh,
  };
}

export function useConciergeHosts(options?: { readonly enabled?: boolean }) {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).hosts(options);
  const query = useConciergeQuery(spec);

  useRealtime(CONCIERGE_STATE_CHANNEL, query.coalescedRefresh);

  return {
    hosts: Array.isArray(query.result.data) ? query.result.data : [],
    loading: query.result.loading,
    isRefreshing: query.result.isRefreshing,
    error: query.result.error,
    refresh: query.result.refresh,
  };
}

/**
 * Returns hydrated workspace hosts when available without extra RPC, and falls
 * back seamlessly to the cached `hosts` resource otherwise.
 */
export function useEffectiveHosts(
  workspaceHosts?: readonly HostSummaryDto[],
): readonly HostSummaryDto[] {
  const hasWorkspaceHosts = Boolean(workspaceHosts && workspaceHosts.length > 0);
  const { hosts: fetchedHosts } = useConciergeHosts({
    enabled: !hasWorkspaceHosts,
  });
  return useMemo(
    () =>
      hasWorkspaceHosts && workspaceHosts ? workspaceHosts : fetchedHosts,
    [fetchedHosts, hasWorkspaceHosts, workspaceHosts],
  );
}

export function useConciergeTasksInbox() {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).tasksInbox();
  const query = useConciergeQuery(spec);

  useRealtime(CONCIERGE_STATE_CHANNEL, query.coalescedRefresh);
  useRealtime(CONCIERGE_TODAY_CHANNEL, query.coalescedRefresh);
  useRealtime(CONCIERGE_CHANNEL_CHANNEL, query.coalescedRefresh);

  return query.result;
}

export function useConciergeUsage(days: 7 | 30 = 7) {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).usage(days);
  const query = useConciergeQuery(spec);

  useRealtime(CONCIERGE_STATE_CHANNEL, query.coalescedRefresh);

  return query.result;
}

export function useConciergeChannelDetail(channelId: string | null) {
  const rpc = useRpc<ConciergeRpcContract>();
  const spec = createConciergeResourceSpecs(rpc).channelDetail(channelId);
  const query = useConciergeQuery(spec);

  useRealtime(CONCIERGE_CHANNEL_CHANNEL, query.coalescedRefresh);
  useRealtime(CONCIERGE_STATE_CHANNEL, query.coalescedRefresh);

  return query.result;
}

function prefetchSpec<T>(spec: ConciergeResourceSpec<T>): void {
  if (spec.enabled === false || !spec.key || !spec.fetcher) return;
  prefetchConciergeCached(spec.key, spec.fetcher, spec.staleTimeMs);
}

export function useConciergePrefetch() {
  const rpc = useRpc<ConciergeRpcContract>();
  return useMemo(() => {
    const specs = createConciergeResourceSpecs(rpc);
    return {
      today: () => prefetchSpec(specs.today()),
      tasksInbox: () => prefetchSpec(specs.tasksInbox()),
      briefings: (horizon?: BriefingHorizon) =>
        prefetchSpec(specs.briefings(horizon)),
      routines: (agentId?: string) => prefetchSpec(specs.routines(agentId)),
      usage: (days: 7 | 30 = 7) => prefetchSpec(specs.usage(days)),
      hosts: () => prefetchSpec(specs.hosts()),
      agentDetail: (agentId: string) =>
        prefetchSpec(specs.agentDetail(agentId)),
      channelDetail: (channelId: string) =>
        prefetchSpec(specs.channelDetail(channelId)),
    };
  }, [rpc]);
}
