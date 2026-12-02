# Antigravity CLI Plugin (`antigravity-cli`)

Full-featured BB provider plugin (`v0.3.0`) for Google's official Antigravity CLI (`agy`).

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
- **Swarm Board & Error Indicators (`app.tsx`, `swarm-board.ts`, `swarm-contract.ts`, `thread-error-status.ts`)**:
  - Renders a live **Swarm** side-panel tab and header context summary reading local swarm rosters, coordinator plans, and message feeds, auto-opening once when `/swarm` starts.
  - Maintains visible sidebar error badges on failed `antigravity-cli` threads until recovery.
- **Background Tasks, Orphan Commands & Async Turn Stability (`background-tasks.ts`, `turn-stability.ts`)**:
  - Tracks background shell commands and subagents across restarts with atomic file locks, settles orphan `run_command` executions, detects repeated silent-failure loops, and extends quiet tolerance (`agentTurnQuietSeconds`, `5–300s`).
- **Skills, Native Roots & Maintenance (`native-roots.ts`, `maintenance.ts`, `profile-bindings.ts`)**:
  - Resolves user, ancestor workspace, and Antigravity plugin skill roots (`resolveNativeRoots`), enforces `agy >= 1.5.0` installation/update diagnostics, and binds threads strictly to their launch profile (`BB_ANTIGRAVITY_GEMINI_DIR` / `BB_ANTIGRAVITY_APP_DATA_DIR`).

## Settings

Configure in **Settings -> Installed plugins -> Antigravity CLI**:

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `command` | string | `"agy"` | Executable name or path for Antigravity CLI |
| `processPerSession` | boolean | `true` | Isolate each session with `--process-per-session` |
| `agentTurnQuietSeconds` | number | `30` | Async agent turn quiet timeout (`5–300` seconds) |
| `autoOpenSwarmBoard` | boolean | `true` | Auto-open Swarm tab once when `/swarm` starts |
| `commandDescriptionsEnabled` | boolean | `true` | Use plain-English `toolSummary` as command titles |
| `subagentsDisabled` | boolean | `false` | Redirect delegation to BB threads instead of CLI subagents |
| `acceptEditsApproval` | select | `"ask"` | `"ask"`, `"auto-in-sandbox"`, or `"auto-all"` |
| `sandbox` | boolean | `false` | Pass `--sandbox` on new threads |
| `enabled` | boolean | `true` | Expose `antigravity-cli` in BB's provider picker |

## Development & Verification

```sh
npm install
npm run check
npm test
npm run build
```

Run `node ../../scripts/check-sanitization.mjs` from the repository root before committing.

## License

MIT — see [LICENSE](./LICENSE) and [SECURITY.md](./SECURITY.md).
