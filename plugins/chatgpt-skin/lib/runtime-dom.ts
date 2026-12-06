import {
  SKIN_LOCAL_STORAGE_KEY,
  SKIN_STYLE_ELEMENT_ID,
} from "./constants.ts";
import { createDefaultSkinConfig } from "./presets.ts";
import { compileThemeOverrideCss } from "./theme-engine.ts";
import type { ChatgptSkinConfig, ThemeVariant } from "./types.ts";

type Listener = (config: ChatgptSkinConfig) => void;

const listeners = new Set<Listener>();
let currentConfig: ChatgptSkinConfig | null = null;

/**
 * Detect whether BB's currently active palette is `plugin:chatgpt-skin:chatgpt`.
 * Uses BB's own DOM markers (`data-bb-code-theme-dark` and `#bb-app-theme`) so
 * switching back to Default / Nord / any other theme immediately unloads our
 * runtime override sheet with zero extra network calls.
 */
export function isChatgptThemeActive(): boolean {
  if (typeof document === "undefined") return false;
  const dataset = document.documentElement.dataset;
  if (
    dataset.bbCodeThemeDark?.startsWith("bb:plugin:chatgpt-skin:") ||
    dataset.bbCodeThemeLight?.startsWith("bb:plugin:chatgpt-skin:")
  ) {
    return true;
  }
  const baseStyle = document.getElementById("bb-app-theme");
  return Boolean(baseStyle?.textContent?.includes("bb-plugin-chatgpt-skin"));
}

export function detectDocumentVariant(): ThemeVariant {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function readCachedSkinConfig(): ChatgptSkinConfig {
  if (currentConfig) return currentConfig;
  if (typeof window === "undefined") return createDefaultSkinConfig();
  try {
    const raw = window.localStorage.getItem(SKIN_LOCAL_STORAGE_KEY);
    if (!raw) return createDefaultSkinConfig();
    const parsed = JSON.parse(raw) as Partial<ChatgptSkinConfig>;
    if (
      parsed &&
      parsed.version === 1 &&
      parsed.light &&
      parsed.dark &&
      Array.isArray(parsed.customThemes)
    ) {
      currentConfig = parsed as ChatgptSkinConfig;
      return currentConfig;
    }
  } catch {
    // Ignore storage read errors in restricted contexts.
  }
  return createDefaultSkinConfig();
}

export function writeCachedSkinConfig(config: ChatgptSkinConfig): void {
  currentConfig = config;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SKIN_LOCAL_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // Ignore quota / storage errors.
    }
  }
}

export function getLocalSkinConfig(): ChatgptSkinConfig {
  return currentConfig ?? readCachedSkinConfig();
}

export function subscribeLocalSkinConfig(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishLocalSkinConfig(
  config: ChatgptSkinConfig,
  options?: { persistCache?: boolean },
): void {
  currentConfig = config;
  if (options?.persistCache !== false) {
    writeCachedSkinConfig(config);
  }
  applySkinConfigToDom(config);
  for (const listener of listeners) {
    listener(config);
  }
}

/**
 * Sync `<style id="bb-chatgpt-skin-overrides">` in `document.head`, placed
 * directly after `#bb-app-theme` (or at the end of `<head>`) so overrides win
 * over base `themes/chatgpt.css` while never affecting non-ChatGPT themes.
 */
export function applySkinConfigToDom(config: ChatgptSkinConfig): void {
  if (typeof document === "undefined") return;
  const existing = document.getElementById(SKIN_STYLE_ELEMENT_ID);

  if (!isChatgptThemeActive()) {
    if (existing) existing.remove();
    return;
  }

  const css = compileThemeOverrideCss(config);
  if (!css) {
    if (existing) existing.remove();
    return;
  }

  let styleEl: HTMLStyleElement;
  if (existing instanceof HTMLStyleElement) {
    styleEl = existing;
  } else {
    existing?.remove();
    styleEl = document.createElement("style");
    styleEl.id = SKIN_STYLE_ELEMENT_ID;
  }

  if (styleEl.textContent !== css) {
    styleEl.textContent = css;
  }

  const baseThemeEl = document.getElementById("bb-app-theme");
  if (baseThemeEl?.parentNode === document.head) {
    if (baseThemeEl.nextSibling !== styleEl) {
      document.head.insertBefore(styleEl, baseThemeEl.nextSibling);
    }
  } else if (styleEl.parentNode !== document.head) {
    document.head.appendChild(styleEl);
  }
}
