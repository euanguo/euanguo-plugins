import type { Database } from "better-sqlite3";
import {
  createDefaultConfig,
  makeSnippetId,
  makeSourceId,
  normalizeConfig,
  normalizeSnippets,
  normalizeSourceOverrides,
  normalizeSources,
} from "../lib/snippets.ts";
import type {
  CssSnippet,
  CssSnippetSource,
  CssSnippetsConfig,
  ResolvedCssSource,
  SaveConfigInput,
  SaveSourcesInput,
} from "../lib/types.ts";
import { cssSnippetsConfigSchema, resolvedCssSourceSchema } from "./contract.ts";
import { z } from "zod";

export const SNIPPETS_STORE_MIGRATION = `CREATE TABLE IF NOT EXISTS css_snippets_kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
)`;

const CONFIG_KEY = "config_v1";
const REMOTE_CACHE_KEY = "remote_cache_v1";
const CORRUPT_BACKUP_PREFIX = "config_v1__corrupt_";

const remoteCacheSchema = z.record(z.string(), resolvedCssSourceSchema);

export interface SnippetsStoreLoggerLike {
  warn(message: string): void;
}

export interface CssSnippetsStore {
  getConfig(): CssSnippetsConfig;
  saveConfig(input: SaveConfigInput): CssSnippetsConfig;
  saveSources(input: SaveSourcesInput): CssSnippetsConfig;
  importConfig(json: string): CssSnippetsConfig;
  getRemoteCache(): Record<string, ResolvedCssSource>;
  setRemoteCache(cache: Record<string, ResolvedCssSource>): void;
}

/**
 * Persistence is one JSON document in a key/value table: snippets and sources
 * are few, the whole list moves atomically, and a reorder touches every row anyway.
 * Remote HTTPS caches live separately under `remote_cache_v1` so network refreshes
 * never rewrite user config timestamps.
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
    const validated = cssSnippetsConfigSchema.parse({
      ...config,
      sources: config.sources ?? [],
      sourceOverrides: config.sourceOverrides ?? {},
    });
    upsertStmt.run(CONFIG_KEY, JSON.stringify(validated), validated.updatedAt);
    return validated;
  }

  function getConfig(): CssSnippetsConfig {
    const row = selectStmt.get(CONFIG_KEY) as { value: string } | undefined;
    if (!row) return createDefaultConfig();
    try {
      const parsed = cssSnippetsConfigSchema.safeParse(JSON.parse(row.value));
      if (parsed.success) {
        return {
          ...parsed.data,
          sources: parsed.data.sources ?? [],
          sourceOverrides: parsed.data.sourceOverrides ?? {},
        };
      }
      backupCorrupt(row.value, "schema validation failed");
    } catch (error) {
      backupCorrupt(row.value, `JSON parse error: ${String(error)}`);
    }
    return createDefaultConfig();
  }

  function getRemoteCache(): Record<string, ResolvedCssSource> {
    const row = selectStmt.get(REMOTE_CACHE_KEY) as { value: string } | undefined;
    if (!row) return {};
    try {
      const parsed = remoteCacheSchema.safeParse(JSON.parse(row.value));
      if (parsed.success) return parsed.data;
    } catch (error) {
      log?.warn(`css-snippets: invalid remote cache ignored: ${String(error)}`);
    }
    return {};
  }

  function setRemoteCache(cache: Record<string, ResolvedCssSource>): void {
    const validated = remoteCacheSchema.parse(cache);
    upsertStmt.run(REMOTE_CACHE_KEY, JSON.stringify(validated), Date.now());
  }

  /** Carries `createdAt` across a save so reordering never resets history. */
  function materializeSnippets(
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

  function materializeSources(
    drafts: SaveSourcesInput["sources"],
    previous: readonly CssSnippetSource[],
    now: number,
  ): CssSnippetSource[] {
    const byId = new Map(previous.map((source) => [source.id, source]));
    const seen = new Set<string>();
    return drafts.map((draft, index) => {
      const before = byId.get(draft.id);
      let id = draft.id;
      if (seen.has(id)) id = makeSourceId();
      seen.add(id);
      return {
        id,
        path: draft.path,
        label: draft.label,
        enabled: draft.enabled,
        watch: draft.watch,
        order: index,
        createdAt: before?.createdAt ?? now,
        updatedAt: now,
      };
    });
  }

  return {
    getConfig,
    getRemoteCache,
    setRemoteCache,
    saveConfig(input) {
      const now = Date.now();
      const previous = getConfig();
      const sources =
        input.sources !== undefined
          ? materializeSources(input.sources, previous.sources ?? [], now)
          : (previous.sources ?? []);
      const sourceOverrides =
        input.sourceOverrides !== undefined
          ? normalizeSourceOverrides(input.sourceOverrides)
          : (previous.sourceOverrides ?? {});
      return persist({
        version: 1,
        enabled: input.enabled,
        snippets: materializeSnippets(input.snippets, previous.snippets, now),
        sources,
        sourceOverrides,
        updatedAt: now,
      });
    },
    saveSources(input) {
      const now = Date.now();
      const previous = getConfig();
      const nextSources = materializeSources(input.sources, previous.sources ?? [], now);
      const activeById = new Map(nextSources.map((source) => [source.id, source]));
      const rawOverrides = normalizeSourceOverrides(input.sourceOverrides);
      const prunedOverrides: Record<string, boolean> = {};
      for (const [key, value] of Object.entries(rawOverrides)) {
        const sep = key.indexOf("::");
        if (sep > 0 && activeById.has(key.slice(0, sep))) {
          prunedOverrides[key] = value;
        }
      }
      // Prune cached remote payloads whose source was removed or repointed.
      const prevCache = getRemoteCache();
      const nextCache: Record<string, ResolvedCssSource> = {};
      for (const [id, entry] of Object.entries(prevCache)) {
        const active = activeById.get(id);
        if (active && active.path === entry.path) {
          nextCache[id] = entry;
        }
      }
      setRemoteCache(nextCache);

      return persist({
        version: 1,
        enabled: previous.enabled,
        snippets: previous.snippets,
        sources: nextSources,
        sourceOverrides: prunedOverrides,
        updatedAt: now,
      });
    },
    importConfig(json) {
      const parsed = JSON.parse(json) as unknown;
      const now = Date.now();
      const previous = getConfig();
      const record =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      const config = normalizeConfig(parsed, now);
      const snippets = normalizeSnippets(config.snippets, now);
      // Preserve external sources when importing a legacy snippet-only backup.
      const sources = Array.isArray(record.sources)
        ? normalizeSources(record.sources, now)
        : (previous.sources ?? []);
      const sourceOverrides =
        record.sourceOverrides && typeof record.sourceOverrides === "object"
          ? normalizeSourceOverrides(record.sourceOverrides)
          : (previous.sourceOverrides ?? {});
      return persist({
        version: 1,
        enabled: config.enabled,
        snippets,
        sources,
        sourceOverrides,
        updatedAt: now,
      });
    },
  };
}
