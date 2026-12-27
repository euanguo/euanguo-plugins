// bb-plugin-css-snippets — backend entry.
//
// Owns one SQLite document holding the user's local CSS snippets, external
// source paths / HTTPS URLs, local per-snippet overrides, and master switch,
// plus a separate `remote_cache_v1` entry for offline-safe HTTPS snapshots.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { CONFIG_CHANNEL } from "./lib/constants.ts";
import { isRemoteSourcePath, orderSources } from "./lib/snippets.ts";
import type {
  CssSnippetSource,
  CssSnippetsConfig,
  CssSnippetsSnapshot,
  ResolvedCssSource,
} from "./lib/types.ts";
import { cssSnippetsRpcContract } from "./server/contract.ts";
import { applyOverridesToSource } from "./server/manifest.ts";
import { resolveRemoteCssSource } from "./server/remote-sources.ts";
import {
  computeSourcesFingerprint,
  createSourceWatcher,
  resolveCssSource,
} from "./server/sources.ts";
import {
  SNIPPETS_STORE_MIGRATION,
  createCssSnippetsStore,
} from "./server/store.ts";

function placeholderRemoteSource(source: CssSnippetSource): ResolvedCssSource {
  return {
    id: source.id,
    path: source.path,
    resolvedPath: source.path,
    label: source.label.trim() || source.path,
    kind: "url",
    enabled: source.enabled,
    watch: source.watch,
    order: source.order,
    manifests: [],
    snippets: [],
    warnings: ["正在等待首次远程拉取…"],
    error: null,
    fromCache: false,
  };
}

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [SNIPPETS_STORE_MIGRATION]);
  const store = createCssSnippetsStore(db, bb.log);

  let disposed = false;
  let lastFingerprint = "";
  let remoteCache = store.getRemoteCache();
  const disposeController = new AbortController();

  const publish = () => {
    if (!disposed) {
      bb.realtime.publish(CONFIG_CHANNEL, { updatedAt: Date.now() });
    }
  };

  const resolveSnapshotSync = (
    config: CssSnippetsConfig = store.getConfig(),
  ): CssSnippetsSnapshot => {
    const overrides = config.sourceOverrides ?? {};
    const ordered = orderSources(config.sources ?? []);
    const sources: ResolvedCssSource[] = ordered.map((source) => {
      if (isRemoteSourcePath(source.path)) {
        const cached = remoteCache[source.id];
        if (cached && cached.path === source.path) {
          return applyOverridesToSource(cached, source, overrides);
        }
        return placeholderRemoteSource(source);
      }
      return resolveCssSource(source, overrides);
    });
    lastFingerprint = computeSourcesFingerprint(sources);
    return {
      config,
      sources,
      loadedAt: Date.now(),
    };
  };

  const refreshRemoteSources = async (
    config: CssSnippetsConfig,
    targetIds?: Set<string>,
  ): Promise<boolean> => {
    const overrides = config.sourceOverrides ?? {};
    const remoteTargets = orderSources(config.sources ?? []).filter(
      (source) =>
        source.enabled &&
        isRemoteSourcePath(source.path) &&
        (!targetIds || targetIds.has(source.id)),
    );
    if (remoteTargets.length === 0) return false;

    const prevFingerprint = lastFingerprint;
    const nextCache: Record<string, ResolvedCssSource> = { ...remoteCache };

    await Promise.all(
      remoteTargets.map(async (source) => {
        const fetched = await resolveRemoteCssSource(source, overrides, {
          signal: disposeController.signal,
        });
        if (disposed) return;
        const prevEntry = remoteCache[source.id];
        if (!fetched.error) {
          nextCache[source.id] = fetched;
        } else if (prevEntry && prevEntry.path === source.path && !prevEntry.error) {
          nextCache[source.id] = {
            ...prevEntry,
            fromCache: true,
            warnings: [
              ...prevEntry.warnings.filter((w) => !w.startsWith("刷新失败，已沿用上次缓存：")),
              `刷新失败，已沿用上次缓存：${fetched.error}`,
            ],
          };
        } else {
          nextCache[source.id] = fetched;
        }
      }),
    );

    if (disposed) return false;
    remoteCache = nextCache;
    store.setRemoteCache(remoteCache);
    resolveSnapshotSync(store.getConfig());
    return lastFingerprint !== prevFingerprint;
  };

  const syncLocalWatchers = (config: CssSnippetsConfig) => {
    watcher.sync(
      (config.sources ?? []).filter((source) => !isRemoteSourcePath(source.path)),
    );
  };

  const watcher = createSourceWatcher(() => {
    const prev = lastFingerprint;
    resolveSnapshotSync(store.getConfig());
    if (lastFingerprint !== prev) publish();
  }, bb.log);

  const initialConfig = store.getConfig();
  resolveSnapshotSync(initialConfig);
  syncLocalWatchers(initialConfig);
  void refreshRemoteSources(initialConfig)
    .then((changed) => {
      if (changed) publish();
    })
    .catch((error) => {
      bb.log.warn(`css-snippets: background remote refresh failed: ${String(error)}`);
    });

  bb.onDispose(() => {
    disposed = true;
    disposeController.abort(new Error("plugin disposed"));
    watcher.close();
  });

  bb.rpc.register(cssSnippetsRpcContract, {
    async getConfig() {
      return store.getConfig();
    },
    async getSnapshot() {
      return resolveSnapshotSync();
    },
    async saveConfig(input) {
      const saved = store.saveConfig(input);
      syncLocalWatchers(saved);
      publish();
      return saved;
    },
    async saveSources(input) {
      const saved = store.saveSources(input);
      remoteCache = store.getRemoteCache();
      const missingOrRepointed = new Set<string>();
      for (const source of saved.sources ?? []) {
        if (!source.enabled || !isRemoteSourcePath(source.path)) continue;
        const cached = remoteCache[source.id];
        if (!cached || cached.path !== source.path) {
          missingOrRepointed.add(source.id);
        }
      }
      if (missingOrRepointed.size > 0) {
        await refreshRemoteSources(saved, missingOrRepointed);
      }
      const snapshot = resolveSnapshotSync(saved);
      syncLocalWatchers(saved);
      publish();
      return snapshot;
    },
    async refreshSources() {
      const config = store.getConfig();
      const prev = lastFingerprint;
      await refreshRemoteSources(config);
      const snapshot = resolveSnapshotSync(config);
      syncLocalWatchers(config);
      if (lastFingerprint !== prev) publish();
      return snapshot;
    },
    async importConfig(input) {
      const imported = store.importConfig(input.json);
      syncLocalWatchers(imported);
      publish();
      return imported;
    },
  });

  bb.log.info("loaded — CSS snippet store, local & HTTPS source loader ready");
}
