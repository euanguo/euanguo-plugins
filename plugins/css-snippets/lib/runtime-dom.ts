import { LOCAL_STORAGE_KEY, STYLE_ELEMENT_ID } from "./constants.ts";
import {
  composeSnapshotCss,
  normalizeSnapshot,
} from "./snippets.ts";
import type {
  CssSnippetsConfig,
  CssSnippetsSnapshot,
  CssValidation,
} from "./types.ts";

/**
 * Browser-side injection. One <style> element, updated in place: re-creating it
 * on every keystroke would re-run every rule and cause a visible flash.
 */

function getDocument(): Document | null {
  return typeof document === "undefined" ? null : document;
}

export function readCachedSnapshot(): CssSnippetsSnapshot {
  if (typeof localStorage === "undefined") return normalizeSnapshot(null);
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return normalizeSnapshot(null);
    return normalizeSnapshot(JSON.parse(raw));
  } catch {
    return normalizeSnapshot(null);
  }
}

export function writeCachedSnapshot(snapshot: CssSnippetsSnapshot): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Private mode or a full quota: the server copy still drives the next load.
  }
}

export function readCachedConfig(): CssSnippetsConfig {
  return readCachedSnapshot().config;
}

export function writeCachedConfig(config: CssSnippetsConfig): void {
  const cached = readCachedSnapshot();
  writeCachedSnapshot({ ...cached, config });
}

function ensureStyleElement(doc: Document): HTMLStyleElement {
  const existing = doc.getElementById(STYLE_ELEMENT_ID);
  if (existing instanceof HTMLStyleElement) return existing;
  const style = doc.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.setAttribute("data-plugin", "css-snippets");
  doc.head.appendChild(style);
  return style;
}

/** Applies the snapshot (external sources + local snippets) to the DOM. Returns live CSS. */
export function applySnapshotToDom(snapshot: CssSnippetsSnapshot): string {
  const doc = getDocument();
  if (!doc) return "";
  const css = composeSnapshotCss(snapshot);
  const existing = doc.getElementById(STYLE_ELEMENT_ID);

  if (css.length === 0) {
    existing?.remove();
    return "";
  }

  const style = existing instanceof HTMLStyleElement ? existing : ensureStyleElement(doc);
  if (style.textContent !== css) style.textContent = css;
  return css;
}

export function applyConfigToDom(config: CssSnippetsConfig): string {
  const cached = readCachedSnapshot();
  return applySnapshotToDom({ ...cached, config });
}

export function removeInjectedStyle(): void {
  getDocument()?.getElementById(STYLE_ELEMENT_ID)?.remove();
}

/**
 * Browser-grade parse check on top of the structural one in `snippets.ts`.
 * `replaceSync` throws on rules the parser rejects outright; silently dropped
 * rules (an unknown property) are not errors and must not block a save.
 */
export function parseCssInBrowser(css: string): CssValidation {
  if (typeof CSSStyleSheet === "undefined") return { ok: true };
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
