import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  STATE_CHANNEL,
  STATE_TAG,
  computeShowRouteProvider,
  type PickerModel,
  type PickerProvider,
  type PickerProState,
} from "./lib/types.ts";
import { modelPickerProRpcContract } from "./server/contract.ts";
import { ModelPickerProStore, type PersistedSnapshot } from "./server/store.ts";

const MODEL_CACHE_TTL_MS = 20_000;
const THREAD_META_CACHE_MAX = 200;

export function toPickerModel(model: {
  id: string;
  displayName: string;
  model?: string;
  routeProviderId?: string;
  routeProviderLabel?: string;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: readonly { reasoningEffort: string; label?: string }[];
}): PickerModel {
  const reasoning = (model.supportedReasoningEfforts ?? []).map((effort) => ({
    id: effort.reasoningEffort,
    label: effort.label?.trim() || effort.reasoningEffort,
  }));
  const unique = [...new Map(reasoning.map((item) => [item.id, item])).values()];
  return {
    id: model.model ?? model.id,
    displayName: model.displayName || model.model || model.id,
    ...(model.routeProviderId ? { routeProviderId: model.routeProviderId } : {}),
    ...(model.routeProviderLabel
      ? { routeProviderLabel: model.routeProviderLabel }
      : {}),
    ...(model.defaultReasoningEffort
      ? { defaultReasoning: model.defaultReasoningEffort }
      : {}),
    reasoning: unique,
  };
}

function mergeProviderModels(
  models: readonly Parameters<typeof toPickerModel>[0][],
  more: readonly Parameters<typeof toPickerModel>[0][],
): Pick<PickerProvider, "models" | "more" | "showRouteProvider"> {
  const main = models.map(toPickerModel);
  const mainIds = new Set(main.map((model) => model.id));
  const extra = more
    .map(toPickerModel)
    .filter((model) => !mainIds.has(model.id));
  return {
    models: main,
    more: extra,
    showRouteProvider: computeShowRouteProvider(main, extra),
  };
}

export default async function plugin(bb: BbPluginApi) {
  const store = new ModelPickerProStore(bb.storage.kv);
  const modelCache = new Map<
    string,
    {
      at: number;
      value: Pick<PickerProvider, "models" | "more" | "showRouteProvider">;
    }
  >();
  const threadMetaCache = new Map<
    string,
    { providerId: string; visibility: string }
  >();

  function cacheThreadMeta(
    threadId: string,
    meta: { providerId: string; visibility: string },
  ): void {
    if (threadMetaCache.has(threadId)) {
      threadMetaCache.delete(threadId);
    } else if (threadMetaCache.size >= THREAD_META_CACHE_MAX) {
      const oldest = threadMetaCache.keys().next().value;
      if (oldest !== undefined) threadMetaCache.delete(oldest);
    }
    threadMetaCache.set(threadId, meta);
  }

  async function resolveThreadMeta(
    threadId: string,
  ): Promise<{ providerId: string; visibility: string } | null> {
    const cached = threadMetaCache.get(threadId);
    if (cached) return cached;
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      const meta = {
        providerId: thread.providerId,
        visibility: thread.visibility,
      };
      cacheThreadMeta(threadId, meta);
      return meta;
    } catch {
      return null;
    }
  }

  async function modelsFor(
    providerId: string,
  ): Promise<Pick<PickerProvider, "models" | "more" | "showRouteProvider">> {
    const cached = modelCache.get(providerId);
    if (cached && Date.now() - cached.at < MODEL_CACHE_TTL_MS) {
      return cached.value;
    }
    let value: Pick<PickerProvider, "models" | "more" | "showRouteProvider"> = {
      models: [],
      more: [],
      showRouteProvider: false,
    };
    try {
      const options = await bb.sdk.providers.models({ providerId });
      value = mergeProviderModels(options.models, options.selectedOnlyModels);
    } catch (error) {
      bb.log.debug(`model catalog failed for ${providerId}: ${String(error)}`);
    }
    modelCache.set(providerId, { at: Date.now(), value });
    return value;
  }

  async function providerCatalog(): Promise<PickerProvider[]> {
    const catalog = await bb.sdk.providers.catalog();
    const enabled = catalog.filter(
      (provider) => provider.enabled && provider.pluginEnabled,
    );
    return Promise.all(
      enabled.map(async (provider): Promise<PickerProvider> => ({
        id: provider.id,
        displayName: provider.info?.displayName ?? provider.displayName,
        ...(provider.info?.strings?.brandPrefix
          ? { brandPrefix: provider.info.strings.brandPrefix }
          : {}),
        ...(await modelsFor(provider.id)),
      })),
    );
  }

  async function buildState(
    snapshot?: PersistedSnapshot,
    refreshModels = false,
  ): Promise<PickerProState> {
    if (refreshModels) modelCache.clear();
    const [persisted, providers] = await Promise.all([
      snapshot ? Promise.resolve(snapshot) : store.getSnapshot(),
      providerCatalog(),
    ]);
    return {
      ...persisted,
      providers,
    };
  }

  function broadcastUpdate(): void {
    bb.realtime.publish(STATE_CHANNEL, { updatedAt: Date.now() });
    bb.rpc.experimental_invalidate([STATE_TAG]);
  }

  async function seedRecentFromThreadsOnce(): Promise<void> {
    if (await store.hasSeededRecent()) return;
    try {
      const list = await bb.sdk.threads.list({ limit: 30 });
      const visibleThreads = list
        .filter((thread) => thread.visibility !== "hidden")
        .slice(0, 20);
      const seeded: {
        providerId: string;
        model: string;
        reasoningLevel?: string;
        serviceTier?: string;
        usedAt: number;
      }[] = [];

      await Promise.all(
        visibleThreads.map(async (thread) => {
          cacheThreadMeta(thread.id, {
            providerId: thread.providerId,
            visibility: thread.visibility,
          });
          try {
            const opts = await bb.sdk.threads.defaultExecutionOptions({
              threadId: thread.id,
            });
            if (!opts?.model) return;
            seeded.push({
              providerId: thread.providerId,
              model: opts.model,
              reasoningLevel: opts.reasoningLevel,
              ...(opts.serviceTier ? { serviceTier: opts.serviceTier } : {}),
              usedAt: thread.updatedAt,
            });
          } catch {
            // Skip threads whose defaults cannot be queried.
          }
        }),
      );

      if (seeded.length > 0) {
        await store.seedRecentBatch(seeded);
        broadcastUpdate();
      }
      await store.markSeededRecent();
    } catch (error) {
      bb.log.debug(`initial recent-model seed skipped: ${String(error)}`);
    }
  }

  bb.events.on("thread.created", ({ thread }) => {
    cacheThreadMeta(thread.id, {
      providerId: thread.providerId,
      visibility: thread.visibility,
    });
  });

  bb.events.on("thread.active", async ({ thread }) => {
    cacheThreadMeta(thread.id, {
      providerId: thread.providerId,
      visibility: thread.visibility,
    });
    if (thread.visibility === "hidden") return;
    try {
      const opts = await bb.sdk.threads.defaultExecutionOptions({
        threadId: thread.id,
      });
      if (!opts?.model) return;
      await store.recordRecent({
        providerId: thread.providerId,
        model: opts.model,
        reasoningLevel: opts.reasoningLevel,
        ...(opts.serviceTier ? { serviceTier: opts.serviceTier } : {}),
        usedAt: Date.now(),
      });
      broadcastUpdate();
    } catch (error) {
      bb.log.debug(`thread.active recent tracking failed: ${String(error)}`);
    }
  });

  bb.events.on("message.dispatched", async ({ entry }) => {
    if (entry.initiator !== "user" || !entry.model) return;
    const meta = await resolveThreadMeta(entry.threadId);
    if (!meta || meta.visibility === "hidden") return;
    try {
      await store.recordRecent({
        providerId: meta.providerId,
        model: entry.model,
        reasoningLevel: entry.reasoningLevel,
        ...(entry.serviceTier ? { serviceTier: entry.serviceTier } : {}),
        usedAt: entry.updatedAt || entry.createdAt || Date.now(),
      });
      broadcastUpdate();
    } catch (error) {
      bb.log.debug(`message.dispatched recent tracking failed: ${String(error)}`);
    }
  });

  bb.rpc.register(modelPickerProRpcContract, {
    async getState() {
      return buildState(undefined, true);
    },
    async saveConfig(input) {
      const next = await store.saveConfig(input);
      broadcastUpdate();
      return buildState(next);
    },
    async toggleFavorite(input) {
      const next = await store.toggleFavorite(input);
      broadcastUpdate();
      return buildState(next);
    },
    async removeFavorite(input) {
      const next = await store.removeFavorite(input);
      broadcastUpdate();
      return buildState(next);
    },
    async clearFavorites() {
      const next = await store.clearFavorites();
      broadcastUpdate();
      return buildState(next);
    },
    async recordRecent(input) {
      const next = await store.recordRecent(input);
      broadcastUpdate();
      return buildState(next);
    },
    async removeRecent(input) {
      const next = await store.removeRecent(input);
      broadcastUpdate();
      return buildState(next);
    },
    async clearRecent() {
      const next = await store.clearRecent();
      broadcastUpdate();
      return buildState(next);
    },
    async resetAll() {
      const next = await store.resetAll();
      broadcastUpdate();
      return buildState(next);
    },
  });

  void seedRecentFromThreadsOnce();
  bb.log.info("loaded — Model Picker Pro ready");
}
