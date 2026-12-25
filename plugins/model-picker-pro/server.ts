import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  STATE_CHANNEL,
  STATE_TAG,
  computeShowRouteProvider,
  type PickerModel,
  type PickerProvider,
  type PickerProState,
} from "./lib/types.ts";
import {
  DEFAULT_CATALOG_CONCURRENCY,
  createCatalogClient,
  isCallerDisconnectOrAbortError,
  mapWithConcurrency,
  retryIdempotentSdkRead,
} from "./server/catalog-client.ts";
import { modelPickerProRpcContract } from "./server/contract.ts";
import { ModelPickerProStore, type PersistedSnapshot } from "./server/store.ts";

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
  const disposeController = new AbortController();
  let disposed = false;
  const catalogClient = createCatalogClient({
    bb,
    mergeModels: mergeProviderModels,
  });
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
      const thread = await retryIdempotentSdkRead(
        () => bb.sdk.threads.get({ threadId }),
        { disposeSignal: disposeController.signal },
      );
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

  async function buildState(
    snapshot?: PersistedSnapshot,
    refreshModels = false,
    signal?: AbortSignal,
  ): Promise<PickerProState> {
    const [persisted, providers] = await Promise.all([
      snapshot ? Promise.resolve(snapshot) : store.getSnapshot(),
      catalogClient.getProviders({ forceRefresh: refreshModels, signal }),
    ]);
    return {
      ...persisted,
      providers,
    };
  }

  function broadcastUpdate(): void {
    if (disposed) return;
    bb.realtime.publish(STATE_CHANNEL, { updatedAt: Date.now() });
    bb.rpc.experimental_invalidate([STATE_TAG]);
  }

  async function seedRecentFromThreadsOnce(): Promise<void> {
    if (disposed || (await store.hasSeededRecent())) return;
    try {
      const list = await retryIdempotentSdkRead(
        () => bb.sdk.threads.list({ limit: 30 }),
        { disposeSignal: disposeController.signal },
      );
      if (disposed) return;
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
      let hadTransientFailure = false;

      await mapWithConcurrency(
        visibleThreads,
        DEFAULT_CATALOG_CONCURRENCY,
        async (thread) => {
          cacheThreadMeta(thread.id, {
            providerId: thread.providerId,
            visibility: thread.visibility,
          });
          if (disposed) return;
          try {
            const opts = await retryIdempotentSdkRead(
              () =>
                bb.sdk.threads.defaultExecutionOptions({
                  threadId: thread.id,
                }),
              { disposeSignal: disposeController.signal },
            );
            if (!opts?.model) return;
            seeded.push({
              providerId: thread.providerId,
              model: opts.model,
              reasoningLevel: opts.reasoningLevel,
              ...(opts.serviceTier ? { serviceTier: opts.serviceTier } : {}),
              usedAt: thread.updatedAt,
            });
          } catch (error) {
            if (!isCallerDisconnectOrAbortError(error)) {
              hadTransientFailure = true;
            }
          }
        },
      );

      if (disposed) return;
      if (seeded.length > 0) {
        await store.seedRecentBatch(seeded);
        broadcastUpdate();
      }
      if (!(hadTransientFailure && seeded.length === 0)) {
        await store.markSeededRecent();
      }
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

  // Only cache thread metadata on view/switch; viewing an old thread must not
  // pollute Recent order or inflate useCount. `message.dispatched` is the
  // single authoritative source for real usage.
  bb.events.on("thread.active", ({ thread }) => {
    cacheThreadMeta(thread.id, {
      providerId: thread.providerId,
      visibility: thread.visibility,
    });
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
    async getState(input, context) {
      return buildState(
        undefined,
        input?.refreshModels === true,
        context?.experimental_signal,
      );
    },
    async saveConfig(input) {
      const next = await store.saveConfig(input);
      broadcastUpdate();
      return buildState(next, false);
    },
    async toggleFavorite(input) {
      const next = await store.toggleFavorite(input);
      broadcastUpdate();
      return buildState(next, false);
    },
    async removeFavorite(input) {
      const next = await store.removeFavorite(input);
      broadcastUpdate();
      return buildState(next, false);
    },
    async clearFavorites() {
      const next = await store.clearFavorites();
      broadcastUpdate();
      return buildState(next, false);
    },
    async recordRecent(input) {
      const next = await store.recordRecent(input);
      broadcastUpdate();
      return buildState(next, false);
    },
    async removeRecent(input) {
      const next = await store.removeRecent(input);
      broadcastUpdate();
      return buildState(next, false);
    },
    async clearRecent() {
      const next = await store.clearRecent();
      broadcastUpdate();
      return buildState(next, false);
    },
    async resetAll() {
      const next = await store.resetAll();
      broadcastUpdate();
      return buildState(next, false);
    },
  });

  bb.onDispose(() => {
    disposed = true;
    disposeController.abort(new Error("plugin disposed"));
    catalogClient.dispose();
  });

  void seedRecentFromThreadsOnce();
  bb.log.info("loaded — Model Picker Pro ready");
}
