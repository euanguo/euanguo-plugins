import { createHash } from "node:crypto";
import type { Database } from "better-sqlite3";
import { z } from "zod";
import {
  DEFAULT_DHASH_THRESHOLD,
  DEFAULT_MAX_ASSETS,
  MAX_ANNOTATION_ITEMS,
  MAX_CORRUPT_BACKUP_CHARS,
  MAX_CORRUPT_BACKUP_ROWS,
  MAX_ITEMS_JSON_BYTES,
  MAX_STATE_JSON_BYTES,
} from "../lib/constants.ts";
import {
  classifyImageMatch,
  deriveAssetKey,
  deriveScopeKey,
  isAspectRatioCompatible,
  migrateNormalizedItems,
  normalizeCanonicalPath,
  normalizeWeakUrlKey,
} from "../lib/image-identity.ts";
import {
  deleteInputSchema,
  imageAnnotationAssetSchema,
  imageMarkupRpcContract,
  imageMatchResultSchema,
  imageOriginRefSchema,
  listInputSchema,
  matchInputSchema,
  migrateInputSchema,
  normalizedAnnotationItemSchema,
  saveInputSchema,
  settingsSchema,
  updateSettingsInputSchema,
} from "../lib/rpc-contract.ts";
import type {
  ImageAnnotationAsset,
  ImageFingerprintInput,
  ImageMarkupSettings,
  ImageMatchResult,
  ImageOriginRef,
  NormalizedAnnotationItem,
  SaveScope,
} from "../lib/types.ts";

const CONFIG_KEY = "config_v1";
const MAX_ALIASES = 20;
const MAX_ORIGIN_REFS = 20;
const DEFAULT_LIST_LIMIT = 50;

const ASSET_COLUMNS = `
  project_id,
  scope_key,
  asset_key,
  thread_id,
  content_hash,
  dhash,
  aspect_ratio,
  scene_aspect_ratio,
  width,
  height,
  mime_type,
  frame_timestamp_ms,
  canonical_path,
  weak_url_key,
  is_weak_binding,
  file_name,
  aliases_json,
  origin_refs_json,
  editor_state_json,
  items_json,
  revision,
  created_at,
  updated_at
`;

const MATCH_COLUMNS = `
  project_id,
  scope_key,
  asset_key,
  thread_id,
  content_hash,
  dhash,
  aspect_ratio,
  scene_aspect_ratio,
  width,
  height,
  mime_type,
  frame_timestamp_ms,
  canonical_path,
  weak_url_key,
  is_weak_binding,
  file_name,
  revision,
  created_at,
  updated_at
`;

export const IMAGE_MARKUP_MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS image_markup_assets (
    project_id         TEXT NOT NULL,
    scope_key          TEXT NOT NULL,
    asset_key          TEXT NOT NULL,
    thread_id          TEXT,
    content_hash       TEXT,
    dhash              TEXT,
    aspect_ratio       REAL,
    scene_aspect_ratio REAL,
    width              INTEGER,
    height             INTEGER,
    mime_type          TEXT,
    frame_timestamp_ms REAL,
    canonical_path     TEXT,
    weak_url_key       TEXT,
    is_weak_binding    INTEGER NOT NULL DEFAULT 0,
    file_name          TEXT,
    aliases_json       TEXT NOT NULL DEFAULT '[]',
    origin_refs_json   TEXT NOT NULL DEFAULT '[]',
    editor_state_json  TEXT NOT NULL DEFAULT '{}',
    items_json         TEXT NOT NULL DEFAULT '[]',
    revision           INTEGER NOT NULL DEFAULT 1,
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL,
    PRIMARY KEY (project_id, scope_key)
  )`,
  `DROP INDEX IF EXISTS idx_image_markup_assets_content_hash`,
  `DROP INDEX IF EXISTS idx_image_markup_assets_canonical_path`,
  `DROP INDEX IF EXISTS idx_image_markup_assets_weak_url_key`,
  `DROP INDEX IF EXISTS idx_image_markup_assets_dhash`,
  `DROP INDEX IF EXISTS idx_image_markup_assets_updated_at`,
  `CREATE INDEX IF NOT EXISTS idx_image_markup_assets_project_updated_at
    ON image_markup_assets (project_id, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_image_markup_assets_project_asset_key
    ON image_markup_assets (project_id, asset_key)`,
  `CREATE TABLE IF NOT EXISTS image_markup_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS image_markup_corrupt_json (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name   TEXT NOT NULL,
    row_key      TEXT NOT NULL,
    project_id   TEXT,
    column_name  TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    raw_value    TEXT NOT NULL,
    reason       TEXT NOT NULL,
    created_at   INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_image_markup_corrupt_json_dedup
    ON image_markup_corrupt_json (table_name, row_key, content_hash)`,
];

export type ImageMarkupStoreErrorCode = "conflict" | "invalid" | "not_found";

export class ImageMarkupStoreError extends Error {
  readonly code: ImageMarkupStoreErrorCode;

  constructor(code: ImageMarkupStoreErrorCode, message: string) {
    super(message);
    this.name = "ImageMarkupStoreError";
    this.code = code;
  }
}

export interface ImageMarkupStoreLoggerLike {
  warn(message: string): void;
}

export interface ImageMarkupStore {
  getSettings(): ImageMarkupSettings;
  updateSettings(
    input: z.infer<typeof updateSettingsInputSchema>,
  ): ImageMarkupSettings;
  matchImage(input: z.infer<typeof matchInputSchema>): ImageMatchResult;
  saveAnnotation(
    input: z.infer<typeof saveInputSchema>,
  ): ImageAnnotationAsset;
  migrateAnnotation(
    input: z.infer<typeof migrateInputSchema>,
  ): ImageAnnotationAsset;
  listAssets(
    input?: z.infer<typeof listInputSchema>,
  ): {
    assets: ImageAnnotationAsset[];
    totalCount: number;
  };
  deleteAsset(
    input: z.infer<typeof deleteInputSchema>,
  ): { deleted: boolean };
  clearProjectAssets(
    input: z.infer<typeof imageMarkupRpcContract.clearProjectAssets.input>,
  ): { deletedCount: number };
  clearAllAssets(
    input: z.infer<typeof imageMarkupRpcContract.clearAllAssets.input>,
  ): { deletedCount: number };
}

interface SafeParser<T> {
  safeParse(
    input: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { message?: string } };
}

interface StoredAssetRow {
  project_id: unknown;
  scope_key: unknown;
  asset_key: unknown;
  thread_id: unknown;
  content_hash: unknown;
  dhash: unknown;
  aspect_ratio: unknown;
  scene_aspect_ratio: unknown;
  width: unknown;
  height: unknown;
  mime_type: unknown;
  frame_timestamp_ms: unknown;
  canonical_path: unknown;
  weak_url_key: unknown;
  is_weak_binding: unknown;
  file_name: unknown;
  aliases_json: unknown;
  origin_refs_json: unknown;
  editor_state_json: unknown;
  items_json: unknown;
  revision: unknown;
  created_at: unknown;
  updated_at: unknown;
}

interface StoredAssetSearchRow {
  project_id: unknown;
  scope_key: unknown;
  asset_key: unknown;
  file_name: unknown;
  aliases_json: unknown;
  items_json: unknown;
}

interface StoredMatchCandidateRow {
  project_id: unknown;
  scope_key: unknown;
  asset_key: unknown;
  thread_id: unknown;
  content_hash: unknown;
  dhash: unknown;
  aspect_ratio: unknown;
  scene_aspect_ratio: unknown;
  width: unknown;
  height: unknown;
  mime_type: unknown;
  frame_timestamp_ms: unknown;
  canonical_path: unknown;
  weak_url_key: unknown;
  is_weak_binding: unknown;
  file_name: unknown;
  revision: unknown;
  created_at: unknown;
  updated_at: unknown;
}

const textEncoder = new TextEncoder();

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function truncateCorruptRaw(value: string): string {
  if (value.length <= MAX_CORRUPT_BACKUP_CHARS) return value;
  return value.slice(0, MAX_CORRUPT_BACKUP_CHARS);
}

function tableColumns(db: Database, tableName: string): Set<string> | null {
  const exists = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(tableName);
  if (!exists) return null;
  const rows = db
    .prepare(`PRAGMA table_info('${tableName}')`)
    .all() as Array<{ name?: unknown }>;
  return new Set(
    rows
      .map((row) => (typeof row.name === "string" ? row.name : ""))
      .filter((name) => name.length > 0),
  );
}

function runInTransaction<T>(db: Database, action: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback errors if SQLite already aborted the transaction
    }
    throw error;
  }
}

function isConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (
    typeof code === "string" &&
    code.startsWith("SQLITE_CONSTRAINT")
  ) {
    return true;
  }
  const message =
    error instanceof Error ? error.message : String(error);
  return (
    message.includes("UNIQUE constraint failed") ||
    message.includes("PRIMARY KEY constraint failed")
  );
}

/**
 * Idempotently upgrades pre-scopeKey `image_markup_assets` and legacy
 * `image_markup_corrupt_json` tables without losing existing annotations.
 */
export function ensureImageMarkupSchema(db: Database): void {
  const assetCols = tableColumns(db, "image_markup_assets");
  if (assetCols) {
    if (!assetCols.has("scope_key")) {
      const hasSceneRatio = assetCols.has("scene_aspect_ratio");
      runInTransaction(db, () => {
        db.exec("DROP TABLE IF EXISTS image_markup_assets_v2");
        db.exec(`CREATE TABLE image_markup_assets_v2 (
          project_id         TEXT NOT NULL,
          scope_key          TEXT NOT NULL,
          asset_key          TEXT NOT NULL,
          thread_id          TEXT,
          content_hash       TEXT,
          dhash              TEXT,
          aspect_ratio       REAL,
          scene_aspect_ratio REAL,
          width              INTEGER,
          height             INTEGER,
          mime_type          TEXT,
          frame_timestamp_ms REAL,
          canonical_path     TEXT,
          weak_url_key       TEXT,
          is_weak_binding    INTEGER NOT NULL DEFAULT 0,
          file_name          TEXT,
          aliases_json       TEXT NOT NULL DEFAULT '[]',
          origin_refs_json   TEXT NOT NULL DEFAULT '[]',
          editor_state_json  TEXT NOT NULL DEFAULT '{}',
          items_json         TEXT NOT NULL DEFAULT '[]',
          revision           INTEGER NOT NULL DEFAULT 1,
          created_at         INTEGER NOT NULL,
          updated_at         INTEGER NOT NULL,
          PRIMARY KEY (project_id, scope_key)
        )`);
        db.exec(`INSERT INTO image_markup_assets_v2 (
          project_id,
          scope_key,
          asset_key,
          thread_id,
          content_hash,
          dhash,
          aspect_ratio,
          scene_aspect_ratio,
          width,
          height,
          mime_type,
          frame_timestamp_ms,
          canonical_path,
          weak_url_key,
          is_weak_binding,
          file_name,
          aliases_json,
          origin_refs_json,
          editor_state_json,
          items_json,
          revision,
          created_at,
          updated_at
        )
        SELECT
          project_id,
          'proj::' || asset_key,
          asset_key,
          thread_id,
          content_hash,
          dhash,
          aspect_ratio,
          ${hasSceneRatio ? "scene_aspect_ratio" : "NULL"},
          width,
          height,
          mime_type,
          frame_timestamp_ms,
          canonical_path,
          weak_url_key,
          is_weak_binding,
          file_name,
          aliases_json,
          origin_refs_json,
          editor_state_json,
          items_json,
          revision,
          created_at,
          updated_at
        FROM image_markup_assets`);
        db.exec("DROP TABLE image_markup_assets");
        db.exec(
          "ALTER TABLE image_markup_assets_v2 RENAME TO image_markup_assets",
        );
      });
    } else if (!assetCols.has("scene_aspect_ratio")) {
      db.exec(
        "ALTER TABLE image_markup_assets ADD COLUMN scene_aspect_ratio REAL",
      );
    }
    db.exec("DROP INDEX IF EXISTS idx_image_markup_assets_content_hash");
    db.exec("DROP INDEX IF EXISTS idx_image_markup_assets_canonical_path");
    db.exec("DROP INDEX IF EXISTS idx_image_markup_assets_weak_url_key");
    db.exec("DROP INDEX IF EXISTS idx_image_markup_assets_dhash");
    db.exec("DROP INDEX IF EXISTS idx_image_markup_assets_updated_at");
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_image_markup_assets_project_updated_at
       ON image_markup_assets (project_id, updated_at DESC)`,
    );
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_image_markup_assets_project_asset_key
       ON image_markup_assets (project_id, asset_key)`,
    );
  }

  const corruptCols = tableColumns(db, "image_markup_corrupt_json");
  if (corruptCols) {
    const needsUpgrade =
      !corruptCols.has("table_name") ||
      !corruptCols.has("row_key") ||
      !corruptCols.has("project_id") ||
      !corruptCols.has("content_hash") ||
      !corruptCols.has("created_at");
    if (needsUpgrade) {
      const legacyTableCol = corruptCols.has("table_name")
        ? "table_name"
        : "source_table";
      const legacyKeyCol = corruptCols.has("row_key")
        ? "row_key"
        : "source_key";
      const legacyCreatedCol = corruptCols.has("created_at")
        ? "created_at"
        : "backed_up_at";
      const legacyProjectCol = corruptCols.has("project_id")
        ? "project_id"
        : "NULL";
      const legacyRows = db
        .prepare(
          `SELECT ${legacyTableCol} AS table_name,
                  ${legacyKeyCol} AS row_key,
                  ${legacyProjectCol} AS project_id,
                  column_name,
                  raw_value,
                  reason,
                  ${legacyCreatedCol} AS created_at
           FROM image_markup_corrupt_json`,
        )
        .all() as Array<{
        table_name: unknown;
        row_key: unknown;
        project_id: unknown;
        column_name: unknown;
        raw_value: unknown;
        reason: unknown;
        created_at: unknown;
      }>;

      runInTransaction(db, () => {
        db.exec("DROP TABLE IF EXISTS image_markup_corrupt_json_v2");
        db.exec(`CREATE TABLE image_markup_corrupt_json_v2 (
          id           INTEGER PRIMARY KEY AUTOINCREMENT,
          table_name   TEXT NOT NULL,
          row_key      TEXT NOT NULL,
          project_id   TEXT,
          column_name  TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          raw_value    TEXT NOT NULL,
          reason       TEXT NOT NULL,
          created_at   INTEGER NOT NULL
        )`);
        db.exec(
          `CREATE UNIQUE INDEX idx_image_markup_corrupt_json_dedup_v2
           ON image_markup_corrupt_json_v2 (table_name, row_key, content_hash)`,
        );
        const insertStmt = db.prepare(
          `INSERT OR IGNORE INTO image_markup_corrupt_json_v2 (
             table_name,
             row_key,
             project_id,
             column_name,
             content_hash,
             raw_value,
             reason,
             created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of legacyRows) {
          const tableName = String(row.table_name ?? "unknown");
          const rowKey = String(row.row_key ?? "?");
          const columnName = String(row.column_name ?? "unknown");
          const rawValue = String(row.raw_value ?? "");
          const truncated = truncateCorruptRaw(rawValue);
          const contentHash = sha256Hex(`${columnName}\0${rawValue}`);
          const projectId =
            typeof row.project_id === "string" && row.project_id.trim()
              ? row.project_id.trim()
              : tableName === "image_markup_assets" && rowKey.includes("/")
                ? rowKey.slice(0, rowKey.indexOf("/"))
                : null;
          const reason = String(row.reason ?? "legacy corrupt backup");
          const createdAt = nonNegativeIntegerOrNull(row.created_at) ?? Date.now();
          insertStmt.run(
            tableName,
            rowKey,
            projectId,
            columnName,
            contentHash,
            truncated,
            reason,
            createdAt,
          );
        }
        db.exec("DROP TABLE image_markup_corrupt_json");
        db.exec("DROP INDEX IF EXISTS idx_image_markup_corrupt_json_dedup");
        db.exec(
          "ALTER TABLE image_markup_corrupt_json_v2 RENAME TO image_markup_corrupt_json",
        );
        db.exec("DROP INDEX IF EXISTS idx_image_markup_corrupt_json_dedup_v2");
        db.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS idx_image_markup_corrupt_json_dedup
           ON image_markup_corrupt_json (table_name, row_key, content_hash)`,
        );
      });
    } else {
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_image_markup_corrupt_json_dedup
         ON image_markup_corrupt_json (table_name, row_key, content_hash)`,
      );
    }
  }
}

export function createDefaultImageMarkupSettings(
  now: number = Date.now(),
): ImageMarkupSettings {
  return settingsSchema.parse({
    version: 1,
    defaultOutputMode: "composited",
    crossThreadPolicy: "prompt",
    dHashThreshold: DEFAULT_DHASH_THRESHOLD,
    maxAssets: DEFAULT_MAX_ASSETS,
    retainUnsentDrafts: true,
    includeTextQuote: false,
    updatedAt: now,
  });
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "bigint") {
    const numberValue = Number(value);
    return Number.isFinite(numberValue) ? numberValue : null;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function positiveIntegerOrNull(value: unknown): number | null {
  const numberValue = toFiniteNumber(value);
  if (numberValue === null || numberValue <= 0) return null;
  const integer = Math.trunc(numberValue);
  return integer > 0 ? integer : null;
}

function nonNegativeIntegerOrNull(value: unknown): number | null {
  const numberValue = toFiniteNumber(value);
  if (numberValue === null || numberValue < 0) return null;
  return Math.trunc(numberValue);
}

function positiveNumberOrNull(value: unknown): number | null {
  const numberValue = toFiniteNumber(value);
  return numberValue !== null && numberValue > 0 ? numberValue : null;
}

function nonNegativeNumberOrNull(value: unknown): number | null {
  const numberValue = toFiniteNumber(value);
  return numberValue !== null && numberValue >= 0 ? numberValue : null;
}

function stringOrNull(
  value: unknown,
  maxLength: number,
  truncate = false,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length <= maxLength) return trimmed;
  return truncate ? trimmed.slice(0, maxLength) : null;
}

function booleanFromSqlite(value: unknown): boolean {
  return (
    value === true ||
    value === 1 ||
    value === 1n ||
    value === "1"
  );
}

function ratioFromDimensions(
  width: number | null,
  height: number | null,
): number | null {
  if (
    width === null ||
    height === null ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return width / height;
}

function isThreadScopedKey(scopeKey: string): boolean {
  return scopeKey.startsWith("thr:");
}

function isOtherThreadScopedAsset(
  asset: ImageAnnotationAsset,
  threadId: string | null,
): boolean {
  if (isThreadScopedKey(asset.scopeKey)) {
    if (!threadId) return true;
    return !asset.scopeKey.startsWith(`thr:${threadId}::`);
  }
  return asset.threadId !== threadId;
}

function cleanAlias(value: unknown): string | null {
  return stringOrNull(value, 2048, true);
}

function mergeAliases(
  groups: ReadonlyArray<readonly (string | null | undefined)[] | null | undefined>,
  limit = MAX_ALIASES,
): string[] {
  const flattened: string[] = [];
  for (const group of groups) {
    if (!group) continue;
    for (const value of group) {
      const alias = cleanAlias(value);
      if (alias) flattened.push(alias);
    }
  }

  const seen = new Set<string>();
  const newestFirst: string[] = [];
  for (let index = flattened.length - 1; index >= 0; index -= 1) {
    const alias = flattened[index]!;
    if (seen.has(alias)) continue;
    seen.add(alias);
    newestFirst.push(alias);
    if (newestFirst.length >= limit) break;
  }
  return newestFirst.reverse();
}

function mergeOriginRefs(
  groups: ReadonlyArray<readonly ImageOriginRef[] | null | undefined>,
  limit = MAX_ORIGIN_REFS,
): ImageOriginRef[] {
  const byKey = new Map<
    string,
    { ref: ImageOriginRef; order: number }
  >();
  let order = 0;
  for (const group of groups) {
    if (!group) continue;
    for (const ref of group) {
      const key = JSON.stringify([
        ref.threadId,
        ref.sourceKind,
        ref.pathOrUrl,
        ref.fileName,
      ]);
      const existing = byKey.get(key);
      if (!existing || ref.seenAt >= existing.ref.seenAt) {
        byKey.set(key, { ref: { ...ref }, order });
      }
      order += 1;
    }
  }

  const sorted = [...byKey.values()].sort((left, right) => {
    if (left.ref.seenAt !== right.ref.seenAt) {
      return left.ref.seenAt - right.ref.seenAt;
    }
    return left.order - right.order;
  });
  return sorted
    .slice(Math.max(0, sorted.length - limit))
    .map((entry) => entry.ref);
}

function normalizeFingerprint(
  fingerprint: ImageFingerprintInput,
): ImageFingerprintInput {
  return {
    ...fingerprint,
    contentHash: fingerprint.contentHash
      ? fingerprint.contentHash.trim().toLowerCase()
      : null,
    dHash: fingerprint.dHash
      ? fingerprint.dHash.trim().toLowerCase()
      : null,
    canonicalPath: normalizeCanonicalPath(fingerprint.canonicalPath),
    weakUrlKey: normalizeWeakUrlKey(fingerprint.weakUrlKey),
    fileName: stringOrNull(fingerprint.fileName, 512, true),
    mimeType: stringOrNull(fingerprint.mimeType, 128, true),
  };
}

function serializeEditorState(
  state: Record<string, unknown>,
): string {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(state);
  } catch (error) {
    throw new ImageMarkupStoreError(
      "invalid",
      `标注状态无法序列化：${String(error)}`,
    );
  }
  if (typeof serialized !== "string") {
    throw new ImageMarkupStoreError("invalid", "标注状态必须是 JSON 对象");
  }
  const byteLength = textEncoder.encode(serialized).byteLength;
  if (byteLength > MAX_STATE_JSON_BYTES) {
    throw new ImageMarkupStoreError(
      "invalid",
      `标注状态超过 ${Math.round(
        MAX_STATE_JSON_BYTES / (1024 * 1024),
      )} MiB 上限`,
    );
  }
  return serialized;
}

function serializeItems(
  items: readonly NormalizedAnnotationItem[],
): string {
  if (items.length > MAX_ANNOTATION_ITEMS) {
    throw new ImageMarkupStoreError(
      "invalid",
      `标注条目数量超过 ${MAX_ANNOTATION_ITEMS} 上限`,
    );
  }
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(items);
  } catch (error) {
    throw new ImageMarkupStoreError(
      "invalid",
      `标注条目无法序列化：${String(error)}`,
    );
  }
  if (typeof serialized !== "string") {
    throw new ImageMarkupStoreError("invalid", "标注条目必须是数组");
  }
  const byteLength = textEncoder.encode(serialized).byteLength;
  if (byteLength > MAX_ITEMS_JSON_BYTES) {
    throw new ImageMarkupStoreError(
      "invalid",
      `标注条目超过 ${Math.round(
        MAX_ITEMS_JSON_BYTES / (1024 * 1024),
      )} MiB 上限`,
    );
  }
  return serialized;
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function validateExplicitScopeKey(
  scopeKey: string,
  expectedAssetKey: string,
): string {
  const trimmed = scopeKey.trim();
  const separator = trimmed.indexOf("::");
  if (separator < 0) {
    throw new ImageMarkupStoreError("invalid", `无效的 scopeKey：${scopeKey}`);
  }
  const prefix = trimmed.slice(0, separator);
  const embeddedAssetKey = trimmed.slice(separator + 2);
  if (prefix !== "proj" && !prefix.startsWith("thr:")) {
    throw new ImageMarkupStoreError("invalid", `无效的 scopeKey 前缀：${scopeKey}`);
  }
  if (prefix.startsWith("thr:") && prefix.length <= 4) {
    throw new ImageMarkupStoreError("invalid", `无效的线程 scopeKey：${scopeKey}`);
  }
  if (embeddedAssetKey !== expectedAssetKey) {
    throw new ImageMarkupStoreError(
      "invalid",
      `scopeKey 与目标资产键不匹配：${scopeKey}`,
    );
  }
  return trimmed;
}

export function createImageMarkupStore(
  db: Database,
  log?: ImageMarkupStoreLoggerLike,
): ImageMarkupStore {
  ensureImageMarkupSchema(db);

  const defaultSettingsUpdatedAt = Date.now();
  const defaultSettings = () =>
    createDefaultImageMarkupSettings(defaultSettingsUpdatedAt);

  const selectSettingsStmt = db.prepare(
    "SELECT value FROM image_markup_settings WHERE key = ?",
  );
  const upsertSettingsStmt = db.prepare(
    `INSERT INTO image_markup_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`,
  );

  const insertCorruptBackupStmt = db.prepare(
    `INSERT OR IGNORE INTO image_markup_corrupt_json (
       table_name,
       row_key,
       project_id,
       column_name,
       content_hash,
       raw_value,
       reason,
       created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const pruneCorruptBackupsStmt = db.prepare(
    `DELETE FROM image_markup_corrupt_json
     WHERE id NOT IN (
       SELECT id
       FROM image_markup_corrupt_json
       ORDER BY created_at DESC, id DESC
       LIMIT ?
     )`,
  );
  const deleteCorruptBackupForRowStmt = db.prepare(
    `DELETE FROM image_markup_corrupt_json
     WHERE table_name = 'image_markup_assets'
       AND project_id = ?
       AND row_key = ?`,
  );
  const deleteCorruptBackupsForProjectStmt = db.prepare(
    `DELETE FROM image_markup_corrupt_json
     WHERE table_name = 'image_markup_assets'
       AND project_id = ?`,
  );
  const deleteAllAssetCorruptBackupsStmt = db.prepare(
    `DELETE FROM image_markup_corrupt_json
     WHERE table_name = 'image_markup_assets'`,
  );

  const selectAssetByScopeStmt = db.prepare(
    `SELECT ${ASSET_COLUMNS}
     FROM image_markup_assets
     WHERE project_id = ? AND scope_key = ?`,
  );
  const selectAssetsByAssetKeyStmt = db.prepare(
    `SELECT ${ASSET_COLUMNS}
     FROM image_markup_assets
     WHERE project_id = ? AND asset_key = ?
     ORDER BY updated_at DESC, created_at DESC, scope_key ASC`,
  );
  const selectScopeKeysByAssetKeyStmt = db.prepare(
    `SELECT scope_key
     FROM image_markup_assets
     WHERE project_id = ? AND asset_key = ?`,
  );
  const selectProjectMatchRowsStmt = db.prepare(
    `SELECT ${MATCH_COLUMNS}
     FROM image_markup_assets
     WHERE project_id = ?
     ORDER BY updated_at DESC, created_at DESC, scope_key ASC`,
  );
  const selectSearchRowsStmt = db.prepare(
    `SELECT project_id, scope_key, asset_key, file_name, aliases_json, items_json
     FROM image_markup_assets
     ORDER BY updated_at DESC, created_at DESC, project_id ASC, scope_key ASC`,
  );
  const selectProjectSearchRowsStmt = db.prepare(
    `SELECT project_id, scope_key, asset_key, file_name, aliases_json, items_json
     FROM image_markup_assets
     WHERE project_id = ?
     ORDER BY updated_at DESC, created_at DESC, scope_key ASC`,
  );
  const insertAssetStmt = db.prepare(
    `INSERT INTO image_markup_assets (
       project_id,
       scope_key,
       asset_key,
       thread_id,
       content_hash,
       dhash,
       aspect_ratio,
       scene_aspect_ratio,
       width,
       height,
       mime_type,
       frame_timestamp_ms,
       canonical_path,
       weak_url_key,
       is_weak_binding,
       file_name,
       aliases_json,
       origin_refs_json,
       editor_state_json,
       items_json,
       revision,
       created_at,
       updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateAssetWithRevisionStmt = db.prepare(
    `UPDATE image_markup_assets SET
       asset_key = ?,
       thread_id = ?,
       content_hash = ?,
       dhash = ?,
       aspect_ratio = ?,
       scene_aspect_ratio = ?,
       width = ?,
       height = ?,
       mime_type = ?,
       frame_timestamp_ms = ?,
       canonical_path = ?,
       weak_url_key = ?,
       is_weak_binding = ?,
       file_name = ?,
       aliases_json = ?,
       origin_refs_json = ?,
       editor_state_json = ?,
       items_json = ?,
       revision = ?,
       updated_at = ?
     WHERE project_id = ? AND scope_key = ? AND revision = ?`,
  );
  const deleteAssetByScopeStmt = db.prepare(
    "DELETE FROM image_markup_assets WHERE project_id = ? AND scope_key = ?",
  );
  const deleteAssetByKeyStmt = db.prepare(
    "DELETE FROM image_markup_assets WHERE project_id = ? AND asset_key = ?",
  );
  const deleteProjectAssetsStmt = db.prepare(
    "DELETE FROM image_markup_assets WHERE project_id = ?",
  );
  const deleteAllAssetsStmt = db.prepare(
    "DELETE FROM image_markup_assets",
  );
  const countProjectAssetsStmt = db.prepare(
    "SELECT COUNT(*) AS count FROM image_markup_assets WHERE project_id = ?",
  );
  const listProjectIdsStmt = db.prepare(
    "SELECT DISTINCT project_id FROM image_markup_assets",
  );
  const maxAssetUpdatedAtStmt = db.prepare(
    `SELECT COALESCE(MAX(updated_at), 0) AS max_updated_at
     FROM image_markup_assets`,
  );
  const deleteOldestProjectAssetsStmt = db.prepare(
    `DELETE FROM image_markup_assets
     WHERE rowid IN (
       SELECT rowid
       FROM image_markup_assets
       WHERE project_id = ?
       ORDER BY updated_at ASC, created_at ASC, rowid ASC
       LIMIT ?
     )`,
  );

  function backupCorruptJson(
    tableName: string,
    rowKey: string,
    projectId: string | null,
    columnName: string,
    rawValue: string,
    reason: string,
  ): void {
    try {
      const contentHash = sha256Hex(`${columnName}\0${rawValue}`);
      const truncated = truncateCorruptRaw(rawValue);
      const result = insertCorruptBackupStmt.run(
        tableName,
        rowKey,
        projectId,
        columnName,
        contentHash,
        truncated,
        reason,
        Date.now(),
      );
      if (Number(result.changes ?? 0) > 0) {
        pruneCorruptBackupsStmt.run(MAX_CORRUPT_BACKUP_ROWS);
        log?.warn(
          `image-markup: backed up corrupt JSON from ${tableName}.${columnName} (${rowKey}): ${reason}`,
        );
      }
    } catch (error) {
      log?.warn(
        `image-markup: failed to back up corrupt JSON from ${tableName}.${columnName} (${rowKey}): ${String(error)}`,
      );
    }
  }

  function decodeJsonValue<T>(
    rawValue: unknown,
    schema: SafeParser<T>,
    fallback: T,
    rowKey: string,
    projectId: string,
    columnName: string,
  ): T {
    if (typeof rawValue !== "string") {
      backupCorruptJson(
        "image_markup_assets",
        rowKey,
        projectId,
        columnName,
        safeJsonStringify(rawValue),
        "JSON column is not text",
      );
      return fallback;
    }
    try {
      const parsed = JSON.parse(rawValue) as unknown;
      const validated = schema.safeParse(parsed);
      if (validated.success) return validated.data;
      backupCorruptJson(
        "image_markup_assets",
        rowKey,
        projectId,
        columnName,
        rawValue,
        `schema validation failed: ${validated.error.message ?? "invalid value"}`,
      );
    } catch (error) {
      backupCorruptJson(
        "image_markup_assets",
        rowKey,
        projectId,
        columnName,
        rawValue,
        `JSON parse error: ${String(error)}`,
      );
    }
    return fallback;
  }

  function decodeAssetRow(
    row: StoredAssetRow | undefined,
  ): ImageAnnotationAsset | null {
    if (!row) return null;
    const projectId = stringOrNull(row.project_id, 256);
    const assetKey = stringOrNull(row.asset_key, 256);
    const scopeKey =
      stringOrNull(row.scope_key, 512) ??
      (assetKey ? `proj::${assetKey}` : null);
    const rowKey = `${String(row.project_id ?? "?")}/${String(
      scopeKey ?? row.asset_key ?? "?",
    )}`;
    if (!projectId || !assetKey || !scopeKey) {
      backupCorruptJson(
        "image_markup_assets",
        rowKey,
        projectId,
        "row",
        safeJsonStringify(row),
        "missing or invalid primary key",
      );
      return null;
    }

    const width = positiveIntegerOrNull(row.width);
    const height = positiveIntegerOrNull(row.height);
    const aspectRatio =
      positiveNumberOrNull(row.aspect_ratio) ??
      ratioFromDimensions(width, height);
    const sceneAspectRatio = positiveNumberOrNull(row.scene_aspect_ratio);

    const decodedAliases = decodeJsonValue<string[]>(
      row.aliases_json,
      z.array(z.string().max(2048)),
      [],
      rowKey,
      projectId,
      "aliases_json",
    );
    const aliases = mergeAliases([decodedAliases], MAX_ALIASES);

    const decodedOriginRefs = decodeJsonValue<ImageOriginRef[]>(
      row.origin_refs_json,
      z.array(imageOriginRefSchema),
      [],
      rowKey,
      projectId,
      "origin_refs_json",
    );
    const originRefs = mergeOriginRefs(
      [decodedOriginRefs],
      MAX_ORIGIN_REFS,
    );

    const editorStateJson = decodeJsonValue<Record<string, unknown>>(
      row.editor_state_json,
      z.record(z.string(), z.unknown()),
      {},
      rowKey,
      projectId,
      "editor_state_json",
    );

    const items = decodeJsonValue<NormalizedAnnotationItem[]>(
      row.items_json,
      z.array(normalizedAnnotationItemSchema).max(MAX_ANNOTATION_ITEMS),
      [],
      rowKey,
      projectId,
      "items_json",
    );

    const candidate: ImageAnnotationAsset = {
      assetKey,
      scopeKey,
      projectId,
      threadId: stringOrNull(row.thread_id, 256),
      contentHash: stringOrNull(row.content_hash, 128),
      dHash: stringOrNull(row.dhash, 32),
      aspectRatio,
      ...(sceneAspectRatio !== null ? { sceneAspectRatio } : {}),
      width,
      height,
      mimeType: stringOrNull(row.mime_type, 128),
      frameTimestampMs: nonNegativeNumberOrNull(row.frame_timestamp_ms),
      canonicalPath: stringOrNull(row.canonical_path, 2048),
      weakUrlKey: stringOrNull(row.weak_url_key, 2048),
      isWeakBinding: booleanFromSqlite(row.is_weak_binding),
      fileName: stringOrNull(row.file_name, 512, true),
      aliases,
      originRefs,
      editorStateJson,
      items,
      revision: nonNegativeIntegerOrNull(row.revision) ?? 0,
      createdAt: nonNegativeIntegerOrNull(row.created_at) ?? 0,
      updatedAt: nonNegativeIntegerOrNull(row.updated_at) ?? 0,
    };

    const parsed = imageAnnotationAssetSchema.safeParse(candidate);
    if (!parsed.success) {
      backupCorruptJson(
        "image_markup_assets",
        rowKey,
        projectId,
        "row",
        safeJsonStringify(row),
        `asset schema validation failed: ${parsed.error.message}`,
      );
      return null;
    }
    return parsed.data;
  }

  function decodeMatchCandidateRow(
    row: StoredMatchCandidateRow,
  ): ImageAnnotationAsset | null {
    const projectId = stringOrNull(row.project_id, 256);
    const assetKey = stringOrNull(row.asset_key, 256);
    const scopeKey =
      stringOrNull(row.scope_key, 512) ??
      (assetKey ? `proj::${assetKey}` : null);
    if (!projectId || !assetKey || !scopeKey) return null;
    const width = positiveIntegerOrNull(row.width);
    const height = positiveIntegerOrNull(row.height);
    const sceneAspectRatio = positiveNumberOrNull(row.scene_aspect_ratio);
    return {
      assetKey,
      scopeKey,
      projectId,
      threadId: stringOrNull(row.thread_id, 256),
      contentHash: stringOrNull(row.content_hash, 128),
      dHash: stringOrNull(row.dhash, 32),
      aspectRatio:
        positiveNumberOrNull(row.aspect_ratio) ??
        ratioFromDimensions(width, height),
      ...(sceneAspectRatio !== null ? { sceneAspectRatio } : {}),
      width,
      height,
      mimeType: stringOrNull(row.mime_type, 128),
      frameTimestampMs: nonNegativeNumberOrNull(row.frame_timestamp_ms),
      canonicalPath: stringOrNull(row.canonical_path, 2048),
      weakUrlKey: stringOrNull(row.weak_url_key, 2048),
      isWeakBinding: booleanFromSqlite(row.is_weak_binding),
      fileName: stringOrNull(row.file_name, 512, true),
      aliases: [],
      originRefs: [],
      editorStateJson: {},
      items: [],
      revision: nonNegativeIntegerOrNull(row.revision) ?? 0,
      createdAt: nonNegativeIntegerOrNull(row.created_at) ?? 0,
      updatedAt: nonNegativeIntegerOrNull(row.updated_at) ?? 0,
    };
  }

  function getSettings(): ImageMarkupSettings {
    const row = selectSettingsStmt.get(CONFIG_KEY) as
      | { value?: unknown }
      | undefined;
    if (!row) return defaultSettings();
    if (typeof row.value !== "string") {
      backupCorruptJson(
        "image_markup_settings",
        CONFIG_KEY,
        null,
        "value",
        safeJsonStringify(row.value),
        "settings value is not text",
      );
      return { ...defaultSettings(), degraded: true };
    }
    try {
      const parsed = settingsSchema.safeParse(JSON.parse(row.value));
      if (parsed.success) return parsed.data;
      backupCorruptJson(
        "image_markup_settings",
        CONFIG_KEY,
        null,
        "value",
        row.value,
        `schema validation failed: ${parsed.error.message}`,
      );
    } catch (error) {
      backupCorruptJson(
        "image_markup_settings",
        CONFIG_KEY,
        null,
        "value",
        row.value,
        `JSON parse error: ${String(error)}`,
      );
    }
    return { ...defaultSettings(), degraded: true };
  }

  function nextAssetTimestamp(existingUpdatedAt = 0): number {
    const row = maxAssetUpdatedAtStmt.get() as
      | { max_updated_at?: unknown }
      | undefined;
    const maxStored = toFiniteNumber(row?.max_updated_at) ?? 0;
    return Math.max(
      Date.now(),
      Math.trunc(existingUpdatedAt) + 1,
      Math.trunc(maxStored) + 1,
    );
  }

  function pruneProjectAssets(projectId: string, maxAssets: number): number {
    const row = countProjectAssetsStmt.get(projectId) as
      | { count?: unknown }
      | undefined;
    const total = Math.max(
      0,
      Math.trunc(toFiniteNumber(row?.count) ?? 0),
    );
    const excess = total - maxAssets;
    if (excess <= 0) return 0;
    const result = deleteOldestProjectAssetsStmt.run(projectId, excess);
    return Number(result.changes ?? 0);
  }

  function pruneAllProjects(maxAssets: number): number {
    const rows = listProjectIdsStmt.all() as Array<{ project_id?: unknown }>;
    let pruned = 0;
    for (const row of rows) {
      const projectId = stringOrNull(row.project_id, 256);
      if (projectId) {
        pruned += pruneProjectAssets(projectId, maxAssets);
      }
    }
    return pruned;
  }

  function saveSettings(settings: ImageMarkupSettings): ImageMarkupSettings {
    const validated = settingsSchema.parse(settings);
    upsertSettingsStmt.run(
      CONFIG_KEY,
      JSON.stringify(validated),
      validated.updatedAt,
    );
    return validated;
  }

  function updateSettings(
    input: z.infer<typeof updateSettingsInputSchema>,
  ): ImageMarkupSettings {
    const parsed = updateSettingsInputSchema.parse(input);
    return runInTransaction(db, () => {
      const current = getSettings();
      const next: ImageMarkupSettings = {
        version: 1,
        defaultOutputMode:
          parsed.defaultOutputMode ?? current.defaultOutputMode,
        crossThreadPolicy:
          parsed.crossThreadPolicy ?? current.crossThreadPolicy,
        dHashThreshold: parsed.dHashThreshold ?? current.dHashThreshold,
        maxAssets: parsed.maxAssets ?? current.maxAssets,
        retainUnsentDrafts:
          parsed.retainUnsentDrafts ?? current.retainUnsentDrafts,
        includeTextQuote:
          parsed.includeTextQuote ?? current.includeTextQuote,
        updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      };
      const saved = saveSettings(next);
      pruneAllProjects(saved.maxAssets);
      return saved;
    });
  }

  function matchImage(
    input: z.infer<typeof matchInputSchema>,
  ): ImageMatchResult {
    const parsed = matchInputSchema.parse(input);
    const settings = getSettings();
    const rows = selectProjectMatchRowsStmt.all(
      parsed.projectId,
    ) as unknown as StoredMatchCandidateRow[];
    const candidates: ImageAnnotationAsset[] = [];
    for (const row of rows) {
      const decoded = decodeMatchCandidateRow(row);
      if (decoded) candidates.push(decoded);
    }

    const fingerprint = normalizeFingerprint(parsed.fingerprint);
    const result = classifyImageMatch(
      {
        ...fingerprint,
        projectId: parsed.projectId,
        threadId: parsed.threadId,
      },
      candidates,
      settings,
    );
    if (result.asset) {
      const fullAsset = decodeAssetRow(
        selectAssetByScopeStmt.get(
          parsed.projectId,
          result.asset.scopeKey,
        ) as unknown as StoredAssetRow | undefined,
      );
      if (fullAsset) {
        return imageMatchResultSchema.parse({
          ...result,
          asset: fullAsset,
        });
      }
    }
    return imageMatchResultSchema.parse(result);
  }

  function buildOriginRef(input: {
    threadId: string | null;
    sourceKind: ImageOriginRef["sourceKind"];
    fingerprint: ImageFingerprintInput;
    seenAt: number;
  }): ImageOriginRef {
    return {
      threadId: input.threadId,
      sourceKind: input.sourceKind,
      pathOrUrl:
        input.fingerprint.weakUrlKey ??
        input.fingerprint.canonicalPath ??
        null,
      fileName: input.fingerprint.fileName,
      seenAt: input.seenAt,
    };
  }

  function deriveAssetKeyOrThrow(
    fingerprint: ImageFingerprintInput,
  ) {
    try {
      return deriveAssetKey(fingerprint);
    } catch (error) {
      throw new ImageMarkupStoreError(
        "invalid",
        error instanceof Error
          ? error.message
          : "无法生成图片资产键",
      );
    }
  }

  function resolveTargetScopeKey(params: {
    projectId: string;
    threadId: string | null;
    assetKey: string;
    scope: SaveScope | undefined;
    explicitScopeKey: string | undefined;
    expectedRevision: number | undefined;
    settings: ImageMarkupSettings;
  }): string {
    if (params.explicitScopeKey) {
      return validateExplicitScopeKey(
        params.explicitScopeKey,
        params.assetKey,
      );
    }

    const requestedScope: SaveScope = params.scope ?? "auto";
    if (requestedScope === "thread") {
      return deriveScopeKey({
        assetKey: params.assetKey,
        threadId: params.threadId,
        scope: "thread",
      });
    }
    if (requestedScope === "project") {
      return deriveScopeKey({
        assetKey: params.assetKey,
        threadId: params.threadId,
        scope: "project",
      });
    }

    // requestedScope === "auto"
    if (
      params.settings.crossThreadPolicy === "isolate-thread" &&
      params.threadId
    ) {
      return deriveScopeKey({
        assetKey: params.assetKey,
        threadId: params.threadId,
        scope: "thread",
      });
    }
    if (params.settings.crossThreadPolicy === "share-project") {
      return deriveScopeKey({
        assetKey: params.assetKey,
        threadId: params.threadId,
        scope: "project",
      });
    }

    // crossThreadPolicy === "prompt":
    // 1. Update current thread's own `thr:` row if it exists.
    if (params.threadId) {
      const ownThreadScopeKey = deriveScopeKey({
        assetKey: params.assetKey,
        threadId: params.threadId,
        scope: "thread",
      });
      const ownRow = selectAssetByScopeStmt.get(
        params.projectId,
        ownThreadScopeKey,
      );
      if (ownRow) return ownThreadScopeKey;
    }

    // 2. Update `proj::` row only if it belongs to this thread or caller passed expectedRevision > 0.
    const projectScopeKey = deriveScopeKey({
      assetKey: params.assetKey,
      threadId: params.threadId,
      scope: "project",
    });
    const projectRow = selectAssetByScopeStmt.get(
      params.projectId,
      projectScopeKey,
    ) as unknown as StoredAssetRow | undefined;
    if (projectRow) {
      const ownerThreadId = stringOrNull(projectRow.thread_id, 256);
      const explicitUpdate =
        params.expectedRevision !== undefined &&
        params.expectedRevision > 0;
      if (ownerThreadId === params.threadId || explicitUpdate) {
        return projectScopeKey;
      }
    }

    // 3. Otherwise create a thread-isolated row (falls back to proj:: when threadId is null).
    return deriveScopeKey({
      assetKey: params.assetKey,
      threadId: params.threadId,
      scope: "thread",
    });
  }

  function persistAssetConditional(params: {
    asset: ImageAnnotationAsset;
    serializedState: string;
    serializedItems: string;
    existing: ImageAnnotationAsset | null;
    expectedRevision: number | undefined;
    settings: ImageMarkupSettings;
  }): ImageAnnotationAsset {
    const validated = imageAnnotationAssetSchema.parse(params.asset);
    if (params.existing === null) {
      try {
        insertAssetStmt.run(
          validated.projectId,
          validated.scopeKey,
          validated.assetKey,
          validated.threadId,
          validated.contentHash,
          validated.dHash,
          validated.aspectRatio,
          validated.sceneAspectRatio ?? null,
          validated.width,
          validated.height,
          validated.mimeType,
          validated.frameTimestampMs,
          validated.canonicalPath,
          validated.weakUrlKey,
          validated.isWeakBinding ? 1 : 0,
          validated.fileName,
          JSON.stringify(validated.aliases),
          JSON.stringify(validated.originRefs),
          params.serializedState,
          params.serializedItems,
          validated.revision,
          validated.createdAt,
          validated.updatedAt,
        );
      } catch (error) {
        if (isConstraintError(error)) {
          throw new ImageMarkupStoreError(
            "conflict",
            "标注版本冲突：目标记录已存在",
          );
        }
        throw error;
      }
    } else {
      const matchRevision =
        params.expectedRevision ?? params.existing.revision;
      const result = updateAssetWithRevisionStmt.run(
        validated.assetKey,
        validated.threadId,
        validated.contentHash,
        validated.dHash,
        validated.aspectRatio,
        validated.sceneAspectRatio ?? null,
        validated.width,
        validated.height,
        validated.mimeType,
        validated.frameTimestampMs,
        validated.canonicalPath,
        validated.weakUrlKey,
        validated.isWeakBinding ? 1 : 0,
        validated.fileName,
        JSON.stringify(validated.aliases),
        JSON.stringify(validated.originRefs),
        params.serializedState,
        params.serializedItems,
        validated.revision,
        validated.updatedAt,
        validated.projectId,
        validated.scopeKey,
        matchRevision,
      );
      if (Number(result.changes ?? 0) !== 1) {
        throw new ImageMarkupStoreError(
          "conflict",
          `标注版本冲突：期望 ${matchRevision}，记录已被并发修改`,
        );
      }
    }

    if (!params.settings.degraded) {
      pruneProjectAssets(validated.projectId, params.settings.maxAssets);
    }
    return validated;
  }

  function saveAnnotation(
    input: z.infer<typeof saveInputSchema>,
  ): ImageAnnotationAsset {
    const parsed = saveInputSchema.parse(input);
    const fingerprint = normalizeFingerprint(parsed.fingerprint);
    const serializedState = serializeEditorState(parsed.editorStateJson);
    const serializedItems = serializeItems(parsed.items);
    const editorStateJson = JSON.parse(serializedState) as Record<
      string,
      unknown
    >;
    const derived = deriveAssetKeyOrThrow(fingerprint);

    return runInTransaction(db, () => {
      const settings = getSettings();
      const targetScopeKey = resolveTargetScopeKey({
        projectId: parsed.projectId,
        threadId: parsed.threadId,
        assetKey: derived.assetKey,
        scope: parsed.scope,
        explicitScopeKey: parsed.scopeKey,
        expectedRevision: parsed.expectedRevision,
        settings,
      });

      const existing = decodeAssetRow(
        selectAssetByScopeStmt.get(
          parsed.projectId,
          targetScopeKey,
        ) as unknown as StoredAssetRow | undefined,
      );
      const currentRevision = existing?.revision ?? 0;
      if (
        parsed.expectedRevision !== undefined &&
        parsed.expectedRevision !== currentRevision
      ) {
        throw new ImageMarkupStoreError(
          "conflict",
          `标注版本冲突：期望 ${parsed.expectedRevision}，当前 ${currentRevision}`,
        );
      }

      const now = nextAssetTimestamp(existing?.updatedAt ?? 0);
      const width = fingerprint.width ?? existing?.width ?? null;
      const height = fingerprint.height ?? existing?.height ?? null;
      const aspectRatio =
        ratioFromDimensions(width, height) ??
        existing?.aspectRatio ??
        null;
      const sceneAspectRatio =
        parsed.sceneAspectRatio !== undefined
          ? parsed.sceneAspectRatio
          : existing?.sceneAspectRatio ?? null;
      const fileName =
        fingerprint.fileName ?? existing?.fileName ?? null;
      const aliases = mergeAliases([
        existing?.aliases,
        existing?.fileName ? [existing.fileName] : [],
        fingerprint.fileName ? [fingerprint.fileName] : [],
      ]);
      const originRefs = mergeOriginRefs([
        existing?.originRefs,
        [
          buildOriginRef({
            threadId: parsed.threadId,
            sourceKind: parsed.sourceKind ?? "unknown",
            fingerprint,
            seenAt: now,
          }),
        ],
      ]);

      const asset: ImageAnnotationAsset = {
        assetKey: derived.assetKey,
        scopeKey: targetScopeKey,
        projectId: parsed.projectId,
        threadId: parsed.threadId ?? existing?.threadId ?? null,
        contentHash: fingerprint.contentHash ?? existing?.contentHash ?? null,
        dHash: fingerprint.dHash ?? existing?.dHash ?? null,
        aspectRatio,
        ...(sceneAspectRatio !== null ? { sceneAspectRatio } : {}),
        width,
        height,
        mimeType: fingerprint.mimeType ?? existing?.mimeType ?? null,
        frameTimestampMs:
          fingerprint.frameTimestampMs ?? existing?.frameTimestampMs ?? null,
        canonicalPath:
          fingerprint.canonicalPath ?? existing?.canonicalPath ?? null,
        weakUrlKey: fingerprint.weakUrlKey ?? existing?.weakUrlKey ?? null,
        isWeakBinding: derived.isWeakBinding,
        fileName,
        aliases,
        originRefs,
        editorStateJson,
        items: parsed.items.map((item) => ({ ...item })),
        revision: currentRevision + 1,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      return persistAssetConditional({
        asset,
        serializedState,
        serializedItems,
        existing,
        expectedRevision: parsed.expectedRevision,
        settings,
      });
    });
  }

  function findMigrationSource(
    projectId: string,
    threadId: string | null,
    sourceAssetKey: string,
    sourceScopeKey: string | undefined,
    settings: ImageMarkupSettings,
  ): ImageAnnotationAsset {
    if (sourceScopeKey) {
      const source = decodeAssetRow(
        selectAssetByScopeStmt.get(
          projectId,
          sourceScopeKey,
        ) as unknown as StoredAssetRow | undefined,
      );
      if (!source) {
        throw new ImageMarkupStoreError(
          "not_found",
          "未找到要迁移的源标注资产",
        );
      }
      if (
        settings.crossThreadPolicy === "isolate-thread" &&
        isOtherThreadScopedAsset(source, threadId)
      ) {
        throw new ImageMarkupStoreError(
          "not_found",
          "跨线程隔离策略下无法读取其他线程的源标注资产",
        );
      }
      return source;
    }

    const rows = selectAssetsByAssetKeyStmt.all(
      projectId,
      sourceAssetKey,
    ) as unknown as StoredAssetRow[];
    const decoded: ImageAnnotationAsset[] = [];
    for (const row of rows) {
      const asset = decodeAssetRow(row);
      if (asset) decoded.push(asset);
    }
    if (decoded.length === 0) {
      throw new ImageMarkupStoreError(
        "not_found",
        "未找到要迁移的源标注资产",
      );
    }

    const accessible =
      settings.crossThreadPolicy === "isolate-thread"
        ? decoded.filter((asset) => !isOtherThreadScopedAsset(asset, threadId))
        : decoded;
    if (accessible.length === 0) {
      throw new ImageMarkupStoreError(
        "not_found",
        "跨线程隔离策略下无法读取其他线程的源标注资产",
      );
    }

    const ranked = [...accessible].sort((left, right) => {
      const rankOf = (asset: ImageAnnotationAsset) => {
        if (
          isThreadScopedKey(asset.scopeKey) &&
          threadId &&
          asset.scopeKey.startsWith(`thr:${threadId}::`)
        ) {
          return 0;
        }
        if (asset.scopeKey.startsWith("proj::")) return 1;
        return 2;
      };
      const diff = rankOf(left) - rankOf(right);
      if (diff !== 0) return diff;
      if (right.updatedAt !== left.updatedAt) {
        return right.updatedAt - left.updatedAt;
      }
      return left.scopeKey.localeCompare(right.scopeKey);
    });
    return ranked[0]!;
  }

  function migrateAnnotation(
    input: z.infer<typeof migrateInputSchema>,
  ): ImageAnnotationAsset {
    const parsed = migrateInputSchema.parse(input);
    const targetFingerprint = normalizeFingerprint(
      parsed.targetFingerprint,
    );
    const derived = deriveAssetKeyOrThrow(targetFingerprint);

    return runInTransaction(db, () => {
      const settings = getSettings();
      const source = findMigrationSource(
        parsed.projectId,
        parsed.threadId,
        parsed.sourceAssetKey,
        parsed.sourceScopeKey,
        settings,
      );

      const targetScopeKey = resolveTargetScopeKey({
        projectId: parsed.projectId,
        threadId: parsed.threadId,
        assetKey: derived.assetKey,
        scope: parsed.targetScope,
        explicitScopeKey: undefined,
        expectedRevision: parsed.expectedRevision,
        settings,
      });

      const existingTarget = decodeAssetRow(
        selectAssetByScopeStmt.get(
          parsed.projectId,
          targetScopeKey,
        ) as unknown as StoredAssetRow | undefined,
      );
      const currentTargetRevision = existingTarget?.revision ?? 0;
      if (
        parsed.expectedRevision !== undefined &&
        parsed.expectedRevision !== currentTargetRevision
      ) {
        throw new ImageMarkupStoreError(
          "conflict",
          `迁移目标版本冲突：期望 ${parsed.expectedRevision}，当前 ${currentTargetRevision}`,
        );
      }

      const now = nextAssetTimestamp(
        Math.max(source.updatedAt, existingTarget?.updatedAt ?? 0),
      );
      const width =
        targetFingerprint.width ?? existingTarget?.width ?? null;
      const height =
        targetFingerprint.height ?? existingTarget?.height ?? null;
      const targetAspect =
        ratioFromDimensions(width, height) ??
        existingTarget?.aspectRatio ??
        null;
      const sourceAspect =
        source.sceneAspectRatio ??
        source.aspectRatio ??
        ratioFromDimensions(source.width, source.height);

      const serializedSourceState = serializeEditorState(
        source.editorStateJson,
      );
      const editorStateJson = JSON.parse(serializedSourceState) as Record<
        string,
        unknown
      >;
      const items = migrateNormalizedItems(
        source.items,
        sourceAspect,
        targetAspect,
      );
      const serializedItems = serializeItems(items);

      // Honestly keep the source scene aspect ratio when only normalized `items`
      // were transformed across mismatched aspect ratios.
      const aspectMismatch =
        sourceAspect !== null &&
        targetAspect !== null &&
        !isAspectRatioCompatible(sourceAspect, targetAspect);
      const sceneAspectRatio = aspectMismatch
        ? sourceAspect
        : existingTarget?.sceneAspectRatio ??
          source.sceneAspectRatio ??
          targetAspect ??
          null;

      const fileName =
        targetFingerprint.fileName ??
        existingTarget?.fileName ??
        source.fileName ??
        null;
      const aliases = mergeAliases([
        existingTarget?.aliases,
        existingTarget?.fileName ? [existingTarget.fileName] : [],
        source.aliases,
        source.fileName ? [source.fileName] : [],
        fileName ? [fileName] : [],
      ]);
      const originRefs = mergeOriginRefs([
        existingTarget?.originRefs,
        source.originRefs,
        [
          buildOriginRef({
            threadId:
              parsed.threadId ?? existingTarget?.threadId ?? source.threadId,
            sourceKind: parsed.sourceKind ?? "unknown",
            fingerprint: targetFingerprint,
            seenAt: now,
          }),
        ],
      ]);

      const asset: ImageAnnotationAsset = {
        assetKey: derived.assetKey,
        scopeKey: targetScopeKey,
        projectId: parsed.projectId,
        threadId:
          parsed.threadId ??
          existingTarget?.threadId ??
          source.threadId ??
          null,
        contentHash:
          targetFingerprint.contentHash ??
          existingTarget?.contentHash ??
          null,
        dHash: targetFingerprint.dHash ?? existingTarget?.dHash ?? null,
        aspectRatio: targetAspect,
        ...(sceneAspectRatio !== null ? { sceneAspectRatio } : {}),
        width,
        height,
        mimeType:
          targetFingerprint.mimeType ??
          existingTarget?.mimeType ??
          null,
        frameTimestampMs:
          targetFingerprint.frameTimestampMs ??
          existingTarget?.frameTimestampMs ??
          null,
        canonicalPath:
          targetFingerprint.canonicalPath ??
          existingTarget?.canonicalPath ??
          null,
        weakUrlKey:
          targetFingerprint.weakUrlKey ??
          existingTarget?.weakUrlKey ??
          null,
        isWeakBinding: derived.isWeakBinding,
        fileName,
        aliases,
        originRefs,
        editorStateJson,
        items,
        revision: currentTargetRevision + 1,
        createdAt: existingTarget?.createdAt ?? now,
        updatedAt: now,
      };

      return persistAssetConditional({
        asset,
        serializedState: serializedSourceState,
        serializedItems,
        existing: existingTarget,
        expectedRevision: parsed.expectedRevision,
        settings,
      });
    });
  }

  function listAssets(
    input?: z.infer<typeof listInputSchema>,
  ): {
    assets: ImageAnnotationAsset[];
    totalCount: number;
  } {
    const parsed = listInputSchema.parse(input ?? {});
    const query = parsed.query?.trim()
      ? normalizeSearchText(parsed.query.trim())
      : "";

    const rows = (
      parsed.projectId !== undefined
        ? selectProjectSearchRowsStmt.all(parsed.projectId)
        : selectSearchRowsStmt.all()
    ) as unknown as StoredAssetSearchRow[];

    const matchedKeys: Array<{
      projectId: string;
      scopeKey: string;
    }> = [];
    for (const row of rows) {
      const projectId = stringOrNull(row.project_id, 256);
      const assetKey = stringOrNull(row.asset_key, 256);
      const scopeKey =
        stringOrNull(row.scope_key, 512) ??
        (assetKey ? `proj::${assetKey}` : null);
      if (!projectId || !assetKey || !scopeKey) continue;
      const rowKey = `${projectId}/${scopeKey}`;

      if (!query) {
        matchedKeys.push({ projectId, scopeKey });
        continue;
      }

      const fileName = stringOrNull(row.file_name, 512, true);
      const rawAliases = decodeJsonValue<string[]>(
        row.aliases_json,
        z.array(z.string().max(2048)),
        [],
        rowKey,
        projectId,
        "aliases_json",
      );
      const rawItems = decodeJsonValue<NormalizedAnnotationItem[]>(
        row.items_json,
        z.array(normalizedAnnotationItemSchema).max(MAX_ANNOTATION_ITEMS),
        [],
        rowKey,
        projectId,
        "items_json",
      );
      const haystacks: string[] = [];
      if (fileName) haystacks.push(fileName);
      for (const alias of rawAliases) {
        if (alias) haystacks.push(alias);
      }
      for (const item of rawItems) {
        if (item.text) haystacks.push(item.text);
      }
      if (
        haystacks.some((value) =>
          normalizeSearchText(value).includes(query),
        )
      ) {
        matchedKeys.push({ projectId, scopeKey });
      }
    }

    const limit = parsed.limit ?? DEFAULT_LIST_LIMIT;
    const assets: ImageAnnotationAsset[] = [];
    for (const key of matchedKeys.slice(0, limit)) {
      const decoded = decodeAssetRow(
        selectAssetByScopeStmt.get(
          key.projectId,
          key.scopeKey,
        ) as unknown as StoredAssetRow | undefined,
      );
      if (decoded) assets.push(decoded);
    }

    return imageMarkupRpcContract.listAssets.output.parse({
      assets,
      totalCount: matchedKeys.length,
    });
  }

  function deleteAsset(
    input: z.infer<typeof deleteInputSchema>,
  ): { deleted: boolean } {
    const parsed = deleteInputSchema.parse(input);
    return runInTransaction(db, () => {
      if (parsed.scopeKey) {
        const result = deleteAssetByScopeStmt.run(
          parsed.projectId,
          parsed.scopeKey,
        );
        const deleted = Number(result.changes ?? 0) > 0;
        if (deleted) {
          deleteCorruptBackupForRowStmt.run(
            parsed.projectId,
            `${parsed.projectId}/${parsed.scopeKey}`,
          );
        }
        return imageMarkupRpcContract.deleteAsset.output.parse({ deleted });
      }

      const scopeRows = selectScopeKeysByAssetKeyStmt.all(
        parsed.projectId,
        parsed.assetKey,
      ) as Array<{ scope_key?: unknown }>;
      const result = deleteAssetByKeyStmt.run(
        parsed.projectId,
        parsed.assetKey,
      );
      const deleted = Number(result.changes ?? 0) > 0;
      if (deleted) {
        for (const row of scopeRows) {
          const scopeKey = stringOrNull(row.scope_key, 512);
          if (scopeKey) {
            deleteCorruptBackupForRowStmt.run(
              parsed.projectId,
              `${parsed.projectId}/${scopeKey}`,
            );
          }
        }
        // Clean legacy assetKey-keyed backups if any were migrated.
        deleteCorruptBackupForRowStmt.run(
          parsed.projectId,
          `${parsed.projectId}/${parsed.assetKey}`,
        );
      }
      return imageMarkupRpcContract.deleteAsset.output.parse({ deleted });
    });
  }

  function clearProjectAssets(
    input: z.infer<typeof imageMarkupRpcContract.clearProjectAssets.input>,
  ): { deletedCount: number } {
    const parsed = imageMarkupRpcContract.clearProjectAssets.input.parse(input);
    return runInTransaction(db, () => {
      const result = deleteProjectAssetsStmt.run(parsed.projectId);
      deleteCorruptBackupsForProjectStmt.run(parsed.projectId);
      return imageMarkupRpcContract.clearProjectAssets.output.parse({
        deletedCount: Number(result.changes ?? 0),
      });
    });
  }

  function clearAllAssets(
    input: z.infer<typeof imageMarkupRpcContract.clearAllAssets.input>,
  ): { deletedCount: number } {
    imageMarkupRpcContract.clearAllAssets.input.parse(input);
    return runInTransaction(db, () => {
      const result = deleteAllAssetsStmt.run();
      deleteAllAssetCorruptBackupsStmt.run();
      return imageMarkupRpcContract.clearAllAssets.output.parse({
        deletedCount: Number(result.changes ?? 0),
      });
    });
  }

  return {
    getSettings,
    updateSettings,
    matchImage,
    saveAnnotation,
    migrateAnnotation,
    listAssets,
    deleteAsset,
    clearProjectAssets,
    clearAllAssets,
  };
}
