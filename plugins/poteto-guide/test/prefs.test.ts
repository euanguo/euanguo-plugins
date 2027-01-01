import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { KNOWN_SKILL_IDS } from "../lib/catalog.ts";
import {
  DEFAULT_GUIDE_PREFS,
  getPrefsStorageKey,
  loadGuidePrefs,
  saveGuidePrefs,
  toggleFavoriteId,
  type StorageLike,
} from "../lib/prefs.ts";
import {
  PREFS_STORAGE_ID,
  createPrefsStore,
  type KvStoreLike,
} from "../server/prefs-store.ts";

function createMemoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("poteto-guide prefs persistence", () => {
  const validIds = new Set(KNOWN_SKILL_IDS);

  it("defaults to favorites tab with empty favorites when storage is empty or unavailable", () => {
    assert.deepEqual(loadGuidePrefs(null, "k", validIds), DEFAULT_GUIDE_PREFS);
    const storage = createMemoryStorage();
    assert.deepEqual(loadGuidePrefs(storage, "k", validIds), {
      lastTab: "favorites",
      favorites: [],
    });
  });

  it("round-trips valid lastTab and favorites and scopes key by pluginId", () => {
    const storage = createMemoryStorage();
    const key = getPrefsStorageKey("poteto-guide");
    assert.equal(key, "bb-plugin:poteto-guide:prefs:v1");

    const saved = saveGuidePrefs(storage, key, {
      lastTab: "understand",
      favorites: ["how", "why"],
    });
    assert.equal(saved, true);
    assert.deepEqual(loadGuidePrefs(storage, key, validIds), {
      lastTab: "understand",
      favorites: ["how", "why"],
    });
  });

  it("sanitizes corrupted JSON, unknown tab names, duplicate or removed skill IDs", () => {
    const storage = createMemoryStorage();
    storage.setItem("k", "{not-json");
    assert.deepEqual(loadGuidePrefs(storage, "k", validIds), DEFAULT_GUIDE_PREFS);

    storage.setItem(
      "k",
      JSON.stringify({
        lastTab: "nonexistent-tab",
        favorites: ["how", "how", "removed-skill", 123, "why"],
      }),
    );
    assert.deepEqual(loadGuidePrefs(storage, "k", validIds), {
      lastTab: "favorites",
      favorites: ["how", "why"],
    });
  });

  it("returns false cleanly when storage throws on setItem", () => {
    const failing: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    assert.equal(
      saveGuidePrefs(failing, "k", { lastTab: "all", favorites: ["how"] }),
      false,
    );
  });

  it("toggles favorites stably preserving insertion order", () => {
    const added1 = toggleFavoriteId([], "how");
    assert.deepEqual(added1, { next: ["how"], added: true });

    const added2 = toggleFavoriteId(added1.next, "why");
    assert.deepEqual(added2, { next: ["how", "why"], added: true });

    const removed = toggleFavoriteId(added2.next, "how");
    assert.deepEqual(removed, { next: ["why"], added: false });
  });
});

function createMemoryKv(): KvStoreLike & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async <T>(key: string) => data.get(key) as T | undefined,
    set: async (key: string, value: unknown) => {
      data.set(key, value);
    },
  };
}

describe("poteto-guide backend KV prefs store", () => {
  const validIds = new Set(KNOWN_SKILL_IDS);

  it("reports hasSaved=false until first write and sanitizes persisted input", async () => {
    const kv = createMemoryKv();
    const store = createPrefsStore({ kv, validSkillIds: validIds });

    const initial = await store.get();
    assert.equal(initial.hasSaved, false);
    assert.deepEqual(initial.prefs, DEFAULT_GUIDE_PREFS);

    const saved = await store.set({
      lastTab: "verify",
      favorites: ["statechart", "statechart", "unknown-skill", "how"],
    });
    assert.deepEqual(saved, {
      lastTab: "verify",
      favorites: ["statechart", "how"],
    });

    const loaded = await store.get();
    assert.equal(loaded.hasSaved, true);
    assert.deepEqual(loaded.prefs, {
      lastTab: "verify",
      favorites: ["statechart", "how"],
    });
  });

  it("recovers safely from corrupted KV entries", async () => {
    const kv = createMemoryKv();
    kv.data.set(PREFS_STORAGE_ID, { lastTab: "bad", favorites: ["bad-id", "why"] });
    const store = createPrefsStore({ kv, validSkillIds: validIds });

    const loaded = await store.get();
    assert.equal(loaded.hasSaved, true);
    assert.deepEqual(loaded.prefs, {
      lastTab: "favorites",
      favorites: ["why"],
    });
  });
});
