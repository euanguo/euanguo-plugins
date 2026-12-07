import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { describe, it } from "node:test";

import {
  FEATURE_LIFECYCLE_PHASE_MIGRATIONS,
  FEATURE_STORE_MIGRATIONS,
  createFeatureStore,
} from "../lib/stores/feature-store.ts";

/** A database that ran the whole journal, the way bb runs it. */
function createStore() {
  const db = new Database(":memory:");
  for (const statement of [
    ...FEATURE_STORE_MIGRATIONS,
    ...FEATURE_LIFECYCLE_PHASE_MIGRATIONS,
  ]) {
    db.exec(statement);
  }
  return { db, store: createFeatureStore(db) };
}

const base = {
  rootPath: "/home/u/HarborFeatures/x",
  hostId: "host_a",
};

describe("feature store", () => {
  it("creates a feature with its folder and lists it", () => {
    const { db, store } = createStore();
    try {
      const created = store.create({ ...base, id: "f_1", name: "AI 助手", slug: "ai-voice" });
      assert.equal(created?.state, "active");
      assert.equal(created?.rootPath, base.rootPath);
      assert.deepEqual(
        store.list().map((feature) => [feature.id, feature.name, feature.slug]),
        [["f_1", "AI 助手", "ai-voice"]],
      );
    } finally {
      db.close();
    }
  });

  it("refuses a duplicate id, a duplicate slug, a bad slug and a missing folder", () => {
    const { db, store } = createStore();
    try {
      assert.notEqual(store.create({ ...base, id: "f_a", name: "A", slug: "a1" }), null);
      assert.equal(store.create({ ...base, id: "f_a", name: "B", slug: "b1" }), null);
      assert.equal(store.create({ ...base, id: "f_b", name: "B", slug: "a1" }), null);
      assert.equal(store.create({ ...base, id: "f_c", name: "C", slug: "Not OK" }), null);
      assert.equal(store.create({ ...base, id: "f_d", name: "D", slug: "d1", rootPath: " " }), null);
    } finally {
      db.close();
    }
  });

  it("skips corrupted rows without a valid slug when listing", () => {
    const { db, store } = createStore();
    try {
      db.prepare(
        `INSERT INTO features (id, name, slug, state, position, updated_at, root_path, host_id)
         VALUES (?, ?, ?, 'active', 0, 0, ?, ?)`,
      ).run("feat_bad", "Bad Slug", "Not Valid", "/home/u/HarborFeatures/feat_bad", "host_a");
      assert.deepEqual(store.list(), []);
    } finally {
      db.close();
    }
  });

  it("adopts an outside worktree and forgets the label with the feature", () => {
    const { db, store } = createStore();
    try {
      store.create({ ...base, id: "f_a", name: "A", slug: "a1" });
      assert.equal(store.adopt({ environmentId: "env_1", featureId: "f_a" }), true);
      assert.deepEqual(store.adoptions(), { env_1: "f_a" });
      assert.equal(store.adopt({ environmentId: "env_1", featureId: "f_missing" }), false);
      assert.equal(store.remove("f_a"), true);
      assert.deepEqual(store.adoptions(), {});
    } finally {
      db.close();
    }
  });

  /** A finish removes the worktrees, so the delete that follows needs this record. */
  it("remembers the branches a feature created, and forgets them with it", () => {
    const { db, store } = createStore();
    try {
      store.create({ ...base, id: "f_a", name: "A", slug: "a1" });
      const branch = { featureId: "f_a", repositoryPath: "/code/x", hostId: "host_a", branch: "feat/a1" };
      store.recordBranch(branch);
      store.recordBranch(branch);
      assert.deepEqual(store.branches("f_a"), [{ repositoryPath: "/code/x", hostId: "host_a", branch: "feat/a1" }]);
      store.remove("f_a");
      assert.deepEqual(store.branches("f_a"), []);
    } finally {
      db.close();
    }
  });

  /** A container outlives its features, so its path is remembered separately. */
  it("remembers every container path, once", () => {
    const { db, store } = createStore();
    try {
      store.recordContainer("/Users/u/.bb/features");
      store.recordContainer("/Users/u/.bb/features");
      store.recordContainer("/Users/u/HarborFeatures");
      assert.deepEqual(store.containers().sort(), [
        "/Users/u/.bb/features",
        "/Users/u/HarborFeatures",
      ]);
    } finally {
      db.close();
    }
  });

  it("answers the current root of every machine", () => {
    const { db, store } = createStore();
    try {
      store.setFeaturesRoot("host_a", "/Users/u/.bb/features", "bb-data-v1");
      store.setFeaturesRoot("host_b", "/home/u/features", "bb-data-v1");
      assert.deepEqual(
        store.featuresRoots().sort((left, right) => left.hostId.localeCompare(right.hostId)),
        [
          { hostId: "host_a", rootPath: "/Users/u/.bb/features" },
          { hostId: "host_b", rootPath: "/home/u/features" },
        ],
      );
    } finally {
      db.close();
    }
  });

  it("archives and reopens", () => {
    const { db, store } = createStore();
    try {
      store.create({ ...base, id: "f_a", name: "A", slug: "a1" });
      assert.equal(store.setState("f_a", "archived"), true);
      assert.equal(store.find("f_a")?.state, "archived");
      assert.equal(store.setState("f_a", "active"), true);
      assert.equal(store.find("f_a")?.state, "active");
    } finally {
      db.close();
    }
  });

  it("tracks draft phase, updateSlug, materialize, and clearDraftRoot", () => {
    const { db, store } = createStore();
    try {
      const draft = store.create({
        id: "f_draft",
        name: "Draft · amber-anchor",
        slug: "draft-amber-anchor",
        rootPath: "/home/u/.bb/harbor-drafts/f_draft",
        hostId: "host_a",
        phase: "draft",
      });
      assert.equal(draft?.phase, "draft");
      assert.equal(draft?.draftRootPath, null);

      store.create({
        id: "f_taken",
        name: "Taken",
        slug: "taken-slug",
        rootPath: "/home/u/.bb/harbor-features/taken-slug",
        hostId: "host_a",
      });

      assert.equal(store.updateSlug("f_draft", "taken-slug"), false);
      assert.equal(store.updateSlug("f_draft", "Bad Slug"), false);
      assert.equal(store.updateSlug("f_draft", "planned-slug"), true);
      assert.equal(store.find("f_draft")?.slug, "planned-slug");

      assert.equal(
        store.materialize("f_draft", {
          name: "Order Notify",
          slug: "order-notify",
          rootPath: "/home/u/.bb/harbor-features/order-notify",
          draftRootPath: "/home/u/.bb/harbor-drafts/f_draft",
        }),
        true,
      );
      const materialized = store.find("f_draft");
      assert.equal(materialized?.phase, "materialized");
      assert.equal(materialized?.name, "Order Notify");
      assert.equal(materialized?.slug, "order-notify");
      assert.equal(materialized?.rootPath, "/home/u/.bb/harbor-features/order-notify");
      assert.equal(materialized?.draftRootPath, "/home/u/.bb/harbor-drafts/f_draft");

      assert.equal(store.clearDraftRoot("f_draft"), true);
      assert.equal(store.find("f_draft")?.draftRootPath, null);
    } finally {
      db.close();
    }
  });
});
