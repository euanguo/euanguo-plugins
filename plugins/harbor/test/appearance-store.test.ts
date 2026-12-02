import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  APPEARANCE_DEFAULTS,
  APPEARANCE_KV_KEY,
} from "../lib/domain/appearance.ts";
import { createAppearanceStore } from "../lib/stores/appearance-store.ts";

function createFakeBb(options?: {
  delayMs?: number;
  failNextSet?: boolean;
}) {
  const storage = new Map<string, unknown>();
  let failNextSet = options?.failNextSet ?? false;
  const delay = () =>
    options?.delayMs
      ? new Promise<void>((resolve) => setTimeout(resolve, options.delayMs))
      : Promise.resolve();

  const bb = {
    storage: {
      kv: {
        async get(key: string) {
          await delay();
          const value = storage.get(key);
          return value === undefined ? undefined : structuredClone(value);
        },
        async set(key: string, value: unknown) {
          await delay();
          if (failNextSet) {
            failNextSet = false;
            throw new Error("Simulated KV write failure");
          }
          storage.set(key, structuredClone(value));
        },
      },
    },
  } as unknown as BbPluginApi;

  return { bb, storage };
}

describe("createAppearanceStore", () => {
  it("reads defaults when kv row is empty and ignores legacy v1 rows", async () => {
    const { bb, storage } = createFakeBb();
    storage.set("appearance:v1", { rowLayout: "one-line", workingColor: "#111111" });
    const store = createAppearanceStore(bb);

    const values = await store.get();
    assert.deepEqual(values, APPEARANCE_DEFAULTS);
    assert.equal(storage.get(APPEARANCE_KV_KEY), undefined);
  });

  it("serializes concurrent set() patches so no updates are dropped", async () => {
    const { bb, storage } = createFakeBb({ delayMs: 8 });
    const store = createAppearanceStore(bb);

    const compactLayout = {
      top: ["status:icon", "title:wrap", "spacer", "time:time-only"],
      middle: [],
      bottom: [],
      hidden: ["pin", "project:cross-project", "branch:wide"],
      keep: [],
    };
    await Promise.all([
      store.set({ palettePreset: "High contrast" }),
      store.set({ sidebarTextSize: "compact" }),
      store.set({ sidebarRowLayout: compactLayout }),
      store.set({ pageSize: 24 }),
      store.set({ showTitleAttention: true }),
      store.set({ featureBranchTemplate: "bugfix/{slug}" }),
      store.set({ featureRowShowRepoCount: false }),
      store.set({ featureRowShowHub: false }),
    ]);

    const finalValues = await store.get();
    assert.equal(finalValues.palettePreset, "High contrast");
    assert.equal(finalValues.sidebarTextSize, "compact");
    assert.deepEqual(finalValues.sidebarRowLayout.top, compactLayout.top);
    assert.equal(finalValues.pageSize, 24);
    assert.equal(finalValues.showTitleAttention, true);
    assert.equal(finalValues.featureBranchTemplate, "bugfix/{slug}");
    assert.equal(finalValues.featureRowShowRepoCount, false);
    assert.equal(finalValues.featureRowShowNewThread, true);
    assert.equal(finalValues.featureRowShowHub, false);
    assert.equal(finalValues.featureRowShowDisclosure, true);
    assert.deepEqual(storage.get(APPEARANCE_KV_KEY), finalValues);
  });

  it("recovers cleanly after a rejected write without wedging subsequent calls", async () => {
    const { bb } = createFakeBb({ failNextSet: true });
    const store = createAppearanceStore(bb);

    await assert.rejects(
      store.set({ sidebarRowLayout: { top: ["title"] } }),
      /Simulated KV write failure/,
    );

    const updated = await store.set({ pageSize: 15 });
    assert.equal(updated.pageSize, 15);
    assert.deepEqual(updated.sidebarRowLayout, APPEARANCE_DEFAULTS.sidebarRowLayout);
  });

  it("clamps pageSize bounds and ignores invalid or unknown fields", async () => {
    const { bb } = createFakeBb();
    const store = createAppearanceStore(bb);

    const clampedLow = await store.set({ pageSize: 0 });
    assert.equal(clampedLow.pageSize, 1);

    const clampedHigh = await store.set({ pageSize: 500 });
    assert.equal(clampedHigh.pageSize, 100);

    const customLayout = { top: ["status:icon", "title:wrap"], middle: [], bottom: [], keep: [] };
    const afterInvalid = await store.set({
      pageSize: Number.NaN,
      palettePreset: "Custom",
      featureBranchTemplate: "",
      sidebarRowLayout: customLayout,
    });
    assert.equal(afterInvalid.pageSize, 100);
    assert.equal(afterInvalid.palettePreset, "Default");
    assert.equal(
      afterInvalid.featureBranchTemplate,
      APPEARANCE_DEFAULTS.featureBranchTemplate,
    );
    assert.deepEqual(afterInvalid.sidebarRowLayout.top, [
      "status:icon",
      "title:wrap",
      "pin",
      "time:smart",
    ]);
  });
});
