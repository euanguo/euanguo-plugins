import {
  LEGACY_MANAGED_CUSTOM_THEME_ID,
  MANAGED_CUSTOM_THEME_ID,
  MANAGED_THEME_MARKER_PREFIX,
  SKIN_LOCAL_STORAGE_KEY,
  SKIN_STYLE_ELEMENT_ID,
} from "./constants.ts";
import { createDefaultSkinConfig } from "./presets.ts";
import {
  compileThemeOverrideCss,
  computeThemeConfigHash,
  isStockSkinConfig,
} from "./theme-engine.ts";
import type { ChatgptSkinConfig, ThemeVariant } from "./types.ts";

type Listener = (config: ChatgptSkinConfig) => void;

const listeners = new Set<Listener>();
let currentConfig: ChatgptSkinConfig | null = null;

/**
 * Detect whether BB's currently active palette is ChatGPT Skin (either the
 * declarative plugin theme or its managed custom-theme projection). Uses BB's
 * own DOM markers (`data-bb-code-theme-*` and `#bb-app-theme`) so switching
 * back to Default / Nord / any other theme immediately unloads our runtime
 * override sheet with zero extra network calls.
 */
export function isChatgptThemeActive(): boolean {
  if (typeof document === "undefined") return false;
  const dataset = document.documentElement.dataset;
  const managedCodePrefix = `bb:${MANAGED_CUSTOM_THEME_ID}:`;
  const legacyManagedCodePrefix = `bb:${LEGACY_MANAGED_CUSTOM_THEME_ID}:`;
  if (
    dataset.bbCodeThemeDark?.startsWith("bb:plugin:chatgpt-skin:") ||
    dataset.bbCodeThemeLight?.startsWith("bb:plugin:chatgpt-skin:") ||
    dataset.bbCodeThemeDark?.startsWith(managedCodePrefix) ||
    dataset.bbCodeThemeLight?.startsWith(managedCodePrefix) ||
    dataset.bbCodeThemeDark?.startsWith(legacyManagedCodePrefix) ||
    dataset.bbCodeThemeLight?.startsWith(legacyManagedCodePrefix)
  ) {
    return true;
  }
  const baseStyle = document.getElementById("bb-app-theme");
  return Boolean(baseStyle?.textContent?.includes("bb-plugin-chatgpt-skin"));
}

/**
 * Return true when BB is currently rendering a managed custom theme directory
 * (`ChatGPT-Skin` or legacy `chatgpt-skin`) rather than the static plugin theme.
 */
export function isManagedThemeActiveInDom(): boolean {
  if (typeof document === "undefined") return false;
  const dataset = document.documentElement.dataset;
  const managedCodePrefix = `bb:${MANAGED_CUSTOM_THEME_ID}:`;
  const legacyManagedCodePrefix = `bb:${LEGACY_MANAGED_CUSTOM_THEME_ID}:`;
  if (
    dataset.bbCodeThemeDark?.startsWith(managedCodePrefix) ||
    dataset.bbCodeThemeLight?.startsWith(managedCodePrefix) ||
    dataset.bbCodeThemeDark?.startsWith(legacyManagedCodePrefix) ||
    dataset.bbCodeThemeLight?.startsWith(legacyManagedCodePrefix)
  ) {
    return true;
  }
  const baseStyle = document.getElementById("bb-app-theme");
  return Boolean(baseStyle?.textContent?.includes(MANAGED_THEME_MARKER_PREFIX));
}

/**
 * Return true when BB's native `#bb-app-theme` stylesheet already carries the
 * exact managed revision for `config` under the current managed theme ID
 * (meaning xterm, Mermaid, Monaco, and `@pierre/diffs` are all synchronized
 * and no duplicate runtime `<style>` tag is needed).
 */
export function isManagedThemeSyncedInDom(config: ChatgptSkinConfig): boolean {
  if (typeof document === "undefined") return false;
  const dataset = document.documentElement.dataset;
  const legacyManagedCodePrefix = `bb:${LEGACY_MANAGED_CUSTOM_THEME_ID}:`;
  if (
    dataset.bbCodeThemeDark?.startsWith(legacyManagedCodePrefix) ||
    dataset.bbCodeThemeLight?.startsWith(legacyManagedCodePrefix)
  ) {
    return false;
  }
  const baseStyle = document.getElementById("bb-app-theme");
  if (!baseStyle?.textContent) return false;
  const expectedMarkerPrefix = `${MANAGED_THEME_MARKER_PREFIX}${computeThemeConfigHash(config)}-`;
  return baseStyle.textContent.includes(expectedMarkerPrefix);
}

export interface HostThemeSyncState {
  inFlight: boolean;
  lastAttempt: { hash: string; at: number } | null;
}

export type HostThemeSyncDecision =
  | { action: "skip"; clearLastAttempt: boolean }
  | { action: "sync"; hash: string };

export const HOST_THEME_SYNC_RETRY_COOLDOWN_MS = 2500;

/**
 * Pure state-machine decision for `ThemeRuntimeOverlay` host sync.
 *
 * Clears `lastAttempt` whenever the DOM reaches the desired synced state (or
 * leaves ChatGPT Skin entirely) so switching `ChatGPT-Skin -> ChatGPT (plugin)`
 * immediately re-triggers upgrade instead of wedging on a stale attempt hash,
 * and allows recovery after transient RPC failures once the cooldown expires.
 */
export function decideHostThemeSync(params: {
  config: ChatgptSkinConfig;
  chatgptThemeActive: boolean;
  managedThemeActive: boolean;
  managedThemeSynced: boolean;
  state: HostThemeSyncState;
  now: number;
  retryCooldownMs?: number;
}): HostThemeSyncDecision {
  const {
    config,
    chatgptThemeActive,
    managedThemeActive,
    managedThemeSynced,
    state,
    now,
  } = params;
  const retryCooldownMs =
    params.retryCooldownMs ?? HOST_THEME_SYNC_RETRY_COOLDOWN_MS;

  if (!chatgptThemeActive) {
    return { action: "skip", clearLastAttempt: true };
  }

  const isStock = isStockSkinConfig(config);
  if (isStock && !managedThemeActive) {
    return { action: "skip", clearLastAttempt: true };
  }
  if (!isStock && managedThemeSynced) {
    return { action: "skip", clearLastAttempt: true };
  }

  if (state.inFlight) {
    return { action: "skip", clearLastAttempt: false };
  }

  const hash = computeThemeConfigHash(config);
  if (
    state.lastAttempt &&
    state.lastAttempt.hash === hash &&
    now - state.lastAttempt.at < retryCooldownMs
  ) {
    return { action: "skip", clearLastAttempt: false };
  }

  return { action: "sync", hash };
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

  if (!isChatgptThemeActive() || isManagedThemeSyncedInDom(config)) {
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
