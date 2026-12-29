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

import { createSerializedQueue } from "./sqlite-helpers.ts";

export const SIDEBAR_PRESETS_KV_KEY = "sidebarPresets:v1";

export interface SidebarPresetStore {
  list(): Promise<readonly UserSidebarPreset[]>;
  save(input: SaveSidebarPresetInput): Promise<{
    readonly preset: UserSidebarPreset;
    readonly presets: readonly UserSidebarPreset[];
  }>;
  rename(input: RenameSidebarPresetInput): Promise<{
    readonly preset: UserSidebarPreset;
    readonly presets: readonly UserSidebarPreset[];
  } | null>;
  remove(
    id: string,
  ): Promise<{ readonly deleted: boolean; readonly presets: readonly UserSidebarPreset[] }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLegacyPresetItem(item: unknown): unknown {
  if (!isRecord(item) || !isRecord(item.snapshot) || !isRecord(item.snapshot.blocks)) {
    return item;
  }
  const blocks = item.snapshot.blocks;
  if (
    blocks.workspaceActionsVisibility === undefined &&
    blocks.workspaceShowQuickActions === false
  ) {
    return {
      ...item,
      snapshot: {
        ...item.snapshot,
        blocks: {
          ...blocks,
          workspaceActionsVisibility: "off",
        },
      },
    };
  }
  return item;
}

export function resolveStoredSidebarPresets(raw: unknown): UserSidebarPreset[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const resolved: UserSidebarPreset[] = [];
  for (const item of raw) {
    const parsed = userSidebarPresetSchema.safeParse(normalizeLegacyPresetItem(item));
    if (!parsed.success) continue;
    if (seenIds.has(parsed.data.id)) continue;
    seenIds.add(parsed.data.id);
    resolved.push(parsed.data);
    if (resolved.length >= MAX_SIDEBAR_PRESETS) break;
  }
  return resolved;
}

function generatePresetId(name: string, existingIds: ReadonlySet<string>): string {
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
  const serialize = createSerializedQueue();
  const readList = async () =>
    resolveStoredSidebarPresets(await bb.storage.kv.get(SIDEBAR_PRESETS_KV_KEY));

  const persist = async (next: readonly UserSidebarPreset[]) => {
    await bb.storage.kv.set(SIDEBAR_PRESETS_KV_KEY, next);
  };

  const replaceAt = async (
    current: UserSidebarPreset[],
    index: number,
    updated: UserSidebarPreset,
  ) => {
    const next = [...current];
    next[index] = updated;
    await persist(next);
    return { preset: updated, presets: next };
  };

  return {
    list: () => serialize(readList),

    save: (input) =>
      serialize(async () => {
        const current = await readList();
        const now = Date.now();
        const name = input.name.trim();
        const description = (input.description ?? "").trim();

        if (input.id !== undefined) {
          const index = current.findIndex((preset) => preset.id === input.id);
          const existing = index < 0 ? undefined : current[index];
          if (existing === undefined) {
            throw new Error(`Sidebar preset "${input.id}" was not found.`);
          }
          const updated = userSidebarPresetSchema.parse({
            ...existing,
            name,
            description,
            snapshot: input.snapshot,
            updatedAt: now,
          });
          return replaceAt(current, index, updated);
        }

        if (current.length >= MAX_SIDEBAR_PRESETS) {
          throw new Error(`Cannot save more than ${MAX_SIDEBAR_PRESETS} custom sidebar presets.`);
        }
        const created = userSidebarPresetSchema.parse({
          id: generatePresetId(name, new Set(current.map((preset) => preset.id))),
          name,
          description,
          snapshot: input.snapshot,
          createdAt: now,
          updatedAt: now,
        });
        const next = [...current, created];
        await persist(next);
        return { preset: created, presets: next };
      }),

    rename: (input) =>
      serialize(async () => {
        const current = await readList();
        const index = current.findIndex((preset) => preset.id === input.id);
        const existing = index < 0 ? undefined : current[index];
        if (existing === undefined) return null;
        const updated = userSidebarPresetSchema.parse({
          ...existing,
          name: input.name.trim(),
          description:
            input.description === undefined ? existing.description : input.description.trim(),
          updatedAt: Date.now(),
        });
        return replaceAt(current, index, updated);
      }),

    remove: (id) =>
      serialize(async () => {
        const current = await readList();
        const next = current.filter((preset) => preset.id !== id);
        if (next.length === current.length) return { deleted: false, presets: current };
        await persist(next);
        return { deleted: true, presets: next };
      }),
  };
}
