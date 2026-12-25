# Features — Antigravity Pro (`antigravity-pro`)

## Core ACP Session & Proxy Capabilities
- **Official ACP Proxy & Dialect (`lib/acp-proxy.ts`, `lib/dialect.ts`)**:
  - Uses BB's `dialect.systemPromptParams` for direct `_meta.antigravity.systemPrompt.append` injection on `session/new` (eliminating extra first-turn `session/resume` round trips) and persists/re-injects BB system instructions across `session/load`, `session/resume`, and native `session/fork`.
  - Reports manual `/compact` failures cleanly, strips duplicate `ask_question` preambles, auto-approves `bb-bridge` MCP calls while keeping workspace boundaries intact, and re-points existing `bb-bridge` URLs when BB's local bridge port rotates.
- **Native Tip Fork (`lib/acp-proxy.ts`, `lib/agy-paths.ts`)**:
  - Uses official `agy acp` native `session/fork` (`fork: "tip"`) end-to-end without external SQLite cloning or `brain/` copying, while copying cached BB system prompts to the forked session ID.
- **Modes, Reasoning & Permissions**:
  - `accept-edits` (`ask` / `auto-in-sandbox` / `auto-all` settings, backward-compatible with `autoApprove`), `auto` (native Auto with warning when OS sandbox/rollout is unavailable), `full` (`--dangerously-skip-permissions`), and `/plan`.
  - Full reasoning level support (`low`, `medium`, `high`, `xhigh`, `max`).

## Background Tasks & Compaction
- **Background Tasks & Restart Persistence (`lib/background-tasks.ts`)**:
  - Tracks backgrounded shell commands and native subagents across restarts with atomic file locking (`withTaskStateLock`) and reconciles interrupted tasks on resume, delegating async turn keep-alive and cancellation cleanup to native `agy acp >= 1.5.15`.
- **Compaction & Quotas (`lib/auto-compaction.ts`, `lib/quota-limit.ts`)**:
  - Surfaces manual `/compact` and auto-compaction checkpoints in thread timelines, and buffers model/account quota exhaustion notices (`5h`/`7d` windows).

## Telemetry, Plan Progress & Artifacts UI (Pure Read-Only)
- **Sticky Plan Progress Card (`components/ui-plan-card.tsx`, `lib/telemetry-db.ts`, `lib/dialect.ts`)**:
  - Reads `update_steps`, `enter_plan_mode`, and `exit_plan_mode` from thread events (with read-only transcript fallback) to display a collapsible live step progress stack card above the Composer, plus clean de-noised timeline tool cards (`components/ui-tool-renderer.tsx`) with one-click `Raw` fallback toggle.
- **Usage, Cache Telemetry, Retries & Artifacts (`components/ui-artifacts-tab.tsx`, `components/ui-telemetry-slots.tsx`, `lib/telemetry-local.ts`)**:
  - Adds a fixed **Artifacts** thread side-panel tab with three focused sections: **Deliverables** (`implementation_plan.md`, `UserFacing` docs, `RequestFeedback` pending confirmation callout, `ImageLightbox` gallery, collapsed `steps/*/output.txt`), **Metrics & Skills** (Prompt Cache hit ratio & sharp drop alerts, `CHECKPOINT` compaction ledger, live `ERROR_MESSAGE` API retry indicator, crash log correlation, loaded `SKILL.md` chips), and **Coordination** (native subagents, `schedule` timers matched with `messages/`, `bbtools_thread_*` child threads with timeout alerts).
  - Contributes thread Info rows, upper-right Context Card rows, Composer Attention/Runtime segments, batch-queried sidebar thread telemetry pills (`showSidebarTelemetryBadges`), per-turn model tags, and a right-edge Milestones navigation rail.
- **Optional Opt-In Bridge Delta Enrichment (`lib/telemetry-bridge.ts`)**:
  - Strictly disabled by default (`enrichNativeBridgeDeltas: false` preserves 100% pure read-only operation). When opted in, upgrades live `update_steps` deltas into suppressed `planSteps` and supplements cache-aware token `usage` deltas while leaving context window sizing and transient retry handling to native `agy acp`.

## Swarm Board UI, Skills & Maintenance
- **Swarm Board (`app.tsx`, `lib/swarm-board.ts`)**:
  - Side-panel tab + thread context header summary showing coordinator plans, member phases, and live filterable board messages; auto-opens once when `/swarm` starts (`autoOpenSwarmBoard`).
- **Sidebar Error Row Status (`lib/thread-error-status.ts`)**:
  - Keeps failed threads visibly marked in the sidebar even after reading.
- **Profile & Auth Reload (`lib/profile-bindings.ts`, `lib/auth-state.ts`, `lib/auth-reload.ts`)**:
  - Binds each thread to its `--gemini-dir` / `--app-data-dir` profile and invalidates usage caches when active auth state changes (`statSync` metadata stamp only; no credential parsing).
- **Maintenance & Native Skill Roots (`lib/maintenance.ts`, `lib/native-roots.ts`)**:
  - Version verification (`>= 1.5.15`), official `agy update` / install guidance, single-flight usage/health probing with abort propagation on host shutdown, and discovery of skills under `.gemini/config` & plugin manifests.
- **Disconnect Resilience & Single-Flight RPCs (`lib/rpc-errors.ts`, `lib/telemetry-db.ts`, `lib/usage.ts`, `components/`)**:
  - Classifies expected client disconnects (including bare abort strings), stale plugin contexts, and transient local loopback resets (`ECONNRESET`, etc.) with bounded retries on idempotent reads while rethrowing genuine programming errors.
  - Coalesces concurrent `getThreadTelemetry`, `readThreadLocalTelemetry`, `provider-usage.v1.getResource`, and CLI probe calls via single-flight locks decoupled from individual caller `AbortSignal`s, preserves incremental pagination cursors on partial failures, returns `experimental_PluginRpcRefusal` for expected usage rejections, clears local transcript cache on host disposal, uses non-overlapping visibility-aware polling with exponential backoff, and guards artifact previews against cross-thread stale responses.
