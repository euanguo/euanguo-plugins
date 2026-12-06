// bb-plugin-chatgpt-skin — backend entry.
//
// Contributes the declarative ChatGPT palette (`bb.themes`) plus SQLite-backed
// persistence and RPC handlers for the ChatGPT Skin settings page (29 official
// presets, 8 ChatGPT accents, and custom theme studio).
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { SKIN_CONFIG_CHANNEL } from "./lib/constants.ts";
import { chatgptSkinRpcContract } from "./server/contract.ts";
import { SKIN_STORE_MIGRATION, createSkinConfigStore } from "./server/store.ts";

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [SKIN_STORE_MIGRATION]);
  const store = createSkinConfigStore(db);

  bb.rpc.register(chatgptSkinRpcContract, {
    async getConfig() {
      return store.getConfig();
    },
    async saveConfig(input) {
      const saved = store.saveConfig(input);
      bb.realtime.publish(SKIN_CONFIG_CHANNEL, { updatedAt: saved.updatedAt });
      return saved;
    },
    async resetConfig(input) {
      const reset = store.resetConfig(input);
      bb.realtime.publish(SKIN_CONFIG_CHANNEL, { updatedAt: reset.updatedAt });
      return reset;
    },
  });

  bb.log.info("loaded — ChatGPT Skin palette + custom theme studio ready");
}
