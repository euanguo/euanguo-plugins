import type { Database } from "better-sqlite3";
import { createDefaultConfig, normalizeConfig } from "../lib/config.ts";
import type {
  InlineMentionsConfig,
  SaveInlineMentionsConfigInput,
} from "../lib/types.ts";
import { inlineMentionsConfigSchema } from "./contract.ts";

export const INLINE_MENTIONS_STORE_MIGRATION = `CREATE TABLE IF NOT EXISTS inline_mentions_kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
)`;

const CONFIG_KEY = "config_v1";
const CORRUPT_BACKUP_PREFIX = "config_v1__corrupt_";

export interface InlineMentionsLoggerLike {
  warn(message: string): void;
}

export interface InlineMentionsStore {
  getConfig(): InlineMentionsConfig;
  saveConfig(input: SaveInlineMentionsConfigInput): InlineMentionsConfig;
  resetConfig(): InlineMentionsConfig;
}

export function createInlineMentionsStore(
  db: Database,
  log?: InlineMentionsLoggerLike,
): InlineMentionsStore {
  const selectStmt = db.prepare(
    "SELECT value FROM inline_mentions_kv WHERE key = ?",
  );
  const upsertStmt = db.prepare(
    `INSERT INTO inline_mentions_kv (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );

  function backupCorrupt(rawValue: string, reason: string): void {
    try {
      const key = `${CORRUPT_BACKUP_PREFIX}${Date.now()}`;
      upsertStmt.run(key, rawValue, Date.now());
      log?.warn(
        `inline-mentions: invalid stored config (${reason}); raw payload kept at ${key}`,
      );
    } catch (error) {
      log?.warn(
        `inline-mentions: failed to back up invalid config (${reason}): ${String(error)}`,
      );
    }
  }

  function persist(config: InlineMentionsConfig): InlineMentionsConfig {
    const validated = inlineMentionsConfigSchema.parse(config);
    upsertStmt.run(CONFIG_KEY, JSON.stringify(validated), validated.updatedAt);
    return validated;
  }

  function getConfig(): InlineMentionsConfig {
    const row = selectStmt.get(CONFIG_KEY) as { value: string } | undefined;
    if (!row) return createDefaultConfig();
    try {
      const parsed = JSON.parse(row.value) as unknown;
      const normalized = normalizeConfig(parsed);
      const validated = inlineMentionsConfigSchema.safeParse(normalized);
      if (validated.success) return validated.data;
      backupCorrupt(row.value, "schema validation failed");
    } catch (error) {
      backupCorrupt(row.value, `JSON parse error: ${String(error)}`);
    }
    return createDefaultConfig();
  }

  return {
    getConfig,
    saveConfig(input) {
      const now = Date.now();
      return persist(normalizeConfig({ ...input, version: 1, updatedAt: now }, now));
    },
    resetConfig() {
      return persist(createDefaultConfig(Date.now()));
    },
  };
}
