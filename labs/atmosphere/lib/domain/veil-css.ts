import { isSafeBackdropDataUri } from "./css-sanitizer.ts";
import type { AtmosphereConfig, AtmospherePackV1 } from "./pack-schema.ts";

export const BUILTIN_SVG_SCENES: Record<string, string> = {
  evergreen:
    "data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%201200%20700%27%3E%3Cdefs%3E%3ClinearGradient%20id=%27g%27%20x1=%270%27%20y1=%270%27%20x2=%270%27%20y2=%271%27%3E%3Cstop%20offset=%270%27%20stop-color=%27%2310221c%27/%3E%3Cstop%20offset=%271%27%20stop-color=%27%2308120f%27/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect%20width=%271200%27%20height=%27700%27%20fill=%27url(%23g)%27/%3E%3Cpath%20d=%27M0%20540%20Q300%20460%20600%20520%20T1200%20490%20L1200%20700%20L0%20700%20Z%27%20fill=%27%23143429%27%20opacity=%27.65%27/%3E%3C/svg%3E",
  hanami:
    "data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%201200%20700%27%3E%3Cdefs%3E%3CradialGradient%20id=%27m%27%20cx=%2778%25%27%20cy=%2722%25%27%20r=%2745%25%27%3E%3Cstop%20offset=%270%27%20stop-color=%27%23f8d7e5%27%20stop-opacity=%27.38%27/%3E%3Cstop%20offset=%271%27%20stop-color=%27%231a1322%27%20stop-opacity=%270%27/%3E%3C/radialGradient%3E%3C/defs%3E%3Crect%20width=%271200%27%20height=%27700%27%20fill=%27%2317121e%27/%3E%3Crect%20width=%271200%27%20height=%27700%27%20fill=%27url(%23m)%27/%3E%3Ccircle%20cx=%27930%27%20cy=%27150%27%20r=%2756%27%20fill=%27%23fdebf2%27%20opacity=%27.28%27/%3E%3C/svg%3E",
  rainlight:
    "data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%201200%20700%27%3E%3Cdefs%3E%3ClinearGradient%20id=%27r%27%20x1=%270%27%20y1=%270%27%20x2=%271%27%20y2=%271%27%3E%3Cstop%20offset=%270%27%20stop-color=%27%230e1726%27/%3E%3Cstop%20offset=%271%27%20stop-color=%27%231b2c44%27/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect%20width=%271200%27%20height=%27700%27%20fill=%27url(%23r)%27/%3E%3C/svg%3E",
  laserdisc:
    "data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%201200%20700%27%3E%3Cdefs%3E%3ClinearGradient%20id=%27l%27%20x1=%270%27%20y1=%270%27%20x2=%270%27%20y2=%271%27%3E%3Cstop%20offset=%270%27%20stop-color=%27%23130f24%27/%3E%3Cstop%20offset=%271%27%20stop-color=%27%23291338%27/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect%20width=%271200%27%20height=%27700%27%20fill=%27url(%23l)%27/%3E%3C/svg%3E",
};

export const ATMOSPHERE_ROOT_VAR_NAMES = [
  "--atmo-frost-canvas",
  "--atmo-frost-sidebar",
  "--atmo-frost-composer",
  "--atmo-frost-popover",
  "--atmo-blur",
  "--atmo-composer-blur",
  "--atmo-rim-opacity",
] as const;

function clampPct(ratio: number): string {
  return `${Math.round(Math.max(0, Math.min(1, ratio)) * 1000) / 10}%`;
}

/**
 * Computes root CSS custom properties applied to `document.documentElement.style`
 * so slider drags update translucency/blur/rim without re-parsing `<style>`.
 */
export function computeAtmosphereRootVars(
  config: AtmosphereConfig,
  activePack: AtmospherePackV1,
): Record<string, string> {
  if (config.muted) return {};
  const yielded = new Set(config.yieldedSlots);
  const hasBackdrop = activePack.layers.backdrop.kind !== "none" && !yielded.has("backdrop");
  const f = activePack.layers.frost;
  const keepCanvas = hasBackdrop
    ? Math.max(0.58, Math.min(f.canvasOpacity, 1 - f.showThrough * 0.65))
    : f.canvasOpacity;
  const keepSidebar = hasBackdrop
    ? Math.max(0.58, Math.min(f.sidebarOpacity, 1 - f.showThrough * 0.72))
    : f.sidebarOpacity;

  return {
    "--atmo-frost-canvas": clampPct(keepCanvas),
    "--atmo-frost-sidebar": clampPct(keepSidebar),
    "--atmo-frost-composer": clampPct(f.composerOpacity),
    "--atmo-frost-popover": clampPct(f.popoverOpacity),
    "--atmo-blur": `${f.blurPx}px`,
    "--atmo-composer-blur": `${Math.max(2, Math.round(f.blurPx * 0.7))}px`,
    "--atmo-rim-opacity": clampPct(activePack.layers.frame.agentRim.opacity * 0.7),
  };
}

function compileStaticBackdropCss(pack: AtmospherePackV1): string {
  const b = pack.layers.backdrop;
  if (b.kind === "none" || b.kind === "shader") return "";

  if (b.kind === "gradient") {
    const stops = b.colors.join(", ");
    return `
[data-atmosphere-backdrop] {
  opacity: ${b.opacity};
  background: linear-gradient(${b.angleDeg}deg, ${stops});
  ${b.animate ? "background-size: 200% 200%; animation: atmo-gradient-shift 22s ease-in-out infinite;" : ""}
}
@keyframes atmo-gradient-shift {
  0%, 100% { background-position: 0% 50%; }
  50% { background-position: 100% 50%; }
}`;
  }
  if (b.kind === "image") {
    if (b.source !== "data-uri" || !isSafeBackdropDataUri(b.value, false)) return "";
    return `
[data-atmosphere-backdrop] {
  opacity: ${b.opacity};
  background-image: url("${b.value.trim()}");
  background-size: ${b.fit};
  background-position: center;
  background-repeat: no-repeat;
  ${b.blurPx > 0 ? `filter: blur(${b.blurPx}px); transform: scale(1.04);` : ""}
}`;
  }
  if (b.kind === "svg") {
    const uri =
      b.scene === "custom" && b.customSvgDataUri && isSafeBackdropDataUri(b.customSvgDataUri, true)
        ? b.customSvgDataUri.trim()
        : BUILTIN_SVG_SCENES[b.scene] ?? BUILTIN_SVG_SCENES.evergreen!;
    return `
[data-atmosphere-backdrop] {
  opacity: ${b.opacity};
  background-image: url("${uri}");
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
}`;
  }
  if (b.filter === "scanlines") {
    return `
[data-atmosphere-backdrop] {
  opacity: ${b.opacity};
  background-image: repeating-linear-gradient(
    to bottom,
    transparent 0px,
    transparent 2px,
    color-mix(in oklab, var(--foreground) 14%, transparent) 2px,
    color-mix(in oklab, var(--foreground) 14%, transparent) 4px
  );
}`;
  }
  if (b.filter === "halftone" || b.filter === "dither" || b.filter === "ascii") {
    return `
[data-atmosphere-backdrop] {
  opacity: ${b.opacity};
  background-image: radial-gradient(
    color-mix(in oklab, var(--foreground) 18%, transparent) 1px,
    transparent 1px
  );
  background-size: ${b.filter === "dither" ? "4px 4px" : "8px 8px"};
}`;
  }
  return `
[data-atmosphere-backdrop] {
  opacity: ${b.opacity};
  background: radial-gradient(75% 55% at 50% 10%, color-mix(in oklab, var(--primary) 26%, transparent), transparent 72%);
}`;
}

const FROSTED_SELECTORS = `body.bb-app-shell [data-sidebar="sidebar"],
body.bb-app-shell [data-radix-popper-content-wrapper] > *,
body.bb-app-shell [data-bb-portaled-overlay][role="dialog"],
body.bb-app-shell [role="menu"],
body.bb-app-shell [role="listbox"],
body.bb-app-shell .sticky.bottom-0:has([data-follow-up-composer])::before`;

function compileFrostVeilCss(pack: AtmospherePackV1): string {
  if (!pack.layers.frost.enabled) return "";
  return `
html.bb-app-shell-root { background-color: var(--canvas); }
:root[data-atmosphere-active="true"] body.bb-app-shell {
  background-color: transparent;
  --atmo-base-bg: var(--background);
  --atmo-base-sidebar: var(--sidebar);
  --atmo-base-card: var(--card);
  --atmo-base-popover: var(--popover);
}
:root[data-atmosphere-active="true"] body.bb-app-shell > #root,
:root[data-atmosphere-active="true"] body.bb-app-shell [data-testid="secondary-panel-shelf"] {
  --background: color-mix(in oklab, var(--atmo-base-bg) var(--atmo-frost-canvas, 88%), transparent);
  --sidebar: color-mix(in oklab, var(--atmo-base-sidebar) var(--atmo-frost-sidebar, 88%), transparent);
  --card: color-mix(in oklab, var(--atmo-base-card) var(--atmo-frost-composer, 90%), transparent);
  --popover: color-mix(in oklab, var(--atmo-base-popover) var(--atmo-frost-popover, 94%), transparent);
}
body.bb-app-shell > #root [data-framed] {
  background-color: var(--background);
}
/* Avoid triple-stacked --sidebar translucency (panel + sidebar + content = ~99.8% opaque):
   keep only [data-sidebar="sidebar"] as the single frosted glass surface on desktop. */
:root[data-atmosphere-active="true"] body.bb-app-shell [data-sidebar="panel"],
:root[data-atmosphere-active="true"] body.bb-app-shell [data-sidebar="content"] {
  background-color: transparent;
}
body.bb-app-shell [data-sidebar="sidebar"],
body.bb-app-shell [data-radix-popper-content-wrapper] > *,
body.bb-app-shell [data-bb-portaled-overlay][role="dialog"],
body.bb-app-shell [role="menu"],
body.bb-app-shell [role="listbox"] {
  -webkit-backdrop-filter: blur(var(--atmo-blur, 12px)) saturate(1.18);
  backdrop-filter: blur(var(--atmo-blur, 12px)) saturate(1.18);
}
body.bb-app-shell .sticky.bottom-0:has([data-follow-up-composer])::before {
  content: "";
  position: absolute;
  inset: -32px 0 0 0;
  z-index: -1;
  pointer-events: none;
  -webkit-backdrop-filter: blur(var(--atmo-composer-blur, 8px)) saturate(1.08);
  backdrop-filter: blur(var(--atmo-composer-blur, 8px)) saturate(1.08);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, rgba(0, 0, 0, 0.6) 45%, #000 82%);
  mask-image: linear-gradient(to bottom, transparent 0%, rgba(0, 0, 0, 0.6) 45%, #000 82%);
}`;
}

function compileFrameAndRimCss(pack: AtmospherePackV1): string {
  const { sheen, agentRim } = pack.layers.frame;
  const parts: string[] = [];

  if (sheen.enabled) {
    const strength = sheen.intensity === "vivid" ? "26%" : sheen.intensity === "balanced" ? "18%" : "11%";
    const dur = sheen.motion === "flowing" ? "10s" : sheen.motion === "slow" ? "20s" : "0s";
    parts.push(`
body.bb-app-shell [data-framed]::before,
body.bb-app-shell [data-testid="app-nav-rail"]::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  border-radius: inherit;
  background: linear-gradient(120deg, transparent 15%, color-mix(in oklab, var(--primary) ${strength}, transparent) 50%, transparent 85%);
  ${dur !== "0s" ? `background-size: 200% 200%; animation: atmo-sheen ${dur} ease-in-out infinite;` : ""}
}
@keyframes atmo-sheen {
  0%, 100% { background-position: 0% 50%; }
  50% { background-position: 100% 50%; }
}`);
  }

  if (agentRim.enabled && agentRim.opacity > 0 && agentRim.reactiveStates.length > 0) {
    const allowed = new Set(agentRim.reactiveStates);
    if (allowed.has("streaming")) {
      parts.push(`
:root[data-atmosphere-agent="streaming"] [data-promptbox-shell] {
  --atmo-rim-color: var(--primary);
  box-shadow: 0 0 0 1px color-mix(in oklab, var(--atmo-rim-color) var(--atmo-rim-opacity, 55%), transparent),
              0 0 18px -4px color-mix(in oklab, var(--atmo-rim-color) 38%, transparent);
  animation: atmo-rim-pulse 2.2s ease-in-out infinite;
}`);
    }
    if (allowed.has("waiting")) {
      parts.push(`
:root[data-atmosphere-agent="waiting"] [data-promptbox-shell] {
  --atmo-rim-color: var(--warning, #ffb84d);
  box-shadow: 0 0 0 1px color-mix(in oklab, var(--atmo-rim-color) var(--atmo-rim-opacity, 55%), transparent),
              0 0 16px -4px color-mix(in oklab, var(--atmo-rim-color) 35%, transparent);
  animation: atmo-rim-pulse 2.8s ease-in-out infinite;
}`);
    }
    if (allowed.has("error")) {
      parts.push(`
:root[data-atmosphere-agent="error"] [data-promptbox-shell] {
  box-shadow: 0 0 0 1.5px color-mix(in oklab, var(--destructive) var(--atmo-rim-opacity, 55%), transparent),
              0 0 16px -4px color-mix(in oklab, var(--destructive) 40%, transparent);
}`);
    }
    // Animate box-shadow only (never `filter`, which creates a CSS containing block for fixed descendants).
    parts.push(`
@keyframes atmo-rim-pulse {
  0%, 100% {
    box-shadow: 0 0 0 1px color-mix(in oklab, var(--atmo-rim-color, var(--primary)) var(--atmo-rim-opacity, 55%), transparent),
                0 0 14px -4px color-mix(in oklab, var(--atmo-rim-color, var(--primary)) 30%, transparent);
  }
  50% {
    box-shadow: 0 0 0 1.5px color-mix(in oklab, var(--atmo-rim-color, var(--primary)) var(--atmo-rim-opacity, 55%), transparent),
                0 0 22px -2px color-mix(in oklab, var(--atmo-rim-color, var(--primary)) 46%, transparent);
  }
}`);
  }

  return parts.join("\n");
}

export function compileAtmosphereVeilCss(
  config: AtmosphereConfig,
  activePack: AtmospherePackV1,
): string {
  if (config.muted) return "";

  const yielded = new Set(config.yieldedSlots);
  const backdropActive = activePack.layers.backdrop.kind !== "none" && !yielded.has("backdrop");
  const frostActive = activePack.layers.frost.enabled && !yielded.has("frost");
  const frameActive = !yielded.has("frame");
  const composerActive = activePack.layers.composerFx.kind !== "none" && !yielded.has("composerFx");

  const backdropBase = backdropActive
    ? `[data-atmosphere-backdrop] { position: fixed; inset: 0; z-index: -1; pointer-events: none; overflow: hidden; }`
    : "";
  const staticBackdrop = backdropActive ? compileStaticBackdropCss(activePack) : "";
  const frostCss = frostActive ? compileFrostVeilCss(activePack) : "";
  const frameCss = frameActive ? compileFrameAndRimCss(activePack) : "";
  if (!backdropBase && !staticBackdrop && !frostCss && !frameCss && !composerActive) return "";

  const opaqueRestore = `
  :root[data-atmosphere-active="true"] body.bb-app-shell > #root,
  :root[data-atmosphere-active="true"] body.bb-app-shell [data-testid="secondary-panel-shelf"] {
    --background: var(--atmo-base-bg, var(--canvas));
    --sidebar: var(--atmo-base-sidebar, var(--canvas));
    --card: var(--atmo-base-card, var(--canvas));
    --popover: var(--atmo-base-popover, var(--canvas));
  }
  :root[data-atmosphere-active="true"] body.bb-app-shell [data-sidebar="panel"],
  :root[data-atmosphere-active="true"] body.bb-app-shell [data-sidebar="content"] {
    background-color: var(--sidebar);
  }
  ${FROSTED_SELECTORS} {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }`;

  const safetyGuards = `
@media (max-width: 767.98px), (pointer: coarse) {
${opaqueRestore}
  [data-atmosphere-backdrop],
  [data-atmosphere-composer-canvas],
  body.bb-app-shell [data-framed]::before,
  body.bb-app-shell [data-testid="app-nav-rail"]::before { display: none !important; }
  :root[data-atmosphere-agent] [data-promptbox-shell] {
    animation: none !important;
    box-shadow: none !important;
  }
}
@media (prefers-reduced-motion: reduce) {
  [data-atmosphere-backdrop],
  [data-atmosphere-backdrop] *,
  [data-atmosphere-composer-canvas],
  body.bb-app-shell [data-framed]::before,
  body.bb-app-shell [data-testid="app-nav-rail"]::before,
  [data-promptbox-shell] {
    animation: none !important;
  }
  [data-atmosphere-composer-canvas] { display: none !important; }
}
@media (prefers-reduced-transparency: reduce) {
${opaqueRestore}
}`;

  return [backdropBase, staticBackdrop, frostCss, frameCss, safetyGuards]
    .filter(Boolean)
    .join("\n");
}
