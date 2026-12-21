import { LOCAL_STORAGE_DRAFT_KEY } from "./constants.ts";
import type { MarkupDraftEntry, NormalizedAnnotationItem } from "./types.ts";

export const DEFAULT_MAX_DRAFTS = 30;
const MAX_DRAFT_KEY_LENGTH = 2048;

export interface DraftStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface CreateDraftCacheOptions {
  storage?: DraftStorageAdapter | null;
  maxEntries?: number;
  storageKey?: string;
  /** Optional EventTarget used to listen for cross-tab `storage` events. */
  storageEventTarget?: EventTarget | null;
  /** Called when a draft could not be persisted even after quota eviction. */
  onError?: (message: string, error: unknown) => void;
}

export interface DraftKeyParts {
  assetKey?: string | null;
  weakUrlKey?: string | null;
  canonicalPath?: string | null;
  imageSrc?: string | null;
  projectId?: string | null;
  threadId?: string | null;
  /** `"thread"` isolates drafts per thread in addition to project. */
  scope?: "project" | "thread" | null;
  scopeKey?: string | null;
}

export interface MarkupDraftCache {
  get(key: string): MarkupDraftEntry | undefined;
  set(entry: MarkupDraftEntry): void;
  remove(key: string): void;
  list(): MarkupDraftEntry[];
  clear(): void;
  sync(): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDraftStorageAdapter(
  value: unknown,
): value is DraftStorageAdapter {
  return (
    isRecord(value) &&
    typeof value.getItem === "function" &&
    typeof value.setItem === "function" &&
    typeof value.removeItem === "function"
  );
}

function resolveDefaultStorage(): DraftStorageAdapter | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const storage = window.localStorage;
    const probeKey = "__bb_image_markup_storage_probe__";
    storage.setItem(probeKey, "1");
    storage.removeItem(probeKey);
    return storage;
  } catch {
    return null;
  }
}

function normalizeDraftKey(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_DRAFT_KEY_LENGTH
    ? trimmed.slice(0, MAX_DRAFT_KEY_LENGTH)
    : trimmed;
}

function normalizeScopePart(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.replace(/::/gu, ":") : null;
}

function isThreadScope(parts: DraftKeyParts): boolean {
  if (parts.scope === "thread") return true;
  if (parts.scope === "project") return false;
  return typeof parts.scopeKey === "string" && parts.scopeKey.startsWith("thr:");
}

export function resolveDraftKey(parts: DraftKeyParts): string {
  const candidates = [
    parts.assetKey,
    parts.weakUrlKey,
    parts.canonicalPath,
    parts.imageSrc,
  ];
  let identity = "image:unknown";
  for (const candidate of candidates) {
    const key = normalizeDraftKey(candidate);
    if (key) {
      identity = key;
      break;
    }
  }

  const projectId = normalizeScopePart(parts.projectId);
  const threadId = normalizeScopePart(parts.threadId);
  let prefix = "";
  if (projectId) {
    prefix += `proj:${projectId}::`;
  }
  if (isThreadScope(parts) && threadId) {
    prefix += `thr:${threadId}::`;
  }
  if (!prefix) return identity;
  return normalizeDraftKey(`${prefix}${identity}`) ?? identity;
}

function isNormalizedItem(value: unknown): value is NormalizedAnnotationItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.order === "number" &&
    typeof value.kind === "string" &&
    typeof value.x === "number" &&
    typeof value.y === "number" &&
    typeof value.w === "number" &&
    typeof value.h === "number"
  );
}

function parseDraftEntry(value: unknown): MarkupDraftEntry | null {
  if (!isRecord(value)) return null;
  const draftKey = normalizeDraftKey(
    typeof value.draftKey === "string" ? value.draftKey : null,
  );
  if (!draftKey) return null;
  if (typeof value.imageSrc !== "string") return null;
  if (!isRecord(value.editorStateJson)) return null;
  if (typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt)) {
    return null;
  }

  const items = Array.isArray(value.items)
    ? value.items.filter(isNormalizedItem)
    : [];
  return {
    draftKey,
    projectId:
      typeof value.projectId === "string" && value.projectId.trim()
        ? value.projectId.trim()
        : null,
    threadId:
      typeof value.threadId === "string" && value.threadId.trim()
        ? value.threadId.trim()
        : null,
    scopeKey:
      typeof value.scopeKey === "string" && value.scopeKey.trim()
        ? value.scopeKey.trim()
        : null,
    assetKey: typeof value.assetKey === "string" ? value.assetKey : null,
    fileName: typeof value.fileName === "string" ? value.fileName : null,
    imageSrc: value.imageSrc,
    editorStateJson: value.editorStateJson,
    items,
    updatedAt: value.updatedAt,
  };
}

function parseStoredEntries(raw: string | null): MarkupDraftEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    const candidates = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.entries)
        ? parsed.entries
        : [];
    const entries: MarkupDraftEntry[] = [];
    for (const candidate of candidates) {
      const entry = parseDraftEntry(candidate);
      if (entry) entries.push(entry);
    }
    return entries;
  } catch {
    return [];
  }
}

function sortNewestFirst(entries: MarkupDraftEntry[]): MarkupDraftEntry[] {
  return [...entries].sort((left, right) => {
    if (right.updatedAt !== left.updatedAt) {
      return right.updatedAt - left.updatedAt;
    }
    return right.draftKey.localeCompare(left.draftKey);
  });
}

function isQuotaExceededError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
  };
  if (
    candidate.name === "QuotaExceededError" ||
    candidate.name === "NS_ERROR_DOM_QUOTA_REACHED"
  ) {
    return true;
  }
  if (candidate.code === 22 || candidate.code === 1014) return true;
  return (
    typeof candidate.message === "string" &&
    /quota|storage.*full|exceeded/iu.test(candidate.message)
  );
}

function sortOldestFirst(entries: MarkupDraftEntry[]): MarkupDraftEntry[] {
  return [...entries].sort((left, right) => {
    if (left.updatedAt !== right.updatedAt) {
      return left.updatedAt - right.updatedAt;
    }
    return left.draftKey.localeCompare(right.draftKey);
  });
}

export function createDraftCache(
  input?: CreateDraftCacheOptions | DraftStorageAdapter | null,
): MarkupDraftCache {
  const options: CreateDraftCacheOptions = isDraftStorageAdapter(input)
    ? { storage: input }
    : (input ?? {});
  const storage =
    options.storage === undefined
      ? resolveDefaultStorage()
      : options.storage;
  const storageKey = options.storageKey ?? LOCAL_STORAGE_DRAFT_KEY;
  const requestedMax = options.maxEntries ?? DEFAULT_MAX_DRAFTS;
  const maxEntries =
    Number.isFinite(requestedMax) && requestedMax >= 1
      ? Math.floor(requestedMax)
      : DEFAULT_MAX_DRAFTS;
  const onError = options.onError;

  const entries = new Map<string, MarkupDraftEntry>();
  const tombstones = new Map<string, number>();
  const listeners = new Set<() => void>();
  let storageEventTarget: EventTarget | null = null;
  let storageListener: ((event: Event) => void) | null = null;

  function notify(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Listener failures must not break draft persistence.
      }
    }
  }

  function readStoredEntries(): MarkupDraftEntry[] {
    if (!storage) return [];
    try {
      return parseStoredEntries(storage.getItem(storageKey));
    } catch {
      return [];
    }
  }

  function mergeRemoteEntries(remoteEntries: readonly MarkupDraftEntry[]): boolean {
    let changed = false;
    for (const remote of remoteEntries) {
      const deletedAt = tombstones.get(remote.draftKey);
      if (deletedAt !== undefined && remote.updatedAt <= deletedAt) {
        continue;
      }
      const existing = entries.get(remote.draftKey);
      if (!existing || remote.updatedAt > existing.updatedAt) {
        entries.set(remote.draftKey, remote);
        changed = true;
      }
    }
    return changed;
  }

  mergeRemoteEntries(readStoredEntries());

  function trim(): void {
    if (entries.size <= maxEntries) return;
    const oldestFirst = sortOldestFirst([...entries.values()]);
    for (const entry of oldestFirst.slice(0, entries.size - maxEntries)) {
      entries.delete(entry.draftKey);
    }
  }

  function pickEvictionVictim(preferredKey?: string): MarkupDraftEntry | null {
    const oldestFirst = sortOldestFirst([...entries.values()]);
    for (const entry of oldestFirst) {
      if (entry.draftKey !== preferredKey) return entry;
    }
    return null;
  }

  function persist(preferredKey?: string): void {
    // Merge the latest value from other tabs before writing so one tab cannot
    // overwrite another tab's newly-created drafts.
    mergeRemoteEntries(readStoredEntries());
    trim();
    if (!storage) return;

    const maxAttempts = maxEntries + 2;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const payload = JSON.stringify({
        version: 1,
        entries: sortNewestFirst([...entries.values()]),
      });
      try {
        storage.setItem(storageKey, payload);
        return;
      } catch (error) {
        lastError = error;
        if (!isQuotaExceededError(error)) {
          break;
        }
        const victim = pickEvictionVictim(preferredKey);
        if (!victim) {
          break;
        }
        entries.delete(victim.draftKey);
        tombstones.set(victim.draftKey, victim.updatedAt);
      }
    }

    const message = "无法写入本地草稿存储（已保留内存中的最新草稿）";
    if (onError) {
      onError(message, lastError);
    } else if (typeof console !== "undefined") {
      console.warn(`[image-markup] ${message}`, lastError);
    }
  }

  trim();

  const cache: MarkupDraftCache = {
    get(key: string): MarkupDraftEntry | undefined {
      const normalized = normalizeDraftKey(key);
      if (!normalized) return undefined;
      return entries.get(normalized);
    },

    set(entry: MarkupDraftEntry): void {
      const draftKey =
        normalizeDraftKey(entry.draftKey) ??
        resolveDraftKey({
          assetKey: entry.assetKey,
          imageSrc: entry.imageSrc,
        });
      const updatedAt = Number.isFinite(entry.updatedAt)
        ? entry.updatedAt
        : Date.now();
      entries.set(draftKey, {
        ...entry,
        draftKey,
        updatedAt,
      });
      tombstones.delete(draftKey);
      persist(draftKey);
      notify();
    },

    remove(key: string): void {
      const normalized = normalizeDraftKey(key);
      if (!normalized) return;
      const existing = entries.get(normalized);
      if (!existing) return;
      entries.delete(normalized);
      tombstones.set(
        normalized,
        Math.max(Date.now(), existing.updatedAt),
      );
      persist();
      notify();
    },

    list(): MarkupDraftEntry[] {
      return sortNewestFirst([...entries.values()]);
    },

    clear(): void {
      entries.clear();
      tombstones.clear();
      if (!storage) return;
      try {
        storage.removeItem(storageKey);
      } catch {
        // Keep memory cleared even when storage refuses mutations.
      }
      notify();
    },

    sync(): void {
      if (mergeRemoteEntries(readStoredEntries())) {
        trim();
        notify();
      }
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    dispose(): void {
      listeners.clear();
      if (storageEventTarget && storageListener) {
        storageEventTarget.removeEventListener("storage", storageListener);
      }
      storageEventTarget = null;
      storageListener = null;
    },
  };

  storageEventTarget =
    options.storageEventTarget !== undefined
      ? options.storageEventTarget
      : typeof window !== "undefined" &&
          typeof window.addEventListener === "function"
        ? window
        : null;
  storageListener =
    storageEventTarget && storage
      ? (event: Event) => {
          const storageEvent = event as StorageEvent;
          if (
            storageEvent.key !== undefined &&
            storageEvent.key !== null &&
            storageEvent.key !== storageKey
          ) {
            return;
          }
          const remote =
            typeof storageEvent.newValue === "string"
              ? parseStoredEntries(storageEvent.newValue)
              : readStoredEntries();
          if (mergeRemoteEntries(remote)) {
            trim();
            notify();
          }
        }
      : null;
  if (storageEventTarget && storageListener) {
    storageEventTarget.addEventListener("storage", storageListener);
  }

  return cache;
}

export function findDraftForImage(
  cache: Pick<MarkupDraftCache, "get" | "list"> &
    Partial<Pick<MarkupDraftCache, "sync">>,
  parts: DraftKeyParts,
): MarkupDraftEntry | null {
  cache.sync?.();
  const directKeys = [
    resolveDraftKey(parts),
    resolveDraftKey({ ...parts, assetKey: null }),
    resolveDraftKey({ ...parts, assetKey: null, weakUrlKey: null }),
    resolveDraftKey({
      ...parts,
      assetKey: null,
      weakUrlKey: null,
      canonicalPath: null,
    }),
    parts.assetKey,
    parts.weakUrlKey,
    parts.canonicalPath,
    parts.imageSrc,
    parts.scopeKey,
  ];
  const seen = new Set<string>();
  for (const rawKey of directKeys) {
    const key = normalizeDraftKey(rawKey);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const found = cache.get(key);
    if (found && matchesDraftScope(found, parts)) return found;
  }

  const scopedAssetKey = normalizeDraftKey(parts.assetKey);
  const source = normalizeDraftKey(parts.imageSrc);
  const weakKey = normalizeDraftKey(parts.weakUrlKey);
  const canonicalPath = normalizeDraftKey(parts.canonicalPath);
  const scopeKey = normalizeDraftKey(parts.scopeKey);
  for (const entry of cache.list()) {
    if (!matchesDraftScope(entry, parts)) continue;
    if (scopedAssetKey && entry.assetKey === scopedAssetKey) return entry;
    if (source && entry.imageSrc === source) return entry;
    if (
      weakKey &&
      (entry.draftKey === weakKey || entry.assetKey === weakKey)
    ) {
      return entry;
    }
    if (
      canonicalPath &&
      (entry.draftKey === canonicalPath || entry.assetKey === canonicalPath)
    ) {
      return entry;
    }
    if (scopeKey && entry.scopeKey === scopeKey) return entry;
  }
  return null;
}

function matchesDraftScope(
  entry: MarkupDraftEntry,
  parts: DraftKeyParts,
): boolean {
  const projectId = normalizeScopePart(parts.projectId);
  if (
    projectId &&
    typeof entry.projectId === "string" &&
    entry.projectId &&
    entry.projectId !== projectId
  ) {
    return false;
  }

  const threadId = normalizeScopePart(parts.threadId);
  const entryThreadId = normalizeScopePart(entry.threadId);
  const entryIsThreadScoped =
    typeof entry.scopeKey === "string" && entry.scopeKey.startsWith("thr:");

  if (isThreadScope(parts)) {
    if (threadId) {
      if (entryThreadId && entryThreadId !== threadId) return false;
      if (
        entryIsThreadScoped &&
        entry.scopeKey &&
        !entry.scopeKey.startsWith(`thr:${threadId}::`)
      ) {
        return false;
      }
    }
    return true;
  }

  if (entryIsThreadScoped && threadId && entryThreadId !== threadId) {
    return false;
  }
  return true;
}

export function rekeyDraft(
  cache: Pick<MarkupDraftCache, "get" | "set" | "remove">,
  oldKey: string,
  next: MarkupDraftEntry,
): MarkupDraftEntry | null {
  const normalizedOld = normalizeDraftKey(oldKey);
  const existing = normalizedOld ? cache.get(normalizedOld) : undefined;
  const merged: MarkupDraftEntry = existing
    ? {
        ...existing,
        ...next,
        editorStateJson: next.editorStateJson ?? existing.editorStateJson,
        items: next.items ?? existing.items,
      }
    : next;
  const draftKey =
    normalizeDraftKey(merged.draftKey) ??
    resolveDraftKey({
      assetKey: merged.assetKey,
      imageSrc: merged.imageSrc,
      projectId: merged.projectId,
      threadId: merged.threadId,
      scope: merged.scopeKey?.startsWith("thr:") ? "thread" : "project",
      scopeKey: merged.scopeKey,
    });
  const rekeyed: MarkupDraftEntry = { ...merged, draftKey };
  cache.set(rekeyed);
  if (normalizedOld && normalizedOld !== draftKey) {
    cache.remove(normalizedOld);
  }
  return rekeyed;
}
