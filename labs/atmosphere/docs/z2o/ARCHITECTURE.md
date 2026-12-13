# Atmosphere (`plugins/atmosphere`) — Technical Architecture & Guardrails

> Canonical Gate 3 architecture specification for `plugins/atmosphere/`.
> Upstream contracts: [`CONSTITUTION.md`](./CONSTITUTION.md) (Gate 1, signed) · [`DESIGN.md`](./DESIGN.md) & [`DX-SPEC.md`](./DX-SPEC.md) (Gate 2, signed).
> Living documentation rule: Any change altering schemas, module boundaries, RPC/CLI contracts, BB host hooks, or `@bb-ui/*` wiring MUST update this file in the same change.

---

## 1. Open-Source Reuse-vs-Build Audit

Every dependency is audited against our permissive license law (`MIT | Apache-2.0 | BSD-2-Clause | BSD-3-Clause | ISC | 0BSD | CC0-1.0`) before custom code is written:

| Subsystem | Decision | Chosen Library / Module | License | Rationale |
| :--- | :--- | :--- | :--- | :--- |
| UI Primitives | **Reuse** | Root `packages/bb-ui` mirrored via `bb-ui.json` + `scripts/sync-bb-ui.mjs` | MIT / Host-native | Guarantees native BB DOM tokens & automatic compatibility with `chatgpt-skin` and third-party skins. |
| Schema & RPC Validation | **Reuse** | `zod@^4.3.6` + `@get-bb/plugin-sdk` (`0.6.255`) | MIT | Single version parity across `euanguo-plugins`; runtime-validated RPC/CLI/storage boundaries. |
| Color Space Conversion & WCAG Math | **Reuse** | `culori` (tree-shaken subpath imports from `culori/fn`) | MIT | Exact color parser used by T3 Code (`oklch`, `oklab`, `display-p3`, `hsl`, `rgb` -> sRGB Hex + luminance/contrast). |
| Persistence & Realtime Sync | **Reuse** | BB native `bb.storage.database()` (SQLite via `better-sqlite3`) + `bb.realtime` | MIT (Host) | Zero extra daemons; transactional KV/pack persistence with corrupt-payload backup. |
| CSS / AST Sanitizer & Translator | **Reuse + Structured Parser** | `@csstools/css-tokenizer@^4.0.3` + `@csstools/css-parser-algorithms@^4.0.3` inside `lib/domain/css-sanitizer.ts` | MIT | 77 KB zero-dep W3C CSS Syntax L3 parser + selector-list AST filter (avoids `css-tree` 2.2 MB bloat and `postcss` Node-core refs while curing CSS Nesting & `:is()` collateral drops; see [BB vs T3 Architecture](../../BB_VS_T3_THEME_ARCHITECTURE.md)). |
| WebGL2 + Canvas 2D FX Engine | **Build (Tiny Runtime)** | `lib/runtime/engine-loop.ts` + `webgl-backdrop.ts` + `composer-particles.ts` | MIT (Owned) | Avoids 500 KB+ `three`/`pixi.js` overhead; enforces single RAF loop, single WebGL2 context, `dt <= 0.05s`, and clean generation disposal. |
| Day-1 Anti-Rot Gates (Dev-Only) | **Reuse (Dev)** | `knip` (ISC), `dependency-cruiser` (MIT), `typescript` (Apache-2.0), `node:test` (MIT) | ISC / MIT / Apache-2.0 | Strictly `devDependencies` (never bundled into runtime); enforces DAG, zero cycles, zero phantom imports, and license compliance. |

---

## 2. Multi-Option ADR Trade-Offs

### ADR-001: Runtime Mounting Split (`contentScripts` + Zero-DOM Agent Bridge vs Full React Overlay vs Static Theme CSS)
- **Context & Quality Attributes**: Clean teardown on plugin reload/disable/page unload, zero React render storms on 30 FPS animations, real-time BB Agent thread status (`experimental_useSidebarThreads()`), and official BB SDK compliance.
- **Options Considered**:
  | Option | Strengths | Risks / Failure Modes | Reversibility |
  | :--- | :--- | :--- | :--- |
  | A. Hybrid Dual-Track: `app.contentScripts.register` for all DOM/Canvas/WebGL2/RAF + zero-DOM `experimental_appOverlay` (`AtmosphereAgentBridge`) forwarding `experimental_useSidebarThreads()` to pub/sub + `settingsSection`/`navPanel` for Studio UI | Official BB SDK exact-once `AbortSignal` teardown for all Canvas/DOM/listeners; zero React reconciliations per frame (`WEB-001` safe); zero-poll live Agent `streaming`/`waiting`/`error` signals + `<style id="bb-app-theme">` theme-switch observation. | Requires thin event bridge (`lib/runtime/bridge.ts`) between React Studio/AgentBridge and content script. | Medium |
  | B. Mount Canvas/WebGL2 inside `experimental_appOverlay` React tree | Direct access to React hooks. | React cleanups do not run reliably on page unload; risks React re-renders disrupting RAF/WebGL context. | Medium |
  | C. Write all FX as static CSS into BB `<themeRoot>` | Zero JS runtime. | Cannot run interactive Canvas 2D particle physics, WebGL2 shaders, Agent-reactive rims, or cross-theme overlays without replacing the user's active BB theme. | Low |
- **Decision & Rationale**: Choose **Option A (Hybrid Dual-Track)**. `app.contentScripts.register` owns all app-shell DOM decoration, WebGL2/Canvas2D loops, `<style id="bb-app-theme">` observation, and `AbortSignal` teardown; `AtmosphereAgentBridge` renders `null` and solely forwards `experimental_useSidebarThreads()` snapshots via `lib/runtime/bridge.ts`.
- **Consequences & Guardrail**: `lib/runtime/` is forbidden from importing `react` or `components/` (`dependency-cruiser` hard error); `components/` cannot import `engine-loop.ts` or `mount.ts`.

### ADR-002: Decoupled Dual-Plugin Boundary with `plugins/chatgpt-skin`
- **Context & Quality Attributes**: Cross-theme composability (works over Default, Vesper, Tokyo Night, ChatGPT Skin), zero regressions to published `chatgpt-skin@0.4.2`, isolated managed theme directories.
- **Options Considered**:
  | Option | Strengths | Risks / Failure Modes | Reversibility |
  | :--- | :--- | :--- | :--- |
  | A. Independent sibling plugin `plugins/atmosphere` reading active BB theme read-only; token packs materialize to `<themeRoot>/Atmosphere-Pack/` | Works with every BB theme; zero blast radius on `chatgpt-skin`; clean conflict isolation (`Atmosphere-Pack` never touches `ChatGPT-Studio`). | Users who want both ChatGPT presets and FX keep two plugins installed (coexisting cleanly). | Low |
  | B. Embed FX engine inside `plugins/chatgpt-skin` | Single plugin install for ChatGPT Skin users. | Breaks ChatGPT Skin's "switch theme = 100% unload" contract; locks FX out of every other BB theme; bloats a stable palette plugin. | Low |
  | C. Absorb/replace `plugins/chatgpt-skin` inside `atmosphere` | One mega-plugin. | Violates single responsibility and breaks existing `chatgpt-skin` marketplace users/configs. | Low |
- **Decision & Rationale**: Choose **Option A (Independent Sibling Plugin)**. `atmosphere` observes active theme tokens via `P1` read-only bridge and writes optional imported token bundles exclusively to `<themeRoot>/Atmosphere-Pack/`.
- **Consequences & Guardrail**: `plugins/atmosphere` never imports from `plugins/chatgpt-skin` (`dependency-cruiser` rule) and tests assert managed theme directory isolation.

### ADR-003: Declarative Pack Protocol (`bb-fx-pack-v1`) & 3-Dialect Sandboxed GLSL Contract
- **Context & Quality Attributes**: Security (zero arbitrary JS execution), ecosystem portability (Atmosphere / Shadertoy+BB Glass / BB Ambient GLSL dialects; gradient & image backdrops), deterministic validation across CLI, RPC, and browser.
- **Options Considered**:
  | Option | Strengths | Risks / Failure Modes | Reversibility |
  | :--- | :--- | :--- | :--- |
  | A. Pure declarative JSON (`bb-fx-pack-v1`) + discriminated mutex slots (`none\|shader\|gradient\|image\|svg\|texture` & `none\|particles`) + 3-dialect GLSL sandbox (`Atmosphere` / `Shadertoy` / `Ambient`) + lexical external-fetch-free CSS/SVG + optional `extraCss` tokenless CSS overlays | Zero arbitrary JS execution; full Zod validation in zero-IO domain core; empirically runs 12/12 real BB Ambient/Glass shaders, 308/308 real T3 themes, and standalone BB/T3 `theme.css` files without author adaptation. | Cannot run arbitrary third-party JS mini-games as imported packs (intentionally excluded in Gate 1 Cut List; hardcoded `pixelScene` widgets also cut in Wave 2). | Low |
  | B. Allow imported packs to execute custom JavaScript ESM modules | Maximum flexibility for arbitrary widgets. | Severe XSS/host-takeover vector (content scripts are trusted same-origin BB code); impossible to enforce single RAF/memory caps. | Low |
  | C. Hardcoded built-in presets with narrow 6-uniform-only GLSL | Simplest initial code. | Fails user's core goal of running existing BB/Shadertoy shaders and extensible community packs. | Medium |
- **Decision & Rationale**: Choose **Option A**. All packs pass `atmospherePackV1Schema` in `lib/domain/pack-schema.ts` and fail closed on unknown schemes, oversized payloads, `#include`, external samplers, or non-allowlisted uniforms.
- **Consequences & Guardrail**: `lib/domain/css-sanitizer.ts` and `lib/domain/pack-schema.ts` enforce fail-closed validation with adversarial unit tests.

### ADR-004: T3 Code `ThemeFile v1` Three-Tier Importer & Rule-Level CSS Translator
- **Context & Quality Attributes**: Empirically verified against **308 real T3 `ThemeFile v1` themes** across 4 upstream repositories (`SunkenInTime/t3-themes`, `mako-code/t3code-themes`, `Dave93/t3code-themes`, `dracula/t3code`) and `pingdotgg/t3code` source.
- **Options Considered**:
  | Option | Strengths | Risks / Failure Modes | Reversibility |
  | :--- | :--- | :--- | :--- |
  | A. Blindly drop entire CSS whenever 1 unsupported T3 selector appears | Simplest filter. | Empirically killed 224 of 227 real CSS themes (`1.3%` survival) because Somnus/community themes mix backdrop animations with popup rules. | High |
  | B. Import `colors` only, discard all `css` | Completely safe. | Drops all 162 Somnus animated backdrops, inline SVG worlds (`axolotl-pond`), blueprint grids, and streaming rims. | High |
  | C. Lexical Security Scanner + Rule-Level 30-Hook Translator + `--app-theme-*` Variable Bridge: Tier 1 (optional `id` slugify + `canvas`/`accent` seed derivation + 61 color roles via `culori/fn` + WCAG AA repair) + Tier 2 (T3-grade lexical scanner preserving inline SVG `url(%23id)` and `data:image/avif` under `100 KiB` cap + per-selector 30-hook rewrite + `--app-theme-*` bridge) + Tier 3 (drop only unmapped selectors & auto-wire native FX) | Empirically achieves **308/308 (`100%`) parse pass rate** and **227/227 (`100%`) CSS theme retention** (`16,011` translated BB rules, `0` leaked T3 layout selectors). | Requires maintaining the explicit 30-hook T3->BB selector table aligned with `SELECTOR_AUDIT.md`. | High |
- **Decision & Rationale**: Choose **Option C** implemented purely in `lib/domain/css-sanitizer.ts` and `lib/domain/t3-adapter.ts`.
- **Consequences & Guardrail**: Unit tests lock lexical escape blocking (`\75rl(...)`), inline SVG `%23id` preservation, rule-level filtering, `--app-theme-*` bridging, and multi-layer FX routing.

### ADR-005: State Persistence, Multi-Window Sync & Flush-on-Unload
- **Context & Quality Attributes**: Zero-flash reload, zero lost slider edits on page close (`WEB-002`), multi-window parity, graceful offline/server-unavailable cold start.
- **Options Considered**:
  | Option | Strengths | Risks / Failure Modes | Reversibility |
  | :--- | :--- | :--- | :--- |
  | A. BB SQLite KV/Pack store (`server/store.ts`) + `bb.realtime` pub/sub + namespaced `localStorage` first-paint cache + `pagehide` flush | Instant 0ms boot via cache, durable multi-window server SSOT, corrupt JSON auto-backup without crashing, zero lost debounced writes. | Needs monotonic `updatedAt`/revision guard so slow RPC responses never overwrite newer local drafts. | Medium |
  | B. Browser `localStorage` only | Zero backend code. | Fails multi-device sync (Desktop <-> Remote Web) and breaks `bb atmosphere` CLI control. | Medium |
- **Decision & Rationale**: Choose **Option A**, mirroring proven patterns in `plugins/chatgpt-skin` and `WEB-002` flush discipline.
- **Consequences & Guardrail**: All `localStorage` keys live in one central `lib/constants.ts` registry; server store backs up invalid persisted JSON before falling back to defaults.

---

## 3. Module Layout & Strict One-Way Dependency DAG

```text
plugins/atmosphere/
├── package.json                 # Manifest (bb.server, bb.app, bb.branding, engines) + scripts
├── tsconfig.json                # Strict TS (verbatimModuleSyntax, noUnusedLocals, @bb-ui/*)
├── bb-ui.json & bb-ui/          # Mirrored from root packages/bb-ui (never hand-edit)
├── knip.json                    # Tiered dead-code & phantom-import guardrail
├── .dependency-cruiser.cjs      # Hard-fail DAG & zero-IO domain boundary gate
├── scripts/check-licenses.mjs   # Permissive SPDX license audit gate
├── assets/icon.svg              # Monochrome maskable plugin icon
├── docs/z2o/                    # CONSTITUTION.md, DESIGN.md, DX-SPEC.md, ARCHITECTURE.md, z2o-state.yaml, specs/
├── lib/
│   ├── constants.ts             # Canonical plugin ID, storage keys, realtime channel, managed theme ID
│   ├── domain/                  # ZERO-IO, ZERO-DOM, ZERO-REACT, ZERO-SDK PURE CORE
│   │   ├── agent-state.ts       # Pure reducer from BB sidebar thread signals -> idle/streaming/waiting/error
│   │   ├── builtin-packs.ts     # Single zero-intrusion baseline (`clean-off`) & opt-in GLSL frost default
│   │   ├── catalog-types.ts     # Pure T3/GitHub repo parser, file classifier, BB market taxonomy & Zod schemas
│   │   ├── default-palettes.ts  # Light & Dark baseline PaletteTokens
│   │   ├── pack-schema.ts       # Canonical bb-fx-pack-v1 Zod schema w/ optional source metadata & fine-grained tokens
│   │   ├── css-sanitizer.ts     # Lexical external-fetch blocker, strict data-URI check, T3->BB selector translator & scroll guard
│   │   ├── glsl-validator.ts    # 3-dialect GLSL sandbox validator (blocks samplers, uniform blocks, multi-decl bypasses)
│   │   ├── glsl-assembler.ts    # Unified WebGL2 #version 300 es assembler & line-aligned log remapper
│   │   ├── glsl-importer.ts     # Pure zero-IO raw 3-dialect GLSL shader pack importer & header title extractor
│   │   ├── css-pack-importer.ts # Pure zero-IO raw BB/T3 theme.css pack & tokenless overlay importer
│   │   ├── t3-adapter.ts        # T3 ThemeFile v1 (harmonious tonal surface derivation, 61 roles, --app-theme-* bridge, WCAG repair)
│   │   ├── codex-adapter.ts     # codex-theme-v1: adapter + 6-format universal auto-detector (JSON/share/T3/Codex/GLSL/CSS)
│   │   ├── theme-compiler.ts    # Full BB semantic CSS variable compiler + valid TextMate pierre-{light,dark}.json
│   │   ├── veil-css.ts          # CSS-var-driven BB frost veil, static backdrops, frame sheen/rim & mobile/a11y guards
│   │   ├── particle-sim.ts      # Deterministic fixed-clamp (dt <= 0.05s) generic particle/surface/caret physics stepper
│   │   └── conflict-detector.ts # Pure overlapping-plugin slot conflict classifier
│   └── runtime/                 # Browser contentScript engine (imports ONLY lib/domain + lib/constants)
│       ├── bridge.ts            # localStorage + custom-event pub/sub + keepalive unload flush
│       ├── glsl-probe.ts        # Isolated offscreen WebGL2 compile probe for Studio custom shader editor
│       ├── webgl-backdrop.ts    # Single WebGL2 context renderer (pixel budget, context-restore, >50ms quarantine)
│       ├── composer-particles.ts      # Fixed-overlay composer lifecycle, Resize/Mutation anchors, IME-safe caret & scroll-up dim
│       ├── composer-particles-draw.ts # Canvas 2D drawing routines for 5 particle presets, surface accumulation & edge overlays
│       ├── dom-compositor.ts    # DOM backdrop, composer particles, veil/T3/extraCss CSSOM injection, root vars & live culori theme bridge
│       ├── engine-loop.ts       # Single RAF scheduler, MediaQueryList listeners, visibility/mobile/quarantine/composer state machine
│       └── mount.ts             # contentScript entry (`#bb-app-theme` observer, stale-hydration guard, AbortSignal teardown)
├── server/
│   ├── contract.ts              # Zod-typed RPC contract SSOT (packs, host themes, T3/GitHub repos, BB marketplace)
│   ├── db.ts                    # SQLite migrations (`atmosphere_kv`)
│   ├── store.ts                 # Atomic SQLite repository with corrupt-payload backup & built-in ID protection
│   ├── repo-fetcher.ts          # GitHub raw/API tree scanner, themes.json fast path & swatch metadata extractor
│   ├── repo-catalog.ts          # Curated T3 repos + custom GitHub repo sources with SQLite TTL & swatch caching
│   ├── bb-market.ts             # BB host theme catalog & BB marketplace Themes & Appearance browser via SDK
│   ├── pack-url.ts              # Traversal-hardened GitHub blob/raw -> raw.githubusercontent.com normalizer & filename hints
│   ├── pack-fetcher.ts          # HTTPS-only, DNS SSRF-hardened, <= 256 KiB, timeout-aborted remote fetcher
│   ├── theme-sync.ts            # Atomic tmp+rename writer restricted strictly to `<themeRoot>/Atmosphere-Pack/` + clean restore
│   └── cli.ts                   # Full 7-command `bb atmosphere` CLI adapter (ctx.cwd relative paths, exit codes 0/2/3/4)
├── server.ts                    # Thin BB plugin backend entry
├── components/
│   ├── AtmosphereAgentBridge.tsx # Always-mounted zero-DOM overlay bridging SidebarThreads & bb.realtime config sync
│   ├── AtmosphereStudio.tsx     # Grayscale-first 4-tab Theme Hub shell (My Themes / T3 Market / BB Market / FX Studio)
│   ├── useAtmosphereStudioState.ts # Core config, host-theme & keepalive flush hook
│   ├── useThemeMarketState.ts   # Lazy T3/GitHub repo browser, swatch hydration & BB marketplace state hook
│   ├── ThemeVisualPreview.tsx   # 16:10 screenshot + miniature BB workspace color-swatch preview canvas
│   ├── MyThemesView.tsx         # Complete theme manager: search, filters, imported cards & native BB host theme switcher
│   ├── ThemeMarketView.tsx      # T3 market & arbitrary GitHub repo browser w/ faceted filters, pagination & 1-click install
│   ├── MarketThemeCard.tsx      # Individual market theme preview card
│   ├── BbMarketView.tsx         # BB Marketplace Themes & Appearance browser w/ repo scan bridge & safe install confirmation
│   ├── ImportPackModal.tsx      # Dialog for adding GitHub theme repos or importing raw files/links/share codes
│   ├── FxStudioTab.tsx          # Opt-in overlay FX tuning & visual plugin slot-conflict negotiation
│   ├── LayerControls.tsx        # Progressive 4-layer tabs (Backdrop, Frost 4-surface opacities, Frame Sheen/Rim, Composer)
│   ├── BackdropLayerTab.tsx     # 6-mode backdrop picker (incl. image data-URI) + 3-dialect GLSL compile-verified editor
│   └── ComposerLayerTab.tsx     # Composer particle preset, density, accumulation, edge overlay & IME-safe caret controls
├── app.tsx                      # Frontend entry (`contentScripts.register` + `experimental_appOverlay` + `settingsSection` + `navPanel`)
└── test/
    ├── walking-skeleton.test.ts             # Domain & vertical trace baseline tests
    ├── slice-a-protocol-and-import.test.ts  # Protocol, Codex/T3 import, SSRF DNS, theme sync & 7-cmd CLI tests
    ├── slice-b-compositor-and-glsl.test.ts  # Security bypasses, 3-dialect GLSL, veil guards & mount/abort teardown tests
    ├── wave2-ingestion-and-particles.test.ts # GitHub blob rewrite, raw GLSL/BB CSS import, pixelScene cut & composer particle runtime tests
    └── theme-hub-and-markets.test.ts        # High-fidelity T3 compiler, repo browser, swatch cache, BB market SDK & CLI ctx.cwd tests
```

### Strict Dependency DAG Rules (Enforced by `.dependency-cruiser.cjs`)
1. `lib/domain/**` → MAY ONLY import `lib/domain/**`, `lib/constants.ts`, `zod`, `culori/*`. **FORBIDDEN**: `node:*`, `react`, `react-dom`, `@get-bb/plugin-sdk*`, `server/**`, `lib/runtime/**`, `components/**`, `bb-ui/**`.
2. `server/contract.ts` → MAY ONLY import `lib/domain/**`, `lib/constants.ts`, `zod`, `@get-bb/plugin-sdk` (types/helper).
3. `server/**` and `server.ts` → **FORBIDDEN**: `components/**`, `lib/runtime/**`, `bb-ui/**`, `react`, `@get-bb/plugin-sdk/app`.
4. `lib/runtime/**` → **FORBIDDEN**: `server/**`, `components/**`, `bb-ui/**`, `react`, `@get-bb/plugin-sdk` (root), `node:*`.
5. `components/**` and `app.tsx` → **FORBIDDEN**: root `@get-bb/plugin-sdk` (must use `@get-bb/plugin-sdk/app`), `server/db.ts`, `server/store.ts`, `server.ts`, `node:*`.
6. **Zero circular dependencies** across the entire plugin (`no-circular: error`).

---

## 4. High-Risk State Machine: Single-Loop Compositor Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Unmounted
  Unmounted --> Mounted: contentScript.mount(signal)
  Mounted --> PausedMuted: config.muted == true
  Mounted --> PausedHidden: document.hidden == true
  Mounted --> DegradedStatic: prefers-reduced-motion OR coarse-pointer <= 767px
  Mounted --> RunningWebGL: backdrop=shader AND WebGL2 ok
  Mounted --> Running2D: backdrop!=shader OR webglcontextlost fallback

  RunningWebGL --> Running2D: webglcontextlost (auto-fallback)
  RunningWebGL --> PausedHidden: visibilitychange (hidden)
  Running2D --> PausedHidden: visibilitychange (hidden)
  PausedHidden --> Mounted: visibilitychange (visible -> re-evaluate)
  PausedMuted --> Mounted: mute=off -> re-evaluate
  DegradedStatic --> Mounted: media query changes -> re-evaluate

  RunningWebGL --> Disposed: signal.abort()
  Running2D --> Disposed: signal.abort()
  PausedMuted --> Disposed: signal.abort()
  PausedHidden --> Disposed: signal.abort()
  DegradedStatic --> Disposed: signal.abort()
  Disposed --> [*]
```

- **Teardown Guarantee**: On `signal.abort()` (reload, disable, removal, page unload), `Disposed` synchronously cancels RAF, disconnects `ResizeObserver`/`MutationObserver`, removes all event listeners, calls `WEBGL_lose_context` (if acquired), and detaches all plugin-created `<canvas>` / `<style>` / `<div>` nodes.

---

## 5. Adversarial Invariant Contract

| Domain | Applicable | Canonical SSOT / Registry | Automated Verification / Gate |
| :--- | :---: | :--- | :--- |
| 1. Authz, Trust & Indirect Scope | Yes | `lib/domain/css-sanitizer.ts`, `lib/domain/pack-schema.ts`, `server/pack-fetcher.ts` (HTTPS-only, `<= 256 KiB`, fail-closed) | Unit security tests rejecting external `url()`, `@import`, non-HTTPS URLs, oversized payloads, and forbidden GLSL directives |
| 2. Identity & Env Switch Isolation | Yes | `lib/constants.ts` (namespaced localStorage key) + `lib/runtime/engine-loop.ts` (atomic generation & pack-switch cleanup) | Generation teardown & pack-switch DOM/resource zero-leak unit test |
| 3. Cross-Boundary Contract SSOT | Yes | `lib/domain/pack-schema.ts` + `server/contract.ts` (shared Zod schemas consumed by RPC, CLI, Studio, Runtime) | `tsc --noEmit` + `dependency-cruiser` + contract round-trip tests |
| 4. Cross-Runtime Transport & Policy | Yes | `package.json` (`engines.bbPluginSdk`), `.dependency-cruiser.cjs` (bans root `@get-bb/plugin-sdk` in browser), `app.contentScripts.register` | `dependency-cruiser` hard error + `bb plugin build` release artifact check |
| 5. Failure, Interruption & Lifecycle | Yes | `server/store.ts` (corrupt JSON backup + atomic SQLite upsert) + `lib/runtime/engine-loop.ts` (WebGL context-loss fallback + `pagehide` flush) | Corrupt-DB recovery test + WebGL-unavailable fallback test + unmount flush test |
| 6. Presentation & Output SSOT | Yes | `bb-ui.json` + root `packages/bb-ui` + `lib/domain/t3-adapter.ts` (WCAG AA contrast repair) + BB `overlay-layers` z-index constants | `node scripts/sync-bb-ui.mjs --check` + automated WCAG AA contrast matrix test across all shipped packs |
| A-FX1. Simulation Determinism & Frame Budget | Yes | `lib/domain/particle-sim.ts` (pure zero-IO fixed-clamp `dt <= 0.05s` multi-preset stepper) + `lib/runtime/engine-loop.ts` (single RAF + FPS cap) | Deterministic multi-preset simulation test asserting bounded particle count, surface accumulation caps, and monotonic caret interaction/recovery |

---

## 6. Day-1 Anti-Rot Guardrail Table & Seeded-Violation Proof

| Gate | Command | Tier | What It Blocks / Surfaces | Live Seeded-Violation Proof |
| :--- | :--- | :---: | :--- | :--- |
| Type Safety | `npm run typecheck` (`tsc --noEmit`) | `error` | Type drift across domain, RPC contract, server, runtime, and React UI | Verified during Gate 3 (see log below) |
| Boundary & Cycle DAG | `npm run lint:boundaries` (`dependency-cruiser`) | `error` | Circular imports; `lib/domain` importing IO/DOM/SDK; frontend importing root `@get-bb/plugin-sdk` or server internals | Verified by seeding forbidden `lib/domain -> node:fs` & root SDK import (`exit != 0`) + revert |
| Dead / Phantom Imports | `npm run lint:knip` (`knip`) | `error` / `warn` | `error`: unlisted/unresolved imports & binaries; `warn`: unused reserved files/exports during 0-to-1 | Verified by seeding phantom package (`exit != 0`) and unused file (warn + `exit 0`) + revert |
| License Allowlist | `npm run lint:licenses` (`scripts/check-licenses.mjs`) | `error` | Runtime dependencies outside permissive SPDX allowlist | Verified by seeding synthetic `GPL-3.0` fixture (`exit != 0`) + revert |
| Shared UI Sync | `node ../../scripts/sync-bb-ui.mjs --check` | `error` | Hand-edited or drifted `@bb-ui/*` mirror files | Verified against `packages/bb-ui` (`0` drift) |
| Public-Repo Sanitization | `cd ../.. && node scripts/check-sanitization.mjs` | `error` | Private paths, company/internal identifiers, RFC1918 IPs (repo-root + `.sanitization-blocklist.local`) | Verified across entire repo (`0` violations) |
| Domain & Vertical Trace Tests | `npm test` (`node --test`) | `error` | Schema, sanitizer, T3 adapter, deterministic particle stepper, conflict detector, SQLite store | Verified green (`8/8` passing) on walking skeleton |
| Release Plugin Bundle | `npm run build` (`bb plugin build`) | `error` | Broken esbuild/Tailwind plugin compilation or invalid manifest/icon | Verified `dist/app.js`, `dist/app.css`, `dist/server.js` emit cleanly |

### Live Upstream Compatibility Benchmark (`2026-12-07`, gitignored `.local-research/` corpus)

- **Real T3 Code Themes**: `308 / 308` (`100.0%`) parsed cleanly across `SunkenInTime/t3-themes`, `mako-code/t3code-themes`, `Dave93/t3code-themes`, and `dracula/t3code`; `227 / 227` (`100.0%`) CSS-carrying themes translated cleanly (`16,011` BB rules preserved, `0` leaked unmapped T3 layout hooks).
- **Real BB Community Shaders**: `11 / 11` (`100.0%`) built-in GLSL scenes from `brsbl/bb-plugins/plugins/ambient` + Shadertoy starter from `notpritam/bb-plugin-glass` validated cleanly under the 3-dialect sandbox contract.

### Live Seeded-Violation Proof Log (`2026-12-07`)

Every structural guardrail was verified live by injecting a concrete violation, confirming the exact non-zero exit code / tier behavior, reverting cleanly, and re-running the full clean suite.

| Seed | Target Gate & Command | Seeded Violation | Observed Result | Revert & Clean Check |
| :--- | :--- | :--- | :--- | :--- |
| 1A (caught & fixed false-green!) | `npm run lint:boundaries` | Appended `import { existsSync } from "node:fs";` to `lib/domain/conflict-detector.ts` | First run exited `0` (caught real rule bug: `depcruise` normalizes `node:fs` to core `fs`!). Added `domain-no-node-core` / `runtime-no-node-core` / `frontend-no-node-core` (`dependencyTypes: ["core"]`). Re-run exited `1`: `error domain-no-node-core: lib/domain/conflict-detector.ts → fs` | Reverted (`diff -q` clean); full suite `exit 0` |
| 1B | `npm run lint:boundaries` | Appended `import { createAtmosphereStore } from "../../server/store.ts";` to `lib/domain/conflict-detector.ts` | Exited `1`: `error domain-zero-io-and-ui: lib/domain/conflict-detector.ts → server/store.ts` | Reverted (`diff -q` clean); full suite `exit 0` |
| 2 | `npm run lint:boundaries` | Prepended `import * as rootSdk from "@get-bb/plugin-sdk";` to `components/AtmosphereStudio.tsx` | Exited `1`: `error frontend-no-root-sdk-or-server-runtime: components/AtmosphereStudio.tsx → @get-bb/plugin-sdk` | Reverted (`diff -q` clean); full suite `exit 0` |
| 3 | `npm run lint:knip` (`error` tier) | Appended `import "nonexistent-phantom-pkg";` to `lib/domain/conflict-detector.ts` | Exited `1`: `Unlisted dependencies (1): nonexistent-phantom-pkg lib/domain/conflict-detector.ts:54:9` | Reverted (`diff -q` clean); full suite `exit 0` |
| 4 | `npm run lint:knip` (`warn` tier) | Created `lib/domain/__seed_unused.ts` with `export const reservedFutureHelper = 1;` | Exited `0` while printing `Unused files (1): lib/domain/__seed_unused.ts` (confirms 0-to-1 warn tier surfaces drift without blocking scaffolding) | Deleted temp file; full suite `exit 0` |
| 5 | `npm run lint:licenses` | Synthetic `GPL-3.0` package `__seed-gpl-pkg` via `ATMOSPHERE_LICENSE_PKG_OVERRIDE` | Exited `1`: `[FAIL] Runtime license audit failed: - __seed-gpl-pkg: forbidden or unknown SPDX license "GPL-3.0"` | Deleted synthetic pkg & temp JSON; full suite `exit 0` |
