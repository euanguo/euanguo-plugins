import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type {
  CatalogModelEntry,
  CatalogProviderEntry,
  CatalogReasoningOption,
  CatalogServiceTierOption,
} from "../lib/target-spec.ts";

const CACHE_TTL_MS = 45_000;

interface CachedCatalog {
  providers: CatalogProviderEntry[];
  fetchedAt: string;
  expiresAt: number;
  scopeKey: string;
}

export interface CatalogScopeQuery {
  threadId?: string | null;
  projectId?: string | null;
  environmentId?: string | null;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export interface CatalogService {
  getCatalog(query?: CatalogScopeQuery): Promise<{
    providers: CatalogProviderEntry[];
    fetchedAt: string;
    scopeKey: string;
  }>;
  invalidate(): void;
}

function combineSignals(
  a?: AbortSignal,
  b?: AbortSignal,
): AbortSignal | undefined {
  if (!a) return b;
  if (!b) return a;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([a, b]);
  }
  const controller = new AbortController();
  const abortFrom = (source: AbortSignal) => {
    if (!controller.signal.aborted) {
      controller.abort(source.reason);
    }
  };
  if (a.aborted) abortFrom(a);
  else a.addEventListener("abort", () => abortFrom(a), { once: true });
  if (b.aborted) abortFrom(b);
  else b.addEventListener("abort", () => abortFrom(b), { once: true });
  return controller.signal;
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

export function createCatalogService(bb: BbPluginApi): CatalogService {
  const cache = new Map<string, CachedCatalog>();
  const inflight = new Map<string, Promise<CachedCatalog>>();

  async function resolveScope(query?: CatalogScopeQuery): Promise<{
    scopeKey: string;
    environmentId: string | null;
    modelsScopeArg: { environmentId: string } | { projectId: string } | {};
  }> {
    let environmentId = query?.environmentId?.trim() || null;
    const projectId = query?.projectId?.trim() || null;

    if (!environmentId && query?.threadId?.trim()) {
      try {
        const thread = await bb.sdk.threads.get({
          threadId: query.threadId.trim(),
          ...(query.signal ? { signal: query.signal } : {}),
        });
        if (thread.environmentId) {
          environmentId = thread.environmentId;
        }
      } catch {
        // Fall back to project or default host scope if thread lookup fails.
      }
    }

    if (environmentId) {
      return {
        scopeKey: `env:${environmentId}`,
        environmentId,
        modelsScopeArg: { environmentId },
      };
    }
    if (projectId) {
      return {
        scopeKey: `proj:${projectId}`,
        environmentId: null,
        modelsScopeArg: { projectId },
      };
    }
    return {
      scopeKey: "default",
      environmentId: null,
      modelsScopeArg: {},
    };
  }

  async function fetchUncached(
    scopeKey: string,
    environmentId: string | null,
    modelsScopeArg: { environmentId: string } | { projectId: string } | {},
    forceRefresh: boolean,
    outerSignal?: AbortSignal,
  ): Promise<CachedCatalog> {
    const fetchSignal = combineSignals(
      outerSignal,
      AbortSignal.timeout(forceRefresh ? 6_000 : 1_800),
    );

    const providerList = await bb.sdk.providers.list(
      environmentId
        ? {
            environmentId,
            ...(fetchSignal ? { signal: fetchSignal } : {}),
          }
        : fetchSignal
          ? { signal: fetchSignal }
          : undefined,
    );

    const settled = await Promise.allSettled(
      providerList.map(async (provider): Promise<CatalogProviderEntry> => {
        const fallbackReasoningLevels = mapProviderReasoningFallback(provider);
        const fallbackServiceTiers = mapProviderServiceTierFallback(provider);
        let models: CatalogModelEntry[] = [];
        let modelLoadError: string | null = null;

        try {
          const res = await bb.sdk.providers.models({
            ...modelsScopeArg,
            providerId: provider.id,
            preferCached: !forceRefresh,
            ...(fetchSignal ? { signal: fetchSignal } : {}),
          });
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
            supportedServiceTiers: (m.supportedServiceTiers ?? []).map(
              (tier) => ({
                id: tier.id,
                ...(tier.label ? { label: tier.label } : {}),
                ...(tier.description ? { description: tier.description } : {}),
              }),
            ),
          }));
          if (res.modelLoadError) {
            modelLoadError = res.modelLoadError.detail
              ? `${res.modelLoadError.code}: ${res.modelLoadError.detail}`
              : res.modelLoadError.code;
          }
        } catch (err) {
          modelLoadError =
            err instanceof Error ? err.message : "Failed to load models";
        }

        return {
          id: provider.id,
          displayName: provider.displayName,
          available: provider.available,
          supportsServiceTier: provider.capabilities.supportsServiceTier,
          fallbackReasoningLevels,
          fallbackServiceTiers,
          models,
          modelLoadError,
        };
      }),
    );

    const providers: CatalogProviderEntry[] = settled.map((entry, idx) => {
      if (entry.status === "fulfilled") return entry.value;
      const fallbackProvider = providerList[idx]!;
      return {
        id: fallbackProvider.id,
        displayName: fallbackProvider.displayName,
        available: fallbackProvider.available,
        supportsServiceTier: fallbackProvider.capabilities.supportsServiceTier,
        fallbackReasoningLevels: mapProviderReasoningFallback(fallbackProvider),
        fallbackServiceTiers: mapProviderServiceTierFallback(fallbackProvider),
        models: [],
        modelLoadError:
          entry.reason instanceof Error
            ? entry.reason.message
            : "Model probe failed",
      };
    });

    const record: CachedCatalog = {
      providers,
      fetchedAt: new Date().toISOString(),
      expiresAt: Date.now() + CACHE_TTL_MS,
      scopeKey,
    };
    cache.set(scopeKey, record);
    return record;
  }

  return {
    async getCatalog(query) {
      const { scopeKey, environmentId, modelsScopeArg } =
        await resolveScope(query);
      const cached = cache.get(scopeKey);
      if (!query?.forceRefresh && cached && cached.expiresAt > Date.now()) {
        return {
          providers: cached.providers,
          fetchedAt: cached.fetchedAt,
          scopeKey: cached.scopeKey,
        };
      }

      if (!query?.forceRefresh) {
        const pending = inflight.get(scopeKey);
        if (pending) {
          const result = await pending;
          return {
            providers: result.providers,
            fetchedAt: result.fetchedAt,
            scopeKey: result.scopeKey,
          };
        }
      }

      const promise = fetchUncached(
        scopeKey,
        environmentId,
        modelsScopeArg,
        Boolean(query?.forceRefresh),
        query?.signal,
      ).finally(() => {
        if (inflight.get(scopeKey) === promise) {
          inflight.delete(scopeKey);
        }
      });
      inflight.set(scopeKey, promise);

      const result = await promise;
      return {
        providers: result.providers,
        fetchedAt: result.fetchedAt,
        scopeKey: result.scopeKey,
      };
    },

    invalidate() {
      cache.clear();
    },
  };
}
