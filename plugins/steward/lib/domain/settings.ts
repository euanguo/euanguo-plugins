import type { StewardLocale, StewardSettings } from "./types.ts";

const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseHhMm(value: string): number | null {
  const match = HH_MM_RE.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour * 60 + minute;
}

export function isValidQuietHoursTime(value: string): boolean {
  return parseHhMm(value) !== null;
}

export function isQuietHoursNow(
  settings: Pick<StewardSettings, "quietHoursStart" | "quietHoursEnd">,
  nowMs: number = Date.now(),
): boolean {
  const startRaw = settings.quietHoursStart;
  const endRaw = settings.quietHoursEnd;
  if (!startRaw || !endRaw) return false;
  const start = parseHhMm(startRaw);
  const end = parseHhMm(endRaw);
  if (start === null || end === null || start === end) return false;
  const date = new Date(nowMs);
  const current = date.getHours() * 60 + date.getMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight window, e.g. 23:00 -> 07:00.
  return current >= start || current < end;
}

export function detectLocaleFromText(text: string): "zh" | "en" | null {
  if (/[\u3400-\u9fff]/.test(text)) return "zh";
  if (/[A-Za-z]/.test(text)) return "en";
  return null;
}

export function resolveEffectiveLocale(
  locale: StewardLocale,
  hintText?: string,
): "zh" | "en" {
  if (locale === "zh" || locale === "en") return locale;
  const detected = hintText ? detectLocaleFromText(hintText) : null;
  return detected ?? "zh";
}
