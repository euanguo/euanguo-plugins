# Model Picker Pro (`model-picker-pro`)

Enhance BB's desktop and mobile model picker with **Favorites** starring, **most-recently-used (MRU)** model promotion inside native provider lists, and a unified **Favorites & Recent** tab — with independent feature switches and zero-flicker DOM adaptation.

## Features

- **Per-Feature Toggles (`Settings → Plugins → Model Picker Pro`)**:
  - **Master switch (`enabled`)**: instantly disables all picker injections and restores native BB behavior.
  - **Favorites switch (`favoritesEnabled`)**: shows star buttons on model rows and the Favorites section.
  - **Recent-first switch (`recentFirstEnabled`)**: promotes recently used models to the top of every native provider list (when not searching) and displays the Recent section.
  - **Auto-open switch (`autoOpenTab`)**: automatically opens the Quick (`Favorites & Recent`) tab when a composer has no model selected yet.
  - **Recent history limit (`maxRecentModels`)**: configurable cap (`5`–`50`, default `12`).
- **Server-Wide Usage Tracking**:
  - Records model selections from composer clicks and submissions (`useComposers().onSubmitted`), plus server-side thread events (`thread.active` and `message.dispatched`, excluding `hidden` helper threads).
  - Seeds initial recent history from recent visible threads on first load.
- **BB 0.52+ Safe Adapter**:
  - Reads `<button title>` directly without touching injected star/badge `[title]` attributes (eliminating 60Hz `MutationObserver` feedback loops).
  - Keeps `flex-shrink: 0` on reordered native listbox rows and synchronizes `ArrowUp` / `ArrowDown` / `Enter` keyboard navigation with visual MRU order and the Quick tab.

## Development & Verification

```sh
npm install
npm run check
bb plugin install .
```

See [`PLUGIN_OVERVIEW.md`](PLUGIN_OVERVIEW.md) and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for design details.
