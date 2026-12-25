import { describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { createCatalogService } from "../server/catalog.ts";
import {
  isCallerDisconnectOrAbortError,
  isTransientLoopbackError,
} from "../server/loopback-retry.ts";
import { registerSpawnTargetAgentSurface } from "../server/spawn-tool.ts";
import { createSpawnTargetStore } from "../server/store.ts";
import { shouldPreserveCachedCatalogOnResponse } from "../components/useSpawnTargetData.ts";

function makeConnResetError(): TypeError {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNRESET 127.0.0.1:38886"), {
      code: "ECONNRESET",
    }),
  });
}

function makeProviderList() {
  return [
    {
      id: "codex",
      pluginId: "provider-codex",
      displayName: "Codex",
      available: true,
      capabilities: {
        modelCatalogScope: "host" as const,
        permissionModes: ["auto", "full"] as Array<"accept-edits" | "auto" | "full">,
        supportsFork: true,
        supportsNativeUserQuestion: false,
        supportsServiceTier: false,
        supportsSessionRewind: false,
        supportsThreadArchive: true,
        supportsThreadRename: true,
      },
      completedTurnDisplay: "collapse" as const,
      composerActions: [],
      logoUrl: null,
      maintenance: { health: false, installation: false, usage: false },
      reasoningLevels: [{ id: "high", label: "High" }],
    },
  ];
}

function makeModelsResponse() {
  return {
    modelLoadError: null,
    permissionCeiling: "full" as const,
    providers: [],
    selectedOnlyModels: [],
    models: [
      {
        id: "model-alpha",
        model: "model-alpha",
        displayName: "Model Alpha",
        description: "Test model",
        isDefault: true,
        reasoningDiscovery: "known" as const,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [{ reasoningEffort: "high", description: "High" }],
        supportedServiceTiers: [],
      },
    ],
  };
}

describe("spawn-target catalog loopback resilience", () => {
  it("retries transient ECONNRESET on cold-start providers.list and succeeds cleanly", async () => {
    let listCalls = 0;
    const { bb, harness } = createFakePluginHost({
      pluginId: "spawn-target",
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) =>
            makeThreadResponse({
              id: threadId,
              projectId: "proj_sample0001",
              environmentId: "env_primary",
            }),
        },
        providers: {
          list: async () => {
            listCalls += 1;
            if (listCalls === 1) throw makeConnResetError();
            return makeProviderList();
          },
          models: async () => makeModelsResponse(),
        },
      } as never,
    });

    const catalog = createCatalogService(bb, {
      persistToKv: false,
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
    });

    const result = await catalog.getCatalog();
    expect(listCalls).toBe(2);
    expect(result.stale).toBe(false);
    expect(result.providers).toHaveLength(1);
    expect(result.providers[0]?.models[0]?.id).toBe("model-alpha");

    catalog.dispose();
    await harness.lifecycle.dispose();
  });

  it("preserves cached providers and models when forceRefresh encounters ECONNRESET", async () => {
    let failNow = false;
    let fakeNow = 1_000_000;
    const warns: string[] = [];
    const { bb, harness } = createFakePluginHost({
      pluginId: "spawn-target",
      sdk: {
        providers: {
          list: async () => {
            if (failNow) throw makeConnResetError();
            return makeProviderList();
          },
          models: async () => {
            if (failNow) throw makeConnResetError();
            return makeModelsResponse();
          },
        },
      } as never,
    });
    bb.log.warn = (msg: string) => warns.push(msg);

    const catalog = createCatalogService(bb, {
      persistToKv: false,
      now: () => fakeNow,
      warnWindowMs: 60_000,
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
    });

    const warm = await catalog.getCatalog();
    expect(warm.providers[0]?.models[0]?.id).toBe("model-alpha");

    failNow = true;
    const degraded1 = await catalog.getCatalog({ forceRefresh: true });
    expect(degraded1.stale).toBe(true);
    expect(degraded1.providers).toHaveLength(1);
    expect(degraded1.providers[0]?.models[0]?.id).toBe("model-alpha");
    expect(warns).toHaveLength(1);

    fakeNow += 5_000;
    const degraded2 = await catalog.getCatalog({ forceRefresh: true });
    expect(degraded2.stale).toBe(true);
    expect(warns).toHaveLength(1);

    catalog.dispose();
    await harness.lifecycle.dispose();
  });

  it("returns empty stale catalog immediately on disconnect or aborted AbortSignal without retry", async () => {
    let listCalls = 0;
    const { bb, harness } = createFakePluginHost({
      pluginId: "spawn-target",
      sdk: {
        providers: {
          list: async () => {
            listCalls += 1;
            throw "Client connection prematurely closed.";
          },
          models: async () => makeModelsResponse(),
        },
      } as never,
    });

    const catalog = createCatalogService(bb, {
      persistToKv: false,
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
    });

    const disconnected = await catalog.getCatalog();
    expect(listCalls).toBe(1);
    expect(disconnected.stale).toBe(true);
    expect(disconnected.providers).toEqual([]);

    const controller = new AbortController();
    controller.abort(new Error("caller aborted"));
    const aborted = await catalog.getCatalog({ signal: controller.signal });
    expect(listCalls).toBe(1);
    expect(aborted.stale).toBe(true);
    expect(aborted.providers).toEqual([]);

    catalog.dispose();
    await harness.lifecycle.dispose();
  });

  it("retries transient ECONNRESET in resolveScope and propagates genuine programming errors", async () => {
    let threadGetCalls = 0;
    let envGetCalls = 0;
    const { bb, harness } = createFakePluginHost({
      pluginId: "spawn-target",
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) => {
            threadGetCalls += 1;
            if (threadGetCalls === 1) throw makeConnResetError();
            return makeThreadResponse({
              id: threadId,
              projectId: "proj_sample0001",
              environmentId: "env_primary",
            });
          },
        },
        environments: {
          get: async ({ environmentId }: { environmentId: string }) => {
            envGetCalls += 1;
            if (envGetCalls === 1) throw makeConnResetError();
            return { id: environmentId, hostId: "host_sample01" };
          },
        },
        providers: {
          list: async () => makeProviderList(),
          models: async () => makeModelsResponse(),
        },
      } as never,
    });

    const catalog = createCatalogService(bb, {
      persistToKv: false,
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
    });

    const scoped = await catalog.getCatalog({ threadId: "thr_sample0001" });
    expect(threadGetCalls).toBe(2);
    expect(envGetCalls).toBe(2);
    expect(scoped.scopeKey).toBe("env:env_primary");
    catalog.dispose();

    const bug = new TypeError("Cannot read properties of null (reading 'id')");
    expect(isTransientLoopbackError(bug)).toBe(false);
    expect(isCallerDisconnectOrAbortError(bug)).toBe(false);

    const { bb: bugBb, harness: bugHarness } = createFakePluginHost({
      pluginId: "spawn-target",
      sdk: {
        providers: {
          list: async () => {
            throw bug;
          },
          models: async () => makeModelsResponse(),
        },
      } as never,
    });
    const bugCatalog = createCatalogService(bugBb, {
      persistToKv: false,
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
    });
    await expect(bugCatalog.getCatalog()).rejects.toBe(bug);

    bugCatalog.dispose();
    await harness.lifecycle.dispose();
    await bugHarness.lifecycle.dispose();
  });

  it("does not block spawn_configured_thread when catalog degrades to { providers: [], stale: true }", async () => {
    const spawned: Array<Record<string, unknown>> = [];
    const { bb, harness } = createFakePluginHost({
      pluginId: "spawn-target",
      agentSkillIds: ["spawn-target"],
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) =>
            makeThreadResponse({
              id: threadId,
              projectId: "proj_sample0001",
              environmentId: "env_primary",
            }),
          spawn: async (args: Record<string, unknown>) => {
            spawned.push(args);
            return makeThreadResponse({
              id: "thr_child_sample01",
              projectId: "proj_sample0001",
              environmentId: "env_primary",
              parentThreadId: "thr_sample0001",
              providerId: String(args.providerId ?? "codex"),
            });
          },
        },
        providers: {
          list: async () => {
            throw makeConnResetError();
          },
          models: async () => makeModelsResponse(),
        },
      } as never,
    });
    const catalog = createCatalogService(bb, {
      persistToKv: false,
      retry: { maxRetries: 0, baseDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 },
    });
    const store = createSpawnTargetStore(bb, () => {});
    registerSpawnTargetAgentSurface({
      bb,
      catalog,
      store,
      getSettings: () => ({
        mentionTrigger: "!",
        enableSpawnTool: true,
        defaultToolPermissionMode: "inherit",
        enforceStrictChildSpawn: true,
      }),
    });

    const result = await harness.behavior.callAgentTool(
      "spawn_configured_thread",
      {
        prompt: "Proceed despite stale catalog",
        providerId: "codex",
        model: "model-alpha",
      },
      { threadId: "thr_sample0001", projectId: "proj_sample0001" },
    );
    expect(String(result)).toContain("@thread:thr_child_sample01");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.providerId).toBe("codex");

    catalog.dispose();
    await harness.lifecycle.dispose();
  });

  it("preserves warm client cache on empty stale catalog, deduplicates forceRefresh, and retries AggregateError", async () => {
    expect(
      shouldPreserveCachedCatalogOnResponse({ providers: [], stale: true }, 2),
    ).toBe(true);
    expect(
      shouldPreserveCachedCatalogOnResponse({ providers: [], stale: false }, 2),
    ).toBe(false);
    expect(
      shouldPreserveCachedCatalogOnResponse({ providers: [], stale: true }, 0),
    ).toBe(false);

    let listCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dualStackErr = new TypeError("fetch failed", {
      cause: new AggregateError(
        [
          Object.assign(new Error("connect ECONNREFUSED ::1:38886"), {
            code: "ECONNREFUSED",
          }),
          Object.assign(new Error("connect ECONNRESET 127.0.0.1:38886"), {
            code: "ECONNRESET",
          }),
        ],
        "",
      ),
    });
    expect(isTransientLoopbackError(dualStackErr)).toBe(true);

    const { bb, harness } = createFakePluginHost({
      pluginId: "spawn-target",
      sdk: {
        providers: {
          list: async () => {
            listCalls += 1;
            if (listCalls === 1) throw dualStackErr;
            await gate;
            return makeProviderList();
          },
          models: async () => makeModelsResponse(),
        },
      } as never,
    });
    const catalog = createCatalogService(bb, {
      persistToKv: false,
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
    });

    const p1 = catalog.getCatalog({ forceRefresh: true });
    const p2 = catalog.getCatalog({ forceRefresh: true });
    await new Promise((resolve) => setTimeout(resolve, 15));
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(listCalls).toBe(2);
    expect(r1.providers).toHaveLength(1);
    expect(r2.providers).toHaveLength(1);

    catalog.dispose();
    await harness.lifecycle.dispose();
  });
});
