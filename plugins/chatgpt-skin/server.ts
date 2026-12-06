// bb-plugin-chatgpt-skin — backend entry.
//
// Contributes the declarative ChatGPT palette (`bb.themes`) plus SQLite-backed
// persistence and RPC handlers for the ChatGPT Skin settings page (29 official
// presets, 8 ChatGPT accents, and custom theme studio).
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { CHATGPT_THEME_ID, SKIN_CONFIG_CHANNEL } from "./lib/constants.ts";
import { chatgptSkinRpcContract } from "./server/contract.ts";
import { SKIN_STORE_MIGRATION, createSkinConfigStore } from "./server/store.ts";
import { createPluginManagedThemeSync } from "./server/theme-sync.ts";

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [SKIN_STORE_MIGRATION]);
  const store = createSkinConfigStore(db, bb.log);
  const themeSync = createPluginManagedThemeSync(bb);

  bb.rpc.register(chatgptSkinRpcContract, {
    async getConfig() {
      return store.getConfig();
    },
    async saveConfig(input) {
      const saved = store.saveConfig(input);
      const syncResult = await themeSync
        .syncConfig(() => store.getConfig())
        .catch((error) => {
          bb.log.warn(
            `chatgpt-skin: managed theme sync failed on save: ${String(error)}`,
          );
          return null;
        });
      if (syncResult && !syncResult.synced && syncResult.error) {
        bb.log.warn(
          `chatgpt-skin: managed theme sync returned error on save: ${syncResult.error}`,
        );
      }
      bb.realtime.publish(SKIN_CONFIG_CHANNEL, { updatedAt: saved.updatedAt });
      return saved;
    },
    async resetConfig(input) {
      const reset = store.resetConfig(input);
      const syncResult = await themeSync
        .syncConfig(() => store.getConfig())
        .catch((error) => {
          bb.log.warn(
            `chatgpt-skin: managed theme sync failed on reset: ${String(error)}`,
          );
          return null;
        });
      if (syncResult && !syncResult.synced && syncResult.error) {
        bb.log.warn(
          `chatgpt-skin: managed theme sync returned error on reset: ${syncResult.error}`,
        );
      }
      bb.realtime.publish(SKIN_CONFIG_CHANNEL, { updatedAt: reset.updatedAt });
      return reset;
    },
    async activateTheme() {
      const result = await themeSync.syncConfig(() => store.getConfig(), {
        forceActivate: true,
      });
      if (!result.synced && result.error) {
        throw new Error(result.error);
      }
      return { activeThemeId: result.activeThemeId ?? CHATGPT_THEME_ID };
    },
    async syncActiveTheme() {
      const result = await themeSync.syncConfig(() => store.getConfig());
      return {
        synced: result.synced,
        activeThemeId: result.activeThemeId,
        ...(result.error ? { error: result.error } : {}),
      };
    },
  });

  // Keep BB's managed custom theme files & active code theme synchronized on
  // startup / plugin reload without blocking plugin boot.
  void themeSync.syncConfig(() => store.getConfig()).catch((error) => {
    bb.log.warn(`chatgpt-skin: startup theme sync skipped: ${String(error)}`);
  });

  bb.log.info("loaded — ChatGPT Skin palette + custom theme studio ready");
}
