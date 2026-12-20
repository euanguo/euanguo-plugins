import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ModelPickerProStore,
  sanitizeFavorites,
  sanitizeRecentModels,
  type KvStoreBackend,
} from "../server/store.ts";

class MemoryKv implements KvStoreBackend {
  private readonly data = new Map<string, unknown>();

  async get<T = unknown>(key: string): Promise<T | undefined> {
    return this.data.get(key) as T | undefined;
  }

  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value));
  }
}

describe("ModelPickerProStore", () => {
  it("returns default config and empty lists on clean storage", async () => {
    const store = new ModelPickerProStore(new MemoryKv());
    const snap = await store.getSnapshot();
    assert.equal(snap.config.enabled, true);
    assert.equal(snap.config.favoritesEnabled, true);
    assert.equal(snap.config.recentFirstEnabled, true);
    assert.equal(snap.config.autoOpenTab, true);
    assert.equal(snap.config.maxRecentModels, 12);
    assert.equal(snap.config.maxPinnedRecent, 4);
    assert.deepEqual(snap.favorites, []);
    assert.deepEqual(snap.recentModels, []);
  });

  it("recovers cleanly from malformed KV payloads", () => {
    assert.deepEqual(sanitizeFavorites("{not-json"), []);
    assert.deepEqual(sanitizeRecentModels(12345), []);
    const favs = sanitizeFavorites([
      { providerId: "provider-a", model: "alpha", reasoningLevel: "high", addedAt: 10 },
      { providerId: "provider-a", model: "alpha", reasoningLevel: "low", addedAt: 20 },
      { providerId: "", model: "beta" },
    ]);
    assert.equal(favs.length, 1);
    assert.equal(favs[0]?.reasoningLevel, "high");
  });

  it("toggles, removes, and clears favorites", async () => {
    const store = new ModelPickerProStore(new MemoryKv());
    let snap = await store.toggleFavorite(
      { providerId: "provider-a", model: "alpha", reasoningLevel: "high" },
      100,
    );
    assert.equal(snap.favorites.length, 1);
    assert.equal(snap.favorites[0]?.addedAt, 100);

    snap = await store.toggleFavorite(
      { providerId: "provider-a", model: "alpha", reasoningLevel: "low" },
      200,
    );
    assert.equal(snap.favorites.length, 0);

    await store.toggleFavorite(
      { providerId: "provider-a", model: "alpha", reasoningLevel: "high" },
      300,
    );
    await store.toggleFavorite(
      { providerId: "provider-b", model: "beta", reasoningLevel: "medium" },
      400,
    );
    snap = await store.removeFavorite({ providerId: "provider-a", model: "alpha" });
    assert.equal(snap.favorites.length, 1);
    assert.equal(snap.favorites[0]?.model, "beta");

    snap = await store.clearFavorites();
    assert.deepEqual(snap.favorites, []);
  });

  it("tracks MRU models in descending timestamp order and trims by maxRecentModels", async () => {
    const store = new ModelPickerProStore(new MemoryKv());
    await store.saveConfig({ maxRecentModels: 3 }, 10);

    await store.recordRecent({ providerId: "provider-a", model: "alpha", reasoningLevel: "medium", usedAt: 100 });
    await store.recordRecent({ providerId: "provider-a", model: "beta", reasoningLevel: "high", usedAt: 200 });
    await store.recordRecent({ providerId: "provider-b", model: "gamma", reasoningLevel: "low", usedAt: 300 });
    await store.recordRecent({ providerId: "provider-a", model: "alpha", reasoningLevel: "high", usedAt: 400 });
    const snap = await store.recordRecent({
      providerId: "provider-b",
      model: "delta",
      reasoningLevel: "medium",
      usedAt: 500,
    });

    assert.deepEqual(
      snap.recentModels.map((r) => [r.model, r.useCount, r.lastUsedAt]),
      [
        ["delta", 1, 500],
        ["alpha", 2, 400],
        ["gamma", 1, 300],
      ],
    );
  });

  it("merges initial seed entries without overwriting newer live records", async () => {
    const store = new ModelPickerProStore(new MemoryKv());
    await store.recordRecent({
      providerId: "provider-a",
      model: "alpha",
      reasoningLevel: "high",
      usedAt: 500,
    });
    const snap = await store.seedRecentBatch([
      { providerId: "provider-a", model: "alpha", reasoningLevel: "low", usedAt: 100 },
      { providerId: "provider-b", model: "beta", reasoningLevel: "medium", usedAt: 300 },
    ]);
    assert.equal(snap.recentModels.length, 2);
    assert.equal(snap.recentModels[0]?.model, "alpha");
    assert.equal(snap.recentModels[0]?.reasoningLevel, "high");
    assert.equal(snap.recentModels[1]?.model, "beta");
  });

  it("supports feature toggles and resetAll", async () => {
    const store = new ModelPickerProStore(new MemoryKv());
    let snap = await store.saveConfig(
      {
        enabled: false,
        favoritesEnabled: false,
        recentFirstEnabled: false,
        autoOpenTab: false,
        maxRecentModels: 20,
        maxPinnedRecent: 6,
      },
      900,
    );
    assert.equal(snap.config.enabled, false);
    assert.equal(snap.config.favoritesEnabled, false);
    assert.equal(snap.config.recentFirstEnabled, false);
    assert.equal(snap.config.autoOpenTab, false);
    assert.equal(snap.config.maxRecentModels, 20);
    assert.equal(snap.config.maxPinnedRecent, 6);

    snap = await store.resetAll(1000);
    assert.equal(snap.config.enabled, true);
    assert.equal(snap.config.favoritesEnabled, true);
    assert.equal(snap.config.recentFirstEnabled, true);
    assert.equal(snap.config.maxRecentModels, 12);
    assert.equal(snap.config.maxPinnedRecent, 4);
    assert.deepEqual(snap.favorites, []);
    assert.deepEqual(snap.recentModels, []);
  });

  it("backfills default maxPinnedRecent when reading legacy config", async () => {
    const kv = new MemoryKv();
    await kv.set("mpp_config_v1", {
      version: 1,
      enabled: true,
      favoritesEnabled: true,
      recentFirstEnabled: true,
      autoOpenTab: true,
      maxRecentModels: 15,
      updatedAt: 123,
    });
    const store = new ModelPickerProStore(kv);
    const snap = await store.getSnapshot();
    assert.equal(snap.config.maxRecentModels, 15);
    assert.equal(snap.config.maxPinnedRecent, 4);
  });
});
