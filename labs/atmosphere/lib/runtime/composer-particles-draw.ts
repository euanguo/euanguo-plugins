import type { ParticlePreset } from "../domain/pack-schema.ts";
import {
  roundedTopEdgeY,
  type ParticleSimState,
} from "../domain/particle-sim.ts";
import type { BackdropThemeSnapshot } from "./webgl-backdrop.ts";

export type EdgeOverlayMode = "none" | "frost" | "bloom" | "dew" | "glow";
type RgbTriple = readonly [number, number, number];

function toRgba(rgb: RgbTriple, alpha: number): string {
  const r = Math.round(Math.max(0, Math.min(1, rgb[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, rgb[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, rgb[2])) * 255);
  const a = Math.max(0, Math.min(1, alpha)).toFixed(3);
  return `rgba(${r},${g},${b},${a})`;
}

function resolveParticleColors(
  preset: ParticlePreset,
  theme: BackdropThemeSnapshot,
): { primary: RgbTriple; accent: RgbTriple } {
  const { accent, dark } = theme;
  switch (preset) {
    case "snow":
      return dark
        ? { primary: [0.95, 0.98, 1], accent: [0.76, 0.89, 1] }
        : { primary: [0.56, 0.72, 0.92], accent };
    case "sakura":
      return dark
        ? { primary: [0.99, 0.76, 0.86], accent: [0.97, 0.58, 0.74] }
        : { primary: [0.92, 0.52, 0.68], accent };
    case "rain":
      return dark
        ? { primary: [0.7, 0.86, 1], accent }
        : { primary: [0.32, 0.52, 0.78], accent };
    case "firefly":
      return { primary: [1, 0.9, 0.48], accent };
    case "embers":
      return { primary: [1, 0.48, 0.16], accent: [1, 0.78, 0.28] };
  }
}

function drawEdgeOverlay(
  ctx: CanvasRenderingContext2D,
  sim: ParticleSimState,
  mode: EdgeOverlayMode,
  theme: BackdropThemeSnapshot,
  fade: number,
): void {
  if (mode === "none" || sim.edgeOverlayLevel <= 0.02) return;
  const color: RgbTriple =
    mode === "frost"
      ? theme.dark
        ? [0.85, 0.94, 1]
        : [0.55, 0.74, 0.94]
      : mode === "bloom"
        ? [0.98, 0.72, 0.84]
        : mode === "dew"
          ? [0.68, 0.9, 0.96]
          : theme.accent;
  const alpha = Math.min(0.42, sim.edgeOverlayLevel * 0.32 * fade);
  const r = Math.min(68, sim.width * 0.18);
  const corners: Array<[number, number]> = [
    [sim.cornerRadius * 0.5, sim.surfaceY + sim.cornerRadius * 0.5],
    [sim.width - sim.cornerRadius * 0.5, sim.surfaceY + sim.cornerRadius * 0.5],
  ];
  for (const [cx, cy] of corners) {
    const grad = ctx.createRadialGradient(cx, cy, 1, cx, cy, r);
    grad.addColorStop(0, toRgba(color, alpha));
    grad.addColorStop(1, toRgba(color, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(cx - r, sim.surfaceY, r * 2, r);
  }
}

function drawSurfaceAccumulation(
  ctx: CanvasRenderingContext2D,
  sim: ParticleSimState,
  primary: RgbTriple,
  fade: number,
): void {
  if (sim.maxAccumulation <= 0 || sim.surfaceBins.length < 3) return;
  ctx.beginPath();
  const n = sim.surfaceBins.length;
  for (let i = 0; i < n; i += 1) {
    const x = Math.min(sim.width, i * sim.binWidth);
    const baseY = roundedTopEdgeY(x, sim.width, sim.cornerRadius, sim.surfaceY);
    const y = baseY - sim.surfaceBins[i]!;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (let i = n - 1; i >= 0; i -= 1) {
    const x = Math.min(sim.width, i * sim.binWidth);
    const baseY = roundedTopEdgeY(x, sim.width, sim.cornerRadius, sim.surfaceY);
    ctx.lineTo(x, baseY + 0.8);
  }
  ctx.closePath();
  ctx.fillStyle = toRgba(primary, 0.72 * fade);
  ctx.fill();
}

export function renderComposerParticleFrame(
  ctx: CanvasRenderingContext2D,
  sim: ParticleSimState,
  options: {
    elapsedSeconds: number;
    edgeOverlay: EdgeOverlayMode;
    surfaceAccumulation: boolean;
    theme: BackdropThemeSnapshot;
    scrollFade: number;
  },
): void {
  const { elapsedSeconds, edgeOverlay, surfaceAccumulation, theme, scrollFade } = options;
  ctx.clearRect(0, 0, sim.width, sim.height);
  const { primary, accent } = resolveParticleColors(sim.preset, theme);

  if (edgeOverlay !== "none") {
    drawEdgeOverlay(ctx, sim, edgeOverlay, theme, scrollFade);
  }
  if (surfaceAccumulation) {
    drawSurfaceAccumulation(ctx, sim, primary, scrollFade);
  }

  for (const unit of sim.particles) {
    const rgb = unit.accented ? accent : primary;
    const alpha = unit.alpha * scrollFade;
    if (sim.preset === "rain") {
      ctx.strokeStyle = toRgba(rgb, alpha * 0.85);
      ctx.lineWidth = Math.max(0.8, unit.radius);
      ctx.beginPath();
      ctx.moveTo(unit.x, unit.y);
      ctx.lineTo(unit.x + unit.vx * 0.08, unit.y + unit.vy * 0.08);
      ctx.stroke();
    } else if (sim.preset === "sakura") {
      ctx.save();
      ctx.translate(unit.x, unit.y);
      ctx.rotate(Math.sin(elapsedSeconds * unit.freq + unit.phase) * 0.9);
      ctx.fillStyle = toRgba(rgb, alpha);
      ctx.beginPath();
      ctx.ellipse(0, 0, unit.radius * 1.35, unit.radius * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (sim.preset === "firefly") {
      const pulse = 0.55 + 0.45 * Math.sin(elapsedSeconds * 2.4 + unit.phase);
      ctx.fillStyle = toRgba(rgb, alpha * 0.3 * pulse);
      ctx.beginPath();
      ctx.arc(unit.x, unit.y, unit.radius * 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = toRgba(rgb, alpha * pulse);
      ctx.beginPath();
      ctx.arc(unit.x, unit.y, unit.radius * 0.9, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = toRgba(rgb, alpha);
      ctx.beginPath();
      ctx.arc(unit.x, unit.y, unit.radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (const drop of sim.secondaryParticles) {
    ctx.fillStyle = toRgba(accent, Math.max(0, drop.life) * 0.75 * scrollFade);
    ctx.beginPath();
    ctx.arc(drop.x, drop.y, drop.radius, 0, Math.PI * 2);
    ctx.fill();
  }
}
