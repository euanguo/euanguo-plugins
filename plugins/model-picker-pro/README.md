# Model Picker Pro (`model-picker-pro`)

Enhance BB's desktop and mobile model picker with **Favorites** starring, **most-recently-used (MRU)** model promotion inside native provider lists, and a unified **Favorites & Recent** tab — with independent feature switches and zero-flicker DOM adaptation.

## Features

- **Per-Feature Toggles (`Settings → Plugins → Model Picker Pro`)**:
  - **Master switch (`enabled`)**: instantly disables all picker injections and restores native BB behavior.
  - **Favorites switch (`favoritesEnabled`)**: shows star buttons on model rows and the Favorites section.
  - **Recent-first switch (`recentFirstEnabled`)**: promotes recently used models to the top of every native provider list (when not searching) using an open-session snapshot so rows never jump while the picker is open.
  - **Auto-open switch (`autoOpenTab`)**: automatically opens the Quick (`Favorites & Recent`) tab when a composer has no model selected yet.
  - **Native pinned limit (`maxPinnedRecent`)**: caps how many Recent rows promote inside each native provider list (`1`–`12`, default `4`), separated from the full history cap.
  - **Recent history limit (`maxRecentModels`)**: configurable stored cap (`5`–`50`, default `12`).
- **Accurate Server-Side Usage Tracking**:
  - Records model usage exclusively from `message.dispatched` (`entry.initiator === "user"`, excluding `hidden` helper threads) so browsing old threads or clicking rows without sending never pollutes Recent or inflates `useCount`.
  - Seeds initial recent history from recent visible threads on first load.
- **BB 0.52+ Safe Adapter**:
  - Reads `<button title>` directly without touching injected star `[title]` attributes (eliminating 60Hz `MutationObserver` feedback loops).
  - Groups promoted native MRU models under a clean `Recent` section header above `Model` and aligns `✓` and `★` inside a single right-edge icon column across native and dedicated lists.
  - Keeps Favorites in stable `addedAt` order, toggles stars in place (`tabindex="-1"` to preserve clean Tab order), skips key hijacking during IME composition, and confirms destructive resets/clears in Settings.
- **Search the Favorites & Recent tab** by model name or ID, provider, or reasoning level.
- **Current model first**: The current model appears above Recent in the quick tab and, when available, in its provider's model list. If it is already in Favorites, it stays there without a second entry.

## Development & Verification

```sh
npm install
npm run check
bb plugin install .
```

See [`PLUGIN_OVERVIEW.md`](PLUGIN_OVERVIEW.md) and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for design details.
