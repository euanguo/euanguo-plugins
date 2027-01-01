import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { EXTRA_PSTACK_KNOWN_IDS, KNOWN_SKILL_IDS } from "./lib/catalog.ts";
import { potetoGuideRpcContract } from "./server/contract.ts";
import { createPrefsStore } from "./server/prefs-store.ts";
import { scanPotetoInstallStatus } from "./server/skill-status.ts";

export { potetoGuideRpcContract } from "./server/contract.ts";

const VALID_SKILL_ID_SET: ReadonlySet<string> = new Set(KNOWN_SKILL_IDS);

export default async function plugin(bb: BbPluginApi) {
  const prefsStore = createPrefsStore({
    kv: bb.storage.kv,
    validSkillIds: VALID_SKILL_ID_SET,
  });

  bb.rpc.register(potetoGuideRpcContract, {
    catalog_status: async () =>
      scanPotetoInstallStatus({
        dataDir: bb.server.experimental_dataDir,
        knownSkillIds: KNOWN_SKILL_IDS,
        knownExtraPstackIds: EXTRA_PSTACK_KNOWN_IDS,
      }),

    prefs_get: async () => prefsStore.get(),

    prefs_set: async (input) => {
      const saved = await prefsStore.set(input);
      bb.rpc.experimental_invalidate(["poteto-guide-prefs"]);
      bb.realtime.publish("prefs-changed", null);
      return saved;
    },
  });

  bb.log.info("poteto-guide plugin loaded");
}
