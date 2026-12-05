/**
 * Where the `appearance:v2` settings live: one plugin KV row protected by a
 * serialized write queue so concurrent `set()` patches never clobber each other.
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  APPEARANCE_KEYS,
  APPEARANCE_KV_KEY,
  type AppearanceKey,
  type AppearanceValues,
  normalizeAppearanceValue,
  resolveAppearance,
} from "../domain/appearance.ts";
import { createSerializedQueue } from "./sqlite-helpers.ts";

export interface AppearanceStore {
  get(): Promise<AppearanceValues>;
  /**
   * Write valid keys present in `patch` (dropping unknown or invalid values and
   * clamping bounded values such as `pageSize`). Returns the stored record.
   */
  set(patch: Partial<Record<AppearanceKey, unknown>>): Promise<AppearanceValues>;
}

export function createAppearanceStore(bb: BbPluginApi): AppearanceStore {
  const serialize = createSerializedQueue();

  return {
    get: () => serialize(async () => resolveAppearance(await bb.storage.kv.get(APPEARANCE_KV_KEY))),

    set: (patch) =>
      serialize(async () => {
        const next = resolveAppearance(await bb.storage.kv.get(APPEARANCE_KV_KEY));
        for (const key of APPEARANCE_KEYS) {
          if (!(key in patch)) continue;
          const normalized = normalizeAppearanceValue(key, patch[key]);
          if (normalized !== undefined) {
            (next as Record<AppearanceKey, unknown>)[key] = normalized;
          }
        }
        await bb.storage.kv.set(APPEARANCE_KV_KEY, next);
        return next;
      }),
  };
}
