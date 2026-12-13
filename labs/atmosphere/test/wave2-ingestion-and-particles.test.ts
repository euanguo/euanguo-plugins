import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { importUniversalPack } from "../lib/domain/codex-adapter.ts";
import {
  BUILTIN_PACKS,
  atmospherePackV1Schema,
  createDefaultAtmosphereConfig,
  type AtmosphereConfig,
} from "../lib/domain/pack-schema.ts";
import {
  compileAtmosphereVeilCss,
  computeAtmosphereRootVars,
} from "../lib/domain/veil-css.ts";
import { createComposerParticleRenderer } from "../lib/runtime/composer-particles.ts";
import { evaluateEngineMode } from "../lib/runtime/engine-loop.ts";
import { mountAtmosphereContentScript } from "../lib/runtime/mount.ts";
import { createAtmosphereCli } from "../server/cli.ts";
import { ATMOSPHERE_MIGRATIONS } from "../server/db.ts";
import {
  fetchRemotePackText,
  normalizeRemotePackUrl,
} from "../server/pack-fetcher.ts";
import { createAtmosphereStore } from "../server/store.ts";

test("Wave 2 cut: schema rejects removed pixelScene and blocks external URLs in extraCss", () => {
  const base = structuredClone(BUILTIN_PACKS[0]!);
  const withPixelScene = {
    ...base,
    layers: {
      ...base.layers,
      composerFx: { kind: "pixelScene", scene: "snow-cabin", reactToAgent: true },
    },
  };
  assert.equal(atmospherePackV1Schema.safeParse(withPixelScene).success, false);

  const withUnsafeExtraCss = {
    ...base,
    extraCss: `body { background: url("https://evil.example/track.png"); }`,
  };
  const checked = atmospherePackV1Schema.safeParse(withUnsafeExtraCss);
  assert.equal(checked.success, false);
  assert.match(checked.error.issues[0]?.message ?? "", /E_CSS_EXTERNAL_URL_BLOCKED/);
});

test("GitHub blob/raw URLs normalize safely to raw.githubusercontent.com with smart filename hints", () => {
  const blobT3 = normalizeRemotePackUrl(
    "https://github.com/example-org/acme-themes/blob/main/themes/somnus/axolotl-pond.json",
  );
  assert.ok(blobT3);
  assert.equal(blobT3.rewrittenFromGitHub, true);
  assert.equal(
    blobT3.url,
    "https://raw.githubusercontent.com/example-org/acme-themes/main/themes/somnus/axolotl-pond.json",
  );
  assert.equal(blobT3.filenameHint, "axolotl pond");

  const genericThemeCss = normalizeRemotePackUrl(
    "https://github.com/example-org/acme-theme-pack/blob/main/theme.css",
  );
  assert.ok(genericThemeCss);
  assert.equal(genericThemeCss.filenameHint, "acme theme pack");

  const nestedBlueprint = normalizeRemotePackUrl(
    "https://github.com/example-org/acme-themes/raw/main/themes/blueprint/theme.css",
  );
  assert.ok(nestedBlueprint);
  assert.equal(nestedBlueprint.rewrittenFromGitHub, true);
  assert.equal(nestedBlueprint.filenameHint, "blueprint");

  // Reject path traversal (including encoded/mixed dot segments), encoded slashes, non-HTTPS, and non-443 GitHub ports
  assert.equal(
    normalizeRemotePackUrl("https://github.com/example-org/acme/blob/main/../secret.json"),
    null,
  );
  assert.equal(
    normalizeRemotePackUrl("https://github.com/example-org/acme/blob/main/.%2e/secret.json"),
    null,
  );
  assert.equal(
    normalizeRemotePackUrl("https://github.com/example-org/acme/blob/main/%2e./secret.json"),
    null,
  );
  assert.equal(
    normalizeRemotePackUrl("https://github.com/example-org/acme/blob/main/a%2f..%2fsecret.json"),
    null,
  );
  assert.equal(
    normalizeRemotePackUrl("https://github.com/example-org/acme/blob/main/%252e%252e/secret.json"),
    null,
  );
  assert.equal(
    normalizeRemotePackUrl("https://github.com:8443/example-org/acme/blob/main/theme.json"),
    null,
  );
  assert.equal(
    normalizeRemotePackUrl("http://github.com/example-org/acme/blob/main/theme.json"),
    null,
  );
});

test("Raw GLSL ingestion imports Atmosphere, Shadertoy, and Ambient dialects while blocking unsafe shaders", () => {
  const shadertoy = `
    // @name Neon Prism
    void mainImage(out vec4 fragColor, in vec2 fragCoord) {
      vec2 uv = fragCoord / iResolution.xy;
      fragColor = vec4(uv, 0.5 + 0.5 * sin(iTime), 1.0);
    }
  `;
  const resToy = importUniversalPack(shadertoy);
  assert.equal(resToy.ok, true);
  if (!resToy.ok) return;
  assert.equal(resToy.format, "raw-glsl");
  assert.equal(resToy.pack.name, "Neon Prism");
  assert.equal(resToy.pack.tokens, null);
  assert.equal(resToy.pack.layers.backdrop.kind, "shader");
  if (resToy.pack.layers.backdrop.kind === "shader") {
    assert.equal(resToy.pack.layers.backdrop.dialect, "shadertoy");
    assert.equal(resToy.pack.layers.backdrop.preset, "custom");
  }

  const ambient = `
    vec3 scene(vec2 uv, vec2 p) {
      return mix(u_canvas, pal(0), smoothstep(0.0, 1.0, uv.y));
    }
  `;
  const resAmbient = importUniversalPack(ambient, { fallbackName: "Calm Drift" });
  assert.equal(resAmbient.ok, true);
  if (!resAmbient.ok) return;
  assert.equal(resAmbient.format, "raw-glsl");
  assert.equal(resAmbient.pack.name, "Calm Drift");

  const unsafeSampler = `
    uniform sampler2D u_tex;
    void main() { gl_FragColor = vec4(1.0); }
  `;
  const resBad = importUniversalPack(unsafeSampler);
  assert.equal(resBad.ok, false);
  if (!resBad.ok) {
    assert.equal(resBad.code, "E_GLSL_UNIFORM_VIOLATION");
  }
});

test("BB theme.css ingestion extracts dual palette tokens and preserves tokenless visual overlays via extraCss", () => {
  const fullBbCss = `
    /* Sample Portal Theme */
    :root, .light {
      --canvas: #eff1f5;
      --ink: #4c4f69;
      --popover: #ffffff;
      --primary: #8839ef;
      --muted-foreground: #5c5f77;
      --destructive: #d20f39;
    }
    .dark {
      --canvas: #1e1e2e;
      --ink: #cdd6f4;
      --popover: #3b3c4f;
      --primary: #cba6f7;
      --muted-foreground: #bac2de;
    }
    [data-promptbox-shell] { border-radius: 10px; }
  `;
  const fullRes = importUniversalPack(fullBbCss);
  assert.equal(fullRes.ok, true);
  if (!fullRes.ok) return;
  assert.equal(fullRes.format, "bb-theme-css");
  assert.equal(fullRes.pack.name, "Sample Portal Theme");
  assert.ok(fullRes.pack.tokens);
  assert.equal(fullRes.pack.tokens.mode, "dual");
  assert.equal(fullRes.pack.tokens.light.canvas, "#eff1f5");
  assert.equal(fullRes.pack.tokens.dark.canvas, "#1e1e2e");
  assert.equal(fullRes.pack.extraCss, undefined);

  const overlayOnlyCss = `
    :root:not(.dark) [data-workspace-area="conversation"] {
      background-image: linear-gradient(rgba(29, 78, 137, 0.11) 1px, transparent 1px);
    }
    [data-slot="composer-host"] { border-radius: 2px; }
  `;
  const overlayRes = importUniversalPack(overlayOnlyCss, { fallbackName: "Blueprint Grid" });
  assert.equal(overlayRes.ok, true);
  if (!overlayRes.ok) return;
  assert.equal(overlayRes.format, "bb-theme-css");
  assert.equal(overlayRes.pack.name, "Blueprint Grid");
  assert.equal(overlayRes.pack.tokens, null);
  assert.ok(overlayRes.pack.extraCss);
  assert.match(overlayRes.pack.extraCss, /\[data-promptbox\]/);

  const evilCss = `:root { --canvas: #111111; --ink: #eeeeee; } body { background: url("https://evil.example/x.png"); }`;
  const evilRes = importUniversalPack(evilCss);
  assert.equal(evilRes.ok, false);
  if (!evilRes.ok) {
    assert.equal(evilRes.code, "E_CSS_EXTERNAL_URL_BLOCKED");
  }

  // Commented GLSL keywords inside CSS must not misclassify as raw GLSL
  const commentedCss = `/* Shadertoy fragColor palette */\n:root { --canvas: #111111; --ink: #eeeeee; --primary: #339cff; }`;
  const commentedRes = importUniversalPack(commentedCss);
  assert.equal(commentedRes.ok, true);
  if (commentedRes.ok) {
    assert.equal(commentedRes.format, "bb-theme-css");
    assert.ok(commentedRes.pack.tokens);
  }

  // Single-line @import must fail closed with E_CSS_EXTERNAL_URL_BLOCKED (not E_PACK_SCHEMA_INVALID)
  const bareImport = importUniversalPack('@import url("https://evil.example/x.css");');
  assert.equal(bareImport.ok, false);
  if (!bareImport.ok) {
    assert.equal(bareImport.code, "E_CSS_EXTERNAL_URL_BLOCKED");
  }

  // @layer / @supports wrapped palette tokens must still be extracted
  const layeredCss = `@layer theme { :root { --canvas: #12121a; --ink: #eef2ff; --primary: #38bdf8; } }`;
  const layeredRes = importUniversalPack(layeredCss, { fallbackName: "Layered Theme" });
  assert.equal(layeredRes.ok, true);
  if (layeredRes.ok) {
    assert.ok(layeredRes.pack.tokens);
    assert.equal(layeredRes.pack.tokens.light.canvas, "#12121a");
  }

  // codex-theme-v1 fallbackName must NOT override embedded codeThemeId
  const codexStr =
    'codex-theme-v1:{"codeThemeId":"tokyo-night","variant":"dark","theme":{"surface":"#1a1b26","ink":"#c0caf5","accent":"#7aa2f7"}}';
  const codexRes = importUniversalPack(codexStr, { fallbackName: "uploaded-file" });
  assert.equal(codexRes.ok, true);
  if (codexRes.ok) {
    assert.equal(codexRes.pack.name, "Codex tokyo-night");
  }
});

test("Composer particle engine mounts on [data-promptbox-shell], handles all 5 presets, respects IME/mobile/abort", () => {
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  const createdNodes: Array<Record<string, unknown>> = [];
  const headChildren: Array<Record<string, unknown>> = [];
  const bodyChildren: Array<Record<string, unknown>> = [];
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let drawCalls = 0;

  const mockCtx = {
    setTransform() {},
    clearRect() {},
    createRadialGradient() {
      return { addColorStop() {} };
    },
    fillRect() {
      drawCalls += 1;
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {
      drawCalls += 1;
    },
    stroke() {
      drawCalls += 1;
    },
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    ellipse() {},
    arc() {},
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
  };

  const composerListeners = new Map<string, Set<(e: Event) => void>>();
  const mockComposer = {
    isConnected: true,
    getBoundingClientRect() {
      return { left: 80, top: 620, width: 640, height: 84 };
    },
    addEventListener(type: string, fn: (e: Event) => void) {
      if (!composerListeners.has(type)) composerListeners.set(type, new Set());
      composerListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      composerListeners.get(type)?.delete(fn);
    },
    closest() {
      return null;
    },
  };

  const makeEl = (tag: string) => {
    const attrs = new Map<string, string>();
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      id: "",
      textContent: "",
      width: 0,
      height: 0,
      isConnected: false,
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      appendChild(child: Record<string, unknown>) {
        child.isConnected = true;
        return child;
      },
      addEventListener() {},
      removeEventListener() {},
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      getContext(kind: string) {
        return kind === "2d" ? mockCtx : null;
      },
      remove() {
        el.isConnected = false;
        const bi = bodyChildren.indexOf(el);
        if (bi >= 0) bodyChildren.splice(bi, 1);
        const hi = headChildren.indexOf(el);
        if (hi >= 0) headChildren.splice(hi, 1);
      },
    };
    createdNodes.push(el);
    return el;
  };

  const rootAttrs = new Map<string, string>();
  const rootProps = new Map<string, string>();
  let coarseMatch = false;

  try {
    (globalThis as unknown as { document: unknown }).document = {
      hidden: false,
      documentElement: {
        classList: { contains: () => true },
        style: {
          getPropertyValue: (k: string) => rootProps.get(k) ?? "",
          setProperty: (k: string, v: string) => rootProps.set(k, v),
          removeProperty: (k: string) => rootProps.delete(k),
        },
        setAttribute: (k: string, v: string) => rootAttrs.set(k, v),
        removeAttribute: (k: string) => rootAttrs.delete(k),
      },
      head: {
        appendChild(el: Record<string, unknown>) {
          el.isConnected = true;
          headChildren.push(el);
          return el;
        },
      },
      body: {
        prepend(el: Record<string, unknown>) {
          el.isConnected = true;
          bodyChildren.unshift(el);
          return el;
        },
        appendChild(el: Record<string, unknown>) {
          el.isConnected = true;
          bodyChildren.push(el);
          return el;
        },
      },
      getElementById(id: string) {
        return headChildren.find((e) => e.id === id) ?? null;
      },
      querySelector(sel: string) {
        if (sel === "[data-promptbox-shell]") return mockComposer;
        return null;
      },
      createElement: makeEl,
      addEventListener(type: string, fn: (...args: unknown[]) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: (...args: unknown[]) => void) {
        listeners.get(type)?.delete(fn);
      },
    };
    (globalThis as unknown as { window: unknown }).window = {
      devicePixelRatio: 1,
      matchMedia: (q: string) => ({
        matches: q.includes("pointer: coarse") ? coarseMatch : false,
        addEventListener() {},
        removeEventListener() {},
      }),
      addEventListener(type: string, fn: (...args: unknown[]) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: (...args: unknown[]) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent() {
        return true;
      },
    };
    let nextRafId = 1;
    (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = () =>
      nextRafId++;
    (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = () => {};

    const renderer = createComposerParticleRenderer();
    const baseCfg = createDefaultAtmosphereConfig();
    const theme = {
      canvas: [0.1, 0.1, 0.12] as [number, number, number],
      accent: [0.3, 0.6, 1] as [number, number, number],
      ink: [0.95, 0.95, 0.96] as [number, number, number],
      dark: true,
    };

    for (const preset of ["snow", "sakura", "rain", "firefly", "embers"] as const) {
      const cfg: AtmosphereConfig = {
        ...baseCfg,
        activePackId: `custom-${preset}`,
        savedPacks: [
          {
            ...structuredClone(BUILTIN_PACKS[0]!),
            id: `custom-${preset}`,
            layers: {
              ...structuredClone(BUILTIN_PACKS[0]!.layers),
              composerFx: {
                kind: "particles",
                preset,
                density: "gentle",
                surfaceAccumulation: true,
                edgeOverlay: "frost",
                caretInteraction: "normal",
              },
            },
          },
        ],
      };
      renderer.sync(cfg, theme);
      assert.equal(renderer.isActive(), true);
      drawCalls = 0;
      renderer.tick(0.033, 1.0);
      assert.ok(drawCalls > 0, `preset ${preset} should draw frames`);
    }

    // Trigger typing activity (sole `input` listener, zero `keydown` double-fire)
    const inputFns = composerListeners.get("input") ?? new Set();
    assert.equal(inputFns.size, 1);
    assert.equal(composerListeners.get("keydown")?.size ?? 0, 0);
    for (const fn of inputFns) {
      fn({ target: { selectionStart: 10, value: "hello world" } } as unknown as Event);
    }

    // Mobile coarse pointer disables particle canvas cleanly
    coarseMatch = true;
    renderer.sync(
      {
        ...baseCfg,
        activePackId: "mobile-snow",
        savedPacks: [
          {
            ...structuredClone(BUILTIN_PACKS[0]!),
            id: "mobile-snow",
            layers: {
              ...structuredClone(BUILTIN_PACKS[0]!.layers),
              composerFx: {
                kind: "particles",
                preset: "snow",
                density: "gentle",
                surfaceAccumulation: true,
                edgeOverlay: "frost",
                caretInteraction: "normal",
              },
            },
          },
        ],
      },
      theme,
    );
    assert.equal(renderer.isActive(), false);
    assert.equal(
      bodyChildren.some((n) => (n.getAttribute as (k: string) => string | null)("data-atmosphere-composer-canvas") === "true"),
      false,
    );

    // Composer-only pack (backdrop=none, frost=false, frame=off) MUST still emit mobile/a11y canvas hide guards
    const composerOnlyPack = {
      ...structuredClone(BUILTIN_PACKS[0]!),
      id: "composer-only-snow",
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
    const veilCss = compileAtmosphereVeilCss(
      { ...baseCfg, activePackId: "composer-only-snow", savedPacks: [composerOnlyPack] },
      composerOnlyPack,
    );
    assert.match(veilCss, /\[data-atmosphere-composer-canvas\]/);

    // G5-01 & G5-03 regression lock: desktop frost avoids triple-stacked sidebar opacity
    // and keeps perceptible showThrough, while mobile guard suppresses composer rim box-shadow & restores opaque sidebar.
    const frostedShaderPack = {
      ...structuredClone(BUILTIN_PACKS[0]!),
      id: "frosted-shader-regression",
      layers: {
        ...structuredClone(BUILTIN_PACKS[0]!.layers),
        backdrop: {
          kind: "shader" as const,
          dialect: "atmosphere" as const,
          preset: "aurora" as const,
          customGlsl: null,
          intensity: 0.82,
          speed: 0.5,
          tintMode: "theme-auto" as const,
          customColors: null,
        },
        frost: {
          enabled: true,
          showThrough: 0.42,
          canvasOpacity: 0.78,
          sidebarOpacity: 0.74,
          composerOpacity: 0.88,
          popoverOpacity: 0.94,
          blurPx: 14,
        },
      },
    };
    const rootVars = computeAtmosphereRootVars(baseCfg, frostedShaderPack);
    const canvasPct = Number.parseFloat(rootVars["--atmo-frost-canvas"] ?? "100");
    const sidebarPct = Number.parseFloat(rootVars["--atmo-frost-sidebar"] ?? "100");
    assert.ok(canvasPct <= 78 && canvasPct >= 58, `expected perceptible desktop canvas frost, got ${canvasPct}%`);
    assert.ok(sidebarPct <= 76 && sidebarPct >= 58, `expected perceptible desktop sidebar frost, got ${sidebarPct}%`);

    const auroraVeil = compileAtmosphereVeilCss(baseCfg, frostedShaderPack);
    assert.match(auroraVeil, /\[data-sidebar="panel"\],\s*:root\[data-atmosphere-active="true"\]\s+body\.bb-app-shell\s+\[data-sidebar="content"\]\s*\{\s*background-color:\s*transparent;/);
    assert.match(auroraVeil, /:root\[data-atmosphere-agent\]\s+\[data-promptbox-shell\]\s*\{\s*animation:\s*none\s*!important;\s*box-shadow:\s*none\s*!important;/);

    // Idle RAF optimization: composerActive=false + static backdrop => degraded_static (0 RAF)
    const sakuraCfg: AtmosphereConfig = { ...baseCfg, activePackId: "sakura-breeze" };
    assert.equal(
      evaluateEngineMode(sakuraCfg, {
        hidden: false,
        reducedMotion: false,
        coarseMobile: false,
        webglActive: false,
        composerActive: false,
      }),
      "degraded_static",
    );

    renderer.dispose();

    // Full mount + AbortSignal teardown removes every node cleanly
    coarseMatch = false;
    const ac = new AbortController();
    mountAtmosphereContentScript({
      pluginId: "atmosphere",
      generation: 1,
      signal: ac.signal,
    });
    ac.abort();
    assert.equal(bodyChildren.length, 0);
    assert.equal(headChildren.length, 0);
    assert.equal(rootAttrs.size, 0);
  } finally {
    (globalThis as unknown as { document: unknown }).document = origDocument;
    (globalThis as unknown as { window: unknown }).window = origWindow;
    (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = origRaf;
    (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = origCancelRaf;
  }
});

test("CLI `bb atmosphere import` ingests local .css, local .glsl, and GitHub blob URLs end-to-end", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "atmo-w2-cli-"));
  try {
    const db = new DatabaseSync(path.join(dir, "atmo.sqlite"));
    for (const sql of ATMOSPHERE_MIGRATIONS) db.exec(sql);
    const store = createAtmosphereStore(db as never);

    const cssPath = path.join(dir, "sample-skin.css");
    writeFileSync(
      cssPath,
      `:root { --canvas: #f8f9fb; --ink: #1b1f24; --primary: #2563eb; } .dark { --canvas: #12151b; --ink: #eef2f7; --primary: #60a5fa; }`,
      "utf8",
    );

    const glslPath = path.join(dir, "calm-wave.glsl");
    writeFileSync(
      glslPath,
      `void mainImage(out vec4 fragColor, in vec2 fragCoord) { fragColor = vec4(fragCoord / iResolution.xy, 0.5, 1.0); }`,
      "utf8",
    );

    let lastFetchedUrl = "";
    const mockFetch: typeof fetch = async (input) => {
      lastFetchedUrl = String(input);
      return new Response(
        JSON.stringify({
          version: 1,
          name: "Remote Sample",
          appearance: "dark",
          canvas: "#111218",
          accent: "#88c0d0",
          colors: { text: "#eceff4" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const cli = createAtmosphereCli({
      store,
      readConflicts: async () => [],
      readDetectedTheme: async () => ({ id: "Atmosphere-Pack" }),
      syncAndBroadcast: async () => {},
      fetchImpl: mockFetch,
    });

    const cssOut = await cli.run(["import", cssPath, "--apply", "--json"], {} as never);
    assert.equal(cssOut.exitCode, 0);
    const cssJson = JSON.parse(cssOut.stdout ?? "");
    assert.equal(cssJson.format, "bb-theme-css");
    assert.equal(cssJson.applied, true);

    const glslOut = await cli.run(["import", glslPath, "--json"], {} as never);
    assert.equal(glslOut.exitCode, 0);
    const glslJson = JSON.parse(glslOut.stdout ?? "");
    assert.equal(glslJson.format, "raw-glsl");

    const ghOut = await cli.run(
      [
        "import",
        "https://github.com/example-org/acme-themes/blob/main/themes/remote-sample.json",
        "--apply",
        "--json",
      ],
      {} as never,
    );
    assert.equal(ghOut.exitCode, 0);
    assert.equal(
      lastFetchedUrl,
      "https://raw.githubusercontent.com/example-org/acme-themes/main/themes/remote-sample.json",
    );

    // Minified 1-line CSS routes as inline CSS (exit 0), not URI scheme
    const minCssOut = await cli.run(
      ["import", "[data-promptbox-shell]:hover{opacity:0.95}", "--json"],
      {} as never,
    );
    assert.equal(minCssOut.exitCode, 0);

    // Whitespace-bearing forbidden URI scheme & 1-line @import must both fail closed with exit 3
    const jsSchemeOut = await cli.run(["import", "javascript:alert(1) // x", "--json"], {} as never);
    assert.equal(jsSchemeOut.exitCode, 3);
    const bareImportOut = await cli.run(
      ["import", '@import url("https://evil.example/x.css");', "--json"],
      {} as never,
    );
    assert.equal(bareImportOut.exitCode, 3);

    // Fetcher rejects direct GitHub blob with SSRF DNS failure
    const ssrfRes = await fetchRemotePackText(
      "https://github.com/example-org/acme/blob/main/theme.json",
      {
        lookupImpl: async () => [{ address: "127.0.0.1", family: 4 }],
        fetchImpl: mockFetch,
      },
    );
    assert.equal(ssrfRes.ok, false);
    if (!ssrfRes.ok) {
      assert.equal(ssrfRes.code, "E_FETCH_HOST_SCHEME_FORBIDDEN");
    }

    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
