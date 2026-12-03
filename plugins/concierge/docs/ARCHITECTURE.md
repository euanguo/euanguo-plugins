# Concierge Architecture Specification (`plugins/concierge`)

> Source of truth for `plugins/concierge/`. Every iteration modifying SQLite schemas, RPC contracts, permission/routing logic, UI shells, or `@bb-ui/*` subscriptions MUST update this document and [`PLUGIN_OVERVIEW.md`](../PLUGIN_OVERVIEW.md) in the same change.

---

## 1. Core Architectural Decisions

1. **Fused Clean-Room Kernel**:
   - **Orchestration & safety invariants** from `denya/bb-plugin-agents`: light front-desk context seed (`<= 32,000` chars), `128K` token context rollover, concurrent hidden workers (cap `3` per assistant + FIFO queue), cost-guarded fallback model chains (`isRateLimitOrQuotaError` + `selectFallbackCandidates`), 5-minute stale-worker watchdog, inter-agent ask depth (`<= 3`) / pair rate limits (`<= 6` / 10m), and taint tracking.
   - **Governance & relational backbone** from `serjdrej/bb-pals`: BB native SQLite (`bb.storage.database()` + `bb.storage.migrate()`), Today command center, L0–L3 graduated autonomy, quiet hours, daily budget, decision audit log, 32 curated memory blocks, and bilingual `zh`/`en` localization.
   - **Rebuilt UI on `@bb-ui/*`**: Zero custom `<button>`, `<input>`, `<select>`, `<textarea>`, or ad-hoc `createPortal` menus; all UI primitives mirror root `packages/bb-ui` (`bb-ui.json`), using `overlayCoordinator` and centralized `overlay-layers.ts` z-index tiers.
2. **Strict Standalone & Developer-Thread Isolation**:
   - Zero awareness or probing of any other BB plugin (relies exclusively on `@get-bb/plugin-sdk`, local SQLite storage, local OS/filesystem/env vars, and explicit external feeds/APIs).
   - Only registers `app.slots.navPanel` (plus `settingsSection` and `commandPaletteAction`).
   - All agent front-desk, worker, peer-exchange, and `#Channel` projection threads spawn with `visibility: "hidden"`.
   - `bb.agents.configure` injects front-desk tools strictly on Concierge front-desk threads, worker tools on worker/channel projection threads, empty tools on peer-exchange threads, and returns `{ tools: [], skills: [] }` on ordinary developer threads.
   - `bb.experimental_hooks.on("message.dispatch")` immediately returns `{ action: "proceed" }` on all non-Concierge threads; `bb.events.on("interaction.pending")` ignores all non-Concierge threads.
3. **Unrestricted Provider & Permission Resolution (`lib/domain/permission-routing.ts`)**:
   - Removes hardcoded `CODE_PROVIDERS` allowlists and `full` mode bans.
   - `resolvePermissionMode` inspects the provider's `capabilities.permissionModes` from `bb.sdk.providers.list()` and selects `full` cleanly when `pi` (or another `full`-only provider) requires it, or fits `auto`/`accept-edits` + model `sessionOptions` when available.
   - `resolveWorkerModel` supports `costGuardedProviders` to prevent high-cost models (such as `antigravity-cli`) from entering automatic rate-limit fallback chains unless explicitly selected.

---

## 2. Layered Structure

```text
plugins/concierge/
├── app.tsx                        # Plugin UI registration (navPanel, settings, command palette)
├── server.ts                      # Thin server entry (DB migrate, seed, tools, configure, hooks, events, schedules, usage, RPC, CLI)
├── THIRD_PARTY_NOTICES.md         # MIT & CC0 notices (open-bot-avatar, DiceBear 11.x, boring-avatars)
├── bb-ui.json & bb-ui/            # Synced mirror of root packages/bb-ui (never hand-edit)
├── components/
│   ├── ui/                        # overlay-layers, semantic-tones.css, concierge-badges, concierge-icons (22 Lucide glyphs), concierge-avatar (WebGL2/SVG + states), avatar-picker, lesson-proposal-card (<experimental_Diff>), create-lesson-dialog, locale-context, concierge-model-selector, responsive-inspector, mobile-nav-bar
│   ├── sidebar/                   # ConciergeSidebar (Today/Tasks/Briefings/Routines/Usage + grouped assistants + #Channels + Quick Hire / Ready-Made Teams / Avatar Studio NewAgentDialog)
│   ├── today/                     # TodayView (Approvals + reviewer notes, Human Tasks, Lesson Proposals preview, Now/Next Briefings, localized decisions)
│   ├── tasks/                     # TasksView (Global Needs You / Running / Queued / Done inbox across Approvals, Human Tasks, Lessons, Workers & #Channel Tasks + <ThreadChat /> inspector)
│   ├── chat/                      # AgentChatView & LiveDeskPane (Default Native <ThreadChat /> <-> IM card stream, wide desktop >=1180px toggleable right Live Desk rail, cold-start VoiceInputTextarea + starter chips, Attention strip, routine badge)
│   ├── drawer/                    # AgentDrawer + SoulInterviewDialog (ResponsiveInspector Sheet/Drawer, Guided Interview, Soul <experimental_Diff> vX->vY/rollback, 32 Memory blocks, Workers/Exchanges, Lesson Proposals, 3-tier Policy Rules, ConciergeModelSelector)
│   ├── briefings/                 # BriefingsView (Now/Next/Later/Nice to Know + horizontal OverflowFade tabs + live 4+1 Sources preflight/sync/delegation)
│   ├── routines/                  # RoutinesView & ScheduleCalendar (List <-> Calendar toggle, Cron + one-time `once` date scheduling, mobile dot-grid + agenda)
│   ├── usage/                     # UsageView (SVG RingGauge daily autonomy budget, 7d/30d token & turn bars, per-agent & per-provider/model tables, live sanitized BB usageLimits quota rings)
│   ├── channels/                  # ChannelView & NewChannelDialog (Multi-agent #Channel rooms, boring-avatars marble covers, @mention/Lead routing, structured Task Handoff cards with Continue/Reassign/Inspect/Cancel, mobile responsive sub-header)
│   ├── settings/                  # ConciergeSettings (Global locale, ConciergeModelSelector routing, quiet hours, daily budget, emergency pause)
│   └── workbench/                 # ConciergeWorkbenchPage (Desktop & Mobile responsive shell + MobileNavBar/MobileAgentsDrawer with Routines & Usage quick navigation)
├── hooks/                         # useCoalescedRealtime, useRetryingRead, useConciergeData (incl. tasksInbox, usage, channelDetail)
├── lib/
│   ├── domain/                    # Pure domain logic (i18n, avatar, quick-hire, schedule-calendar, permission-routing, autonomy-policy, sensitive-filter, context-seed, exchange-guard, rate-limit, soul-interview, markdown-inline, channel-port)
│   ├── schemas/                   # Zod DTOs & RPC contract helper
│   ├── ui/                        # subpath (today|tasks|briefings|routines|usage|agent|channel), overlay-coordinator, realtime-coalesce
│   └── realtime-channels.ts       # Chat, Briefing, Today, State, Channel pub/sub topics
├── server/
│   ├── db.ts                      # 25 SQLite tables across 5 CONCIERGE_MIGRATIONS + SAVEPOINT transaction wrapper
│   ├── store.ts                   # Repository methods with optimistic revision, sync caches, watermark usage deltas, channels & lesson proposals
│   ├── contract.ts                # Zod-typed RPC contract (workspace, chat, workers, exchanges, interview, policy, routines, sources, briefings, quick-hire/team-packs, tasks inbox, usage, channels, lessons)
│   ├── service.ts                 # Shared dispatch target resolver, hidden thread spawn, 128K rollover & root chat handler
│   ├── orchestrator.ts            # Concurrent worker pool, FIFO queue drain, rate-limit failover, settlement hooks & stale watchdog
│   ├── exchange-service.ts        # Bounded inter-agent ask/reply lifecycle & human escalation
│   ├── governance.ts              # message.dispatch gate, interaction.pending 3-tier evaluator & approval decision callback -> lesson drafting
│   ├── human-tasks.ts             # Completion auto-wake & "Let Agent Try" worker delegation
│   ├── routines.ts                # cron-parser v5 cron + one-time `once` scheduler, minute ticker & failure auto-pause
│   ├── quick-hire.ts              # Blueprint synthesis & ready-made multi-agent team deployment (+ auto #Channel creation)
│   ├── channel-service.ts         # Isolated channel_projections lifecycle, @mention/Lead dispatch, structured handoff tasks & zero-DM-leak isolation
│   ├── usage.ts                   # Thread watermark token/cost collector + non-blocking 60s-cached BB usageLimits reader (strips accountEmail)
│   ├── lessons.ts                 # Approval-denial auto-draft + manual lesson proposal lifecycle -> transactional Soul append / Memory block upsert
│   ├── tools.ts                   # 9 native agent tools (concierge_task_*, ask_agent, remember, human_task_create, approval_request, lesson_propose)
│   └── sources/                   # 4+1 read-only personal adapters (rss, calendar, email [Keep unread], knowledge, mcp-cli) + manager
└── test/                          # 10 unit test suites (bb-ui-sync, avatar, v3-features, permission-routing, autonomy-policy, db-store, orchestrator-exchange, governance-routines, sources-briefings, markdown-inline)
```

---

## 3. SQLite Schema (`server/db.ts`)

25 tables managed across 5 `CONCIERGE_MIGRATIONS` (`0..4`):
- **Agents & Personas**: `concierge_settings`, `agent_sections`, `agents` (default `preferred_chat_mode = 'native'`, `avatar_config_json` in migration 4), `agent_soul_revisions` (migration 4 adds `'lesson'` source kind), `agent_memory_blocks` (migration 4 adds `'lesson'` source kind)
- **Conversations & Workers**: `chat_entries`, `worker_tasks` (`prompt`, `reasoning`, `cwd`), `agent_exchanges` (`thread_id`), `matters`, `routines` (migration 4 adds `schedule_kind` `cron|once` and `run_once_at`)
- **Governance, Human-in-the-Loop & Evolution**: `autonomy_policies`, `approval_requests` (`interaction_id`), `decision_log`, `human_tasks` (`worker_task_id`), `lesson_proposals`
- **Multi-Agent `#Channels` (Isolation by Projection)**: `channels`, `channel_members`, `channel_projections` (one hidden BB thread per `(channel_id, agent_id)`, strictly separated from `agents.root_thread_id`), `channel_messages`, `channel_tasks`
- **Usage & Autonomy Budgeting**: `usage_events`, `thread_usage_watermarks` (monotonic per-thread delta tracking immune to compaction drops)
- **Personal Data Sources & Briefings**: `data_sources`, `briefing_items`, `source_cursors` (`last_modified`)

---

## 4. Concierge v3 Capabilities & Contracts

1. **Live Avatars & 3-Axis Avatar Studio (`lib/domain/avatar.ts`, `components/ui/avatar-picker.tsx`)**:
   - **Offline-first rendering**: 17 vendored MIT `open-bot-avatar` silhouettes (rendered via WebGL2 `<canvas>` for `glass`/`fluffy` materials with `IntersectionObserver` pause, `REDUCED_MOTION_QUERY` support, and automatic static SVG fallback), 3 bundled CC0 `@dicebear/styles` JSON packs (`notionists`, `lorelei`, `open-peeps`) loaded via `@dicebear/core/lite`, and resized local image uploads (`<= 256 KB` WebP/PNG/JPEG) plus legacy emoji fallback.
   - **Runtime State Binding**: Live bot eyes/body react automatically to BB thread activity (`idle`, `thinking`, `working`, `needs_you`, `failed`).
2. **Prompt-Driven Quick Hire & Ready-Made Teams (`lib/domain/quick-hire.ts`, `server/quick-hire.ts`)**:
   - `previewQuickHire` synthesizes name, role title, autonomy level, live bot avatar, starter memories, Soul instructions, and optional morning Cron routine from a single natural-language prompt before confirmation.
   - Ready-Made Teams (`个人高效三人组`, `研究与写作双人组`, `工程参谋小组`) deploy multi-agent cohorts and optionally auto-provision a linked `#Channel` with Lead routing.
3. **Wide Live Desk Pane, Global Tasks Inbox, Schedule Calendar & Usage Dashboard (Wave 3B)**:
   - **Desktop Live Desk Pane (`>= 1180px`)**: Toggleable side rail next to `<ThreadChat />` (persisted in `localStorage` `concierge.liveDeskOpen`; hidden on mobile/narrow viewports so `<ThreadChat />` keeps full width) exposing Workers, Pending Approvals/Lessons, Related Briefings, and Curated Memory/Soul shortcuts.
   - **Global Tasks / Needs You Inbox (`components/tasks/tasks-view.tsx`)**: Aggregates approvals, human tasks, lesson proposals, background workers, and `#Channel` handoffs under localized status filters and inline `<ThreadChat />` worker inspection.
   - **Schedule Calendar (`components/routines/schedule-calendar.tsx`, `server/routines.ts`)**: Supports both recurring `cron` and one-time `once` (`schedule_kind`/`run_once_at`) schedules with click-to-schedule future date cells on desktop and compact dot-grid + selected-day agenda on mobile.
   - **Usage & Autonomy Budget Dashboard (`server/usage.ts`, `components/usage/usage-view.tsx`)**: Records token/turn/cost deltas across all front-desk, worker, routine, exchange, and `#Channel` threads via `thread_usage_watermarks`; overlays live BB `bb.sdk.system.usageLimits()` quota rings using non-blocking single-flight 60s caching + realtime updates while explicitly stripping `accountEmail`.
4. **Isolated Multi-Agent `#Channels` & Self-Improving Lesson Proposals (Wave 3C)**:
   - **`#Channels` (`server/channel-service.ts`, `components/channels/channel-view.tsx`)**: Provisions separate hidden threads (`channel_projections` with `metaRole === "channel_member"`) per channel×member so group discussions never pollute 1-on-1 DM threads (`agents.root_thread_id`), supports `@mention` / Lead routing, `boring-avatars` `marble` covers, and structured Task Handoff cards (`Continue / Reassign / Inspect / Cancel`).
   - **Lesson Proposals (`server/lessons.ts`, `components/ui/lesson-proposal-card.tsx`)**: Automatically drafts `lesson_proposals` when approvals are denied (especially with reviewer notes) and allows assistant-initiated (`concierge_lesson_propose`) or user-initiated proposals; renders `<experimental_Diff>` (`soul.md` / `memory.md`) and commits accepted lessons as rollbackable `'lesson'` Soul revisions or active memory blocks.
5. **BB Native SDK & `@bb-ui/*` Surface Mapping**:
   - **Adopted (`@get-bb/plugin-sdk/app` + 70 synced items in `bb-ui.json`)**: `<ThreadChat>`, `<Markdown>`, `<UrlLink>`, `<experimental_Diff>`, `<experimental_ProviderModelPicker>`, `<experimental_ProviderIcon>` backed by `experimental_useProviders()`, `<experimental_VoiceInputTextarea>`, `<experimental_ThreadStatusGlyph>`, `experimental_useThread()`, `experimental_usePageTitle()`, `experimental_copyToClipboard()`, `experimental_showErrorToast()`, 22 supplemental icons via `app.experimental_icons.register()`, plus `@bb-ui/*` primitives synced via `scripts/sync-bb-ui.mjs --check`.
   - **Intentional Architectural Omissions**: `experimental_NewThreadComposer` (couples to coding workspace/branch creation) and `experimental_ThreadActionsMenu` (exposes developer git/worktree actions).

---

## 5. Delivery Status

- **Wave 1A–1E (Done)**: Plugin scaffold, `@bb-ui/*` mirror, SQLite core schema, multi-worker orchestrator + tools, governance hooks, Human Tasks, cron routines, live 4+1 read-only personal data sources, and E2E verification.
- **Wave 2 UX & Native Thread Upgrade (Done)**: Desktop & Mobile responsive redesign (`docs/personal-agent-benchmark.md`), default Native `<ThreadChat />` experience, full `@bb-ui/*` / BB SDK primitive parity, and live `ego-browser` verification.
- **Wave 3A–3C Living Personal Agent Upgrade (Done)**: Live animated `open-bot-avatar` + offline CC0 `DiceBear` + `boring-avatars` engine & 3-axis Studio, Quick Hire + Ready-Made Teams, Desktop Wide Live Desk Pane, Global Tasks / Needs You Inbox, Cron + One-Time Schedule Calendar, Watermark Token Usage + cached sanitized BB Quota Dashboard, Isolated Multi-Agent `#Channels` + Task Handoffs, Self-Improving Lesson Proposals (`<experimental_Diff>` + Soul rollback), and Desktop (`1440×900`) + Mobile (`390×844` touch) E2E QA (`0 P0 / 0 P1`).
