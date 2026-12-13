import { MAX_FRAME_DT_SECONDS } from "../constants.ts";
import type {
  CaretInteractionStrength,
  ParticlePreset,
} from "./pack-schema.ts";

export type ParticleDensity = "light" | "gentle" | "heavy";

export interface ParticleUnit {
  x: number;
  y: number;
  radius: number;
  vy: number;
  vx: number;
  sway: number;
  freq: number;
  phase: number;
  alpha: number;
  accented: boolean;
}

export interface SecondaryParticle {
  x: number;
  y: number;
  vy: number;
  radius: number;
  life: number;
  decay: number;
}

export interface ParticleSimState {
  preset: ParticlePreset;
  width: number;
  height: number;
  surfaceY: number;
  cornerRadius: number;
  binWidth: number;
  maxAccumulation: number;
  particles: ParticleUnit[];
  surfaceBins: Float32Array;
  energyBins: Float32Array;
  secondaryParticles: SecondaryParticle[];
  edgeOverlayLevel: number;
  globalEnergy: number;
  idleSeconds: number;
  rngState: number;
}

interface PresetPhysicsProfile {
  direction: 1 | -1;
  radiusRange: readonly [number, number];
  speedRange: readonly [number, number];
  driftRange: readonly [number, number];
  swayRange: readonly [number, number];
  freqRange: readonly [number, number];
  alphaRange: readonly [number, number];
  accentChance: number;
  maxAccumulation: number;
  initialAccumulationScale: number;
}

const PRESET_PROFILES: Record<ParticlePreset, PresetPhysicsProfile> = {
  snow: { direction: 1, radiusRange: [0.65, 2.2], speedRange: [12, 44], driftRange: [-4, 4], swayRange: [3, 16], freqRange: [0.6, 1.4], alphaRange: [0.28, 0.92], accentChance: 0.2, maxAccumulation: 5.5, initialAccumulationScale: 2.4 },
  sakura: { direction: 1, radiusRange: [1.4, 3.0], speedRange: [10, 26], driftRange: [4, 14], swayRange: [10, 24], freqRange: [0.8, 1.8], alphaRange: [0.35, 0.85], accentChance: 0.35, maxAccumulation: 3.5, initialAccumulationScale: 1.2 },
  rain: { direction: 1, radiusRange: [0.6, 1.2], speedRange: [95, 165], driftRange: [-14, -6], swayRange: [0, 2], freqRange: [0.2, 0.5], alphaRange: [0.22, 0.65], accentChance: 0.15, maxAccumulation: 0, initialAccumulationScale: 0 },
  firefly: { direction: -1, radiusRange: [1.1, 2.4], speedRange: [5, 16], driftRange: [-8, 8], swayRange: [8, 20], freqRange: [0.5, 1.3], alphaRange: [0.3, 0.95], accentChance: 0.5, maxAccumulation: 0, initialAccumulationScale: 0 },
  embers: { direction: -1, radiusRange: [0.8, 2.0], speedRange: [16, 42], driftRange: [-6, 6], swayRange: [5, 14], freqRange: [0.9, 2.0], alphaRange: [0.35, 0.9], accentChance: 0.45, maxAccumulation: 0, initialAccumulationScale: 0 },
};

const DENSITY_FACTOR: Record<ParticleDensity, number> = {
  light: 0.55,
  gentle: 1,
  heavy: 1.75,
};

const INTERACTION_PRESETS: Record<
  CaretInteractionStrength,
  { boost: number; radius: number; rate: number; overlayDrop: number; global: number }
> = {
  off: { boost: 0, radius: 0, rate: 0, overlayDrop: 0, global: 0 },
  gentle: { boost: 0.45, radius: 10, rate: 2.6, overlayDrop: 0.9, global: 0.45 },
  normal: { boost: 0.85, radius: 15, rate: 5.2, overlayDrop: 1.9, global: 1.1 },
  strong: { boost: 1.45, radius: 24, rate: 9.8, overlayDrop: 3.6, global: 2.3 },
};

function nextRand(state: ParticleSimState): number {
  // Deterministic Mulberry32 PRNG (zero Math.random coupling for reproducible tests).
  state.rngState = (state.rngState + 0x6d2b79f5) | 0;
  let t = Math.imul(state.rngState ^ (state.rngState >>> 15), 1 | state.rngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function randRange(state: ParticleSimState, min: number, max: number): number {
  return min + nextRand(state) * (max - min);
}

export function roundedTopEdgeY(x: number, width: number, radius: number, baseY: number): number {
  if (radius <= 0) return baseY;
  if (x < radius) return baseY + radius - Math.sqrt(Math.max(0, radius * radius - (radius - x) ** 2));
  if (x > width - radius) {
    return baseY + radius - Math.sqrt(Math.max(0, radius * radius - (x - (width - radius)) ** 2));
  }
  return baseY;
}

export function surfaceEdgeCap(
  x: number,
  width: number,
  radius: number,
  maxAccumulation: number,
): number {
  if (maxAccumulation <= 0) return 0;
  const s = Math.max(4, radius * 0.32);
  const e = Math.max(s + 8, radius * 1.25);
  const t =
    x < e
      ? Math.max(0, Math.min(1, (x - s) / (e - s)))
      : x > width - e
        ? Math.max(0, Math.min(1, (width - x - s) / (e - s)))
        : 1;
  return t * t * (3 - 2 * t) * maxAccumulation;
}

function spawnParticle(state: ParticleSimState, atEdge: boolean): ParticleUnit {
  const profile = PRESET_PROFILES[state.preset];
  const depth = nextRand(state);
  const lerp = (range: readonly [number, number]) =>
    range[0] + (range[1] - range[0]) * Math.min(1, Math.max(0, depth * 0.75 + nextRand(state) * 0.25));
  const y = atEdge
    ? profile.direction > 0
      ? randRange(state, -12, 4)
      : randRange(state, state.height - 4, state.height + 12)
    : randRange(state, 0, Math.max(1, state.height));
  return {
    x: randRange(state, 0, Math.max(1, state.width)),
    y,
    radius: lerp(profile.radiusRange),
    vy: lerp(profile.speedRange) * profile.direction,
    vx: randRange(state, profile.driftRange[0], profile.driftRange[1]),
    sway: lerp(profile.swayRange),
    freq: randRange(state, profile.freqRange[0], profile.freqRange[1]),
    phase: randRange(state, 0, Math.PI * 2),
    alpha: lerp(profile.alphaRange),
    accented: nextRand(state) < profile.accentChance,
  };
}

export function createParticleSimState(params: {
  preset?: ParticlePreset;
  width: number;
  height: number;
  surfaceY?: number;
  cornerRadius?: number;
  density?: ParticleDensity;
  seed?: number;
}): ParticleSimState {
  const preset = params.preset ?? "snow";
  const profile = PRESET_PROFILES[preset];
  const width = Math.max(120, params.width);
  const height = Math.max(120, params.height);
  const surfaceY = params.surfaceY ?? 136;
  const cornerRadius = Math.min(params.cornerRadius ?? 16, width / 2);
  const binWidth = 3;
  const maxAccumulation = profile.maxAccumulation;
  const count = Math.max(8, Math.ceil(width / binWidth) + 1);
  const surfaceBins = new Float32Array(count);

  if (maxAccumulation > 0 && profile.initialAccumulationScale > 0) {
    for (let i = 0; i < count; i += 1) {
      const x = i * binWidth;
      surfaceBins[i] = Math.min(
        surfaceEdgeCap(x, width, cornerRadius, maxAccumulation),
        Math.max(
          0.3,
          (0.35 + 0.35 * Math.sin(x * 0.08) + 0.3 * Math.cos(x * 0.21)) *
            profile.initialAccumulationScale,
        ),
      );
    }
  }

  const state: ParticleSimState = {
    preset,
    width,
    height,
    surfaceY,
    cornerRadius,
    binWidth,
    maxAccumulation,
    particles: [],
    surfaceBins,
    energyBins: new Float32Array(count),
    secondaryParticles: [],
    edgeOverlayLevel: 0.78,
    globalEnergy: 0,
    idleSeconds: 5,
    rngState: params.seed ?? 1337,
  };

  const want = Math.max(
    16,
    Math.min(115, Math.round(((width * height) / 3000) * DENSITY_FACTOR[params.density ?? "gentle"])),
  );
  for (let i = 0; i < want; i += 1) {
    state.particles.push(spawnParticle(state, false));
  }
  return state;
}

export function applyCaretImpulse(
  state: ParticleSimState,
  caretX: number,
  strength: CaretInteractionStrength,
): void {
  if (strength === "off") return;
  const preset = INTERACTION_PRESETS[strength];
  state.idleSeconds = 0;
  const centerBin = Math.round(Math.max(0, Math.min(state.width, caretX)) / state.binWidth);
  const r = preset.radius;
  for (
    let i = Math.max(0, centerBin - r);
    i <= Math.min(state.energyBins.length - 1, centerBin + r);
    i += 1
  ) {
    const dist = Math.abs(i - centerBin) / Math.max(1, r);
    state.energyBins[i] = Math.min(2, state.energyBins[i]! + (1 - dist * dist) * preset.boost);
  }
}

export function stepParticleSim(
  state: ParticleSimState,
  rawDtSeconds: number,
  timeSeconds: number,
  options: { surfaceAccumulation: boolean; caretInteraction: CaretInteractionStrength },
): void {
  const dt = Math.max(0, Math.min(MAX_FRAME_DT_SECONDS, rawDtSeconds));
  const profile = PRESET_PROFILES[state.preset];
  const interaction = INTERACTION_PRESETS[options.caretInteraction];
  state.idleSeconds += dt;

  if (options.caretInteraction !== "off" && state.idleSeconds < 1.8) {
    state.globalEnergy = Math.min(1, state.globalEnergy + dt * 2.5);
    state.edgeOverlayLevel = Math.max(0.06, state.edgeOverlayLevel - dt * interaction.overlayDrop);
  } else {
    state.globalEnergy = Math.max(0, state.globalEnergy - dt * 0.75);
    state.edgeOverlayLevel = Math.min(1, state.edgeOverlayLevel + dt * 0.24);
  }

  const n = state.surfaceBins.length;
  for (let i = 0; i < n; i += 1) {
    const energy = state.energyBins[i]!;
    if (energy > 0.001) {
      if (
        state.surfaceBins[i]! > 0.4 &&
        nextRand(state) < energy * dt * 5 &&
        state.secondaryParticles.length < 28
      ) {
        state.secondaryParticles.push({
          x: i * state.binWidth + randRange(state, -8, 8),
          y: state.surfaceY + 1,
          vy: randRange(state, 18, 36),
          radius: randRange(state, 1, 1.9),
          life: 1,
          decay: randRange(state, 1.4, 2.4),
        });
      }
      state.surfaceBins[i] = Math.max(0, state.surfaceBins[i]! - energy * dt * interaction.rate);
      state.energyBins[i] = Math.max(0, energy - dt * 1.35);
    } else if (
      options.surfaceAccumulation &&
      state.globalEnergy > 0.1 &&
      interaction.global > 0
    ) {
      state.surfaceBins[i] = Math.max(
        0,
        state.surfaceBins[i]! - state.globalEnergy * dt * interaction.global,
      );
    }
  }

  if (state.maxAccumulation > 0) {
    for (let i = 1; i < n - 1; i += 1) {
      const smoothed =
        (state.surfaceBins[i - 1]! + state.surfaceBins[i]! * 2 + state.surfaceBins[i + 1]!) * 0.25;
      state.surfaceBins[i] =
        state.surfaceBins[i]! + (smoothed - state.surfaceBins[i]!) * Math.min(1, dt * 6);
      const cap = surfaceEdgeCap(
        i * state.binWidth,
        state.width,
        state.cornerRadius,
        state.maxAccumulation,
      );
      if (state.surfaceBins[i]! > cap) state.surfaceBins[i] = cap;
    }
  }

  for (const unit of state.particles) {
    unit.y += unit.vy * dt;
    unit.x += (unit.vx + Math.sin(timeSeconds * unit.freq + unit.phase) * unit.sway) * dt;
    if (unit.x < -8) unit.x = state.width + 8;
    else if (unit.x > state.width + 8) unit.x = -8;

    if (
      options.surfaceAccumulation &&
      state.maxAccumulation > 0 &&
      profile.direction > 0 &&
      unit.x >= 0 &&
      unit.x <= state.width &&
      unit.y >= state.surfaceY - state.maxAccumulation &&
      unit.y <= state.surfaceY + state.cornerRadius
    ) {
      const b = Math.max(0, Math.min(n - 1, Math.round(unit.x / state.binWidth)));
      const edgeY =
        roundedTopEdgeY(unit.x, state.width, state.cornerRadius, state.surfaceY) -
        state.surfaceBins[b]!;
      if (
        unit.y >= edgeY &&
        state.energyBins[b]! + state.globalEnergy * 0.6 < 0.45 &&
        nextRand(state) < 0.68
      ) {
        const add = unit.radius * 0.28;
        const cap = surfaceEdgeCap(unit.x, state.width, state.cornerRadius, state.maxAccumulation);
        state.surfaceBins[b] = Math.min(cap, state.surfaceBins[b]! + add);
        if (b > 0) state.surfaceBins[b - 1] = Math.min(cap, state.surfaceBins[b - 1]! + add * 0.5);
        if (b < n - 1) {
          state.surfaceBins[b + 1] = Math.min(cap, state.surfaceBins[b + 1]! + add * 0.5);
        }
        unit.y = -6;
        unit.x = randRange(state, 0, state.width);
        continue;
      }
    }

    if (profile.direction > 0 && unit.y > state.height + 8) {
      unit.y = -6;
      unit.x = randRange(state, 0, state.width);
    } else if (profile.direction < 0 && unit.y < -8) {
      unit.y = state.height + 6;
      unit.x = randRange(state, 0, state.width);
    }
  }

  for (let i = state.secondaryParticles.length - 1; i >= 0; i -= 1) {
    const drop = state.secondaryParticles[i]!;
    drop.y += drop.vy * dt;
    drop.life -= drop.decay * dt;
    if (drop.life <= 0 || drop.y > state.height) {
      state.secondaryParticles.splice(i, 1);
    }
  }
}
