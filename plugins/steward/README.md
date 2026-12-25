# bb-plugin-steward

Autonomous, file-backed stewards for [BB](https://getbb.app).

Steward combines a durable **Orca-style engine** (persistent `hold: "user"` Steward Home, CAS Markdown memory, six-state work items, hidden Home/Topic sessions, visible Git worktree workers, `cron-parser` scheduling, and a 2-round `watch-pr` auto-fix loop) with a bilingual Concierge-grade UI (desktop 4-domain sidebar, mobile 4-tab navigation, embedded adaptive Inspector, `@dotcraft/avatar` studio) and collaborative **`#协同频道`** multi-steward channels with four workflows and strict per-member projection isolation.

## Highlights

- **11-table append-only SQLite schema** (`v1` + `v2` + `v3`) with immutable migration hashes and explicit foreign-key cascades.
- **Global governance** — cross-steward Inbox, Routines list/calendar, and Console (global pause, quiet hours, host health, cached quota rings, 7d/30d activity).
- **`#协同频道`** — `free` / `sequential` / `review` / `debate` topologies, `@mentions`, sticky run stepper, message forwarding, and handoff items linked to `steward_items`.
- **Agent-ready** — 4 strict TOON ACI tools (`steward_items`, `steward_memory`, `steward_work`, `steward_schedules`), compact `<= 60`-line operator skill, and `bb steward` CLI.
- **Hygiene** — zero runtime `zod` in browser chunks, `dist/app.js < 80 KB`, lazy `@dotcraft/avatar` chunk, `@bb-ui/*` primitives only, namespaced `steward-*` icon whitelist, and native BB right panel left free for Terminal/Diff/Browser.

## Commands

```sh
npm install
npm run check      # typecheck + biome lint + bb plugin build . + node --test
npm run doctor     # bb plugin doctor .
bb steward status  # inspect configured stewards
```

## Architecture & Overview

- [`PLUGIN_OVERVIEW.md`](PLUGIN_OVERVIEW.md) — User-facing capabilities, feature matrix, architecture highlights, and CLI / ACI reference
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Schema (`v1` + `v2` + `v3`), RPC contracts, Steward Home, sessions, channel engine, UI shell, worktree workers, scheduler/`watch-pr`, and bundle hygiene invariants
- [`docs/V2_UX_CHANNELS_PLAN.md`](docs/V2_UX_CHANNELS_PLAN.md) — Steward v2 UX + `#协同频道` + `@dotcraft/avatar` plan and wave status
- [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) — `@dotcraft/avatar` (Apache-2.0) and other dependency notices

## Attribution

Design inspiration acknowledged from `stablyai/orca`. Avatar rendering uses `@dotcraft/avatar` from `DotHarness/dotcraft` (Apache-2.0).

## License

MIT
