# Living Spec · Universal Upstream Ingestion & Composer Particle Engine

> Capability ID: `universal-ingestion-and-composer-particles` · Gate 4 Wave 2 (Final Gate 4 Wave)
> Upstream contracts: [`CONSTITUTION.md`](../CONSTITUTION.md) · [`DESIGN.md`](../DESIGN.md) · [`DX-SPEC.md`](../DX-SPEC.md) · [`ARCHITECTURE.md`](../ARCHITECTURE.md)

## Purpose & Primitives

Aligns Atmosphere strictly with its consumer-first positioning: zero third-party author adaptation required. Consumes existing T3 Code themes, BB `theme.css` themes, BB Glass/Ambient/Shadertoy GLSL shaders, and GitHub links through one unified importer, while absorbing the last remaining high-frequency BB visual plugin capability (composer-anchored interactive particle physics) into the shared single-RAF compositor and cutting speculative hardcoded `pixelScene` widgets.

- **Exclusive Scope (Wave 2)**:
  - **Cut hardcoded `pixelScene`**: Remove `composerFx.kind === "pixelScene"` from `lib/domain/pack-schema.ts`; add optional fail-closed `extraCss` for tokenless CSS overlays (e.g., standalone T3 `theme.css`).
  - **Universal Upstream Ingestion**:
    - `lib/domain/css-pack-importer.ts` (new — pure zero-IO importers for raw BB/T3 `theme.css` stylesheets and raw 3-dialect GLSL shaders)
    - `lib/domain/codex-adapter.ts` (extend `importUniversalPack` with `"raw-glsl"` & `"bb-theme-css"` formats and `fallbackName` support without overriding embedded theme titles)
    - `server/pack-fetcher.ts` (safe GitHub `/blob/` and `/raw/` URL rewrite to `raw.githubusercontent.com` + filename/folder `filenameHint`, still passing full HTTPS + DNS SSRF + 256 KiB + timeout checks)
    - `server/contract.ts`, `server.ts`, `server/cli.ts` (wire new formats and filename hints end-to-end through RPC and `bb atmosphere import`)
  - **Composer Particle Engine Runtime**:
    - `lib/runtime/composer-particles.ts` (new — single-canvas Canvas 2D renderer driven by pure `lib/domain/particle-sim.ts` for `snow`, `sakura`, `rain`, `firefly`, `embers` over `[data-promptbox-shell]` / `[data-promptbox]`, with rounded-corner surface accumulation, corner edge overlays, IME-safe caret impulse, scroll-up dim, and clean re-anchoring across BB thread switches)
    - `lib/runtime/dom-compositor.ts`, `lib/runtime/engine-loop.ts`, `lib/runtime/mount.ts`, `lib/domain/veil-css.ts` (mount/tick/teardown composer particles inside the single RAF loop with zero idle ticks when composer is absent, inject `extraCss`, hide composer canvas on mobile/reduced-motion)
  - **Studio Controls & Verification**:
    - `components/ComposerLayerTab.tsx` (new — 100% `@bb-ui/*` controls for composer particle preset, density, accumulation, edge overlay, and caret interaction)
    - `components/LayerControls.tsx`, `components/ImportPackPanel.tsx`
    - `test/wave2-ingestion-and-particles.test.ts` (new — behavior-first + zero-mock seam tests)

## Behavior & Edge Cases

1. **GitHub Blob/Raw URL Normalization (`server/pack-fetcher.ts`)**:
   - Rewrites `https://github.com/<owner>/<repo>/blob/<ref>/<path>` and `https://github.com/<owner>/<repo>/raw/<ref>/<path>` to `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>` before executing the existing `validateRemotePackUrl` + `dns.lookup(..., { all: true })` SSRF + `redirect: "manual"` + 256 KiB + 8s timeout pipeline.
   - Rejects path traversal (`..`), credentials, non-HTTPS schemes, and non-public IPs fail-closed (`E_FETCH_HOST_SCHEME_FORBIDDEN`).
   - Derives `filenameHint` from the basename (falling back to parent directory or repository name when filename is generic like `theme.css`, `index.json`, `style.css`, or `shader.glsl`).
2. **Raw GLSL & BB/T3 `theme.css` Auto-Ingestion (`lib/domain/css-pack-importer.ts`)**:
   - Raw GLSL pasted or fetched via URL/file auto-detects `atmosphere` (`void main`), `shadertoy` (`void mainImage`), or `ambient` (`vec3 scene`), enforces `validateGlslFragmentSource` fail-closed (blocking `sampler*`, `#include`, `uniform struct`/blocks, non-whitelisted uniforms), and wraps into an `AtmospherePackV1` with `tokens: null` and subtle frost enabled.
   - Raw BB or standalone T3 `theme.css` passes `scanAndSanitizeT3Css` fail-closed (`E_CSS_EXTERNAL_URL_BLOCKED`), extracts light (`:root`, `.light`, `:root:not(.dark)`) and dark (`.dark`, `[data-theme="dark"]`, `@media (prefers-color-scheme: dark)`) custom properties (`hex`/`rgb`/`hsl`/`oklch`), derives WCAG-AA verified `PaletteTokens` when core palette tokens exist, or keeps `tokens: null` + stores sanitized CSS in `extraCss` for pure visual overlays like `blueprint/theme.css`.
3. **Composer Particle Engine (`lib/runtime/composer-particles.ts`)**:
   - Attaches a fixed `pointer-events: none` `<canvas data-atmosphere-composer-canvas="true">` (`z-index: 15`, strictly below popovers/modals) aligned to `[data-promptbox-shell]` / `[data-promptbox]` / `[data-follow-up-composer]`, extending `96px` above the top rim so particles drift naturally onto the rounded top edge without modifying composer overflow or React subtree.
   - Drives all 5 physics profiles (`snow`, `sakura`, `rain`, `firefly`, `embers`) from pure `particle-sim.ts`, respects live light/dark host colors, dims smoothly when the message pane is scrolled up (`>120px` from bottom), and triggers `applyCaretImpulse` on non-IME typing (`!e.isComposing && e.keyCode !== 229`).
   - Completely halts RAF, disconnects observers, and removes the canvas on `muted`, `yieldedSlots.includes("composerFx")`, `composerFx.kind === "none"`, `(max-width: 767.98px), (pointer: coarse)` when `mobileDegrade` is true, `prefers-reduced-motion: reduce`, or `AbortSignal` teardown.

## Verification Contract

- **Truths**:
  1. `atmospherePackV1Schema` rejects removed `pixelScene` payloads and rejects external fetch URLs inside `extraCss` fail-closed.
  2. `importUniversalPack` parses real BB `theme.css` (e.g. `bb-theme-codex/theme.css`), standalone T3 `theme.css` (`blueprint/theme.css`), and raw GLSL across all 3 dialects (`atmosphere`, `shadertoy`, `ambient`) while failing closed on unsafe CSS/GLSL.
  3. `normalizeRemotePackUrl` + `fetchRemotePackText` safely converts GitHub `blob`/`raw` URLs to `raw.githubusercontent.com`, rejects traversal/SSRF, and returns a clean `filenameHint`.
  4. `createComposerParticleRenderer` mounts/ticks/dims/reacts to non-IME typing on `[data-promptbox-shell]` inside the single RAF loop, runs 0 RAF ticks when no composer or shader is active, and leaves 0 orphan DOM nodes/observers/listeners on `signal.abort()`.
  5. Studio `Composer` tab and `ImportPackPanel` use 100% `@bb-ui/*` primitives (`sync-bb-ui --check` 0 drift, 0 raw HTML form controls).
- **Artifacts**:
  - `lib/domain/glsl-importer.ts`
  - `lib/domain/css-pack-importer.ts`
  - `lib/runtime/composer-particles.ts`
  - `lib/runtime/composer-particles-draw.ts`
  - `components/ComposerLayerTab.tsx`
  - `server/pack-url.ts`
  - Updated `lib/domain/pack-schema.ts`, `lib/domain/codex-adapter.ts`, `lib/domain/veil-css.ts`
  - Updated `server/pack-fetcher.ts`, `server/contract.ts`, `server.ts`, `server/cli.ts`
  - Updated `lib/runtime/dom-compositor.ts`, `lib/runtime/engine-loop.ts`, `lib/runtime/mount.ts`
  - Updated `components/LayerControls.tsx`, `components/ImportPackPanel.tsx`
  - `test/wave2-ingestion-and-particles.test.ts`
- **Wiring**:
  - `dom-compositor.ts` owns `composerParticles`, injects `extraCss`, and forwards `onComposerActiveChange` to `engine-loop.ts`.
  - `server.ts` and `server/cli.ts` pass `filenameHint` as `fallbackName` into `importUniversalPack`.
  - `LayerControls.tsx` mounts `ComposerLayerTab.tsx` inside the `composerFx` tab.
- **Applicable Adversarial Invariants**:
  - Domain 1 (Authz, Trust & Indirect Scope — GitHub URL rewrite traversal/SSRF check, fail-closed `extraCss` and raw GLSL sandbox)
  - Domain 2 (Identity & Env Switch Isolation — composer re-anchoring across BB thread switches, `AbortSignal` zero-leak cleanup)
  - Domain 3 (Cross-Boundary Contract SSOT — `importFormatSchema` shared across RPC/domain/UI)
  - Domain 5 (Failure, Interruption & Lifecycle — 0 RAF when composer absent/muted/mobile/reduced-motion, IME composition protection)
  - Domain 6 (Presentation & Output SSOT — 100% `@bb-ui/*`, mobile opaque & canvas-hidden guards)

## Decision Log

- `2026-12-08`: Human approved cutting Wave 3 (`pixelScene` hardcoded widgets) so Atmosphere stays a pure consumer-first runtime for existing T3 Code themes and BB visual plugin ecosystems rather than inventing proprietary third-party widget formats.
- `2026-12-08`: Added optional `extraCss` on `AtmospherePackV1` (subject to the exact same `superRefine` CSS security gate as `tokens.translatedCss`) so standalone visual CSS overlays like `Dave93/t3code-themes/themes/blueprint/theme.css` preserve the user's active BB color theme untouched instead of overwriting it with default palette tokens.
- `2026-12-08`: Mounted `[data-atmosphere-composer-canvas]` as a fixed `pointer-events: none` body overlay (`z-index: 15`) tracked to `[data-promptbox-shell]` geometry rather than injecting inside the shell, avoiding `overflow: hidden` clipping of top-edge particle drift and preventing React tree interference.
