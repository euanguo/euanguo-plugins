<div align="center">

<picture>
  <img src="assets/icon.svg" width="72" height="72" alt="" />
</picture>

# ChatGPT Skin

**The ChatGPT desktop look, applied to bb.**

![bb ≥ 0.51](https://img.shields.io/badge/bb-%E2%89%A5%200.51-88C0D0?style=flat-square)
![light + dark](https://img.shields.io/badge/palette-light%20%2B%20dark-3FA266?style=flat-square)
![29 presets + studio](https://img.shields.io/badge/presets-29%20%2B%20custom%20studio-5E6AD2?style=flat-square)

</div>

A bb theme plugin that reproduces the ChatGPT desktop app's surfaces, text
ladder, accent, and the hover, active, focus, and disabled states of its
buttons, menus, tooltips, switches, and chips — paired with an in-app **ChatGPT
Skin Studio** (`Settings -> Plugins -> ChatGPT Skin`) shipping all **29 official
ChatGPT desktop theme presets** (16 light / 28 dark), **8 ChatGPT account
accents**, live custom token editing, saved personal themes, and bidirectional
`codex-theme-v1:` share-code import/export.

The base palette is declarative (`bb.themes` points at [themes/chatgpt.css](themes/chatgpt.css)),
while preset switching and custom overrides are persisted in BB plugin SQLite
storage via `server.ts` RPC and applied live through a lightweight headless
overlay whenever the ChatGPT palette is active (automatically unloading when
another BB theme is selected).

## Install

```sh
cd plugins/chatgpt-skin
npm install                 # dev types only; the plugin has no runtime deps
bb plugin build .
bb plugin install "path:$PWD" --yes
```

Then pick **ChatGPT** in bb's theme picker. After an edit, `bb plugin build .`
followed by `bb plugin reload chatgpt-skin` is the short loop;
`bb plugin remove chatgpt-skin` uninstalls it.

## What it covers

bb's UI is token-driven — a button renders `hover:bg-state-hover`, so setting
the token restyles every component that consumes it, including ones added
later. Most of the theme is therefore a token override. The parts bb's token set
cannot express are a small, explicitly listed set of narrow rules at the end of
the stylesheet.

- **Surfaces and text** — the canvas, sidebar, popover, and input ramps, and the
  matching text ladder, in both modes.
- **Interaction states** — hover, active, focus-visible, and disabled for
  buttons, menu rows, tabs, switches, chips, and icon buttons.
- **Overlays** — menus, dialogs, popovers, tooltips, and the command palette.
- **29 official presets & 8 accents** — ChatGPT Default, Catppuccin, Dracula,
  Everforest, GitHub, Gruvbox, Linear, Material, Matrix, Monokai, Night Owl,
  Nord, Notion, OG, One, Oscurange, Proof, Raycast, Rose Pine, Sentry,
  Solarized, Temple, Tokyo Night, Vercel, VS Code Plus, Xcode, Absolutely, Ayu,
  and Lobster, plus all 8 ChatGPT account accents.
- **Custom Theme Studio** — tune Surface, Ink, Accent, Contrast (0–100),
  Opaque vs. frosted glass windows, Diff/Skill semantic colors, and UI/Code
  fonts independently for Light and Dark modes, save named personal themes, and
  import/export `codex-theme-v1:` strings compatible with ChatGPT Desktop.
- **Code themes** — [themes/chatgpt-code-dark.json](themes/chatgpt-code-dark.json)
  and [themes/chatgpt-code-light.json](themes/chatgpt-code-light.json) for
  syntax highlighting, plus live `.bb-code-highlight` Markdown code colors.

## Layout

```
themes/chatgpt.css                      base palette and narrow component rules
themes/chatgpt-code-{dark,light}.json   VS Code / TextMate & Monaco code themes
app.tsx                                 settings section + headless runtime overlay
server.ts & server/                     SQLite persistence + typed RPC contract
lib/presets.ts                          all 29 ChatGPT presets + 8 accents
lib/theme-engine.ts                     contrast/surface derivation + codex-theme-v1 codec
components/                             ChatGPT Skin Studio UI (mirrored @bb-ui/*)
assets/icon.svg                         plugin icon
test/                                   token/selector & studio unit tests
SELECTOR_AUDIT.md                       BB source mapping and maintenance notes
scripts/audit-bb-source.mjs             checks the mapping against a BB checkout
```

## Notes

Every value was measured from the real application rather than eyeballed:
computed custom properties, component styles, and each component's interaction
states were read out of the running app over CDP, and the theme transcribes
those readings. The measurements live outside this repository, in the research
directory that produced it.

## Development checks

```sh
npm test
npm run build
npm run audit:source -- /path/to/get-bb/bb
```

`SELECTOR_AUDIT.md` records the BB source revision used for the selector audit,
the source-owned hook chosen for each component family, and the intentional
fallbacks that remain.

## License

MIT — see [LICENSE](LICENSE).
