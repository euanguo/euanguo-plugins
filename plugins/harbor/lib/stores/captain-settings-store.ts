/**
 * Persistent KV store for Harbor Captain settings (`captainSettings:v1`).
 *
 * Follows the same serialized queue + synchronous `current()` cache pattern as
 * `agent-access-store.ts` so `message.dispatch` hooks, `bb.agents.configure`,
 * and live tool gating read the latest state in O(1) without async awaits.
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  CAPTAIN_SETTINGS_KV_KEY,
  DEFAULT_CAPTAIN_SETTINGS,
  decodeCaptainSettings,
  type CaptainSettings,
} from "../domain/captain.ts";
import { createSerializedQueue } from "./sqlite-helpers.ts";

export interface CaptainSettingsStore {
  get(): Promise<CaptainSettings>;
  set(next: CaptainSettings): Promise<CaptainSettings>;
  patch(partial: Partial<CaptainSettings>): Promise<CaptainSettings>;
  current(): CaptainSettings;
  prime(): Promise<CaptainSettings>;
}

export function createCaptainSettingsStore(bb: BbPluginApi): CaptainSettingsStore {
  let cached: CaptainSettings = { ...DEFAULT_CAPTAIN_SETTINGS };
  const enqueue = createSerializedQueue();

  const readFromKv = async (): Promise<CaptainSettings> => {
    try {
      const next = decodeCaptainSettings(await bb.storage.kv.get(CAPTAIN_SETTINGS_KV_KEY));
      cached = next;
      return next;
    } catch (error) {
      bb.log?.warn?.(`could not read ${CAPTAIN_SETTINGS_KV_KEY}: ${String(error)}`);
      return cached;
    }
  };

  const prime = (): Promise<CaptainSettings> => enqueue(readFromKv);
  void prime();

  return {
    get: () => enqueue(readFromKv),
    set: (next) => {
      const validated = decodeCaptainSettings(next);
      return enqueue(async () => {
        await bb.storage.kv.set(CAPTAIN_SETTINGS_KV_KEY, validated);
        cached = validated;
        return validated;
      });
    },
    patch: (partial) =>
      enqueue(async () => {
        const current = await readFromKv();
        const merged = decodeCaptainSettings({ ...current, ...partial });
        await bb.storage.kv.set(CAPTAIN_SETTINGS_KV_KEY, merged);
        cached = merged;
        return merged;
      }),
    current: () => cached,
    prime,
  };
}
