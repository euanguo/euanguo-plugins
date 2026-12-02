/**
 * Serialized KV persistence for user-defined sidebar presets (`sidebarPresets:v1`).
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  MAX_SIDEBAR_PRESET_ID_LENGTH,
  MAX_SIDEBAR_PRESETS,
  type RenameSidebarPresetInput,
  type SaveSidebarPresetInput,
  type UserSidebarPreset,
  userSidebarPresetSchema,
} from "../schemas/sidebar-preset.ts";

export const SIDEBAR_PRESETS_KV_KEY = "sidebarPresets:v1";

export interface SidebarPresetStore {
  list(): Promise<readonly UserSidebarPreset[]>;
  save(
    input: SaveSidebarPresetInput,
  ): Promise<{ readonly preset: UserSidebarPreset; readonly presets: readonly UserSidebarPreset[] }>;
  rename(
    input: RenameSidebarPresetInput,
  ): Promise<{ readonly preset: UserSidebarPreset; readonly presets: readonly UserSidebarPreset[] } | null>;
  remove(
    id: string,
  ): Promise<{ readonly deleted: boolean; readonly presets: readonly UserSidebarPreset[] }>;
}

export function resolveStoredSidebarPresets(raw: unknown): UserSidebarPreset[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const resolved: UserSidebarPreset[] = [];
  for (const item of raw) {
    const parsed = userSidebarPresetSchema.safeParse(item);
    if (!parsed.success) continue;
    if (seenIds.has(parsed.data.id)) continue;
    seenIds.add(parsed.data.id);
    resolved.push(parsed.data);
    if (resolved.length >= MAX_SIDEBAR_PRESETS) break;
  }
  return resolved;
}

function generatePresetId(
  name: string,
  existingIds: ReadonlySet<string>,
): string {
  const baseSlug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 28);
  const stem = baseSlug.length > 0 ? `custom-${baseSlug}` : "custom-preset";
  if (!existingIds.has(stem)) return stem;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${stem}-${suffix}`.slice(0, MAX_SIDEBAR_PRESET_ID_LENGTH);
    if (!existingIds.has(candidate)) return candidate;
  }
  return `custom-${Date.now().toString(36)}`.slice(0, MAX_SIDEBAR_PRESET_ID_LENGTH);
}

export function createSidebarPresetStore(bb: BbPluginApi): SidebarPresetStore {
  let queue: Promise<void> = Promise.resolve();

  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = queue.then(operation, operation);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  return {
    list() {
      return serialize(async () =>
        resolveStoredSidebarPresets(await bb.storage.kv.get(SIDEBAR_PRESETS_KV_KEY)),
      );
    },

    save(input) {
      return serialize(async () => {
        const current = resolveStoredSidebarPresets(
          await bb.storage.kv.get(SIDEBAR_PRESETS_KV_KEY),
        );
        const now = Date.now();
        const trimmedName = input.name.trim();
        const trimmedDescription = (input.description ?? "").trim();

        if (input.id !== undefined) {
          const index = current.findIndex((preset) => preset.id === input.id);
          if (index < 0) {
            throw new Error(`Sidebar preset "${input.id}" was not found.`);
          }
          const existing = current[index];
          if (existing === undefined) {
            throw new Error(`Sidebar preset "${input.id}" was not found.`);
          }
          const updated: UserSidebarPreset = userSidebarPresetSchema.parse({
            ...existing,
            name: trimmedName,
            description: trimmedDescription,
            snapshot: input.snapshot,
            updatedAt: now,
          });
          const next = [...current];
          next[index] = updated;
          await bb.storage.kv.set(SIDEBAR_PRESETS_KV_KEY, next);
          return { preset: updated, presets: next };
        }

        if (current.length >= MAX_SIDEBAR_PRESETS) {
          throw new Error(
            `Cannot save more than ${MAX_SIDEBAR_PRESETS} custom sidebar presets.`,
          );
        }
        const existingIds = new Set(current.map((preset) => preset.id));
        const id = generatePresetId(trimmedName, existingIds);
        const created: UserSidebarPreset = userSidebarPresetSchema.parse({
          id,
          name: trimmedName,
          description: trimmedDescription,
          snapshot: input.snapshot,
          createdAt: now,
          updatedAt: now,
        });
        const next = [...current, created];
        await bb.storage.kv.set(SIDEBAR_PRESETS_KV_KEY, next);
        return { preset: created, presets: next };
      });
    },

    rename(input) {
      return serialize(async () => {
        const current = resolveStoredSidebarPresets(
          await bb.storage.kv.get(SIDEBAR_PRESETS_KV_KEY),
        );
        const index = current.findIndex((preset) => preset.id === input.id);
        if (index < 0) return null;
        const existing = current[index];
        if (existing === undefined) return null;
        const updated: UserSidebarPreset = userSidebarPresetSchema.parse({
          ...existing,
          name: input.name.trim(),
          description:
            input.description === undefined
              ? existing.description
              : input.description.trim(),
          updatedAt: Date.now(),
        });
        const next = [...current];
        next[index] = updated;
        await bb.storage.kv.set(SIDEBAR_PRESETS_KV_KEY, next);
        return { preset: updated, presets: next };
      });
    },

    remove(id) {
      return serialize(async () => {
        const current = resolveStoredSidebarPresets(
          await bb.storage.kv.get(SIDEBAR_PRESETS_KV_KEY),
        );
        const next = current.filter((preset) => preset.id !== id);
        if (next.length === current.length) {
          return { deleted: false, presets: current };
        }
        await bb.storage.kv.set(SIDEBAR_PRESETS_KV_KEY, next);
        return { deleted: true, presets: next };
      });
    },
  };
}
