import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ATMOSPHERE_AGENT_EVENT, ATMOSPHERE_STATE_EVENT } from "../lib/constants.ts";
import {
  isSafeBackdropDataUri,
  scanAndSanitizeT3Css,
} from "../lib/domain/css-sanitizer.ts";
import {
  assembleGlsl300Es,
  BUILTIN_SHADER_SOURCES,
  remapGlslLog,
} from "../lib/domain/glsl-assembler.ts";
import { validateGlslFragmentSource } from "../lib/domain/glsl-validator.ts";
import {
  BUILTIN_PACKS,
  createDefaultAtmosphereConfig,
  resolveActivePack,
} from "../lib/domain/pack-schema.ts";
import {
  BUILTIN_SVG_SCENES,
  compileAtmosphereVeilCss,
  computeAtmosphereRootVars,
} from "../lib/domain/veil-css.ts";
import { evaluateEngineMode } from "../lib/runtime/engine-loop.ts";
import { mountAtmosphereContentScript } from "../lib/runtime/mount.ts";

describe("Gate 4 Wave 1 Slice B — GLSL Sandbox, CSS Security, Veil/Mobile Guards & Mount Teardown", () => {
  it("blocks adversarial CSS comment/hex-escape/data-uri injection and GLSL multi-decl/block/sampler bypasses", () => {
    // 1. Trailing comment inside url(...)
    const commentBypass = scanAndSanitizeT3Css(
      `body { background: url("https://evil.example/leak.png" /*x*/); }`,
    );
    assert.equal(commentBypass.ok, false);

    // 2. Hex-escaped URL inside quotes
    const hexBypass = scanAndSanitizeT3Css(
      `body { background: url("\\68 \\74 \\74 \\70 \\73 \\3a \\2f \\2f \\65 \\76 \\69 \\6c \\2e \\63 \\6f \\6d "); }`,
    );
    assert.equal(hexBypass.ok, false);

    // 3. Newline/backslash CSS breakout in backdrop data-uri
    assert.equal(
      isSafeBackdropDataUri("data:image/svg+xml,foo\n);} body { background: url(https://evil.example/x); } /*", true),
      false,
    );
    assert.equal(isSafeBackdropDataUri("data:image/png;base64,iVBORw0KGgo=\\", false), false);
    assert.equal(isSafeBackdropDataUri("data:image/png;base64,iVBORw0KGgo=", false), true);

    // 4. GLSL multi-declarator, uniform block, and WebGL2 sampler bypasses
    assert.equal(
      validateGlslFragmentSource("uniform float u_time, u_secret; void main() {}").ok,
      false,
    );
    assert.equal(
      validateGlslFragmentSource("uniform EvilBlock { vec4 x; }; void main() {}").ok,
      false,
    );
    assert.equal(
      validateGlslFragmentSource("uniform sampler2DArray u_time; void main() {}").ok,
      false,
    );
    assert.equal(
      validateGlslFragmentSource("uniform isampler2D u_time; void main() {}").ok,
      false,
    );
    assert.equal(
      validateGlslFragmentSource("uniform struct Evil { float a; } u_secret; void main() {}").ok,
      false,
    );
    // All built-in SVG data URIs (also used as default image backdrop) must pass strict data-URI check.
    for (const [sceneId, uri] of Object.entries(BUILTIN_SVG_SCENES)) {
      assert.equal(isSafeBackdropDataUri(uri, false), true, `${sceneId} must pass image data-uri check`);
      assert.equal(isSafeBackdropDataUri(uri, true), true, `${sceneId} must pass svg data-uri check`);
    }
  });

  it("assembles all 6 built-in presets and all 3 external GLSL dialects into valid #version 300 es programs with preserved line alignment", () => {
    for (const [presetName, src] of Object.entries(BUILTIN_SHADER_SOURCES)) {
      const assembled = assembleGlsl300Es(src);
      assert.equal(assembled.ok, true, `built-in preset ${presetName} must assemble`);
      if (!assembled.ok) continue;
      assert.equal(assembled.dialect, "ambient");
      assert.ok(assembled.code.startsWith("#version 300 es"));
      assert.ok(assembled.code.includes("clamp(int(floor(x)), 0, 3)"));
    }

    const shadertoy = assembleGlsl300Es(`
      void mainImage(out vec4 fragColor, in vec2 fragCoord) {
        vec2 uv = fragCoord / iResolution.xy;
        fragColor = vec4(mix(uColorA, uColorB, uv.y), 1.0);
      }
    `);
    assert.equal(shadertoy.ok, true);
    if (shadertoy.ok) assert.equal(shadertoy.dialect, "shadertoy");

    const withStrippedLines = assembleGlsl300Es(
      "#version 300 es\nprecision highp float;\nuniform float u_time;\nvoid main() {\n  gl_FragColor = vec4(1.0);\n}",
    );
    assert.equal(withStrippedLines.ok, true);
    if (withStrippedLines.ok) {
      const lines = withStrippedLines.code.split("\n");
      // User line 4 (`void main() {`) must sit at index sourceLineOffset + 3 (1-based line sourceLineOffset + 4).
      assert.equal(lines[withStrippedLines.sourceLineOffset + 3], "void main() {");
    }

    assert.equal(
      remapGlslLog("ERROR: 0:105: undeclared identifier", 100),
      "ERROR: line 5: undeclared identifier",
    );
  });

  it("emits CSS-var-driven frost veil, box-shadow-only rim pulse, full mobile & reduced-transparency opaque floors, and zero RAF on static backdrops", () => {
    const fxPack = {
      ...structuredClone(BUILTIN_PACKS[0]!),
      id: "fx-test-shader",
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
        frost: {
          enabled: true,
          showThrough: 0.35,
          canvasOpacity: 0.82,
          sidebarOpacity: 0.78,
          composerOpacity: 0.88,
          popoverOpacity: 0.94,
          blurPx: 14,
        },
        frame: {
          sheen: { enabled: true, motion: "slow" as const, intensity: "subtle" as const },
          agentRim: {
            enabled: true,
            opacity: 0.75,
            reactiveStates: ["streaming", "waiting", "error"] as ("streaming" | "waiting" | "error")[],
          },
        },
      },
    };
    const cfg = {
      ...createDefaultAtmosphereConfig(),
      activePackId: fxPack.id,
      savedPacks: [fxPack],
    };
    const pack = resolveActivePack(cfg);
    const vars = computeAtmosphereRootVars(cfg, pack);
    assert.ok(vars["--atmo-frost-canvas"]);
    assert.equal(vars["--atmo-blur"], `${pack.layers.frost.blurPx}px`);

    const css = compileAtmosphereVeilCss(cfg, pack);
    assert.ok(css.includes("--atmo-frost-canvas"));
    assert.ok(css.includes("@media (max-width: 767.98px), (pointer: coarse)"));
    assert.ok(css.includes("@media (prefers-reduced-transparency: reduce)"));
    assert.ok(!css.includes("filter: brightness("), "rim pulse must not use filter on promptbox shell");

    assert.equal(compileAtmosphereVeilCss({ ...cfg, muted: true }, pack), "");

    // Static CSS backdrop with composerFx=none must NOT run RAF loop.
    const staticPack = {
      ...structuredClone(BUILTIN_PACKS[0]!),
      id: "static-only",
      layers: {
        ...structuredClone(BUILTIN_PACKS[0]!.layers),
        backdrop: { kind: "texture" as const, filter: "scanlines" as const, opacity: 0.2 },
        composerFx: { kind: "none" as const },
      },
    };
    const staticCfg = { ...cfg, activePackId: "static-only", savedPacks: [staticPack] };
    assert.equal(
      evaluateEngineMode(staticCfg, { hidden: false, reducedMotion: false, coarseMobile: false }),
      "degraded_static",
    );
    // Quarantined/unavailable WebGL on shader pack with composerFx=none must also pause RAF.
    assert.equal(
      evaluateEngineMode(cfg, {
        hidden: false,
        reducedMotion: false,
        coarseMobile: false,
        webglActive: false,
      }),
      "degraded_static",
    );
  });

  it("mounts contentScript DOM/style nodes, handles Agent & pack events, rejects stale cold-start hydration, and removes 100% resources synchronously on signal.abort()", async () => {
    // Minimal deterministic DOM harness for verifying Truth 3 without external DOM dependencies.
    const attrs = new Map<string, string>();
    const rootStyleProps = new Map<string, string>();
    const elementsById = new Map<string, MockEl>();
    const bodyChildren: MockEl[] = [];
    const headChildren: MockEl[] = [];
    const windowListeners = new Map<string, Set<(e: Event) => void>>();
    const docListeners = new Map<string, Set<(e: Event) => void>>();
    const rafTimers = new Map<number, boolean>();
    let nextRafId = 1;
    let observerDisconnected = false;
    let takeRecordsCalls = 0;
    let styleWriteCount = 0;

    class MockEl {
      tagName: string;
      id = "";
      textContent = "";
      style: Record<string, string> & {
        setProperty?: (k: string, v: string) => void;
        removeProperty?: (k: string) => void;
      } = {};
      dataset: Record<string, string> = {};
      isConnected = false;
      private attrMap = new Map<string, string>();
      private parentList: MockEl[] | null = null;
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      setAttribute(k: string, v: string) {
        this.attrMap.set(k, v);
      }
      getAttribute(k: string) {
        return this.attrMap.get(k) ?? null;
      }
      getContext() {
        return null; // Simulate headless/no-WebGL2 fallback path
      }
      attach(list: MockEl[], prepend = false) {
        this.parentList = list;
        this.isConnected = true;
        if (prepend) list.unshift(this);
        else list.push(this);
        if (this.id) elementsById.set(this.id, this);
      }
      remove() {
        if (this.parentList) {
          const idx = this.parentList.indexOf(this);
          if (idx >= 0) this.parentList.splice(idx, 1);
          this.parentList = null;
        }
        this.isConnected = false;
        if (this.id && elementsById.get(this.id) === this) elementsById.delete(this.id);
      }
    }

    let resolveFetch!: (val: Response) => void;
    const prevGlobals = {
      document: globalThis.document,
      window: globalThis.window,
      fetch: globalThis.fetch,
      requestAnimationFrame: globalThis.requestAnimationFrame,
      cancelAnimationFrame: globalThis.cancelAnimationFrame,
      MutationObserver: globalThis.MutationObserver,
      CustomEvent: globalThis.CustomEvent,
      getComputedStyle: globalThis.getComputedStyle,
    };

    try {
      const mockDoc = {
        hidden: false,
        documentElement: {
          classList: { contains: (c: string) => c === "dark" },
          style: {
            getPropertyValue: (k: string) => rootStyleProps.get(k) ?? "",
            setProperty: (k: string, v: string) => {
              styleWriteCount += 1;
              rootStyleProps.set(k, v);
            },
            removeProperty: (k: string) => rootStyleProps.delete(k),
          },
          setAttribute: (k: string, v: string) => attrs.set(k, v),
          removeAttribute: (k: string) => attrs.delete(k),
        },
        head: {
          appendChild: (el: MockEl) => {
            el.attach(headChildren, false);
            return el;
          },
        },
        body: {
          prepend: (el: MockEl) => el.attach(bodyChildren, true),
        },
        createElement: (tag: string) => new MockEl(tag),
        getElementById: (id: string) => elementsById.get(id) ?? null,
        addEventListener: (t: string, fn: (e: Event) => void) => {
          if (!docListeners.has(t)) docListeners.set(t, new Set());
          docListeners.get(t)!.add(fn);
        },
        removeEventListener: (t: string, fn: (e: Event) => void) => {
          docListeners.get(t)?.delete(fn);
        },
      };

      const mockWindow = {
        localStorage: { getItem: () => null, setItem: () => {} },
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
        addEventListener: (t: string, fn: (e: Event) => void) => {
          if (!windowListeners.has(t)) windowListeners.set(t, new Set());
          windowListeners.get(t)!.add(fn);
        },
        removeEventListener: (t: string, fn: (e: Event) => void) => {
          windowListeners.get(t)?.delete(fn);
        },
        dispatchEvent: (ev: Event) => {
          for (const fn of windowListeners.get(ev.type) ?? []) fn(ev);
          return true;
        },
      };

      Object.assign(globalThis, {
        document: mockDoc,
        window: mockWindow,
        getComputedStyle: () => ({ getPropertyValue: () => "" }),
        requestAnimationFrame: () => {
          const id = nextRafId++;
          rafTimers.set(id, true);
          return id;
        },
        cancelAnimationFrame: (id: number) => {
          rafTimers.delete(id);
        },
        MutationObserver: class {
          observe() {}
          takeRecords() {
            takeRecordsCalls += 1;
            return [];
          }
          disconnect() {
            observerDisconnected = true;
          }
        },
        fetch: () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      });

      const fxPack = {
        ...structuredClone(BUILTIN_PACKS[0]!),
        id: "mounted-fx",
        layers: {
          ...structuredClone(BUILTIN_PACKS[0]!.layers),
          backdrop: { kind: "texture" as const, filter: "scanlines" as const, opacity: 0.2 },
          frost: {
            enabled: true,
            showThrough: 0.3,
            canvasOpacity: 0.85,
            sidebarOpacity: 0.82,
            composerOpacity: 0.9,
            popoverOpacity: 0.94,
            blurPx: 12,
          },
        },
      };
      const fxConfig = {
        ...createDefaultAtmosphereConfig(),
        activePackId: fxPack.id,
        savedPacks: [fxPack],
        updatedAt: 10,
      };
      const ac = new AbortController();
      mountAtmosphereContentScript({ pluginId: "atmosphere", generation: 1, signal: ac.signal });
      mockWindow.dispatchEvent(new CustomEvent(ATMOSPHERE_STATE_EVENT, { detail: fxConfig }));

      // Mounted state assertions: backdrop div + veil style + root vars + data attributes present.
      assert.equal(attrs.get("data-atmosphere-active"), "true");
      assert.equal(attrs.get("data-atmosphere-agent"), "idle");
      assert.equal(bodyChildren.length, 1);
      assert.equal(bodyChildren[0]!.getAttribute("data-atmosphere-backdrop"), "true");
      assert.ok(elementsById.has("bb-atmosphere-veil"));
      assert.ok(rootStyleProps.has("--atmo-blur"));

      // Re-applying identical config must not rewrite root inline style properties (prevents observer feedback loop).
      const writesAfterMount = styleWriteCount;
      mockWindow.dispatchEvent(
        new CustomEvent(ATMOSPHERE_STATE_EVENT, {
          detail: { ...fxConfig, updatedAt: 12 },
        }),
      );
      assert.equal(styleWriteCount, writesAfterMount);
      assert.ok(takeRecordsCalls >= 1);

      // Dispatch Agent streaming event -> root attribute updates synchronously.
      mockWindow.dispatchEvent(
        new CustomEvent(ATMOSPHERE_AGENT_EVENT, {
          detail: { state: "streaming", workingCount: 1, waitingCount: 0, errorCount: 0 },
        }),
      );
      assert.equal(attrs.get("data-atmosphere-agent"), "streaming");

      // Dispatch newer local mute update BEFORE slow initial getConfig resolves.
      mockWindow.dispatchEvent(
        new CustomEvent(ATMOSPHERE_STATE_EVENT, {
          detail: { ...createDefaultAtmosphereConfig(), muted: true, updatedAt: 500 },
        }),
      );
      assert.equal(attrs.get("data-atmosphere-active"), "muted");

      // Slow cold-start fetch resolves with STALE unmuted config (updatedAt: 100) -> MUST be ignored!
      resolveFetch(
        new Response(
          JSON.stringify({
            ok: true,
            result: { ...createDefaultAtmosphereConfig(), muted: false, updatedAt: 100 },
          }),
          { status: 200 },
        ),
      );
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(attrs.get("data-atmosphere-active"), "muted", "stale hydration must not overwrite newer local update");

      // Abort signal -> 100% synchronous teardown of DOM, styles, root vars, listeners, observers, RAF.
      ac.abort();
      assert.equal(bodyChildren.length, 0);
      assert.equal(headChildren.length, 0);
      assert.equal(rootStyleProps.size, 0);
      assert.equal(attrs.has("data-atmosphere-active"), false);
      assert.equal(attrs.has("data-atmosphere-agent"), false);
      assert.equal(observerDisconnected, true);
      assert.equal(windowListeners.get(ATMOSPHERE_STATE_EVENT)?.size ?? 0, 0);
      assert.equal(windowListeners.get(ATMOSPHERE_AGENT_EVENT)?.size ?? 0, 0);
      assert.equal(rafTimers.size, 0);
    } finally {
      Object.assign(globalThis, prevGlobals);
    }
  });
});
