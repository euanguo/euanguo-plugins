import {
  createContext,
  createElement,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { StewardLocale } from "../domain/types.ts";
import {
  en,
  enMessages,
  STEWARD_MESSAGES,
  zh,
  zhMessages,
  type StewardMessageKey,
} from "./messages.ts";

export type StewardResolvedLocale = "zh" | "en";
export type StewardTranslate = (
  key: StewardMessageKey,
  vars?: Readonly<Record<string, string | number>>,
) => string;

export interface StewardI18nValue {
  readonly setting: StewardLocale;
  readonly locale: StewardResolvedLocale;
  readonly t: StewardTranslate;
}

export { en, enMessages, STEWARD_MESSAGES, zh, zhMessages };
export type { StewardMessageKey };

// Module-level reactive locale preference shared by every BB React root
// (sidebar, nav panel page, page title/badge hooks, pending interaction, settings).
type StewardLocaleListener = () => void;

let localePreference: StewardLocale = "auto";
const localeListeners = new Set<StewardLocaleListener>();

function normalizeLocalePreference(
  pref: StewardLocale | string | null | undefined,
): StewardLocale {
  if (pref === "zh" || pref === "en" || pref === "auto") return pref;
  if (typeof pref === "string") {
    const lower = pref.trim().toLowerCase();
    if (lower === "zh" || lower.startsWith("zh-")) return "zh";
    if (lower === "en" || lower.startsWith("en-")) return "en";
  }
  return "auto";
}

export function getStewardLocalePreference(): StewardLocale {
  return localePreference;
}

export function setStewardLocalePreference(
  pref: StewardLocale | string | null | undefined,
): void {
  const next = normalizeLocalePreference(pref);
  if (next === localePreference) return;
  localePreference = next;
  for (const listener of Array.from(localeListeners)) {
    listener();
  }
}

export function resetStewardLocalePreference(): void {
  setStewardLocalePreference("auto");
}

export function subscribeStewardLocale(
  listener: StewardLocaleListener,
): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}

export function detectNavigatorLanguage(): string {
  if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
    return navigator.language;
  }
  return "zh";
}

/**
 * Resolve a Steward locale setting (or an explicit BCP-47 tag like `zh-CN` /
 * `en-US`) into a concrete `zh` or `en` UI locale.
 */
export function resolveLocale(
  setting: StewardLocale | string | null | undefined = "auto",
  navigatorLang?: string,
): StewardResolvedLocale {
  const raw = typeof setting === "string" ? setting.trim().toLowerCase() : "";
  if (raw === "zh" || raw.startsWith("zh-")) return "zh";
  if (raw === "en" || raw.startsWith("en-")) return "en";

  const lang = (navigatorLang ?? "zh").trim().toLowerCase();
  return lang.startsWith("zh") ? "zh" : "en";
}

export function formatStewardMessage(
  template: string,
  vars?: Readonly<Record<string, string | number>>,
): string {
  if (!vars) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (Object.hasOwn(vars, name)) {
      const value = vars[name];
      return value === undefined ? match : String(value);
    }
    return match;
  });
}

export function createTranslator(locale: StewardResolvedLocale): StewardTranslate {
  const dict = STEWARD_MESSAGES[locale] ?? zhMessages;
  const fallback = zhMessages as Record<string, string>;
  return (key, vars) => {
    const table = dict as Record<string, string>;
    const template = table[key] ?? fallback[key] ?? String(key);
    return formatStewardMessage(template, vars);
  };
}

function buildI18nValue(
  setting: StewardLocale,
  navigatorLang: string,
): StewardI18nValue {
  const locale = resolveLocale(setting, navigatorLang);
  return {
    setting,
    locale,
    t: createTranslator(locale),
  };
}

const StewardI18nContext = createContext<StewardI18nValue | null>(null);

export function useStewardLocalePreference(): StewardLocale {
  return useSyncExternalStore(
    subscribeStewardLocale,
    getStewardLocalePreference,
    () => "auto",
  );
}

export function StewardLocaleProvider({
  setting = "auto",
  navigatorLang,
  children,
}: {
  readonly setting?: StewardLocale;
  readonly navigatorLang?: string;
  readonly children: ReactNode;
}) {
  const storedPreference = useStewardLocalePreference();
  const effectiveSetting = setting === "auto" ? storedPreference : setting;
  const navLang = navigatorLang ?? detectNavigatorLanguage();
  const value = useMemo<StewardI18nValue>(
    () => buildI18nValue(effectiveSetting, navLang),
    [effectiveSetting, navLang],
  );
  return createElement(StewardI18nContext.Provider, { value }, children);
}

export function useStewardI18n(): StewardI18nValue {
  const context = useContext(StewardI18nContext);
  const storedPreference = useStewardLocalePreference();
  const navLang = detectNavigatorLanguage();
  const storeValue = useMemo<StewardI18nValue>(
    () => buildI18nValue(storedPreference, navLang),
    [storedPreference, navLang],
  );
  return context ?? storeValue;
}
