# Model Picker Pro — Architecture

## 1. Storage & Server (`server.ts`, `server/store.ts`, `server/contract.ts`)

`ModelPickerProStore` persists three KV documents in `bb.storage.kv`:
- `mpp_config_v1`: `{ version: 1, enabled, favoritesEnabled, recentFirstEnabled, autoOpenTab, maxRecentModels, updatedAt }`
- `mpp_favorites_v1`: `FavoriteModel[]` (`providerId`, `model`, `reasoningLevel`, `serviceTier?`, `addedAt`)
- `mpp_recent_v1`: `RecentModel[]` (`providerId`, `model`, `reasoningLevel`, `serviceTier?`, `lastUsedAt`, `useCount`), sorted descending by `lastUsedAt` and capped to `config.maxRecentModels`
- `mpp_recent_seeded_v1`: one-time boolean flag after initial visible-thread seeding

All writes serialize through an in-process promise queue (`enqueue`) and sanitize untrusted payloads at the boundary.

### Cross-Thread MRU Tracking

On startup, if `mpp_recent_seeded_v1` is unset, `server.ts` inspects recent visible threads (`visibility !== "hidden"`) via `bb.sdk.threads.list` + `bb.sdk.threads.defaultExecutionOptions` to populate initial MRU history. Live updates come from:
1. `bb.events.on("thread.active")` and `bb.events.on("message.dispatched")` (`entry.initiator === "user"`), filtering out `visibility === "hidden"` background threads;
2. Frontend `recordRecent` RPC calls triggered on picker row clicks and `useComposers()` `onSubmitted` hooks.

Updates broadcast over `bb.realtime.publish(STATE_CHANNEL, ...)` and `bb.rpc.experimental_invalidate([STATE_TAG])` so open windows and Settings refresh reactively without periodic polling.

## 2. Frontend & DOM Adapter (`app.tsx`, `components/`, `lib/`)

- **`ModelPickerOverlay` (`experimental_appOverlay`) & `runtime.ts`**: subscribes to `useComposers()`, `experimental_useActiveComposer()`, and `useRealtime(STATE_CHANNEL)` to bridge compact layouts (where composer `actions` do not mount), track submissions, and hydrate `getState` over `useRpc()` on mount and realtime updates. `runtime.ts` caches the latest validated state in `localStorage` (`bb.model-picker-pro.state.v1`) for instant availability across mobile/PWA wakes and retries via `onNeedState`, `pageshow`, `online`, `focus`, and `visibilitychange` if initial boot RPC fails.
- **`ComposerBridgeAction` (`app.composer.customize` bare banner)**: mounts `[data-bb-mpp-bridge]` inside each composer without consuming one of BB's three inline composer `actions` slots (and stays mounted even when other plugins overflow into "More plugin actions").
- **`PickerProMenu` (`lib/picker-adapter.ts`)**:
  - Works across both desktop popovers and compact/mobile persistent drawers (`[data-persistent-drawer-content]`), observing `data-state`, `inert`, `hidden`, `aria-pressed`, and `aria-expanded` attributes in addition to `childList` so persistent mobile drawers re-initialize cleanly across open/close cycles while ignoring closed `[inert]` / `[data-state="closed"]` drawers.
  - Reads `row.getAttribute("title")` and `:scope > span.truncate` while explicitly excluding `[data-mpp-star]` / `[data-mpp-badge]`, and wraps plugin DOM edits with `observer?.takeRecords()` so mutations never re-enter `MutationObserver`.
  - Resolves the active provider via `aria-pressed="true"` before `border-foreground`, and disables unrouted `byBaseLabel` matching on `showRouteProvider` catalogs unless `<button title>` differs from visual text (`disabledReason`).
  - Anchors Dedicated tab mode with `[data-mpp-dedicated="true"]` (re-asserted on every `sync()` so React `className` re-renders cannot reveal the native listbox underneath), hides both desktop `aria-haspopup="menu"` and mobile inline `aria-expanded` `"More models"`/`"Fewer models"` triggers, sorts Favorites by selected-first then `lastUsedAt`, filters `Recent` to active providers without duplicating Favorites, and renders `.bb-mpp-icon-fallback` monograms when a tab icon is absent.
  - Applies CSS `order` (`-500 + rank`) with `flex-shrink: 0` on `[data-mpp-order]` rows when `recentFirstEnabled` is active and search is empty, keeping `More models` pinned at `order: 1000`.
  - Intercepts `ArrowDown` / `ArrowUp` / `Enter` in capture phase while in Dedicated tab mode or visually reordered native mode so keyboard navigation matches visual order.
- **`ModelPickerProSettings` (`components/ModelPickerProSettings.tsx`)**: built strictly with `@bb-ui/*` primitives (`SettingsSection`, `SettingsRowList`, `SettingsWithControl`, `SettingsListRows`, `SettingsListItem`, `Switch`, `Select`, `Badge`, `Button`, `EmptyStatePanel`, `Alert`).
