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
   - `resolveWorkerModel` supports `costGuardedProviders` to prevent high-cost models (such as `antigravity-cli` / `antigravity-pro`) from entering automatic rate-limit fallback chains unless explicitly selected.

---

## 2. Layered Structure

```text
plugins/concierge/
├── app.tsx                        # Plugin UI registration (navPanel w/ experimental_lazy Sidebar, Workbench & Settings, command palette)
├── server.ts                      # Thin server entry (DB migrate, seed, tools, configure, hooks, events, schedules, usage, RPC, CLI)
├── THIRD_PARTY_NOTICES.md         # MIT & CC0 notices (open-bot-avatar, DiceBear 11.x, boring-avatars)
├── bb-ui.json & bb-ui/            # Synced mirror of root packages/bb-ui (never hand-edit)
├── components/
│   ├── ui/                        # overlay-layers, semantic-tones.css (.concierge-control-surface/.concierge-segmented), concierge-badges, concierge-icons (21 namespaced `concierge-*` Lucide glyphs, zero BB built-in shadowing), concierge-avatar (size-aware WebGL2/2D canvas + backdrop), avatar-picker, agent-runtime-capsule (inline single-layer host picker + quick config jump), lesson-proposal-card (<experimental_Diff>), create-lesson-dialog, locale-context, concierge-model-selector (humanized presets + host routing), responsive-inspector, mobile-nav-bar (4 true full-screen tabs + QuickSwitchDrawer)
│   ├── sidebar/                   # ConciergeSidebar (Desktop: Inbox/Routines/Console + Mobile Drawer: Chats/Inbox/Routines/Console + hover/focus prefetch + grouped assistants w/ live runtime & host status dots + #Channels + Quick Hire / Ready-Made Teams / Avatar Studio NewAgentDialog)
│   ├── chats/                     # ChatsView (First-class full-screen Chats landing on mobile w/ search, All/Agents/#Channels filter, urgency banner & quick actions)
│   ├── inbox/                     # InboxView (Consolidated Needs You + Running/Done + Briefings triage queue, unique badge source, human task creation modal & inline <ThreadChat /> worker inspection)
│   ├── chat/                      # AgentChatView & unified AgentInspectorPane (Default Native <ThreadChat experimental_messageActions /> <-> IM card stream, slim deduplicated mobile header w/ true origin-stack back button, docked/sheet 4-tab Inspector: Activity/Files/Soul & Memory/Config w/ inline 2x2 autonomy grid & inline machine selector)
│   ├── drawer/                    # SoulInterviewDialog (Guided persona interview modal; AgentDrawer unified into AgentInspectorPane)
│   ├── routines/                  # RoutinesView, ScheduleCalendar & SourcesPanel (Schedules [List <-> Calendar, Cron + once, quietWhenOk] <-> 4+1 Sources management tabs)
│   ├── usage/                     # UsageView Console (Safety gate Emergency Pause toggle + Quiet Hours + Enrolled Machine Health + SVG RingGauge daily autonomy budget, 7d/30d token & turn bars, per-agent & per-provider/model tables, live sanitized BB quota rings)
│   ├── channels/                  # ChannelView & NewChannelDialog (Multi-agent #Channel rooms, true origin-stack back button, boring-avatars marble covers, persisted draft, @mention/Lead routing, Sequential/Review/Debate topology workflows + sticky Stepper banner, structured Task Handoff cards)
│   ├── settings/                  # ConciergeSettings (Global locale, default host pinning, host-routed ConciergeModelSelector routing, quiet hours, daily budget, emergency pause)
│   └── workbench/                 # ConciergeWorkbenchPage (Desktop smart root landing [Needs You -> Last active target -> Inbox] & Mobile 4-tab shell [Chats/Inbox/Routines/Console], non-blocking 2px top shimmer + eager view prefetch)
├── hooks/                         # Layer-1..3 reusable React hooks (index barrel: useAsyncAction/useKeyedAsyncAction, useClipboardCopy, useLocalStorageState/usePersistedDraft, useWideDesktop/useConciergeLayout/useContainerWidth, useConciergeNavigate [origin-stack + goBack], useCoalescedCallback/useCoalescedRealtime, useRetryingRead, useConciergeSwr/useConciergeQuery, createConciergeResourceSpecs + useConciergeData + useEffectiveHosts + useConciergePrefetch, useSwitchAgentHost/useMemoryReview/useGovernanceActions)
├── lib/
│   ├── domain/                    # Pure domain logic (i18n, avatar, quick-hire, schedule-calendar, machines, memory-review, channel-topology, permission-routing, autonomy-policy, sensitive-filter, context-seed, exchange-guard, rate-limit, soul-interview, markdown-inline, channel-port)
│   ├── schemas/                   # Zod DTOs & RPC contract helper
│   ├── ui/                        # concierge-cache (pure SWR store + bounded localStorage hydration + detail LRU cap 8 + single-flight deduplication), nav-history (origin back-stack + desktop last-target persistence), pane-layout (derivePaneLayout thresholds), subpath (4-domain routes + legacy aliases), overlay-coordinator, realtime-coalesce
│   └── realtime-channels.ts       # Chat, Briefing, Today, State, Channel pub/sub topics
├── server/
│   ├── db.ts                      # 26 SQLite tables across 6 CONCIERGE_MIGRATIONS + SAVEPOINT transaction wrapper
│   ├── store.ts                   # Repository methods with optimistic revision, sync caches, watermark usage deltas, channels, topology runs, memory review cursors & lesson proposals
│   ├── contract.ts                # Zod-typed RPC contract (workspace, hosts, host switching, chat, workers, exchanges, interview, policy, routines, sources, briefings, quick-hire/team-packs, tasks inbox, usage, channels, topology runs, message forwarding, lessons, memory review)
│   ├── service.ts                 # Cached enrolled host hydration (w/ experimental_machineIconName icons), shared host+provider dispatch resolver, hidden thread spawn, 128K & machine-switch continuity rollover + root chat handler
│   ├── memory-review.ts           # Dual-trigger background reflection (>=20 turns or >=15m idle w/ >=3 turns) distilling non-sensitive rules into pending lesson proposals
│   ├── orchestrator.ts            # Concurrent worker pool, FIFO queue drain, rate-limit failover, settlement hooks, quietWhenOk suppression & stale watchdog
│   ├── exchange-service.ts        # Bounded inter-agent ask/reply lifecycle & human escalation
│   ├── governance.ts              # message.dispatch gate, interaction.pending 3-tier evaluator & approval decision callback -> lesson drafting
│   ├── human-tasks.ts             # Completion auto-wake & "Let Agent Try" worker delegation
│   ├── routines.ts                # cron-parser v5 cron + one-time `once` scheduler, quietWhenOk handling, minute ticker & failure auto-pause
│   ├── quick-hire.ts              # Blueprint synthesis & ready-made multi-agent team deployment (+ auto #Channel creation)
│   ├── channel-service.ts         # Isolated channel_projections lifecycle, @mention/Lead dispatch, message forwarding, Sequential/Review/Debate topology workflows, structured handoff tasks & zero-DM-leak isolation
│   ├── usage.ts                   # Thread watermark token/cost collector + non-blocking 60s-cached BB usageLimits reader (strips accountEmail)
│   ├── lessons.ts                 # Approval-denial auto-draft + manual lesson proposal lifecycle -> transactional Soul append / Memory block upsert
│   ├── tools.ts                   # 10 native agent tools (concierge_task_start/read, human_task_create, approval_request marked experimental_alwaysListed; plus ask_agent, remember, lesson_propose, create_agent)
│   └── sources/                   # 4+1 read-only personal adapters (rss, calendar, email [Keep unread], knowledge, mcp-cli) + manager
└── test/                          # 13 unit test suites (bb-ui-sync, hooks, navigation-ia, avatar, v3-features, v4-features, permission-routing, autonomy-policy, db-store, orchestrator-exchange, governance-routines, sources-briefings, markdown-inline)
```

---

## 3. SQLite Schema (`server/db.ts`)

26 tables managed across 7 `CONCIERGE_MIGRATIONS` (`0..6`):
- **Agents & Personas**: `concierge_settings` (migration 5 adds `default_host_id`; migration 6 appends `antigravity-pro` to untouched default `cost_guarded_providers_json`), `agent_sections`, `agents` (`preferred_chat_mode = 'native'`, `avatar_config_json` in migration 4; `host_id`, `last_memory_review_seq`, `last_memory_review_at` in migration 5), `agent_soul_revisions` (migration 4 adds `'lesson'`), `agent_memory_blocks` (migration 4 adds `'lesson'`)
- **Conversations & Workers**: `chat_entries`, `worker_tasks` (`prompt`, `reasoning`, `cwd`), `agent_exchanges` (`thread_id`), `matters`, `routines` (migration 4 adds `schedule_kind` `cron|once` and `run_once_at`; migration 5 adds `quiet_when_ok`)
- **Governance, Human-in-the-Loop & Evolution**: `autonomy_policies`, `approval_requests` (`interaction_id`), `decision_log`, `human_tasks` (`worker_task_id`), `lesson_proposals` (supports `'memory_review'` source kind)
- **Multi-Agent `#Channels` (Isolation by Projection)**: `channels` (`default_topology` in migration 5), `channel_members`, `channel_projections` (one hidden BB thread per `(channel_id, agent_id)`, strictly separated from `agents.root_thread_id`), `channel_messages`, `channel_tasks`, `channel_topology_runs` (added in migration 5 for multi-step `sequential` / `review` / `debate` state)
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
3. **Unified 4-Domain IA, Consolidated Inbox & Single Agent Inspector (`components/chats/`, `components/inbox/`, `components/chat/agent-inspector-pane.tsx`)**:
   - **Mobile 4 True Full-Screen Tabs (`MobileNavBar`)**: `对话 / 对话 (Chats)` (first-class default mobile home listing assistants & `#channels` + conditional urgency bar), `收件箱 (Inbox)` (single badge sink uniting `待我处理 | 运行中 | 简报` + decision log + task creation), `巡检 (Routines)` (`定时排程 | 数据源`), and `面板 (Console)` (Global Emergency Pause, quiet hours, enrolled machine health, live quotas & token usage). Bottom bar hides cleanly in immersive chat/channel views, and top-left `<` follows a true LIFO origin stack (`lib/ui/nav-history.ts`).
   - **Desktop Parity & Smart Root Landing**: Desktop sidebar mirrors concise labels (`收件箱`, `巡检`, `面板`) plus live running glyphs on active assistants and `#channels`; root entry routes directly to Inbox when decisions wait or resumes the last active assistant/channel.
   - **Unified 4-Tab Agent Inspector (`AgentInspectorPane`)**: Consolidates former `LiveDeskPane`, `AgentDrawer`, and attention drawer into one contextually docked right pane (`>= 900px` container width) or single-layer mobile Vaul Drawer (`Activity | Files | Soul & Memory | Config`), eliminating double-drawer selects via inline 2×2 autonomy tiles and inline machine radio lists.
   - **Schedule Calendar & Usage Console**: Recurring `cron` + one-time `once` date-click calendar, watermarked token/turn tracking, and sanitized cached BB `usageLimits()` quota rings (`accountEmail` stripped).
4. **Live Desk Artifacts & Native `<ThreadChat />` Actions (`components/chat/agent-inspector-pane.tsx`, `components/chat/agent-chat-view.tsx`)**:
   - Adds the `Artifacts` (`Files`) tab in `AgentInspectorPane` backed by `experimental_useThreadStorageFiles()` and clickable `<experimental_FileLink target={{ kind: "thread-storage" }} />`; wires `ThreadChat.experimental_messageActions` for one-click rule/lesson capture (`concierge-lesson-capture` prefilling `CreateLessonDialog`) and forwarding snippets to `#Channels` (`concierge-forward-channel`).
5. **Concierge v4 Runtime Capabilities & Safeguards**:
   - **Zero-Reload Cache Engine & Continuity Rollover**: SWR + warm `localStorage` cache engine (`lib/ui/concierge-cache.ts`), persisted drafts, enrolled host pinning & continuity rollover (`switchAgentHost`), `AgentRuntimeCapsule` with inline machine radio list + host-routed `ProviderModelPicker` + `"Open Config"` shortcut, `quietWhenOk` routines, background Memory Review (`server/memory-review.ts`), and `#Channel` `sequential`/`review`/`debate` topologies.
6. **BB Native SDK & `@bb-ui/*` Surface Mapping**:
   - **Adopted (`@get-bb/plugin-sdk/app` + 70 synced items in `bb-ui.json`)**: `<ThreadChat>`, `experimental_messageActions`, `<Markdown>`, `<UrlLink>`, `<experimental_FileLink>`, `experimental_useThreadStorageFiles()`, `<experimental_Diff>`, `<experimental_ProviderModelPicker>` (with `routing`), `<experimental_ProviderIcon>` backed by `experimental_useProviders()`, `<experimental_VoiceInputTextarea>`, `<experimental_ThreadStatusGlyph>`, `experimental_useThread()`, `experimental_usePageTitle()`, `experimental_copyToClipboard()`, `experimental_showErrorToast()`, 21 namespaced `concierge-*` supplemental icons via `app.experimental_icons.register()`, plus `@bb-ui/*` primitives synced via `scripts/sync-bb-ui.mjs --check`.
   - **Intentional Architectural Omissions**: `experimental_NewThreadComposer` (couples to coding workspace/branch creation) and `experimental_ThreadActionsMenu` (exposes developer git/worktree actions).

---

## 5. Delivery Status

- **Wave 1A–1E (Done)**: Plugin scaffold, `@bb-ui/*` mirror, SQLite core schema, multi-worker orchestrator + tools, governance hooks, Human Tasks, cron routines, live 4+1 read-only personal data sources, and E2E verification.
- **Wave 2 UX & Native Thread Upgrade (Done)**: Desktop & Mobile responsive redesign, default Native `<ThreadChat />` experience, full `@bb-ui/*` / BB SDK primitive parity, and live `ego-browser` verification.
- **Wave 3A–3C Living Personal Agent Upgrade (Done)**: Live animated `open-bot-avatar` + offline CC0 `DiceBear` + `boring-avatars` engine & 3-axis Studio, Quick Hire + Ready-Made Teams, Desktop Live Desk Pane, Global Tasks Inbox, Cron + One-Time Schedule Calendar, Watermark Token Usage + cached sanitized BB Quota Dashboard, Isolated Multi-Agent `#Channels` + Task Handoffs, Self-Improving Lesson Proposals (`<experimental_Diff>` + Soul rollback), and Desktop + Mobile E2E QA (`0 P0 / 0 P1`).
- **Wave 4 SWR Mobile Cache, Machine Pinning & Topology Upgrade (Done)**: SWR + warm `localStorage` cache engine + persisted drafts (`0` skeleton flash on mobile route revisits), enrolled host pinning & continuity rollover (`switchAgentHost`), `AgentRuntimeCapsule` + host-routed `ProviderModelPicker` + semantic presets, Live Desk `Artifacts` tab + `<ThreadChat experimental_messageActions />`, Routines `quietWhenOk` & background Memory Review, `#Channel` `sequential`/`review`/`debate` topologies, and Desktop + Mobile visual & E2E verification (`0 P0 / 0 P1`).
- **Wave 5 Reusable Hooks & Cross-Viewport UI Polish (Done)**: Modular 3-layer Hooks (`hooks/`), `derivePaneLayout` + `useContainerWidth` container-aware compact headers across `360px`/`390px`/`768px`/`960px`/`1440px`, `.concierge-control-surface`/`.concierge-segmented` dark/light control contrast tokens, size-aware animated `ConciergeAvatar` rendering & adaptive backdrop, humanized `ConciergeModelSelector` / `AgentRuntimeCapsule` display, shared cold-start hero, and 34-shot Dark/Light multi-viewport verification (`0 P0 / 0 P1`).
- **Wave 6 Balanced 4-Tab IA, Unified Inspector & Single-Layer Mobile Sheets (Done)**: First-class `ChatsView` mobile landing (`对话 / 收件箱 / 巡检 / 面板` 4-Tab Bar + LIFO `goBack()` stack), consolidated `InboxView` (`Needs You | Running | Briefings`, single badge sink), unified `RoutinesView` (`Schedules | Sources`) & `Console` safety/machine/usage dashboard, deduplicated slim mobile chat header, unified 4-tab `AgentInspectorPane` (replacing separate Live Desk / Drawer / Attention sheets), and single-layer inline autonomy grid & host pickers verified across Desktop, Tablet, and Mobile via `ego-browser`.
