// bb-plugin-css-snippets — backend entry.
//
// Owns one SQLite document holding the user's local CSS snippets, external
// source paths, local per-snippet overrides, and master switch. Resolves JSON
// manifests (and referenced .css files) from disk and pushes updates over RPC
// and realtime. The frontend injects the composed stylesheet; the server never
// touches the DOM.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { CONFIG_CHANNEL } from "./lib/constants.ts";
import type { CssSnippetsConfig, CssSnippetsSnapshot } from "./lib/types.ts";
import { cssSnippetsRpcContract } from "./server/contract.ts";
import {
  computeSourcesFingerprint,
  createSourceWatcher,
  resolveAllSources,
} from "./server/sources.ts";
import {
  SNIPPETS_STORE_MIGRATION,
  createCssSnippetsStore,
} from "./server/store.ts";

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [SNIPPETS_STORE_MIGRATION]);
  const store = createCssSnippetsStore(db, bb.log);

  let lastFingerprint = "";

  const publish = () => {
    bb.realtime.publish(CONFIG_CHANNEL, { updatedAt: Date.now() });
  };

  const buildSnapshot = (config: CssSnippetsConfig = store.getConfig()): CssSnippetsSnapshot => {
    const sources = resolveAllSources(config.sources ?? [], config.sourceOverrides ?? {});
    lastFingerprint = computeSourcesFingerprint(sources);
    return {
      config,
      sources,
      loadedAt: Date.now(),
    };
  };

  const watcher = createSourceWatcher(() => {
    const config = store.getConfig();
    const sources = resolveAllSources(config.sources ?? [], config.sourceOverrides ?? {});
    const nextFingerprint = computeSourcesFingerprint(sources);
    if (nextFingerprint === lastFingerprint) return;
    lastFingerprint = nextFingerprint;
    publish();
  }, bb.log);

  const initialConfig = store.getConfig();
  buildSnapshot(initialConfig);
  watcher.sync(initialConfig.sources ?? []);

  bb.onDispose(() => {
    watcher.close();
  });

  bb.rpc.register(cssSnippetsRpcContract, {
    async getConfig() {
      return store.getConfig();
    },
    async getSnapshot() {
      return buildSnapshot();
    },
    async saveConfig(input) {
      const saved = store.saveConfig(input);
      watcher.sync(saved.sources ?? []);
      publish();
      return saved;
    },
    async saveSources(input) {
      const saved = store.saveSources(input);
      const snapshot = buildSnapshot(saved);
      watcher.sync(saved.sources ?? []);
      publish();
      return snapshot;
    },
    async refreshSources() {
      const prev = lastFingerprint;
      const snapshot = buildSnapshot();
      watcher.sync(snapshot.config.sources ?? []);
      if (lastFingerprint !== prev) publish();
      return snapshot;
    },
    async importConfig(input) {
      const imported = store.importConfig(input.json);
      watcher.sync(imported.sources ?? []);
      publish();
      return imported;
    },
  });

  bb.log.info("loaded — CSS snippet store and external source loader ready");
}
