import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  experimental_scanPublicSdkOnly,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { decodeSpawnTargetItemId, encodeSpawnTargetItemId } from "../lib/target-spec.ts";
import { createCatalogService } from "../server/catalog.ts";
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
    const registeredTools: Array<{ name: string; experimental_alwaysListed?: boolean }> = [];
    const originalRegisterTool = bb.agents.registerTool.bind(bb.agents);
    bb.agents.registerTool = ((def: Parameters<typeof bb.agents.registerTool>[0]) => {
      registeredTools.push({
        name: def.name,
        experimental_alwaysListed: def.experimental_alwaysListed,
      });
      return originalRegisterTool(def);
    }) as typeof bb.agents.registerTool;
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
    const spawnToolReg = registeredTools.find(
      (t) => t.name === "spawn_configured_thread",
    );
    expect(spawnToolReg?.experimental_alwaysListed).toBe(true);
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

  it("shares host-scoped providers across environments, fetches workspace incrementally, and runs SWR + KV persistence", async () => {
    const modelCalls: Array<{ providerId: string; environmentId?: string }> = [];
    let agyModelName = "Gemini 4 Neon";
    let shouldFailAgy = false;

    const baseStubs = createSdkStubs();
    const { bb, harness } = createFakePluginHost({
      pluginId: "spawn-target",
      agentSkillIds: ["spawn-target"],
      sdk: {
        ...baseStubs,
        environments: {
          get: async ({ environmentId }: { environmentId: string }) => ({
            id: environmentId,
            hostId: "host_primary",
          }),
        },
        providers: {
          ...baseStubs.providers,
          models: async (args: {
            providerId?: string;
            environmentId?: string;
          }) => {
            modelCalls.push({
              providerId: String(args.providerId ?? ""),
              ...(args.environmentId ? { environmentId: args.environmentId } : {}),
            });
            if (args.providerId === "antigravity-pro") {
              if (shouldFailAgy) {
                throw new Error("transient host probe error");
              }
              const res = await baseStubs.providers.models(args);
              return {
                ...res,
                models: res.models.map((m) => ({
                  ...m,
                  displayName: agyModelName,
                })),
              };
            }
            return baseStubs.providers.models(args);
          },
        },
      } as never,
    });

    let fakeNow = 1_000_000;
    const updates: Array<{ scopeKey: string; fetchedAt: string }> = [];
    const catalog1 = createCatalogService(bb, {
      softTtlMs: 100,
      hardTtlMs: 1_000,
      now: () => fakeNow,
      onCatalogUpdated: (evt) => updates.push(evt),
    });

    // 1. First load in env_a probes both host-scoped (antigravity-pro) and workspace-scoped (codex).
    const resA1 = await catalog1.getCatalog({ environmentId: "env_a" });
    expect(resA1.providers.map((p) => p.id)).toEqual(["codex", "antigravity-pro"]);
    expect(resA1.stale).toBe(false);
    expect(modelCalls).toHaveLength(2);

    // 2. Switching to env_b on the same host only increments workspace-scoped codex; host antigravity-pro is reused!
    modelCalls.length = 0;
    const resB1 = await catalog1.getCatalog({ environmentId: "env_b" });
    expect(resB1.providers).toHaveLength(2);
    expect(modelCalls).toEqual([{ providerId: "codex", environmentId: "env_b" }]);

    // 3. Re-querying env_a within softTtl makes 0 model calls.
    modelCalls.length = 0;
    const resA2 = await catalog1.getCatalog({ environmentId: "env_a" });
    expect(resA2.stale).toBe(false);
    expect(modelCalls).toEqual([]);

    // 4. Advance past softTtl with changed upstream model: SWR returns cached immediately and updates in background.
    fakeNow += 200;
    agyModelName = "Gemini 4 Neon v2";
    const resAStale = await catalog1.getCatalog({ environmentId: "env_a" });
    expect(resAStale.stale).toBe(true);
    expect(
      resAStale.providers.find((p) => p.id === "antigravity-pro")?.models[0]
        ?.displayName,
    ).toBe("Gemini 4 Neon");

    // Wait for background SWR revalidation to finish and notify fingerprint delta.
    await new Promise((r) => setTimeout(r, 30));
    expect(updates).toHaveLength(1);
    expect(updates[0]?.scopeKey).toBe("env:env_a");

    const resAFresh = await catalog1.getCatalog({ environmentId: "env_a" });
    expect(resAFresh.stale).toBe(false);
    expect(
      resAFresh.providers.find((p) => p.id === "antigravity-pro")?.models[0]
        ?.displayName,
    ).toBe("Gemini 4 Neon v2");

    // 5. Force refresh when a provider throws preserves its previously cached usable models.
    shouldFailAgy = true;
    const resAfterFail = await catalog1.getCatalog({
      environmentId: "env_a",
      forceRefresh: true,
    });
    const agyAfterFail = resAfterFail.providers.find(
      (p) => p.id === "antigravity-pro",
    );
    expect(agyAfterFail?.models).toHaveLength(1);
    expect(agyAfterFail?.models[0]?.displayName).toBe("Gemini 4 Neon v2");
    expect(agyAfterFail?.modelLoadError).toContain("transient host probe error");

    // 6. Wait for debounced KV persistence, then spin up a new CatalogService instance (simulated restart)
    // and verify KV cold-start recovery restores providers without probing models upfront.
    await new Promise((r) => setTimeout(r, 250));
    catalog1.dispose();

    modelCalls.length = 0;
    const catalog2 = createCatalogService(bb, {
      softTtlMs: 100,
      hardTtlMs: 1_000,
      now: () => fakeNow,
    });
    const warmed = await catalog2.warmFromKv();
    expect(warmed).toBe(true);
    const resRestarted = await catalog2.getCatalog({ environmentId: "env_a" });
    expect(resRestarted.providers).toHaveLength(2);
    expect(modelCalls).toEqual([]);

    catalog2.dispose();
    await harness.lifecycle.dispose();
  });
});
