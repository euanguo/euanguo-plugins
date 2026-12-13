import type { AgentActivitySnapshot } from "../domain/agent-state.ts";
import { scanAndSanitizeT3Css } from "../domain/css-sanitizer.ts";
import {
  resolveActivePack,
  type AtmosphereConfig,
} from "../domain/pack-schema.ts";
import { cssColorToHex } from "../domain/t3-adapter.ts";
import {
  ATMOSPHERE_ROOT_VAR_NAMES,
  compileAtmosphereVeilCss,
  computeAtmosphereRootVars,
} from "../domain/veil-css.ts";
import {
  createComposerParticleRenderer,
  type ComposerParticleRenderer,
} from "./composer-particles.ts";
import {
  createWebglBackdrop,
  type BackdropThemeSnapshot,
  type WebglBackdropController,
} from "./webgl-backdrop.ts";

const VEIL_STYLE_ID = "bb-atmosphere-veil";
const PACK_CSS_STYLE_ID = "bb-atmosphere-pack-css";
const BACKDROP_ATTR = "data-atmosphere-backdrop";
const FALLBACK_GRADIENT =
  "radial-gradient(70% 55% at 50% 15%, color-mix(in oklab, var(--primary) 24%, transparent), transparent 72%)";

function hexToUnitRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    Number.parseInt(clean.slice(0, 2), 16) / 255,
    Number.parseInt(clean.slice(2, 4), 16) / 255,
    Number.parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function parseCssColorToUnitRgb(
  raw: string,
  fallbackHex: string,
): [number, number, number] {
  // Uses culori/fn (`cssColorToHex`) so Tailwind v4 oklch/oklab/hsl/#rgb tokens resolve faithfully.
  const hex = cssColorToHex(raw, fallbackHex);
  return hexToUnitRgb(hex);
}

export function readLiveHostTheme(): BackdropThemeSnapshot {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return {
      canvas: [0.09, 0.09, 0.1],
      accent: [0.2, 0.61, 1.0],
      ink: [0.95, 0.95, 0.96],
      dark: true,
    };
  }
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const dark = root.classList.contains("dark");
  const canvas = parseCssColorToUnitRgb(
    styles.getPropertyValue("--canvas") || styles.getPropertyValue("--background"),
    dark ? "#181818" : "#f6f6f6",
  );
  const accent = parseCssColorToUnitRgb(
    styles.getPropertyValue("--primary"),
    dark ? "#339cff" : "#2c67c5",
  );
  const ink = parseCssColorToUnitRgb(
    styles.getPropertyValue("--ink") || styles.getPropertyValue("--foreground"),
    dark ? "#f5f5f7" : "#1a1c1f",
  );
  return { canvas, accent, ink, dark };
}

/**
 * Runtime CSSOM defense-in-depth strip: parses CSS with browser `CSSStyleSheet`
 * when available and drops any rule or declaration that resolves to a remote fetch.
 */
function sanitizeCssAtRuntime(rawCss: string): string {
  const domainCheck = scanAndSanitizeT3Css(rawCss);
  if (!domainCheck.ok) return "";
  if (typeof CSSStyleSheet === "undefined") return rawCss;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rawCss);
    const safeRules: string[] = [];
    for (let i = 0; i < sheet.cssRules.length; i += 1) {
      const ruleText = sheet.cssRules[i]!.cssText;
      if (scanAndSanitizeT3Css(ruleText).ok) {
        safeRules.push(ruleText);
      }
    }
    return safeRules.join("\n");
  } catch {
    return rawCss;
  }
}

export interface DomCompositor {
  sync(config: AtmosphereConfig): void;
  setAgentSnapshot(snapshot: AgentActivitySnapshot): void;
  tick(dtSeconds: number, elapsedSeconds: number): void;
  isWebglActive(): boolean;
  isComposerActive(): boolean;
  dispose(): void;
}

export function createDomCompositor(options?: {
  onWebglActiveChange?: (active: boolean) => void;
  onComposerActiveChange?: (active: boolean) => void;
}): DomCompositor {
  let backdropEl: HTMLDivElement | null = null;
  let veilStyle: HTMLStyleElement | null = null;
  let packCssStyle: HTMLStyleElement | null = null;
  let webgl: WebglBackdropController | null = null;
  const composerParticles: ComposerParticleRenderer = createComposerParticleRenderer({
    onActiveChange: options?.onComposerActiveChange,
  });
  let currentTheme: BackdropThemeSnapshot = readLiveHostTheme();
  let currentAgent: AgentActivitySnapshot = {
    state: "idle",
    workingCount: 0,
    waitingCount: 0,
    errorCount: 0,
  };
  let disposed = false;

  function ensureStyle(id: string): HTMLStyleElement {
    let el = document.getElementById(id) as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement("style");
      el.id = id;
      document.head.appendChild(el);
    }
    return el;
  }

  function removeStyle(el: HTMLStyleElement | null): null {
    el?.remove();
    return null;
  }

  function clearRootVars(): void {
    if (typeof document === "undefined") return;
    const rootStyle = document.documentElement.style;
    for (const name of ATMOSPHERE_ROOT_VAR_NAMES) {
      rootStyle.removeProperty(name);
    }
  }

  function applyRootVars(vars: Record<string, string>): void {
    if (typeof document === "undefined") return;
    const rootStyle = document.documentElement.style;
    for (const name of ATMOSPHERE_ROOT_VAR_NAMES) {
      const next = vars[name] ?? "";
      const prev =
        typeof rootStyle.getPropertyValue === "function"
          ? rootStyle.getPropertyValue(name).trim()
          : "";
      if (next === prev) continue;
      if (next) rootStyle.setProperty(name, next);
      else rootStyle.removeProperty(name);
    }
  }

  function applyFallbackGradient(): void {
    if (backdropEl) {
      backdropEl.style.background = FALLBACK_GRADIENT;
    }
    options?.onWebglActiveChange?.(false);
  }

  function teardownWebgl(): void {
    if (webgl) {
      webgl.dispose();
      webgl = null;
      options?.onWebglActiveChange?.(false);
    }
  }

  function teardownBackdrop(): void {
    teardownWebgl();
    backdropEl?.remove();
    backdropEl = null;
  }

  return {
    sync(config) {
      if (disposed || typeof document === "undefined") return;
      currentTheme = readLiveHostTheme();
      const pack = resolveActivePack(config);
      const yielded = new Set(config.yieldedSlots);

      applyRootVars(computeAtmosphereRootVars(config, pack));

      const veilCss = compileAtmosphereVeilCss(config, pack);
      if (veilCss) {
        veilStyle = ensureStyle(VEIL_STYLE_ID);
        if (veilStyle.textContent !== veilCss) veilStyle.textContent = veilCss;
      } else {
        veilStyle = removeStyle(veilStyle);
      }

      const rawPackCss = !config.muted
        ? [pack.tokens?.translatedCss?.trim(), pack.extraCss?.trim()].filter(Boolean).join("\n")
        : "";
      const safePackCss = rawPackCss ? sanitizeCssAtRuntime(rawPackCss) : "";
      if (safePackCss) {
        packCssStyle = ensureStyle(PACK_CSS_STYLE_ID);
        if (packCssStyle.textContent !== safePackCss) {
          packCssStyle.textContent = safePackCss;
        }
      } else {
        packCssStyle = removeStyle(packCssStyle);
      }

      composerParticles.sync(config, currentTheme);

      const wantBackdrop =
        !config.muted && pack.layers.backdrop.kind !== "none" && !yielded.has("backdrop");
      if (!wantBackdrop) {
        teardownBackdrop();
        return;
      }

      if (!backdropEl || !backdropEl.isConnected) {
        backdropEl = document.createElement("div");
        backdropEl.setAttribute(BACKDROP_ATTR, "true");
        backdropEl.setAttribute("aria-hidden", "true");
        document.body.prepend(backdropEl);
      }

      if (pack.layers.backdrop.kind === "shader") {
        backdropEl.style.opacity = String(pack.layers.backdrop.intensity);
        if (!webgl) {
          webgl = createWebglBackdrop(backdropEl, {
            onContextLost: applyFallbackGradient,
            onContextRestored: () => {
              if (backdropEl) backdropEl.style.background = "";
              options?.onWebglActiveChange?.(true);
            },
            onQuarantine: applyFallbackGradient,
          });
        }
        if (!webgl) {
          applyFallbackGradient();
          return;
        }
        const compiled = webgl.setShader(pack, currentTheme);
        if (!compiled.ok) {
          teardownWebgl();
          applyFallbackGradient();
        } else {
          backdropEl.style.background = "";
          options?.onWebglActiveChange?.(true);
        }
      } else {
        teardownWebgl();
        backdropEl.style.opacity = "";
        backdropEl.style.background = "";
      }
    },
    setAgentSnapshot(snapshot) {
      currentAgent = snapshot;
    },
    tick(dtSeconds, elapsedSeconds) {
      if (disposed) return;
      if (webgl && webgl.isActive()) {
        webgl.render(elapsedSeconds, currentTheme, {
          streaming: currentAgent.state === "streaming" ? 1 : 0,
          waiting: currentAgent.state === "waiting" ? 1 : 0,
          error: currentAgent.state === "error" ? 1 : 0,
          activity: Math.min(1, (currentAgent.workingCount + currentAgent.waitingCount) / 3),
        });
      }
      if (composerParticles.isActive()) {
        composerParticles.tick(dtSeconds, elapsedSeconds);
      }
    },
    isWebglActive() {
      return Boolean(webgl?.isActive());
    },
    isComposerActive() {
      return composerParticles.isActive();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      composerParticles.dispose();
      teardownBackdrop();
      veilStyle = removeStyle(veilStyle);
      packCssStyle = removeStyle(packCssStyle);
      clearRootVars();
    },
  };
}
