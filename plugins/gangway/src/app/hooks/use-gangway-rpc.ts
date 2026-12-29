import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  experimental_useRpcQuery,
  useRealtimeConnectionState,
  useRpc,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import {
  gangwayUiContract,
  type GangwayUiContract,
} from "../../shared/rpc-contract.ts";
import type { ThreadPeerBinding } from "../../shared/types.ts";
import { GANGWAY_ACTIVE_JOB_POLL_MS } from "../constants.ts";
import {
  isActiveJobPhase,
  isGangwayPeerMention,
  parsePeerMentionItemId,
  type PeerMentionItem,
} from "../format.ts";

export function useGangwayRpc() {
  return useRpc<GangwayUiContract>();
}

const optimisticBindings = new Map<string, ThreadPeerBinding | null>();
const optimisticListeners = new Set<() => void>();

export function setOptimisticThreadBinding(
  threadId: string,
  binding: ThreadPeerBinding | null,
) {
  optimisticBindings.set(threadId, binding);
  for (const listener of optimisticListeners) {
    listener();
  }
}

function useOptimisticBinding(threadId: string | null): {
  readonly hasOverride: boolean;
  readonly value: ThreadPeerBinding | null;
} {
  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick((t) => t + 1);
    optimisticListeners.add(listener);
    return () => {
      optimisticListeners.delete(listener);
    };
  }, []);
  if (!threadId || !optimisticBindings.has(threadId)) {
    return { hasOverride: false, value: null };
  }
  return {
    hasOverride: true,
    value: optimisticBindings.get(threadId) ?? null,
  };
}

function useReconnectTrigger(onReconnect: () => void, enabled: boolean) {
  const connState = useRealtimeConnectionState();
  const prevRef = useRef(connState);
  const cbRef = useRef(onReconnect);
  cbRef.current = onReconnect;

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = connState;
    if (
      enabled &&
      prev === "reconnecting" &&
      connState === "connected"
    ) {
      cbRef.current();
    }
  }, [connState, enabled]);
}

const EMPTY_INPUT = {} as const;

/**
 * Live topology query backed by `experimental_useRpcQuery` so server-side
 * `bb.rpc.experimental_invalidateAll()` updates mounted views automatically.
 */
export function useGangwayTopology(options?: {
  readonly enabled?: boolean;
  readonly ttlMs?: number;
}) {
  const enabled = options?.enabled ?? true;
  const rpc = useGangwayRpc();
  const query = experimental_useRpcQuery({
    contract: gangwayUiContract,
    method: "topologyGet",
    input: EMPTY_INPUT,
    enabled,
  });

  const refresh = useCallback(
    async (forceRefresh = true) => {
      if (forceRefresh) {
        try {
          await rpc.call("topologyGet", { forceRefresh: true });
        } catch {
          // Proceed to refetch so error state updates cleanly via query host.
        }
      }
      await query.refetch();
    },
    [query, rpc],
  );

  useReconnectTrigger(() => {
    void refresh(true);
  }, enabled);

  return {
    machines: query.data?.machines ?? [],
    repos: query.data?.repos ?? [],
    defaultAllowedCloneRoots: query.data?.defaultAllowedCloneRoots ?? [],
    scannedAtMs: query.data?.scannedAtMs ?? null,
    stale: query.data?.stale ?? false,
    isLoading: query.isLoading,
    isRefreshing: query.isFetching && query.data !== undefined,
    error: query.error,
    refresh,
  };
}

/**
 * Thread repository summary backed by `experimental_useRpcQuery`.
 * Subscribing with `{ threadId }` activates the server's
 * `bb.rpc.experimental_whileWatched("threadRepoSummary", ...)` watcher lease.
 */
export function useGangwayThreadSummary(
  threadId: string | null,
  options?: { readonly enabled?: boolean; readonly ttlMs?: number },
) {
  const enabled = (options?.enabled ?? true) && Boolean(threadId);
  const rpc = useGangwayRpc();
  const input = useMemo(
    () => ({ threadId: threadId ?? "" }),
    [threadId],
  );
  const query = experimental_useRpcQuery({
    contract: gangwayUiContract,
    method: "threadRepoSummary",
    input,
    enabled,
  });
  const optimistic = useOptimisticBinding(threadId);

  // Clear local optimistic override once the server query delivers a matching or refreshed value.
  useEffect(() => {
    if (!threadId || !optimistic.hasOverride || query.data === undefined) return;
    if (query.isFetching) return;
    const serverBinding = query.data.binding;
    const matches =
      (serverBinding === null && optimistic.value === null) ||
      (serverBinding !== null &&
        optimistic.value !== null &&
        serverBinding.peerHostId === optimistic.value.peerHostId &&
        serverBinding.peerRepoPath === optimistic.value.peerRepoPath &&
        serverBinding.peerBranch === optimistic.value.peerBranch &&
        serverBinding.sticky === optimistic.value.sticky);
    if (matches) {
      optimisticBindings.delete(threadId);
    }
  }, [optimistic.hasOverride, optimistic.value, query.data, query.isFetching, threadId]);

  const refresh = useCallback(
    async (forceRefresh = true) => {
      if (!threadId) return;
      if (forceRefresh) {
        try {
          await rpc.call("threadRepoSummary", { threadId, forceRefresh: true });
        } catch {
          // Allow query.refetch() to report error cleanly.
        }
      }
      await query.refetch();
      optimisticBindings.delete(threadId);
    },
    [query, rpc, threadId],
  );

  useReconnectTrigger(() => {
    void refresh(true);
  }, enabled);

  return {
    repoKey: query.data?.repoKey ?? optimistic.value?.repoKey ?? null,
    localInstance: query.data?.localInstance ?? null,
    peers: query.data?.peers ?? [],
    binding: optimistic.hasOverride
      ? optimistic.value
      : (query.data?.binding ?? null),
    stale: query.data?.stale ?? false,
    hasLoaded: query.data !== undefined,
    isLoading: query.isLoading,
    isRefreshing: query.isFetching && query.data !== undefined,
    error: query.error,
    refresh,
  };
}

export function useGangwayJobs(options?: {
  readonly enabled?: boolean;
  readonly limit?: number;
}) {
  const enabled = options?.enabled ?? true;
  const limit = options?.limit ?? 100;
  const input = useMemo(() => ({ limit }), [limit]);
  const query = experimental_useRpcQuery({
    contract: gangwayUiContract,
    method: "jobsList",
    input,
    enabled,
  });

  const jobs = query.data?.jobs ?? [];
  const hasActiveJobs = jobs.some((job) => isActiveJobPhase(job.phase));

  const refresh = useCallback(async (_force = true) => {
    await query.refetch();
  }, [query]);

  useEffect(() => {
    if (!enabled || !hasActiveJobs) return;
    const timer = window.setInterval(() => {
      void query.refetch();
    }, GANGWAY_ACTIVE_JOB_POLL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, hasActiveJobs, query]);

  useReconnectTrigger(() => {
    void refresh(true);
  }, enabled);

  return {
    jobs,
    hasActiveJobs,
    isLoading: query.isLoading,
    isRefreshing: query.isFetching && query.data !== undefined,
    error: query.error,
    refresh,
  };
}

export function useGangwayWorktrees(options?: { readonly enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  const query = experimental_useRpcQuery({
    contract: gangwayUiContract,
    method: "worktreesList",
    input: EMPTY_INPUT,
    enabled,
  });

  const refresh = useCallback(async (_force = true) => {
    await query.refetch();
  }, [query]);

  useReconnectTrigger(() => {
    void refresh(true);
  }, enabled);

  return {
    worktrees: query.data?.worktrees ?? [],
    isLoading: query.isLoading,
    isRefreshing: query.isFetching && query.data !== undefined,
    error: query.error,
    refresh,
  };
}

export function useGangwayTrafficLedger(windowDays = 30) {
  const input = useMemo(() => ({ windowDays, limit: 100 }), [windowDays]);
  const query = experimental_useRpcQuery({
    contract: gangwayUiContract,
    method: "trafficLedgerGet",
    input,
    enabled: true,
  });

  const refresh = useCallback(async () => {
    await query.refetch();
  }, [query]);

  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    error: query.error,
    refresh,
  };
}

export function useGangwayMachineConfig(options?: {
  readonly enabled?: boolean;
}) {
  const enabled = options?.enabled ?? true;
  const query = experimental_useRpcQuery({
    contract: gangwayUiContract,
    method: "machineConfigGet",
    input: EMPTY_INPUT,
    enabled,
  });

  const refresh = useCallback(async () => {
    await query.refetch();
  }, [query]);

  return {
    machines: query.data?.machines ?? [],
    defaultAllowedCloneRoots: query.data?.defaultAllowedCloneRoots ?? [],
    isLoading: query.isLoading,
    error: query.error,
    refresh,
  };
}

export interface DraftPeerMention {
  readonly id: string;
  readonly label: string;
  readonly parsed: PeerMentionItem | null;
}

export function useGangwayDraftPeerMentions(
  composer: PluginComposerApi,
): readonly DraftPeerMention[] {
  return useMemo(() => {
    const out: DraftPeerMention[] = [];
    for (const mention of composer.draft.mentions) {
      if (isGangwayPeerMention(mention) && mention.kind === "plugin") {
        out.push({
          id: mention.id,
          label: mention.label,
          parsed: parsePeerMentionItemId(mention.id),
        });
      }
    }
    return out;
  }, [composer.draft.mentions]);
}
