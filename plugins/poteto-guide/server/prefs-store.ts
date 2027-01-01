import {
  DEFAULT_GUIDE_PREFS,
  isValidGuideTab,
  sanitizeFavorites,
  type GuidePrefs,
} from "../lib/prefs.ts";

export interface KvStoreLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

export const PREFS_STORAGE_ID = "guide-prefs-v1";

function sanitizePrefsRecord(
  raw: unknown,
  validSkillIds: ReadonlySet<string>,
): GuidePrefs {
  if (typeof raw !== "object" || raw === null) {
    return { ...DEFAULT_GUIDE_PREFS, favorites: [] };
  }
  const record = raw as Record<string, unknown>;
  return {
    lastTab: isValidGuideTab(record.lastTab) ? record.lastTab : "favorites",
    favorites: sanitizeFavorites(record.favorites, validSkillIds),
  };
}

export function createPrefsStore(options: {
  kv: KvStoreLike;
  validSkillIds: ReadonlySet<string>;
}) {
  const { kv, validSkillIds } = options;

  return {
    async get(): Promise<{ prefs: GuidePrefs; hasSaved: boolean }> {
      const raw = await kv.get<unknown>(PREFS_STORAGE_ID);
      if (raw === undefined || raw === null) {
        return {
          prefs: { lastTab: "favorites", favorites: [] },
          hasSaved: false,
        };
      }
      return {
        prefs: sanitizePrefsRecord(raw, validSkillIds),
        hasSaved: true,
      };
    },

    async set(input: GuidePrefs): Promise<GuidePrefs> {
      const sanitized = sanitizePrefsRecord(input, validSkillIds);
      await kv.set(PREFS_STORAGE_ID, sanitized);
      return sanitized;
    },
  };
}
