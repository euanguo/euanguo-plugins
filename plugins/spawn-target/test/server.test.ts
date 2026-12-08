import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  experimental_scanPublicSdkOnly,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { decodeSpawnTargetItemId, encodeSpawnTargetItemId } from "../lib/target-spec.ts";
import plugin from "../server.ts";

const PACKAGE_ROOT = path.resolve(import.meta.dirname, "..");

function createSdkStubs(overrides?: {
  onSpawn?: (args: Record<string, unknown>) => void;
}) {
  return {
    threads: {
      get: async ({ threadId }: { threadId: string }) =>
        makeThreadResponse({
          id: threadId,
          projectId: "proj_acme",
          environmentId: "env_main",
        }),
      spawn: async (args: Record<string, unknown>) => {
        overrides?.onSpawn?.(args);
        return makeThreadResponse({
          id: "thr_child_1",
          projectId: "proj_acme",
          environmentId: "env_main",
          parentThreadId: "thr_parent_1",
          providerId: String(args.providerId ?? "codex"),
        });
      },
    },
    providers: {
      list: async () => [
        {
          id: "codex",
          pluginId: "provider-codex",
          displayName: "Codex",
          available: true,
          capabilities: {
            modelCatalogScope: "workspace" as const,
            permissionModes: ["accept-edits", "auto", "full"] as Array<
              "accept-edits" | "auto" | "full"
            >,
            supportsFork: true,
            supportsNativeUserQuestion: false,
            supportsServiceTier: true,
            supportsSessionRewind: false,
            supportsThreadArchive: true,
            supportsThreadRename: true,
          },
          completedTurnDisplay: "collapse" as const,
          composerActions: [],
          logoUrl: null,
          maintenance: { health: false, installation: false, usage: false },
          reasoningLevels: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
            { id: "xhigh", label: "Extra High" },
          ],
          serviceTiers: [
            { id: "default", label: "Default" },
            { id: "fast", label: "Fast" },
          ],
        },
        {
          id: "antigravity-pro",
          pluginId: "antigravity-pro",
          displayName: "Antigravity Pro",
          available: true,
          capabilities: {
            modelCatalogScope: "host" as const,
            permissionModes: ["auto", "full"] as Array<
              "accept-edits" | "auto" | "full"
            >,
            supportsFork: false,
            supportsNativeUserQuestion: false,
            supportsServiceTier: false,
            supportsSessionRewind: false,
            supportsThreadArchive: false,
            supportsThreadRename: false,
          },
          completedTurnDisplay: "collapse" as const,
          composerActions: [],
          logoUrl: null,
          maintenance: { health: false, installation: false, usage: false },
          reasoningLevels: [{ id: "high", label: "High" }],
        },
      ],
      models: async ({ providerId }: { providerId?: string }) => {
        if (providerId === "antigravity-pro") {
          return {
            modelLoadError: null,
            permissionCeiling: "full" as const,
            providers: [],
            selectedOnlyModels: [],
            models: [
              {
                id: "gemini-4-neon",
                model: "gemini-4-neon",
                displayName: "Gemini 4 Neon",
                description: "Deep research",
                isDefault: true,
                reasoningDiscovery: "known" as const,
                defaultReasoningEffort: "high",
                supportedReasoningEfforts: [
                  { reasoningEffort: "medium", description: "Medium" },
                  { reasoningEffort: "high", description: "High" },
                  { reasoningEffort: "xhigh", description: "Extra" },
                ],
                supportedServiceTiers: [],
              },
            ],
          };
        }
        return {
          modelLoadError: null,
          permissionCeiling: "full" as const,
          providers: [],
          selectedOnlyModels: [],
          models: [
            {
              id: "auto/gpt-6.1-sol",
              model: "auto/gpt-6.1-sol",
              displayName: "GPT-6.1 Sol",
              description: "Coding flagship",
              isDefault: true,
              reasoningDiscovery: "known" as const,
              defaultReasoningEffort: "high",
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "Low" },
                { reasoningEffort: "high", description: "High" },
                { reasoningEffort: "xhigh", description: "Extra" },
              ],
              supportedServiceTiers: [
                { id: "default", label: "Default" },
                { id: "fast", label: "Fast" },
              ],
            },
          ],
        };
      },
    },
  };
}

describe("spawn-target server plugin", () => {
  it("uses only public SDK imports", () => {
    const scan = experimental_scanPublicSdkOnly(PACKAGE_ROOT, {
      allow: [
        /^react$/,
        /^react-dom$/,
        /^@bb-ui\//,
        /^@radix-ui\//,
        /^clsx$/,
        /^tailwind-merge$/,
        /^class-variance-authority$/,
        /^@testing-library\/react$/,
        /^vitest(\/config)?$/,
      ],
    });
    expect(scan.violations).toEqual([]);
    expect(scan.privateDependencies).toEqual([]);
  });

  it("registers mention provider, RPCs, agent tool, and CLI, and drives full lifecycle", async () => {
    const spawnedCalls: Array<Record<string, unknown>> = [];
    const { bb, harness } = createFakePluginHost({
      pluginId: "spawn-target",
      agentSkillIds: ["spawn-target"],
      sdk: createSdkStubs({
        onSpawn: (args) => spawnedCalls.push(args),
      }) as never,
    });
    await plugin(bb);

    expect(harness.inspection.registrations.rpcMethods).toEqual(
      expect.arrayContaining([
        "state_get",
        "catalog_get",
        "record_recent",
        "preset_upsert",
        "preset_remove",
        "preset_toggle",
        "recent_clear",
      ]),
    );
    expect(
      harness.inspection.registrations.agentTools.map((t) => t.name),
    ).toContain("spawn_configured_thread");
    expect(harness.inspection.registrations.cli?.name).toBe("spawn-target");

    const mentionProvider = harness.inspection.registrations.mentionProviders.find(
      (p) => p.id === "target",
    );
    expect(mentionProvider).toBeDefined();
    expect(mentionProvider?.triggers).toEqual(["!"]);

    // 1. Mention search scopes via threadId -> environmentId and finds codex sol xhigh fast
    const controller = new AbortController();
    const mentionItems = await mentionProvider!.search({
      trigger: "!",
      query: "codex sol xh fast",
      projectId: "proj_acme",
      threadId: "thr_parent_1",
      experimental_signal: controller.signal,
    });
    expect(mentionItems.length).toBeGreaterThan(0);
    const decoded = decodeSpawnTargetItemId(mentionItems[0]!.id);
    expect(decoded).toEqual({
      providerId: "codex",
      model: "auto/gpt-6.1-sol",
      reasoningLevel: "xhigh",
      serviceTier: "fast",
    });

    // 2. Resolving mention produces explicit agent-only contract & rejects invalid itemId
    const resolved = await mentionProvider!.resolve(mentionItems[0]!.id);
    expect(resolved.context).toContain("providerId: codex");
    expect(resolved.context).toContain("--service-tier fast");
    expect(resolved.context).toContain("spawn_configured_thread");

    await expect(
      Promise.resolve().then(() => mentionProvider!.resolve("bad-id")),
    ).rejects.toThrow();

    // 3. Presets CRUD & duplicate alias enforcement via RPC
    const pinned = (await harness.behavior.callRpc("preset_upsert", {
      alias: "sol",
      label: "Primary coder",
      spec: {
        providerId: "codex",
        model: "auto/gpt-6.1-sol",
        reasoningLevel: "xhigh",
      },
    })) as { preset: { id: string; alias?: string }; presets: unknown[] };
    expect(pinned.preset.alias).toBe("sol");

    await expect(
      harness.behavior.callRpc("preset_upsert", {
        alias: "SOL",
        spec: {
          providerId: "antigravity-pro",
          model: "gemini-4-neon",
          reasoningLevel: "high",
        },
      }),
    ).rejects.toThrow(/Alias/i);

    // 4. Native tool spawns BB child thread inheriting parent project/environment
    const toolResult = await harness.behavior.callAgentTool(
      "spawn_configured_thread",
      {
        prompt: "Audit authentication boundary",
        providerId: "antigravity-pro",
        model: "gemini-4-neon",
        reasoningLevel: "xhigh",
      },
      { threadId: "thr_parent_1", projectId: "proj_acme" },
    );
    expect(String(toolResult)).toContain("@thread:thr_child_1");
    expect(spawnedCalls).toHaveLength(1);
    expect(spawnedCalls[0]).toMatchObject({
      projectId: "proj_acme",
      parentThreadId: "thr_parent_1",
      providerId: "antigravity-pro",
      model: "gemini-4-neon",
      reasoningLevel: "xhigh",
      environment: { type: "reuse", environmentId: "env_main" },
    });

    // 5. configure() follows enableSpawnTool setting
    const cfgOn = await harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext(),
    );
    expect(cfgOn.tools.map((t) => t.name)).toContain("spawn_configured_thread");
    await harness.behavior.setSettings({ enableSpawnTool: false });
    const cfgOff = await harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext(),
    );
    expect(cfgOff.tools).toEqual([]);

    // 6. CLI search & pin/unpin work cleanly
    const cliSearch = await harness.behavior.runCli([
      "search",
      "agy neon",
      "--json",
    ]);
    expect(cliSearch.exitCode).toBe(0);
    expect(cliSearch.stdout).toContain("gemini-4-neon");

    const cliPin = await harness.behavior.runCli([
      "pin",
      "--provider",
      "antigravity-pro",
      "--model",
      "gemini-4-neon",
      "--reasoning",
      "high",
      "--alias",
      "agy",
    ]);
    expect(cliPin.exitCode).toBe(0);

    const cliUnpin = await harness.behavior.runCli(["unpin", "agy"]);
    expect(cliUnpin.exitCode).toBe(0);

    // Verify encodeSpawnTargetItemId works cleanly for manual reference
    expect(
      encodeSpawnTargetItemId({
        providerId: "codex",
        model: "auto/gpt-6.1-sol",
        reasoningLevel: "high",
      }),
    ).toMatch(/^st1_/);

    await harness.lifecycle.dispose();
  });

  it("retains up to 32 recents and preserves high-frequency entries beyond slot 16", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "spawn-target",
      agentSkillIds: ["spawn-target"],
      sdk: createSdkStubs() as never,
    });
    await plugin(bb);

    // Build frequency count = 4 on an early favorite target.
    for (let i = 0; i < 4; i += 1) {
      await harness.behavior.callRpc("record_recent", {
        spec: {
          providerId: "codex",
          model: "auto/favorite-frequent",
          reasoningLevel: "xhigh",
          serviceTier: "fast",
        },
      });
    }

    // Record 32 distinct 1-off models afterwards so favorite-frequent slides past slot 16
    // and the total reaches 33 (triggering 1 eviction from tail slots 16..32).
    for (let i = 1; i <= 32; i += 1) {
      await harness.behavior.callRpc("record_recent", {
        spec: {
          providerId: "codex",
          model: `auto/oneoff-${String(i).padStart(2, "0")}`,
          reasoningLevel: "high",
        },
      });
    }

    const state = (await harness.behavior.callRpc("state_get", null)) as {
      recents: Array<{ spec: { model: string }; count: number }>;
    };
    expect(state.recents).toHaveLength(32);
    expect(state.recents[0]?.spec.model).toBe("auto/oneoff-32");
    expect(
      state.recents.some((r) => r.spec.model === "auto/favorite-frequent"),
    ).toBe(true);
    expect(state.recents.some((r) => r.spec.model === "auto/oneoff-01")).toBe(
      false,
    );

    const cleared = (await harness.behavior.callRpc("recent_clear", null)) as {
      recents: unknown[];
    };
    expect(cleared.recents).toEqual([]);

    await harness.lifecycle.dispose();
  });
});
