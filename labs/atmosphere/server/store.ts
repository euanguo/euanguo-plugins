import type { Database } from "better-sqlite3";
import { MAX_SAVED_PACKS } from "../lib/constants.ts";
import {
  BUILTIN_PACKS,
  atmosphereConfigSchema,
  atmospherePackV1Schema,
  createDefaultAtmosphereConfig,
  type AtmosphereConfig,
  type AtmospherePackV1,
  type FxSlotId,
} from "../lib/domain/pack-schema.ts";

const CONFIG_KEY = "atmosphere_config_v1";
const CORRUPT_BACKUP_PREFIX = "atmosphere_config_v1__corrupt_";

export interface AtmosphereStoreLogger {
  warn(message: string): void;
}

export interface AtmosphereStore {
  getConfig(): AtmosphereConfig;
  applyPack(packId: string): { config: AtmosphereConfig; changed: boolean };
  setMuted(muted: boolean): { config: AtmosphereConfig; changed: boolean };
  setSlotYielded(slot: FxSlotId, yielded: boolean): AtmosphereConfig;
  upsertSavedPack(pack: AtmospherePackV1, activate?: boolean): AtmosphereConfig;
  deleteSavedPack(packId: string): AtmosphereConfig;
}

export function createAtmosphereStore(
  db: Database,
  log?: AtmosphereStoreLogger,
): AtmosphereStore {
  const selectStmt = db.prepare("SELECT value FROM atmosphere_kv WHERE key = ?");
  const upsertStmt = db.prepare(
    `INSERT INTO atmosphere_kv (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );

  function backupCorrupt(raw: string, reason: string): void {
    try {
      const now = Date.now();
      const backupKey = `${CORRUPT_BACKUP_PREFIX}${now}`;
      upsertStmt.run(backupKey, raw, now);
      log?.warn(`atmosphere: invalid stored config (${reason}); backed up to ${backupKey}`);
    } catch (error) {
      log?.warn(`atmosphere: failed backing up corrupt config: ${String(error)}`);
    }
  }

  function getConfig(): AtmosphereConfig {
    const row = selectStmt.get(CONFIG_KEY) as { value: string } | undefined;
    if (!row) return createDefaultAtmosphereConfig();
    try {
      const parsed = atmosphereConfigSchema.safeParse(JSON.parse(row.value));
      if (parsed.success) return parsed.data;
      backupCorrupt(row.value, "schema mismatch");
    } catch (error) {
      backupCorrupt(row.value, String(error));
    }
    return createDefaultAtmosphereConfig();
  }

  function persist(next: AtmosphereConfig): AtmosphereConfig {
    const validated = atmosphereConfigSchema.parse({
      ...next,
      updatedAt: Date.now(),
    });
    upsertStmt.run(CONFIG_KEY, JSON.stringify(validated), validated.updatedAt);
    return validated;
  }

  function hasPack(config: AtmosphereConfig, packId: string): boolean {
    return (
      BUILTIN_PACKS.some((p) => p.id === packId) ||
      config.savedPacks.some((p) => p.id === packId)
    );
  }

  return {
    getConfig,
    applyPack(packId) {
      const current = getConfig();
      if (!hasPack(current, packId)) {
        throw new Error(`E_PACK_NOT_FOUND: Unknown pack "${packId}"`);
      }
      if (current.activePackId === packId) {
        return { config: current, changed: false };
      }
      return { config: persist({ ...current, activePackId: packId }), changed: true };
    },
    setMuted(muted) {
      const current = getConfig();
      if (current.muted === muted) {
        return { config: current, changed: false };
      }
      return { config: persist({ ...current, muted }), changed: true };
    },
    setSlotYielded(slot, yielded) {
      const current = getConfig();
      const nextSet = new Set<FxSlotId>(current.yieldedSlots);
      if (yielded) nextSet.add(slot);
      else nextSet.delete(slot);
      return persist({ ...current, yieldedSlots: [...nextSet] });
    },
    upsertSavedPack(pack, activate = false) {
      const validatedPack = atmospherePackV1Schema.parse(pack);
      if (BUILTIN_PACKS.some((p) => p.id === validatedPack.id)) {
        throw new Error(
          `E_BUILTIN_IMMUTABLE: Pack id "${validatedPack.id}" is reserved for a built-in pack`,
        );
      }
      const current = getConfig();
      const filtered = current.savedPacks.filter((item) => item.id !== validatedPack.id);
      const nextPacks = [validatedPack, ...filtered].slice(0, MAX_SAVED_PACKS);
      return persist({
        ...current,
        savedPacks: nextPacks,
        ...(activate ? { activePackId: validatedPack.id } : {}),
      });
    },
    deleteSavedPack(packId) {
      if (BUILTIN_PACKS.some((p) => p.id === packId)) {
        throw new Error(`E_BUILTIN_IMMUTABLE: Built-in pack "${packId}" cannot be deleted`);
      }
      const current = getConfig();
      const nextPacks = current.savedPacks.filter((p) => p.id !== packId);
      if (nextPacks.length === current.savedPacks.length) {
        throw new Error(`E_PACK_NOT_FOUND: Saved pack "${packId}" not found`);
      }
      const nextActive =
        current.activePackId === packId ? BUILTIN_PACKS[0]!.id : current.activePackId;
      return persist({
        ...current,
        activePackId: nextActive,
        savedPacks: nextPacks,
      });
    },
  };
}
