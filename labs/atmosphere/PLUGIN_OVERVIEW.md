# Atmosphere

One theme hub for BB: your native themes, the T3 Code community market, arbitrary GitHub
theme repos, and the BB Marketplace's Themes & Appearance catalog — plus opt-in visual
FX that sit behind and around the workspace.

## What you get

- **A single theme library.** Saved and imported packs are listed with search,
  appearance filters (dark / light / dual / FX-only), quick preview, apply, delete, and
  copy-share-code. The native BB theme switcher is on the same screen, and Atmosphere
  steps back to a clean baseline when you pick a native theme so tokens never fight.
- **Three theme sources.** Four curated T3 repos (`mako-code/t3code-themes`,
  `SunkenInTime/t3-themes`, `Dave93/t3code-themes`, `dracula/t3code`), any GitHub repo
  you add by `owner/repo` or URL, and the BB Marketplace Themes & Appearance catalog with
  a reviewed install-plan dialog. Theme cards hydrate real palettes with previews before
  you install.
- **A declarative pack format.** `bb-fx-pack-v1` packs are validated JSON: no executable
  code. Six import formats are accepted — Atmosphere share code, pack JSON, T3
  `ThemeFile v1`, `codex-theme-v1:`, raw GLSL, and standalone BB `theme.css`.
- **Sandboxed backdrops.** Six built-in GLSL presets and a custom editor that speaks
  three dialects (`atmosphere`, `shadertoy`, `ambient`), gated by an offscreen WebGL2
  compile probe. Also gradients, `data:` images, built-in SVG scenes, and texture filters.
  No samplers, includes, or remote fetches.
- **Frost veil, frame rim, composer FX.** Four independent frost surfaces, a perimeter
  sheen, an agent-reactive composer rim for streaming / waiting / error, and five
  particle presets (snow, sakura, rain, firefly, embers) with surface accumulation, edge
  overlays, and IME-safe caret interaction.
- **Coexistence over conquest.** Slot conflicts with other visual plugins are detected
  and offered as a per-slot yield in Atmosphere; it never disables another plugin. A
  single RAF loop, FPS cap, reduced-motion and coarse-mobile degradation, and full
  teardown on reload keep the host responsive.

## Where it sits

Settings → Plugins → Atmosphere is the full studio; the **Themes** sidebar panel is the
same studio in a contained scroll view. FX render on the perimeter only — backdrop at
`z-index: -1`, particles hugging `[data-promptbox-shell]` — so transcripts, diffs, and
editor controls are never covered. `clean-off` is the default: nothing is injected until
you enable a pack or layer.

## CLI

```
bb atmosphere status   [--json]
bb atmosphere packs    [--json]
bb atmosphere apply    <packId> [--json]
bb atmosphere mute     <on|off|toggle> [--json]
bb atmosphere import   <file|https-url|share-code> [--name <n>] [--apply] [--json]
bb atmosphere export   <packId> [--format json|share] [--json]
bb atmosphere conflicts [--json]
```

Exit codes: `0` success, `2` usage/schema/not-found, `3` blocked URL, oversized pack, or
GLSL uniform violation, `4` remote fetch timeout.

## Requirements

BB `0.51` or newer, Node.js `22.16` or newer, and `@get-bb/plugin-sdk` `0.6.252` or
newer. Network access is needed only for the T3/GitHub/BB marketplace browsers; themes
already installed and all FX run offline.
