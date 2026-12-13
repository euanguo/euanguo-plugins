import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { UsageOverviewDto } from "../lib/schemas/concierge.ts";
import type { ConciergeStore } from "./store.ts";

export type UsageSourceKind =
  | "chat"
  | "worker"
  | "routine"
  | "channel"
  | "exchange";

const LIMITS_CACHE_TTL_MS = 60_000;
const LIMITS_FIRST_WAIT_MS = 500;

export function createUsageTracker(args: {
  readonly bb: BbPluginApi;
  readonly store: ConciergeStore;
  readonly onLimitsUpdated?: () => void;
}) {
  const { bb, store, onLimitsUpdated } = args;
  let cachedLimits: UsageOverviewDto["providerLimits"] = [];
  let cachedLimitsAt = 0;
  let inflightLimitsRefresh: Promise<void> | null = null;

  function refreshProviderLimitsInBackground(): Promise<void> {
    if (inflightLimitsRefresh) {
      return inflightLimitsRefresh;
    }
    inflightLimitsRefresh = (async () => {
      try {
        const limitsMap = await bb.sdk.system.usageLimits();
        const next: UsageOverviewDto["providerLimits"] = [];
        if (limitsMap && typeof limitsMap === "object") {
          for (const [providerId, entry] of Object.entries(limitsMap)) {
            if (entry?.status !== "ok") continue;
            // Strip accountEmail to protect user privacy & prevent PII leaks
            next.push({
              providerId,
              planLabel: entry.planLabel ?? null,
              windows: (entry.windows ?? []).map((w) => ({
                label: w.label,
                usedPercent: Number(w.usedPercent ?? 0),
                resetsAt: w.resetsAt ?? null,
              })),
            });
          }
        }
        const changed = JSON.stringify(cachedLimits) !== JSON.stringify(next);
        cachedLimits = next;
        cachedLimitsAt = Date.now();
        if (changed) {
          onLimitsUpdated?.();
        }
      } catch {
        // Usage limits endpoint optional depending on host configuration
      } finally {
        inflightLimitsRefresh = null;
      }
    })();
    return inflightLimitsRefresh;
  }

  async function recordThreadUsage(input: {
    threadId: string;
    agentId: string | null;
    sourceKind: UsageSourceKind;
    providerId?: string | null;
    model?: string | null;
  }): Promise<void> {
    let usedTokens = 0;
    let costUsdCents = 0;
    let resolvedProvider = input.providerId ?? "";
    let resolvedModel = input.model ?? "";

    try {
      const ctx = await bb.sdk.threads.context({ threadId: input.threadId });
      if (ctx.usage?.snapshot?.usedTokens !== undefined) {
        usedTokens = Number(ctx.usage.snapshot.usedTokens) || 0;
      }
      if (ctx.usage?.snapshot?.model && !resolvedModel) {
        resolvedModel = ctx.usage.snapshot.model;
      }
      if (ctx.usage?.cost?.amount !== undefined) {
        costUsdCents = Math.round(Number(ctx.usage.cost.amount) * 100);
      }
    } catch {
      try {
        const head = await bb.sdk.threads.experimental_headState({
          threadId: input.threadId,
        });
        if (head.contextWindowUsage?.usedTokens !== undefined) {
          usedTokens = Number(head.contextWindowUsage.usedTokens ?? 0) || 0;
        }
        if (head.contextWindowUsage?.cost?.amount !== undefined) {
          costUsdCents = Math.round(
            Number(head.contextWindowUsage.cost.amount) * 100,
          );
        }
      } catch {
        // Provider may not emit context usage yet; still record turn count cleanly
      }
    }

    if (!resolvedProvider || !resolvedModel) {
      try {
        const thread = await bb.sdk.threads.get({ threadId: input.threadId });
        if (!resolvedProvider && "providerId" in thread && thread.providerId) {
          resolvedProvider = String(thread.providerId);
        }
        if (!resolvedModel && "model" in thread && thread.model) {
          resolvedModel = String(thread.model);
        }
      } catch {
        // Ignore lookup error
      }
    }

    store.recordUsageDelta({
      agentId: input.agentId,
      threadId: input.threadId,
      providerId: resolvedProvider || "default",
      model: resolvedModel || "default",
      sourceKind: input.sourceKind,
      currentTotalTokens: usedTokens,
      currentCostUsdCents: costUsdCents,
    });
  }

  async function getUsageOverview(
    options?: { readonly days?: number },
  ): Promise<UsageOverviewDto> {
    const safeDays = options?.days && options.days >= 30 ? 30 : 7;
    const stats = store.queryUsageStats(safeDays);
    const settings = store.getGlobalSettings();
    const usedToday = store.countTodayDecisions();
    const dailyLimit = Math.max(1, settings.dailyAutonomyBudget);
    const percent = Math.min(100, Math.round((usedToday / dailyLimit) * 100));

    const cacheFresh = Date.now() - cachedLimitsAt < LIMITS_CACHE_TTL_MS;
    if (!cacheFresh) {
      const refreshPromise = refreshProviderLimitsInBackground();
      await Promise.race([
        refreshPromise,
        new Promise<void>((resolve) => {
          setTimeout(resolve, LIMITS_FIRST_WAIT_MS);
        }),
      ]);
    }
    const providerLimits = cachedLimits;

    return {
      days: safeDays,
      totals: stats.totals,
      dailySeries: stats.dailySeries,
      byAgent: stats.byAgent,
      byProviderModel: stats.byProviderModel,
      autonomyBudget: {
        usedToday,
        dailyLimit,
        percent,
      },
      providerLimits,
    };
  }

  return {
    recordThreadUsage,
    getUsageOverview,
  };
}

export type ConciergeUsageTracker = ReturnType<typeof createUsageTracker>;
