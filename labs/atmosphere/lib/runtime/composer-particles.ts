import {
  resolveActivePack,
  type AtmosphereConfig,
  type CaretInteractionStrength,
  type ParticlePreset,
} from "../domain/pack-schema.ts";
import {
  applyCaretImpulse,
  createParticleSimState,
  stepParticleSim,
  type ParticleDensity,
  type ParticleSimState,
} from "../domain/particle-sim.ts";
import {
  renderComposerParticleFrame,
  type EdgeOverlayMode,
} from "./composer-particles-draw.ts";
import type { BackdropThemeSnapshot } from "./webgl-backdrop.ts";

const COMPOSER_CANVAS_ATTR = "data-atmosphere-composer-canvas";
const TOP_OVERHANG_PX = 96;
const COMPOSER_SELECTORS = [
  "[data-promptbox-shell]",
  "[data-promptbox]",
  "[data-follow-up-composer]",
] as const;

interface ActiveParticleConfig {
  readonly preset: ParticlePreset;
  readonly density: ParticleDensity;
  readonly surfaceAccumulation: boolean;
  readonly edgeOverlay: EdgeOverlayMode;
  readonly caretInteraction: CaretInteractionStrength;
}

export interface ComposerParticleRenderer {
  sync(config: AtmosphereConfig, theme: BackdropThemeSnapshot): void;
  tick(dtSeconds: number, elapsedSeconds: number): void;
  isActive(): boolean;
  dispose(): void;
}

function findComposerElement(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  for (const sel of COMPOSER_SELECTORS) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el) return el;
  }
  return null;
}

function readComposerCornerRadius(el: HTMLElement): number {
  if (typeof getComputedStyle !== "function") return 16;
  const raw = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius || "");
  return Number.isFinite(raw) && raw >= 0 ? Math.min(32, raw) : 16;
}

function readScrollFadeTarget(composerEl: HTMLElement): number {
  if (typeof document === "undefined") return 1;
  // Target BB's verified conversation viewport; never fall back to global Radix scrollports (sidebar).
  const scroller =
    composerEl.closest<HTMLElement>("[data-page-scroll-viewport]") ??
    document.querySelector<HTMLElement>("[data-page-scroll-viewport]") ??
    document.querySelector<HTMLElement>("[data-message-list]") ??
    composerEl.closest<HTMLElement>("[data-scroll-container]");
  if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 8) return 1;
  const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  return distFromBottom > 120 ? 0.22 : 1;
}

function estimateCaretLocalX(
  event: Event,
  composerEl: HTMLElement,
  width: number,
): number {
  const rect = composerEl.getBoundingClientRect();
  if (typeof window !== "undefined" && typeof window.getSelection === "function") {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      const clientRect = range.getClientRects?.()[0] ?? range.getBoundingClientRect?.();
      if (clientRect && (clientRect.width > 0 || clientRect.left > 0)) {
        const local = clientRect.left - rect.left;
        if (local >= 0 && local <= width) return local;
      }
    }
  }
  const target = event.target as HTMLTextAreaElement | HTMLInputElement | null;
  if (target && typeof target.selectionStart === "number" && typeof target.value === "string") {
    const before = target.value.slice(0, target.selectionStart);
    const lineCol = before.length - before.lastIndexOf("\n") - 1;
    return Math.max(18, Math.min(width - 18, 18 + lineCol * 8.2));
  }
  return width * 0.5;
}

export function createComposerParticleRenderer(options?: {
  onActiveChange?: (active: boolean) => void;
}): ComposerParticleRenderer {
  let activeCfg: ActiveParticleConfig | null = null;
  let currentTheme: BackdropThemeSnapshot = {
    canvas: [0.09, 0.09, 0.1],
    accent: [0.2, 0.61, 1],
    ink: [0.95, 0.95, 0.96],
    dark: true,
  };
  let composerEl: HTMLElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  let sim: ParticleSimState | null = null;
  let domObserver: MutationObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let anchorScheduled = false;
  let anchorRafId = 0;
  let lastRect = { left: -1, top: -1, width: 0, height: 0 };
  let scrollFade = 1;
  let active = false;
  let disposed = false;

  const setActive = (next: boolean) => {
    if (active === next) return;
    active = next;
    options?.onActiveChange?.(next);
  };

  // Drive impulse strictly from `input` (fires once per edit, never on modifiers/shortcuts, IME-safe).
  const onComposerInput = (event: Event) => {
    if (!sim || !activeCfg || !composerEl || activeCfg.caretInteraction === "off") return;
    if (
      typeof InputEvent !== "undefined" &&
      event instanceof InputEvent &&
      event.isComposing
    ) {
      return;
    }
    const caretX = estimateCaretLocalX(event, composerEl, sim.width);
    applyCaretImpulse(sim, caretX, activeCfg.caretInteraction);
  };

  function detachComposer(): void {
    if (composerEl) {
      composerEl.removeEventListener("input", onComposerInput);
    }
    resizeObserver?.disconnect();
    resizeObserver = null;
    composerEl = null;
    canvas?.remove();
    canvas = null;
    ctx = null;
    sim = null;
    lastRect = { left: -1, top: -1, width: 0, height: 0 };
    setActive(false);
  }

  function syncCanvasGeometry(): boolean {
    if (!composerEl || !activeCfg || !canvas) return false;
    const rect = composerEl.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 24) {
      canvas.style.display = "none";
      return false;
    }
    canvas.style.display = "block";
    const cssWidth = Math.round(rect.width);
    const cssHeight = Math.round(rect.height + TOP_OVERHANG_PX);
    const cssLeft = Math.round(rect.left);
    const cssTop = Math.round(rect.top - TOP_OVERHANG_PX);

    if (
      Math.abs(cssLeft - lastRect.left) >= 1 ||
      Math.abs(cssTop - lastRect.top) >= 1 ||
      Math.abs(cssWidth - lastRect.width) >= 1 ||
      Math.abs(cssHeight - lastRect.height) >= 1
    ) {
      const dpr = Math.min(2, (typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1);
      canvas.style.left = `${cssLeft}px`;
      canvas.style.top = `${cssTop}px`;
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      const targetW = Math.max(1, Math.round(cssWidth * dpr));
      const targetH = Math.max(1, Math.round(cssHeight * dpr));
      if (canvas.width !== targetW) canvas.width = targetW;
      if (canvas.height !== targetH) canvas.height = targetH;
      ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);

      const needReset =
        !sim ||
        sim.preset !== activeCfg.preset ||
        Math.abs(sim.width - cssWidth) > 8 ||
        Math.abs(sim.height - cssHeight) > 8;
      if (needReset) {
        sim = createParticleSimState({
          preset: activeCfg.preset,
          width: cssWidth,
          height: cssHeight,
          surfaceY: TOP_OVERHANG_PX,
          cornerRadius: readComposerCornerRadius(composerEl),
          density: activeCfg.density,
        });
      }
      lastRect = { left: cssLeft, top: cssTop, width: cssWidth, height: cssHeight };
    }
    return true;
  }

  function attachComposer(el: HTMLElement): void {
    detachComposer();
    if (!activeCfg || typeof document === "undefined") return;
    composerEl = el;
    canvas = document.createElement("canvas");
    canvas.setAttribute(COMPOSER_CANVAS_ATTR, "true");
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.position = "fixed";
    canvas.style.pointerEvents = "none";
    canvas.style.zIndex = "15";
    canvas.style.margin = "0";
    document.body.appendChild(canvas);
    ctx = canvas.getContext("2d");
    if (!ctx) {
      detachComposer();
      return;
    }
    composerEl.addEventListener("input", onComposerInput);
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        setActive(syncCanvasGeometry());
      });
      resizeObserver.observe(composerEl);
    }
    setActive(syncCanvasGeometry());
  }

  function ensureAnchored(): void {
    if (disposed || !activeCfg) return;
    if (composerEl && composerEl.isConnected) {
      setActive(syncCanvasGeometry());
      return;
    }
    const found = findComposerElement();
    if (found) attachComposer(found);
    else detachComposer();
  }

  function scheduleAnchorCheck(): void {
    if (disposed || !activeCfg || anchorScheduled) return;
    anchorScheduled = true;
    if (typeof requestAnimationFrame === "function") {
      anchorRafId = requestAnimationFrame(() => {
        anchorRafId = 0;
        anchorScheduled = false;
        if (!disposed && activeCfg && (!composerEl || !composerEl.isConnected)) {
          ensureAnchored();
        }
      });
    } else {
      queueMicrotask(() => {
        anchorScheduled = false;
        if (!disposed && activeCfg && (!composerEl || !composerEl.isConnected)) {
          ensureAnchored();
        }
      });
    }
  }

  function stopObservers(): void {
    if (anchorRafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(anchorRafId);
      anchorRafId = 0;
    }
    anchorScheduled = false;
    domObserver?.disconnect();
    domObserver = null;
  }

  return {
    sync(config, theme) {
      if (disposed || typeof document === "undefined") return;
      currentTheme = theme;
      const pack = resolveActivePack(config);
      const yielded = new Set(config.yieldedSlots);
      const reduced =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const coarseMobile =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(max-width: 767.98px), (pointer: coarse)").matches;

      const fx = pack.layers.composerFx;
      const shouldRun =
        !config.muted &&
        !yielded.has("composerFx") &&
        fx.kind === "particles" &&
        !reduced &&
        !(pack.motionPolicy.mobileDegrade && coarseMobile);

      if (!shouldRun) {
        activeCfg = null;
        stopObservers();
        detachComposer();
        return;
      }

      const prevPreset = activeCfg?.preset;
      const prevDensity = activeCfg?.density;
      activeCfg = {
        preset: fx.preset,
        density: fx.density,
        surfaceAccumulation: fx.surfaceAccumulation,
        edgeOverlay: fx.edgeOverlay,
        caretInteraction: fx.caretInteraction,
      };
      if (sim && (prevPreset !== fx.preset || prevDensity !== fx.density)) {
        sim = createParticleSimState({
          preset: fx.preset,
          width: sim.width,
          height: sim.height,
          surfaceY: sim.surfaceY,
          cornerRadius: sim.cornerRadius,
          density: fx.density,
        });
      }

      ensureAnchored();
      if (!domObserver && typeof MutationObserver !== "undefined" && document.body) {
        domObserver = new MutationObserver(() => {
          if (!composerEl || !composerEl.isConnected) scheduleAnchorCheck();
        });
        domObserver.observe(document.body, { childList: true, subtree: true });
      }
    },

    tick(dtSeconds, elapsedSeconds) {
      if (disposed || !activeCfg || !composerEl || !ctx || !canvas) return;
      if (!composerEl.isConnected) {
        ensureAnchored();
        return;
      }
      if (!syncCanvasGeometry() || !sim) {
        setActive(false);
        return;
      }

      const targetFade = readScrollFadeTarget(composerEl);
      scrollFade += (targetFade - scrollFade) * Math.min(1, dtSeconds * 8);

      stepParticleSim(sim, dtSeconds, elapsedSeconds, {
        surfaceAccumulation: activeCfg.surfaceAccumulation,
        caretInteraction: activeCfg.caretInteraction,
      });

      renderComposerParticleFrame(ctx, sim, {
        elapsedSeconds,
        edgeOverlay: activeCfg.edgeOverlay,
        surfaceAccumulation: activeCfg.surfaceAccumulation,
        theme: currentTheme,
        scrollFade,
      });
    },

    isActive() {
      return active;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      activeCfg = null;
      stopObservers();
      detachComposer();
    },
  };
}
