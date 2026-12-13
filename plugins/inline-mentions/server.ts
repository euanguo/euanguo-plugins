import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { CONFIG_CHANNEL } from "./lib/constants.ts";
import { inlineMentionsRpcContract } from "./server/contract.ts";
import {
  INLINE_MENTIONS_STORE_MIGRATION,
  createInlineMentionsStore,
} from "./server/store.ts";

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [INLINE_MENTIONS_STORE_MIGRATION]);
  const store = createInlineMentionsStore(db, bb.log);

  const publish = () => {
    bb.realtime.publish(CONFIG_CHANNEL, { updatedAt: Date.now() });
  };

  bb.rpc.register(inlineMentionsRpcContract, {
    async getConfig() {
      return store.getConfig();
    },
    async saveConfig(input) {
      const saved = store.saveConfig(input);
      publish();
      return saved;
    },
    async resetConfig() {
      const reset = store.resetConfig();
      publish();
      return reset;
    },
  });

  bb.log.info("loaded — inline mention styling ready");
}
