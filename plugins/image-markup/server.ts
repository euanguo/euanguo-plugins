import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { STATE_CHANNEL } from "./lib/constants.ts";
import { imageMarkupRpcContract } from "./lib/rpc-contract.ts";
import { proxyImage } from "./server/proxy.ts";
import {
  IMAGE_MARKUP_MIGRATIONS,
  ImageMarkupStoreError,
  createImageMarkupStore,
  ensureImageMarkupSchema,
} from "./server/store.ts";

function toRpcError(error: unknown): unknown {
  if (error instanceof ImageMarkupStoreError) {
    return new experimental_PluginRpcRefusal({
      code: error.code,
      message: error.message,
    });
  }
  return error;
}

function runStoreAction<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    throw toRpcError(error);
  }
}

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  ensureImageMarkupSchema(db);
  bb.storage.migrate(db, IMAGE_MARKUP_MIGRATIONS);
  const store = createImageMarkupStore(db, bb.log);

  const publishChange = () => {
    bb.realtime.publish(STATE_CHANNEL, { updatedAt: Date.now() });
  };

  bb.rpc.register(imageMarkupRpcContract, {
    async getSettings() {
      return runStoreAction(() => store.getSettings());
    },
    async updateSettings(input) {
      const saved = runStoreAction(() => store.updateSettings(input));
      publishChange();
      return saved;
    },
    async matchImage(input) {
      return runStoreAction(() => store.matchImage(input));
    },
    async saveAnnotation(input) {
      const saved = runStoreAction(() => store.saveAnnotation(input));
      publishChange();
      return saved;
    },
    async migrateAnnotation(input) {
      const saved = runStoreAction(() =>
        store.migrateAnnotation(input),
      );
      publishChange();
      return saved;
    },
    async listAssets(input) {
      return runStoreAction(() => store.listAssets(input));
    },
    async deleteAsset(input) {
      const result = runStoreAction(() => store.deleteAsset(input));
      if (result.deleted) publishChange();
      return result;
    },
    async clearProjectAssets(input) {
      const result = runStoreAction(() =>
        store.clearProjectAssets(input),
      );
      if (result.deletedCount > 0) publishChange();
      return result;
    },
    async clearAllAssets(input) {
      const result = runStoreAction(() =>
        store.clearAllAssets(input),
      );
      if (result.deletedCount > 0) publishChange();
      return result;
    },
    async proxyImage(input, context) {
      return proxyImage(input.url, {
        signal: context.experimental_signal,
      });
    },
  });

  bb.log.info("loaded — Image Markup ready");
}
