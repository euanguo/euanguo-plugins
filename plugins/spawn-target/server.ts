import type { BbPluginApi, PluginMentionTrigger } from "@get-bb/plugin-sdk";
import { searchSpawnTargets } from "./lib/catalog-search.ts";
import {
  buildSpawnContextBlock,
  decodeSpawnTargetItemId,
  encodeSpawnTargetItemId,
  SPAWN_TARGET_MENTION_PROVIDER_ID,
  type SpawnTargetSettingsSnapshot,
} from "./lib/target-spec.ts";
import { createCatalogService } from "./server/catalog.ts";
import {
  isCallerDisconnectOrAbortError,
  isTransientLoopbackError,
} from "./server/loopback-retry.ts";
import { registerSpawnTargetCli } from "./server/cli.ts";
import {
  settingsSnapshotSchema,
  spawnTargetRpcContract,
} from "./server/contract.ts";
import { registerSpawnTargetAgentSurface } from "./server/spawn-tool.ts";
import { createSpawnTargetStore } from "./server/store.ts";

export { spawnTargetRpcContract } from "./server/contract.ts";

function parseSettingsSnapshot(raw: unknown): SpawnTargetSettingsSnapshot {
  const parsed = settingsSnapshotSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  return {
    mentionTrigger: "!",
    enableSpawnTool: true,
    defaultToolPermissionMode: "inherit",
    enforceStrictChildSpawn: true,
  };
}

function resolveTriggers(
  setting: SpawnTargetSettingsSnapshot["mentionTrigger"],
): readonly PluginMentionTrigger[] {
  if (setting === "both") return ["!", "~"];
  if (setting === "~") return ["~"];
  return ["!"];
}

export default async function plugin(bb: BbPluginApi) {
  const settingsHandle = bb.settings.define({
    mentionTrigger: {
      type: "select",
      label: "Quick mention trigger symbol",
      description:
        "Composer symbol that opens quick Spawn Target search (reload plugin to apply trigger changes; @ is reserved for files & threads).",
      options: ["!", "~", "both"],
      experimental_optionLabels: {
        "!": "! (exclamation — recommended)",
        "~": "~ (tilde)",
        both: "! and ~",
      },
      default: "!",
    },
    enableSpawnTool: {
      type: "boolean",
      label: "Register spawn_configured_thread agent tool",
      description:
        "Expose a dedicated BB child-thread spawn tool with provider/model/reasoningLevel/serviceTier parameters in addition to `bb thread spawn`.",
      default: true,
    },
    defaultToolPermissionMode: {
      type: "select",
      label: "Tool child permission mode",
      description:
        "Default permission mode used when an agent calls spawn_configured_thread without an explicit override.",
      options: ["inherit", "accept-edits", "auto", "full"],
      experimental_optionLabels: {
        inherit: "Inherit parent thread mode",
        "accept-edits": "Accept edits",
        auto: "Auto",
        full: "Full access",
      },
      default: "inherit",
    },
    enforceStrictChildSpawn: {
      type: "boolean",
      label: "Prohibit native subagent fallback",
      description:
        "Instruct the parent agent never to substitute built-in provider subagents when a Spawn Target mention is present.",
      default: true,
    },
  });

  let currentSettings: SpawnTargetSettingsSnapshot = parseSettingsSnapshot(
    await settingsHandle.get(),
  );

  settingsHandle.onChange((next) => {
    currentSettings = parseSettingsSnapshot(next);
    bb.rpc.experimental_invalidate(["spawn-target-state"]);
    bb.realtime.publish("state-changed", null);
  });

  const getSettings = (): SpawnTargetSettingsSnapshot => currentSettings;

  const store = createSpawnTargetStore(bb, () => {
    bb.rpc.experimental_invalidate(["spawn-target-state"]);
    bb.realtime.publish("state-changed", null);
  });

  const catalog = createCatalogService(bb, {
    onCatalogUpdated: ({ scopeKey, fetchedAt }) => {
      bb.rpc.experimental_invalidate(["spawn-target-catalog"]);
      bb.realtime.publish("catalog-updated", { scopeKey, fetchedAt });
    },
  });

  await catalog.warmFromKv();

  let startupWarmTimer: ReturnType<typeof setTimeout> | null = null;
  if (!catalog.hasCachedPrimary()) {
    startupWarmTimer = setTimeout(() => {
      startupWarmTimer = null;
      void catalog.getCatalog().catch(() => undefined);
    }, 800);
    if (typeof startupWarmTimer.unref === "function") {
      startupWarmTimer.unref();
    }
  }

  bb.rpc.register(spawnTargetRpcContract, {
    state_get: async () => {
      const [presets, recents] = await Promise.all([
        store.getPresets(),
        store.getRecents(),
      ]);
      return {
        presets,
        recents,
        settings: getSettings(),
      };
    },

    catalog_get: async (input, ctx) =>
      catalog.getCatalog({
        threadId: input.threadId ?? null,
        projectId: input.projectId ?? null,
        environmentId: input.environmentId ?? null,
        forceRefresh: Boolean(input.forceRefresh),
        signal: ctx.experimental_signal,
      }),

    record_recent: async ({ spec }) => ({
      recents: await store.recordRecent(spec),
    }),

    preset_upsert: async (input) => store.upsertPreset(input),

    preset_remove: async ({ id }) => store.removePreset(id),

    preset_toggle: async (input) => store.togglePreset(input),

    recent_clear: async () => ({
      recents: await store.clearRecents(),
    }),
  });

  bb.ui.registerMentionProvider({
    id: SPAWN_TARGET_MENTION_PROVIDER_ID,
    label: "子线程模型 (Spawn Target)",
    triggers: resolveTriggers(currentSettings.mentionTrigger),
    async search(ctx) {
      if (ctx.experimental_signal.aborted) return [];
      let catalogData: Awaited<ReturnType<typeof catalog.getCatalog>>;
      let presets: Awaited<ReturnType<typeof store.getPresets>>;
      let recents: Awaited<ReturnType<typeof store.getRecents>>;
      try {
        [catalogData, presets, recents] = await Promise.all([
          catalog.getCatalog({
            threadId: ctx.threadId,
            projectId: ctx.projectId,
            signal: ctx.experimental_signal,
          }),
          store.getPresets(),
          store.getRecents(),
        ]);
      } catch (error) {
        if (
          isCallerDisconnectOrAbortError(error, ctx.experimental_signal) ||
          isTransientLoopbackError(error)
        ) {
          bb.log.debug?.(
            `spawn-target mention search degraded gracefully: ${String(error)}`,
          );
          return [];
        }
        throw error;
      }

      if (ctx.experimental_signal.aborted) return [];

      const matches = searchSpawnTargets({
        providers: catalogData.providers,
        presets,
        recents,
        query: ctx.query,
        limit: ctx.query.trim() ? 12 : 10,
      });

      return matches.map((item) => ({
        id: encodeSpawnTargetItemId(item.spec),
        title: item.title,
        subtitle: item.subtitle,
      }));
    },
    resolve(itemId) {
      const spec = decodeSpawnTargetItemId(itemId);
      if (!spec) {
        throw new Error(
          `Invalid Spawn Target reference "${itemId}". Re-insert the target pill from the picker.`,
        );
      }
      const settings = getSettings();
      // Best-effort LRU update in the background without delaying send.
      void store.recordRecent(spec).catch(() => undefined);
      return {
        context: buildSpawnContextBlock(spec, {
          strictChildSpawn: settings.enforceStrictChildSpawn,
          includeNativeTool: settings.enableSpawnTool,
        }),
      };
    },
  });

  registerSpawnTargetAgentSurface({
    bb,
    catalog,
    store,
    getSettings,
  });

  registerSpawnTargetCli({
    bb,
    catalog,
    store,
  });

  bb.onDispose(() => {
    if (startupWarmTimer !== null) {
      clearTimeout(startupWarmTimer);
      startupWarmTimer = null;
    }
    catalog.dispose();
  });

  bb.log.info("spawn-target plugin loaded");
}
