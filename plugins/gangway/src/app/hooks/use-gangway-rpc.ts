import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useRealtimeConnectionState,
  useRpc,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import type { GangwayUiContract } from "../../shared/rpc-contract.ts";
import type {
  MachineInfo,
  PeerRepoMatch,
  RepoInstance,
  ThreadPeerBinding,
  TrafficLedgerSummary,
  TransferJobRecord,
  WorktreeInfo,
} from "../../shared/types.ts";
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

interface TopologySnapshot {
  readonly machines: readonly MachineInfo[];
  readonly repos: readonly PeerRepoMatch[];
  readonly scannedAtMs: number | null;
  readonly stale: boolean;
}

interface ThreadSummarySnapshot {
  readonly repoKey: string | null;
  readonly localInstance: RepoInstance | null;
  readonly peers: readonly RepoInstance[];
  readonly binding: ThreadPeerBinding | null;
  readonly stale: boolean;
}

interface SwrEntry<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  refreshing: boolean;
  updatedAtMs: number;
  inFlight: Promise<T> | null;
  listeners: Set<() => void>;
}

const topologyEntry: SwrEntry<TopologySnapshot> = {
  data: null,
  error: null,
  loading: false,
  refreshing: false,
  updatedAtMs: 0,
  inFlight: null,
  listeners: new Set(),
};

const jobsEntry: SwrEntry<readonly TransferJobRecord[]> = {
  data: null,
  error: null,
  loading: false,
  refreshing: false,
  updatedAtMs: 0,
  inFlight: null,
  listeners: new Set(),
};

const worktreesEntry: SwrEntry<readonly WorktreeInfo[]> = {
  data: null,
  error: null,
  loading: false,
  refreshing: false,
  updatedAtMs: 0,
  inFlight: null,
  listeners: new Set(),
};

const threadEntries = new Map<string, SwrEntry<ThreadSummarySnapshot>>();

function getOrCreateThreadEntry(
  threadId: string,
): SwrEntry<ThreadSummarySnapshot> {
  let entry = threadEntries.get(threadId);
  if (!entry) {
    entry = {
      data: null,
      error: null,
      loading: false,
      refreshing: false,
      updatedAtMs: 0,
      inFlight: null,
      listeners: new Set(),
    };
    threadEntries.set(threadId, entry);
  }
  return entry;
}

function notifyEntry<T>(entry: SwrEntry<T>) {
  for (const listener of entry.listeners) {
    listener();
  }
}

function useEntrySnapshot<T>(entry: SwrEntry<T> | null) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!entry) return;
    const listener = () => setTick((t) => t + 1);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }, [entry]);
}

async function runSwrFetch<T>(
  entry: SwrEntry<T>,
  fetcher: () => Promise<T>,
  force: boolean,
  ttlMs: number,
): Promise<T | null> {
  const now = Date.now();
  if (!force && entry.data !== null && now - entry.updatedAtMs < ttlMs) {
    return entry.data;
  }
  if (entry.inFlight && !force) {
    return entry.inFlight;
  }

  entry.loading = entry.data === null;
  entry.refreshing = entry.data !== null;
  entry.error = null;
  notifyEntry(entry);

  const task = fetcher()
    .then((result) => {
      entry.data = result;
      entry.error = null;
      entry.updatedAtMs = Date.now();
      return result;
    })
    .catch((err: unknown) => {
      entry.error = err;
      throw err;
    })
    .finally(() => {
      entry.loading = false;
      entry.refreshing = false;
      if (entry.inFlight === task) {
        entry.inFlight = null;
      }
      notifyEntry(entry);
    });

  entry.inFlight = task;
  try {
    return await task;
  } catch {
    return entry.data;
  }
}

export function setOptimisticThreadBinding(
  threadId: string,
  binding: ThreadPeerBinding | null,
) {
  const entry = getOrCreateThreadEntry(threadId);
  const current = entry.data;
  entry.data = current
    ? { ...current, binding }
    : {
        repoKey: binding?.repoKey ?? null,
        localInstance: null,
        peers: [],
        binding,
        stale: true,
      };
  entry.updatedAtMs = Date.now();
  notifyEntry(entry);
}

function useReconnectTrigger(onReconnect: () => void, enabled: boolean) {
  const connState = useRealtimeConnectionState();
  const prevRef = useRef(connState);
  const cbRef = useRef(onReconnect);
  cbRef.current = onReconnect;

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = connState;
    if (enabled && prev !== "connected" && connState === "connected" && prev === "reconnecting") {
      cbRef.current();
    }
  }, [connState, enabled]);
}

export function useGangwayTopology(options?: {
  readonly enabled?: boolean;
  readonly ttlMs?: number;
}) {
  const enabled = options?.enabled ?? true;
  const ttlMs = options?.ttlMs ?? 10_000;
  const rpc = useGangwayRpc();
  useEntrySnapshot(topologyEntry);

  const refresh = useCallback(
    async (forceRefresh = true) => {
      await runSwrFetch(
        topologyEntry,
        async () => {
          const res = await rpc.call("topologyGet", {
            ...(forceRefresh ? { forceRefresh: true } : {}),
          });
          return {
            machines: res.machines,
            repos: res.repos,
            scannedAtMs: res.scannedAtMs,
            stale: res.stale,
          };
        },
        forceRefresh,
        ttlMs,
      );
    },
    [rpc, ttlMs],
  );

  useEffect(() => {
    if (!enabled) return;
    void refresh(false);
  }, [enabled, refresh]);

  useReconnectTrigger(() => {
    void refresh(true);
  }, enabled);

  return {
    machines: topologyEntry.data?.machines ?? [],
    repos: topologyEntry.data?.repos ?? [],
    scannedAtMs: topologyEntry.data?.scannedAtMs ?? null,
    stale: topologyEntry.data?.stale ?? false,
    isLoading: topologyEntry.loading,
    isRefreshing: topologyEntry.refreshing,
    error: topologyEntry.error,
    refresh,
  };
}

export function useGangwayThreadSummary(
  threadId: string | null,
  options?: { readonly enabled?: boolean; readonly ttlMs?: number },
) {
  const enabled = (options?.enabled ?? true) && Boolean(threadId);
  const ttlMs = options?.ttlMs ?? 10_000;
  const rpc = useGangwayRpc();
  const entry = useMemo(
    () => (threadId ? getOrCreateThreadEntry(threadId) : null),
    [threadId],
  );
  useEntrySnapshot(entry);

  const refresh = useCallback(
    async (forceRefresh = true) => {
      if (!threadId || !entry) return;
      await runSwrFetch(
        entry,
        async () => {
          const res = await rpc.call("threadRepoSummary", {
            threadId,
            ...(forceRefresh ? { forceRefresh: true } : {}),
          });
          return {
            repoKey: res.repoKey,
            localInstance: res.localInstance,
            peers: res.peers,
            binding: res.binding,
            stale: res.stale,
          };
        },
        forceRefresh,
        ttlMs,
      );
    },
    [entry, rpc, threadId, ttlMs],
  );

  useEffect(() => {
    if (!enabled) return;
    void refresh(false);
  }, [enabled, refresh]);

  useReconnectTrigger(() => {
    void refresh(true);
  }, enabled);

  return {
    repoKey: entry?.data?.repoKey ?? null,
    localInstance: entry?.data?.localInstance ?? null,
    peers: entry?.data?.peers ?? [],
    binding: entry?.data?.binding ?? null,
    stale: entry?.data?.stale ?? false,
    hasLoaded: entry?.data !== null,
    isLoading: entry?.loading ?? false,
    isRefreshing: entry?.refreshing ?? false,
    error: entry?.error ?? null,
    refresh,
  };
}

export function useGangwayJobs(options?: {
  readonly enabled?: boolean;
  readonly limit?: number;
}) {
  const enabled = options?.enabled ?? true;
  const limit = options?.limit ?? 100;
  const rpc = useGangwayRpc();
  useEntrySnapshot(jobsEntry);

  const refresh = useCallback(
    async (force = true) => {
      await runSwrFetch(
        jobsEntry,
        async () => {
          const res = await rpc.call("jobsList", { limit });
          return res.jobs;
        },
        force,
        5_000,
      );
    },
    [limit, rpc],
  );

  useEffect(() => {
    if (!enabled) return;
    void refresh(false);
  }, [enabled, refresh]);

  const jobs = jobsEntry.data ?? [];
  const hasActiveJobs = jobs.some((job) => isActiveJobPhase(job.phase));

  useEffect(() => {
    if (!enabled || !hasActiveJobs) return;
    const timer = window.setInterval(() => {
      void refresh(true);
    }, GANGWAY_ACTIVE_JOB_POLL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, hasActiveJobs, refresh]);

  useReconnectTrigger(() => {
    void refresh(true);
  }, enabled);

  return {
    jobs,
    hasActiveJobs,
    isLoading: jobsEntry.loading,
    isRefreshing: jobsEntry.refreshing,
    error: jobsEntry.error,
    refresh,
  };
}

export function useGangwayWorktrees(options?: { readonly enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  const rpc = useGangwayRpc();
  useEntrySnapshot(worktreesEntry);

  const refresh = useCallback(
    async (force = true) => {
      await runSwrFetch(
        worktreesEntry,
        async () => {
          const res = await rpc.call("worktreesList", {});
          return res.worktrees;
        },
        force,
        8_000,
      );
    },
    [rpc],
  );

  useEffect(() => {
    if (!enabled) return;
    void refresh(false);
  }, [enabled, refresh]);

  useReconnectTrigger(() => {
    void refresh(true);
  }, enabled);

  return {
    worktrees: worktreesEntry.data ?? [],
    isLoading: worktreesEntry.loading,
    isRefreshing: worktreesEntry.refreshing,
    error: worktreesEntry.error,
    refresh,
  };
}

export function useGangwayTrafficLedger(windowDays = 30) {
  const rpc = useGangwayRpc();
  const [data, setData] = useState<TrafficLedgerSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const hasDataRef = useRef(false);

  const refresh = useCallback(async () => {
    setIsLoading(!hasDataRef.current);
    setError(null);
    try {
      const res = await rpc.call("trafficLedgerGet", { windowDays, limit: 100 });
      hasDataRef.current = true;
      setData(res);
    } catch (err) {
      setError(err);
    } finally {
      setIsLoading(false);
    }
  }, [rpc, windowDays]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, isLoading, error, refresh };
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
