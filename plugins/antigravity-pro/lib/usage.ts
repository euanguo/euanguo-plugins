import {
  createRateLimitedWarn,
  isBenignDisconnectOrAbortError,
  isExpectedDisconnectOrAbortError,
  isTransientLoopbackError,
  raceWithCallerSignal,
  retryIdempotentSdkRead,
} from "./rpc-errors.ts";
import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
export {
  formatBucketWindowLabel,
  normalizeAntigravityUsageOutput,
  readAntigravityProviderUsage,
} from "./usage-probe.ts";

const USAGE_CACHE_TTL_MS = 60_000;
const PROVIDER_ID = "antigravity-pro";
const PLUGIN_ID = "antigravity-pro";

const baseUsageFields = {
  accountEmail: z.string().nullable(),
  planLabel: z.string().nullable(),
};

const windowKindSchema = z.enum(["five-hour", "daily", "weekly", "custom"]);

const usageResourceWindowSchema = z.object({
  kind: windowKindSchema.default("custom"),
  id: z.string().min(1),
  label: z.string().min(1),
  usedPercent: z.number().nonnegative(),
  resetsAt: z.string().nullable(),
  model: z.string().nullable(),
  cost: z
    .object({
      usedUsdCents: z.number().nonnegative(),
      limitUsdCents: z.number().positive(),
    })
    .nullable(),
});

const usageStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), ...baseUsageFields, windows: z.array(usageResourceWindowSchema) }),
  z.object({ status: z.literal("not_installed"), ...baseUsageFields }),
  z.object({ status: z.literal("unauthenticated"), ...baseUsageFields }),
  z.object({ status: z.literal("expired"), ...baseUsageFields }),
  z.object({ status: z.literal("error"), ...baseUsageFields, message: z.string() }),
]);

const accountKeySchema = z.string().min(1).nullable().default(null);

const usageResourceSchema = z.object({
  accountKey: accountKeySchema,
  id: z.string().min(1),
  providerId: z.string().min(1),
  label: z.string().min(1),
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("shared") }),
    z.object({ kind: z.literal("host"), hostId: z.string().min(1), hostName: z.string().min(1) }),
  ]),
});

const listResourcesOutputSchema = z.object({
  label: z.string().min(1).optional(),
  resources: z.array(usageResourceSchema),
});

const getResourceOutputSchema = z.object({
  accountKey: accountKeySchema,
  observedAt: z.number().int().nonnegative().nullable(),
  usage: usageStateSchema,
});

const LIST_RESOURCES_METHOD = "provider-usage.v1.listResources";
const GET_RESOURCE_METHOD = "provider-usage.v1.getResource";

const providerUsageSourceContract = defineRpcContract({
  [LIST_RESOURCES_METHOD]: {
    input: z.object({}),
    output: listResourcesOutputSchema,
    experimental_description: "Host-local usage inventory owned by the antigravity-pro provider plugin.",
  },
  [GET_RESOURCE_METHOD]: {
    input: z.object({
      resourceId: z.string().min(1),
      refresh: z.boolean(),
    }),
    output: getResourceOutputSchema,
    experimental_description: "Returns actual usage for one listed antigravity-pro host resource.",
  },
});

const resourceIdTupleSchema = z.tuple([z.string().min(1), z.string().min(1)]);

function parseResourceId(resourceId: string): readonly [string, string] {
  let decoded: unknown;
  try {
    decoded = JSON.parse(resourceId);
  } catch {
    throw new experimental_PluginRpcRefusal({
      code: "invalid",
      message: "Invalid usage resource identifier.",
    });
  }
  const parsed = resourceIdTupleSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new experimental_PluginRpcRefusal({
      code: "invalid",
      message: "Invalid usage resource identifier.",
    });
  }
  return parsed.data;
}

export interface AntigravityUsageSourceOptions {
  /** Optional host-side non-secret auth metadata reader to auto-invalidate usage cache on login switches. */
  readHostAuthStamp?: (hostId: string) => Promise<string | null>;
  /** Optional retry backoff override for deterministic unit tests. */
  retryDelaysMs?: readonly number[];
}

export function registerAntigravityUsageSource(
  bb: BbPluginApi,
  options?: AntigravityUsageSourceOptions,
): { clearCache(hostId?: string): void; cachedResourceCount(): number } {
  if (!bb.rpc || !bb.sdk) return { clearCache() {}, cachedResourceCount: () => 0 };

  type CachedObservation = z.infer<typeof getResourceOutputSchema>;
  type KnownResource = z.infer<typeof usageResourceSchema>;
  interface ResourceCacheEntry {
    observation: CachedObservation;
    authStamp: string | null;
    lastFreshGeneration: number;
  }
  const cache = new Map<string, ResourceCacheEntry>();
  const knownResources = new Map<string, KnownResource>();
  const inflight = new Map<
    string,
    {
      refresh: boolean;
      generation: number;
      authStamp: string | null;
      phase: "probing" | "fetching";
      promise: Promise<CachedObservation>;
    }
  >();
  let globalGeneration = 0;
  const hostGenerations = new Map<string, number>();
  let disposed = false;
  const disposeController = new AbortController();

  const generationForHost = (hostId: string): number => globalGeneration + (hostGenerations.get(hostId) ?? 0);

  const readAuthStamp = async (hostId: string): Promise<string | null> => {
    if (!options?.readHostAuthStamp) return null;
    try {
      const value = await options.readHostAuthStamp(hostId);
      return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
    } catch {
      return null;
    }
  };

  const evictResource = (resourceId: string): void => {
    cache.delete(resourceId);
    knownResources.delete(resourceId);
  };

  type HostLookupResult =
    | { kind: "connected" }
    | { kind: "disconnected" }
    | { kind: "not_found" }
    | { kind: "error" };

  const lookupHost = async (hostId: string): Promise<HostLookupResult> => {
    try {
      const host = await retryIdempotentSdkRead(
        () => bb.sdk.hosts.get({ hostId }),
        {
          disposeSignal: disposeController.signal,
          delaysMs: options?.retryDelaysMs,
        },
      );
      return host.status === "disconnected" ? { kind: "disconnected" } : { kind: "connected" };
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 404) {
        return { kind: "not_found" };
      }
      return { kind: "error" };
    }
  };

  const loadResource = async (
    resourceId: string,
    hostId: string,
    providerId: string,
    refresh: boolean,
    expectedGeneration: number,
    observedAuthStamp: string | null,
    hostState: HostLookupResult,
  ): Promise<CachedObservation> => {
    const entry = cache.get(resourceId);
    const previous = entry?.observation;
    const unavailable = (message: string): CachedObservation =>
      getResourceOutputSchema.parse({
        accountKey: previous?.accountKey ?? null,
        observedAt: previous?.observedAt ?? null,
        usage: {
          status: "error",
          accountEmail: null,
          planLabel: null,
          message,
        },
      });

    if (hostState.kind === "not_found") {
      evictResource(resourceId);
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: "Usage resource no longer exists.",
      });
    }
    if (hostState.kind === "disconnected") return unavailable("Machine is disconnected.");
    if (hostState.kind === "error") return unavailable("Usage could not be collected from this machine.");

    let providers;
    try {
      providers = await retryIdempotentSdkRead(
        () => bb.sdk.providers.list({ hostId, capability: "usage" }),
        {
          disposeSignal: disposeController.signal,
          delaysMs: options?.retryDelaysMs,
        },
      );
    } catch {
      return unavailable("Usage could not be collected from this machine.");
    }
    if (!providers.some((p) => p.id === providerId && p.pluginId === (bb.pluginId ?? PLUGIN_ID) && p.id === PROVIDER_ID)) {
      evictResource(resourceId);
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: "Usage resource no longer exists.",
      });
    }

    const needsGenerationRefresh = expectedGeneration > 0 && (entry?.lastFreshGeneration ?? 0) < expectedGeneration;
    const previousAuthStamp = entry?.authStamp ?? null;
    const authStampChanged = observedAuthStamp !== null && observedAuthStamp !== previousAuthStamp;
    if (
      !refresh &&
      !needsGenerationRefresh &&
      !authStampChanged &&
      previous?.usage.status === "ok" &&
      previous.observedAt !== null &&
      Date.now() - previous.observedAt < USAGE_CACHE_TTL_MS
    ) {
      return previous;
    }

    try {
      const limits = await bb.sdk.system.usageLimits({
        hostId,
        providerId,
        refresh: refresh || needsGenerationRefresh || authStampChanged,
      });
      const rawUsage = limits[providerId];
      if (!rawUsage) {
        throw new Error("Provider returned no usage information.");
      }
      const rawRecord = rawUsage as Record<string, unknown>;
      const result = getResourceOutputSchema.parse({
        accountKey: null,
        observedAt: rawUsage.status === "ok" ? Date.now() : previous?.observedAt ?? null,
        usage: {
          ...rawUsage,
          accountEmail: typeof rawRecord.accountEmail === "string" ? rawRecord.accountEmail : null,
          planLabel: typeof rawRecord.planLabel === "string" ? rawRecord.planLabel : null,
          ...(rawUsage.status === "ok"
            ? {
                windows: rawUsage.windows.map((win, index) => ({
                  ...win,
                  id: `${index}:${win.label}`,
                  cost: win.cost ?? null,
                })),
              }
            : {}),
        },
      });
      const postFetchAuthStamp = observedAuthStamp !== null ? await readAuthStamp(hostId) : null;
      const stampMovedMidFetch =
        postFetchAuthStamp !== null && observedAuthStamp !== null && postFetchAuthStamp !== observedAuthStamp;
      if (!disposed && generationForHost(hostId) === expectedGeneration && !stampMovedMidFetch) {
        cache.set(resourceId, {
          observation: result,
          authStamp: observedAuthStamp ?? entry?.authStamp ?? null,
          lastFreshGeneration: rawUsage.status === "ok" ? expectedGeneration : entry?.lastFreshGeneration ?? 0,
        });
      }
      return result;
    } catch {
      return unavailable("Usage could not be collected from this machine.");
    }
  };

  const USAGE_MAX_COLLECT_ATTEMPTS = 3;
  const warnTransient = createRateLimitedWarn(60_000, 200);

  const handleCallerDisconnect = (
    resourceId: string,
    allowCacheFallback = true,
  ): CachedObservation => {
    if (allowCacheFallback) {
      const cached = cache.get(resourceId)?.observation;
      if (cached) return cached;
    }
    throw new experimental_PluginRpcRefusal({
      code: "conflict",
      message: "Usage request cancelled or temporarily unreachable.",
    });
  };

  const collectResource = async (
    resourceId: string,
    refresh: boolean,
    callerSignal?: AbortSignal,
    attempt = 0,
    allowCacheFallback = true,
  ): Promise<CachedObservation> => {
    if (disposed) {
      throw new experimental_PluginRpcRefusal({
        code: "conflict",
        message: "Usage source is disposed.",
      });
    }
    const [hostId, providerId] = parseResourceId(resourceId);
    if (callerSignal?.aborted) {
      return handleCallerDisconnect(resourceId, allowCacheFallback);
    }

    const currentGeneration = generationForHost(hostId);
    const existing = inflight.get(resourceId);
    if (existing) {
      let stampChanged = false;
      if (existing.phase === "fetching" && existing.authStamp !== null) {
        const observedStamp = await readAuthStamp(hostId);
        stampChanged = observedStamp !== null && observedStamp !== existing.authStamp;
        if (disposed) {
          throw new experimental_PluginRpcRefusal({
            code: "conflict",
            message: "Usage source is disposed.",
          });
        }
        if (callerSignal?.aborted) {
          return handleCallerDisconnect(resourceId, allowCacheFallback && !stampChanged);
        }
      }
      if (existing.generation === currentGeneration && !stampChanged && (!refresh || existing.refresh)) {
        try {
          return await raceWithCallerSignal(existing.promise, callerSignal);
        } catch (error) {
          if (isBenignDisconnectOrAbortError(error, callerSignal)) {
            return handleCallerDisconnect(resourceId, allowCacheFallback);
          }
          throw error;
        }
      }
      const nextAllowCacheFallback = allowCacheFallback && !stampChanged;
      await raceWithCallerSignal(existing.promise, callerSignal).catch(() => {});
      if (callerSignal?.aborted) {
        return handleCallerDisconnect(resourceId, nextAllowCacheFallback);
      }
      if (attempt >= USAGE_MAX_COLLECT_ATTEMPTS) {
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: "Usage resource state changed concurrently.",
        });
      }
      return collectResource(resourceId, refresh, callerSignal, attempt + 1, nextAllowCacheFallback);
    }

    // Keep lookupHost and readAuthStamp inside the single-flight lock so concurrent requests coalesce completely.
    const entry: {
      refresh: boolean;
      generation: number;
      authStamp: string | null;
      phase: "probing" | "fetching";
      promise: Promise<CachedObservation>;
    } = {
      refresh,
      generation: currentGeneration,
      authStamp: null,
      phase: "probing",
      promise: Promise.resolve(null as unknown as CachedObservation),
    };
    const promise = (async () => {
      const hostState = await lookupHost(hostId);
      if (disposed) {
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: "Usage source is disposed.",
        });
      }
      const currentAuthStamp = hostState.kind === "connected" ? await readAuthStamp(hostId) : null;
      if (disposed) {
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: "Usage source is disposed.",
        });
      }
      entry.authStamp = currentAuthStamp;
      entry.phase = "fetching";
      return loadResource(
        resourceId,
        hostId,
        providerId,
        refresh,
        currentGeneration,
        currentAuthStamp,
        hostState,
      );
    })().finally(() => {
      if (inflight.get(resourceId)?.promise === promise) inflight.delete(resourceId);
    });
    entry.promise = promise;
    // Prevent unhandled rejections if every caller detaches on abort before a refusal/error settles.
    promise.catch(() => {});
    inflight.set(resourceId, entry);

    try {
      return await raceWithCallerSignal(promise, callerSignal);
    } catch (error) {
      if (isBenignDisconnectOrAbortError(error, callerSignal)) {
        return handleCallerDisconnect(resourceId, allowCacheFallback);
      }
      throw error;
    }
  };

  bb.rpc.register(
    providerUsageSourceContract,
    {
      async [LIST_RESOURCES_METHOD](_input, context) {
        const callerSignal = context?.experimental_signal;
        if (disposed) {
          throw new experimental_PluginRpcRefusal({
            code: "conflict",
            message: "Usage source is disposed.",
          });
        }
        let hosts;
        try {
          hosts = await retryIdempotentSdkRead(
            () => bb.sdk.hosts.list(),
            {
              callerSignal,
              disposeSignal: disposeController.signal,
              delaysMs: options?.retryDelaysMs,
            },
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (
            isExpectedDisconnectOrAbortError(error, callerSignal) ||
            isExpectedDisconnectOrAbortError(error, disposeController.signal)
          ) {
            bb.log?.debug?.(`listResources degraded: ${message}`);
            return {
              resources: [...knownResources.values()].map((item) => ({
                ...item,
                accountKey: cache.get(item.id)?.observation.accountKey ?? item.accountKey,
              })),
            };
          }
          if (isTransientLoopbackError(error)) {
            warnTransient("usage:list-resources", () => {
              bb.log?.warn?.(`listResources transient loopback retries exhausted: ${message}`);
            });
            return {
              resources: [...knownResources.values()].map((item) => ({
                ...item,
                accountKey: cache.get(item.id)?.observation.accountKey ?? item.accountKey,
              })),
            };
          }
          throw error;
        }

        const hostResults = await Promise.allSettled(
          hosts.map(async (host) => {
            const providers = await retryIdempotentSdkRead(
              () => bb.sdk.providers.list({ hostId: host.id, capability: "usage" }),
              {
                callerSignal,
                disposeSignal: disposeController.signal,
                delaysMs: options?.retryDelaysMs,
              },
            );
            return providers
              .filter((p) => p.pluginId === (bb.pluginId ?? PLUGIN_ID) && p.id === PROVIDER_ID)
              .map((p) => {
                const id = JSON.stringify([host.id, p.id]);
                return {
                  id,
                  accountKey: cache.get(id)?.observation.accountKey ?? null,
                  providerId: p.id,
                  label: p.displayName,
                  scope: {
                    kind: "host" as const,
                    hostId: host.id,
                    hostName: host.name,
                  },
                };
              });
          }),
        );

        const resources: KnownResource[] = [];
        const failedHostIds = new Set<string>();
        hostResults.forEach((result, index) => {
          if (result.status === "fulfilled") {
            resources.push(...result.value);
          } else {
            failedHostIds.add(hosts[index].id);
          }
        });

        for (const item of resources) {
          knownResources.set(item.id, item);
        }

        const validIds = new Set(resources.map((r) => r.id));
        for (const cachedId of [...new Set([...cache.keys(), ...knownResources.keys()])]) {
          if (validIds.has(cachedId)) continue;
          try {
            const [cachedHostId] = resourceIdTupleSchema.parse(JSON.parse(cachedId));
            if (failedHostIds.has(cachedHostId)) continue;
          } catch {
            // Fall through and evict malformed cache keys.
          }
          evictResource(cachedId);
        }
        return { resources };
      },
      [GET_RESOURCE_METHOD]: ({ resourceId, refresh }, context) =>
        collectResource(resourceId, refresh, context?.experimental_signal),
    },
    {
      experimental_discoverable: true,
      experimental_description: "Host-local usage owned by the antigravity-pro provider plugin. Inventory reads metadata only. Independent of display plugins.",
    },
  );

  bb.onDispose?.(() => {
    disposed = true;
    if (!disposeController.signal.aborted) {
      disposeController.abort();
    }
    cache.clear();
    knownResources.clear();
    inflight.clear();
    hostGenerations.clear();
  });

  return {
    cachedResourceCount: () => cache.size,
    clearCache(hostId?: string) {
      if (disposed) return;
      if (!hostId) {
        globalGeneration += 1;
        cache.clear();
        return;
      }
      hostGenerations.set(hostId, (hostGenerations.get(hostId) ?? 0) + 1);
      for (const cachedId of [...cache.keys()]) {
        try {
          const [cachedHostId] = resourceIdTupleSchema.parse(JSON.parse(cachedId));
          if (cachedHostId === hostId) evictResource(cachedId);
        } catch {
          // Ignore malformed keys here.
        }
      }
    },
  };
}
