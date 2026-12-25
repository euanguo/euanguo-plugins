import { useCallback, useEffect, useRef, useState } from "react";
import {
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  useSdk,
  type ExperimentalProviderModelPickerRouting,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import {
  STEWARD_REALTIME_CHANNEL,
  type StewardChatRecord,
  type StewardHomeFilesSnapshot,
  type StewardItemEventRecord,
  type StewardItemRecord,
  type StewardRecord,
  type StewardScheduleRecord,
  type StewardSettings,
  type StewardSummaryView,
  type StewardTemplateSeed,
} from "../lib/domain/types.ts";
import { setStewardLocalePreference } from "../lib/i18n/index.ts";
import type { StewardRpcContract } from "../server/contract.ts";

export interface ResourceSnapshot<T> {
  readonly data: T | undefined;
  readonly loading: boolean;
  readonly error: string | null;
}

interface CacheEntry<T> {
  snapshot: ResourceSnapshot<T>;
  inFlight: Promise<void> | null;
  lastLoadedAt: number;
  fetchSeq: number;
  lastInvalidatedSeq: number;
  dirty: boolean;
  ttlMs: number;
  fetcher: (() => Promise<T>) | null;
  listeners: Set<(next: ResourceSnapshot<T>) => void>;
}

export interface StewardHostOption {
  readonly id: string;
  readonly name: string;
  readonly connected: boolean;
  readonly isPrimary: boolean;
}

export interface StewardProjectOption {
  readonly id: string;
  readonly name: string;
  readonly kind: "personal" | "standard";
}

const EMPTY_SNAPSHOT: ResourceSnapshot<never> = {
  data: undefined,
  loading: false,
  error: null,
};

const cache = new Map<string, CacheEntry<unknown>>();
const realtimeOwners = new Set<symbol>();
let hasConnectedOnce = false;
let lastRealtimeState: "connected" | "connecting" | "reconnecting" | null = null;

function isPrimaryRealtimeOwner(owner: symbol): boolean {
  const first = realtimeOwners.values().next().value;
  return first === owner;
}

function getEntry<T>(key: string, ttlMs = 1_500): CacheEntry<T> {
  const existing = cache.get(key) as CacheEntry<T> | undefined;
  if (existing) {
    existing.ttlMs = Math.min(existing.ttlMs, ttlMs);
    return existing;
  }
  const created: CacheEntry<T> = {
    snapshot: { data: undefined, loading: true, error: null },
    inFlight: null,
    lastLoadedAt: 0,
    fetchSeq: 0,
    lastInvalidatedSeq: 0,
    dirty: false,
    ttlMs,
    fetcher: null,
    listeners: new Set(),
  };
  cache.set(key, created as CacheEntry<unknown>);
  return created;
}

function emitEntry<T>(entry: CacheEntry<T>, next: ResourceSnapshot<T>): void {
  entry.snapshot = next;
  for (const listener of entry.listeners) {
    listener(next);
  }
}

function runFetch<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: { readonly force?: boolean; readonly ttlMs?: number; readonly showLoading?: boolean },
): Promise<void> {
  const entry = getEntry<T>(key, options?.ttlMs);
  entry.fetcher = fetcher;
  const force = options?.force === true;
  const now = Date.now();
  if (entry.inFlight) {
    if (force) {
      entry.dirty = true;
      entry.lastInvalidatedSeq += 1;
    }
    return entry.inFlight;
  }
  if (!force && entry.snapshot.data !== undefined && now - entry.lastLoadedAt < entry.ttlMs) {
    return Promise.resolve();
  }
  if (options?.showLoading) {
    emitEntry(entry, { ...entry.snapshot, loading: true, error: null });
  }
  entry.fetchSeq += 1;
  const startedSeq = entry.fetchSeq;
  const invalidatedAtStart = entry.lastInvalidatedSeq;
  entry.dirty = false;
  entry.inFlight = fetcher()
    .then((data) => {
      if (entry.lastInvalidatedSeq === invalidatedAtStart) {
        entry.lastLoadedAt = Date.now();
      } else {
        entry.dirty = true;
      }
      if (entry.fetchSeq === startedSeq) {
        emitEntry(entry, { data, loading: false, error: null });
      }
    })
    .catch((err) => {
      if (entry.fetchSeq === startedSeq) {
        emitEntry(entry, {
          ...entry.snapshot,
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })
    .finally(() => {
      entry.inFlight = null;
      const staleAfterInvalidation = entry.lastInvalidatedSeq > invalidatedAtStart;
      if ((entry.dirty || staleAfterInvalidation) && entry.listeners.size > 0 && entry.fetcher) {
        void runFetch(key, entry.fetcher, { force: true });
      }
    });
  return entry.inFlight;
}

export function setResourceData<T>(key: string, updater: (prev: T | undefined) => T | undefined): void {
  const entry = cache.get(key) as CacheEntry<T> | undefined;
  if (!entry) return;
  const next = updater(entry.snapshot.data);
  if (next === undefined) return;
  emitEntry(entry, {
    data: next,
    loading: false,
    error: null,
  });
}

export function refreshResource(key: string, options?: { readonly showLoading?: boolean }): void {
  const entry = cache.get(key);
  if (!entry?.fetcher) return;
  void runFetch(key, entry.fetcher, { force: true, showLoading: options?.showLoading });
}

export function invalidateStewardScopes(
  stewardId: string | undefined,
  scopes?: readonly string[],
): void {
  const all = !scopes || scopes.length === 0;
  const scopeSet = new Set(scopes ?? []);

  for (const [key, entry] of cache.entries()) {
    const matchesStewards = key === "stewards" && (all || scopeSet.has("stewards") || scopeSet.has("items"));
    const matchesTemplates = key === "templates" && (all || scopeSet.has("templates"));
    const matchesSettings = key === "settings" && (all || scopeSet.has("settings"));
    const matchesChannels = key === "channels" && (all || scopeSet.has("channels"));
    const matchesScoped = stewardId
      ? (key === `chats:${stewardId}` && (all || scopeSet.has("chats"))) ||
        (key === `items:${stewardId}` && (all || scopeSet.has("items"))) ||
        (key === `home:${stewardId}` && (all || scopeSet.has("home"))) ||
        (key === `schedules:${stewardId}` && (all || scopeSet.has("schedules"))) ||
        (key.startsWith("item:") &&
          (all || scopeSet.has("items")) &&
          (() => {
            const itemData = entry.snapshot.data as { item?: StewardItemRecord } | undefined;
            return !itemData?.item || itemData.item.stewardId === stewardId;
          })())
      : key.includes(":") && !key.startsWith("sdk:");

    if (
      !matchesStewards &&
      !matchesTemplates &&
      !matchesSettings &&
      !matchesChannels &&
      !matchesScoped
    ) {
      continue;
    }

    entry.lastLoadedAt = 0;
    entry.lastInvalidatedSeq += 1;
    if (entry.listeners.size > 0 && entry.fetcher) {
      void runFetch(key, entry.fetcher, { force: true });
    }
  }
}

export function reconcileAllActiveResources(): void {
  for (const [key, entry] of cache.entries()) {
    if (key.startsWith("sdk:")) continue;
    entry.lastLoadedAt = 0;
    entry.lastInvalidatedSeq += 1;
    if (entry.listeners.size > 0 && entry.fetcher) {
      void runFetch(key, entry.fetcher, { force: true });
    }
  }
}

function parseRealtimePayload(payload: unknown): {
  readonly stewardId?: string;
  readonly scopes?: readonly string[];
} {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {};
  }
  const obj = payload as Record<string, unknown>;
  const stewardId = typeof obj.stewardId === "string" && obj.stewardId ? obj.stewardId : undefined;
  const scopes = Array.isArray(obj.scopes)
    ? obj.scopes.filter((item): item is string => typeof item === "string")
    : undefined;
  return { stewardId, scopes };
}

export function useStewardRealtimeBridge(): void {
  const ownerRef = useRef<symbol | null>(null);
  if (ownerRef.current === null) {
    ownerRef.current = Symbol("steward-realtime-owner");
  }
  const owner = ownerRef.current;
  const connectionState = useRealtimeConnectionState();

  useEffect(() => {
    realtimeOwners.add(owner);
    return () => {
      realtimeOwners.delete(owner);
    };
  }, [owner]);

  useEffect(() => {
    if (!isPrimaryRealtimeOwner(owner)) return;
    const prev = lastRealtimeState;
    lastRealtimeState = connectionState;
    if (connectionState === "connected") {
      if (!hasConnectedOnce) {
        hasConnectedOnce = true;
        return;
      }
      if (prev && prev !== "connected") {
        reconcileAllActiveResources();
      }
    }
  }, [connectionState, owner]);

  useRealtime(STEWARD_REALTIME_CHANNEL, (payload) => {
    if (!isPrimaryRealtimeOwner(owner)) return;
    const parsed = parseRealtimePayload(payload);
    invalidateStewardScopes(parsed.stewardId, parsed.scopes);
  });
}

export function useStewardRpcClient() {
  return useRpc<StewardRpcContract>();
}

function useStewardResource<T>(
  key: string | null,
  fetcher: (() => Promise<T>) | null,
  options?: { readonly enabled?: boolean; readonly ttlMs?: number },
): ResourceSnapshot<T> & { readonly refresh: () => void } {
  const enabled = options?.enabled !== false && key !== null && fetcher !== null;
  const ttlMs = options?.ttlMs ?? 1_500;
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const [state, setState] = useState<{
    readonly key: string | null;
    readonly snapshot: ResourceSnapshot<T>;
  }>(() => ({
    key,
    snapshot: key && enabled ? getEntry<T>(key, ttlMs).snapshot : EMPTY_SNAPSHOT,
  }));

  useEffect(() => {
    if (!key || !enabled || !fetcherRef.current) {
      setState({ key, snapshot: EMPTY_SNAPSHOT });
      return;
    }
    const entry = getEntry<T>(key, ttlMs);
    const wrapped = () => {
      const fn = fetcherRef.current;
      if (!fn) return Promise.reject(new Error("Missing fetcher"));
      return fn();
    };
    const handleUpdate = (next: ResourceSnapshot<T>) => {
      setState({ key, snapshot: next });
    };
    entry.listeners.add(handleUpdate);
    setState({ key, snapshot: entry.snapshot });
    void runFetch(key, wrapped, { force: entry.snapshot.data === undefined, ttlMs });
    return () => {
      entry.listeners.delete(handleUpdate);
    };
  }, [key, enabled, ttlMs]);

  const refresh = useCallback(() => {
    if (!key || !fetcherRef.current) return;
    void runFetch(key, fetcherRef.current, { force: true, ttlMs, showLoading: true });
  }, [key, ttlMs]);

  // Prevent 1-frame cross-steward state bleed when `key` changes before useEffect runs.
  const currentSnapshot =
    state.key === key
      ? state.snapshot
      : key && enabled
        ? getEntry<T>(key, ttlMs).snapshot
        : EMPTY_SNAPSHOT;

  return { ...currentSnapshot, refresh };
}

export function useStewardSettings(enabled = true) {
  const rpc = useStewardRpcClient();
  useStewardRealtimeBridge();
  const res = useStewardResource<StewardSettings>(
    "settings",
    () =>
      rpc.call("getSettings", {}).then((out) => {
        setStewardLocalePreference(out.settings.locale);
        return out.settings;
      }),
    { enabled, ttlMs: 5_000 },
  );
  const locale = res.data?.locale;
  useEffect(() => {
    if (locale) setStewardLocalePreference(locale);
  }, [locale]);
  return {
    settings: res.data ?? null,
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function useStewardsList() {
  const rpc = useStewardRpcClient();
  // Keep the module-level locale store synced from getSettings across every
  // BB React root that renders steward data (sidebar/page/title/badge/cards).
  useStewardSettings();
  const res = useStewardResource<readonly StewardSummaryView[]>(
    "stewards",
    () => rpc.call("listStewards", {}).then((out) => out.stewards),
    { ttlMs: 1_000 },
  );
  return {
    stewards: res.data ?? [],
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function useStewardTemplates(enabled = true) {
  const rpc = useStewardRpcClient();
  const res = useStewardResource<readonly StewardTemplateSeed[]>(
    "templates",
    () => rpc.call("listTemplates", {}).then((out) => out.templates),
    { enabled, ttlMs: 60_000 },
  );
  return {
    templates: res.data ?? [],
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function useStewardChats(stewardId: string | null, enabled = true) {
  const rpc = useStewardRpcClient();
  const res = useStewardResource<readonly StewardChatRecord[]>(
    stewardId ? `chats:${stewardId}` : null,
    stewardId ? () => rpc.call("listChats", { stewardId }).then((out) => out.chats) : null,
    { enabled: enabled && Boolean(stewardId), ttlMs: 1_000 },
  );
  return {
    chats: res.data ?? [],
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function useStewardItems(stewardId: string | null, enabled = true) {
  const rpc = useStewardRpcClient();
  const res = useStewardResource<readonly StewardItemRecord[]>(
    stewardId ? `items:${stewardId}` : null,
    stewardId ? () => rpc.call("listItems", { stewardId }).then((out) => out.items) : null,
    { enabled: enabled && Boolean(stewardId), ttlMs: 1_000 },
  );
  return {
    items: res.data ?? [],
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function useStewardItemDetail(uid: string | null, enabled = true) {
  const rpc = useStewardRpcClient();
  const res = useStewardResource<{
    readonly item: StewardItemRecord;
    readonly events: readonly StewardItemEventRecord[];
  }>(
    uid ? `item:${uid}` : null,
    uid ? () => rpc.call("getItem", { uid }) : null,
    { enabled: enabled && Boolean(uid), ttlMs: 750 },
  );
  return {
    item: res.data?.item ?? null,
    events: res.data?.events ?? [],
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function useStewardSchedules(stewardId: string | null, enabled = true) {
  const rpc = useStewardRpcClient();
  const res = useStewardResource<readonly StewardScheduleRecord[]>(
    stewardId ? `schedules:${stewardId}` : null,
    stewardId ? () => rpc.call("listSchedules", { stewardId }).then((out) => out.schedules) : null,
    { enabled: enabled && Boolean(stewardId), ttlMs: 1_500 },
  );
  return {
    schedules: res.data ?? [],
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function useStewardHomeFiles(stewardId: string | null, enabled = true) {
  const rpc = useStewardRpcClient();
  const res = useStewardResource<StewardHomeFilesSnapshot>(
    stewardId ? `home:${stewardId}` : null,
    stewardId ? () => rpc.call("getHomeFiles", { stewardId }) : null,
    { enabled: enabled && Boolean(stewardId), ttlMs: 2_000 },
  );
  return {
    homeFiles: res.data ?? null,
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function useBbHosts(enabled = true) {
  const sdk = useSdk();
  const res = useStewardResource<readonly StewardHostOption[]>(
    "sdk:hosts",
    async () => {
      const [hosts, config] = await Promise.all([
        sdk.hosts.list(),
        sdk.system.config().catch(() => null),
      ]);
      const primaryHostId = config?.primaryHostId ?? null;
      return hosts.map((host) => ({
        id: host.id,
        name: host.name,
        connected: host.status === "connected",
        isPrimary: primaryHostId !== null && host.id === primaryHostId,
      }));
    },
    { enabled, ttlMs: 15_000 },
  );
  return {
    hosts: res.data ?? [],
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function useBbProjects(enabled = true) {
  const sdk = useSdk();
  const res = useStewardResource<readonly StewardProjectOption[]>(
    "sdk:projects",
    () =>
      sdk.projects.list({ includePersonal: true }).then((projects) =>
        projects.map((project) => ({
          id: project.id,
          name: project.name,
          kind: project.kind,
        })),
      ),
    { enabled, ttlMs: 15_000 },
  );
  return {
    projects: res.data ?? [],
    loading: res.loading && res.data === undefined,
    error: res.error,
    refresh: res.refresh,
  };
}

export function optimisticPatchSteward(
  stewardId: string,
  patch: Partial<StewardRecord>,
): void {
  setResourceData<readonly StewardSummaryView[]>("stewards", (prev) =>
    prev?.map((entry) =>
      entry.steward.id === stewardId
        ? { ...entry, steward: { ...entry.steward, ...patch } }
        : entry,
    ),
  );
}

export function optimisticUpsertItem(item: StewardItemRecord): void {
  setResourceData<readonly StewardItemRecord[]>(`items:${item.stewardId}`, (prev) => {
    if (!prev) return [item];
    const idx = prev.findIndex((existing) => existing.uid === item.uid);
    if (idx < 0) return [item, ...prev];
    const copy = [...prev];
    copy[idx] = item;
    return copy;
  });
  setResourceData<{
    readonly item: StewardItemRecord;
    readonly events: readonly StewardItemEventRecord[];
  }>(`item:${item.uid}`, (prev) => (prev ? { ...prev, item } : undefined));
}

export function optimisticRemoveItem(stewardId: string, uid: string): void {
  setResourceData<readonly StewardItemRecord[]>(`items:${stewardId}`, (prev) =>
    prev?.filter((item) => item.uid !== uid),
  );
}

export function optimisticMarkItemsSeen(
  stewardId: string,
  itemUids?: readonly string[],
): void {
  const targets = itemUids ? new Set(itemUids) : null;
  let cleared = 0;
  setResourceData<readonly StewardItemRecord[]>(`items:${stewardId}`, (prev) =>
    prev?.map((item) => {
      if (!item.hasUnseen) return item;
      if (targets && !targets.has(item.uid)) return item;
      cleared += 1;
      return {
        ...item,
        hasUnseen: false,
        seenEventId: item.latestEventId,
      };
    }),
  );
  if (cleared > 0) {
    setResourceData<readonly StewardSummaryView[]>("stewards", (prev) =>
      prev?.map((entry) =>
        entry.steward.id === stewardId
          ? {
              ...entry,
              now: {
                ...entry.now,
                unseenCount: Math.max(0, entry.now.unseenCount - cleared),
              },
            }
          : entry,
      ),
    );
  }
}

export function optimisticUpsertSchedule(schedule: StewardScheduleRecord): void {
  setResourceData<readonly StewardScheduleRecord[]>(`schedules:${schedule.stewardId}`, (prev) => {
    if (!prev) return [schedule];
    const idx = prev.findIndex((s) => s.id === schedule.id);
    if (idx < 0) return [schedule, ...prev];
    const copy = [...prev];
    copy[idx] = schedule;
    return copy;
  });
}

export function optimisticRemoveSchedule(stewardId: string, scheduleId: string): void {
  setResourceData<readonly StewardScheduleRecord[]>(`schedules:${stewardId}`, (prev) =>
    prev?.filter((s) => s.id !== scheduleId),
  );
}

export function optimisticUpsertChat(chat: StewardChatRecord): void {
  setResourceData<readonly StewardChatRecord[]>(`chats:${chat.stewardId}`, (prev) => {
    if (!prev) return [chat];
    const idx = prev.findIndex((c) => c.id === chat.id);
    if (idx < 0) return [...prev, chat];
    const copy = [...prev];
    copy[idx] = chat;
    return copy;
  });
}

export function buildPickerRouting(
  hostId: string | null,
): ExperimentalProviderModelPickerRouting | undefined {
  return hostId ? { kind: "host", hostId } : undefined;
}

export function toPickerValue(
  steward: Pick<StewardRecord, "providerId" | "model" | "reasoningLevel" | "serviceTier">,
): ExperimentalProviderModelPickerValue {
  return {
    providerId: steward.providerId,
    model: steward.model,
    reasoningLevel: steward.reasoningLevel,
    ...(steward.serviceTier ? { serviceTier: steward.serviceTier } : {}),
  };
}
