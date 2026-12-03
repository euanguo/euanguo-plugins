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
   - All agent front-desk, worker, and peer-exchange threads spawn with `visibility: "hidden"`.
   - `bb.agents.configure` injects front-desk tools strictly on Concierge threads (`pluginMetadata.conciergeAgentId` / persisted IDs) and returns `{ tools: [], skills: [] }` on ordinary developer threads.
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
├── server.ts                      # Thin server entry (DB migrate, seed, tools, configure, hooks, events, schedules, RPC, CLI)
├── bb-ui.json & bb-ui/            # Synced mirror of root packages/bb-ui (never hand-edit)
├── components/
│   ├── ui/                        # overlay-layers, semantic-tones.css, concierge-badges, concierge-icons, locale-context, concierge-icon, concierge-model-selector, responsive-inspector, mobile-nav-bar
│   ├── sidebar/                   # ConciergeSidebar (Today/Briefings/Routines + grouped agents + ContextMenu/DropdownMenu + coarse-pointer/no-hover row actions)
│   ├── today/                     # TodayView (Approvals + reviewer notes, Human Tasks + env badges, Now/Next Briefings, localized decisions)
│   ├── chat/                      # AgentChatView (Default Native <ThreadChat /> <-> IM card stream, cold-start VoiceInputTextarea + starter chips, unified Attention strip, Worker Sheet/Drawer inspector)
│   ├── drawer/                    # AgentDrawer + SoulInterviewDialog (ResponsiveInspector Sheet/Vaul Drawer, Guided Interview, Soul LCS <experimental_Diff> vX->vY/rollback, 32 Memory blocks, Workers/Exchanges, 3-tier Policy Rules, ConciergeModelSelector)
│   ├── briefings/                 # BriefingsView (Now/Next/Later/Nice to Know + horizontal OverflowFade tabs + live 4+1 Sources preflight/sync/delegation)
│   ├── routines/                  # RoutinesView (Cron schedules, nextRunAt, Run Now, failure counter)
│   ├── settings/                  # ConciergeSettings (Global locale, ConciergeModelSelector routing, quiet hours, emergency pause)
│   └── workbench/                 # ConciergeWorkbenchPage (Desktop & Mobile responsive layout + MobileNavBar/MobileAgentsDrawer)
├── hooks/                         # useCoalescedRealtime, useRetryingRead, useConciergeData
├── lib/
│   ├── domain/                    # Pure domain logic (i18n, permission-routing, autonomy-policy, sensitive-filter, context-seed, exchange-guard, rate-limit, soul-interview, channel-port)
│   ├── schemas/                   # Zod DTOs & RPC contract helper
│   ├── ui/                        # overlay-coordinator, realtime-coalesce
│   └── realtime-channels.ts
├── server/
│   ├── db.ts                      # 16 SQLite tables + Migration 2 & Migration 3 columns + SAVEPOINT transaction wrapper
│   ├── store.ts                   # Repository methods with optimistic revision, sync caches & cursor persistence
│   ├── contract.ts                # Zod-typed RPC contract (workspace, chat, workers, exchanges, interview, policy, routines, sources, briefings)
│   ├── service.ts                 # Shared dispatch target resolver, hidden thread spawn, 128K rollover & root chat handler
│   ├── orchestrator.ts            # Concurrent worker pool, FIFO queue drain, rate-limit failover, settlement hooks & stale watchdog
│   ├── exchange-service.ts        # Bounded inter-agent ask/reply lifecycle & human escalation
│   ├── governance.ts              # message.dispatch quiet/pause/budget gate, interaction.pending 3-tier evaluator & resolve bridge
│   ├── human-tasks.ts             # Completion auto-wake (env readiness check) + "Let Agent Try" worker delegation & failure return
│   ├── routines.ts                # cron-parser v5 nextRunAt calculator, minute ticker & failure auto-pause
│   ├── tools.ts                   # 8 native agent tools (concierge_task_*, ask_agent, remember, human_task_create, approval_request)
│   └── sources/                   # 4+1 read-only personal adapters (rss, calendar, email [Keep-unread], knowledge, mcp-cli) + manager
└── test/                          # bb-ui parity, permission-routing, autonomy-policy, db-store, orchestrator-exchange, governance-routines, sources-briefings
```

---

## 3. SQLite Schema (`server/db.ts`)

16 tables managed across 4 `CONCIERGE_MIGRATIONS` (index `3` migrates legacy `preferred_chat_mode = 'im'` rows to `'native'`):
- **Agents & Personas**: `agent_sections`, `agents` (default `preferredChatMode: "native"`), `agent_soul_revisions`, `agent_memory_blocks`
- **Conversations & Workers**: `chat_entries`, `worker_tasks` (`prompt`, `reasoning`, `cwd`), `agent_exchanges` (`thread_id`), `matters`, `routines`
- **Governance & Human-in-the-Loop**: `autonomy_policies`, `approval_requests` (`interaction_id`), `decision_log`, `human_tasks` (`worker_task_id`)
- **Personal Data Sources & Briefings**: `data_sources`, `briefing_items`, `source_cursors` (`last_modified`)

---

## 4. Native Thread Default, Desktop/Mobile UX & `@bb-ui` Parity (v2)

1. **Default Native Thread View & Sync (`server/store.ts`, `server/governance.ts`)**:
   - New assistants start with `preferredChatMode: "native"`.
   - When `rootThreadId === null`, `AgentChatView` presents a zero-clutter cold-start desk (avatar, `ProviderIcon`, subtitle, 3 starter prompt chips, and `experimental_VoiceInputTextarea` composer); the first sent prompt provisions the hidden root thread and transitions seamlessly into BB `<ThreadChat variant="full" layout="contained" permissionPolicy="inherit" />`.
   - Direct user messages typed inside `<ThreadChat />` trigger `message.dispatch` (`initiator === "user"`), which mirrors non-internal messages to `chat_entries` (deduped via `hasRecentUserEntry(agentId, rawText, 5_000)` against `sendChatMessage`, while skipping `[Concierge ...]` and `[Delegated Briefing:` internal dispatches) and updates `activity = "working"` so sidebar previews, IM history, and unread state remain synchronized.
2. **Desktop (`>=768px`) & Mobile (`<=767px`, coarse-pointer touch) Responsive Architecture**:
   - **Navigation**: Desktop uses the left `ConciergeSidebar`; mobile replaces rail switching on overview pages (`today`, `briefings`, `routines`) with a fixed 4-slot bottom `MobileNavBar` (`今日 / 助理 / 简报 / 巡检`, plus `MobileAgentsDrawer`), while hiding `MobileNavBar` inside `agent` view so `<ThreadChat />` owns the full thumb zone cleanly.
   - **Compact Chat Header & Attention Strip**: On `<=767px`, `AgentChatView` collapses into a `h-13` single-row bar (back chevron, clickable avatar/title pill opening `AgentDrawer`, compact mode toggle, and action menu) paired with an amber Attention strip that opens an adaptive `height="auto"` Vaul bottom drawer.
   - **Adaptive Overlays (`ResponsiveInspector`)**: Renders `@bb-ui/sheet` (`side="right"`) on desktop and Vaul `@bb-ui/drawer` (`h-[86dvh]` for inspectors/drawers or `h-auto max-h-[82dvh]` for attention drawers) on compact viewports, eliminating iOS/Android right-edge swipe conflicts while adding mobile `pb-10` scroll safety.
   - **Touch Ergonomics**: Sidebar and list actions subscribe to `coarse-pointer-sizing` (`size-9` tap targets) and `hover-reveal` (`[@media(hover:none)]` visible without hover); Briefings horizon tabs support horizontal touch scroll with `OverflowFade`.
3. **BB Native SDK & `@bb-ui/*` Surface Mapping**:
   - **Adopted (`@get-bb/plugin-sdk/app` + 62 synced items in `bb-ui.json`)**: `<ThreadChat>`, `<Markdown>`, `<UrlLink>`, `<experimental_Diff>` (Unified Soul diff), `<experimental_ProviderModelPicker>`, `<experimental_ProviderIcon>` backed by `experimental_useProviders()`, `<experimental_VoiceInputTextarea>`, `<experimental_ThreadStatusGlyph>`, `experimental_useThread()`, `experimental_usePageTitle()`, `experimental_copyToClipboard()`, `experimental_showErrorToast()`, `app.experimental_icons.register()` supplemental Lucide glyphs (`Sun`, `Newspaper`, `ShieldAlert`, `CheckCircle2`, `Send`, `MessagesSquare`, `Bell`), plus `@bb-ui/*` (`responsive-overlay`, `use-compact-viewport`, `use-pointer-coarse`, `coarse-pointer-sizing`, `hover-reveal`, `overflow-fade`, `message-time`, `action-menu-items`, `confirm-delete-dialog`, `rename-dialog`, `settings-section`, `pill`, `delayed-loading`, `drawer`, `sheet`).
   - **Intentional Architectural Omissions**: `experimental_NewThreadComposer` (tightly couples to coding workspace/branch/worktree creation rather than Concierge's lightweight personal assistant prompt desk) and `experimental_ThreadActionsMenu` (exposes host developer git/worktree thread actions rather than Concierge's assistant rename/delegate/roll-context actions).

---

## 5. Delivery Status

- **Wave 1A–1E (Done)**: Plugin scaffold, `@bb-ui/*` mirror, SQLite 16-table schema, multi-worker orchestrator + 8 `concierge_*` tools, governance hooks, Human Tasks, cron routines, live 4+1 read-only personal data sources, and E2E verification.
- **Wave 2 UX & Native Thread Upgrade (Done)**: Research-backed Desktop & Mobile responsive redesign (`docs/personal-agent-research.md` Part 2), default Native `<ThreadChat />` experience with cold-start composer & dispatch sync, full `@bb-ui/*` / BB SDK primitive parity, and end-to-end Desktop (`1440×900`) & Mobile (`390×844` touch) `ego-browser` verification over non-Agy DeepSeek 4.1 models.
