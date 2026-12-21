import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { Database } from "better-sqlite3";
import {
  MAX_CORRUPT_BACKUP_CHARS,
  MAX_CORRUPT_BACKUP_ROWS,
  MAX_ITEMS_JSON_BYTES,
  MAX_STATE_JSON_BYTES,
} from "../lib/constants.ts";
import type {
  ImageFingerprintInput,
  NormalizedAnnotationItem,
} from "../lib/types.ts";
import {
  IMAGE_MARKUP_MIGRATIONS,
  ImageMarkupStoreError,
  createImageMarkupStore,
  ensureImageMarkupSchema,
} from "../server/store.ts";

function contentHash(index: number): string {
  return index.toString(16).padStart(64, "0");
}

function makeFingerprint(
  index: number,
  overrides: Partial<ImageFingerprintInput> = {},
): ImageFingerprintInput {
  return {
    contentHash: contentHash(index),
    dHash: "0000000000000000",
    canonicalPath: `/repos/sample/img/asset-${index}.png`,
    weakUrlKey: `https://example.com/images/asset-${index}.png`,
    fileName: `asset-${index}.png`,
    width: 1600,
    height: 900,
    frameTimestampMs: null,
    mimeType: "image/png",
    isCorsTainted: false,
    ...overrides,
  };
}

function makeItem(
  overrides: Partial<NormalizedAnnotationItem> = {},
): NormalizedAnnotationItem {
  return {
    id: "item-1",
    order: 0,
    kind: "comment",
    x: 0.25,
    y: 0.25,
    w: 0.2,
    h: 0.1,
    color: "#ff0000",
    text: "订单通知按钮偏移",
    ...overrides,
  };
}

function createTestEnv() {
  const sqlite = new DatabaseSync(":memory:");
  for (const migration of IMAGE_MARKUP_MIGRATIONS) {
    sqlite.exec(migration);
  }
  const warnings: string[] = [];
  const store = createImageMarkupStore(
    sqlite as unknown as Database,
    {
      warn(message) {
        warnings.push(message);
      },
    },
  );
  return { sqlite, store, warnings };
}

describe("image markup SQLite store", () => {
  it("creates scoped tables and indexes without unused secondary indexes", () => {
    const { sqlite, store } = createTestEnv();
    const columns = sqlite
      .prepare("PRAGMA table_info('image_markup_assets')")
      .all() as Array<{ name: string; pk: number }>;
    const pkCols = columns
      .filter((col) => Number(col.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((col) => col.name);
    assert.deepEqual(pkCols, ["project_id", "scope_key"]);
    assert.equal(
      columns.some((col) => col.name === "scene_aspect_ratio"),
      true,
    );

    const indexes = sqlite
      .prepare("PRAGMA index_list('image_markup_assets')")
      .all() as Array<{ name: string }>;
    const indexNames = new Set(indexes.map((row) => row.name));
    assert.equal(
      indexNames.has("idx_image_markup_assets_project_updated_at"),
      true,
    );
    assert.equal(
      indexNames.has("idx_image_markup_assets_project_asset_key"),
      true,
    );
    for (const removed of [
      "idx_image_markup_assets_content_hash",
      "idx_image_markup_assets_canonical_path",
      "idx_image_markup_assets_weak_url_key",
      "idx_image_markup_assets_dhash",
      "idx_image_markup_assets_updated_at",
    ]) {
      assert.equal(indexNames.has(removed), false, removed);
    }

    const corruptIndexes = sqlite
      .prepare("PRAGMA index_list('image_markup_corrupt_json')")
      .all() as Array<{ name: string; unique: number }>;
    assert.equal(
      corruptIndexes.some(
        (idx) =>
          idx.name === "idx_image_markup_corrupt_json_dedup" &&
          Number(idx.unique) === 1,
      ),
      true,
    );

    const settings = store.getSettings();
    assert.equal(settings.version, 1);
    assert.equal(settings.defaultOutputMode, "composited");
    assert.equal(settings.crossThreadPolicy, "prompt");
    assert.equal(settings.dHashThreshold, 5);
    assert.equal(settings.maxAssets, 300);
    assert.equal(settings.retainUnsentDrafts, true);
    assert.equal(settings.includeTextQuote, false);
    assert.equal(settings.degraded, undefined);
    assert.ok(settings.updatedAt >= 0);
  });

  it("migrates legacy pre-scopeKey tables and corrupt backups idempotently", () => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(`CREATE TABLE image_markup_assets (
      project_id TEXT NOT NULL,
      asset_key TEXT NOT NULL,
      thread_id TEXT,
      content_hash TEXT,
      dhash TEXT,
      aspect_ratio REAL,
      width INTEGER,
      height INTEGER,
      mime_type TEXT,
      frame_timestamp_ms REAL,
      canonical_path TEXT,
      weak_url_key TEXT,
      is_weak_binding INTEGER NOT NULL DEFAULT 0,
      file_name TEXT,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      origin_refs_json TEXT NOT NULL DEFAULT '[]',
      editor_state_json TEXT NOT NULL DEFAULT '{}',
      items_json TEXT NOT NULL DEFAULT '[]',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, asset_key)
    )`);
    sqlite.exec(
      "CREATE INDEX idx_image_markup_assets_content_hash ON image_markup_assets (content_hash)",
    );
    sqlite.exec(`CREATE TABLE image_markup_corrupt_json (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_table TEXT NOT NULL,
      source_key TEXT NOT NULL,
      column_name TEXT NOT NULL,
      raw_value TEXT NOT NULL,
      reason TEXT NOT NULL,
      backed_up_at INTEGER NOT NULL
    )`);

    const legacyHash = contentHash(90);
    const legacyKey = `sha256:${legacyHash}`;
    sqlite
      .prepare(
        `INSERT INTO image_markup_assets (
          project_id, asset_key, thread_id, content_hash, file_name,
          aliases_json, origin_refs_json, editor_state_json, items_json,
          revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, '[]', '[]', '{}', '[]', 2, 100, 200)`,
      )
      .run("proj_sample0001", legacyKey, "thr_legacy01", legacyHash, "legacy.png");

    sqlite
      .prepare(
        `INSERT INTO image_markup_corrupt_json (
          source_table, source_key, column_name, raw_value, reason, backed_up_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "image_markup_assets",
        `proj_sample0001/${legacyKey}`,
        "items_json",
        "x".repeat(MAX_CORRUPT_BACKUP_CHARS + 500),
        "legacy corruption",
        150,
      );

    ensureImageMarkupSchema(sqlite as unknown as Database);
    // Running a second time must be a safe no-op.
    ensureImageMarkupSchema(sqlite as unknown as Database);
    for (const migration of IMAGE_MARKUP_MIGRATIONS) {
      sqlite.exec(migration);
    }

    const store = createImageMarkupStore(sqlite as unknown as Database);
    const listed = store.listAssets({ projectId: "proj_sample0001" });
    assert.equal(listed.totalCount, 1);
    assert.equal(listed.assets[0]?.scopeKey, `proj::${legacyKey}`);
    assert.equal(listed.assets[0]?.assetKey, legacyKey);
    assert.equal(listed.assets[0]?.revision, 2);

    const backupRow = sqlite
      .prepare(
        "SELECT table_name, row_key, project_id, raw_value FROM image_markup_corrupt_json LIMIT 1",
      )
      .get() as {
      table_name: string;
      row_key: string;
      project_id: string | null;
      raw_value: string;
    };
    assert.equal(backupRow.table_name, "image_markup_assets");
    assert.equal(backupRow.project_id, "proj_sample0001");
    assert.equal(backupRow.raw_value.length, MAX_CORRUPT_BACKUP_CHARS);
  });

  it("persists settings updates and enforces schema bounds", () => {
    const { sqlite, store } = createTestEnv();
    const updated = store.updateSettings({
      defaultOutputMode: "layered",
      crossThreadPolicy: "share-project",
      dHashThreshold: 8,
      maxAssets: 40,
      retainUnsentDrafts: false,
      includeTextQuote: true,
    });
    assert.equal(updated.defaultOutputMode, "layered");
    assert.equal(updated.crossThreadPolicy, "share-project");
    assert.equal(updated.dHashThreshold, 8);
    assert.equal(updated.maxAssets, 40);
    assert.equal(updated.retainUnsentDrafts, false);
    assert.equal(updated.includeTextQuote, true);

    const reopened = createImageMarkupStore(sqlite as unknown as Database);
    assert.deepEqual(reopened.getSettings(), updated);

    const partial = reopened.updateSettings({
      retainUnsentDrafts: true,
    });
    assert.equal(partial.retainUnsentDrafts, true);
    assert.equal(partial.includeTextQuote, true);
    assert.equal(partial.defaultOutputMode, "layered");
    assert.equal(partial.maxAssets, 40);
    assert.ok(partial.updatedAt > updated.updatedAt);

    assert.throws(() => reopened.updateSettings({ maxAssets: 5 }));
    assert.throws(() => reopened.updateSettings({ dHashThreshold: 17 }));
  });

  it("isolates annotations across threads with explicit scopeKey semantics", () => {
    const { store } = createTestEnv();
    const fp = makeFingerprint(77, { fileName: "shared.png" });

    // Under default `prompt` policy, saving creates a thread-scoped row.
    const thrA = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_a",
      fingerprint: fp,
      sourceKind: "markdown",
      editorStateJson: { version: "1", owner: "a" },
      items: [makeItem({ text: "线程 A 批注" })],
    });
    assert.equal(thrA.scopeKey, `thr:thr_a::sha256:${contentHash(77)}`);

    // Saving from thr_b under `prompt` must NOT overwrite thr_a's row.
    const thrB = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_b",
      fingerprint: fp,
      sourceKind: "markdown",
      editorStateJson: { version: "1", owner: "b" },
      items: [makeItem({ text: "线程 B 批注" })],
    });
    assert.equal(thrB.scopeKey, `thr:thr_b::sha256:${contentHash(77)}`);
    assert.notEqual(thrA.scopeKey, thrB.scopeKey);

    // Explicit `scope: "project"` creates a proj:: row.
    const projRow = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_a",
      scope: "project",
      fingerprint: fp,
      sourceKind: "markdown",
      editorStateJson: { version: "1", owner: "proj" },
      items: [makeItem({ text: "项目共享批注" })],
    });
    assert.equal(projRow.scopeKey, `proj::sha256:${contentHash(77)}`);

    // Under `prompt`, thr_c saving with auto scope must NOT silently overwrite thr_a's proj:: row!
    const thrC = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_c",
      scope: "auto",
      fingerprint: fp,
      sourceKind: "markdown",
      editorStateJson: { version: "1", owner: "c" },
      items: [makeItem({ text: "线程 C 独立批注" })],
    });
    assert.equal(thrC.scopeKey, `thr:thr_c::sha256:${contentHash(77)}`);

    // Confirm proj:: row is untouched.
    const projCheck = store.matchImage({
      projectId: "proj_sample0001",
      threadId: "thr_d",
      fingerprint: fp,
    });
    assert.equal(projCheck.kind, "exact");
    assert.equal(projCheck.asset?.scopeKey, projRow.scopeKey);
    assert.equal(projCheck.isCrossThread, true);

    // Passing expectedRevision > 0 under `prompt` updates the existing proj:: row when no own thr: row exists.
    const updatedProj = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_d",
      scope: "auto",
      expectedRevision: projRow.revision,
      fingerprint: fp,
      sourceKind: "markdown",
      editorStateJson: { version: "1", owner: "proj-updated" },
      items: [makeItem({ text: "项目共享批注 v2" })],
    });
    assert.equal(updatedProj.scopeKey, projRow.scopeKey);
    assert.equal(updatedProj.revision, projRow.revision + 1);

    // Own thr: row beats proj:: row when matching in prompt/share-project mode.
    const matchA = store.matchImage({
      projectId: "proj_sample0001",
      threadId: "thr_a",
      fingerprint: fp,
    });
    assert.equal(matchA.asset?.scopeKey, thrA.scopeKey);
    assert.equal(matchA.isCrossThread, false);

    // isolate-thread only matches current thread's rows and refuses cross-thread migrate source.
    store.updateSettings({ crossThreadPolicy: "isolate-thread" });
    const matchE = store.matchImage({
      projectId: "proj_sample0001",
      threadId: "thr_e",
      fingerprint: fp,
    });
    assert.equal(matchE.kind, "none");
    assert.throws(
      () =>
        store.migrateAnnotation({
          projectId: "proj_sample0001",
          threadId: "thr_e",
          sourceAssetKey: thrA.assetKey,
          sourceScopeKey: thrA.scopeKey,
          targetFingerprint: makeFingerprint(78),
        }),
      (error: unknown) =>
        error instanceof ImageMarkupStoreError && error.code === "not_found",
    );

    // deleteAsset with scopeKey removes only that exact scope row.
    assert.deepEqual(
      store.deleteAsset({
        projectId: "proj_sample0001",
        assetKey: thrA.assetKey,
        scopeKey: thrA.scopeKey,
      }),
      { deleted: true },
    );
    const remaining = store.listAssets({ projectId: "proj_sample0001" });
    assert.equal(
      remaining.assets.some((a) => a.scopeKey === thrB.scopeKey),
      true,
    );
    assert.equal(
      remaining.assets.some((a) => a.scopeKey === thrA.scopeKey),
      false,
    );
  });

  it("saves annotations, merges aliases and origin refs, and supports list search", () => {
    const { store } = createTestEnv();
    const first = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
      fingerprint: makeFingerprint(1, {
        fileName: "hero-v1.png",
        canonicalPath: "/repos/sample/img/hero-v1.png",
        weakUrlKey:
          "https://example.com/images/hero-v1.png?token=abc",
      }),
      sourceKind: "markdown",
      editorStateJson: { version: "1", objects: [{ type: "rect" }] },
      items: [makeItem()],
    });
    assert.equal(first.assetKey, `sha256:${contentHash(1)}`);
    assert.equal(first.revision, 1);
    assert.equal(first.fileName, "hero-v1.png");
    assert.deepEqual(first.aliases, ["hero-v1.png"]);
    assert.equal(first.originRefs.length, 1);
    assert.equal(first.originRefs[0]?.sourceKind, "markdown");
    assert.equal(
      first.originRefs[0]?.pathOrUrl,
      "https://example.com/images/hero-v1.png",
    );
    assert.equal(first.aspectRatio, 1600 / 900);
    assert.equal(first.isWeakBinding, false);

    const second = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
      fingerprint: makeFingerprint(1, {
        fileName: "hero-v2.png",
        canonicalPath: "/repos/sample/moved/hero-v2.png",
        weakUrlKey:
          "https://example.com/images/hero-v2.png?b=2&a=1&sig=old",
      }),
      sourceKind: "file-preview",
      editorStateJson: { version: "1", objects: [{ type: "circle" }] },
      items: [makeItem({ text: "订单通知主按钮" })],
    });
    assert.equal(second.revision, 2);
    assert.equal(second.createdAt, first.createdAt);
    assert.ok(second.updatedAt > first.updatedAt);
    assert.equal(second.fileName, "hero-v2.png");
    assert.ok(second.aliases.includes("hero-v1.png"));
    assert.ok(second.aliases.includes("hero-v2.png"));
    assert.equal(second.originRefs.length, 2);
    assert.equal(
      second.weakUrlKey,
      "https://example.com/images/hero-v2.png?a=1&b=2",
    );

    const third = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
      fingerprint: makeFingerprint(1, {
        fileName: "hero-v2.png",
        canonicalPath: "/repos/sample/moved/hero-v2.png",
        weakUrlKey:
          "https://example.com/images/hero-v2.png?b=2&a=1&sig=rotated",
      }),
      sourceKind: "file-preview",
      editorStateJson: { version: "1", objects: [] },
      items: [makeItem({ text: "订单通知主按钮" })],
    });
    assert.equal(third.aliases.length, 2);
    assert.equal(third.originRefs.length, 2);

    const exact = store.matchImage({
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
      fingerprint: makeFingerprint(1, {
        fileName: "hero-v3.png",
        canonicalPath: "/repos/sample-worktree/hero-v3.png",
        weakUrlKey: "https://example.com/images/hero-v3.png",
      }),
    });
    assert.equal(exact.kind, "exact");
    assert.equal(exact.asset?.assetKey, `sha256:${contentHash(1)}`);
    assert.equal(exact.asset?.fileName, "hero-v2.png");

    const aliasSearch = store.listAssets({
      projectId: "proj_sample0001",
      query: "hero-v1",
    });
    assert.equal(aliasSearch.totalCount, 1);
    assert.equal(
      aliasSearch.assets[0]?.assetKey,
      `sha256:${contentHash(1)}`,
    );
    const noteSearch = store.listAssets({
      projectId: "proj_sample0001",
      query: "订单通知主按钮",
    });
    assert.equal(noteSearch.totalCount, 1);
    const missingSearch = store.listAssets({
      projectId: "proj_sample0001",
      query: "not-found",
    });
    assert.equal(missingSearch.totalCount, 0);

    store.saveAnnotation({
      projectId: "proj_sample0002",
      threadId: "thr_sample0003",
      fingerprint: makeFingerprint(2, {
        fileName: "footer-banner.png",
      }),
      sourceKind: "gallery",
      editorStateJson: { version: "1", objects: [] },
      items: [makeItem({ text: "页脚调整" })],
    });

    const projectOnly = store.listAssets({
      projectId: "proj_sample0001",
    });
    assert.equal(projectOnly.totalCount, 1);
    const limited = store.listAssets({ limit: 1 });
    assert.equal(limited.assets.length, 1);
    assert.equal(limited.totalCount, 2);
  });

  it("enforces optimistic revisions, MAX_STATE_JSON_BYTES, and MAX_ITEMS_JSON_BYTES", () => {
    const { store } = createTestEnv();
    const base = {
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
      fingerprint: makeFingerprint(20),
      sourceKind: "markdown" as const,
      editorStateJson: { version: "1" },
      items: [makeItem()],
    };

    const created = store.saveAnnotation({
      ...base,
      expectedRevision: 0,
    });
    assert.equal(created.revision, 1);

    assert.throws(
      () =>
        store.saveAnnotation({
          ...base,
          expectedRevision: 0,
        }),
      (error: unknown) =>
        error instanceof ImageMarkupStoreError &&
        error.code === "conflict",
    );

    const updated = store.saveAnnotation({
      ...base,
      expectedRevision: 1,
    });
    assert.equal(updated.revision, 2);

    assert.throws(
      () =>
        store.saveAnnotation({
          ...base,
          editorStateJson: {
            payload: "汉".repeat(
              Math.floor(MAX_STATE_JSON_BYTES / 3) + 10,
            ),
          },
          expectedRevision: 2,
        }),
      (error: unknown) =>
        error instanceof ImageMarkupStoreError &&
        error.code === "invalid",
    );

    // Exceed MAX_ITEMS_JSON_BYTES with UTF-8 items (each item text max 4000 chars -> 100 items * 11KB > 1MiB)
    const oversizedItems: NormalizedAnnotationItem[] = [];
    for (let i = 0; i < 120; i += 1) {
      oversizedItems.push(
        makeItem({
          id: `big-${i}`,
          order: i,
          text: "汉".repeat(3800),
        }),
      );
    }
    assert.ok(
      new TextEncoder().encode(JSON.stringify(oversizedItems)).byteLength >
        MAX_ITEMS_JSON_BYTES,
    );
    assert.throws(
      () =>
        store.saveAnnotation({
          ...base,
          items: oversizedItems,
          expectedRevision: 2,
        }),
      (error: unknown) =>
        error instanceof ImageMarkupStoreError &&
        error.code === "invalid",
    );

    const afterFailure = store.listAssets({
      projectId: "proj_sample0001",
    });
    assert.equal(afterFailure.totalCount, 1);
    assert.equal(afterFailure.assets[0]?.revision, 2);
  });

  it("migrates state and items using source sceneAspectRatio and records mismatch honestly", () => {
    const { store } = createTestEnv();
    const source = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
      scope: "thread",
      sceneAspectRatio: 1,
      fingerprint: makeFingerprint(30, {
        width: 1000,
        height: 1000,
        dHash: "0000000000000000",
        canonicalPath: "/repos/sample/source.png",
        weakUrlKey: "https://example.com/images/source.png",
        fileName: "source.png",
      }),
      sourceKind: "attachment",
      editorStateJson: {
        version: "1",
        canvas: { width: 1000, height: 1000 },
        objects: [{ type: "rect", left: 10, top: 20 }],
      },
      items: [
        makeItem({
          id: "item-1",
          x: 0.25,
          y: 0.25,
          w: 0.25,
          h: 0.25,
        }),
      ],
    });

    const targetFingerprint = makeFingerprint(31, {
      width: 2000,
      height: 1000,
      dHash: "0000000000000003",
      mimeType: "image/webp",
      canonicalPath: "/repos/sample/target.webp",
      weakUrlKey: "https://example.com/images/target.webp",
      fileName: "target.webp",
    });
    const target = store.migrateAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_sample0002",
      sourceAssetKey: source.assetKey,
      sourceScopeKey: source.scopeKey,
      targetFingerprint,
      targetScope: "project",
      sourceKind: "file-preview",
      expectedRevision: 0,
    });

    assert.equal(target.assetKey, `sha256:${contentHash(31)}`);
    assert.equal(target.scopeKey, `proj::sha256:${contentHash(31)}`);
    assert.equal(target.revision, 1);
    assert.deepEqual(target.editorStateJson, source.editorStateJson);
    assert.equal(target.aspectRatio, 2);
    // Because only `items` were transformed and editorStateJson still reflects the 1:1 source scene:
    assert.equal(target.sceneAspectRatio, 1);
    assert.ok(Math.abs(target.items[0]!.x - 0.375) < 1e-9);
    assert.ok(Math.abs(target.items[0]!.w - 0.125) < 1e-9);
    assert.equal(target.aliases.includes("source.png"), true);
    assert.equal(target.aliases.includes("target.webp"), true);
    assert.equal(
      target.originRefs.some((ref) => ref.sourceKind === "attachment"),
      true,
    );
    assert.equal(
      target.originRefs.some((ref) => ref.sourceKind === "file-preview"),
      true,
    );

    // Stale expectedRevision fails cleanly with conflict.
    assert.throws(
      () =>
        store.migrateAnnotation({
          projectId: "proj_sample0001",
          threadId: "thr_sample0002",
          sourceAssetKey: source.assetKey,
          sourceScopeKey: source.scopeKey,
          targetFingerprint,
          targetScope: "project",
          expectedRevision: 0,
        }),
      (error: unknown) =>
        error instanceof ImageMarkupStoreError && error.code === "conflict",
    );
  });

  it("prunes least recently updated assets per project without cross-project eviction", () => {
    const { store } = createTestEnv();
    store.updateSettings({ maxAssets: 20 });

    for (let index = 1; index <= 20; index += 1) {
      store.saveAnnotation({
        projectId: "proj_a",
        threadId: "thr_sample0001",
        fingerprint: makeFingerprint(index, {
          canonicalPath: `/repos/a/${index}.png`,
          weakUrlKey: `https://example.com/a/${index}.png`,
          fileName: `a-${index}.png`,
        }),
        sourceKind: "gallery",
        editorStateJson: {},
        items: [],
      });
    }

    // Saving 10 assets in proj_b must NOT evict anything from proj_a!
    for (let index = 101; index <= 110; index += 1) {
      store.saveAnnotation({
        projectId: "proj_b",
        threadId: "thr_sample0002",
        fingerprint: makeFingerprint(index, {
          canonicalPath: `/repos/b/${index}.png`,
          weakUrlKey: `https://example.com/b/${index}.png`,
          fileName: `b-${index}.png`,
        }),
        sourceKind: "gallery",
        editorStateJson: {},
        items: [],
      });
    }
    assert.equal(store.listAssets({ projectId: "proj_a" }).totalCount, 20);
    assert.equal(store.listAssets({ projectId: "proj_b" }).totalCount, 10);

    // Touch asset 1 in proj_a, then add asset 21 -> asset 2 evicted, asset 1 retained.
    store.saveAnnotation({
      projectId: "proj_a",
      threadId: "thr_sample0001",
      fingerprint: makeFingerprint(1, { fileName: "a-1-touched.png" }),
      sourceKind: "gallery",
      editorStateJson: {},
      items: [],
    });
    store.saveAnnotation({
      projectId: "proj_a",
      threadId: "thr_sample0001",
      fingerprint: makeFingerprint(21, { fileName: "a-21.png" }),
      sourceKind: "gallery",
      editorStateJson: {},
      items: [],
    });

    const listedA = store.listAssets({ projectId: "proj_a", limit: 200 });
    assert.equal(listedA.totalCount, 20);
    const keysA = new Set(listedA.assets.map((asset) => asset.assetKey));
    assert.equal(keysA.has(`sha256:${contentHash(2)}`), false);
    assert.equal(keysA.has(`sha256:${contentHash(1)}`), true);
    assert.equal(keysA.has(`sha256:${contentHash(21)}`), true);
    assert.equal(store.listAssets({ projectId: "proj_b" }).totalCount, 10);
  });

  it("marks corrupt settings as degraded and skips auto-pruning until fixed", () => {
    const { sqlite, store } = createTestEnv();
    store.updateSettings({ maxAssets: 20 });
    for (let index = 1; index <= 25; index += 1) {
      store.saveAnnotation({
        projectId: "proj_degraded",
        threadId: "thr_sample0001",
        fingerprint: makeFingerprint(index),
        sourceKind: "gallery",
        editorStateJson: {},
        items: [],
      });
    }
    assert.equal(store.listAssets({ projectId: "proj_degraded" }).totalCount, 20);

    // Corrupt settings row while maxAssets was 20, then save 25 more assets.
    sqlite
      .prepare(
        "UPDATE image_markup_settings SET value = ? WHERE key = 'config_v1'",
      )
      .run("{corrupt-settings");
    const degraded = store.getSettings();
    assert.equal(degraded.degraded, true);
    assert.equal(degraded.maxAssets, 300);

    // Even if we insert directly to exceed default 300, degraded must skip pruning.
    sqlite
      .prepare(
        `INSERT INTO image_markup_settings (key, value, updated_at)
         VALUES ('config_v1', '{bad', 1)
         ON CONFLICT(key) DO UPDATE SET value = '{bad'`,
      )
      .run();
    for (let index = 1; index <= 22; index += 1) {
      store.saveAnnotation({
        projectId: "proj_degraded_2",
        threadId: "thr_sample0001",
        fingerprint: makeFingerprint(index + 500),
        sourceKind: "gallery",
        editorStateJson: {},
        items: [],
      });
    }
    // Raise above 20 via direct SQL insert to simulate existing >300 assets; degraded skips pruning.
    const insertStmt = sqlite.prepare(
      `INSERT INTO image_markup_assets (
        project_id, scope_key, asset_key, thread_id, content_hash,
        aliases_json, origin_refs_json, editor_state_json, items_json,
        revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, '[]', '[]', '{}', '[]', 1, 10, 10)`,
    );
    for (let i = 1; i <= 305; i += 1) {
      const h = contentHash(i + 1000);
      insertStmt.run("proj_huge", `proj::sha256:${h}`, `sha256:${h}`, "thr_1", h);
    }
    store.saveAnnotation({
      projectId: "proj_huge",
      threadId: "thr_1",
      fingerprint: makeFingerprint(9999),
      sourceKind: "gallery",
      editorStateJson: {},
      items: [],
    });
    assert.equal(store.listAssets({ projectId: "proj_huge" }).totalCount, 306);

    // Explicit updateSettings clears degraded and enforces per-project maxAssets.
    const repaired = store.updateSettings({ maxAssets: 25 });
    assert.equal(repaired.degraded, undefined);
    assert.equal(store.getSettings().degraded, undefined);
    assert.equal(store.listAssets({ projectId: "proj_huge" }).totalCount, 25);
  });

  it("truncates, deduplicates, caps, and sync-cleans corrupt JSON backups", () => {
    const { sqlite, store, warnings } = createTestEnv();
    const corrupt = store.saveAnnotation({
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
      fingerprint: makeFingerprint(41, { fileName: "corrupt.png" }),
      sourceKind: "markdown",
      editorStateJson: { version: "1", objects: [{ type: "circle" }] },
      items: [makeItem({ text: "损坏资产" })],
    });

    sqlite
      .prepare(
        `UPDATE image_markup_assets
         SET aliases_json = ?,
             origin_refs_json = ?,
             editor_state_json = ?,
             items_json = ?
         WHERE project_id = ? AND scope_key = ?`,
      )
      .run(
        `{bad-${"x".repeat(MAX_CORRUPT_BACKUP_CHARS + 500)}`,
        '{"not":"array"}',
        "[]",
        "not-json",
        "proj_sample0001",
        corrupt.scopeKey,
      );

    const listed = store.listAssets({ projectId: "proj_sample0001" });
    assert.equal(listed.totalCount, 1);
    assert.deepEqual(listed.assets[0]?.aliases, []);
    assert.deepEqual(listed.assets[0]?.originRefs, []);
    assert.deepEqual(listed.assets[0]?.editorStateJson, {});
    assert.deepEqual(listed.assets[0]?.items, []);
    assert.ok(warnings.length >= 4);

    const aliasBackup = sqlite
      .prepare(
        `SELECT raw_value FROM image_markup_corrupt_json
         WHERE table_name = 'image_markup_assets' AND column_name = 'aliases_json'`,
      )
      .get() as { raw_value: string };
    assert.equal(aliasBackup.raw_value.length, MAX_CORRUPT_BACKUP_CHARS);

    // Re-reading does not duplicate backups.
    const countBefore = Number(
      (
        sqlite
          .prepare("SELECT COUNT(*) AS count FROM image_markup_corrupt_json")
          .get() as { count: number }
      ).count,
    );
    store.listAssets({ projectId: "proj_sample0001" });
    const countAfter = Number(
      (
        sqlite
          .prepare("SELECT COUNT(*) AS count FROM image_markup_corrupt_json")
          .get() as { count: number }
      ).count,
    );
    assert.equal(countAfter, countBefore);

    // deleteAsset cleans its corresponding corrupt backup rows.
    store.deleteAsset({
      projectId: "proj_sample0001",
      assetKey: corrupt.assetKey,
      scopeKey: corrupt.scopeKey,
    });
    const afterDelete = Number(
      (
        sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM image_markup_corrupt_json WHERE table_name = 'image_markup_assets'",
          )
          .get() as { count: number }
      ).count,
    );
    assert.equal(afterDelete, 0);

    // Cap total corrupt backups at MAX_CORRUPT_BACKUP_ROWS (50).
    for (let i = 1; i <= MAX_CORRUPT_BACKUP_ROWS + 15; i += 1) {
      const saved = store.saveAnnotation({
        projectId: i % 2 === 0 ? "proj_c1" : "proj_c2",
        threadId: "thr_1",
        fingerprint: makeFingerprint(2000 + i),
        sourceKind: "gallery",
        editorStateJson: {},
        items: [],
      });
      sqlite
        .prepare(
          "UPDATE image_markup_assets SET editor_state_json = ? WHERE project_id = ? AND scope_key = ?",
        )
        .run(`{broken-${i}`, saved.projectId, saved.scopeKey);
    }
    store.listAssets({ limit: 200 });
    const capped = Number(
      (
        sqlite
          .prepare("SELECT COUNT(*) AS count FROM image_markup_corrupt_json")
          .get() as { count: number }
      ).count,
    );
    assert.equal(capped, MAX_CORRUPT_BACKUP_ROWS);

    // clearProjectAssets clears only that project's backups.
    const c1Before = Number(
      (
        sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM image_markup_corrupt_json WHERE project_id = 'proj_c1'",
          )
          .get() as { count: number }
      ).count,
    );
    assert.ok(c1Before > 0);
    store.clearProjectAssets({ projectId: "proj_c1" });
    const c1After = Number(
      (
        sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM image_markup_corrupt_json WHERE project_id = 'proj_c1'",
          )
          .get() as { count: number }
      ).count,
    );
    assert.equal(c1After, 0);

    // clearAllAssets requires confirmAll: true and clears all asset backups.
    store.clearAllAssets({ confirmAll: true });
    const allAfter = Number(
      (
        sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM image_markup_corrupt_json WHERE table_name = 'image_markup_assets'",
          )
          .get() as { count: number }
      ).count,
    );
    assert.equal(allAfter, 0);
  });

  it("requires projectId for clearProjectAssets and confirmAll for clearAllAssets", () => {
    const { store } = createTestEnv();
    for (let index = 50; index <= 52; index += 1) {
      store.saveAnnotation({
        projectId:
          index === 52 ? "proj_sample0002" : "proj_sample0001",
        threadId: "thr_sample0001",
        fingerprint: makeFingerprint(index),
        sourceKind: "gallery",
        editorStateJson: {},
        items: [],
      });
    }

    assert.throws(() =>
      (store.clearProjectAssets as (input?: unknown) => unknown)(undefined),
    );
    assert.throws(() =>
      (store.clearAllAssets as (input: unknown) => unknown)({ confirmAll: false }),
    );

    assert.deepEqual(
      store.clearProjectAssets({ projectId: "proj_sample0001" }),
      { deletedCount: 2 },
    );
    assert.equal(
      store.listAssets({ projectId: "proj_sample0001" }).totalCount,
      0,
    );
    assert.equal(
      store.listAssets({ projectId: "proj_sample0002" }).totalCount,
      1,
    );

    assert.deepEqual(store.clearAllAssets({ confirmAll: true }), {
      deletedCount: 1,
    });
    assert.equal(store.listAssets().totalCount, 0);
  });
});
