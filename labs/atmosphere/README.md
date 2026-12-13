# Atmosphere

> [!NOTE]
> **Status: Archived in `labs/`** — Preserved under `labs/atmosphere/` for reference and removed from the active `.bb/plugins.json` catalog.

Theme hub, community theme browser, and opt-in visual FX runtime for BB. Atmosphere
keeps BB's own theme catalog in one place, imports T3 Code / community themes into a
single declarative pack format, and adds an optional atmosphere layer over whatever
theme you keep.

Everything renders on the perimeter: behind the workspace, along frame seams, and
hugging the composer rim. Transcripts, diffs, terminals, and editor controls stay
untouched.

## Features

### Theme Hub

- **One library for every theme.** `Settings → Plugins → Atmosphere` (or the `Themes`
  sidebar panel) lists saved and imported packs with search, appearance filters
  (dark / light / dual / FX-only), quick preview, apply, delete, and copy-share-code.
- **Native host theme switcher.** Applies BB's own themes through `bb.sdk.theme.set`,
  shows the detected active theme, and steps Atmosphere back to the clean baseline
  when you switch to a native theme so tokens never fight.
- **`clean-off` baseline.** The single built-in pack injects nothing and preserves the
  current BB theme exactly. FX tuning on a built-in pack forks a saved
  `custom-fx-overlay` pack instead of mutating built-ins.
- **Conflict negotiation.** Detects enabled sibling visual plugins per FX slot and
  offers to yield that slot in Atmosphere; it never disables another plugin.

### T3 / GitHub / BB marketplace browser

- **Curated T3 market.** `mako-code/t3code-themes`, `SunkenInTime/t3-themes`,
  `Dave93/t3code-themes`, and `dracula/t3code`, browsable with repo, appearance,
  format (T3 JSON / BB CSS / GLSL), group filters, search, and pagination.
- **Any GitHub repo.** Paste `owner/repo` or a repo URL to add a custom source, keep it
  across restarts (SQLite), refresh with a `30 min` scan cache (`7 d` for swatches) and a
  stale marker, or remove it.
- **Swatch hydration.** The backend fetches theme files and extracts names, palettes,
  and preview metadata so cards show real colors before install.
- **One-click install.** A plain `https://` raw/GitHub-blob URL is fetched by the
  server, parsed, saved, and applied; the pack records its source repo, URL, preview,
  and category.
- **BB Marketplace browse.** Lists BB Marketplace `Themes & Appearance` plugins, shows
  the resolved install source in a confirmation dialog, and installs through the SDK
  catalog job API. A marketplace plugin's repo can be added as a theme source in one
  click.

### `bb-fx-pack-v1` declarative packs

- **One schema, fail closed.** `schemaVersion: 1` packs carry name, author,
  description, optional source metadata, layer settings, motion policy, optional
  `extraCss`, and optional token bundles (`dual` / `fixed-dark` / `fixed-light` with
  light and dark palettes plus optional translated CSS). Every entry point — RPC,
  CLI, share code, SQLite load — runs the same Zod validation and the same CSS / GLSL
  / data-URI sandbox.
- **Six import formats.** Atmosphere share code (`atmosphere-pack-v1:` base64url),
  atmosphere pack JSON, T3 `ThemeFile v1` (`.json`), `codex-theme-v1:` strings, raw
  GLSL fragments, and standalone BB `theme.css` files.
- **Portable share codes.** Export any pack as JSON or a portable share string; packs
  are capped at 256 KiB, translated/extra CSS at 160 KiB, GLSL at 32 KiB, and 40 saved
  packs.
- **Real theme compilation.** Token packs compile to a full BB semantic theme
  (`theme.css` plus `pierre-light.json` / `pierre-dark.json`) written atomically to
  `<themeRoot>/Atmosphere-Pack/`, with WCAG AA contrast repair during import.

### 3-dialect sandboxed GLSL backdrop

- **Dialects:** `atmosphere`, `shadertoy` (BB Glass compatible), and `ambient` (BB
  Ambient compatible), plus six built-in presets (`aurora`, `flow`, `nebula`, `waves`,
  `silk`, `contours`) and a custom editor.
- **Sandbox:** uniform allowlist only (plus a `p_*` prefix for pack-owned parameter
  uniforms), no samplers, no uniform blocks, no `#include`, no external fetches. Custom
  shaders are verified by an offscreen WebGL2 compile probe before being applied.
- **Renderers:** a single WebGL2 context capped at a `600k` pixel budget with a static
  gradient fallback on context loss, and slow-frame quarantine (`>50ms`).
- **Other backdrops:** animated gradients, `data:` image backdrops (fit, opacity,
  blur), four built-in SVG scenes (`evergreen`, `hanami`, `rainlight`, `laserdisc`) or
  a custom sanitized SVG, and five texture filters (`scanlines`, `dither`, `halftone`,
  `ascii`, `haze`).

### Frost veil

- **Four surfaces, independent control:** canvas, sidebar, composer, and popover each
  get their own opacity floor (`0.58` / `0.58` / `0.80` / `0.88`) and a shared blur
  (`0–28px`) with a show-through budget (`0–0.85`).
- **CSS-variable driven.** Slider drags rewrite root variables instead of re-parsing a
  stylesheet, so there is no flash on each move; narrow viewports and coarse pointers
  force opaque surfaces so BB's mobile drawer never bleeds double text.

### Agent-reactive frame rim

- **Sheen:** a perimeter sheen with `still` / `slow` / `flowing` motion and
  `subtle` / `balanced` / `vivid` intensity.
- **Agent rim:** pulses the composer shell (`[data-promptbox-shell]`) for streaming,
  waiting, and error states, tinted from the active theme's semantic colors. State
  comes from BB sidebar thread signals through a zero-DOM bridge, not polling.

### Composer particle FX

- **Five presets:** `snow`, `sakura`, `rain`, `firefly`, `embers`, with `light` /
  `gentle` / `heavy` density.
- **Surface behavior:** accumulates on stacked composer bars (follows their rounded
  corners via `ResizeObserver`), dims when the composer scrolls up, and supports edge
  overlays (`frost`, `bloom`, `dew`, `glow`).
- **IME-safe caret interaction:** `off` / `gentle` / `normal` / `strong` impulses from
  caret movement. Input events fired during IME composition are ignored and the plugin
  never mutates the selection.

### Runtime discipline

- One `requestAnimationFrame` loop with a `15` / `30` / `60` FPS cap, `dt <= 0.05s`,
  `pauseWhenHidden`, `prefers-reduced-motion` static degradation, and coarse-mobile
  degradation.
- A content script owns all DOM, canvas, WebGL, and observers and tears everything down
  on `AbortSignal` (reload, disable, unload), including context release and node
  removal.
- Config lives in BB's SQLite (`atmosphere_kv`) as the source of truth, is broadcast on
  `atmosphere:config` for multi-window parity, and is cached in `localStorage` for
  instant first paint. Slider edits are debounced `200ms` and flushed on
  `pagehide` / `visibilitychange`.

### `bb atmosphere` CLI

```
bb atmosphere status   [--json]
bb atmosphere packs    [--json]
bb atmosphere apply    <packId> [--json]
bb atmosphere mute     <on|off|toggle> [--json]
bb atmosphere import   <file|https-url|share-code> [--name <n>] [--apply] [--json]
bb atmosphere export   <packId> [--format json|share] [--json]
bb atmosphere conflicts [--json]
```

`import` also accepts pasted pack JSON, CSS, or GLSL text, resolves relative paths
against the current directory, and rewrites GitHub blob URLs to raw content. Exit codes:
`0` success, `2` usage/schema/not-found, `3` blocked URL, oversized pack, or GLSL
uniform violation, `4` remote fetch timeout.

## Install

Because Atmosphere lives under `labs/` (outside `.bb/plugins.json`), install by subdirectory or from a local checkout:

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --subdirectory labs/atmosphere
```

Or from a local checkout:

```sh
bb plugin install . --yes
bb plugin reload atmosphere
```

## Where it sits

- **Settings → Plugins → Atmosphere** — full studio (embedded scroll).
- **Sidebar → Themes** — the same studio in a contained scroll panel.
- **Composer shell** — particle FX, agent rim, sheen.
- **Backdrop layer** — behind workspace content at `z-index: -1`.

No network access is needed for local packs, host themes, or FX. The T3/GitHub market
and BB Marketplace browser do need network access.

## Architecture

```
labs/atmosphere/
├── app.tsx                  frontend entry: content script + app overlay + settings/nav panels
├── server.ts                backend entry: SQLite store, RPC contract, CLI, theme sync
├── lib/
│   ├── constants.ts         plugin id, channels, storage keys, size caps
│   ├── domain/              pure zero-IO core: schema, CSS/GLSL sanitizers, T3 adapter,
│   │                        theme compiler, veil CSS, particle stepper, conflict detector
│   └── runtime/             browser content script: mount, single RAF loop, DOM compositor,
│                            WebGL backdrop, composer particles, localStorage bridge
├── server/                  contract, migrations, store, fetchers, repo catalog,
│                            BB market bridge, managed theme writer, CLI
├── components/              Studio UI (Theme Hub, T3 market, BB market, FX studio)
├── bb-ui/                   mirrored @bb-ui primitives (generated, never hand-edited)
├── docs/z2o/                constitution, design, architecture, specs
└── test/                    node:test suites for schema, import, runtime, markets
```

Dependency direction is enforced by `.dependency-cruiser.cjs`: `lib/domain` stays free
of Node, React, SDK, and server imports; `lib/runtime` never imports React or server
code; components and `app.tsx` use `@get-bb/plugin-sdk/app` only; no cycles and no
cross-plugin imports. `knip.json` blocks phantom and unresolved imports.

## Development

```sh
cd labs/atmosphere
npm install

npm run typecheck        # tsc --noEmit
npm test                 # node --test on test/*.test.ts
npm run lint:boundaries  # dependency-cruiser DAG gate
npm run lint:knip        # dead code / phantom import gate
npm run lint:licenses    # runtime dependency license allowlist
npm run build            # bb plugin build
```

`npm run check` runs typecheck, tests, boundaries, knip, licenses, and build.
`npm run check:all` additionally runs the shared UI mirror check and the repository
sanitization check. After changing `bb-ui.json`, regenerate `bb-ui/` from the
repository root with `node scripts/sync-bb-ui.mjs --sync-plugins`.

## Requirements

BB `0.51` or newer, Node.js `22.16` or newer, and `@get-bb/plugin-sdk` `0.6.252` or
newer. Optional network access for the T3/GitHub/BB marketplace browsers.

## License

MIT — see [LICENSE](./LICENSE).
