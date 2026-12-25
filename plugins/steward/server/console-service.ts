import {
  deriveAvatarColor,
  deriveAvatarSymbol,
} from "../lib/domain/avatar.ts";
import type {
  ConsoleHostHealth,
  ConsoleOverview,
  ConsoleProviderUsage,
  ConsoleProviderUsageWindow,
  ConsoleStewardActivity,
} from "../lib/domain/types.ts";
import type { StewardChannelStore } from "./channels/channel-store.ts";
import type { StewardStore } from "./db.ts";

export interface StewardConsoleServiceDeps {
  readonly store: StewardStore;
  readonly channelStore: StewardChannelStore;
  readonly hostsFetcher?: () => Promise<readonly unknown[]> | readonly unknown[];
  readonly primaryHostFetcher?: () => Promise<string | null> | string | null;
  readonly usageFetcher?: () => Promise<unknown> | unknown;
  readonly now?: () => number;
  readonly usageCacheTtlMs?: number;
}

const USAGE_CACHE_DEFAULT_TTL_MS = 60_000;
const USAGE_STATUSES = new Set([
  "ok",
  "not_installed",
  "unauthenticated",
  "expired",
  "error",
]);

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").trim().slice(0, 200) || "Unavailable";
}

function sanitizeHost(
  raw: unknown,
  primaryHostId: string | null,
): ConsoleHostHealth | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.id !== "string" || rec.id.length === 0) return null;
  const connected = rec.status === "connected" || rec.connected === true;
  const lastSeenAt =
    typeof rec.lastSeenAt === "number" && Number.isFinite(rec.lastSeenAt)
      ? rec.lastSeenAt
      : null;
  return {
    id: rec.id,
    name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : rec.id,
    status: connected ? "connected" : "disconnected",
    connected,
    kind: typeof rec.kind === "string" ? rec.kind : null,
    lastSeenAt,
    isPrimary: primaryHostId !== null && rec.id === primaryHostId,
  };
}

function sanitizeUsageWindow(raw: unknown): ConsoleProviderUsageWindow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.label !== "string") return null;
  const usedPercent =
    typeof rec.usedPercent === "number" && Number.isFinite(rec.usedPercent)
      ? Math.max(0, Math.min(100, rec.usedPercent))
      : 0;
  const resetsAt = typeof rec.resetsAt === "string" ? rec.resetsAt : null;
  let cost: ConsoleProviderUsageWindow["cost"];
  if (rec.cost && typeof rec.cost === "object" && !Array.isArray(rec.cost)) {
    const costRec = rec.cost as Record<string, unknown>;
    if (
      typeof costRec.limitUsdCents === "number" &&
      typeof costRec.usedUsdCents === "number"
    ) {
      cost = {
        limitUsdCents: costRec.limitUsdCents,
        usedUsdCents: costRec.usedUsdCents,
      };
    }
  }
  return {
    label: rec.label,
    usedPercent,
    resetsAt,
    ...(cost ? { cost } : {}),
  };
}

function sanitizeProviderUsage(raw: unknown): {
  readonly usage: ConsoleProviderUsage[];
  readonly reason: string | null;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { usage: [], reason: "usage_unavailable" };
  }
  const usage: ConsoleProviderUsage[] = [];
  for (const [providerId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const rec = value as Record<string, unknown>;
    const rawStatus = typeof rec.status === "string" ? rec.status : "error";
    const status = (USAGE_STATUSES.has(rawStatus) ? rawStatus : "error") as ConsoleProviderUsage["status"];
    const planLabel = typeof rec.planLabel === "string" ? rec.planLabel : null;
    if (status === "ok") {
      const windows = Array.isArray(rec.windows)
        ? rec.windows
            .map((entry) => sanitizeUsageWindow(entry))
            .filter((entry): entry is ConsoleProviderUsageWindow => entry !== null)
        : [];
      usage.push({
        providerId,
        status,
        planLabel,
        windows,
        message: null,
      });
    } else {
      usage.push({
        providerId,
        status,
        planLabel,
        windows: [],
        message: typeof rec.message === "string" ? rec.message.slice(0, 200) : null,
      });
    }
  }
  return {
    usage,
    reason: usage.length === 0 ? "usage_unavailable" : null,
  };
}

export function createStewardConsoleService(deps: StewardConsoleServiceDeps) {
  const now = deps.now ?? (() => Date.now());
  const usageCacheTtlMs = deps.usageCacheTtlMs ?? USAGE_CACHE_DEFAULT_TTL_MS;
  let usageCache:
    | {
        readonly fetchedAt: number;
        readonly usage: readonly ConsoleProviderUsage[];
        readonly reason: string | null;
      }
    | null = null;

  const loadProviderUsage = async (): Promise<{
    readonly usage: readonly ConsoleProviderUsage[];
    readonly reason: string | null;
  }> => {
    const ts = now();
    if (usageCache && ts - usageCache.fetchedAt < usageCacheTtlMs) {
      return { usage: usageCache.usage, reason: usageCache.reason };
    }
    let next: { usage: readonly ConsoleProviderUsage[]; reason: string | null };
    if (!deps.usageFetcher) {
      next = { usage: [], reason: "unsupported" };
    } else {
      try {
        const raw = await deps.usageFetcher();
        next = sanitizeProviderUsage(raw);
      } catch (error) {
        next = { usage: [], reason: errorMessage(error) };
      }
    }
    usageCache = { fetchedAt: ts, usage: next.usage, reason: next.reason };
    return next;
  };

  const loadHosts = async (): Promise<{
    readonly hosts: readonly ConsoleHostHealth[];
    readonly reason: string | null;
  }> => {
    let primaryHostId: string | null = null;
    if (deps.primaryHostFetcher) {
      try {
        const value = await deps.primaryHostFetcher();
        primaryHostId = typeof value === "string" && value.length > 0 ? value : null;
      } catch {
        primaryHostId = null;
      }
    }
    if (!deps.hostsFetcher) {
      return { hosts: [], reason: "unsupported" };
    }
    try {
      const raw = await deps.hostsFetcher();
      const list = Array.isArray(raw) ? raw : [];
      const hosts = list
        .map((entry) => sanitizeHost(entry, primaryHostId))
        .filter((entry): entry is ConsoleHostHealth => entry !== null)
        .slice(0, 100);
      return { hosts, reason: null };
    } catch (error) {
      return { hosts: [], reason: errorMessage(error) };
    }
  };

  const getConsoleOverview = async (args?: {
    readonly rangeDays?: 7 | 30;
  }): Promise<ConsoleOverview> => {
    const rangeDays: 7 | 30 = args?.rangeDays === 30 ? 30 : 7;
    const ts = now();
    const cutoffMs = ts - rangeDays * 24 * 60 * 60 * 1_000;
    const stewards = deps.store.listStewards();
    const settings = deps.store.getSettings();
    const [hostResult, usageResult] = await Promise.all([
      loadHosts(),
      loadProviderUsage(),
    ]);

    const itemStats = new Map(
      deps.store
        .getStewardItemStats(cutoffMs)
        .map((entry) => [entry.stewardId, entry] as const),
    );
    const messageCounts = deps.channelStore.countChannelMessagesByStewardSince(cutoffMs);
    const runCounts = new Map<string, number>();
    for (const run of deps.channelStore.listChannelRunsSince(cutoffMs)) {
      const involved = new Set<string>();
      for (const step of run.steps) involved.add(step.stewardId);
      if (run.activeStewardId) involved.add(run.activeStewardId);
      for (const stewardId of involved) {
        runCounts.set(stewardId, (runCounts.get(stewardId) ?? 0) + 1);
      }
    }

    const perSteward: ConsoleStewardActivity[] = stewards.map((steward) => {
      const stats = itemStats.get(steward.id);
      return {
        stewardId: steward.id,
        stewardName: steward.name,
        stewardSlug: steward.slug,
        stewardAvatar: steward.avatar,
        stewardAvatarSymbol: deriveAvatarSymbol(steward.avatar),
        stewardAvatarColor: deriveAvatarColor(steward.avatar),
        paused: steward.paused,
        itemsCreated: stats?.itemsCreated ?? 0,
        itemsDone: stats?.itemsDone ?? 0,
        itemsNeedsYou: stats?.itemsNeedsYou ?? 0,
        messages: messageCounts.get(steward.id) ?? 0,
        runs: runCounts.get(steward.id) ?? 0,
      };
    });

    return {
      rangeDays,
      settings,
      hosts: hostResult.hosts,
      hostsUnavailableReason: hostResult.reason,
      providerUsage: usageResult.usage,
      quotaUnavailableReason: usageResult.reason,
      totals: {
        stewards: stewards.length,
        activeStewards: stewards.filter((steward) => !steward.paused).length,
        channels: deps.channelStore.countChannels(),
        activeWorkers: deps.store.countActiveWorkers(),
        enabledSchedules: deps.store.countEnabledSchedules(),
        needsYouCount: deps.store.countNeedsYouItems(),
      },
      perSteward,
      generatedAt: ts,
    };
  };

  return {
    getConsoleOverview,
  };
}

export type StewardConsoleService = ReturnType<typeof createStewardConsoleService>;
