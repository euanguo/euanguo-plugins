# Features — Antigravity CLI (`antigravity-cli`)

## Core ACP Session & Proxy Capabilities
- **Official ACP Proxy (`acp-proxy.ts`)**:
  - Preserves and re-injects BB system instructions across `session/new`, `session/load`, and `session/fork` via official `_meta.antigravity.systemPrompt.append`.
  - Reports manual `/compact` failures cleanly, maps busy session contention cleanly, strips duplicate `ask_question` preambles, auto-approves `bb-bridge` MCP calls while keeping workspace boundaries intact, and re-points existing `bb-bridge` URLs when BB's local bridge port rotates.
- **Tip Fork (`agy-fork.ts`)**:
  - Uses native ACP `session/fork` when advertised by `agy`, and safely creates an isolated conversation copy from local SQLite + thread brain storage otherwise (`fork: "tip"`).
- **Modes, Reasoning & Permissions**:
  - `accept-edits` (`ask` / `auto-in-sandbox` / `auto-all` settings, backward-compatible with `autoApprove`), `auto` (native Auto with warning when OS sandbox/rollout is unavailable), `full` (`--dangerously-skip-permissions`), and `/plan`.
  - Full reasoning level support (`low`, `medium`, `high`, `xhigh`, `max`).

## Background Tasks, Turn Stability & Compaction
- **Background Tasks & Orphan Recovery (`background-tasks.ts`)**:
  - Tracks backgrounded shell commands and native subagents across restarts with atomic file locking (`withTaskStateLock`), reconciles interrupted tasks on resume, detects orphaned `run_command` executions, and injects recovery messages on repeated silent failures.
- **Async Turn Stability (`turn-stability.ts`)**:
  - Configurable `agentTurnQuietSeconds` (`5-300`, default `30`) keeps async agent turns active until background timers/subagents settle.
- **Compaction & Quotas (`auto-compaction.ts`, `quota-limit.ts`)**:
  - Surfaces manual `/compact` and auto-compaction checkpoints in thread timelines, and buffers model/account quota exhaustion notices (`5h`/`7d` windows).

## Telemetry, Plan Progress & Artifacts UI (Pure Read-Only)
- **Sticky Plan Progress Card (`ui-plan-card.tsx`, `telemetry-db.ts`, `dialect.ts`)**:
  - Reads `update_steps`, `enter_plan_mode`, and `exit_plan_mode` from thread events (with read-only transcript fallback) to display a collapsible live step progress stack card above the Composer, plus clean de-noised timeline tool cards (`ui-tool-renderer.tsx`) with one-click `Raw` fallback toggle.
- **Usage, Cache Telemetry, Retries & Artifacts (`ui-artifacts-tab.tsx`, `ui-telemetry-slots.tsx`, `telemetry-local.ts`)**:
  - Adds a fixed **Artifacts** thread side-panel tab with three focused sections: **Deliverables** (`implementation_plan.md`, `UserFacing` docs, `RequestFeedback` pending confirmation callout, `ImageLightbox` gallery, collapsed `steps/*/output.txt`), **Metrics & Skills** (Prompt Cache hit ratio & sharp drop alerts, `CHECKPOINT` compaction ledger, live `ERROR_MESSAGE` API retry indicator, crash log correlation, loaded `SKILL.md` chips), and **Coordination** (native subagents, `schedule` timers matched with `messages/`, `bbtools_thread_*` child threads with timeout alerts).
  - Contributes thread Info rows, upper-right Context Card rows, Composer Attention/Runtime segments, batch-queried sidebar thread telemetry pills (`showSidebarTelemetryBadges`), per-turn model tags, and a right-edge Milestones navigation rail.
- **Optional Opt-In Bridge Delta Enrichment (`telemetry-bridge.ts`)**:
  - Strictly disabled by default (`enrichNativeBridgeDeltas: false` preserves 100% pure read-only operation). When opted in, upgrades live `update_steps` deltas into suppressed `planSteps` and forwards incremental token `usage` and retry `provider.error` events.

## Swarm Board UI, Skills & Maintenance
- **Swarm Board (`app.tsx`, `swarm-board.ts`)**:
  - Side-panel tab + thread context header summary showing coordinator plans, member phases, and live filterable board messages; auto-opens once when `/swarm` starts (`autoOpenSwarmBoard`).
- **Sidebar Error Row Status (`thread-error-status.ts`)**:
  - Keeps failed threads visibly marked in the sidebar even after reading.
- **Profile & Auth Reload (`profile-bindings.ts`, `auth-state.ts`, `auth-reload.ts`)**:
  - Binds each thread to its `--gemini-dir` / `--app-data-dir` profile and invalidates usage caches when active auth state changes (`statSync` metadata stamp only; no credential parsing).
- **Maintenance & Native Skill Roots (`maintenance.ts`, `native-roots.ts`)**:
  - Version verification (`>= 1.5.0`), official `agy update` / install guidance, and discovery of skills under `.gemini/config` & plugin manifests.
