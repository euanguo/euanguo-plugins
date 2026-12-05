# Antigravity Pro Plugin (`antigravity-pro`)

Full-featured BB provider plugin (`v0.4.0`) for Google's official Antigravity CLI (`agy`).

> **Strict Official-API Compliance**: All features in this plugin operate exclusively through official `agy` CLI flags, the standard ACP protocol, BB's official plugin SDK, and read-only inspection of local thread/swarm files. There is **no** credential harvesting, OAuth token sharing, custom endpoint relay, or private API scraping.

## Features

- **Native ACP Provider & Session Controls (`server.ts`, `host.ts`, `acp-proxy.ts`)**:
  - Wraps `agy acp --disable-telemetry` via an official stdio ACP proxy that preserves custom and BB system prompts across `session/new`, `session/load`, and `session/fork` (`_meta.antigravity.systemPrompt.append`).
  - Supports **Build** (`accept-edits`), **Auto** (`auto` with OS sandbox fallback warning), **Full access** (`full` via `--dangerously-skip-permissions`), and **`/plan`** mode without letting stale stored options override user actions.
  - Supports full per-model reasoning levels (`low`, `medium`, `high`, `xhigh`, `max`).
  - Re-points `bb-bridge` MCP server URLs across host reloads and auto-approves `bb-bridge` MCP tool calls when appropriate.
  - Guards against 0-byte `localImage` attachments before launching or mutating thread state.
- **Tip Fork (`agy-fork.ts`)**:
  - Advertises `capabilities.fork = "tip"`: passes through native `session/fork` when advertised by `agy`, and safely creates an isolated conversation copy from local SQLite + brain storage otherwise.
- **Manual & Auto Compaction (`auto-compaction.ts`, `acp-proxy.ts`)**:
  - Supports manual `/compact` (`supportsManualCompaction: true`) with structured token-delta summaries and error reporting, plus live timeline detection of auto-compaction `CHECKPOINT` entries.
- **Quotas & Usage Tracking (`usage.ts`, `quota-limit.ts`, `auth-state.ts`, `auth-reload.ts`)**:
  - Normalizes `agy -p /usage --output-format json` windows ordered `5h` before `7d` (`Gemini`, `Claude/GPT`, `Argon`), detects expired/unauthenticated/API-key states, and auto-invalidates caches via non-secret file-stat stamps when active profiles or logins change.
  - Surfaces structured quota-exhaustion notices (`5h`/`7d` reset countdowns) without false-positiving on normal markdown prose.
- **Swarm Board, Thread Telemetry & Artifacts UI (`app.tsx`, `swarm-board.ts`, `telemetry-db.ts`, `telemetry-local.ts`, `ui-*.tsx`)**:
  - Renders a sticky collapsible **Plan Progress Card** above the Composer (`update_steps`, `enter_plan_mode`, `exit_plan_mode`) plus de-noised timeline tool cards (`ui-tool-renderer.tsx`) with `Raw` payload toggle.
  - Provides a fixed **Artifacts** side-panel tab surfacing deliverables (`UserFacing`, `RequestFeedback` alerts, Markdown & `ImageLightbox` previews), Prompt Cache / compaction / live API retry telemetry, loaded `SKILL.md` badges, subagents, `schedule` timers, and `bbtools_thread_*` child threads.
  - Adds Info rows, Context Card rows, Attention/Runtime segments, sidebar telemetry badges, message model tags, and a right-edge Milestones rail—all via read-only BB event queries and read-only local thread metadata (`enrichNativeBridgeDeltas` stays strictly opt-in `false` by default).
  - Keeps the live **Swarm** tab and persistent failed-thread error indicators in the sidebar.
- **Background Tasks, Orphan Commands & Async Turn Stability (`background-tasks.ts`, `turn-stability.ts`)**:
  - Tracks background shell commands and subagents across restarts with atomic file locks, settles orphan `run_command` executions, detects repeated silent-failure loops, and extends quiet tolerance (`agentTurnQuietSeconds`, `5–300s`).
- **Skills, Native Roots & Maintenance (`native-roots.ts`, `maintenance.ts`, `profile-bindings.ts`)**:
  - Resolves user, ancestor workspace, and Antigravity plugin skill roots (`resolveNativeRoots`), enforces `agy >= 1.5.0` installation/update diagnostics, and binds threads strictly to their launch profile (`BB_ANTIGRAVITY_GEMINI_DIR` / `BB_ANTIGRAVITY_APP_DATA_DIR`).

## Settings

Configure in **Settings -> Installed plugins -> Antigravity Pro**:

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `command` | string | `"agy"` | Executable name or path for Antigravity CLI |
| `processPerSession` | boolean | `true` | Isolate each session with `--process-per-session` |
| `agentTurnQuietSeconds` | number | `30` | Async agent turn quiet timeout (`5–300` seconds) |
| `autoOpenSwarmBoard` | boolean | `true` | Auto-open Swarm tab once when `/swarm` starts |
| `showPlanProgressCard` | boolean | `true` | Show live collapsible plan progress card above Composer |
| `showSidebarTelemetryBadges` | boolean | `true` | Show compact plan/retry/background badges in sidebar rows |
| `enrichNativeBridgeDeltas` | boolean | `false` | Opt-in: inject `planSteps`/`usage`/`provider.error` deltas in bridge |
| `commandDescriptionsEnabled` | boolean | `true` | Use plain-English `toolSummary` as command titles |
| `subagentsDisabled` | boolean | `false` | Redirect delegation to BB threads instead of CLI subagents |
| `acceptEditsApproval` | select | `"ask"` | `"ask"`, `"auto-in-sandbox"`, or `"auto-all"` |
| `sandbox` | boolean | `false` | Pass `--sandbox` on new threads |
| `enabled` | boolean | `true` | Expose `antigravity-pro` in BB's provider picker |

## Development & Verification

```sh
npm install
npm run check
npm test
npm run build
```

Run `node ../../scripts/check-sanitization.mjs` from the repository root before committing.

## Reference Projects & Credits

This plugin (`v0.4.0`) builds upon and synthesizes architecture and upstream work across the BB Antigravity ecosystem (each under its respective MIT license unless noted otherwise):

- **[`tymshe/bb-plugin-antigravity-plus`](https://github.com/tymshe/bb-plugin-antigravity-plus)** (`v0.2.15`, MIT — Tim Sherstyuk):
  Primary architecture reference for the `v0.3.0+` upgrade: stdio ACP proxy (`acp-proxy.ts`) with native system prompt re-injection (`_meta.antigravity.systemPrompt.append`), `/compact` outcome validation & `session_busy` handling, `bb-bridge` MCP tool auto-approval & URL re-pointing, `ask_question` card cleanup, tip forking (`agy-fork.ts`), ordered `5h`/`7d` quota reporting & quota-exhaustion buffering (`quota-limit.ts`), non-secret `stat`-based auth reload (`auth-state.ts`, `auth-reload.ts`), profile binding (`profile-bindings.ts`), CLI maintenance checks (`maintenance.ts`), orphan background-command recovery (`background-tasks.ts`), bounded primitives (`runtime-primitives.ts`), live `/swarm` board UI (`app.tsx`, `swarm-board.ts`), and sidebar error status badges (`thread-error-status.ts`).
- **[`dionis-d/bb-plugin-antigravity`](https://github.com/dionis-d/bb-plugin-antigravity)** (formerly `ols-md/bb-plugin-antigravity`, `v0.1.15`, MIT — `dionis-d`, incorporating upstream contributions from `AdzeB` and `mturilin`):
  Foundational BB Antigravity ACP provider design (`v0.1.x`–`v0.2.0` lineage): base ACP dialect classification, sandbox diagnostic wrapper scanning, background task state persistence, `xhigh`/`max` reasoning levels, profile override forwarding, and initial ACP proxy proposals.
- **[`vidurb/bb-plugin-antigravity-native`](https://github.com/vidurb/bb-plugin-antigravity-native)** (`v0.2.1`):
  Referenced for native ACP mode mapping patterns, avoiding extra `additionalWorkspaceWriteRoots` overrides against `agy`, and native skill/quota integration conventions.
- **[`get-bb/bb`](https://github.com/get-bb/bb)** (official BB core & SDK `@get-bb/plugin-sdk` — PRs `#8377`, `#8456`, `#8310`, `#8454`, issue `#8383`):
  Referenced for built-in ACP dialect namespace separation (avoiding collision with built-in `"antigravity"`), `bb-bridge` tool authorization boundaries, `permissionCli.insertAfterArgs`, and native skill/plugin root resolution (`experimental_resolvesNativeRoots` / `resolveNativeRoots`).

### Excluded Techniques (Strict Anti-Ban Boundary)

- **[`polza-ai/bb-plugin-antigravity`](https://github.com/polza-ai/bb-plugin-antigravity)** (`v0.2.5`) was **inspected and intentionally excluded** wherever features touch multi-account Google OAuth pooling or custom `CLOUD_CODE_URL` endpoint relays.
- Google's Antigravity Terms of Service & automated risk systems aggressively suspend accounts (`403 PERMISSION_DENIED` / ToS violations) when OAuth credentials are harvested, pooled, rotated across accounts, or routed through non-official API endpoints/wrappers. Therefore `antigravity-pro` invokes **only** the official `agy` CLI and official installer/updater scripts with read-only local metadata inspection.

## License

MIT — see [LICENSE](./LICENSE) and [SECURITY.md](./SECURITY.md).
