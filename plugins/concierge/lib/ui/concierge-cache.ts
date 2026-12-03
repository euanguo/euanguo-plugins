import { useCallback, useEffect, useRef, useState } from "react";

const STORAGE_PREFIX = "concierge.cache.v4_1.";
const DRAFT_PREFIX = "concierge.draft.v4.";
const DETAIL_INDEX_KEY = `${STORAGE_PREFIX}__detail_lru`;
const MAX_DETAIL_ENTRIES = 8;
const MAX_STORAGE_BYTES = 110_000;

export interface CacheEntry<T> {
  readonly data: T;
  readonly updatedAt: number;
}

interface CacheState<T> {
  key: string | null;
  entry: CacheEntry<T> | null;
  error: Error | null;
  isRefreshing: boolean;
}

const memoryStore = new Map<string, CacheEntry<unknown>>();
const detailLruKeys: string[] = [];
const inFlightRequests = new Map<string, Promise<unknown>>();
const keyListeners = new Map<string, Set<() => void>>();

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage unavailability in non-browser or restricted environments
  }
  return null;
}

function isDetailKey(key: string): boolean {
  return key.startsWith("agentDetail:") || key.startsWith("channelDetail:");
}

function touchDetailLru(key: string): string[] {
  if (!isDetailKey(key)) return [];
  const existingIdx = detailLruKeys.indexOf(key);
  if (existingIdx !== -1) {
    detailLruKeys.splice(existingIdx, 1);
  }
  detailLruKeys.push(key);
  const evicted: string[] = [];
  while (detailLruKeys.length > MAX_DETAIL_ENTRIES) {
    const oldest = detailLruKeys.shift();
    if (oldest) {
      memoryStore.delete(oldest);
      evicted.push(oldest);
    }
  }
  const storage = getStorage();
  if (storage) {
    for (const oldKey of evicted) {
      try {
        storage.removeItem(`${STORAGE_PREFIX}${oldKey}`);
      } catch {
        // ignore
      }
    }
    try {
      storage.setItem(DETAIL_INDEX_KEY, JSON.stringify(detailLruKeys));
    } catch {
      // ignore quota failures
    }
  }
  return evicted;
}

function hydrateDetailLruFromStorage(): void {
  if (detailLruKeys.length > 0) return;
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(DETAIL_INDEX_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === "string" && !detailLruKeys.includes(item)) {
          detailLruKeys.push(item);
        }
      }
    }
  } catch {
    // ignore malformed index
  }
}

function compactSnapshotForStorage(key: string, data: unknown): unknown {
  if (!data || typeof data !== "object") return data;
  const record = data as Record<string, unknown>;
  if (key.startsWith("agentDetail:")) {
    const entries = Array.isArray(record.chatEntries)
      ? record.chatEntries.slice(-24)
      : undefined;
    const workers = Array.isArray(record.workers)
      ? record.workers.slice(0, 12)
      : undefined;
    return {
      ...record,
      ...(entries ? { chatEntries: entries } : {}),
      ...(workers ? { workers } : {}),
    };
  }
  if (key.startsWith("channelDetail:")) {
    const messages = Array.isArray(record.messages)
      ? record.messages.slice(-24)
      : undefined;
    return {
      ...record,
      ...(messages ? { messages } : {}),
    };
  }
  return data;
}

function readFromStorage<T>(key: string): CacheEntry<T> | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CacheEntry<T>>;
    if (
      parsed &&
      typeof parsed.updatedAt === "number" &&
      parsed.data !== undefined
    ) {
      return {
        data: parsed.data as T,
        updatedAt: parsed.updatedAt,
      };
    }
  } catch {
    // ignore malformed storage values
  }
  return null;
}

function writeToStorage<T>(key: string, entry: CacheEntry<T>): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const compacted: CacheEntry<unknown> = {
      data: compactSnapshotForStorage(key, entry.data),
      updatedAt: entry.updatedAt,
    };
    const serialized = JSON.stringify(compacted);
    if (serialized.length > MAX_STORAGE_BYTES) {
      return;
    }
    storage.setItem(`${STORAGE_PREFIX}${key}`, serialized);
  } catch {
    // ignore quota errors
  }
}

function notifyListeners(key: string): void {
  const listeners = keyListeners.get(key);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

export function getConciergeCached<T>(key: string): CacheEntry<T> | null {
  const inMem = memoryStore.get(key) as CacheEntry<T> | undefined;
  if (inMem) {
    if (isDetailKey(key)) touchDetailLru(key);
    return inMem;
  }
  hydrateDetailLruFromStorage();
  const fromDisk = readFromStorage<T>(key);
  if (fromDisk) {
    memoryStore.set(key, fromDisk);
    if (isDetailKey(key)) touchDetailLru(key);
    return fromDisk;
  }
  return null;
}

export function setConciergeCached<T>(key: string, data: T): CacheEntry<T> {
  const entry: CacheEntry<T> = {
    data,
    updatedAt: Date.now(),
  };
  memoryStore.set(key, entry);
  if (isDetailKey(key)) touchDetailLru(key);
  writeToStorage(key, entry);
  notifyListeners(key);
  return entry;
}

/**
 * Fetches via single-flight deduplication and updates both memory & localStorage
 * without ever clearing previously cached entries while in-flight.
 */
export async function fetchConciergeCached<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: { readonly force?: boolean; readonly staleTimeMs?: number },
): Promise<T> {
  const existing = getConciergeCached<T>(key);
  const staleTimeMs = options?.staleTimeMs ?? 20_000;
  const isFresh =
    existing !== null && Date.now() - existing.updatedAt < staleTimeMs;
  if (!options?.force && isFresh && existing) {
    return existing.data;
  }

  const inflight = inFlightRequests.get(key) as Promise<T> | undefined;
  if (inflight) {
    return inflight;
  }

  const promise = (async () => {
    try {
      const next = await fetcher();
      setConciergeCached(key, next);
      return next;
    } finally {
      inFlightRequests.delete(key);
    }
  })();

  inFlightRequests.set(key, promise);
  return promise;
}

export function prefetchConciergeCached<T>(
  key: string,
  fetcher: () => Promise<T>,
  staleTimeMs = 20_000,
): void {
  const existing = getConciergeCached<T>(key);
  if (existing && Date.now() - existing.updatedAt < staleTimeMs) {
    return;
  }
  void fetchConciergeCached(key, fetcher, { staleTimeMs }).catch(() => {
    // Prefetch is best-effort and must never surface uncaught rejections
  });
}

export function subscribeConciergeCache(
  key: string,
  listener: () => void,
): () => void {
  let set = keyListeners.get(key);
  if (!set) {
    set = new Set();
    keyListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = keyListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      keyListeners.delete(key);
    }
  };
}

export interface UseConciergeSwrResult<T> {
  readonly data: T | null;
  readonly loading: boolean;
  readonly isRefreshing: boolean;
  readonly error: Error | null;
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

function readDraft(key: string): string {
  const storage = getStorage();
  if (!storage) return "";
  try {
    return storage.getItem(`${DRAFT_PREFIX}${key}`) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(key: string, value: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (!value) {
      storage.removeItem(`${DRAFT_PREFIX}${key}`);
    } else {
      storage.setItem(`${DRAFT_PREFIX}${key}`, value);
    }
  } catch {
    // ignore storage limits
  }
}

/**
 * Persists composer draft text across mobile route switches and tab reloads.
 */
export function usePersistedDraft(draftKey: string | null): readonly [
  string,
  (next: string | ((prev: string) => string)) => void,
  () => void,
] {
  const [value, setValueState] = useState<string>(() =>
    draftKey ? readDraft(draftKey) : "",
  );

  useEffect(() => {
    setValueState(draftKey ? readDraft(draftKey) : "");
  }, [draftKey]);

  const setValue = useCallback(
    (next: string | ((prev: string) => string)) => {
      setValueState((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (draftKey) {
          writeDraft(draftKey, resolved);
        }
        return resolved;
      });
    },
    [draftKey],
  );

  const clear = useCallback(() => {
    setValueState("");
    if (draftKey) {
      writeDraft(draftKey, "");
    }
  }, [draftKey]);

  return [value, setValue, clear] as const;
}
