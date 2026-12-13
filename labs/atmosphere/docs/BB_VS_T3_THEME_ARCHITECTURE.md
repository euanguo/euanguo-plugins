# BB vs T3 Code Architecture & CSS Translation Evaluation (`plugins/atmosphere`)

> Canonical source-level comparison & parser architecture note for `plugins/atmosphere`.
> Living documentation: whenever upstream `get-bb/bb` or `pingdotgg/t3code` bumps affect theme tokens, DOM selectors, or composer/footer slots, audit incremental git diffs against the pinned baselines below and update Section 1–4 in the same PR.

---

## 1. Dual-Codebase Version Baseline (增量对比锚点)

Future maintenance does **not** need to re-read full repositories. Diff upstream updates strictly from these pinned baselines:

| Codebase | Repository | Pinned Baseline Commit | Package / App Version | Audited Core Files |
| :--- | :--- | :--- | :--- | :--- |
| **BB Host** | `get-bb/bb` | `20f9ae86a07e9ee9609d3dac93945f8e490a4def` (`2026-12-05`) | `bb-app@0.51.0` · `@get-bb/plugin-sdk@0.6.234` (Atmosphere pinned devDep: `0.6.255`) | `apps/app/src/components/ui/theme.css`, `apps/app/src/app.css`, `packages/domain/src/app-theme.ts`, `apps/app/src/views/PluginPanelView.tsx`, `apps/app/src/components/plugin/PluginSettings.tsx`, `apps/app/src/components/ui/page-shell.tsx`, `apps/app/src/components/ui/bottom-anchored-scroll-body.tsx`, `apps/app/src/components/promptbox/ComposerBox.tsx`, `apps/app/src/components/promptbox/FollowUpPromptBox.tsx`, `apps/app/src/components/promptbox/banner/PromptStackCard.tsx`, `packages/shared-ui/src/components/ui/chrome-style-tokens.ts`, `packages/shared-ui/src/components/ui/overflow-fade.tsx` |
| **T3 Code** | `pingdotgg/t3code` | `6f037a7d914b1e4d28172ade153228e70ccc229f` (`2026-12-07T18:17:05Z`) | `@t3tools/web@0.1.14` | `packages/shared/src/themePalettes.ts`, `packages/shared/src/themeCss.ts`, `apps/web/src/index.css`, `apps/web/src/themeCss.ts`, `apps/web/src/themePalette.ts`, `apps/web/src/components/chat/ComposerSurface.tsx`, `apps/web/src/components/chat/ChatComposer.tsx`, `apps/web/src/components/chat/ChatView.tsx`, `apps/web/src/components/chat/ChatHeader.tsx` |
| **Sibling Reference** | `euanguo/euanguo-plugins` (`plugins/harbor`, `plugins/chatgpt-skin`) | Current workspace `HEAD` | `harbor@0.3.1` · `chatgpt-skin@0.4.2` | `plugins/harbor/components/header/workspace-tab-shape.css`, `plugins/chatgpt-skin/SELECTOR_AUDIT.md`, `plugins/chatgpt-skin/themes/chatgpt.css` |

### Incremental Audit Commands

```sh
# 1. Incremental check on BB theme, slot, or composer changes:
git -C /path/to/bb diff 20f9ae86a07e9ee9609d3dac93945f8e490a4def..HEAD -- \
  apps/app/src/components/ui/theme.css \
  apps/app/src/components/ui/page-shell.tsx \
  apps/app/src/components/ui/bottom-anchored-scroll-body.tsx \
  apps/app/src/components/promptbox/ \
  apps/app/src/views/PluginPanelView.tsx \
  packages/domain/src/app-theme.ts

# 2. Incremental check on T3 Code theme tokens, CSS hooks, or composer overlay changes:
git -C /path/to/t3code diff 6f037a7d914b1e4d28172ade153228e70ccc229f..HEAD -- \
  packages/shared/src/themePalettes.ts \
  packages/shared/src/themeCss.ts \
  apps/web/src/themeCss.ts \
  apps/web/src/themePalette.ts \
  apps/web/src/index.css \
  apps/web/src/components/chat/ComposerSurface.tsx \
  apps/web/src/components/chat/ChatComposer.tsx
```

---

## 2. Core Architecture Delta & Visual Failure Root Causes

### 2.1 Color Role & Surface Elevation Model

| Dimension | T3 Code (`@t3tools/web@0.1.14`) | BB (`bb-app@0.51.0`) | Impact on Direct Porting |
| :--- | :--- | :--- | :--- |
| **Color Token Schema** | **61** explicit `THEME_COLOR_ROLES` (`colors` + `variants.light\|dark`), emitted as `--app-theme-*` and passed through contrast-boost formulas `--contrast-*` (`color-mix(in oklab, ... var(--appearance-contrast-boost))`). | Single `.light` / `.dark` stylesheet anchored primarily on `--canvas` + `--ink`; derived tiers via `color-mix(in oklab\|oklch, var(--ink) X%, var(--canvas))`. | Stock BB keeps `--card` and `--popover` equal to `--canvas`; importing T3 themes requires emitting full derived tokens (`--surface-*`, `--secondary`, `--muted`, `--subtle-foreground`, `--readback-foreground`) + `pierre-*.json`. |
| **Composer Surface** | `ComposerSurface.tsx` paints `[data-chat-composer-main-surface]` with `--chat-composer-glass-surface: var(--app-theme-surface-raised)` (`#15151a` in `Antigravity Winter`), **elevated above** `--canvas` (`#070708`). | `ComposerBox.tsx` renders `<form data-promptbox>` with Tailwind `bg-background` (`var(--canvas)` = `#070708`), while stacked banners (`PromptStackCard`) paint `bg-surface-raised-solid`. | **Root Cause 1 (`Antigravity Winter` bottom black pit & gray/black mismatch)**: `[data-promptbox]` dropped to pitch-black `#070708` underneath lighter `#131317` banner cards because `surfaceRaised` (`#15151a`) was omitted and `[data-promptbox]` was never bridged off `bg-background`. |
| **Footer Dock Geometry** | `[data-chat-composer-overlay]` (`ChatView.tsx`) is `pointer-events-none absolute inset-x-0 bottom-0 z-20` with **transparent background** over the timeline. | `PageShell.tsx` (`renderStaticFooter`) wraps `[data-promptbox-shell]` in `<div className="relative shrink-0 bg-background">` + `<OverflowFade placement="above" tone="background" />` inside `sticky bottom-0` `[data-scroll-footer]`. | **Root Cause 2 (`底部纯黑断层`)**: Full-width opaque `div.bg-background` painted a hard ~150–252px black wall cutting cleanly across `y=648` at the bottom of the screen. Softening `[data-scroll-footer] > .bg-background` to a vertical gradient into `--canvas` restores seamless floating elevation. |
| **Recessed vs Raised Order** | Distinct `surface` (`--app-theme-surface`), `surfaceRaised` (`--app-theme-surface-raised`), `surfaceOverlay` (`--app-theme-surface-overlay`), `secondary`, `muted`, `messageSurface`. | Monotonic ramp in `theme.css`: `--surface-raised-solid` (`2.5%` ink) vs `--surface-recessed-soft-solid` (`4.2%`) vs `--surface-recessed-solid` (`6%`). Note `[data-surface-tone="sidebar"]` re-anchors `--surface-*` to `--sidebar`! | **Root Cause 3 (`灰黑不统一`)**: Previous `theme-compiler.ts` set `--surface-recessed-solid = messageSurface` (`#15151a`, brighter than `--card` `#131317`) and `--surface-recessed = 5.5%` white (`#141416`), turning Harbor's tab track (`[data-harbor-workspace-tabs]`) into a bright neutral gray stripe between `#070708` header and `#070708` canvas while `[data-surface-tone="sidebar"]` used `#111114`-anchored mixes. |
| **Secondary / Subtle Text** | Explicit `textMuted`, `mutedForeground`, `placeholder`, `secondaryLabel`, `iconMuted` with live `--appearance-contrast-boost`. | `--subtle-foreground` (`text-subtle-foreground/75` in `chrome-style-tokens.ts`!) and `--readback-foreground`. | Mixing `p.mutedForeground` toward `#070708` (`0.85`) and then rendering Tailwind `/75` opacity pushed subtle metadata/logs below 3.2:1 on onyx dark themes. Subtle tokens must clear higher AA safety margins against `canvas`. |

### 2.2 Composer & DOM Selector Mapping Adjustments

Observed in `Antigravity Winter`, `Event Horizon · Stipple`, `GTA VI`, `Signal City`, `Liquid Glass Refined`, `Somnus · Pixel Overworld`, `Somnus · Yuletide`, `Somnus · Hanami`, `Aurora Blue`, and `Axolotl Pond`:

| T3 Selector Hook (`THEME_CSS_HOOKS` & Community Extensions) | Structural Role in T3 Code | Required BB Target Selector | Compiler / Sanitizer Fix |
| :--- | :--- | :--- | :--- |
| `[data-chat-composer-form]::before` / `::after` & `[data-chat-composer-surface="true"]::before` (when declared as **roof** overlays: negative `top`, no `inset`/`bottom`) | Snowdrift cap (`top: -9px`), falling snowfall (`top: -101px`), or swimming mascot strip (`top: -70px` in `Axolotl Pond`) seated flush on top of composer / attached banners (`ChatComposer.tsx`). | `[data-app-composer]:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))::before\|::after`, `[data-app-composer]:not(:has(> :not([data-follow-up-composer-anchor]) > :not(:empty), > section:not(:empty))) [data-promptbox]::before\|::after`, `[data-new-thread-footer] [data-promptbox]::before\|::after` | Pass-1 AST classification separates floating roof overlays from box frames. In stacked threads (`2/8` `8px`-radius bar), `splitCalibratedRoofRules` adjusts symmetric `6..14px` edge insets (`10px -> 3px`); in clean threads (`16px`-radius `[data-promptbox]` + `1px` border), it uses `10px -> 8px` so snowdrifts never leave bare ends or float above the rim. |
| `[data-slot="composer-host"] [data-chat-composer-main-surface]` | Inner `rounded-2xl` (`16px`) composer surface (`A15.5,15.5` frost arcs in `Antigravity Winter`). | `:where(.bb-app-shell) [data-promptbox]` | Sets default `border-radius: 1rem` (`16px`), `background-origin: border-box`, `background-clip: border-box`, and translucent border (`55%`) so `15.5px` SVG corner frost hugs BB's corners sub-pixel flush without hiding under BB's `1px` border—while `:where(...)` lets custom-radius themes (`Signal City` `0px`, `Liquid Glass` `22px`, `Pixel Overworld` `0px`) still override cleanly. |
| `[data-slot="composer-host"]`, `[data-slot="composer-shell"]`, and **frame** `::before`/`::after` (e.g. `inset: -1px` / `border-radius`) | Outer composer card borders, focus glow, and `Somnus` active agent rim (`::after`). | `[data-promptbox]` | Mapped exclusively to `[data-promptbox]` (not BB's outer `[data-promptbox-shell]`, which sits on the same `<div>` as `[data-app-composer]` wrapping stacked cards + bottom workspace footer), preventing double-boxed banners and trapped footer bars. Global `:focus-visible` outlines are also suppressed on internal `.ProseMirror`/`textarea` editors inside `[data-promptbox]` (`Somnus · Pixel Overworld`). |
| `[data-slot="sidebar-inset"]`, `[data-slot="sidebar-gap"]` | Main workspace inset background gradients (`GTA VI`) and floating sidebar gutters (`Liquid Glass Refined`). | `[data-sidebar="inset"]`, `[data-sidebar="gap"]` | Directly mapped to BB's matching shadcn/ui sidebar attributes so full-page workspace gradients and borderless floating glass gutters transfer intact. |
| `[data-workspace-area="conversation"]` | Main chat canvas behind scrolled messages (transparent overlay compatibility). | `div:has(> [data-page-scroll-viewport])` | Guard against `overflow: clip` on conversation shell so BB grid height stays intact. |
| `[data-harbor-workspace-tabs]` (Host + Harbor integration) | Harbor thread tab strip (`workspace-tab-shape.css`). | `--surface-recessed` / `--atmo-tab-strip-bg` | Harmonized in `theme-compiler.ts` so ultra-dark themes (`chrome === canvas`) render a cohesive stepped obsidian tab bar rather than an isolated `#1a1a1d` gray divider. |
| `[role="option"]`, `[aria-expanded="true"]`, `[aria-pressed="true"]`, `[aria-selected="true"]` inside `:is(...)` | Universal ARIA state selectors grouped alongside `[data-slot="combobox-item"]` / `[data-popup-open]` / `[data-pressed]` in 162 `mako-code` themes. | Retain valid ARIA branches; prune only unmapped T3-only branches. | AST selector pruning inside `:is()`/`:where()` saves ARIA selectors instead of discarding the entire rule! |

---

## 3. Translation Capability Boundaries (转译能力边界)

Even with lossless token conversion and AST CSS rewriting, the following differences **cannot** be bridged cleanly via pure theme JSON + CSS translation alone:

1. **Divergent DOM Topology & Slot Composition**:
   - T3 mounts `ComposerBanner.Dock`, `ComposerStashBadge` (shoulder tab), `ReadAloudBar`, and attached pending drawers *inside* `<form data-chat-composer-form>` inside an `absolute bottom-0` transparent overlay (`ChatView.tsx`), whereas BB places stacked `PromptStackCard`s as sibling grids above `FORM[data-promptbox]` inside a `sticky bottom-0` `PageShellFooter`. Conditional geometry rules targeting `[data-composer-banner-surface="attached"]` inset measurements or `[data-composer-shoulder-tab]` cannot reproduce absent shoulder-tab DOM nodes.
2. **T3-Exclusive UI Primitives & Attributes (~32.5% of Community CSS Rules)**:
   - Empirical corpus scan across **228** themes (**192** containing custom CSS; `15,149` rules translated vs `7,295` rules skipped under pre-AST regex):
     - `[data-thread-details-card]` (`170` themes): BB has no unified T3 thread-details drawer card.
     - `[data-slot="button"]` (`166`), `[data-popup-open]` (`166`), `[data-slot="select-trigger"]` (`165`), `[data-slot="input"]` (`165`), `[data-highlighted]` (`165`), `[data-slot="switch"]` / `[data-slot="switch-thumb"]` (`164`), `[data-model-picker-*]` (`163`), `[data-slot="kbd"|"command-item"|"badge"|"toast-popup"]` (`163`), `[data-pressed]` (`163`): Base UI (`@base-ui/react`) exposes uniform `data-slot` & state attributes that do not exist cleanly 1:1 on BB's Radix + custom utility button matrix (blindly rewriting `[data-slot="button"]` onto every `button` breaks icon chips, close buttons, and coarse-pointer `44px` touch targets).
     - Base UI animation attributes `[data-starting-style]` / `[data-ending-style]` (`162` themes): BB uses Tailwind `animate-in`/`animate-out` with Radix `data-state="open"|"closed"`. Note `@starting-style` *rules* work when inner selectors are valid (`[data-bb-portaled-overlay][role="dialog"]`), whereas `[data-starting-style]` attribute selectors themselves have no DOM target.
3. **Encapsulated Sub-Renderers (Shadow DOM & `<canvas>`)**:
   - `@pierre/diffs` code/diff viewer isolates internals behind Shadow DOM and only consumes generated TextMate JSON (`pierre-light.json` / `pierre-dark.json`). Arbitrary `.chat-markdown` CSS rules cannot penetrate diff internals; only syntax/code tokens are bridged.
   - `xterm.js` renders to `<canvas>` and consumes only `--terminal-*` / `--ansi-*` variables.
4. **Live Contrast Slider & Unembedded External Theme Assets**:
   - T3 recomputes `--appearance-contrast-boost` & `--appearance-contrast-border-boost` dynamically at runtime. BB uses static theme stylesheets recompiled on pack activation.
   - T3 themes referencing `<themesDir>/<id>.jpg` via `--theme-background-image` work in T3's desktop filesystem loader; unless imported as an inline `data:image/*` / backdrop asset, Atmosphere preserves the palette and flags the missing local image rather than permitting unsafe remote/file fetches.
5. **Plugin Container Layout Constraints**:
   - BB's `PluginPanelView.tsx` mounts every `navPanel` in `-m-4 flex min-h-0 flex-1 flex-col overflow-hidden md:-m-5`. Theme stylesheets do not fix unscrollable plugin surfaces; plugin views themselves must provide a bounded `min-h-0 flex-1 overflow-y-auto` scroll host.

---

## 4. Technical Evaluation: Built-in CSS / AST Parser vs Alternatives

### 4.1 Empirical Findings from Real T3 Corpus (228 Themes, 192 with Custom CSS)

Scanning live feeds from `mako-code/t3code-themes` (`162`), `SunkenInTime/t3-themes` (`140`), `Dave93/t3code-themes` (`5`), and `dracula/t3code` (`1`) revealed four concrete breaking patterns in the original hand-rolled block splitter + regex rewriter:

1. **CSS Nesting Corruption (`&::after` / `&:after`)**: Themes such as `Aurora Blue` nest `&:after { ... }` inside `[data-chat-header]`. A top-level-only `{...}` splitter emits nested rules verbatim inside flat selectors or miscounts braces, corrupting surrounding declarations.
2. **Whole-Rule Collateral Drops inside `:is()` / `:where()`**: Over **94%** (`175/192`) of CSS themes use `:is(...)` (`7,858` occurrences) and **97%** (`181/192`) use `:not(...)`. Grouping BB-compatible ARIA selectors (`[role="option"]`, `[aria-expanded="true"]`, `[aria-pressed="true"]`, `[aria-selected="true"]`) inside `:is([data-slot="combobox-item"], [role="option"])` caused regex-based rejection to discard the **entire** rule whenever a single T3-only branch failed.
3. **Skipped Modern At-Rules (`@starting-style`)**: `162/192` themes use `@starting-style`, which top-level `if (prelude.startsWith("@")) continue;` silently discarded even for supported popup rules.
4. **Security Hardening vs Lexical Evasion**: Blocking CSS hex-escape evasion (`\75 rl(https://...)`, `\40 import`), nested comments inside `url(/*...*/ "http://...")`, and malformed `TokenType.BadUrl` via regex requires maintaining intricate parallel scanners (e.g. duplicating T3's `themeCss.ts` regex state machine).

### 4.2 Option Comparison

| Criterion | A. Legacy Hand-Rolled Block Splitter + Regex | B. `css-tree` (Full Schema AST) | C. `postcss` + `postcss-selector-parser` | D. **`@csstools/css-tokenizer` + `@csstools/css-parser-algorithms` + Semantic Compiler (Chosen)** |
| :--- | :--- | :--- | :--- | :--- |
| **Unpacked Size & Deps** | 0 KB / 0 deps | ~2.16 MB (`css-tree` 1.36 MB + `mdn-data` 800 KB) | ~475 KB + `nanoid`, `source-map-js`, `util-deprecate` | **77 KB total** (`41 KB` + `36 KB`), **0 transitive deps** |
| **License & Runtime Boundaries** | MIT (Owned) | MIT; large `mdn-data` payload in browser bundle | MIT; main entry references Node `fs`/`path`/`url` (conflicts with `depcruise` zero-IO `lib/domain/` rule without bundler shims) | **MIT**, 100% pure ESM/TypeScript, **0 Node core imports** (passes `depcruise` `domain-no-node-core` out of the box) |
| **W3C Security (Escapes / Comments / URL)** | Manual regex mirrors | Full W3C parser | Parser + custom tokenizer walk | **W3C CSS Syntax Level 3 tokenizer** natively decodes hex/char escapes & flags `TokenType.BadUrl` / `Url` / `Function` / `AtKeyword` before rendering |
| **Nested Rules & Modern CSS (`&`, `@starting-style`)** | Broken (`Aurora Blue` leak) & dropped | Supported | Supported (requires `postcss-nested` for flattening if needed) | **Full nested `{}` `SimpleBlockNode` recursion** + `@starting-style` / `@media` / `@supports` / `@layer` traversal |
| **`:is()` / `:has()` / Pseudo Selector Precision** | Collateral drops + pseudo-blind regex | Full AST walk | Strongest selector AST | **`parseCommaSeparatedListOfComponentValues`** recursively inspects `FunctionNode` (`:is`, `:where`, `:has`, `:not`), prunes T3-only branches, and distinguishes composer-outer `::before`/`::after` from inner controls |
| **Structural Fidelity Gain** | Needs heavy compiler patchups anyway | Same compiler limit | Same compiler limit | **Paired with semantic compiler upgrades** (`surfaceRaised`, `[data-promptbox]`, footer gradient) to fix visual seams AST alone cannot reach |

### 4.3 Decision & Implementation Blueprint

**Yes — adopt lightweight W3C CSS Tokenization + Component AST Parsing (`@csstools/css-tokenizer@4.0.3` + `@csstools/css-parser-algorithms@4.0.3`) inside `lib/domain/css-sanitizer.ts`, paired with semantic BB surface compiling in `lib/domain/theme-compiler.ts` and `lib/domain/t3-adapter.ts`.**

Reasons this beats both the legacy regex scanner and heavy full-CSS frameworks (`css-tree` / `postcss`):
1. **Minimal Footprint, Zero Boundary Drift**: Only **77 KB** unpacked, zero dependencies, pure JS/ESM safe for both Atmosphere's Node server (`theme-sync.ts`) and browser Studio bundle (`ImportPackModal.tsx` live preview).
2. **Real Selector Recovery**: Unlocks `@starting-style`, preserves valid ARIA selectors inside `:is(...)` across 160+ Mako/SunkenInTime themes, safely recurses into CSS Nesting (`Aurora Blue`), and distinguishes roof ornaments (`Antigravity Winter` snowdrift / `Axolotl Pond`) from card frame glows (`Somnus · Hanami`) so ornaments hug `[data-promptbox]` when clean or stack roofs when banners exist without trapping BB's bottom workspace bar.
3. **Full Semantic Harmony**: A CSS parser alone **cannot** infer that BB's `ComposerBox` paints `bg-background` instead of `--app-theme-surface-raised`, or that BB's `PageShellFooter` paints an opaque `bg-background` shelf blocking conversation transparency. Pairing the AST parser with semantic compiler elevation fixes closes every gap observed in `Antigravity Winter` cleanly.
