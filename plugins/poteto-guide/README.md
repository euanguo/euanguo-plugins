# Poteto Guide (`poteto-guide`)

Interactive BB guide plugin for `poteto-help` and `pstack`: opens a right-side overlay drawer on desktop (`@bb-ui/sheet`) and a swipe-to-dismiss bottom drawer on mobile (`@bb-ui/drawer`), grouping the 34 curated `pstack` skills into 6 intent-based categories alongside collapsible appendix sections for 22 playbooks and 22 principles.

## Features

- **Four low-noise entry points** sharing a lazy headless `experimental_appOverlay` host:
  - Top-right header icon injected left of BB's `Show/Hide right panel` toggle (`app.contentScripts.register`, zero layout shift, cleanup-safe)
  - Sidebar footer action (`app.experimental_sidebarFooter.register`) with a dedicated icon
  - Composer `+` menu (`app.composer.customize.plusMenu`, mobile-compatible)
  - Command palette action (`app.slots.commandPaletteAction`)
- **Responsive dual-surface drawer**:
  - Desktop: right-side `Sheet` (`640px` max width, capped at `90vw`) that leaves chat context visible and closes with Esc/backdrop
  - Mobile / compact viewport: bottom `Drawer` (`max-h-[88dvh]`, drag handle, `data-vaul-no-drag` scroll area, safe-area bottom inset, no auto-focus keyboard jump on open)
- **Plain-Chinese 4-field cards** (summary, scenario, likely actions + caveats, clickable relation chips with back history) plus **one-click collapsed-header Insert / Copy** (desktop `+ 插入` button, mobile `36×36` `+` icon) that inserts native BB `kind: "command"` / `source: "skill"` mention pills and falls back to clipboard when no composer is mounted.
- **Favorites tab & cross-device persistence** (`lib/prefs.ts` + `server/prefs-store.ts`): puts `收藏` first as the default tab, lets users star/unstar skills from any card header, persists `{ lastTab, favorites }` to backend `bb.storage.kv` (synced live via `prefs-changed` realtime events across browsers/devices), and mirrors to `localStorage` (`bb-plugin:<pluginId>:prefs:v1`) for instant frame-1 rendering and automatic one-time migration. Relation jumps show cards without overwriting your saved `lastTab`.
- **Live local install check (RPC `catalog_status`)**: reads `bb.server.experimental_dataDir` (`runtime/global-skills/*/skills` and `AGENTS.md`) on demand when the drawer opens, picking the most complete `poteto-help` snapshot and flagging missing skills or newly installed uncurated `pstack` entries (`ketchup-video`, `make-bot-ui`).

## Architecture

- `app.tsx` — thin entry registering the custom icon, sidebar footer button, composer `+` menu item, command palette action, and lazy overlay.
- `server.ts` + `server/` — read-only `catalog_status` RPC contract and filesystem scanner.
- `lib/` — curated Chinese catalog (`catalog.ts`), pure search/filter/history helpers (`search.ts`), and lightweight drawer state bus (`drawer-bus.ts`).
- `components/` — responsive drawer shell (`PotetoGuideDrawer.tsx`), shared header/list body (`GuideBody.tsx`), single skill card (`SkillCard.tsx`), overlay host (`PotetoGuideOverlay.tsx`), and custom icon (`PotetoMarkIcon.tsx`).

## Development & Verification

```sh
cd plugins/poteto-guide
npm install
npm run check   # typecheck + node --test + check:ui + check:sanitize + bb plugin build
```

From repository root:

```sh
npm run check   # check:sanitize + check:ui + check:repo + check:licenses
```
