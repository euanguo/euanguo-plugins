import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { mountPickerProRuntime } from "../lib/runtime.ts";
import {
  STATE_CHANGED_EVENT,
  createDefaultConfig,
  type PickerProState,
} from "../lib/types.ts";

function makeState(tag: string, favoriteModel?: string): PickerProState {
  return {
    config: createDefaultConfig(100),
    favorites: favoriteModel
      ? [
          {
            providerId: "provider-a",
            model: favoriteModel,
            reasoningLevel: "high",
            addedAt: 100,
          },
        ]
      : [],
    recentModels: [],
    providers: [
      {
        id: "provider-a",
        displayName: `Provider A (${tag})`,
        models: [
          {
            id: `${tag}-model`,
            displayName: `${tag} Model`,
            reasoning: [{ id: "high", label: "High" }],
          },
        ],
        more: [],
      },
    ],
  };
}

function jsonResponse(result: PickerProState): Response {
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("model-picker-pro runtime concurrency & epoch safety", () => {
  let dom: JSDOM;
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origLocalStorage = globalThis.localStorage;
  const origFetch = globalThis.fetch;
  const origCustomEvent = globalThis.CustomEvent;
  const origWarn = console.warn;

  beforeEach(() => {
    dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://example.test/",
    });
    Object.defineProperty(globalThis, "window", {
      value: dom.window,
      configurable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: dom.window.document,
      configurable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: dom.window.localStorage,
      configurable: true,
    });
    Object.defineProperty(globalThis, "CustomEvent", {
      value: dom.window.CustomEvent,
      configurable: true,
    });
    console.warn = () => {};
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: origWindow,
      configurable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: origDocument,
      configurable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: origLocalStorage,
      configurable: true,
    });
    Object.defineProperty(globalThis, "CustomEvent", {
      value: origCustomEvent,
      configurable: true,
    });
    globalThis.fetch = origFetch;
    console.warn = origWarn;
    dom.window.close();
  });

  it("chains a trailing forced reload when STATE_CHANGED_EVENT arrives during an in-flight getState", async () => {
    let callCount = 0;
    const resolvers: Array<(res: Response) => void> = [];
    globalThis.fetch = (() => {
      callCount += 1;
      return new Promise<Response>((resolve) => {
        resolvers.push(resolve);
      });
    }) as typeof fetch;

    const dispose = mountPickerProRuntime({ pluginId: "model-picker-pro" });
    assert.equal(callCount, 1);

    // Dispatching an empty state-change event triggers load(true) while call #1 is still in flight.
    dom.window.dispatchEvent(
      new dom.window.CustomEvent(STATE_CHANGED_EVENT, { detail: null }),
    );
    assert.equal(callCount, 1);

    resolvers[0]?.(jsonResponse(makeState("v1")));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(callCount, 2);

    resolvers[1]?.(jsonResponse(makeState("v2", "fav-v2")));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const stored = JSON.parse(
      dom.window.localStorage.getItem("bb.model-picker-pro.state.v1") ?? "{}",
    ) as PickerProState;
    assert.equal(stored.providers[0]?.models[0]?.id, "v2-model");
    assert.equal(stored.favorites[0]?.model, "fav-v2");
    dispose();
  });

  it("drops a stale in-flight getState response after a newer STATE_CHANGED_EVENT(detail) updates state", async () => {
    let resolveInitial!: (res: Response) => void;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolveInitial = resolve;
      })) as typeof fetch;

    const dispose = mountPickerProRuntime({ pluginId: "model-picker-pro" });
    const newer = makeState("newer", "kept-fav");
    dom.window.dispatchEvent(
      new dom.window.CustomEvent(STATE_CHANGED_EVENT, { detail: newer }),
    );

    resolveInitial(jsonResponse(makeState("stale")));
    await new Promise((resolve) => setTimeout(resolve, 20));

    const stored = JSON.parse(
      dom.window.localStorage.getItem("bb.model-picker-pro.state.v1") ?? "{}",
    ) as PickerProState;
    assert.equal(stored.providers[0]?.models[0]?.id, "newer-model");
    assert.equal(stored.favorites[0]?.model, "kept-fav");
    dispose();
  });

  it("does not block load(true) behind the 3s error cooldown", async () => {
    let callCount = 0;
    globalThis.fetch = (async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response("upstream error", { status: 502 });
      }
      return jsonResponse(makeState("recovered"));
    }) as typeof fetch;

    const dispose = mountPickerProRuntime({ pluginId: "model-picker-pro" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(callCount, 1);

    // Immediately trigger a forced refresh before the 3s cooldown elapses.
    dom.window.dispatchEvent(
      new dom.window.CustomEvent(STATE_CHANGED_EVENT, { detail: null }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(callCount, 2);

    const stored = JSON.parse(
      dom.window.localStorage.getItem("bb.model-picker-pro.state.v1") ?? "{}",
    ) as PickerProState;
    assert.equal(stored.providers[0]?.models[0]?.id, "recovered-model");
    dispose();
  });

  it("detaches the external AbortSignal listener on dispose()", () => {
    globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch;
    const controller = new AbortController();
    let removedCount = 0;
    const origRemove = controller.signal.removeEventListener.bind(
      controller.signal,
    );
    controller.signal.removeEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => {
      if (type === "abort") removedCount += 1;
      return origRemove(type, listener, options);
    }) as typeof controller.signal.removeEventListener;

    const dispose = mountPickerProRuntime({
      pluginId: "model-picker-pro",
      signal: controller.signal,
    });
    dispose();
    assert.equal(removedCount, 1);
  });
});
