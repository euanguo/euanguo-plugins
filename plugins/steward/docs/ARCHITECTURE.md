# Steward Architecture (`plugins/steward`)

## 1. Zero-`zod` Browser Bundle Split

- `lib/domain/` holds 100% pure TypeScript models, templates, markdown helpers, and `steward-card` parsers with **zero `zod` imports**.
- `server/contract.ts` defines the Zod-validated `defineRpcContract` surface with live cache tags (`stewards:list`, `steward:<id>`, `steward:<id>:chats`, `steward:<id>:home`, `steward:<id>:items`, `steward:<id>:schedules`).
- Frontend modules (`app.tsx`, `hooks/`, `components/`) reference the contract strictly via `import type { StewardRpcContract } from "../server/contract.ts"`.

## 2. Immutable 5-Table SQLite Schema (`v1`)

`server/db.ts` defines `STEWARD_MIGRATIONS` (append-only for `bb.storage.migrate`):

1. `stewards` — identity, portable slug, host/home environment binding, runtime options (`provider_id`, `model`, `reasoning_level`, `service_tier`, `permission_mode`), `follow_up_mode`, `first_run_state`, `forgotten_memories_json`, `paused`
2. `steward_chats` — `home | topic | worker | schedule` chats linked to hidden BB `thread_id`s (partial unique non-null index + one `home` chat per steward + idle-reaper index), optional `project_id`/`item_uid`/`schedule_id`/`worktree_env_id`/`branch_name`/`pr_url`, `ON DELETE SET NULL` parent FK, and `is_owner_only`
3. `steward_items` — six-state work items (`planned`, `working`, `waiting`, `needs_you`, `done`, `canceled`) with optimistic `version` CAS, decisions, wait targets, links, `ON DELETE SET NULL` chat/steward FKs, and snooze state
4. `steward_item_events` — append-only event log per work item (`ON DELETE CASCADE` on item and steward)
5. `steward_schedules` — `cron | once | event_wait | watch_pr` schedule definitions (`timezone`, `item_uid`, `running_chat_id` FKs) and cursor state

## 3. `hold: "user"` Steward Home & Memory Safety

- `server/steward-home/file-port.ts` abstracts `bb.sdk.files` (routed by `hostId` and `rootPath`), normalizing `scanPath`-relative `listPaths` responses back to `rootPath`-relative POSIX paths, narrowing `isNotFoundError` away from host/project/environment/thread 404s, and using loopback-retried reads with non-retried CAS writes.
- `provisionStewardHome` resolves the personal project (`kind === "personal"`, fallback `"proj_personal"`), creates a persistent `hold: "user"` environment (with compensating `environments.delete` on failure), and seeds `steward.json`, `SOUL.md`, `MEMORY.md`, `memory/archive.md`, `AGENTS.md`, `CLAUDE.md`, and optional template skills.
- `saveHomeFile` requires `expectedSha256` on RPC (`string | null`), validates a strict relative path allowlist, and maps SHA-256 CAS conflicts to `experimental_PluginRpcRefusal({ code: "conflict" })`.
- `renderFencedMemoryBlock` escapes `<steward-memory-data>` tags and wraps memory inside `<steward-memory-data trust="reference-only">`.
- `appendClosedItemJournal` deterministically appends `- YYYY-MM-DD · [done|canceled] ...` lines to `memory/journal/YYYY-MM.md` (up to 5 CAS attempts).
- `MemoryReaddGuard` persists forgotten entries in `stewards.forgotten_memories_json`; `forgetMemoryFact` enforces `>= 3` chars, token-boundary matching, and multi-file CAS rollback; `userExplicitlyRestatedTerms` blocks negation phrases.

## 4. Hidden Sessions, Runtime Switching & Idle Reaper

- Each steward owns one canonical `home` chat plus unlimited `topic` chats reusing `homeEnvironmentId` with `visibility: "hidden"` and `originPluginId: "steward"`.
- `bb.agents.configure` fails closed (`{ tools: [], skills: [] }`) unless `origin.pluginId === "steward"`, `origin.kind !== "fork"`, and the thread either matches a bound `steward_chats.thread_id` or presents a live per-spawn cryptographic `spawnNonce`. It injects `<first-run>` instructions (while `firstRunState === "pending"`) plus fenced memory cached and refreshed on create, reconcile, save, and `thread.idle`.
- Per-steward async mutexes serialize `sendChatMessage`, `switchStewardRuntime`, and `deleteSteward`; `reapIdleHiddenThreads` only stops `status = 'idle'` hidden `home`/`topic` chats older than 25 minutes that hold no active lock.
- `switchStewardRuntime`:
  - Same `hostId` + `providerId`: calls `bb.sdk.threads.update` with `model` / `reasoningLevel` only (**never** `permissionMode` or `serviceTier`) across `home` and non-archived `topic` chats.
  - Changed `providerId` or `hostId`: stops live runtimes first, provisions and copies Steward Home on host change (with compensating delete on error), skips continuity spawn when `previousThreadId === null` (preserving `firstRunState`), spawns replacement + commits DB before archiving old threads, and detaches/archives old `topic` threads.

## 5. Harbor-Safe Slot Footprint

`app.tsx` registers only `navPanel` (`/plugins/steward/steward/*`), two fixed `nav-panel` tabs (`home`, `chats`), `experimental_codeFenceRenderer` (`steward-card`), `messageDirective` (`steward-card`), and `settingsSection`. It never registers `experimental_threadList` or `experimental_sidebarNavigation`.

## 6. Resilience (`7010df3` Pattern)

- `server/loopback-retry.ts`: retries idempotent SDK reads up to 3 times (`80ms -> 200ms -> 450ms` jittered backoff) on transient socket failures (`ECONNRESET`, `ECONNREFUSED`, `EPIPE`, `UND_ERR_SOCKET`, `fetch failed`, `AggregateError`), honors `AbortSignal` immediately, and never retries HTTP 4xx/5xx status errors or writes.
- `server/rpc-errors.ts`: maps domain refusals to `experimental_PluginRpcRefusal` and rethrows caller aborts cleanly.

## Attribution

Design concepts inspired by `stablyai/orca`, implemented cleanly against BB Plugin SDK contracts.
