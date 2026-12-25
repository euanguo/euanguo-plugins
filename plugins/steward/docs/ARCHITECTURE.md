# Steward Architecture (`plugins/steward`)

## 1. Zero-`zod` Browser Bundle Split

- `lib/domain/` holds 100% pure TypeScript models, templates, markdown helpers, and `steward-card` parsers with **zero `zod` imports**.
- `server/contract.ts` defines the Zod-validated `defineRpcContract` surface with live cache tags (`stewards:list`, `steward:<id>`, `steward:<id>:chats`, `steward:<id>:home`, `steward:<id>:items`, `steward:<id>:schedules`).
- Frontend modules (`app.tsx`, `hooks/`, `components/`) reference the contract strictly via `import type { StewardRpcContract } from "../server/contract.ts"`.

## 2. Immutable 5-Table SQLite Schema (`v1`)

`server/db.ts` defines `STEWARD_MIGRATIONS` (append-only for `bb.storage.migrate`):

1. `stewards` — identity, portable slug, host/home environment binding, runtime options (`provider_id`, `model`, `reasoning_level`, `service_tier`, `permission_mode`), `follow_up_mode`, `first_run_state`, `paused`
2. `steward_chats` — `home | topic | worker | schedule` chats linked to hidden BB `thread_id`s, optional `worktree_env_id`/`branch_name`/`pr_url`, and `is_owner_only`
3. `steward_items` — six-state work items (`planned`, `working`, `waiting`, `needs_you`, `done`, `canceled`) with optimistic `version` CAS, decisions, wait targets, links, and snooze state
4. `steward_item_events` — append-only event log per work item
5. `steward_schedules` — `cron | once | event_wait | watch_pr` schedule definitions and cursor state

## 3. `hold: "user"` Steward Home & Memory Safety

- `server/steward-home/file-port.ts` abstracts `bb.sdk.files` (routed by `hostId` and `rootPath`) with loopback-retried reads and non-retried CAS writes, paired with an in-memory SHA-256 adapter for deterministic tests.
- `provisionStewardHome` resolves the personal project (`kind === "personal"`, fallback `"proj_personal"`), creates a persistent `hold: "user"` environment, and seeds `steward.json`, `SOUL.md`, `MEMORY.md`, `memory/archive.md`, `AGENTS.md`, `CLAUDE.md`, and optional template skills.
- `saveHomeFile` validates a strict relative path allowlist and maps SHA-256 CAS conflicts to `experimental_PluginRpcRefusal({ code: "conflict" })`.
- `renderFencedMemoryBlock` escapes `<steward-memory-data>` tags and wraps memory inside `<steward-memory-data trust="reference-only">`.
- `appendClosedItemJournal` deterministically appends `- YYYY-MM-DD · [done|canceled] ...` lines to `memory/journal/YYYY-MM.md`.
- `MemoryReaddGuard` + `forgetMemoryFact` suppress forgotten facts silently re-added on `thread.idle` unless the owner's latest message explicitly re-states their core terms.

## 4. Hidden Sessions, Runtime Switching & Idle Reaper

- Each steward owns one canonical `home` chat plus unlimited `topic` chats reusing `homeEnvironmentId` with `visibility: "hidden"`.
- `bb.agents.configure` fails closed (`{ tools: [], skills: [] }`) for non-Steward threads and injects `<first-run>` instructions (while `firstRunState === "pending"`) plus fenced memory for Steward threads.
- `switchStewardRuntime`:
  - Same `hostId` + `providerId`: calls `bb.sdk.threads.update` with `model` / `reasoningLevel` only (**never** `permissionMode` or `serviceTier`; those flow on `threads.send` / `threads.spawn`).
  - Changed `providerId` or `hostId`: optionally provisions a new `hold: "user"` environment on the target host and copies Steward Home files, captures a bounded continuity summary via `threads.output`, spawns a new hidden Home thread, and stops/archives the previous thread in `finally`.
- `bb.background.service("steward-runtime")` reconciles missing `AGENTS.md`/`CLAUDE.md` and stops (without archiving) hidden `home`/`topic` runtimes idle for `>= 25` minutes.

## 5. Harbor-Safe Slot Footprint

`app.tsx` registers only `navPanel` (`/plugins/steward/steward/*`), two fixed `nav-panel` tabs (`home`, `chats`), `experimental_codeFenceRenderer` (`steward-card`), `messageDirective` (`steward-card`), and `settingsSection`. It never registers `experimental_threadList` or `experimental_sidebarNavigation`.

## 6. Resilience (`7010df3` Pattern)

- `server/loopback-retry.ts`: retries idempotent SDK reads up to 3 times (`80ms -> 200ms -> 450ms` jittered backoff) on transient socket failures (`ECONNRESET`, `ECONNREFUSED`, `EPIPE`, `UND_ERR_SOCKET`, `fetch failed`, `AggregateError`), honors `AbortSignal` immediately, and never retries HTTP 4xx/5xx status errors or writes.
- `server/rpc-errors.ts`: maps domain refusals to `experimental_PluginRpcRefusal` and rethrows caller aborts cleanly.

## Attribution

Design concepts inspired by `stablyai/orca`, implemented cleanly against BB Plugin SDK contracts.
