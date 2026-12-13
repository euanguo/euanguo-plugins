import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { ATMOSPHERE_CONFIG_CHANNEL } from "./lib/constants.ts";
import { importUniversalPack } from "./lib/domain/codex-adapter.ts";
import { detectVisualPluginConflicts } from "./lib/domain/conflict-detector.ts";
import {
  BUILTIN_PACKS,
  encodePackShareCode,
  resolveActivePack,
  type AtmospherePackV1,
  type FxSlotId,
} from "./lib/domain/pack-schema.ts";
import {
  listBbMarketplaceThemesFromSdk,
  listHostThemesFromSdk,
  type BbMarketSdkLike,
} from "./server/bb-market.ts";
import { createAtmosphereCli } from "./server/cli.ts";
import { atmosphereRpcContract } from "./server/contract.ts";
import { ATMOSPHERE_MIGRATIONS } from "./server/db.ts";
import { fetchRemotePackText } from "./server/pack-fetcher.ts";
import { createRepoCatalogService } from "./server/repo-catalog.ts";
import { createAtmosphereStore } from "./server/store.ts";
import { createAtmosphereThemeSync } from "./server/theme-sync.ts";

function getActiveSlots(
  config: ReturnType<ReturnType<typeof createAtmosphereStore>["getConfig"]>,
): Set<FxSlotId> {
  const slots = new Set<FxSlotId>();
  if (config.muted) return slots;
  const pack = resolveActivePack(config);
  const yielded = new Set(config.yieldedSlots);
  if (pack.layers.backdrop.kind !== "none" && !yielded.has("backdrop")) slots.add("backdrop");
  if (pack.layers.frost.enabled && !yielded.has("frost")) slots.add("frost");
  if ((pack.layers.frame.sheen.enabled || pack.layers.frame.agentRim.enabled) && !yielded.has("frame")) {
    slots.add("frame");
  }
  if (pack.layers.composerFx.kind !== "none" && !yielded.has("composerFx")) slots.add("composerFx");
  return slots;
}

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [...ATMOSPHERE_MIGRATIONS]);
  const store = createAtmosphereStore(db, bb.log);
  const repoCatalog = createRepoCatalogService({ db, log: bb.log });
  const themeSync = createAtmosphereThemeSync({
    sdk: bb.sdk,
    log: bb.log,
  });

  async function syncAndBroadcast(options?: {
    activateManagedTheme?: boolean;
    restoreHostTheme?: boolean;
  }) {
    const syncResult = await themeSync
      .syncConfig(() => store.getConfig(), options)
      .catch((error) => {
        bb.log.warn(`atmosphere: managed theme sync failed: ${String(error)}`);
        return null;
      });
    if (syncResult && !syncResult.synced && syncResult.error) {
      bb.log.warn(`atmosphere: managed theme sync warning: ${syncResult.error}`);
    }
    const latest = store.getConfig();
    bb.realtime.publish(ATMOSPHERE_CONFIG_CHANNEL, { updatedAt: latest.updatedAt });
  }

  async function readConflicts() {
    try {
      const listed = await bb.sdk.plugins.list();
      const installed = listed.plugins.map((item) => ({
        id: item.id,
        name: item.name,
        enabled: item.enabled,
      }));
      return detectVisualPluginConflicts(installed, getActiveSlots(store.getConfig()));
    } catch {
      return [];
    }
  }

  async function readDetectedTheme(): Promise<{ id: string | null }> {
    try {
      const catalog = await bb.sdk.theme?.catalog();
      return { id: catalog?.active?.themeId ?? null };
    } catch {
      return { id: null };
    }
  }

  bb.rpc.register(atmosphereRpcContract, {
    async getConfig() {
      return store.getConfig();
    },
    async applyPack({ packId, activateTheme }) {
      const { config, changed } = store.applyPack(packId);
      if (changed || activateTheme) {
        await syncAndBroadcast({
          activateManagedTheme: activateTheme,
          restoreHostTheme: packId === "clean-off" && Boolean(activateTheme),
        });
      }
      return config;
    },
    async setMuted({ muted }) {
      const { config, changed } = store.setMuted(muted);
      if (changed) {
        await syncAndBroadcast();
      }
      return config;
    },
    async toggleYieldSlot({ slot, yielded }) {
      const next = store.setSlotYielded(slot, yielded);
      bb.realtime.publish(ATMOSPHERE_CONFIG_CHANNEL, { updatedAt: next.updatedAt });
      return next;
    },
    async importPack({ rawText, nameOverride, apply, activateTheme }) {
      const imported = importUniversalPack(rawText, nameOverride);
      if (!imported.ok) {
        throw new Error(`${imported.code}: ${imported.message}`);
      }
      const enriched: AtmospherePackV1 = {
        ...imported.pack,
        source: imported.pack.source ?? {
          kind: imported.format === "atmosphere-share" ? "share-code" : "local-import",
        },
      };
      const nextConfig = store.upsertSavedPack(enriched, apply ?? false);
      await syncAndBroadcast({ activateManagedTheme: activateTheme ?? apply ?? false });
      return {
        format: imported.format,
        pack: enriched,
        diagnostics: imported.diagnostics,
        config: nextConfig,
      };
    },
    async fetchRemotePack({ url, nameOverride, apply, activateTheme }) {
      const fetched = await fetchRemotePackText(url);
      if (!fetched.ok) {
        throw new Error(`${fetched.code}: ${fetched.message}`);
      }
      const imported = importUniversalPack(fetched.text, {
        nameOverride,
        fallbackName: fetched.filenameHint ?? undefined,
      });
      if (!imported.ok) {
        throw new Error(`${imported.code}: ${imported.message}`);
      }
      const enriched: AtmospherePackV1 = {
        ...imported.pack,
        source: {
          kind: "github-repo",
          url: fetched.finalUrl.slice(0, 512),
        },
      };
      const nextConfig = store.upsertSavedPack(enriched, apply ?? false);
      await syncAndBroadcast({ activateManagedTheme: activateTheme ?? apply ?? false });
      return {
        format: imported.format,
        pack: enriched,
        diagnostics: imported.diagnostics,
        config: nextConfig,
      };
    },
    async savePack({ pack, activate }) {
      const next = store.upsertSavedPack(pack, activate ?? false);
      await syncAndBroadcast({ activateManagedTheme: activate });
      return next;
    },
    async deletePack({ packId }) {
      const wasActive = store.getConfig().activePackId === packId;
      const next = store.deleteSavedPack(packId);
      await syncAndBroadcast({ restoreHostTheme: wasActive });
      return next;
    },
    async exportShareCode({ packId }) {
      const cfg = store.getConfig();
      const target = [...BUILTIN_PACKS, ...cfg.savedPacks].find((p) => p.id === packId);
      if (!target) {
        throw new Error(`E_PACK_NOT_FOUND: Unknown pack "${packId}"`);
      }
      return { shareCode: encodePackShareCode(target) };
    },
    async getConflicts() {
      const [conflicts, detected] = await Promise.all([
        readConflicts(),
        readDetectedTheme(),
      ]);
      return { conflicts, detectedThemeId: detected.id };
    },
    async listHostThemes() {
      return listHostThemesFromSdk(bb.sdk as unknown as BbMarketSdkLike);
    },
    async applyHostTheme({ themeId }) {
      if (!bb.sdk.theme) {
        throw new Error("E_THEME_API_UNAVAILABLE: Host theme API is unavailable.");
      }
      await bb.sdk.theme.set(themeId);
      const current = store.getConfig();
      const active = resolveActivePack(current);
      // When switching to a native BB theme while an Atmosphere token theme was active,
      // step Atmosphere back to clean-off so the host theme is shown cleanly without fighting tokens.
      const nextConfig =
        active.tokens !== null ? store.applyPack("clean-off").config : current;
      await syncAndBroadcast({ activateManagedTheme: false });
      return { activeThemeId: themeId, config: nextConfig };
    },
    async listRepoSources() {
      return { repos: repoCatalog.listRepos() };
    },
    async addRepoSource({ repo, label, kind }) {
      const added = repoCatalog.addCustomRepo({ repo, label, kind });
      return { repo: added, repos: repoCatalog.listRepos() };
    },
    async removeRepoSource({ repoId }) {
      return { repos: repoCatalog.removeCustomRepo(repoId) };
    },
    async browseThemeMarket({ repoId, forceRefresh }) {
      const res = await repoCatalog.browseRepos({ repoId, forceRefresh });
      return {
        ...res,
        repos: repoCatalog.listRepos(),
      };
    },
    async hydrateMarketSwatches({ items }) {
      const swatches = await repoCatalog.hydrateSwatches(items);
      return { swatches };
    },
    async installMarketTheme({ rawUrl, nameOverride, repo, previewUrl, category, apply }) {
      const fetched = await fetchRemotePackText(rawUrl);
      if (!fetched.ok) {
        throw new Error(`${fetched.code}: ${fetched.message}`);
      }
      const imported = importUniversalPack(fetched.text, {
        nameOverride,
        fallbackName: fetched.filenameHint ?? undefined,
      });
      if (!imported.ok) {
        throw new Error(`${imported.code}: ${imported.message}`);
      }
      const enriched: AtmospherePackV1 = {
        ...imported.pack,
        source: {
          kind: repo ? "t3-market" : "github-repo",
          ...(repo ? { repo: repo.slice(0, 120) } : {}),
          url: fetched.finalUrl.slice(0, 512),
          ...(previewUrl ? { previewUrl: previewUrl.slice(0, 512) } : {}),
          ...(category ? { category: category.slice(0, 48) } : {}),
        },
      };
      const shouldApply = apply ?? true;
      const nextConfig = store.upsertSavedPack(enriched, shouldApply);
      await syncAndBroadcast({ activateManagedTheme: shouldApply });
      return {
        format: imported.format,
        pack: enriched,
        diagnostics: imported.diagnostics,
        config: nextConfig,
      };
    },
    async listBbMarketplaceThemes() {
      const plugins = await listBbMarketplaceThemesFromSdk(
        bb.sdk as unknown as BbMarketSdkLike,
      );
      return { plugins };
    },
    async getBbPluginInstallPlan({ entryId, marketplace }) {
      const catalog = bb.sdk.plugins.catalog;
      const plan = (await catalog.installPlan({
        entryId,
        ...(marketplace ? { marketplace } : {}),
      })) as Record<string, unknown>;
      const entry = (plan.entry ?? {}) as Record<string, unknown>;
      const authorObj = (entry.author ?? {}) as Record<string, unknown>;
      const resolved = plan.resolvedSource as Record<string, unknown> | undefined;
      const sourceSummary =
        typeof resolved?.url === "string"
          ? `${resolved.url}${typeof resolved.ref === "string" ? `@${resolved.ref}` : ""}`
          : typeof resolved?.package === "string"
            ? `npm:${resolved.package}${typeof resolved.resolvedVersion === "string" ? `@${resolved.resolvedVersion}` : ""}`
            : typeof entry.source === "string"
              ? entry.source
              : entryId;
      return {
        entryId,
        marketplace: String(plan.marketplace ?? entry.marketplace ?? marketplace ?? "bb-community"),
        displayName: String(entry.displayName ?? entryId),
        author: String(authorObj.name ?? "Community"),
        sourceSummary,
        requiresConfirmation: Boolean(plan.requiresConfirmation ?? !entry.official),
        ...(resolved ? { confirmedSource: resolved } : {}),
      };
    },
    async installBbPlugin({ entryId, marketplace, confirmedSource }) {
      const catalog = bb.sdk.plugins.catalog;
      const job = await catalog.startInstall({
        entryId,
        ...(marketplace ? { marketplace } : {}),
        ...(confirmedSource
          ? { confirmedSource: confirmedSource as Parameters<typeof catalog.startInstall>[0]["confirmedSource"] }
          : {}),
      });
      return {
        jobId: job.id,
        state: job.state,
        displayName: job.displayName,
      };
    },
  });

  bb.cli.register(
    createAtmosphereCli({
      store,
      readConflicts,
      readDetectedTheme,
      syncAndBroadcast,
    }),
  );

  void themeSync.syncConfig(() => store.getConfig()).catch((error) => {
    bb.log.warn(`atmosphere: startup theme sync skipped: ${String(error)}`);
  });

  bb.log.info("loaded — Atmosphere theme hub & FX runtime ready");
}
