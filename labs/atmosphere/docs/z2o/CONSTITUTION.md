# Atmosphere (`plugins/atmosphere`) — Project Constitution

## 1. Positioning, Primary Risk & Golden Litmus Test
- **One-Sentence Positioning**: A theme-agnostic visual atmosphere and FX compositor plugin for BB that coordinates declarative backdrops (GLSL / SVG / textures), glass frost, Agent-reactive chrome feedback, and interactive composer surfaces (starting with migrated `composer-snowfall`) through one open protocol (`bb-fx-pack-v1`) with T3 Code `ThemeFile v1` and `codex-theme-v1:` import support.
- **Primary Audience / Caller & Core Loop**: BB desktop, web, and mobile users who want expressive, low-distraction visual atmospheres layered cleanly over any active BB palette (`chatgpt-skin`, `vesper`, `tokyo-night`, default, etc.) — pick a Scene Pack or import a T3/community pack → live preview across Light/Dark → tune orthogonal layers or mute in one click from the quick control.
- **Primary 0-to-1 Risk**: Multi-layer DOM/GPU contention over BB host surfaces (especially `[data-promptbox]`, overlays, and sidebars), contrast/readability collapse over dynamic backgrounds or touch devices (`pointer: coarse`), and unsafe or fragile third-party CSS/Shader imports breaking BB layout.
- **Golden Litmus Test**: Reject any scope that fails: *"Does this strengthen one of our <= 6 orthogonal visual/protocol primitives across >= 3 reusable scene packs without colliding with BB host controls or duplicating built-in BB plugin management?"*

## 2. Core Primitives (Max 7)
| Primitive | Single Responsibility | Composes With |
| :--- | :--- | :--- |
| P1. Theme Token Bridge | Read-only observation of BB's active palette (`bb.sdk.theme.catalog`, computed `--canvas`/`--primary`/`--sidebar`/`--foreground`, `.dark`/`.light`) plus conflict detection against overlapping visual plugins (`bb.sdk.plugins.list`). | Feeds live palette & conflict state into P3, P4, P5, P6. |
| P2. Pack Protocol & Importers | Pure zero-IO `bb-fx-pack-v1` schema, deterministic T3 `ThemeFile v1` (61 color roles) and `codex-theme-v1:` adapters, CSS/SVG external-fetch sanitizer, and GLSL uniform contract validator. | Produces typed packs consumed by P3, P6, and managed theme sync. |
| P3. Single-Loop FX Compositor | Sole `requestAnimationFrame` scheduler and single WebGL2 context orchestrating four bounded slots (`backdrop`, `frost`, `frame`, `composerFx`) with global FPS cap, hidden-tab pause, and reduced-motion/mobile fallback. | Renders outputs from P1, P2, P4, P5 with atomic cleanup on reload/disable. |
| P4. Composer Interactive Surface | Unified `[data-promptbox]` / `[data-promptbox-shell]` overlay host supporting mutually exclusive particle physics (snow/sakura/rain + rounded-edge drift + corner frost + caret typing melt) or lightweight pixel micro-scenes. | Driven by P3 loop, tinted by P1 tokens, modulated by P5 Agent state. |
| P5. Agent State Reactive Bus | Subscribes to BB thread lifecycle (`idle`, `streaming`, `waiting`, `error`) and exposes normalized reactive signals to frame rim trails, backdrop ripples, and composer micro-scenes. | Modulates P3 `frame`/`backdrop` and P4 micro-scenes without polling storms. |
| P6. Studio & Quick Switcher | 100% `@bb-ui/*`-mirrored Scene Pack studio (`settingsSection` + `navPanel`), quick mute/preset toggle, import/export & remote JSON pack gallery, persisted in BB SQLite + realtime broadcast. | Edits P2 packs, surfaces P1 conflicts, triggers live P3 previews. |

## 3. Classification & Boundary Matrix
- **Archetype**: `multi-archetype` (Primary: `interactive-app`; Secondary: `cli-sdk-service` for `bb-fx-pack-v1` protocol, importers, and `bb atmosphere` CLI)
- **Lifecycle Mode**: `standard` (Reason: Canvas 2D snowfall physics, WebGL2 shader backdrops, BB `contentScripts`, and managed theme sync are empirically proven mechanisms; primary risks are protocol design, IA craft, and DOM/GPU discipline rather than speculative fun/model feasibility.)
- **Primary Platform**: `web-app` (BB Desktop & Web Chromium shell via `@get-bb/plugin-sdk/app` + Node 22 ESM plugin server via `@get-bb/plugin-sdk`; stabilizes first through Gate 5)
- **Secondary Platforms**: `mobile-app` (BB mobile app & touch browsers under `@media (pointer: coarse)` — thin degraded shell disabling heavy WebGL/particles while preserving high-contrast surfaces and responsive controls)
- **Interop & Vendor Neutrality**: Host-agnostic zero-IO domain core (`lib/domain/`); open JSON protocol (`bb-fx-pack-v1`), T3 Code `ThemeFile v1` importer, `codex-theme-v1:` compatibility, and strict isolation from `plugins/chatgpt-skin/` (`<themeRoot>/Atmosphere-Pack/` never overwrites `<themeRoot>/ChatGPT-Studio/`).

## 4. Non-Negotiable Engineering & Domain Laws
1. **License & Public-Repo Policy**: Runtime dependencies restricted strictly to MIT / Apache-2.0 / BSD / ISC. Every tracked file must pass `node scripts/check-sanitization.mjs` with zero company, personal-path, or live-machine identifiers.
2. **Security, Sandbox & Host Boundary**:
   - Zero arbitrary JavaScript execution inside imported packs.
   - Imported CSS/SVG must strip external `url(http...)` / `@import` network fetches (`data:` and safe CSS variables only); remote pack fetches go exclusively through the plugin backend over HTTPS with `<= 256 KiB` body cap and timeout abort.
   - Frontend code imports strictly from `@get-bb/plugin-sdk/app` (never root `@get-bb/plugin-sdk`).
   - All UI primitives mirror root `packages/bb-ui` via `bb-ui.json` and pass `node scripts/sync-bb-ui.mjs --check` with 0 drift; overlays align with BB's `overlay-layers` z-index contract.
3. **Hard Resource, Contrast & Input Budgets**:
   - Single `requestAnimationFrame` loop and at most `1` active WebGL2 context; default frame cap `30 FPS` (configurable `15 | 30 | 60`), `dt` clamped `<= 0.05s`.
   - Automatic pause when `document.hidden === true`; automatic static fallback when `prefers-reduced-motion: reduce` or WebGL2 unavailable (`webglcontextlost` safe).
   - Under `@media (pointer: coarse)` or viewport `<= 767px`, heavy WebGL/particles auto-degrade off and `TabsList` never locks fixed `h-8` height.
   - All shipped presets and frost/text combinations maintain `WCAG 2.1 AA` (`>= 4.5:1` body text, `>= 3:1` UI components) verified automatically across Light & Dark.
   - Every text input/shortcut guards CJK IME (`isComposing || keyCode === 229`) and flushes dirty settings on unmount/`pagehide`.
4. **Zero-Shim Rule (0-to-1)**: `users == 0` during 0-to-1 development; breaking internal refactors migrate callers and delete legacy schemas/APIs in the same change without compatibility shims.

## 5. Explicit Cut List (Not Building in v1.0)
| Excluded Scope | Why Excluded | Objective Re-Entry Trigger |
| :--- | :--- | :--- |
| Built-in BB global plugin marketplace / installer UI | Duplicates BB's native `Settings -> Plugins` and `bb-community` store; violates host state ownership boundary. | Only if BB removes its native plugin store or exposes a dedicated curated-theme install API. |
| Decompiling or absorbing third-party BB FX plugin bundles (`ambient`/`calm`/etc.) | Third-party plugins bundle disparate React/SQLite/native-CLI backends with no portable FX contract; read-only conflict detection + coexistence is safer and cleaner. | Only if BB introduces a first-class cross-plugin visual-layer composition API. |
| Heavy persistent RPG/collection mini-games (e.g., 28-species fishing book or 1,025-species Pokédex) | Violates low-distraction coding workbench focus and bloats persistence/assets beyond our 6 primitives. | Spawn a separate dedicated leisure plugin if users explicitly request game progression. |
| In-plugin AI Shader generator agent loop | Adds provider/cost coupling and evaluation surface before core `bb-fx-pack-v1` + GLSL sandbox stabilizes. | Re-enter after v1.0 passes Gate 5 and users request prompt-to-GLSL authoring. |
| Verbatim structural CSS translation for heavy T3 layout hacks (e.g., 77 KB `antigravity-winter` composer DOM hacks) | Brittle selector translation breaks BB composer geometry and mobile layout; extract colors and route FX to native `Snowfall` module instead. | Only if T3 Code and BB converge on shared semantic DOM attributes. |

## 6. v1.0 Definition of Done & Falsifiable Success Metric
- Users install `plugins/atmosphere` alongside any BB theme (including `chatgpt-skin`), toggle or switch curated Scene Packs (starting with `Winter Snowfall`, `Sakura Breeze`, `Cyber Terminal`, `Aurora Glass`) in `<= 2` clicks with zero overlap against `[data-promptbox]` attachments/status rows, import a real T3 Code `ThemeFile v1` JSON (`t3themes.com`) with `>= 95%` color fidelity and WCAG AA pass, and observe clean `0`-leak teardown on disable/reload plus automatic pause when hidden or on coarse-pointer mobile.
- Gate 1–5 ledger (`plugins/atmosphere/docs/z2o/z2o-state.yaml`) exits `0` under `verify-z2o-state.ts`, `bb plugin build` succeeds, `sync-bb-ui.mjs --check` and `check-sanitization.mjs` pass, and live BB desktop + mobile-emulated verification passes across all 6 Gate 5 dimensions.
