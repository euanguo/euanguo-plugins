# Steward

Autonomous, file-backed **Stewards** for [BB](https://getbb.app): persistent `hold: "user"` Steward Home environments, three-tier Markdown memory with CAS writes and re-add protection, six-state work items with dual-surface owner asks, hidden Home/Topic sessions, visible Git worktree workers, a live scheduler with `watch-pr` auto-fix, global inbox/routines/console governance, and collaborative `#协同频道` multi-steward channels — wrapped in a bilingual (简体中文 / English) Concierge-grade desktop and mobile UI.

## Feature Matrix

| Area | Capabilities |
| :--- | :--- |
| **Steward Home & Memory** | Personal `hold: "user"` environment seeded with `steward.json`, `SOUL.md`, `MEMORY.md`, `memory/archive.md`, `AGENTS.md`, `CLAUDE.md`, optional template skills; SHA-256 CAS edits with conflict recovery; `<steward-memory-data trust="reference-only">` fencing; deterministic monthly `memory/journal/YYYY-MM.md` appends; `forgetMemoryFact` with `MemoryReaddGuard` |
| **Steward Runtime** | Hidden canonical `home` + unlimited `topic` / `schedule` chats reusing the Home environment; `<first-run>` lifecycle; in-place same-provider model/reasoning switching and cross-provider/cross-host continuity handoff; 25-minute idle hidden-thread reaper protecting live asks |
| **Work Items & Owner Asks** | Unified six-state engine (`planned`, `working`, `waiting`, `needs_you`, `done`, `canceled`) with derived `needs_you / working / waiting / planned / snoozed / stale / closed` grouping, optimistic `version` CAS, append-only event log, snooze, cross-steward reassignment, and channel handoff links; blocking `askOwner` surfaces in the thread composer and inbox with idempotent `answerItem` |
| **Workers & Automation** | Visible managed Git worktree workers on bound standard repositories (`spawnWorker` / `closeWorker`, 2-tool worker scope); `cron-parser` scheduler (`cron`, `once`, `event_wait`, `watch_pr`) with atomic leases, `quietWhenOk` silent runs, `event_wait` conditions, and a 2-round `watch-pr` CI/review auto-fix loop with escalation and `MERGED → done` journal close |
| **Global Governance** | Cross-steward **Inbox** (`needs_you / active / closed`), **Routines** list + monthly calendar across all 4 schedule kinds, **Console** with global pause, quiet hours, default host, host health, 60s-cached quota rings, and 7d/30d per-steward activity; deterministic one-sentence blueprint synthesis and 3 starter teams |
| **`#协同频道` Channels** | Multi-steward channels with four topologies (`free`, `sequential`, `review` with automatic revision, `debate` with lead synthesis), strict per-member hidden projection thread isolation, boundary-aware `@mentions`, sticky run stepper with stop control, message forwarding, structured handoff items linked to `steward_items`, and member collage avatars |
| **Concierge UX** | Desktop 4-domain sidebar (Inbox / Routines / Console + Stewards + `#Channels`); native mobile 4-tab bar (Chats / Inbox / Routines / Console) with LIFO back history and Quick Switch drawer; chat page with in-page runtime capsule, pinned Home + Topic strip, and embedded adaptive 4-tab Inspector (docked right at `>= 900px`, single-layer sheet below); three-mode create flows (one-sentence blueprint / starter team / custom) |
| **Avatars** | `@dotcraft/avatar` (Apache-2.0) offline deterministic SVG micro-mecha avatars in a lazy chunk + Avatar Studio; local center-cropped PNG/JPEG/WebP uploads `<= 256 KB` (SVG rejected) with symbol fallback; zero-extra-dependency channel avatars built from member avatar collages |
| **Platform Hygiene** | 11-table append-only SQLite schema (`v1` + `v2` + `v3`, immutable hashes); zero runtime `zod` in browser chunks; `dist/app.js < 80 KB`; `@bb-ui/*` primitives only with zero raw HTML form controls; namespaced `steward-*` icon whitelist; native BB right panel freed for Terminal/Diff/Browser; bilingual `zh/en` dictionary with 100% key parity |

## Architecture Highlights

- **Storage (`server/db.ts`, `server.ts`)**: `STEWARD_MIGRATIONS` has 32 append-only statements across 11 orthogonally scoped tables — 5 core Orca tables (`stewards`, `steward_chats`, `steward_items`, `steward_item_events`, `steward_schedules`), 1 global settings row (`steward_settings`), and 5 `#协同频道` tables (`steward_channels`, `steward_channel_members`, `steward_channel_projections`, `steward_channel_messages`, `steward_channel_runs`). `v1` (`0..12`) and `v2` (`13..14`) are pinned byte-for-byte in tests; `PRAGMA foreign_keys = ON` enforces cascade/nullify contracts.
- **Channels Engine (`server/channels/`)**: `channel-service.ts` owns keyed channel/post/projection locks, lazy hidden projection threads bound synchronously on spawn before nonce cleanup, `activeDispatches` run/step correlation, run supersession, forwarding, and handoffs; `channel-topology.ts` plans all four topologies bilingually; `channel-store.ts` handles persistence and detail aggregation; `channel-projection-gate.ts` verifies multi-nonce pending spawns. Projection threads receive only `steward_items` and `steward_memory` and never share private Home/Topic transcript context.
- **Frontend Shell (`app.tsx`, `components/`, `lib/`)**: registers only `navPanel` (with `experimental_sidebar`, `experimental_usePageTitle`, `experimental_useBadge`), `steward-card` fence/directive renderers, `steward-ask` pending interaction, `settingsSection`, and `steward-*` icons — no `headerContent` and no `appPanel.experimental_tab`. Heavy views and `@dotcraft/avatar` load lazily. A module-level reactive `zh/en` store keeps every BB React root in sync, while `escape-guard.ts` filters `inert`/closed persistent drawers via `hasPortaledOverlayAbove`.
- **Agent Tools & CLI (`server/tools.ts`, `server/cli.ts`, `skills/steward/SKILL.md`)**: 4 task-level strict-schema TOON tools (`steward_items`, `steward_memory`, `steward_work`, `steward_schedules`) with `< 1.5 KB` concise payloads, `> 4 KB` atomic spill-to-file handles, Poka-Yoke omissions for owner-only decisions, and a compact operator skill; `bb steward` CLI mirrors routine list/show/create/item/memory/schedule operations.

## CLI & ACI Quick Reference

```sh
bb steward list [--json]              # alias: status
bb steward show <slug|id> [--json]
bb steward create --name <n> --provider <p> --model <m> [--template <id>]
bb steward item list --steward <slug> [--state <s>] [--group <g>]
bb steward item create --steward <slug> --title <t>
bb steward item update <uid> --state <s>
bb steward item answer <uid> --decision <id>=<value>
bb steward memory read|remember|forget ...
bb steward schedule list --steward <slug>
```

Agent tools inside Steward sessions:

- `steward_items` — list / get / create / update / ask / comment / reassign (`experimental_alwaysListed: true`).
- `steward_memory` — read / search / topics / remember / forget.
- `steward_work` — list / spawn / status / steer / watch_pr / close Git worktree workers.
- `steward_schedules` — list / create / update / pause / resume / delete `cron`, `once`, `event_wait`, and `watch_pr` schedules.

## Documentation & Verification

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — source-of-truth schema, backend modules, RPC contracts, channel engine, UI architecture, tests, and invariants.
- [`docs/V2_UX_CHANNELS_PLAN.md`](docs/V2_UX_CHANNELS_PLAN.md) — Steward v2 UX + `#协同频道` + `@dotcraft/avatar` design plan and wave status.
- [`skills/steward/SKILL.md`](skills/steward/SKILL.md) — operator guide for Steward sessions.

```sh
npm install
npm run check       # typecheck + biome lint + bb plugin build . + node --test
npm run doctor      # bb plugin doctor .
```

## Attribution

Design concepts inspired by `stablyai/orca`, implemented natively against BB Plugin SDK contracts. Avatar rendering uses `@dotcraft/avatar` (Apache-2.0) from `DotHarness/dotcraft`; see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
