# Model Picker Pro — Architecture

## 1. Storage & Server (`server.ts`, `server/store.ts`, `server/contract.ts`)

`ModelPickerProStore` persists three KV documents in `bb.storage.kv`:
- `mpp_config_v1`: `{ version: 1, enabled, favoritesEnabled, recentFirstEnabled, autoOpenTab, maxRecentModels, maxPinnedRecent, updatedAt }`
- `mpp_favorites_v1`: `FavoriteModel[]` (`providerId`, `model`, `reasoningLevel`, `serviceTier?`, `addedAt`)
- `mpp_recent_v1`: `RecentModel[]` (`providerId`, `model`, `reasoningLevel`, `serviceTier?`, `lastUsedAt`, `useCount`), sorted descending by `lastUsedAt` and capped to `config.maxRecentModels`
- `mpp_recent_seeded_v1`: one-time boolean flag after initial visible-thread seeding

All writes serialize through an in-process promise queue (`enqueue`) and sanitize untrusted payloads at the boundary. `maxRecentModels` controls stored history capacity (`3`–`50`, default `12`), while `maxPinnedRecent` independently caps how many recent rows are promoted inside each native provider list (`1`–`12`, default `4`).

### Cross-Thread MRU Tracking

On startup, if `mpp_recent_seeded_v1` is unset, `server.ts` inspects recent visible threads (`visibility !== "hidden"`) via `bb.sdk.threads.list` + `bb.sdk.threads.defaultExecutionOptions` to populate initial MRU history. Live updates come exclusively from `bb.events.on("message.dispatched")` (`entry.initiator === "user"`, excluding `visibility === "hidden"` background threads), so viewing/switching old threads (`thread.active`) or clicking rows without sending never pollutes Recent ordering or inflates `useCount`. `thread.created` and `thread.active` only warm `threadMetaCache`.

Updates broadcast over `bb.realtime.publish(STATE_CHANNEL, ...)` and `bb.rpc.experimental_invalidate([STATE_TAG])` so open windows and Settings refresh reactively without periodic polling.

## 2. Frontend & DOM Adapter (`app.tsx`, `components/`, `lib/`)

- **`ModelPickerOverlay` (`experimental_appOverlay`) & `runtime.ts`**: subscribes to `useComposers()`, `experimental_useActiveComposer()`, and `useRealtime(STATE_CHANNEL)` to bridge compact layouts (where composer `actions` do not mount) and hydrate `getState` over `useRpc()` on mount and realtime updates. `runtime.ts` caches the latest validated state in `localStorage` (`bb.model-picker-pro.state.v1`) for instant availability across mobile/PWA wakes and retries via `onNeedState`, `pageshow`, `online`, `focus`, and `visibilitychange` if initial boot RPC fails.
- **`ComposerBridgeAction` (`app.composer.customize` bare banner)**: mounts `[data-bb-mpp-bridge]` inside each composer without consuming one of BB's three inline composer `actions` slots (and stays mounted even when other plugins overflow into "More plugin actions").
- **`PickerProMenu` (`lib/picker-adapter.ts`)**:
  - Works across both desktop popovers and compact/mobile persistent drawers (`[data-persistent-drawer-content]`), marking the open model-picker drawer with `[data-mpp-drawer="true"]` (removed on close/disable) to cap its height at `min(62dvh, calc(92dvh - var(--bb-drawer-keyboard-inset, 0px) - 4rem))` matching `workflow-harness`, and observing `data-state`, `inert`, `hidden`, `aria-pressed`, and `aria-expanded` attributes in addition to `childList` so persistent mobile drawers re-initialize cleanly across open/close cycles while ignoring closed `[inert]` / `[data-state="closed"]` drawers.
  - Reads `row.getAttribute("title")` and `:scope > span.truncate` while explicitly excluding `[data-mpp-star]` / `[data-mpp-badge]`, and wraps plugin DOM edits with `observer?.takeRecords()` so mutations never re-enter `MutationObserver`.
  - Resolves the active provider via `aria-pressed="true"` before `border-foreground`, and disables unrouted `byBaseLabel` matching on `showRouteProvider` catalogs unless `<button title>` differs from visual text (`disabledReason`).
  - Freezes a per-open **session order snapshot** (`SessionSnapshot`: lazy per-provider `nativeRecentByProvider` capped by `maxPinnedRecent`, plus fixed `dedicatedEntries`) so clicking a row, toggling a star, or receiving background realtime updates never jumps rows out from under the pointer; new ordering applies on the next open (or immediately when config toggles change).
  - Anchors Dedicated tab mode with `[data-mpp-dedicated="true"]` (re-asserted on every `sync()` so React `className` re-renders cannot reveal the native listbox underneath), hides both desktop `aria-haspopup="menu"` and mobile inline `aria-expanded` `"More models"`/`"Fewer models"` triggers, keeps Favorites in stable `addedAt` ascending order, patches selection/star state in place without jumping sections or scroll, filters `Recent` to active providers without duplicating Favorites, and renders `.bb-mpp-icon-fallback` monograms when a tab icon is absent.
  - Applies CSS `order` (`-500 + rank`) with `flex-shrink: 0` on `[data-mpp-order]` rows when `recentFirstEnabled` is active and search is empty, scopes header pinning to `[data-mpp-header-row]` (first non-button child only), adds a subtle divider via `[data-mpp-recent-end="true"]` when unpinned rows follow, and keeps `More models` pinned at `order: 1000`.
  - Uses per-row `pendingKeys` locks on star toggles, keeps star buttons out of Tab order (`tabindex="-1"`) so Tab jumps cleanly between Search and Reasoning, only inherits live composer `reasoningLevel`/`serviceTier` when starring the currently selected model, skips `Enter` interception during IME composition (`isComposing` / `keyCode === 229`), and clears stale `data-last-hovered` highlights during keyboard navigation.
  - Uses `aria-pressed` when falling back to DOM switching in `applyViaDom` and guards `closeMenu()` so `Escape` dispatches on the open menu root.
- **`ModelPickerProSettings` (`components/ModelPickerProSettings.tsx`)**: built strictly with `@bb-ui/*` primitives (`SettingsSection`, `SettingsRowList`, `SettingsWithControl`, `SettingsListRows`, `SettingsListItem`, `Switch`, `Select`, `Badge`, `Button`, `ConfirmDeleteDialog`, `EmptyStatePanel`, `Alert`), tracks per-action `busyKeys`, guards `load()` against stale responses, exposes separate controls for `maxPinnedRecent` and `maxRecentModels`, and confirms destructive `resetAll` / `clearFavorites` / `clearRecent` actions with inline error display inside the dialog.
