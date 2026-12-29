import {
  cliCommand,
  defineCli,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { gangwayHostContract, gangwayHostSignals } from "./src/shared/contract.ts";
import {
  DEFAULT_IGNORE_GLOBS,
  DEFAULT_MAX_FILE_MB,
  DEFAULT_WIRE_GUARD_MB,
  METERED_WIRE_GUARD_MB,
} from "./src/shared/policy-rules.ts";
import { gangwayUiContract } from "./src/shared/rpc-contract.ts";

export { gangwayHostContract, gangwayHostSignals } from "./src/shared/contract.ts";
export { gangwayUiContract } from "./src/shared/rpc-contract.ts";

const GANGWAY_MENTION_PROVIDER_ID = "gangway-peer";

function notImplemented(method: string): never {
  throw new Error(`NOT_IMPLEMENTED_YET: UI RPC "${method}" is scheduled for Wave 2.`);
}

export default async function plugin(bb: BbPluginApi): Promise<void> {
  const settings = bb.settings.define({
    throttleProfile: {
      type: "select",
      label: "Transfer throttle profile",
      description:
        "Adaptive speed control preset. `auto` runs full speed on LAN and backs off on relayed/WAN links.",
      options: ["auto", "lan-fast", "metered-cellular", "relay-safe"],
      experimental_optionLabels: {
        auto: "Auto (adaptive)",
        "lan-fast": "LAN Fast (unthrottled)",
        "metered-cellular": "Metered Cellular (5 MiB guard)",
        "relay-safe": "Relay Safe (low bufferbloat)",
      },
      default: "auto",
    },
    wireGuardMb: {
      type: "number",
      label: "Wire guard threshold (MiB)",
      description:
        "Soft confirmation threshold for estimated total wire bytes on normal links.",
      default: DEFAULT_WIRE_GUARD_MB,
    },
    meteredWireGuardMb: {
      type: "number",
      label: "Metered wire guard threshold (MiB)",
      description:
        "Soft confirmation threshold when using metered-cellular mode.",
      default: METERED_WIRE_GUARD_MB,
    },
    maxFileMb: {
      type: "number",
      label: "Max single file size (MiB)",
      description: "Safety ceiling for individual working-tree delta files.",
      default: DEFAULT_MAX_FILE_MB,
    },
    defaultIgnoreGlobs: {
      type: "string",
      label: "Extra ignore globs",
      description: "Newline-separated globs excluded from working-tree deltas.",
      experimental_multiline: true,
      default: DEFAULT_IGNORE_GLOBS.join("\n"),
    },
    allowedCloneRoots: {
      type: "string",
      label: "Allowed clone roots",
      description:
        "Newline-separated absolute directories permitted as migration/clone targets.",
      experimental_multiline: true,
      default: "",
    },
  });

  const currentSettings = await settings.get();
  const hostClient = bb.hosts.experimental_client({
    contract: gangwayHostContract,
    experimental_signals: gangwayHostSignals,
  });

  bb.rpc.register(gangwayUiContract, {
    topologyGet: () => ({
      machines: [],
      repos: [],
      scannedAtMs: Date.now(),
      stale: true,
    }),
    threadRepoSummary: () => ({
      repoKey: null,
      localInstance: null,
      peers: [],
      binding: null,
      stale: true,
    }),
    threadPeerBindingGet: () => ({ binding: null }),
    threadPeerBindingSet: () => notImplemented("threadPeerBindingSet"),
    diffGet: () => notImplemented("diffGet"),
    transferStart: () => notImplemented("transferStart"),
    jobsList: () => ({ jobs: [] }),
    jobControl: () => notImplemented("jobControl"),
    worktreesList: () => ({ worktrees: [] }),
    worktreeCleanup: () => notImplemented("worktreeCleanup"),
    trafficLedgerGet: (input) => ({
      windowDays: input.windowDays ?? 30,
      totalJobs: 0,
      totalRawBytes: 0,
      totalWireBytes: 0,
      savedBytes: 0,
      byHostPair: [],
      recentEntries: [],
    }),
    machineConfigGet: () => ({ machines: [] }),
    machineConfigSet: () => notImplemented("machineConfigSet"),
  });

  bb.ui.registerMentionProvider({
    id: GANGWAY_MENTION_PROVIDER_ID,
    label: "Gangway Peer",
    triggers: ["@"],
    search: () => [],
    resolve: (itemId) => ({
      context: `gangway_peer: ${itemId} (M0 skeleton — live peer resolution arrives in Wave 2)`,
    }),
  });

  bb.cli.register(
    defineCli({
      name: "gangway",
      summary: "Multi-machine repo topology, incremental sync, and migration",
      commands: {
        status: cliCommand({
          summary: "Show Gangway skeleton status and active settings",
          options: {
            json: { type: "boolean", description: "Emit JSON output" },
          },
          async run(input) {
            const latest = await settings.get().catch(() => currentSettings);
            const payload = {
              plugin: "gangway",
              milestone: "M0",
              hostClientReady: typeof hostClient.call === "function",
              throttleProfile: latest.throttleProfile,
              wireGuardMb: latest.wireGuardMb,
              meteredWireGuardMb: latest.meteredWireGuardMb,
              maxFileMb: latest.maxFileMb,
            };
            if (input.options.json) {
              return { exitCode: 0, stdout: JSON.stringify(payload, null, 2) };
            }
            return {
              exitCode: 0,
              stdout: [
                `gangway: M0 skeleton`,
                `throttleProfile: ${payload.throttleProfile}`,
                `wireGuardMb: ${payload.wireGuardMb} (metered: ${payload.meteredWireGuardMb})`,
                `maxFileMb: ${payload.maxFileMb}`,
              ].join("\n"),
            };
          },
        }),
      },
    }),
  );

  const disposeWorkerExit = hostClient.experimental_onWorkerExit(() => {
    /* Wave 2 will mark in-flight host jobs as interrupted here. */
  });

  bb.onDispose(() => {
    disposeWorkerExit();
  });

  bb.log.info("Gangway M0 skeleton loaded");
}
