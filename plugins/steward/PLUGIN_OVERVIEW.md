# Steward

Autonomous file-backed stewards for BB with persistent `hold: "user"` Steward Home environments, three-tier markdown memory with CAS writes, six-state work items, hidden Home/Topic sessions, and a Harbor-safe zero-`zod` UI shell.

## Wave 1 Scope

- Immutable 5-table SQLite schema (`stewards`, `steward_chats`, `steward_items`, `steward_item_events`, `steward_schedules`)
- Persistent `hold: "user"` personal environments seeded with `steward.json`, `SOUL.md`, `MEMORY.md`, `memory/archive.md`, `AGENTS.md`, `CLAUDE.md`, and optional template skills
- SHA-256 CAS file writes, `<steward-memory-data>` untrusted-data fencing, deterministic monthly journal appends, and `MemoryReaddGuard`
- Hidden canonical `home` chat and `topic` chats reusing `homeEnvironmentId`, `<first-run>` lifecycle, safe `switchStewardRuntime` (same-provider in-place vs cross-provider/cross-host continuity handoff), and 25-minute idle hidden-thread reaper
- Minimal Harbor-safe `app.tsx` shell registering `navPanel`, fixed `home` / `chats` tabs, `steward-card` fence & directive renderers, `pendingInteraction` (`steward-ask`), and `settingsSection` without touching `experimental_threadList` or `experimental_sidebarNavigation`

## Wave 2 Scope

- 6-state `StewardItem` engine with pure-TS derived grouping (`needs_you -> working -> waiting -> planned -> snoozed -> stale -> closed`), optimistic `version` CAS, automatic `memory/journal/YYYY-MM.md` append on close, and cross-steward reassignment
- Dual-surface synchronous blocking ask (`askOwner` via `bb.ui.requestInput` + `answerItem` RPC/CLI) unified with zero desync and reload-safe disposal
- 4 role-scoped strict TOON ACI tools (`steward_items`, `steward_memory`, `steward_work`, `steward_schedules`), `< 1.5 KB` concise budget, atomic `> 4 KB` spill-to-file (`<= 40` files), Poka-Yoke safety, and lean `skills/steward/SKILL.md`
- Declarative `bb steward` CLI (`list`/`status`, `show`, `create`, `item list/create/update/answer`, `memory read/remember/forget`, `schedule list`) and complete Wave 3 RPC contract

## Wave 3 Scope (Pure Frontend)

- Full Harbor-safe 3-pane chat-first workspace built 100% with `@bb-ui/*` primitives and BB SDK host components (`ThreadChat`, `Markdown`, `UrlLink`, `experimental_FileLink`, `experimental_ProviderModelPicker`, `experimental_PermissionModePicker`) with zero backend edits and zero `zod` in browser chunks
- Deduped module-level SWR data cache with realtime scope invalidation, reconnect reconciliation, optimistic updates, and `experimental_useTabVisible()` read gating
- Left sidebar with search, global `Needs you` banner, collapsible folders, 2-line rows with inline rename/context menu, and `StewardHoverNeedsYou` `Review →` deep-links
- Center chat stage with narrow header title, runtime switcher, body-top `Home`/topic/schedule tab strip, cold-start 5-template gallery, zero-thread welcome hero, live `<ThreadChat />` with `"Create Steward Item"` message action, and interactive `steward-card` (`schedule-offer`, `item-chip`, `memory-updated`)
- Right panel `Home` tab with sticky header, hover-to-answer quick replies (`1/N` stepping, `recommended` promotion), `Escape`-guarded in-place `StewardItemPane` and `StewardSettingsView` (CAS `SOUL.md`/`MEMORY.md`, topics/journals, forget fact, runtime/project, danger zone), `Upcoming` schedules CRUD, and `Chats` tab collapsible worker tree

## Wave 4 Scope (Worktree Workers, Scheduler & Ship)

- Append-only SQLite `v2` migration (`stewards.bound_project_id`, `steward_schedules.lease_until`) with `v1` indices `0..12` preserved byte-for-byte
- Live code-repository binding (`NewStewardDialog`, `StewardRuntimeProjectSection`, `StewardUpcomingSection` repo chip navigating via `navigate.toProject`)
- Default-`visible` managed Git worktree workers (`server/work/worker-runner.ts`) with synchronous `onSpawned` `threadId` binding, `spawnNonce` cleanup, 2-tool worker scoping (`steward_items`, `steward_memory`), `spawnWorker`/`closeWorker` RPCs, and UI spawn/close controls in `StewardChatsPanel`
- `cron-parser`-backed `bb.background.service("steward-scheduler")` (`server/schedules/cron.ts`, `server/schedules/scheduler-service.ts`) with atomic `lease_until`, paused-steward skipping, reusable `schedule` chats, `event_wait` conditions (`pr_merged`, `item_done`, `home_file_exists`), manual `triggerScheduleNow` RPC + UI `"Run now"` button/pills, and `watch_pr` 2-round auto-fix loop with escalation to `needs_you` and `MERGED` -> `done` + monthly journal append
- Wave 3 minor P2 UI polishes (`NewStewardDialog` template-load reset guard, `StewardPanelHeader` `markItemsSeen` rollback invalidation, `StewardSoulMemorySection` file-specific CAS conflict alert)

## Attribution

Inspired by concepts from `stablyai/orca` (re-architected natively for BB Plugin SDK contracts and storage semantics).
