import { normalizeConfig } from "./config.ts";
import { LOCAL_STORAGE_KEY, PLUGIN_ID, STYLE_ELEMENT_ID } from "./constants.ts";
import { composeCss } from "./css.ts";
import type { InlineMentionsConfig } from "./types.ts";

function getDocument(): Document | null {
  return typeof document === "undefined" ? null : document;
}

export function readCachedConfig(): InlineMentionsConfig {
  if (typeof localStorage === "undefined") return normalizeConfig(null);
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return normalizeConfig(null);
    return normalizeConfig(JSON.parse(raw));
  } catch {
    return normalizeConfig(null);
  }
}

export function writeCachedConfig(config: InlineMentionsConfig): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Restricted storage or full quota: server config still drives next load.
  }
}

function ensureStyleElement(doc: Document): HTMLStyleElement {
  const existing = doc.getElementById(STYLE_ELEMENT_ID);
  if (existing instanceof HTMLStyleElement) {
    if (doc.head && existing.parentNode !== doc.head) {
      doc.head.appendChild(existing);
    }
    return existing;
  }
  existing?.remove();
  const style = doc.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.setAttribute("data-plugin", PLUGIN_ID);
  doc.head?.appendChild(style);
  return style;
}

export function applyConfigToDom(config: InlineMentionsConfig): string {
  const doc = getDocument();
  if (!doc) return "";
  const css = composeCss(config);
  const existing = doc.getElementById(STYLE_ELEMENT_ID);

  if (css.length === 0) {
    existing?.remove();
    return "";
  }

  const style =
    existing instanceof HTMLStyleElement ? existing : ensureStyleElement(doc);
  if (style.textContent !== css) {
    style.textContent = css;
  }
  return css;
}

export function removeInjectedStyle(): void {
  getDocument()?.getElementById(STYLE_ELEMENT_ID)?.remove();
}
