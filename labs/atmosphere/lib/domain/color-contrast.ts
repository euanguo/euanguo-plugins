import {
  formatHex,
  modeHsl,
  modeLab,
  modeLch,
  modeLrgb,
  modeOklab,
  modeOklch,
  modeP3,
  modeRgb,
  parse,
  useMode,
  wcagContrast,
} from "culori/fn";
import { mixHexColors } from "./theme-compiler.ts";

useMode(modeRgb);
useMode(modeLrgb);
useMode(modeHsl);
useMode(modeOklch);
useMode(modeOklab);
useMode(modeLab);
useMode(modeLch);
useMode(modeP3);

export function slugifyPackId(raw: string): string {
  const slug = raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44);
  return slug || "imported-theme";
}

export function cssColorToHex(
  raw: string | undefined,
  fallback: string,
  compositeBgHex?: string,
): string {
  if (!raw) return fallback;
  const parsed = parse(raw.trim());
  if (!parsed) return fallback;
  const hex = formatHex(parsed);
  if (!hex) return fallback;
  const normalized = hex.toLowerCase();
  const alpha = typeof parsed.alpha === "number" ? parsed.alpha : 1;
  if (compositeBgHex && alpha < 0.999) {
    return mixHexColors(compositeBgHex, normalized, Math.max(0, Math.min(1, alpha)));
  }
  return normalized;
}

export function cssColorToOptionalHex(
  raw: string | undefined,
  compositeBgHex?: string,
): string | undefined {
  if (!raw) return undefined;
  const parsed = parse(raw.trim());
  if (!parsed) return undefined;
  const hex = formatHex(parsed);
  if (!hex) return undefined;
  const normalized = hex.toLowerCase();
  const alpha = typeof parsed.alpha === "number" ? parsed.alpha : 1;
  if (compositeBgHex && alpha < 0.999) {
    return mixHexColors(compositeBgHex, normalized, Math.max(0, Math.min(1, alpha)));
  }
  return normalized;
}

export function ensureWcagAaForeground(
  fgHex: string,
  bgHex: string,
  preferLight: boolean,
  targetRatio = 4.5,
): { color: string; adjusted: boolean } {
  if (wcagContrast(fgHex, bgHex) >= targetRatio) {
    return { color: fgHex, adjusted: false };
  }
  const whiteContrast = wcagContrast("#ffffff", bgHex);
  const darkContrast = wcagContrast("#0d0d0d", bgHex);
  const preferred = preferLight ? "#ffffff" : "#0d0d0d";
  const preferredRatio = preferLight ? whiteContrast : darkContrast;
  if (preferredRatio >= targetRatio) {
    return { color: preferred, adjusted: true };
  }
  const best = whiteContrast >= darkContrast ? "#ffffff" : "#0d0d0d";
  return { color: best, adjusted: true };
}
