import { GUIDE_CATEGORIES, type GuideCategoryId } from "./catalog.ts";

export type GuideTabId = "favorites" | "all" | GuideCategoryId;

export interface GuidePrefs {
  lastTab: GuideTabId;
  favorites: string[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const VALID_CATEGORY_IDS: ReadonlySet<string> = new Set(
  GUIDE_CATEGORIES.map((c) => c.id),
);

export const DEFAULT_GUIDE_PREFS: GuidePrefs = {
  lastTab: "favorites",
  favorites: [],
};

export function getPrefsStorageKey(pluginId: string): string {
  const safeId = pluginId.trim() || "poteto-guide";
  return `bb-plugin:${safeId}:prefs:v1`;
}

export function isValidGuideTab(value: unknown): value is GuideTabId {
  return (
    value === "favorites" ||
    value === "all" ||
    (typeof value === "string" && VALID_CATEGORY_IDS.has(value))
  );
}

export function sanitizeFavorites(
  raw: unknown,
  validSkillIds: ReadonlySet<string>,
): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const next: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    if (!validSkillIds.has(item) || seen.has(item)) continue;
    seen.add(item);
    next.push(item);
  }
  return next;
}

export function loadGuidePrefs(
  storage: StorageLike | null,
  storageKey: string,
  validSkillIds: ReadonlySet<string>,
): GuidePrefs {
  if (!storage) return { lastTab: "favorites", favorites: [] };
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return { lastTab: "favorites", favorites: [] };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return { lastTab: "favorites", favorites: [] };
    }
    const record = parsed as Record<string, unknown>;
    return {
      lastTab: isValidGuideTab(record.lastTab) ? record.lastTab : "favorites",
      favorites: sanitizeFavorites(record.favorites, validSkillIds),
    };
  } catch {
    return { lastTab: "favorites", favorites: [] };
  }
}

export function saveGuidePrefs(
  storage: StorageLike | null,
  storageKey: string,
  prefs: GuidePrefs,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(storageKey, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

export function toggleFavoriteId(
  favorites: readonly string[],
  skillId: string,
): { next: string[]; added: boolean } {
  if (favorites.includes(skillId)) {
    return {
      next: favorites.filter((id) => id !== skillId),
      added: false,
    };
  }
  return {
    next: [...favorites, skillId],
    added: true,
  };
}
