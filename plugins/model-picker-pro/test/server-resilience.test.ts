import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import plugin from "../server.ts";
import {
  createCatalogClient,
  isCallerDisconnectOrAbortError,
  isTransientLoopbackError,
  retryIdempotentSdkRead,
} from "../server/catalog-client.ts";
import type { PickerProState } from "../lib/types.ts";

function makeConnResetError(): TypeError {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNRESET 127.0.0.1:38886"), {
      code: "ECONNRESET",
    }),
  });
}

function makeProviderCatalog() {
  return [
    {
      id: "provider-a",
      displayName: "Provider A",
      enabled: true,
      pluginEnabled: true,
    },
    {
      id: "provider-b",
      displayName: "Provider B",
      enabled: true,
      pluginEnabled: true,
    },
  ];
}

function makeModelsResponse(providerId: string) {
  return {
    models: [
      {
        id: `${providerId}-model-1`,
        model: `${providerId}-model-1`,
        displayName: `${providerId} Model 1`,
        supportedReasoningEfforts: [{ reasoningEffort: "high", label: "High" }],
      },
    ],
    selectedOnlyModels: [],
  };
}

interface HarnessOptions {
  catalog: () => Promise<unknown>;
  models: (args: { providerId: string }) => Promise<unknown>;
  threadsList?: (args: { limit?: number }) => Promise<unknown>;
  defaultExecutionOptions?: (args: { threadId: string }) => Promise<unknown>;
}

function createPluginHarness(options: HarnessOptions) {
  const kvData = new Map<string, unknown>();
  const handlers: Record<
    string,
    (input?: unknown, context?: { experimental_signal?: AbortSignal }) => Promise<unknown>
  > = {};
  const disposeCallbacks: Array<() => void> = [];
  const warns: string[] = [];
  const debugs: string[] = [];

  const bb = {
    storage: {
      kv: {
        async get(key: string) {
          return kvData.get(key);
        },
        async set(key: string, value: unknown) {
          kvData.set(key, structuredClone(value));
        },
      },
    },
    sdk: {
      providers: {
        catalog: options.catalog,
        models: options.models,
      },
      threads: {
        list: options.threadsList ?? (async () => []),
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          providerId: "provider-a",
          visibility: "visible",
        }),
        defaultExecutionOptions:
          options.defaultExecutionOptions ?? (async () => null),
      },
    },
    events: {
      on() {},
    },
    realtime: {
      publish() {},
    },
    rpc: {
      register(_contract: unknown, registered: typeof handlers) {
        Object.assign(handlers, registered);
      },
      experimental_invalidate() {},
    },
    onDispose(cb: () => void) {
      disposeCallbacks.push(cb);
    },
    log: {
      info() {},
      warn(msg: string) {
        warns.push(msg);
      },
      debug(msg: string) {
        debugs.push(msg);
      },
    },
  } as unknown as BbPluginApi;

  return {
    bb,
    kvData,
    handlers,
    warns,
    debugs,
    dispose() {
      for (const cb of disposeCallbacks) cb();
    },
  };
}

describe("model-picker-pro server resilience", () => {
  it("retries transient ECONNRESET on catalog() and returns full state without throwing", async () => {
    let catalogCalls = 0;
    const harness = createPluginHarness({
      catalog: async () => {
        catalogCalls += 1;
        if (catalogCalls === 1) throw makeConnResetError();
        return makeProviderCatalog();
      },
      models: async ({ providerId }) => makeModelsResponse(providerId),
    });

    await plugin(harness.bb);
    const state = (await harness.handlers.getState?.({})) as PickerProState;
    assert.equal(catalogCalls, 2);
    assert.equal(state.providers.length, 2);
    assert.equal(state.providers[0]?.models.length, 1);
    assert.equal(harness.warns.length, 0);
    harness.dispose();
  });

  it("handles raw disconnect strings and aborted signals immediately without retry or warn", async () => {
    let catalogCalls = 0;
    const harness = createPluginHarness({
      catalog: async () => {
        catalogCalls += 1;
        throw "Client connection prematurely closed.";
      },
      models: async ({ providerId }) => makeModelsResponse(providerId),
    });

    await plugin(harness.bb);
    const state1 = (await harness.handlers.getState?.({})) as PickerProState;
    assert.equal(catalogCalls, 1);
    assert.deepEqual(state1.providers, []);
    assert.equal(harness.warns.length, 0);
    assert.ok(harness.debugs.length >= 1);

    const aborted = new AbortController();
    aborted.abort(new Error("aborted by caller"));
    const state2 = (await harness.handlers.getState?.(
      {},
      { experimental_signal: aborted.signal },
    )) as PickerProState;
    assert.equal(catalogCalls, 1);
    assert.deepEqual(state2.providers, []);
    assert.equal(harness.warns.length, 0);
    harness.dispose();
  });

  it("preserves last-known-good models on sustained ECONNRESET without cache poisoning", async () => {
    let failNow = false;
    let catalogCalls = 0;
    const harness = createPluginHarness({
      catalog: async () => {
        catalogCalls += 1;
        if (failNow) throw makeConnResetError();
        return makeProviderCatalog();
      },
      models: async ({ providerId }) => {
        if (failNow) throw makeConnResetError();
        return makeModelsResponse(providerId);
      },
    });

    await plugin(harness.bb);
    const warm = (await harness.handlers.getState?.({})) as PickerProState;
    assert.equal(warm.providers.length, 2);
    assert.equal(warm.providers[0]?.models[0]?.id, "provider-a-model-1");

    failNow = true;
    const degraded = (await harness.handlers.getState?.({
      refreshModels: true,
    })) as PickerProState;
    assert.equal(degraded.providers.length, 2);
    assert.equal(degraded.providers[0]?.models[0]?.id, "provider-a-model-1");
    assert.equal(degraded.providers[1]?.models[0]?.id, "provider-b-model-1");
    assert.ok(catalogCalls >= 4);
    assert.equal(harness.warns.length, 1);

    // Repeating within the 60s window downgrades duplicate warnings to debug.
    await harness.handlers.getState?.({ refreshModels: true });
    assert.equal(harness.warns.length, 1);
    harness.dispose();
  });

  it("deduplicates 10 concurrent getState() calls and isolates a single caller abort", async () => {
    let catalogCalls = 0;
    const modelCalls = new Map<string, number>();
    let releaseCatalog!: () => void;
    const catalogGate = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });

    const harness = createPluginHarness({
      catalog: async () => {
        catalogCalls += 1;
        await catalogGate;
        return makeProviderCatalog();
      },
      models: async ({ providerId }) => {
        modelCalls.set(providerId, (modelCalls.get(providerId) ?? 0) + 1);
        return makeModelsResponse(providerId);
      },
    });

    await plugin(harness.bb);
    const abortOne = new AbortController();
    const promises = Array.from({ length: 10 }, (_, index) =>
      harness.handlers.getState?.(
        {},
        index === 0 ? { experimental_signal: abortOne.signal } : undefined,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    abortOne.abort(new Error("caller disconnected"));
    const abortedResult = (await promises[0]) as PickerProState;
    assert.deepEqual(abortedResult.providers, []);

    releaseCatalog();
    const results = (await Promise.all(promises.slice(1))) as PickerProState[];
    assert.equal(catalogCalls, 1);
    assert.equal(modelCalls.get("provider-a"), 1);
    assert.equal(modelCalls.get("provider-b"), 1);
    for (const res of results) {
      assert.equal(res.providers.length, 2);
      assert.equal(res.providers[0]?.models.length, 1);
    }
    harness.dispose();
  });

  it("triggers 0 new catalog/model fetches on write RPCs while cache is warm", async () => {
    let catalogCalls = 0;
    let modelCalls = 0;
    const harness = createPluginHarness({
      catalog: async () => {
        catalogCalls += 1;
        return makeProviderCatalog();
      },
      models: async ({ providerId }) => {
        modelCalls += 1;
        return makeModelsResponse(providerId);
      },
    });

    await plugin(harness.bb);
    await harness.handlers.getState?.({});
    assert.equal(catalogCalls, 1);
    assert.equal(modelCalls, 2);

    const toggled = (await harness.handlers.toggleFavorite?.({
      providerId: "provider-a",
      model: "provider-a-model-1",
      reasoningLevel: "high",
    })) as PickerProState;
    assert.equal(toggled.favorites.length, 1);
    assert.equal(catalogCalls, 1);
    assert.equal(modelCalls, 2);
    harness.dispose();
  });

  it("cancels pending backoff timer immediately on dispose()", async () => {
    let calls = 0;
    const client = createCatalogClient({
      bb: {
        sdk: {
          providers: {
            catalog: async () => {
              calls += 1;
              throw makeConnResetError();
            },
            models: async () => makeModelsResponse("provider-a"),
          },
        } as never,
        log: { warn() {}, debug() {} },
      },
      mergeModels: () => ({ models: [], more: [], showRouteProvider: false }),
      retry: { maxRetries: 2, baseDelayMs: 5_000, maxDelayMs: 10_000, jitterRatio: 0 },
    });

    const started = Date.now();
    const pending = client.getProviders({ forceRefresh: true });
    await new Promise((resolve) => setTimeout(resolve, 15));
    client.dispose();
    const providers = await pending;
    assert.deepEqual(providers, []);
    assert.equal(calls, 1);
    assert.ok(Date.now() - started < 1_000);
  });

  it("does not mark seededRecent when initial thread seed hits ECONNRESET, and succeeds next boot", async () => {
    const sharedKv = new Map<string, unknown>();
    let failList = true;
    let failDefaults = true;

    const makeBoot = () => {
      const bb = {
        storage: {
          kv: {
            async get(key: string) {
              return sharedKv.get(key);
            },
            async set(key: string, value: unknown) {
              sharedKv.set(key, structuredClone(value));
            },
          },
        },
        sdk: {
          providers: {
            catalog: async () => makeProviderCatalog(),
            models: async ({ providerId }: { providerId: string }) =>
              makeModelsResponse(providerId),
          },
          threads: {
            list: async () => {
              if (failList) throw makeConnResetError();
              return [
                {
                  id: "thr_sample0001",
                  providerId: "provider-a",
                  visibility: "visible",
                  updatedAt: 123456,
                },
              ];
            },
            get: async ({ threadId }: { threadId: string }) => ({
              id: threadId,
              providerId: "provider-a",
              visibility: "visible",
            }),
            defaultExecutionOptions: async () => {
              if (failDefaults) throw makeConnResetError();
              return { model: "provider-a-model-1", reasoningLevel: "high" };
            },
          },
        },
        events: { on() {} },
        realtime: { publish() {} },
        rpc: { register() {}, experimental_invalidate() {} },
        onDispose() {},
        log: { info() {}, warn() {}, debug() {} },
      } as unknown as BbPluginApi;
      return bb;
    };

    await plugin(makeBoot());
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(sharedKv.get("mpp_recent_seeded_v1"), undefined);

    failList = false;
    await plugin(makeBoot());
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(sharedKv.get("mpp_recent_seeded_v1"), undefined);

    failDefaults = false;
    await plugin(makeBoot());
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(sharedKv.get("mpp_recent_seeded_v1"), true);
    const recent = sharedKv.get("mpp_recent_v1") as Array<{ model: string }>;
    assert.equal(recent?.[0]?.model, "provider-a-model-1");
  });

  it("does not swallow programming errors such as null-dereference TypeError", async () => {
    const bug = new TypeError("Cannot read properties of null (reading 'id')");
    assert.equal(isTransientLoopbackError(bug), false);
    assert.equal(isCallerDisconnectOrAbortError(bug), false);

    let attempts = 0;
    await assert.rejects(
      () =>
        retryIdempotentSdkRead(
          async () => {
            attempts += 1;
            throw bug;
          },
          { baseDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
        ),
      (err: unknown) => err === bug,
    );
    assert.equal(attempts, 1);

    const harness = createPluginHarness({
      catalog: async () => {
        throw bug;
      },
      models: async ({ providerId }) => makeModelsResponse(providerId),
    });
    await plugin(harness.bb);
    await assert.rejects(
      () => harness.handlers.getState?.({}) as Promise<unknown>,
      (err: unknown) => err === bug,
    );
    harness.dispose();
  });

  it("preserves single-provider cached models when catalog() succeeds and one models() fails", async () => {
    let failProviderA = false;
    const harness = createPluginHarness({
      catalog: async () => makeProviderCatalog(),
      models: async ({ providerId }) => {
        if (failProviderA && providerId === "provider-a") {
          throw makeConnResetError();
        }
        return makeModelsResponse(providerId);
      },
    });

    await plugin(harness.bb);
    const warm = (await harness.handlers.getState?.({})) as PickerProState;
    assert.equal(warm.providers[0]?.models[0]?.id, "provider-a-model-1");

    failProviderA = true;
    const partial = (await harness.handlers.getState?.({
      refreshModels: true,
    })) as PickerProState;
    assert.equal(partial.providers[0]?.models[0]?.id, "provider-a-model-1");
    assert.equal(partial.providers[1]?.models[0]?.id, "provider-b-model-1");
    assert.equal(harness.warns.length, 1);
    harness.dispose();
  });

  it("retries AggregateError([ECONNREFUSED, ECONNRESET]) and never swallows SQLite abort or ENOTFOUND", async () => {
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
    assert.equal(isTransientLoopbackError(dualStackErr), true);

    let catalogCalls = 0;
    const harness = createPluginHarness({
      catalog: async () => {
        catalogCalls += 1;
        if (catalogCalls === 1) throw dualStackErr;
        return makeProviderCatalog();
      },
      models: async ({ providerId }) => makeModelsResponse(providerId),
    });
    await plugin(harness.bb);
    const recovered = (await harness.handlers.getState?.({})) as PickerProState;
    assert.equal(catalogCalls, 2);
    assert.equal(recovered.providers.length, 2);
    assert.equal(harness.warns.length, 0);
    harness.dispose();

    const sqliteAbort = new Error("SQLite: callback requested query abort");
    assert.equal(isCallerDisconnectOrAbortError(sqliteAbort), false);
    assert.equal(isTransientLoopbackError(sqliteAbort), false);

    const dnsErr = new TypeError("fetch failed", {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND example.invalid"), {
        code: "ENOTFOUND",
      }),
    });
    assert.equal(isTransientLoopbackError(dnsErr), false);

    const timeoutErr = new DOMException("timed out", "TimeoutError");
    assert.equal(isCallerDisconnectOrAbortError(timeoutErr), true);

    let nonTransientAttempts = 0;
    await assert.rejects(
      () =>
        retryIdempotentSdkRead(
          async () => {
            nonTransientAttempts += 1;
            throw dnsErr;
          },
          { baseDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 },
        ),
      (err: unknown) => err === dnsErr,
    );
    assert.equal(nonTransientAttempts, 1);

    let sqliteAttempts = 0;
    await assert.rejects(
      () =>
        retryIdempotentSdkRead(
          async () => {
            sqliteAttempts += 1;
            throw sqliteAbort;
          },
          { baseDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 },
        ),
      (err: unknown) => err === sqliteAbort,
    );
    assert.equal(sqliteAttempts, 1);
  });
});
