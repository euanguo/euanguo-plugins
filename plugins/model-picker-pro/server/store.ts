import {
  MAX_FAVORITES,
  MAX_RECENT_LIMIT,
  createDefaultConfig,
  modelComboKey,
  normalizeConfig,
  type FavoriteModel,
  type PickerProConfig,
  type RecentModel,
} from "../lib/types.ts";
import type { ConfigPatchInput } from "./contract.ts";

const CONFIG_KV_KEY = "mpp_config_v1";
const FAVORITES_KV_KEY = "mpp_favorites_v1";
const RECENT_KV_KEY = "mpp_recent_v1";
const SEEDED_KV_KEY = "mpp_recent_seeded_v1";

export interface KvStoreBackend {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

function trimText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function parseArrayPayload(value: unknown): unknown[] {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value : [];
}

export function sanitizeFavorites(value: unknown): FavoriteModel[] {
  const out: FavoriteModel[] = [];
  const seen = new Set<string>();
  for (const entry of parseArrayPayload(value)) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const providerId = trimText(record.providerId, 100);
    const model = trimText(record.model, 300);
    if (!providerId || !model) continue;
    const key = modelComboKey({ providerId, model });
    if (seen.has(key)) continue;
    seen.add(key);
    const reasoningLevel = trimText(record.reasoningLevel, 100);
    const serviceTier = trimText(record.serviceTier, 100);
    const addedAt =
      typeof record.addedAt === "number" && Number.isFinite(record.addedAt)
        ? Math.max(0, Math.trunc(record.addedAt))
        : Date.now();
    out.push({
      providerId,
      model,
      reasoningLevel,
      ...(serviceTier ? { serviceTier } : {}),
      addedAt,
    });
    if (out.length >= MAX_FAVORITES) break;
  }
  return out;
}

export function sanitizeRecentModels(
  value: unknown,
  limit = MAX_RECENT_LIMIT,
): RecentModel[] {
  const byKey = new Map<string, RecentModel>();
  for (const entry of parseArrayPayload(value)) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const providerId = trimText(record.providerId, 100);
    const model = trimText(record.model, 300);
    if (!providerId || !model) continue;
    const key = modelComboKey({ providerId, model });
    const reasoningLevel = trimText(record.reasoningLevel, 100);
    const serviceTier = trimText(record.serviceTier, 100);
    const lastUsedAt =
      typeof record.lastUsedAt === "number" && Number.isFinite(record.lastUsedAt)
        ? Math.max(0, Math.trunc(record.lastUsedAt))
        : Date.now();
    const useCount =
      typeof record.useCount === "number" && Number.isFinite(record.useCount)
        ? Math.max(1, Math.trunc(record.useCount))
        : 1;

    const existing = byKey.get(key);
    if (!existing || lastUsedAt > existing.lastUsedAt) {
      byKey.set(key, {
        providerId,
        model,
        reasoningLevel,
        ...(serviceTier ? { serviceTier } : {}),
        lastUsedAt,
        useCount: existing ? Math.max(existing.useCount, useCount) : useCount,
      });
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .slice(0, Math.max(1, limit));
}

export interface PersistedSnapshot {
  config: PickerProConfig;
  favorites: FavoriteModel[];
  recentModels: RecentModel[];
}

export class ModelPickerProStore {
  private readonly kv: KvStoreBackend;
  private queue: Promise<void> = Promise.resolve();

  constructor(kv: KvStoreBackend) {
    this.kv = kv;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async readConfig(): Promise<PickerProConfig> {
    const raw = await this.kv.get<unknown>(CONFIG_KV_KEY);
    return normalizeConfig(raw);
  }

  async readFavorites(): Promise<FavoriteModel[]> {
    return sanitizeFavorites(await this.kv.get<unknown>(FAVORITES_KV_KEY));
  }

  async readRecentModels(limit?: number): Promise<RecentModel[]> {
    const effectiveLimit =
      limit ?? (await this.readConfig()).maxRecentModels;
    return sanitizeRecentModels(
      await this.kv.get<unknown>(RECENT_KV_KEY),
      effectiveLimit,
    );
  }

  async getSnapshot(): Promise<PersistedSnapshot> {
    const [config, rawFavorites, rawRecent] = await Promise.all([
      this.readConfig(),
      this.kv.get<unknown>(FAVORITES_KV_KEY),
      this.kv.get<unknown>(RECENT_KV_KEY),
    ]);
    return {
      config,
      favorites: sanitizeFavorites(rawFavorites),
      recentModels: sanitizeRecentModels(rawRecent, config.maxRecentModels),
    };
  }

  async hasSeededRecent(): Promise<boolean> {
    return (await this.kv.get<unknown>(SEEDED_KV_KEY)) === true;
  }

  async markSeededRecent(): Promise<void> {
    await this.kv.set(SEEDED_KV_KEY, true);
  }

  saveConfig(patch: ConfigPatchInput, now = Date.now()): Promise<PersistedSnapshot> {
    return this.enqueue(async () => {
      const current = await this.getSnapshot();
      const nextConfig = normalizeConfig(
        {
          ...current.config,
          ...patch,
          updatedAt: now,
        },
        now,
      );
      const nextRecent = sanitizeRecentModels(
        current.recentModels,
        nextConfig.maxRecentModels,
      );
      await this.kv.set(CONFIG_KV_KEY, nextConfig);
      if (nextRecent.length !== current.recentModels.length) {
        await this.kv.set(RECENT_KV_KEY, nextRecent);
      }
      return {
        config: nextConfig,
        favorites: current.favorites,
        recentModels: nextRecent,
      };
    });
  }

  toggleFavorite(
    input: {
      providerId: string;
      model: string;
      reasoningLevel: string;
      serviceTier?: string;
    },
    now = Date.now(),
  ): Promise<PersistedSnapshot> {
    return this.enqueue(async () => {
      const current = await this.getSnapshot();
      const favorites = [...current.favorites];
      const idx = favorites.findIndex(
        (item) =>
          item.providerId === input.providerId && item.model === input.model,
      );
      if (idx >= 0) {
        favorites.splice(idx, 1);
      } else {
        favorites.push({
          providerId: input.providerId,
          model: input.model,
          reasoningLevel: input.reasoningLevel,
          ...(input.serviceTier ? { serviceTier: input.serviceTier } : {}),
          addedAt: Math.max(0, Math.trunc(now)),
        });
      }
      const clean = sanitizeFavorites(favorites);
      await this.kv.set(FAVORITES_KV_KEY, clean);
      return {
        ...current,
        favorites: clean,
      };
    });
  }

  removeFavorite(input: {
    providerId: string;
    model: string;
  }): Promise<PersistedSnapshot> {
    return this.enqueue(async () => {
      const current = await this.getSnapshot();
      const clean = current.favorites.filter(
        (item) =>
          item.providerId !== input.providerId || item.model !== input.model,
      );
      await this.kv.set(FAVORITES_KV_KEY, clean);
      return {
        ...current,
        favorites: clean,
      };
    });
  }

  clearFavorites(): Promise<PersistedSnapshot> {
    return this.enqueue(async () => {
      const current = await this.getSnapshot();
      await this.kv.set(FAVORITES_KV_KEY, []);
      return {
        ...current,
        favorites: [],
      };
    });
  }

  recordRecent(
    input: {
      providerId: string;
      model: string;
      reasoningLevel?: string;
      serviceTier?: string;
      usedAt?: number;
    },
    now = Date.now(),
  ): Promise<PersistedSnapshot> {
    return this.enqueue(async () => {
      const current = await this.getSnapshot();
      const providerId = trimText(input.providerId, 100);
      const model = trimText(input.model, 300);
      if (!providerId || !model) return current;

      const usedAt =
        typeof input.usedAt === "number" && Number.isFinite(input.usedAt)
          ? Math.max(0, Math.trunc(input.usedAt))
          : Math.max(0, Math.trunc(now));
      const reasoningLevel = trimText(input.reasoningLevel, 100);
      const serviceTier = trimText(input.serviceTier, 100);

      const list = [...current.recentModels];
      const idx = list.findIndex(
        (item) => item.providerId === providerId && item.model === model,
      );
      if (idx >= 0) {
        const existing = list[idx]!;
        const nextTimestamp = Math.max(existing.lastUsedAt, usedAt);
        const keepLatestMeta = usedAt >= existing.lastUsedAt;
        list[idx] = {
          providerId,
          model,
          reasoningLevel: keepLatestMeta
            ? reasoningLevel || existing.reasoningLevel
            : existing.reasoningLevel,
          ...(keepLatestMeta
            ? serviceTier
              ? { serviceTier }
              : existing.serviceTier
                ? { serviceTier: existing.serviceTier }
                : {}
            : existing.serviceTier
              ? { serviceTier: existing.serviceTier }
              : {}),
          lastUsedAt: nextTimestamp,
          useCount: existing.useCount + 1,
        };
      } else {
        list.push({
          providerId,
          model,
          reasoningLevel,
          ...(serviceTier ? { serviceTier } : {}),
          lastUsedAt: usedAt,
          useCount: 1,
        });
      }

      const clean = sanitizeRecentModels(list, current.config.maxRecentModels);
      await this.kv.set(RECENT_KV_KEY, clean);
      return {
        ...current,
        recentModels: clean,
      };
    });
  }

  seedRecentBatch(
    entries: readonly {
      providerId: string;
      model: string;
      reasoningLevel?: string;
      serviceTier?: string;
      usedAt: number;
    }[],
  ): Promise<PersistedSnapshot> {
    return this.enqueue(async () => {
      const current = await this.getSnapshot();
      const merged = new Map<string, RecentModel>();
      for (const item of current.recentModels) {
        merged.set(modelComboKey(item), item);
      }
      for (const entry of entries) {
        const providerId = trimText(entry.providerId, 100);
        const model = trimText(entry.model, 300);
        if (!providerId || !model) continue;
        const key = modelComboKey({ providerId, model });
        const existing = merged.get(key);
        const usedAt = Math.max(0, Math.trunc(entry.usedAt));
        const reasoningLevel = trimText(entry.reasoningLevel, 100);
        const serviceTier = trimText(entry.serviceTier, 100);
        if (!existing || usedAt > existing.lastUsedAt) {
          merged.set(key, {
            providerId,
            model,
            reasoningLevel: reasoningLevel || existing?.reasoningLevel || "",
            ...(serviceTier
              ? { serviceTier }
              : existing?.serviceTier
                ? { serviceTier: existing.serviceTier }
                : {}),
            lastUsedAt: usedAt,
            useCount: existing ? existing.useCount : 1,
          });
        }
      }
      const clean = sanitizeRecentModels(
        [...merged.values()],
        current.config.maxRecentModels,
      );
      await this.kv.set(RECENT_KV_KEY, clean);
      return {
        ...current,
        recentModels: clean,
      };
    });
  }

  removeRecent(input: {
    providerId: string;
    model: string;
  }): Promise<PersistedSnapshot> {
    return this.enqueue(async () => {
      const current = await this.getSnapshot();
      const clean = current.recentModels.filter(
        (item) =>
          item.providerId !== input.providerId || item.model !== input.model,
      );
      await this.kv.set(RECENT_KV_KEY, clean);
      return {
        ...current,
        recentModels: clean,
      };
    });
  }

  clearRecent(): Promise<PersistedSnapshot> {
    return this.enqueue(async () => {
      const current = await this.getSnapshot();
      await this.kv.set(RECENT_KV_KEY, []);
      return {
        ...current,
        recentModels: [],
      };
    });
  }

  resetAll(now = Date.now()): Promise<PersistedSnapshot> {
    return this.enqueue(async () => {
      const config = createDefaultConfig(now);
      await Promise.all([
        this.kv.set(CONFIG_KV_KEY, config),
        this.kv.set(FAVORITES_KV_KEY, []),
        this.kv.set(RECENT_KV_KEY, []),
      ]);
      return {
        config,
        favorites: [],
        recentModels: [],
      };
    });
  }
}
