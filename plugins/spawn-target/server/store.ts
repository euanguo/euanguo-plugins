import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  normalizeSpawnTargetSpec,
  spawnTargetKey,
  type RecentSpawnTarget,
  type SpawnPreset,
  type SpawnTargetSpec,
} from "../lib/target-spec.ts";
import { recentSpawnTargetSchema, spawnPresetSchema } from "./contract.ts";

const KV_PRESETS_KEY = "presets_v1";
const KV_RECENTS_KEY = "recents_v1";
const MAX_PRESETS = 32;
const MAX_RECENTS = 32;
const STRICT_LRU_HEAD = 16;

const presetsArraySchema = z.array(spawnPresetSchema);
const recentsArraySchema = z.array(recentSpawnTargetSchema);

export interface SpawnTargetStore {
  getPresets(): Promise<SpawnPreset[]>;
  getRecents(): Promise<RecentSpawnTarget[]>;
  recordRecent(spec: SpawnTargetSpec): Promise<RecentSpawnTarget[]>;
  clearRecents(): Promise<RecentSpawnTarget[]>;
  upsertPreset(input: {
    id?: string;
    alias?: string;
    label?: string;
    spec: SpawnTargetSpec;
  }): Promise<{ presets: SpawnPreset[]; preset: SpawnPreset }>;
  removePreset(
    idOrAlias: string,
  ): Promise<{ presets: SpawnPreset[]; removed: boolean }>;
  togglePreset(input: {
    spec: SpawnTargetSpec;
    alias?: string;
    label?: string;
  }): Promise<{ presets: SpawnPreset[]; pinned: boolean }>;
}

function normalizeOptionalString(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function createSpawnTargetStore(
  bb: BbPluginApi,
  onChanged: () => void,
): SpawnTargetStore {
  let writeChain = Promise.resolve();

  function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = writeChain.then(task, task);
    writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function readPresetsRaw(): Promise<SpawnPreset[]> {
    const stored = await bb.storage.kv.get<unknown>(KV_PRESETS_KEY);
    const parsed = presetsArraySchema.safeParse(stored);
    return parsed.success ? parsed.data : [];
  }

  async function readRecentsRaw(): Promise<RecentSpawnTarget[]> {
    const stored = await bb.storage.kv.get<unknown>(KV_RECENTS_KEY);
    const parsed = recentsArraySchema.safeParse(stored);
    return parsed.success ? parsed.data : [];
  }

  async function writePresets(presets: SpawnPreset[]): Promise<void> {
    await bb.storage.kv.set(KV_PRESETS_KEY, presets.slice(0, MAX_PRESETS));
    onChanged();
  }

  async function writeRecents(recents: RecentSpawnTarget[]): Promise<void> {
    await bb.storage.kv.set(KV_RECENTS_KEY, recents.slice(0, MAX_RECENTS));
    onChanged();
  }

  return {
    getPresets: readPresetsRaw,
    getRecents: readRecentsRaw,

    recordRecent(spec) {
      return enqueueWrite(async () => {
        const normalized = normalizeSpawnTargetSpec(spec);
        const key = spawnTargetKey(normalized);
        const current = await readRecentsRaw();
        const existing = current.find(
          (entry) => spawnTargetKey(entry.spec) === key,
        );
        const nextEntry: RecentSpawnTarget = {
          spec: normalizeSpawnTargetSpec({
            ...normalized,
            providerName:
              normalized.providerName ?? existing?.spec.providerName,
            modelDisplayName:
              normalized.modelDisplayName ?? existing?.spec.modelDisplayName,
          }),
          usedAt: new Date().toISOString(),
          count: (existing?.count ?? 0) + 1,
        };
        const merged = [
          nextEntry,
          ...current.filter((entry) => spawnTargetKey(entry.spec) !== key),
        ];
        // Keep newest STRICT_LRU_HEAD strictly by recency; beyond that protect higher-frequency entries.
        const next =
          merged.length <= MAX_RECENTS
            ? merged
            : [
                ...merged.slice(0, STRICT_LRU_HEAD),
                ...merged
                  .slice(STRICT_LRU_HEAD)
                  .sort(
                    (a, b) =>
                      b.count - a.count || b.usedAt.localeCompare(a.usedAt),
                  )
                  .slice(0, MAX_RECENTS - STRICT_LRU_HEAD),
              ];
        await writeRecents(next);
        return next;
      });
    },

    clearRecents() {
      return enqueueWrite(async () => {
        await writeRecents([]);
        return [];
      });
    },

    upsertPreset(input) {
      return enqueueWrite(async () => {
        const normalized = normalizeSpawnTargetSpec(input.spec);
        const targetKey = spawnTargetKey(normalized);
        const alias = normalizeOptionalString(input.alias);
        const label = normalizeOptionalString(input.label);
        const current = await readPresetsRaw();

        const existingIndex = input.id
          ? current.findIndex((p) => p.id === input.id)
          : current.findIndex((p) => spawnTargetKey(p.spec) === targetKey);

        if (alias) {
          const aliasLower = alias.toLowerCase();
          const conflict = current.find(
            (p, idx) =>
              idx !== existingIndex && p.alias?.toLowerCase() === aliasLower,
          );
          if (conflict) {
            throw new Error(
              `Alias "${alias}" is already assigned to another preset.`,
            );
          }
        }

        const now = new Date().toISOString();
        const existing = existingIndex >= 0 ? current[existingIndex] : undefined;
        const preset: SpawnPreset = {
          id: existing?.id ?? input.id ?? `stp_${randomUUID().slice(0, 8)}`,
          ...(alias !== undefined ? { alias } : {}),
          ...(label !== undefined ? { label } : {}),
          spec: normalized,
          pinnedAt: existing?.pinnedAt ?? now,
        };

        let next: SpawnPreset[];
        if (existingIndex >= 0) {
          next = [...current];
          next[existingIndex] = preset;
        } else {
          if (current.length >= MAX_PRESETS) {
            throw new Error(
              `Maximum of ${MAX_PRESETS} pinned presets reached. Remove one before adding another.`,
            );
          }
          next = [preset, ...current];
        }

        await writePresets(next);
        return { presets: next, preset };
      });
    },

    removePreset(idOrAlias) {
      return enqueueWrite(async () => {
        const current = await readPresetsRaw();
        const needle = idOrAlias.trim().toLowerCase();
        const next = current.filter(
          (p) =>
            p.id.toLowerCase() !== needle && p.alias?.toLowerCase() !== needle,
        );
        if (next.length === current.length) {
          return { presets: current, removed: false };
        }
        await writePresets(next);
        return { presets: next, removed: true };
      });
    },

    togglePreset(input) {
      return enqueueWrite(async () => {
        const normalized = normalizeSpawnTargetSpec(input.spec);
        const key = spawnTargetKey(normalized);
        const current = await readPresetsRaw();
        const existing = current.find((p) => spawnTargetKey(p.spec) === key);
        if (existing) {
          const next = current.filter((p) => p.id !== existing.id);
          await writePresets(next);
          return { presets: next, pinned: false };
        }
        if (current.length >= MAX_PRESETS) {
          throw new Error(
            `Maximum of ${MAX_PRESETS} pinned presets reached. Remove one before adding another.`,
          );
        }
        const alias = normalizeOptionalString(input.alias);
        if (alias) {
          const conflict = current.find(
            (p) => p.alias?.toLowerCase() === alias.toLowerCase(),
          );
          if (conflict) {
            throw new Error(
              `Alias "${alias}" is already assigned to another preset.`,
            );
          }
        }
        const preset: SpawnPreset = {
          id: `stp_${randomUUID().slice(0, 8)}`,
          ...(alias ? { alias } : {}),
          ...(normalizeOptionalString(input.label)
            ? { label: normalizeOptionalString(input.label) }
            : {}),
          spec: normalized,
          pinnedAt: new Date().toISOString(),
        };
        const next = [preset, ...current];
        await writePresets(next);
        return { presets: next, pinned: true };
      });
    },
  };
}
