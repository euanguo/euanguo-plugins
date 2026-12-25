import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type {
  CatalogModelEntry,
  CatalogProviderEntry,
  CatalogReasoningOption,
  CatalogServiceTierOption,
} from "../lib/target-spec.ts";
import {
  catalogProviderEntrySchema,
  catalogReasoningOptionSchema,
  catalogServiceTierOptionSchema,
} from "./contract.ts";
import {
  allSettledWithConcurrency,
  createRateLimitedWarn,
  DEFAULT_CATALOG_CONCURRENCY,
  errorSignature,
  isCallerDisconnectOrAbortError,
  isTransientLoopbackError,
  makeAbortError,
  raceWithSignal,
  retryIdempotentSdkRead,
  WARN_WINDOW_MS,
  type RetryOptions,
} from "./loopback-retry.ts";

const DEFAULT_SOFT_TTL_MS = 2 * 60_000;
const DEFAULT_HARD_TTL_MS = 30 * 60_000;
const THREAD_ENV_CACHE_TTL_MS = 30_000;
const AVAILABLE_PROVIDER_TIMEOUT_MS = 1_800;
const UNAVAILABLE_PROVIDER_TIMEOUT_MS = 800;
const FORCE_REFRESH_TIMEOUT_MS = 6_000;
const KV_CATALOG_KEY = "catalog_cache_v1";
const MAX_WORKSPACE_BUCKETS = 24;
const MAX_SCOPE_CACHE_ENTRIES = 256;
const KV_PERSIST_DEBOUNCE_MS = 200;

const providerMetaSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  available: z.boolean(),
  supportsServiceTier: z.boolean(),
  modelCatalogScope: z.enum(["host", "workspace"]),
  fallbackReasoningLevels: z.array(catalogReasoningOptionSchema),
  fallbackServiceTiers: z.array(catalogServiceTierOptionSchema),
});

const cachedProviderRecordSchema = z.object({
  entry: catalogProviderEntrySchema,
  fetchedAtMs: z.number().nonnegative(),
});

const hostBucketSchema = z.object({
  providerList: z.array(providerMetaSchema),
  providerListFetchedAtMs: z.number().nonnegative(),
  providers: z.record(z.string(), cachedProviderRecordSchema),
});

const workspaceBucketSchema = z.object({
  providers: z.record(z.string(), cachedProviderRecordSchema),
  lastAccessedAtMs: z.number().nonnegative(),
});

const persistedCatalogSchema = z.object({
  version: z.literal(1),
  hostBuckets: z.record(z.string(), hostBucketSchema),
  workspaceBuckets: z.record(z.string(), workspaceBucketSchema),
});

type ProviderMetaEntry = z.infer<typeof providerMetaSchema>;
type CachedProviderRecord = z.infer<typeof cachedProviderRecordSchema>;
type HostBucket = z.infer<typeof hostBucketSchema>;
type WorkspaceBucket = z.infer<typeof workspaceBucketSchema>;
type PersistedCatalog = z.infer<typeof persistedCatalogSchema>;

export interface CatalogScopeQuery {
  threadId?: string | null;
  projectId?: string | null;
  environmentId?: string | null;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export interface CatalogResult {
  providers: CatalogProviderEntry[];
  fetchedAt: string;
  scopeKey: string;
  stale?: boolean;
}

export interface CatalogServiceOptions {
  softTtlMs?: number;
  hardTtlMs?: number;
  persistToKv?: boolean;
  now?: () => number;
  warnWindowMs?: number;
  retry?: Omit<RetryOptions, "callerSignal" | "disposeSignal">;
  onCatalogUpdated?: (event: { scopeKey: string; fetchedAt: string }) => void;
}

export interface CatalogService {
  getCatalog(query?: CatalogScopeQuery): Promise<CatalogResult>;
  warmFromKv(): Promise<boolean>;
  hasCachedPrimary(): boolean;
  invalidate(): void;
  dispose(): void;
}

function combineSignals(
  a?: AbortSignal,
  b?: AbortSignal,
): AbortSignal | undefined {
  if (!a) return b;
  if (!b) return a;
  if (a === b) return a;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([a, b]);
  }
  const controller = new AbortController();
  const cleanup = () => {
    a.removeEventListener("abort", onAbortA);
    b.removeEventListener("abort", onAbortB);
  };
  const onAbortA = () => {
    cleanup();
    if (!controller.signal.aborted) controller.abort(a.reason);
  };
  const onAbortB = () => {
    cleanup();
    if (!controller.signal.aborted) controller.abort(b.reason);
  };
  if (a.aborted) controller.abort(a.reason);
  else if (b.aborted) controller.abort(b.reason);
  else {
    a.addEventListener("abort", onAbortA, { once: true });
    b.addEventListener("abort", onAbortB, { once: true });
  }
  return controller.signal;
}

function setBoundedMap<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number,
): void {
  if (map.has(key)) {
    map.delete(key);
  }
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
  map.set(key, value);
}

function mapProviderReasoningFallback(
  provider: Awaited<ReturnType<BbPluginApi["sdk"]["providers"]["list"]>>[number],
): CatalogReasoningOption[] {
  if (provider.reasoningLevels && provider.reasoningLevels.length > 0) {
    return provider.reasoningLevels.map((item) => ({
      id: item.id,
      label: item.label,
      ...(item.description ? { description: item.description } : {}),
    }));
  }
  return [];
}

function mapProviderServiceTierFallback(
  provider: Awaited<ReturnType<BbPluginApi["sdk"]["providers"]["list"]>>[number],
): CatalogServiceTierOption[] {
  return (provider.serviceTiers ?? []).map((item) => ({
    id: item.id,
    label: item.label,
    ...(item.description ? { description: item.description } : {}),
  }));
}

function toProviderMeta(
  provider: Awaited<ReturnType<BbPluginApi["sdk"]["providers"]["list"]>>[number],
): ProviderMetaEntry {
  return {
    id: provider.id,
    displayName: provider.displayName,
    available: provider.available,
    supportsServiceTier: provider.capabilities.supportsServiceTier,
    modelCatalogScope:
      provider.capabilities.modelCatalogScope === "workspace"
        ? "workspace"
        : "host",
    fallbackReasoningLevels: mapProviderReasoningFallback(provider),
    fallbackServiceTiers: mapProviderServiceTierFallback(provider),
  };
}

export function computeCatalogFingerprint(
  providers: readonly CatalogProviderEntry[],
): string {
  return JSON.stringify(
    [...providers]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((p) => ({
        id: p.id,
        displayName: p.displayName,
        available: p.available,
        supportsServiceTier: p.supportsServiceTier,
        modelLoadError: p.modelLoadError,
        models: p.models.map((m) => ({
          id: m.id,
          model: m.model,
          displayName: m.displayName,
          isDefault: m.isDefault,
          defaultReasoningEffort: m.defaultReasoningEffort,
          efforts: m.supportedReasoningEfforts.map((e) => e.id),
          tiers: m.supportedServiceTiers.map((t) => t.id),
        })),
      })),
  );
}

export function createCatalogService(
  bb: BbPluginApi,
  options?: CatalogServiceOptions,
): CatalogService {
  const softTtlMs = options?.softTtlMs ?? DEFAULT_SOFT_TTL_MS;
  const hardTtlMs = Math.max(softTtlMs, options?.hardTtlMs ?? DEFAULT_HARD_TTL_MS);
  const persistToKv = options?.persistToKv ?? true;
  const now = options?.now ?? (() => Date.now());
  const retryOptions = options?.retry ?? {};
  const rateLimitedWarn = createRateLimitedWarn(
    bb.log ?? {},
    options?.warnWindowMs ?? WARN_WINDOW_MS,
    now,
  );
  const disposeController = new AbortController();
  const onCatalogUpdated = options?.onCatalogUpdated;

  const hostBuckets = new Map<string, HostBucket>();
  const workspaceBuckets = new Map<string, WorkspaceBucket>();
  const threadEnvCache = new Map<
    string,
    { environmentId: string | null; expiresAtMs: number }
  >();
  const envHostCache = new Map<string, string>();
  const inflightForeground = new Map<string, Promise<CatalogResult>>();
  const inflightBackground = new Map<string, Promise<void>>();

  let warmed = false;
  let warmPromise: Promise<boolean> | null = null;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function pruneWorkspaceBuckets(): void {
    if (workspaceBuckets.size <= MAX_WORKSPACE_BUCKETS) return;
    const entries = [...workspaceBuckets.entries()].sort(
      (a, b) => a[1].lastAccessedAtMs - b[1].lastAccessedAtMs,
    );
    const excess = workspaceBuckets.size - MAX_WORKSPACE_BUCKETS;
    for (let i = 0; i < excess; i += 1) {
      const key = entries[i]?.[0];
      if (key) workspaceBuckets.delete(key);
    }
  }

  async function flushKvPersist(): Promise<void> {
    if (!persistToKv || disposed) return;
    pruneWorkspaceBuckets();
    const payload: PersistedCatalog = {
      version: 1,
      hostBuckets: Object.fromEntries(hostBuckets.entries()),
      workspaceBuckets: Object.fromEntries(workspaceBuckets.entries()),
    };
    try {
      await bb.storage.kv.set(KV_CATALOG_KEY, payload);
    } catch {
      // Non-fatal: in-memory cache remains active even if KV write fails.
    }
  }

  function schedulePersist(): void {
    if (!persistToKv || disposed) return;
    if (persistTimer !== null) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void flushKvPersist();
    }, KV_PERSIST_DEBOUNCE_MS);
    if (typeof persistTimer.unref === "function") {
      persistTimer.unref();
    }
  }

  async function warmFromKv(): Promise<boolean> {
    if (warmed) return hostBuckets.size > 0;
    if (warmPromise) return warmPromise;
    warmPromise = (async () => {
      if (!persistToKv) {
        warmed = true;
        return false;
      }
      try {
        const raw = await bb.storage.kv.get<unknown>(KV_CATALOG_KEY);
        const parsed = persistedCatalogSchema.safeParse(raw);
        if (parsed.success) {
          for (const [key, bucket] of Object.entries(parsed.data.hostBuckets)) {
            if (!hostBuckets.has(key)) {
              hostBuckets.set(key, bucket);
            }
          }
          for (const [key, bucket] of Object.entries(
            parsed.data.workspaceBuckets,
          )) {
            if (!workspaceBuckets.has(key)) {
              workspaceBuckets.set(key, bucket);
            }
          }
          warmed = true;
          return hostBuckets.size > 0;
        }
      } catch {
        // Ignore corrupt/unreadable KV cache and start fresh.
      }
      warmed = true;
      return false;
    })().finally(() => {
      warmPromise = null;
    });
    return warmPromise;
  }

  async function resolveScope(query?: CatalogScopeQuery): Promise<{
    scopeKey: string;
    hostBucketKey: string;
    workspaceBucketKey: string;
    environmentId: string | null;
    modelsScopeArg: { environmentId: string } | { projectId: string } | {};
  }> {
    let environmentId = query?.environmentId?.trim() || null;
    const projectId = query?.projectId?.trim() || null;
    const threadId = query?.threadId?.trim() || null;

    if (!environmentId && threadId) {
      const cachedThreadEnv = threadEnvCache.get(threadId);
      if (cachedThreadEnv && cachedThreadEnv.expiresAtMs > now()) {
        environmentId = cachedThreadEnv.environmentId;
      } else {
        try {
          const thread = await retryIdempotentSdkRead(
            () =>
              bb.sdk.threads.get({
                threadId,
                ...(query?.signal ? { signal: query.signal } : {}),
              }),
            {
              ...retryOptions,
              callerSignal: query?.signal,
              disposeSignal: disposeController.signal,
            },
          );
          environmentId = thread.environmentId ?? null;
          setBoundedMap(
            threadEnvCache,
            threadId,
            {
              environmentId,
              expiresAtMs: now() + THREAD_ENV_CACHE_TTL_MS,
            },
            MAX_SCOPE_CACHE_ENTRIES,
          );
        } catch {
          // Fall back to project or default host scope if thread lookup fails.
        }
      }
    }

    let hostId: string | null = null;
    if (environmentId) {
      hostId = envHostCache.get(environmentId) ?? null;
      if (!hostId && typeof bb.sdk.environments?.get === "function") {
        try {
          const envRes = await retryIdempotentSdkRead(
            () =>
              bb.sdk.environments.get({
                environmentId,
                ...(query?.signal ? { signal: query.signal } : {}),
              }),
            {
              ...retryOptions,
              callerSignal: query?.signal,
              disposeSignal: disposeController.signal,
            },
          );
          if (envRes?.hostId) {
            hostId = envRes.hostId;
            setBoundedMap(
              envHostCache,
              environmentId,
              hostId,
              MAX_SCOPE_CACHE_ENTRIES,
            );
          }
        } catch {
          // Optional host lookup; falls back to shared primary host bucket.
        }
      }
    }

    const hostBucketKey = hostId ? `host:${hostId}` : "host:primary";

    if (environmentId) {
      const scopeKey = `env:${environmentId}`;
      return {
        scopeKey,
        hostBucketKey,
        workspaceBucketKey: scopeKey,
        environmentId,
        modelsScopeArg: { environmentId },
      };
    }
    if (projectId) {
      const scopeKey = `proj:${projectId}`;
      return {
        scopeKey,
        hostBucketKey,
        workspaceBucketKey: scopeKey,
        environmentId: null,
        modelsScopeArg: { projectId },
      };
    }
    return {
      scopeKey: "default",
      hostBucketKey,
      workspaceBucketKey: "default",
      environmentId: null,
      modelsScopeArg: {},
    };
  }

  async function fetchProviderList(
    environmentId: string | null,
    forceRefresh: boolean,
    outerSignal?: AbortSignal,
  ): Promise<ProviderMetaEntry[]> {
    const timeoutMs = forceRefresh
      ? FORCE_REFRESH_TIMEOUT_MS
      : AVAILABLE_PROVIDER_TIMEOUT_MS;
    const list = await retryIdempotentSdkRead(
      () => {
        const fetchSignal = combineSignals(
          combineSignals(outerSignal, disposeController.signal),
          AbortSignal.timeout(timeoutMs),
        );
        return bb.sdk.providers.list(
          environmentId
            ? {
                environmentId,
                ...(fetchSignal ? { signal: fetchSignal } : {}),
              }
            : fetchSignal
              ? { signal: fetchSignal }
              : undefined,
        );
      },
      {
        ...retryOptions,
        callerSignal: outerSignal,
        disposeSignal: disposeController.signal,
      },
    );
    return list.map(toProviderMeta);
  }

  async function fetchProviderEntry(
    meta: ProviderMetaEntry,
    modelsScopeArg: { environmentId: string } | { projectId: string } | {},
    forceRefresh: boolean,
    prevRecord: CachedProviderRecord | undefined,
    outerSignal?: AbortSignal,
  ): Promise<CachedProviderRecord> {
    const timeoutMs = forceRefresh
      ? FORCE_REFRESH_TIMEOUT_MS
      : meta.available
        ? AVAILABLE_PROVIDER_TIMEOUT_MS
        : UNAVAILABLE_PROVIDER_TIMEOUT_MS;
    let models: CatalogModelEntry[] = [];
    let modelLoadError: string | null = null;
    let failed = false;

    try {
      const res = await retryIdempotentSdkRead(
        () => {
          const fetchSignal = combineSignals(
            combineSignals(outerSignal, disposeController.signal),
            AbortSignal.timeout(timeoutMs),
          );
          return bb.sdk.providers.models({
            ...modelsScopeArg,
            providerId: meta.id,
            preferCached: !forceRefresh,
            ...(fetchSignal ? { signal: fetchSignal } : {}),
          });
        },
        {
          ...retryOptions,
          callerSignal: outerSignal,
          disposeSignal: disposeController.signal,
        },
      );
      models = res.models.map((m) => ({
        id: m.id,
        model: m.model,
        displayName: m.displayName,
        description: m.description,
        isDefault: m.isDefault,
        defaultReasoningEffort: m.defaultReasoningEffort || null,
        supportedReasoningEfforts: m.supportedReasoningEfforts.map((e) => ({
          id: e.reasoningEffort,
          ...(e.label ? { label: e.label } : {}),
          ...(e.description ? { description: e.description } : {}),
        })),
        supportedServiceTiers: (m.supportedServiceTiers ?? []).map((tier) => ({
          id: tier.id,
          ...(tier.label ? { label: tier.label } : {}),
          ...(tier.description ? { description: tier.description } : {}),
        })),
      }));
      if (res.modelLoadError) {
        modelLoadError = res.modelLoadError.detail
          ? `${res.modelLoadError.code}: ${res.modelLoadError.detail}`
          : res.modelLoadError.code;
        if (models.length === 0) failed = true;
      }
    } catch (err) {
      failed = true;
      modelLoadError =
        err instanceof Error ? err.message : "Failed to load models";
    }

    // Preserve previous usable models on transient probe failure so one flaky provider
    // never erases an otherwise working model list.
    const preservedModels =
      failed &&
      models.length === 0 &&
      prevRecord &&
      prevRecord.entry.models.length > 0
        ? prevRecord.entry.models
        : models;

    return {
      entry: {
        id: meta.id,
        displayName: meta.displayName,
        available: meta.available,
        supportsServiceTier: meta.supportsServiceTier,
        fallbackReasoningLevels: meta.fallbackReasoningLevels,
        fallbackServiceTiers: meta.fallbackServiceTiers,
        models: preservedModels,
        modelLoadError,
      },
      fetchedAtMs: now(),
    };
  }

  function getOrInitHostBucket(key: string): HostBucket {
    let bucket = hostBuckets.get(key);
    if (!bucket) {
      bucket = {
        providerList: [],
        providerListFetchedAtMs: 0,
        providers: {},
      };
      hostBuckets.set(key, bucket);
    }
    return bucket;
  }

  function getOrInitWorkspaceBucket(key: string): WorkspaceBucket {
    let bucket = workspaceBuckets.get(key);
    if (!bucket) {
      bucket = {
        providers: {},
        lastAccessedAtMs: now(),
      };
      workspaceBuckets.set(key, bucket);
      pruneWorkspaceBuckets();
    } else {
      bucket.lastAccessedAtMs = now();
    }
    return bucket;
  }

  function buildMergedProviders(
    hostBucket: HostBucket,
    workspaceBucket: WorkspaceBucket,
  ): {
    providers: CatalogProviderEntry[];
    oldestFetchedAtMs: number;
    newestFetchedAtMs: number;
    missingProviders: ProviderMetaEntry[];
    staleProviders: ProviderMetaEntry[];
  } {
    const currentMs = now();
    const providers: CatalogProviderEntry[] = [];
    const missingProviders: ProviderMetaEntry[] = [];
    const staleProviders: ProviderMetaEntry[] = [];
    let oldestFetchedAtMs = Number.POSITIVE_INFINITY;
    let newestFetchedAtMs = 0;

    for (const meta of hostBucket.providerList) {
      const record =
        meta.modelCatalogScope === "workspace"
          ? workspaceBucket.providers[meta.id]
          : hostBucket.providers[meta.id];

      if (!record) {
        missingProviders.push(meta);
        continue;
      }

      providers.push({
        ...record.entry,
        displayName: meta.displayName,
        available: meta.available,
        supportsServiceTier: meta.supportsServiceTier,
        fallbackReasoningLevels: meta.fallbackReasoningLevels,
        fallbackServiceTiers: meta.fallbackServiceTiers,
      });

      oldestFetchedAtMs = Math.min(oldestFetchedAtMs, record.fetchedAtMs);
      newestFetchedAtMs = Math.max(newestFetchedAtMs, record.fetchedAtMs);

      if (currentMs - record.fetchedAtMs > softTtlMs) {
        staleProviders.push(meta);
      }
    }

    return {
      providers,
      oldestFetchedAtMs: Number.isFinite(oldestFetchedAtMs)
        ? oldestFetchedAtMs
        : 0,
      newestFetchedAtMs,
      missingProviders,
      staleProviders,
    };
  }

  async function refreshProvidersIntoBuckets(input: {
    hostBucket: HostBucket;
    workspaceBucket: WorkspaceBucket;
    metas: readonly ProviderMetaEntry[];
    modelsScopeArg: { environmentId: string } | { projectId: string } | {};
    forceRefresh: boolean;
    signal?: AbortSignal;
  }): Promise<void> {
    if (input.metas.length === 0) return;

    const settled = await allSettledWithConcurrency(
      input.metas,
      DEFAULT_CATALOG_CONCURRENCY,
      async (meta) => {
        const prev =
          meta.modelCatalogScope === "workspace"
            ? input.workspaceBucket.providers[meta.id]
            : input.hostBucket.providers[meta.id];
        const nextRecord = await fetchProviderEntry(
          meta,
          meta.modelCatalogScope === "workspace" ? input.modelsScopeArg : {},
          input.forceRefresh,
          prev,
          input.signal,
        );
        return { meta, nextRecord };
      },
    );

    let changed = false;
    for (let idx = 0; idx < settled.length; idx += 1) {
      const res = settled[idx];
      if (res?.status === "fulfilled") {
        const { meta, nextRecord } = res.value;
        if (meta.modelCatalogScope === "workspace") {
          input.workspaceBucket.providers[meta.id] = nextRecord;
          input.workspaceBucket.lastAccessedAtMs = now();
        } else {
          input.hostBucket.providers[meta.id] = nextRecord;
        }
        changed = true;
      }
    }

    if (changed) {
      schedulePersist();
    }
  }

  function triggerBackgroundRevalidation(input: {
    scopeKey: string;
    hostBucketKey: string;
    workspaceBucketKey: string;
    environmentId: string | null;
    modelsScopeArg: { environmentId: string } | { projectId: string } | {};
    baselineFingerprint: string;
  }): void {
    const bgKey = `${input.hostBucketKey}|${input.workspaceBucketKey}`;
    if (inflightBackground.has(bgKey) || disposed) return;

    const task = (async () => {
      try {
        const hostBucket = getOrInitHostBucket(input.hostBucketKey);
        const workspaceBucket = getOrInitWorkspaceBucket(
          input.workspaceBucketKey,
        );
        const currentMs = now();

        if (
          hostBucket.providerList.length === 0 ||
          currentMs - hostBucket.providerListFetchedAtMs > softTtlMs
        ) {
          try {
            const nextList = await fetchProviderList(
              input.environmentId,
              false,
            );
            hostBucket.providerList = nextList;
            hostBucket.providerListFetchedAtMs = now();
          } catch {
            // Keep existing providerList if list probe fails in background.
          }
        }

        const mergedBefore = buildMergedProviders(hostBucket, workspaceBucket);
        const targets = [
          ...mergedBefore.missingProviders,
          ...mergedBefore.staleProviders,
        ];
        if (targets.length === 0) return;

        await refreshProvidersIntoBuckets({
          hostBucket,
          workspaceBucket,
          metas: targets,
          modelsScopeArg: input.modelsScopeArg,
          forceRefresh: false,
        });

        const mergedAfter = buildMergedProviders(hostBucket, workspaceBucket);
        const nextFingerprint = computeCatalogFingerprint(
          mergedAfter.providers,
        );
        if (nextFingerprint !== input.baselineFingerprint) {
          const fetchedAt = new Date(
            mergedAfter.newestFetchedAtMs || now(),
          ).toISOString();
          onCatalogUpdated?.({
            scopeKey: input.scopeKey,
            fetchedAt,
          });
        }
      } catch {
        // Background SWR must never throw unhandled rejections.
      }
    })().finally(() => {
      if (inflightBackground.get(bgKey) === task) {
        inflightBackground.delete(bgKey);
      }
    });

    inflightBackground.set(bgKey, task);
  }

  function buildFallbackCatalogResult(
    hostBucket: HostBucket,
    workspaceBucket: WorkspaceBucket,
    scopeKey: string,
  ): CatalogResult {
    if (hostBucket.providerList.length === 0) {
      return {
        providers: [],
        fetchedAt: new Date(now()).toISOString(),
        scopeKey,
        stale: true,
      };
    }
    const merged = buildMergedProviders(hostBucket, workspaceBucket);
    return {
      providers: merged.providers,
      fetchedAt: new Date(merged.newestFetchedAtMs || now()).toISOString(),
      scopeKey,
      stale: true,
    };
  }

  async function resolveCatalogForeground(
    query?: CatalogScopeQuery,
  ): Promise<CatalogResult> {
    await warmFromKv();

    const forceRefresh = Boolean(query?.forceRefresh);
    const {
      scopeKey,
      hostBucketKey,
      workspaceBucketKey,
      environmentId,
      modelsScopeArg,
    } = await resolveScope(query);

    const hostBucketSnapshot = getOrInitHostBucket(hostBucketKey);
    const workspaceBucketSnapshot = getOrInitWorkspaceBucket(workspaceBucketKey);
    if (disposed || disposeController.signal.aborted || query?.signal?.aborted) {
      bb.log?.debug?.("catalog read skipped due to aborted/disposed context");
      return buildFallbackCatalogResult(
        hostBucketSnapshot,
        workspaceBucketSnapshot,
        scopeKey,
      );
    }

    const fgKey = `${forceRefresh ? "force:" : ""}${hostBucketKey}|${workspaceBucketKey}`;
    const pending = inflightForeground.get(fgKey);
    if (pending) {
      try {
        return await raceWithSignal(pending, query?.signal);
      } catch (error) {
        if (
          isCallerDisconnectOrAbortError(error, query?.signal) ||
          disposed ||
          disposeController.signal.aborted
        ) {
          bb.log?.debug?.(
            `catalog read aborted/disconnected while waiting: ${String(error)}`,
          );
          return buildFallbackCatalogResult(
            hostBucketSnapshot,
            workspaceBucketSnapshot,
            scopeKey,
          );
        }
        throw error;
      }
    }

    const run = (async (): Promise<CatalogResult> => {
      const hostBucket = getOrInitHostBucket(hostBucketKey);
      const workspaceBucket = getOrInitWorkspaceBucket(workspaceBucketKey);
      const currentMs = now();

      // Ensure we know the provider list (only block if empty or forceRefresh).
      if (forceRefresh || hostBucket.providerList.length === 0) {
        try {
          const list = await fetchProviderList(
            environmentId,
            forceRefresh,
            disposeController.signal,
          );
          hostBucket.providerList = list;
          hostBucket.providerListFetchedAtMs = now();
          schedulePersist();
        } catch (error) {
          if (
            isCallerDisconnectOrAbortError(error) ||
            disposed ||
            disposeController.signal.aborted
          ) {
            bb.log?.debug?.(
              `provider list fetch aborted/disconnected: ${String(error)}`,
            );
            return buildFallbackCatalogResult(
              hostBucket,
              workspaceBucket,
              scopeKey,
            );
          }
          if (isTransientLoopbackError(error)) {
            rateLimitedWarn.warn(
              `provider-list:${errorSignature(error)}`,
              `provider list fetch failed transiently; serving cached/empty catalog: ${String(error)}`,
            );
            return buildFallbackCatalogResult(
              hostBucket,
              workspaceBucket,
              scopeKey,
            );
          }
          throw error;
        }
      }

      const preMerged = buildMergedProviders(hostBucket, workspaceBucket);
      const hasAnyCached = preMerged.providers.length > 0;
      const listStale =
        currentMs - hostBucket.providerListFetchedAtMs > softTtlMs;

      if (forceRefresh) {
        await refreshProvidersIntoBuckets({
          hostBucket,
          workspaceBucket,
          metas: hostBucket.providerList,
          modelsScopeArg,
          forceRefresh: true,
          signal: disposeController.signal,
        });
        const finalMerged = buildMergedProviders(hostBucket, workspaceBucket);
        return {
          providers: finalMerged.providers,
          fetchedAt: new Date(
            finalMerged.newestFetchedAtMs || now(),
          ).toISOString(),
          scopeKey,
          stale: false,
        };
      }

      // If any providers are missing (e.g. cold start, or brand-new workspace scope needing
      // only its workspace-scoped providers), fetch ONLY those missing providers now!
      if (preMerged.missingProviders.length > 0) {
        await refreshProvidersIntoBuckets({
          hostBucket,
          workspaceBucket,
          metas: preMerged.missingProviders,
          modelsScopeArg,
          forceRefresh: false,
          signal: disposeController.signal,
        });
      }

      const readyMerged = buildMergedProviders(hostBucket, workspaceBucket);
      const isStale =
        listStale ||
        readyMerged.staleProviders.length > 0 ||
        (hasAnyCached &&
          readyMerged.oldestFetchedAtMs > 0 &&
          currentMs - readyMerged.oldestFetchedAtMs > hardTtlMs);

      if (isStale) {
        triggerBackgroundRevalidation({
          scopeKey,
          hostBucketKey,
          workspaceBucketKey,
          environmentId,
          modelsScopeArg,
          baselineFingerprint: computeCatalogFingerprint(readyMerged.providers),
        });
      }

      return {
        providers: readyMerged.providers,
        fetchedAt: new Date(
          readyMerged.newestFetchedAtMs || now(),
        ).toISOString(),
        scopeKey,
        stale: isStale,
      };
    })().finally(() => {
      if (inflightForeground.get(fgKey) === run) {
        inflightForeground.delete(fgKey);
      }
    });

    inflightForeground.set(fgKey, run);
    try {
      return await raceWithSignal(run, query?.signal);
    } catch (error) {
      if (
        isCallerDisconnectOrAbortError(error, query?.signal) ||
        disposed ||
        disposeController.signal.aborted
      ) {
        bb.log?.debug?.(
          `catalog read aborted/disconnected: ${String(error)}`,
        );
        return buildFallbackCatalogResult(
          hostBucketSnapshot,
          workspaceBucketSnapshot,
          scopeKey,
        );
      }
      throw error;
    }
  }

  return {
    getCatalog: resolveCatalogForeground,

    warmFromKv,

    hasCachedPrimary() {
      const primary = hostBuckets.get("host:primary");
      return Boolean(primary && Object.keys(primary.providers).length > 0);
    },

    invalidate() {
      hostBuckets.clear();
      workspaceBuckets.clear();
      threadEnvCache.clear();
      envHostCache.clear();
      if (persistToKv && !disposed) {
        void bb.storage.kv.delete(KV_CATALOG_KEY).catch(() => undefined);
      }
    },

    dispose() {
      disposed = true;
      disposeController.abort(makeAbortError("catalog service disposed"));
      if (persistTimer !== null) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
    },
  };
}
