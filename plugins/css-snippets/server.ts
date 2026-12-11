// bb-plugin-css-snippets — backend entry.
//
// Owns one SQLite document holding the user's CSS snippets plus the master
// switch, and exposes it to the frontend over RPC. The frontend injects the
// composed stylesheet; the server never touches the DOM.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { CONFIG_CHANNEL } from "./lib/constants.ts";
import { cssSnippetsRpcContract } from "./server/contract.ts";
import {
  SNIPPETS_STORE_MIGRATION,
  createCssSnippetsStore,
} from "./server/store.ts";

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [SNIPPETS_STORE_MIGRATION]);
  const store = createCssSnippetsStore(db, bb.log);

  const publish = () => {
    bb.realtime.publish(CONFIG_CHANNEL, { updatedAt: Date.now() });
  };

  bb.rpc.register(cssSnippetsRpcContract, {
    async getConfig() {
      return store.getConfig();
    },
    async saveConfig(input) {
      const saved = store.saveConfig(input);
      publish();
      return saved;
    },
    async importConfig(input) {
      const imported = store.importConfig(input.json);
      publish();
      return imported;
    },
  });

  bb.log.info("loaded — CSS snippet store ready");
}
