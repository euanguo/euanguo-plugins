import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Database } from "better-sqlite3";
import { deriveAgentActivitySnapshot } from "../lib/domain/agent-state.ts";
import { detectVisualPluginConflicts } from "../lib/domain/conflict-detector.ts";
import { scanAndSanitizeT3Css } from "../lib/domain/css-sanitizer.ts";
import { validateGlslFragmentSource } from "../lib/domain/glsl-validator.ts";
import {
  BUILTIN_PACKS,
  decodePackShareCode,
  encodePackShareCode,
} from "../lib/domain/pack-schema.ts";
import {
  applyCaretImpulse,
  createParticleSimState,
  stepParticleSim,
} from "../lib/domain/particle-sim.ts";
import { importT3ThemeFileV1 } from "../lib/domain/t3-adapter.ts";
import { evaluateEngineMode } from "../lib/runtime/engine-loop.ts";
import type { AtmosphereRpcHandlers } from "../server/contract.ts";
import { ATMOSPHERE_MIGRATIONS } from "../server/db.ts";
import { createAtmosphereStore } from "../server/store.ts";
import atmospherePlugin from "../server.ts";

describe("Atmosphere walking skeleton — domain & vertical trace", () => {
  it("round-trips built-in clean-off baseline through portable share codes", () => {
    const clean = BUILTIN_PACKS[0]!;
    assert.equal(BUILTIN_PACKS.length, 1);
    assert.equal(clean.id, "clean-off");
    const share = encodePackShareCode(clean);
    assert.ok(share.startsWith("atmosphere-pack-v1:"));
    const decoded = decodePackShareCode(share);
    assert.deepEqual(decoded, clean);
  });

  it("blocks external/escaped CSS fetches fail-closed while preserving inline SVG %23id refs and translating T3 rules per-block", () => {
    const evil = scanAndSanitizeT3Css(
      `[data-workspace-area="conversation"] { background: url("https://tracker.example/a.png"); }`,
    );
    assert.equal(evil.ok, false);
    assert.equal(evil.externalUrlsBlocked, 1);

    const escapedEvil = scanAndSanitizeT3Css(
      `:root { background: \\75rl("https://tracker.example/x.png"); }`,
    );
    assert.equal(escapedEvil.ok, false);

    const mixedT3 = scanAndSanitizeT3Css(`
      :root {
        --pond: url("data:image/svg+xml;utf8,<svg><path fill='url(%23fade)'/></svg>");
        --tile: url("data:image/avif;base64,AAAAIGZ0eXBhdmlm");
      }
      @keyframes drift { 0% { opacity: 0.4; } 100% { opacity: 1; } }
      [data-workspace-area="conversation"] { background-image: var(--pond); color: var(--app-theme-accent); }
      [data-slot="menu-popup"] { backdrop-filter: blur(8px); }
      [data-composer-shoulder-tab] { display: none; }
    `);
    assert.equal(mixedT3.ok, true);
    assert.equal(mixedT3.externalUrlsBlocked, 0);
    assert.ok(mixedT3.cssRulesTranslated >= 4);
    assert.ok(mixedT3.sanitizedCss.includes("[data-page-scroll-viewport]"));
    assert.ok(mixedT3.sanitizedCss.includes("[data-radix-menu-content]"));
    assert.ok(!mixedT3.sanitizedCss.includes("[data-composer-shoulder-tab]"));
    assert.ok(mixedT3.unsupportedSelectorsSkipped.includes("[data-composer-shoulder-tab]"));
  });

  it("enforces the 3-dialect GLSL sandbox (Atmosphere / Shadertoy+Glass / Ambient) fail-closed", () => {
    const atmo = validateGlslFragmentSource(
      `uniform float u_time; uniform vec2 u_resolution; void main() { gl_FragColor = vec4(1.0); }`,
    );
    assert.equal(atmo.ok, true);
    assert.equal(atmo.dialect, "atmosphere");

    const shadertoy = validateGlslFragmentSource(
      `void mainImage(out vec4 fragColor, in vec2 fragCoord) { vec2 uv = fragCoord / iResolution.xy; fragColor = vec4(uColorA, 1.0); }`,
    );
    assert.equal(shadertoy.ok, true);
    assert.equal(shadertoy.dialect, "shadertoy");

    const ambient = validateGlslFragmentSource(
      `uniform float p_color; vec3 scene(vec2 uv, vec2 p) { return mix(u_canvas, ramp(uv.x), p_color); }`,
    );
    assert.equal(ambient.ok, true);
    assert.equal(ambient.dialect, "ambient");

    const badUniform = validateGlslFragmentSource(
      `uniform float u_secret; void main() { gl_FragColor = vec4(1.0); }`,
    );
    assert.equal(badUniform.ok, false);
    assert.equal(badUniform.code, "E_GLSL_UNIFORM_VIOLATION");

    const badSampler = validateGlslFragmentSource(
      `uniform sampler2D u_tex; void main() { gl_FragColor = vec4(1.0); }`,
    );
    assert.equal(badSampler.ok, false);
  });

  it("imports T3 ThemeFile v1 without id (slugified from name), canvas/accent derivation, --app-theme-* bridge, and multi-layer FX routing", () => {
    const res = importT3ThemeFileV1({
      version: 1,
      name: "Somnus Frost Demo",
      appearance: "dark",
      canvas: "oklch(0.15 0.01 250)",
      accent: "#2f71e3",
      colors: {
        surface: "#15151a",
        text: "#ffffff",
      },
      css: `
        :root { --sx-rim: var(--app-theme-accent); }
        [data-workspace-area="conversation"] { backdrop-filter: blur(10px); }
        @keyframes sakura-petal-drift { 0% { opacity: 1; } }
        [data-composer-shoulder-tab] { display: none; }
      `,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.pack.id, "t3-somnus-frost-demo");
    assert.match(res.pack.tokens!.dark.canvas, /^#[0-9a-f]{6}$/);
    assert.equal(res.pack.tokens!.dark.primary, "#2f71e3");
    assert.ok(res.pack.tokens!.translatedCss?.includes("--app-theme-accent: var(--primary);"));
    assert.ok(res.pack.tokens!.translatedCss?.includes("[data-page-scroll-viewport]"));
    assert.ok(res.diagnostics.unsupportedSelectorsSkipped.length > 0);
    assert.ok(res.diagnostics.nativeFxSuggested.includes("frame:agentRim"));
    assert.ok(res.diagnostics.nativeFxSuggested.includes("frost:glass"));
    assert.ok(res.diagnostics.nativeFxSuggested.includes("composerFx:particles/sakura"));
    // T3 imports stay faithful to native T3 CSS without auto-enabling duplicate Atmosphere overlay layers.
    assert.equal(res.pack.layers.frame.agentRim.enabled, false);
    assert.equal(res.pack.layers.frost.enabled, false);
    assert.equal(res.pack.layers.composerFx.kind, "none");
  });

  it("reduces BB sidebar thread signals with strict priority (error > waiting > streaming > idle)", () => {
    assert.equal(deriveAgentActivitySnapshot([]).state, "idle");
    assert.equal(
      deriveAgentActivitySnapshot([
        { id: "t1", isArchived: true, indicator: "unread-error" },
        { id: "t2", indicator: "runtime" },
      ]).state,
      "streaming",
    );
    assert.equal(
      deriveAgentActivitySnapshot([
        { id: "t2", indicator: "runtime" },
        { id: "t3", hasPendingInteraction: true },
      ]).state,
      "waiting",
    );
    assert.equal(
      deriveAgentActivitySnapshot([
        { id: "t3", hasPendingInteraction: true },
        { id: "t4", indicator: "unread-error" },
      ]).state,
      "error",
    );
  });

  it("steps generic particle physics deterministically across falling and rising presets", () => {
    const falling = createParticleSimState({ preset: "snow", width: 420, height: 220, seed: 42 });
    const mid = Math.floor(falling.surfaceBins.length / 2);
    falling.surfaceBins[mid] = 4.0;
    applyCaretImpulse(falling, 210, "strong");
    // Simulate a huge 10s tab-switch dt — must stay clamped to <= 0.05s without exploding.
    stepParticleSim(falling, 10, 1.0, { surfaceAccumulation: true, caretInteraction: "strong" });
    assert.ok(falling.surfaceBins[mid]! < 4.0, "caret impulse should reduce surface accumulation");
    assert.ok(falling.surfaceBins[mid]! >= 0, "surface accumulation must stay non-negative");
    assert.ok(falling.edgeOverlayLevel < 0.78, "caret activity should fade edge overlay");

    const rising = createParticleSimState({ preset: "firefly", width: 420, height: 220, seed: 7 });
    const beforeY = rising.particles[0]!.y;
    stepParticleSim(rising, 0.05, 1.0, { surfaceAccumulation: false, caretInteraction: "off" });
    assert.ok(rising.particles[0]!.y < beforeY || rising.particles[0]!.y > rising.height, "firefly preset should drift upward");
  });

  it("detects overlapping enabled visual plugins per slot", () => {
    const conflicts = detectVisualPluginConflicts(
      [
        { id: "calm", name: "Calm", enabled: true },
        { id: "glass", name: "Transparency", enabled: false },
      ],
      new Set(["backdrop", "composerFx"]),
    );
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]!.pluginId, "calm");
    assert.equal(conflicts[0]!.slot, "composerFx");
  });

  it("evaluates single-loop compositor precedence (muted > hidden > reducedMotion/mobile > running)", () => {
    const animatedPack = {
      ...structuredClone(BUILTIN_PACKS[0]!),
      id: "animated-test",
      layers: {
        ...structuredClone(BUILTIN_PACKS[0]!.layers),
        backdrop: {
          kind: "shader" as const,
          dialect: "atmosphere" as const,
          preset: "aurora" as const,
          customGlsl: null,
          intensity: 0.5,
          speed: 0.5,
          tintMode: "theme-auto" as const,
          customColors: null,
        },
      },
    };
    const baseCfg = {
      version: 1 as const,
      activePackId: "animated-test",
      muted: false,
      yieldedSlots: [],
      savedPacks: [animatedPack],
      updatedAt: 1,
    };
    assert.equal(
      evaluateEngineMode(baseCfg, { hidden: false, reducedMotion: false, coarseMobile: false }),
      "running_2d",
    );
    assert.equal(
      evaluateEngineMode(baseCfg, { hidden: true, reducedMotion: false, coarseMobile: false }),
      "paused_hidden",
    );
    assert.equal(
      evaluateEngineMode(baseCfg, { hidden: false, reducedMotion: false, coarseMobile: true }),
      "degraded_static",
    );
    assert.equal(
      evaluateEngineMode({ ...baseCfg, muted: true }, { hidden: false, reducedMotion: false, coarseMobile: false }),
      "paused_muted",
    );
  });

  it("backs up corrupt SQLite config and runs end-to-end RPC + CLI vertical trace on real SQLite", async () => {
    const corruptDb = new DatabaseSync(":memory:");
    for (const sql of ATMOSPHERE_MIGRATIONS) corruptDb.exec(sql);
    corruptDb
      .prepare("INSERT INTO atmosphere_kv (key, value, updated_at) VALUES (?, ?, ?)")
      .run("atmosphere_config_v1", "{not-valid-json", 1);

    const store = createAtmosphereStore(corruptDb as unknown as Database);
    const recovered = store.getConfig();
    assert.equal(recovered.activePackId, "clean-off");
    const backups = corruptDb
      .prepare("SELECT key FROM atmosphere_kv WHERE key LIKE 'atmosphere_config_v1__corrupt_%'")
      .all();
    assert.equal(backups.length, 1);
    corruptDb.close();

    // End-to-end server entry vertical trace with real SQLite + captured RPC/CLI/realtime.
    const liveDb = new DatabaseSync(":memory:");
    type CapturedCli = {
      name: string;
      run: (
        argv: string[],
        ctx: Record<string, unknown>,
      ) => Promise<{
        exitCode: number;
        stdout: string;
        stderr: string;
      }>;
    };
    const captured: {
      rpc: AtmosphereRpcHandlers | null;
      cli: CapturedCli | null;
    } = { rpc: null, cli: null };
    const published: string[] = [];

    const fakeBb = {
      storage: {
        database: () => liveDb as unknown as Database,
        migrate: (db: Database, migrations: string[]) => {
          for (const sql of migrations) (db as unknown as DatabaseSync).exec(sql);
        },
      },
      rpc: {
        register: (_contract: unknown, handlers: AtmosphereRpcHandlers) => {
          captured.rpc = handlers;
        },
      },
      cli: {
        register: (def: CapturedCli) => {
          captured.cli = def;
        },
      },
      realtime: {
        publish: (channel: string) => {
          published.push(channel);
        },
      },
      sdk: {
        plugins: {
          list: async () => ({
            plugins: [{ id: "calm", name: "Calm", enabled: true }],
          }),
        },
      },
      log: {
        info: () => {},
        warn: () => {},
      },
    } as unknown as BbPluginApi;

    await atmospherePlugin(fakeBb);
    assert.ok(captured.rpc && captured.cli);

    const initial = await captured.rpc.getConfig({});
    assert.equal(initial.activePackId, "clean-off");

    const customParticlePack = {
      ...structuredClone(BUILTIN_PACKS[0]!),
      id: "custom-snow",
      name: "Custom Snow",
      layers: {
        ...structuredClone(BUILTIN_PACKS[0]!.layers),
        composerFx: {
          kind: "particles" as const,
          preset: "snow" as const,
          density: "gentle" as const,
          surfaceAccumulation: true,
          edgeOverlay: "frost" as const,
          caretInteraction: "normal" as const,
        },
      },
    };
    const saved = await captured.rpc.savePack({ pack: customParticlePack, activate: true });
    assert.equal(saved.activePackId, "custom-snow");
    assert.equal(published.length, 1);

    const conflictsRes = await captured.rpc.getConflicts({});
    assert.equal(conflictsRes.conflicts.length, 1);
    assert.equal(conflictsRes.conflicts[0]!.pluginId, "calm");

    const cliStatus = await captured.cli.run(["status"], {});
    assert.equal(cliStatus.exitCode, 0);
    const parsedCli = JSON.parse(cliStatus.stdout) as { activePackId: string; conflicts: unknown[] };
    assert.equal(parsedCli.activePackId, "custom-snow");
    assert.equal(parsedCli.conflicts.length, 1);

    liveDb.close();
  });
});
