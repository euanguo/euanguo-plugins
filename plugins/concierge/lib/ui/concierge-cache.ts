const STORAGE_PREFIX = "concierge.cache.v4_1.";
const DETAIL_INDEX_KEY = `${STORAGE_PREFIX}__detail_lru`;
const MAX_DETAIL_ENTRIES = 8;
const MAX_STORAGE_BYTES = 110_000;

export interface CacheEntry<T> {
  readonly data: T;
  readonly updatedAt: number;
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

/**
 * Clears in-memory SWR caches, LRU index, and subscriber tables for unit tests.
 */
export function resetConciergeCacheForTests(): void {
  memoryStore.clear();
  detailLruKeys.length = 0;
  inFlightRequests.clear();
  keyListeners.clear();
}
