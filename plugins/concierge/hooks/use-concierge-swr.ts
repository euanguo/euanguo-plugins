import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtimeConnectionState } from "@get-bb/plugin-sdk/app";
import {
  type CacheEntry,
  fetchConciergeCached,
  getConciergeCached,
  subscribeConciergeCache,
} from "../lib/ui/concierge-cache.ts";
import { useCoalescedCallback } from "./use-coalesced-realtime.ts";
import { useRetryingRead } from "./use-retrying-read.ts";

interface CacheState<T> {
  key: string | null;
  entry: CacheEntry<T> | null;
  error: Error | null;
  isRefreshing: boolean;
}

export interface UseConciergeSwrResult<T> {
  readonly data: T | null;
  readonly loading: boolean;
  readonly isRefreshing: boolean;
  readonly error: Error | null;
  readonly refresh: () => Promise<void>;
}

export interface ConciergeResourceSpec<T> {
  readonly key: string | null;
  readonly fetcher: (() => Promise<T>) | null;
  readonly staleTimeMs?: number;
  readonly enabled?: boolean;
}

export interface ConciergeQueryResult<T> {
  readonly data: T | null;
  readonly loading: boolean;
  readonly isRefreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
}

/**
 * Stale-While-Revalidate hook backed by warm in-memory + localStorage snapshots.
 * Previously loaded data remains mounted across route switches and realtime
 * invalidations so mobile/remote navigation never flashes skeletons unnecessarily.
 */
export function useConciergeSwr<T>(
  cacheKey: string | null,
  fetcher: (() => Promise<T>) | null,
  options?: {
    readonly staleTimeMs?: number;
    readonly enabled?: boolean;
  },
): UseConciergeSwrResult<T> {
  const enabled = options?.enabled ?? true;
  const staleTimeMs = options?.staleTimeMs ?? 20_000;
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const activeKeyRef = useRef(cacheKey);
  activeKeyRef.current = cacheKey;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [state, setState] = useState<CacheState<T>>(() => ({
    key: cacheKey,
    entry: enabled && cacheKey ? getConciergeCached<T>(cacheKey) : null,
    error: null,
    isRefreshing: false,
  }));

  useEffect(() => {
    if (!enabled || !cacheKey) {
      setState({ key: cacheKey, entry: null, error: null, isRefreshing: false });
      return;
    }
    const warm = getConciergeCached<T>(cacheKey);
    setState((prev) => ({
      key: cacheKey,
      entry: warm ?? (prev.key === cacheKey ? prev.entry : null),
      error: null,
      isRefreshing: prev.key === cacheKey ? prev.isRefreshing : false,
    }));
  }, [cacheKey, enabled]);

  useEffect(() => {
    if (!enabled || !cacheKey) return;
    return subscribeConciergeCache(cacheKey, () => {
      if (!mountedRef.current || activeKeyRef.current !== cacheKey) return;
      const updated = getConciergeCached<T>(cacheKey);
      if (updated) {
        setState((prev) => ({
          key: cacheKey,
          entry: updated,
          error: null,
          isRefreshing: prev.key === cacheKey ? prev.isRefreshing : false,
        }));
      }
    });
  }, [cacheKey, enabled]);

  const revalidate = useCallback(
    async (force = false) => {
      const fn = fetcherRef.current;
      if (!enabled || !cacheKey || !fn) return;
      const existing = getConciergeCached<T>(cacheKey);
      if (!force && existing && Date.now() - existing.updatedAt < staleTimeMs) {
        if (!mountedRef.current || activeKeyRef.current !== cacheKey) return;
        setState((prev) =>
          prev.key === cacheKey && prev.entry === existing && !prev.isRefreshing
            ? prev
            : { key: cacheKey, entry: existing, error: null, isRefreshing: false },
        );
        return;
      }

      setState((prev) => ({
        key: cacheKey,
        entry: (prev.key === cacheKey ? prev.entry : null) ?? existing,
        error: prev.key === cacheKey ? prev.error : null,
        isRefreshing: true,
      }));

      try {
        await fetchConciergeCached(cacheKey, fn, { force, staleTimeMs });
        if (!mountedRef.current || activeKeyRef.current !== cacheKey) return;
        const latest = getConciergeCached<T>(cacheKey);
        setState({
          key: cacheKey,
          entry: latest,
          error: null,
          isRefreshing: false,
        });
      } catch (err) {
        if (!mountedRef.current || activeKeyRef.current !== cacheKey) return;
        const normalized = err instanceof Error ? err : new Error(String(err));
        setState((prev) => ({
          key: cacheKey,
          entry:
            (prev.key === cacheKey ? prev.entry : null) ??
            getConciergeCached<T>(cacheKey),
          error: normalized,
          isRefreshing: false,
        }));
      }
    },
    [cacheKey, enabled, staleTimeMs],
  );

  useEffect(() => {
    if (!enabled || !cacheKey) return;
    void revalidate(false);
  }, [cacheKey, enabled, revalidate]);

  const refresh = useCallback(async () => {
    await revalidate(true);
  }, [revalidate]);

  const activeEntry =
    state.key === cacheKey
      ? state.entry
      : enabled && cacheKey
        ? getConciergeCached<T>(cacheKey)
        : null;
  const activeError = state.key === cacheKey ? state.error : null;
  const activeRefreshing = state.key === cacheKey ? state.isRefreshing : false;

  const data = activeEntry?.data ?? null;
  const loading = enabled && Boolean(cacheKey) && data === null && !activeError;

  return {
    data,
    loading,
    isRefreshing: activeRefreshing,
    error: activeError,
    refresh,
  };
}

/**
 * Shared SWR + coalesced realtime refresh + retry-on-error + reconnect reconciliation primitive.
 */
export function useConciergeQuery<T>(spec: ConciergeResourceSpec<T>): {
  readonly result: ConciergeQueryResult<T>;
  readonly coalescedRefresh: () => void;
} {
  const swr = useConciergeSwr<T>(spec.key, spec.fetcher, {
    staleTimeMs: spec.staleTimeMs,
    enabled: spec.enabled,
  });

  const triggerRefresh = useCallback(() => {
    void swr.refresh();
  }, [swr.refresh]);

  const coalescedRefresh = useCoalescedCallback(triggerRefresh);
  useRetryingRead(swr.error?.message ?? null, triggerRefresh, swr.loading);

  const connectionState = useRealtimeConnectionState();
  const prevConnectionRef = useRef(connectionState);
  useEffect(() => {
    const prev = prevConnectionRef.current;
    prevConnectionRef.current = connectionState;
    if (
      prev === "reconnecting" &&
      connectionState === "connected" &&
      spec.enabled !== false &&
      spec.key !== null
    ) {
      coalescedRefresh();
    }
  }, [coalescedRefresh, connectionState, spec.enabled, spec.key]);

  return {
    result: {
      data: swr.data,
      loading: swr.loading,
      isRefreshing: swr.isRefreshing,
      error: swr.error?.message ?? null,
      refresh: swr.refresh,
    },
    coalescedRefresh,
  } as const;
}
