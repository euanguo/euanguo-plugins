import type { Database } from "better-sqlite3";
import {
  createDefaultConfig,
  makeSnippetId,
  normalizeConfig,
  normalizeSnippets,
} from "../lib/snippets.ts";
import type {
  CssSnippet,
  CssSnippetsConfig,
  SaveConfigInput,
} from "../lib/types.ts";
import { cssSnippetsConfigSchema } from "./contract.ts";

export const SNIPPETS_STORE_MIGRATION = `CREATE TABLE IF NOT EXISTS css_snippets_kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
)`;

const CONFIG_KEY = "config_v1";
const CORRUPT_BACKUP_PREFIX = "config_v1__corrupt_";

export interface SnippetsStoreLoggerLike {
  warn(message: string): void;
}

export interface CssSnippetsStore {
  getConfig(): CssSnippetsConfig;
  saveConfig(input: SaveConfigInput): CssSnippetsConfig;
  importConfig(json: string): CssSnippetsConfig;
}

/**
 * Persistence is one JSON document in a key/value table: snippets are few, the
 * whole list has to move atomically, and a reorder touches every row anyway.
 * A payload that fails validation is backed up rather than deleted.
 */
export function createCssSnippetsStore(
  db: Database,
  log?: SnippetsStoreLoggerLike,
): CssSnippetsStore {
  const selectStmt = db.prepare("SELECT value FROM css_snippets_kv WHERE key = ?");
  const upsertStmt = db.prepare(
    `INSERT INTO css_snippets_kv (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );

  function backupCorrupt(rawValue: string, reason: string): void {
    try {
      const key = `${CORRUPT_BACKUP_PREFIX}${Date.now()}`;
      upsertStmt.run(key, rawValue, Date.now());
      log?.warn(
        `css-snippets: invalid stored config (${reason}); raw payload kept at ${key}`,
      );
    } catch (error) {
      log?.warn(
        `css-snippets: failed to back up invalid config (${reason}): ${String(error)}`,
      );
    }
  }

  function persist(config: CssSnippetsConfig): CssSnippetsConfig {
    const validated = cssSnippetsConfigSchema.parse(config);
    upsertStmt.run(CONFIG_KEY, JSON.stringify(validated), validated.updatedAt);
    return validated;
  }

  function getConfig(): CssSnippetsConfig {
    const row = selectStmt.get(CONFIG_KEY) as { value: string } | undefined;
    if (!row) return createDefaultConfig();
    try {
      const parsed = cssSnippetsConfigSchema.safeParse(JSON.parse(row.value));
      if (parsed.success) return parsed.data;
      backupCorrupt(row.value, "schema validation failed");
    } catch (error) {
      backupCorrupt(row.value, `JSON parse error: ${String(error)}`);
    }
    return createDefaultConfig();
  }

  /** Carries `createdAt` across a save so reordering never resets history. */
  function materialize(
    drafts: SaveConfigInput["snippets"],
    previous: readonly CssSnippet[],
    now: number,
  ): CssSnippet[] {
    const byId = new Map(previous.map((snippet) => [snippet.id, snippet]));
    const seen = new Set<string>();
    return drafts.map((draft, index) => {
      const before = byId.get(draft.id);
      let id = draft.id;
      if (seen.has(id)) id = makeSnippetId();
      seen.add(id);
      return {
        id,
        name: draft.name,
        css: draft.css,
        enabled: draft.enabled,
        order: index,
        createdAt: before?.createdAt ?? now,
        updatedAt: now,
      };
    });
  }

  return {
    getConfig,
    saveConfig(input) {
      const now = Date.now();
      const previous = getConfig();
      return persist({
        version: 1,
        enabled: input.enabled,
        snippets: materialize(input.snippets, previous.snippets, now),
        updatedAt: now,
      });
    },
    importConfig(json) {
      const parsed = JSON.parse(json) as unknown;
      const now = Date.now();
      const config = normalizeConfig(parsed, now);
      const snippets = normalizeSnippets(config.snippets, now);
      return persist({
        version: 1,
        enabled: config.enabled,
        snippets,
        updatedAt: now,
      });
    },
  };
}
