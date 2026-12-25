import {
  createContext,
  createElement,
  useContext,
  useMemo,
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
  const dict = STEWARD_MESSAGES[locale];
  return (key, vars) => formatStewardMessage(dict[key], vars);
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

export function StewardLocaleProvider({
  setting = "auto",
  navigatorLang,
  children,
}: {
  readonly setting?: StewardLocale;
  readonly navigatorLang?: string;
  readonly children: ReactNode;
}) {
  const navLang = navigatorLang ?? detectNavigatorLanguage();
  const value = useMemo<StewardI18nValue>(
    () => buildI18nValue(setting, navLang),
    [setting, navLang],
  );
  return createElement(StewardI18nContext.Provider, { value }, children);
}

export function useStewardI18n(): StewardI18nValue {
  const context = useContext(StewardI18nContext);
  const fallback = useMemo<StewardI18nValue>(
    () => buildI18nValue("auto", detectNavigatorLanguage()),
    [],
  );
  return context ?? fallback;
}
