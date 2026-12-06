Light and dark palettes that reproduce the ChatGPT desktop app's surface ramp, text ladder, and accent, paired with a dedicated settings studio holding all 29 ChatGPT desktop theme presets, 8 ChatGPT accents, and custom skin controls.

## What you get

Every interaction state is themed, not only the resting look: hover, active, focus-visible, and disabled across buttons, menu rows, tabs, switches, chips, and icon buttons. Menus, dialogs, popovers, tooltips, and the command palette share one surface ramp, so an overlay opened from anywhere in bb lands on the same material.

Open **Settings -> Plugins -> ChatGPT Skin** to switch independently between 16 light and 28 dark presets from the ChatGPT desktop app (including Catppuccin, Dracula, Everforest, GitHub, Gruvbox, Linear, Matrix, Nord, Notion, OG, Raycast, Rose Pine, Solarized, Tokyo Night, Vercel, VS Code Plus, Xcode, and more), pick any of the 8 ChatGPT accent colors, tune surface, ink, accent, contrast (0-100), opaque vs. frosted windows, semantic diff colors, and fonts, save your own custom themes, or import and export `codex-theme-v1:` share strings.

## How it works

bb's interface is token-driven. The base stylesheet overrides bb's semantic tokens and narrow component hooks, while preset and custom overrides are stored in plugin SQLite storage and applied live only when the ChatGPT palette is active. Switching to any other bb theme removes the runtime overrides immediately.

## Requirements

bb 0.51 or newer. Install the plugin, enable **ChatGPT** in the theme picker (or directly from the plugin settings page), and customize light and dark palettes independently.

[Source and installation](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/chatgpt-skin#readme)
