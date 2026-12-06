import type { Database } from "better-sqlite3";
import { createDefaultSkinConfig } from "../lib/presets.ts";
import type { ChatgptSkinConfig, SavedCustomTheme, VariantThemeConfig } from "../lib/types.ts";
import { chatgptSkinConfigSchema } from "./contract.ts";

export const SKIN_STORE_MIGRATION = `CREATE TABLE IF NOT EXISTS skin_kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
)`;

const CONFIG_KEY = "skin_config_v1";

export interface SkinConfigStore {
  getConfig(): ChatgptSkinConfig;
  saveConfig(next: {
    light: VariantThemeConfig;
    dark: VariantThemeConfig;
    customThemes: SavedCustomTheme[];
  }): ChatgptSkinConfig;
  resetConfig(options?: { preserveCustomThemes?: boolean }): ChatgptSkinConfig;
}

export function createSkinConfigStore(db: Database): SkinConfigStore {
  const selectStmt = db.prepare("SELECT value FROM skin_kv WHERE key = ?");
  const upsertStmt = db.prepare(
    `INSERT INTO skin_kv (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );

  function getConfig(): ChatgptSkinConfig {
    const row = selectStmt.get(CONFIG_KEY) as { value: string } | undefined;
    if (!row) return createDefaultSkinConfig();
    try {
      const parsed = chatgptSkinConfigSchema.safeParse(JSON.parse(row.value));
      if (parsed.success) return parsed.data;
    } catch {
      // Corrupt JSON falls back cleanly to stock defaults.
    }
    return createDefaultSkinConfig();
  }

  function persist(config: ChatgptSkinConfig): ChatgptSkinConfig {
    const validated = chatgptSkinConfigSchema.parse(config);
    upsertStmt.run(CONFIG_KEY, JSON.stringify(validated), validated.updatedAt);
    return validated;
  }

  return {
    getConfig,
    saveConfig(next) {
      return persist({
        version: 1,
        light: next.light,
        dark: next.dark,
        customThemes: next.customThemes,
        updatedAt: Date.now(),
      });
    },
    resetConfig(options) {
      const current = getConfig();
      const defaults = createDefaultSkinConfig();
      return persist({
        ...defaults,
        customThemes: options?.preserveCustomThemes ? current.customThemes : [],
        updatedAt: Date.now(),
      });
    },
  };
}
