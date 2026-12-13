# Living Spec · Backdrop (WebGL2/Gradient/Image/SVG/Texture), Frost Veil, T3 CSS Injector & Agent Reactive Rim

> Capability ID: `backdrop-frost-and-frame` · Gate 4 Wave 1 (Slice B)
> Upstream contracts: [`CONSTITUTION.md`](../CONSTITUTION.md) · [`DESIGN.md`](../DESIGN.md) · [`ARCHITECTURE.md`](../ARCHITECTURE.md)

## Purpose & Primitives

Delivers the complete browser-side runtime compositor (`P1`, `P3`, `P5`) and Wave 1 Studio layer controls (`P6`) inside BB's app shell:
- Multi-mode `backdrop` renderer (`shader` with 3-dialect WebGL2 adapter + GPU frame-time quarantine, `gradient`, `image`, `svg`, `texture`)
- BB-verified `frost` veil stylesheet (`color-mix` translucency, composer progressive blur, hard mobile `@media (max-width: 767.98px)` opaque anti-bleed floor)
- Sanitized T3 translated CSS injection (`adoptedStyleSheets` / scoped `<style>` with runtime `CSSStyleSheet` safety strip)
- `frame` layer (moving Frame Sheen + Somnus-style SVG Agent-reactive streaming/waiting/error border trail)
- Wave 1 Studio UI (`AtmosphereStudio.tsx` + `PackGrid.tsx` + `ImportPackPanel.tsx` + `LayerControls.tsx` + `BackdropLayerTab.tsx`) using 100% `@bb-ui/*` primitives

- **Exclusive Write Scope (Slice B)**:
  - `lib/domain/glsl-validator.ts`, `lib/domain/glsl-assembler.ts` (new — zero-IO 3-dialect GLSL validator & `#version 300 es` assembler + line remapper for `atmosphere` / `shadertoy` / `ambient`)
  - `lib/domain/veil-css.ts` (new — pure zero-IO compiler for CSS-var-driven BB frost veil CSS, frame sheen/rim CSS, gradient/image/texture/SVG backdrop styles, and mobile/reduced-transparency opaque guards)
  - `lib/runtime/glsl-probe.ts`, `lib/runtime/webgl-backdrop.ts` (new — isolated offscreen GLSL probe + single WebGL2 context renderer with pixel-budget scaling, `webglcontextlost`/`webglcontextrestored` recovery, and GPU `>50ms` quarantine)
  - `lib/runtime/dom-compositor.ts` (new — manages `[data-atmosphere-backdrop]`, veil `<style>`, CSSOM-filtered T3 `<style>`, root CSS vars, and live `culori`-parsed host theme colors with exact-once teardown)
  - `lib/runtime/mount.ts`, `lib/runtime/engine-loop.ts` (wire `dom-compositor` + `webgl-backdrop` into single RAF loop, `MediaQueryList` listeners, `#bb-app-theme` observer, and stale-hydration guards)
  - `components/AtmosphereStudio.tsx`, `components/ImportPackPanel.tsx`, `components/LayerControls.tsx`, `components/BackdropLayerTab.tsx`, `components/AtmosphereAgentBridge.tsx` (100% `@bb-ui/*`, IME-safe, keepalive flush on `pagehide`, always-mounted realtime sync)
  - `test/slice-b-compositor-and-glsl.test.ts` (new — behavior tests for 3-dialect GLSL assembly, veil/mobile CSS invariants, frame/rim styles, and compositor lifecycle)

## Behavior & Edge Cases

1. **Single-Context 3-Dialect WebGL2 Backdrop (`lib/domain/glsl-assembler.ts` + `lib/runtime/webgl-backdrop.ts`)**:
   - Wraps user/built-in shaders into valid `#version 300 es` fragment programs with unified uniforms (`u_time`/`iTime`, `u_resolution`/`iResolution`, `u_accent`/`uColorA..C`/`u_palette[4]`, `u_surface`/`u_canvas`, `u_ink`, `u_dark`, `u_agentState`/`u_activity`/`u_agents[16]`/`u_ripples[12]`) plus Ambient helper functions (`hash21`, `noise`, `fbm`, `toP`, `pal`, `ramp`).
   - Built-in presets (`aurora`, `flow`, `nebula`, `waves`, `silk`, `contours`) render cleanly out-of-the-box with zero external assets.
   - Enforces pixel-budget downscaling (`<= 600k px` at 30 FPS default), releases GPU context via `WEBGL_lose_context` on teardown or backdrop switch, auto-falls back to CSS gradient on `webglcontextlost` or missing WebGL2, and quarantines custom shaders that stall `> 50ms/frame` across 3 consecutive frames.
   - Exposes pure compile-test helper so Studio's Custom GLSL editor unlocks **Save & Activate** only after a real compile check passes.
2. **BB-Verified Frost Veil & Mobile Safety (`lib/domain/veil-css.ts`)**:
   - Emits static stylesheet targeting BB's verified shell (`body.bb-app-shell`, `[data-framed]`, `[data-sidebar="sidebar"]`, `[data-radix-popper-content-wrapper]`, `.sticky.bottom-0:has([data-follow-up-composer])`) driven by CSS custom properties (`--atmo-keep`, `--atmo-blur`, `--atmo-frost-*`) so slider drag never rebuilds CSS.
   - Under `@media (max-width: 767.98px)`, locks `--canvas`/`--background`/`--sidebar`/`--popover` to `100%` opaque and hides heavy backdrop canvas to prevent mobile drawer text bleed-through.
   - Under `@media (prefers-reduced-motion: reduce)` or `prefers-reduced-transparency: reduce`, disables motion and blur cleanly.
3. **Frame Sheen & Agent Reactive Rim (`P5`)**:
   - Consumes `data-atmosphere-agent` (`idle` | `streaming` | `waiting` | `error`) published by `AtmosphereAgentBridge`.
   - Renders low-overhead CSS border sheen and animated rim trail around `[data-promptbox-shell]` / app frame when enabled and not yielded by conflict override.
4. **Studio UX & Input Craft (`P6`, `DESIGN.md`)**:
   - Candidate A layout: Header (Active Theme badge + Master Mute Switch + Import/Export toggle) → Conditional Conflict Banner → Scene Pack Grid (5 built-ins + saved packs, delete with confirmation) → Collapsible `Customize Layers` (`TabsList` using `min-h-8 h-auto`, tabs: Backdrop / Frost / Frame / Composer).
   - Debounced slider edits (`200ms`) flush synchronously on unmount and `pagehide` (`WEB-002`); CJK IME composition guard on text inputs; non-clamping raw hex draft until blur/submit.

## Verification Contract

- **Truths**:
  1. `assembleGlsl300Es` generates syntactically complete `#version 300 es` programs for all 3 dialects (`atmosphere`, `shadertoy`, `ambient`) with line-offset remapping, and rejects invalid/unsafe sources fail-closed.
  2. `compileAtmosphereVeilCss` always emits opaque mobile fallback (`@media (max-width: 767.98px)`), reduced-motion guard, and valid `color-mix` translucency while respecting `yieldedSlots` and `muted`.
  3. `mountAtmosphereContentScript` mounts backdrop/veil/T3 CSS/rim DOM nodes and removes 100% of plugin-owned DOM elements, `<style>` tags, observers, and RAF handles synchronously on `signal.abort()`.
  4. Studio UI renders all packs, Import/Export panel (T3 JSON / `bb-fx-pack-v1` / `codex-theme-v1:` / HTTPS URL), and Layer controls using 100% `@bb-ui/*` primitives (`sync-bb-ui --check` 0 drift) and zero root SDK imports (`depcruise` 0 violations).
- **Artifacts**:
  - `lib/domain/glsl-assembler.ts`
  - `lib/domain/veil-css.ts`
  - `lib/runtime/webgl-backdrop.ts`
  - `lib/runtime/dom-compositor.ts`
  - Updated `lib/runtime/mount.ts`, `lib/runtime/engine-loop.ts`
  - Updated `components/AtmosphereStudio.tsx`, new `components/ImportPackPanel.tsx`, `components/LayerControls.tsx`
  - `test/slice-b-compositor-and-glsl.test.ts`
- **Wiring**:
  - `mount.ts` connects `dom-compositor.ts` + `webgl-backdrop.ts` to `createSingleLoopController` and live `#bb-app-theme` + `ATMOSPHERE_AGENT_EVENT` listeners.
  - `AtmosphereStudio.tsx` wires `ImportPackPanel` and `LayerControls` to real `atmosphereRpcContract` methods (`importPack`, `fetchRemotePack`, `savePack`, `deletePack`, `exportShareCode`) and flushes pending edits with `keepalive: true` on unmount/`pagehide`.
- **Applicable Adversarial Invariants**:
  - Domain 2 (Identity & Env Switch Isolation — pack switch & `AbortSignal` zero-leak cleanup)
  - Domain 4 (Cross-Runtime Transport & Policy — strict `@get-bb/plugin-sdk/app`, `contentScripts.register`)
  - Domain 5 (Failure, Interruption & Lifecycle — WebGL context-loss fallback + GPU quarantine + `pagehide` flush)
  - Domain 6 (Presentation & Output SSOT — 100% `@bb-ui/*`, mobile opaque guard, flexible `min-h-8 h-auto` TabsList)

## Decision Log

- `2026-12-07`: Kept all GLSL assembly and veil CSS generation inside pure zero-IO `lib/domain/` modules (`glsl-assembler.ts`, `veil-css.ts`) so `node:test` verifies shader dialect wrapping, mobile opaque guards, and yielded-slot suppression deterministically without DOM mocks.
- `2026-12-07`: Adopted `notpritam/bb-plugin-glass`'s pixel-budget scaling (`<= 600k px`) and `brsbl/ambient`'s `>50ms` frame-stall quarantine inside `webgl-backdrop.ts` so heavy community shaders degrade safely instead of freezing BB.
