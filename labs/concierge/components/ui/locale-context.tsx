import { createContext, type ReactNode, useContext, useMemo } from "react";
import {
  createTranslator,
  type MessageKey,
  resolveLocale,
} from "../../lib/domain/i18n.ts";
import type {
  LocaleSetting,
  ResolvedLocale,
} from "../../lib/schemas/concierge.ts";

interface LocaleContextValue {
  readonly setting: LocaleSetting;
  readonly locale: ResolvedLocale;
  readonly t: (key: MessageKey) => string;
}

const LocaleContext = createContext<LocaleContextValue>({
  setting: "auto",
  locale: "zh",
  t: createTranslator("zh"),
});

export function ConciergeLocaleProvider({
  setting,
  children,
}: {
  setting: LocaleSetting;
  children: ReactNode;
}) {
  const navLang =
    typeof navigator !== "undefined" ? navigator.language : "zh";
  const value = useMemo<LocaleContextValue>(() => {
    const locale = resolveLocale(setting, navLang);
    return {
      setting,
      locale,
      t: createTranslator(locale),
    };
  }, [setting, navLang]);

  return (
    <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
  );
}

export function useConciergeLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}
