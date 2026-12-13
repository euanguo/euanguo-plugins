import { MAX_FRAME_DT_SECONDS } from "../constants.ts";
import {
  resolveActivePack,
  type AtmosphereConfig,
} from "../domain/pack-schema.ts";

export type EngineLifecycleMode =
  | "unmounted"
  | "paused_muted"
  | "paused_hidden"
  | "degraded_static"
  | "running_2d"
  | "disposed";

export interface EngineEnvironment {
  readonly hidden: boolean;
  readonly reducedMotion: boolean;
  readonly coarseMobile: boolean;
  readonly webglActive?: boolean;
  readonly composerActive?: boolean;
}

export function evaluateEngineMode(
  config: AtmosphereConfig,
  env: EngineEnvironment,
): EngineLifecycleMode {
  if (config.muted) return "paused_muted";
  const pack = resolveActivePack(config);
  if (pack.motionPolicy.pauseWhenHidden && env.hidden) return "paused_hidden";
  if (env.reducedMotion || (pack.motionPolicy.mobileDegrade && env.coarseMobile)) {
    return "degraded_static";
  }
  const yielded = new Set(config.yieldedSlots);
  // Static CSS backdrops (gradient/image/svg/texture) need 0 RAF ticks.
  const hasShaderLoop =
    pack.layers.backdrop.kind === "shader" &&
    !yielded.has("backdrop") &&
    env.webglActive !== false;
  const hasComposerLoop =
    pack.layers.composerFx.kind !== "none" &&
    !yielded.has("composerFx") &&
    env.composerActive !== false;
  return hasShaderLoop || hasComposerLoop ? "running_2d" : "degraded_static";
}

export interface SingleLoopController {
  updateConfig(config: AtmosphereConfig): void;
  setWebglActive(active: boolean): void;
  setComposerActive(active: boolean): void;
  getMode(): EngineLifecycleMode;
  dispose(): void;
}

export function createSingleLoopController(
  initialConfig: AtmosphereConfig,
  onTick: (dtSeconds: number, nowSeconds: number, mode: EngineLifecycleMode) => void,
  initialWebglActive = true,
  initialComposerActive = true,
  onMediaChange?: () => void,
): SingleLoopController {
  let config = initialConfig;
  let webglActive = initialWebglActive;
  let composerActive = initialComposerActive;
  let mode: EngineLifecycleMode = "unmounted";
  let rafId = 0;
  let lastFrameMs = 0;
  let disposed = false;

  const reducedMql =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  // OR match per CONSTITUTION.md: degrade on narrow viewport OR coarse touch pointer.
  const mobileMql =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 767.98px), (pointer: coarse)")
      : null;

  const readEnv = (): EngineEnvironment => ({
    hidden: typeof document !== "undefined" ? document.hidden : false,
    reducedMotion: reducedMql?.matches ?? false,
    coarseMobile: mobileMql?.matches ?? false,
    webglActive,
    composerActive,
  });

  function stopLoop(): void {
    if (rafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
    lastFrameMs = 0;
  }

  function frame(nowMs: number): void {
    if (disposed || mode !== "running_2d") {
      stopLoop();
      return;
    }
    const pack = resolveActivePack(config);
    const minIntervalMs = 1000 / pack.motionPolicy.fpsCap;
    if (lastFrameMs === 0 || nowMs - lastFrameMs >= minIntervalMs) {
      const dt =
        lastFrameMs === 0
          ? 1 / pack.motionPolicy.fpsCap
          : Math.min(MAX_FRAME_DT_SECONDS, (nowMs - lastFrameMs) / 1000);
      lastFrameMs = nowMs;
      onTick(dt, nowMs / 1000, mode);
    }
    rafId = requestAnimationFrame(frame);
  }

  function reconcile(): void {
    if (disposed) return;
    mode = evaluateEngineMode(config, readEnv());
    if (mode === "running_2d") {
      if (rafId === 0 && typeof requestAnimationFrame === "function") {
        lastFrameMs = 0;
        rafId = requestAnimationFrame(frame);
      }
    } else {
      stopLoop();
    }
  }

  const onEnvChange = () => reconcile();
  const onMediaEvent = () => {
    onMediaChange?.();
    reconcile();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onEnvChange);
  }
  reducedMql?.addEventListener?.("change", onMediaEvent);
  mobileMql?.addEventListener?.("change", onMediaEvent);
  reconcile();

  return {
    updateConfig(next) {
      config = next;
      reconcile();
    },
    setWebglActive(active) {
      webglActive = active;
      reconcile();
    },
    setComposerActive(active) {
      composerActive = active;
      reconcile();
    },
    getMode() {
      return mode;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mode = "disposed";
      stopLoop();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onEnvChange);
      }
      reducedMql?.removeEventListener?.("change", onMediaEvent);
      mobileMql?.removeEventListener?.("change", onMediaEvent);
    },
  };
}
