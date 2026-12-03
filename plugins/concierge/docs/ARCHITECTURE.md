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
│   ├── ui/                        # overlay-layers, semantic-tones.css, concierge-badges, locale-context, concierge-icon
│   ├── sidebar/                   # ConciergeSidebar (Today/Briefings/Routines + grouped agents)
│   ├── today/                     # TodayView (Approvals + reviewer notes, Human Tasks + env badges, Now/Next Briefings)
│   ├── chat/                      # AgentChatView (Hybrid IM card stream + rich interactive cards <-> native <ThreadChat />, active workers strip, worker Sheet inspector)
│   ├── drawer/                    # AgentDrawer + SoulInterviewDialog (Guided Interview, Soul LCS diff/rollback, 32 Memory blocks, Workers/Exchanges, 3-tier Policy Rules, Settings)
│   ├── briefings/                 # BriefingsView (Now/Next/Later/Nice to Know + live 4+1 Sources preflight/sync/delegation)
│   ├── routines/                  # RoutinesView (Cron schedules, nextRunAt, Run Now, failure counter)
│   ├── settings/                  # ConciergeSettings (Global locale, routing, quiet hours, emergency pause)
│   └── workbench/                 # ConciergeWorkbenchPage (Command & Desk layout coordinator)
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

16 tables managed across 3 `CONCIERGE_MIGRATIONS`:
- **Agents & Personas**: `agent_sections`, `agents`, `agent_soul_revisions`, `agent_memory_blocks`
- **Conversations & Workers**: `chat_entries`, `worker_tasks` (`prompt`, `reasoning`, `cwd`), `agent_exchanges` (`thread_id`), `matters`, `routines`
- **Governance & Human-in-the-Loop**: `autonomy_policies`, `approval_requests` (`interaction_id`), `decision_log`, `human_tasks` (`worker_task_id`)
- **Personal Data Sources & Briefings**: `data_sources`, `briefing_items`, `source_cursors` (`last_modified`)

---

## 4. Phase 1 Delivery Status (All Waves 1A–1E Complete)

- **Wave 1A (Done)**: Plugin scaffold, `@bb-ui/*` mirror, SQLite 16-table schema & store, pure domain engines, hybrid dual-mode chat backed by hidden BB root threads, and Command & Desk UI.
- **Wave 1B (Done)**: Concurrent worker pool (`<= 3` + FIFO queue), 8 `concierge_*` native tools with first-turn `pluginMetadata` injection, cost-guarded rate-limit failover, 5m watchdog, bounded inter-agent exchange (`depth <= 3`, pair rate limit, taint propagation), `128K` rollover execution, inline rich cards, and `<ThreadChat />` Sheet inspector.
- **Wave 1C (Done)**: Guided Soul interview (`SoulInterviewDialog`) + LCS revision diff preview, `message.dispatch` & `interaction.pending` zero-intrusion governance hooks + three-tier command rules, Human Tasks auto-wake + `"Let Agent Try"` worker delegation/return, and `cron-parser` routine scheduling.
- **Wave 1D (Done)**: Live 4+1 read-only personal data source adapters (`rss` with ETag/304, `calendar` macOS/ICS/Google, `email` Maildir/Gmail/IMAP read-only + `Keep unread` audit, `knowledge` local Obsidian/MD vault + Notion, safe `mcp_cli` with `execFile` preflight), 5-minute source poller, and `BriefingsView` preflight/sync/delegation controls.
- **Wave 1E (Done)**: Full automated E2E suites (`governance-routines.test.ts`, `sources-briefings.test.ts`) + living docs sync + sanitization, `@bb-ui/*`, build, and zero-cross-plugin isolation checks.
