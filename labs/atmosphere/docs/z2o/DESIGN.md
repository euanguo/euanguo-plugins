# Atmosphere (`plugins/atmosphere`) — Design & Experience Contract

> Canonical Gate 2 UI/UX contract (`archetype: multi-archetype`, primary `interactive-app`).
> Companion protocol/CLI contract: [`DX-SPEC.md`](./DX-SPEC.md).
> Playbooks hydrated: `zero-to-one/playbooks/interactive-app/ui-and-input-craft.md` & `zero-to-one/playbooks/web-app/defect-patterns.yaml`.
> Benchmark & throwaway sandbox evidence: `.local-research/z2o/atmosphere/benchmark-and-axioms.md` and `.local-research/z2o/atmosphere/sandbox-comparison.html`.

---

## 1. Aesthetic Direction & Anti-Slop Rules

- **Visual Direction — "Restrained Living Glass & Perimeter Craft"**: Effects inhabit the perimeter of BB's workspace (behind content at `z-index: -1`, along frame seams, and hugging `[data-promptbox]`'s top rim/corners) while keeping transcripts, code diffs, terminals, and editor controls razor-sharp.
- **Single UI & Icon Foundation**:
  - 100% of Studio and Popover controls mirror root `packages/bb-ui` via `plugins/atmosphere/bb-ui.json` (`@bb-ui/*`), verified by `node scripts/sync-bb-ui.mjs --check`. Zero custom raw `<button>`, `<input>`, `<select>`, `<textarea>`, or ad-hoc portal wrappers.
  - Icons strictly use BB's verified built-in icon registry (`Sparkles`, `Layers`, `Settings`, `Home`, `Code`, `Target`, `Puzzle`, etc. — verified zero silent `Zap` fallbacks) or `bb.branding.icon` compact SVG mask.
  - Overlay z-index strictly aligns with BB's `overlay-layers` ladder (`hover: 45`, `dialog: 50`, `menu: 80`, `submenu: 85`, `dialogPopover: 100`, `tooltip: 110`).
- **Banned Anti-Slop Patterns**:
  1. No 20-slider "cockpit wall" on first paint (Scene Packs lead; advanced layer tuning stays collapsed behind progressive disclosure).
  2. No full-screen opaque neon gradients or particles crossing over message body text (`pointer-events: none` + `z-index` bounds mandatory).
  3. No hardcoded light/dark palette hexes inside React components (consume BB semantic tokens `--canvas`, `--sidebar`, `--card`, `--foreground`, `--muted-foreground`, `--border`, `--primary`).
  4. No floating dock overlapping BB's bottom-right scroll/send buttons.

---

## 2. Token Architecture & Accessibility SSOT

- **Theme Token Bridge (`P1`)**:
  - Reads active BB palette live via zero-poll `MutationObserver` on `<style id="bb-app-theme">` + `document.documentElement` (`class`/`style`), reading computed `--canvas`, `--sidebar`, `--primary`, `--foreground`, and `.dark`/`.light`.
  - Uses BB-verified veil translucency (`color-mix(in oklab, var(--atmo-base-bg) <keep>%, transparent)` on `body.bb-app-shell` / `[data-framed]` / `[data-sidebar="inset"]`) so backdrops show through without repainting CSS on slider moves, while hard-locking `@media (max-width: 767.98px)` to `100%` opaque to prevent BB mobile drawer double-text bleed-through.
  - Re-emits Atmosphere runtime CSS variables scoped cleanly under `:root[data-atmosphere-active="true"]`:
    - `--atmo-accent`, `--atmo-surface-rgb`, `--atmo-frost-canvas`, `--atmo-frost-sidebar`, `--atmo-frost-composer`, `--atmo-frost-popover`, `--atmo-rim-opacity`.
  - Switching active BB theme updates effect tinting within 1 frame without reloading the plugin.
- **Contrast & Legibility Law (`WEB-004` Guard)**:
  - Every shipped Scene Pack and imported T3 palette passes automated `WCAG 2.1 AA` checks (`>= 4.5:1` body text, `>= 3:1` UI borders/icons/focus ring) across **both** Light and Dark modes on real chat/diff/settings views.
  - Frost opacity clamps to safe legibility floors (`canvas >= 0.72`, `sidebar >= 0.78`, `composer >= 0.84`, `popover >= 0.90` in standard mode; `1.00` opaque solid under `prefers-reduced-transparency: reduce` or coarse-pointer mobile fallback).
- **Motion Accessibility**:
  - `prefers-reduced-motion: reduce` freezes GLSL/Canvas/SVG loops on frame 0 and renders static low-opacity ambient styling.
  - `document.hidden === true` suspends the sole `requestAnimationFrame` loop immediately.

---

## 3. Information Architecture & Chrome Budget

Based on the Gate 2 comparison sandbox (`.local-research/z2o/atmosphere/sandbox-comparison.html`), **Candidate A ("Scene-Pack First + Progressive 4-Layer Tabs + Compact Quick Toggle")** wins over Candidate B (All-Open 4-Column Mixer) and Candidate C (Floating Dock Only):

```text
Entry Surfaces (3 minimal BB-native hooks):
├── 1. Settings Section (`Settings -> Plugins -> Atmosphere`) — Primary full studio
├── 2. Nav Panel (`navPanel`, optional toggleable sidebar icon) — Same Studio with live split preview
└── 3. Command Palette & Quick Mute Toggle — 1-click Mute/Resume + Switch Scene Pack

Studio Vertical Layout (Candidate A):
├── Header Bar (<= 3 primary controls): Active Theme Pill + Master On/Off Switch + Import/Export Trigger
├── Conflict Advisory Banner (conditional, dismissible):
│     Shown only when `bb.sdk.plugins.list()` finds overlapping enabled FX plugins
│     (`ambient`, `glass`, `haze`, `aura`, `aura-motion`, `calm`, `gone-fishing`, `zen-koi`, `prism-frame`).
│     Offers 1-click "Pause conflicting slot in Atmosphere" (never silently disables third-party plugins).
├── Primary Grid — Curated & Saved Scene Packs (2-col desktop, 1-col mobile):
│     Built-in packs: `Aurora Glass` (default), `Winter Snowfall`, `Sakura Breeze`, `Cyber Terminal`, `Clean Off`
│     + User-saved / imported T3 & community packs (with live swatch + active badge + "Modified" indicator).
└── Progressive Disclosure — "Customize Layers" Collapsible (`Tabs` with flexible `min-h-8 h-auto`):
      ├── Tab 1: Backdrop (`none | shader (Atmosphere/Shadertoy/Ambient) | gradient | image | svg | texture` + custom GLSL editor w/ preview-before-save)
      ├── Tab 2: Frost (independent Canvas / Sidebar / Composer / Popover blur & tint sliders)
      ├── Tab 3: Frame & Agent Rim (Frame Sheen + Somnus-style streaming rim + waiting/error signal)
      └── Tab 4: Composer FX (mutually exclusive: `Off` | `Particles: Snow/Sakura/Rain/Firefly/Embers + Surface Accumulation + Edge Overlay + Caret Interaction` | `Pixel Micro-Scene`)
```

- **Chrome Budget & Zero-Shift Transitions**:
  - Header holds `<= 3` primary controls; secondary actions (`Reset`, `Export JSON`, `Copy Share Code`, `Delete Pack`) fold into a single `···` menu (`inert` when closed).
  - Status badges, FPS readouts, and slider readouts use `tabular-nums` with reserved widths to prevent horizontal jitter.

---

## 4. Core Flows & Input Craft

1. **First-Run Flow (`<= 2` clicks)**: Open `Settings -> Plugins -> Atmosphere` → see auto-detected active BB theme pill and default neutral `Aurora Glass` pack → switch to any curated preset or imported T3/community pack → immediate 0ms preview over BB workspace + persisted via SQLite & broadcast via `bb.realtime` to all open windows.
2. **Import Flow (T3 `ThemeFile v1` / `bb-fx-pack-v1` / `codex-theme-v1:`)**:
   - Paste JSON / share string or fetch HTTPS Pack URL (via backend proxy) → live validation summary showing exact 3-tier diagnostics (`colorsMapped`, `cssRulesTranslated`, `skippedSelectors`, `nativeFxSuggested`) → auto-mapped layers (`backdrop`, `frost`, `frame`, `composerFx`) → explicit **Preview** → **Save & Activate**.
   - Custom GLSL shaders require passing offscreen compile verification (**Preview Shader**) before **Save & Use** unlocks.
3. **Composer Interaction Flow (`P4` Generic Particle & Micro-Scene Surface)**:
   - Canvas attaches via `contentScript` over `[data-promptbox]` / `[data-promptbox-shell]` with `pointer-events: none; user-select: none; z-index: 5`.
   - Generic surface accumulation detects stacked top bars above `[data-promptbox-shell]` via `ResizeObserver`, follows rounded top corners via `borderTopLeftRadius`, dims to `opacity: 0.32` when scrolled up, and tracks caret X on `input`/`keydown`/`compositionupdate`/`paste` for preset-driven localized interaction (e.g., heat melt & droplets on `snow`, gentle scatter on `sakura`/`firefly`).
4. **Mandatory Input Craft Invariants (from `ui-and-input-craft.md` & `WEB-001`..`WEB-008`)**:
   - **CJK IME Safety**: Guard `Enter`/`Escape`/hotkeys with `e.isComposing || e.keyCode === 229`; never interfere with composer IME candidate windows (`compositionupdate` only feeds gentle heat without mutating DOM selection).
   - **Zero-Loss Unsaved Edits (`WEB-002`)**: Debounced slider/color writes (`200ms`) flush synchronously on unmount and `pagehide`/`visibilitychange` (`keepalive` where network-backed); post-await reconciliation preserves newer local edits over stale server responses.
   - **Non-Clamping Numeric Inputs**: Numeric/hex fields keep raw draft while focused and normalize/clamp only on `onBlur` or submit.
   - **Single-Layer `Escape` & Focus Restore**: Import/GLSL dialogs consume `Escape` at topmost layer and restore focus to trigger button.
   - **Accessible Naming (`WEB-005`)**: Every icon-only toggle has clear `aria-label` + tooltip; visible button labels stay aligned with accessible names.
   - **Destructive Safety**: Deleting a saved custom pack or resetting all layers uses `@bb-ui/confirm-delete-dialog` or reversible Undo toast.

---

## 5. Platform Hard Bounds & Verification Gates

| Platform | Hard Bound | Verification Gate |
| :--- | :--- | :--- |
| **`web-app` (Primary — BB Desktop/Web Chromium)** | Single RAF loop; max `1` WebGL2 context; default `30 FPS` cap (`15 \| 30 \| 60`); `dt <= 0.05s`; `z-index` backdrop `-1`, composer canvas `5` (strictly below BB `hover: 45` / `dialog: 50` / `menu: 80` overlays); zero phantom CSS tokens; zero external `url()` network fetches. | Automated `node:test` deterministic physics + CSS sanitizer + WCAG AA matrix + live BB Chromium DOM/geometry/console-0 check. |
| **`mobile-app` (Secondary — BB Mobile / `@media (pointer: coarse)` & `<= 767px`)** | Heavy WebGL2 shaders & composer Canvas particles auto-pause/hide; frost degrades to high-contrast solid/frosted card fill; `TabsList` uses `min-h-8 h-auto` (never fixed `h-8`, preventing 14px/15px coarse-pointer text clipping); Tier 1 primary switches `>= 44px`, Tier 2 compact inline triggers `>= 24px` or `::after` hit-slop. | Playwright mobile emulation (`375×812`, `hasTouch: true`, coarse pointer media query) verifying zero clipping, zero horizontal overflow, and active degradation. |

---

## 6. Throwaway Sandbox Scorecard (Gate 2 Evidence)

- **Artifact**: `.local-research/z2o/atmosphere/sandbox-comparison.html` (gitignored, zero production code copied).
- **Verified**: Compared Candidates A / B / C across Dark & Light themes with live 30 FPS Canvas 2D snowfall/sakura/rain + snowdrift typing-melt + 4 Agent states (`idle`, `streaming`, `waiting`, `error`) + conflict banner interaction.
- **Outcome**: Candidate A confirmed optimal for first-run clarity and BB settings-panel width; throwaway HTML stays strictly outside production bundles.
