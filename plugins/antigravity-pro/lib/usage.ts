import { sanitizeSubprocessEnv } from "./runtime-primitives.ts";
import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";
import type { ProviderUsageResult } from "@get-bb/plugin-sdk/provider-bridge";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { resolveAntigravityCommand, resolveAntigravityProfileArgs } from "./cli.ts";

const USAGE_TIMEOUT_MS = 15_000;
const USAGE_CACHE_TTL_MS = 60_000;
const PROVIDER_ID = "antigravity-pro";
const PLUGIN_ID = "antigravity-pro";

const agyBucketSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  window: z.string().min(1).optional(),
  remaining_fraction: z.number().min(0).max(1).optional(),
  remaining_amount: z.union([z.number(), z.string()]).optional(),
  reset_time: z.string().min(1).optional(),
  disabled: z.boolean().optional(),
  period: z.string().min(1).optional(),
}).passthrough();

const agyGroupSchema = z.object({
  name: z.string().min(1),
  buckets: z.array(agyBucketSchema),
}).passthrough();

const agyUsageCommandSchema = z.object({
  status: z.string().optional(),
  num_turns: z.number().optional(),
  usage: z.record(z.string(), z.number()).optional(),
  error: z.unknown().optional(),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      plan: z.string().min(1).optional(),
      groups: z.array(agyGroupSchema),
      buckets: z.array(agyBucketSchema).optional(),
    }).passthrough(),
  }),
}).passthrough();

type AgyBucket = z.infer<typeof agyBucketSchema>;

function clampUsedPercent(remainingFraction: number): number {
  if (!Number.isFinite(remainingFraction)) return 0;
  return Math.round(Math.min(100, Math.max(0, (1 - remainingFraction) * 100)));
}

function normalizeResetIso(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function collapseWhitespace(text: string): string {
  return text.trim().split(/\s+/u).join(" ");
}

function stripTrailingToken(text: string, tokenLower: string): string {
  const suffix = ` ${tokenLower}`;
  if (text.toLowerCase().endsWith(suffix)) {
    return text.slice(0, -suffix.length);
  }
  return text;
}

function shortenGroupName(groupName: string): string {
  const normalized = collapseWhitespace(groupName);
  const lower = normalized.toLowerCase();
  if (lower === "gemini models") return "Gemini";
  if (lower === "claude and gpt models") return "Claude/GPT";
  if (lower === "gemini 4 argon") return "Argon";
  return stripTrailingToken(normalized, "models");
}

function formatWindowSuffix(bucket: AgyBucket): string {
  const win = bucket.window?.trim().toLowerCase() ?? bucket.period?.trim().toLowerCase();
  const normalizedName = collapseWhitespace(bucket.name);
  const lowerName = normalizedName.toLowerCase();
  if (win === "5h" || win === "five-hour" || lowerName.startsWith("five hour")) return "5h";
  if (win === "weekly" || win === "7d" || lowerName.includes("weekly")) return "7d";
  if (win === "daily" || win === "1d" || lowerName.includes("daily")) return "1d";
  if (win) return win;
  const withoutRemaining = stripTrailingToken(normalizedName, "remaining");
  const withoutLimit = stripTrailingToken(withoutRemaining, "limit");
  return withoutLimit.toLowerCase() === "limit" ? "" : withoutLimit;
}

function orderedUsageBuckets(buckets: AgyBucket[]): AgyBucket[] {
  const visible = buckets.filter(
    (bucket) => !bucket.disabled && (bucket.remaining_fraction !== undefined || bucket.remaining_amount === undefined),
  );
  const slots: number[] = [];
  const fiveHour: AgyBucket[] = [];
  const weekly: AgyBucket[] = [];
  for (const [index, bucket] of visible.entries()) {
    const period = formatWindowSuffix(bucket);
    if (period !== "5h" && period !== "7d") continue;
    slots.push(index);
    const samePeriod = period === "5h" ? fiveHour : weekly;
    samePeriod.push(bucket);
  }
  const ordered = fiveHour.concat(weekly);
  slots.forEach((slot, index) => {
    visible[slot] = ordered[index];
  });
  return visible;
}

export function formatBucketWindowLabel(groupName: string | null, bucket: AgyBucket): string {
  const suffix = formatWindowSuffix(bucket);
  if (!groupName) return suffix || bucket.name;
  const shortGroup = shortenGroupName(groupName);
  if (!suffix || shortGroup.toLowerCase() === suffix.toLowerCase()) return shortGroup;
  return `${shortGroup} ${suffix}`;
}

function extractCommandFailureMessage(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
    if (
      parsed.error &&
      typeof parsed.error === "object" &&
      "message" in parsed.error &&
      typeof parsed.error.message === "string" &&
      parsed.error.message.trim()
    ) {
      return parsed.error.message.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
    if (typeof parsed.result === "string" && parsed.result.trim()) return parsed.result.trim();
  } catch {
    // Non-JSON error output.
  }
  const firstLine = raw.trim().split(/\r?\n/)[0]?.trim();
  return firstLine || null;
}

export function normalizeAntigravityUsageOutput(stdout: string): ProviderUsageResult {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: "Antigravity CLI returned empty usage output.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    if (isUnauthenticatedFailure(trimmed)) return { supported: true, usage: { status: "unauthenticated" } };
    if (isExpiredFailure(trimmed)) return { supported: true, usage: { status: "expired" } };
    return {
      supported: true,
      usage: {
        status: "error",
        message: extractCommandFailureMessage(trimmed) ?? "Antigravity CLI returned invalid usage JSON.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  const parsed = agyUsageCommandSchema.safeParse(json);
  if (!parsed.success) {
    if (isUnauthenticatedFailure(trimmed)) return { supported: true, usage: { status: "unauthenticated" } };
    if (isExpiredFailure(trimmed)) return { supported: true, usage: { status: "expired" } };
    return {
      supported: true,
      usage: {
        status: "error",
        message: extractCommandFailureMessage(trimmed) ?? "Antigravity CLI returned an unrecognized usage payload.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  if (
    (parsed.data.num_turns !== undefined && parsed.data.num_turns !== 0) ||
    (parsed.data.usage !== undefined &&
      Object.values(parsed.data.usage).some((n) => typeof n === "number" && n !== 0))
  ) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: "Antigravity /usage ran model generation unexpectedly.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }

  const windows: Array<{
    label: string;
    usedPercent: number;
    resetsAt: string | null;
    kind: "custom";
    model: null;
  }> = [];

  const data = parsed.data.command.data;
  const groups = data.groups.length ? data.groups : [{ name: null, buckets: data.buckets ?? [] }];
  for (const group of groups) {
    for (const bucket of orderedUsageBuckets(group.buckets)) {
      windows.push({
        label: formatBucketWindowLabel(group.name, bucket),
        usedPercent: clampUsedPercent(bucket.remaining_fraction ?? 0),
        resetsAt: normalizeResetIso(bucket.reset_time),
        kind: "custom",
        model: null,
      });
    }
  }

  return {
    supported: true,
    usage: {
      status: "ok",
      planLabel: data.plan?.trim() ?? null,
      accountEmail: null,
      windows,
    },
  };
}

function isUnauthenticatedFailure(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("not signed in") ||
    lower.includes("not logged in") ||
    lower.includes("authentication required") ||
    (lower.includes("login") && lower.includes("required")) ||
    lower.includes("unauthenticated")
  );
}

function isExpiredFailure(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("token expired") ||
    lower.includes("session expired") ||
    lower.includes("invalid_grant") ||
    lower.includes("reauthenticate")
  );
}

function isApiKeyQuotaFailure(text: string): boolean {
  const lower = text.toLowerCase();
  return lower.includes("gemini_api_key") || lower.includes("no account quota");
}

function apiKeyQuotaResult(): ProviderUsageResult {
  return {
    supported: true,
    usage: {
      status: "error",
      message: "GEMINI_API_KEY sign-in has no Antigravity subscription quota.",
      planLabel: "GEMINI_API_KEY",
      accountEmail: null,
    },
  };
}

export async function readAntigravityProviderUsage(options?: {
  command?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  execFile?: (
    ...args: Parameters<typeof experimental_execHostFile>
  ) => Promise<Awaited<ReturnType<typeof experimental_execHostFile>>>;
  resolveCommand?: (command: string, opts?: { cwd?: string; env?: NodeJS.ProcessEnv }) => string | null;
}): Promise<ProviderUsageResult> {
  const command = options?.command ?? "agy";
  const cwd = options?.cwd ?? process.cwd();
  const env = sanitizeSubprocessEnv(options?.env);
  const resolveCommand = options?.resolveCommand ?? resolveAntigravityCommand;
  const execFile = options?.execFile ?? experimental_execHostFile;

  try {
    const resolvedCommand = command ? resolveCommand(command, { cwd, env }) : null;
    if (!resolvedCommand) {
      return { supported: true, usage: { status: "not_installed" } };
    }
    const usageArgs = ["-p", "/usage", "--output-format", "json", ...resolveAntigravityProfileArgs(env)];
    const { stdout, stderr } = await execFile(resolvedCommand, usageArgs, {
      cwd,
      env,
      timeout: USAGE_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const combined = `${stdout}\n${stderr}`;
    const normalized = normalizeAntigravityUsageOutput(stdout);
    const usage = normalized.usage as { status: string };
    if (usage.status === "error" && isApiKeyQuotaFailure(combined)) {
      return apiKeyQuotaResult();
    }
    if (usage.status === "error" && isUnauthenticatedFailure(combined)) {
      return { supported: true, usage: { status: "unauthenticated" } };
    }
    if (usage.status === "error" && isExpiredFailure(combined)) {
      return { supported: true, usage: { status: "expired" } };
    }
    return normalized;
  } catch (error) {
    const errno = error && typeof error === "object" && "code" in error ? error.code : undefined;
    if (errno === "ENOENT") {
      return { supported: true, usage: { status: "not_installed" } };
    }
    const stdout =
      error && typeof error === "object" && "stdout" in error && typeof error.stdout === "string" ? error.stdout : "";
    const stderr =
      error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
    const message = error instanceof Error ? error.message : String(error);
    const combined = `${message}\n${stdout}\n${stderr}`;
    if (isApiKeyQuotaFailure(combined)) {
      return apiKeyQuotaResult();
    }
    if (isUnauthenticatedFailure(combined)) {
      return { supported: true, usage: { status: "unauthenticated" } };
    }
    if (isExpiredFailure(combined)) {
      return { supported: true, usage: { status: "expired" } };
    }
    if (stdout.trim()) {
      const normalized = normalizeAntigravityUsageOutput(stdout);
      if ((normalized.usage as { status: string }).status === "ok") return normalized;
    }
    return {
      supported: true,
      usage: {
        status: "error",
        message: extractCommandFailureMessage(combined) || "Antigravity CLI usage could not be collected.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }
}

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

export interface AntigravityUsageSourceOptions {
  /** Optional host-side non-secret auth metadata reader to auto-invalidate usage cache on login switches. */
  readHostAuthStamp?: (hostId: string) => Promise<string | null>;
}

export function registerAntigravityUsageSource(
  bb: BbPluginApi,
  options?: AntigravityUsageSourceOptions,
): { clearCache(hostId?: string): void; cachedResourceCount(): number } {
  if (!bb.rpc || !bb.sdk) return { clearCache() {}, cachedResourceCount: () => 0 };

  type CachedObservation = z.infer<typeof getResourceOutputSchema>;
  interface ResourceCacheEntry {
    observation: CachedObservation;
    authStamp: string | null;
    lastFreshGeneration: number;
  }
  const cache = new Map<string, ResourceCacheEntry>();
  const inflight = new Map<
    string,
    {
      refresh: boolean;
      generation: number;
      authStamp: string | null;
      promise: Promise<CachedObservation>;
    }
  >();
  let globalGeneration = 0;
  const hostGenerations = new Map<string, number>();
  let disposed = false;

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
  };

  type HostLookupResult =
    | { kind: "connected" }
    | { kind: "disconnected" }
    | { kind: "not_found" }
    | { kind: "error" };

  const lookupHost = async (hostId: string): Promise<HostLookupResult> => {
    try {
      const host = await bb.sdk.hosts.get({ hostId });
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
    refresh: boolean,
    expectedGeneration: number,
    observedAuthStamp: string | null,
    hostState: HostLookupResult,
  ): Promise<CachedObservation> => {
    const [hostId, providerId] = resourceIdTupleSchema.parse(JSON.parse(resourceId));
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
      throw new Error("Usage resource no longer exists.");
    }
    if (hostState.kind === "disconnected") return unavailable("Machine is disconnected.");
    if (hostState.kind === "error") return unavailable("Usage could not be collected from this machine.");

    let providers;
    try {
      providers = await bb.sdk.providers.list({ hostId, capability: "usage" });
    } catch {
      return unavailable("Usage could not be collected from this machine.");
    }
    if (!providers.some((p) => p.id === providerId && p.pluginId === (bb.pluginId ?? PLUGIN_ID) && p.id === PROVIDER_ID)) {
      evictResource(resourceId);
      throw new Error("Usage resource no longer exists.");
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

  const collectResource = async (resourceId: string, refresh: boolean): Promise<CachedObservation> => {
    const [hostId] = resourceIdTupleSchema.parse(JSON.parse(resourceId));
    const hostState = await lookupHost(hostId);
    const currentAuthStamp = hostState.kind === "connected" ? await readAuthStamp(hostId) : null;
    if (disposed) throw new Error("Usage source is disposed.");
    const currentGeneration = generationForHost(hostId);
    const existing = inflight.get(resourceId);
    if (existing) {
      const stampChanged = currentAuthStamp !== null && currentAuthStamp !== existing.authStamp;
      if (existing.generation === currentGeneration && !stampChanged && (!refresh || existing.refresh)) {
        return existing.promise;
      }
      await existing.promise.catch(() => {});
      return collectResource(resourceId, refresh);
    }
    const promise = loadResource(resourceId, refresh, currentGeneration, currentAuthStamp, hostState).finally(() => {
      if (inflight.get(resourceId)?.promise === promise) inflight.delete(resourceId);
    });
    inflight.set(resourceId, { refresh, generation: currentGeneration, authStamp: currentAuthStamp, promise });
    return promise;
  };

  bb.rpc.register(
    providerUsageSourceContract,
    {
      async [LIST_RESOURCES_METHOD]() {
        const hosts = await bb.sdk.hosts.list();
        const hostResults = await Promise.allSettled(
          hosts.map(async (host) => {
            const providers = await bb.sdk.providers.list({ hostId: host.id, capability: "usage" });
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

        const resources: Array<{
          id: string;
          accountKey: string | null;
          providerId: string;
          label: string;
          scope: { kind: "host"; hostId: string; hostName: string };
        }> = [];
        const failedHostIds = new Set<string>();
        hostResults.forEach((result, index) => {
          if (result.status === "fulfilled") {
            resources.push(...result.value);
          } else {
            failedHostIds.add(hosts[index].id);
          }
        });

        const validIds = new Set(resources.map((r) => r.id));
        for (const cachedId of cache.keys()) {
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
      [GET_RESOURCE_METHOD]: ({ resourceId, refresh }) => collectResource(resourceId, refresh),
    },
    {
      experimental_discoverable: true,
      experimental_description: "Host-local usage owned by the antigravity-pro provider plugin. Inventory reads metadata only. Independent of display plugins.",
    },
  );

  bb.onDispose?.(() => {
    disposed = true;
    cache.clear();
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
