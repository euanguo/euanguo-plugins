---
name: antigravity-cli
description: Spawn, configure, or troubleshoot Antigravity CLI (antigravity-cli) threads in BB — models, reasoning levels (low, medium, high, xhigh, max), 5h/7d quota windows, Build/Plan/Auto/Full modes, tip fork, /compact, /swarm board, async background task stability, and sign-in.
---

# Antigravity CLI provider

Threads on the `antigravity-cli` provider run the official Antigravity CLI (`agy acp --process-per-session --disable-telemetry`, via this plugin's stdio ACP proxy).

## Models, reasoning levels, and profiles

- `antigravity-cli` discovers models and per-model reasoning efforts from the signed-in CLI (`low`, `medium`, `high`, `xhigh`, `max`).
- Each thread binds to its launch profile (`BB_ANTIGRAVITY_GEMINI_DIR` / `BB_ANTIGRAVITY_APP_DATA_DIR`), ensuring resume/fork/usage match the right CLI profile.

```sh
bb provider models antigravity-cli --environment "$BB_ENVIRONMENT_ID" --json
bb thread spawn --project "$BB_PROJECT_ID" --provider antigravity-cli --model gemini-4-argon --reasoning-level medium --prompt "..."
```

## Work modes, permissions, fork, and compaction

- **Work mode**: Build (default) or `/plan`.
- **Permission mode**: `accept-edits` (`ask`, `auto-in-sandbox`, or `auto-all`), `auto` (native Auto with OS sandbox fallback warning), or `full` (`--dangerously-skip-permissions`).
- **Tip Fork (`fork: "tip"`)**: Supports native ACP `session/fork` or isolated SQLite/brain fork.
- **Compaction**: Supports manual `/compact` and displays auto-compaction checkpoints.

## Settings

`Settings -> Installed plugins -> Antigravity CLI`:

- `command` (default `"agy"`): executable name or shared path.
- `processPerSession` (default `true`): isolate ACP workers per thread (`--process-per-session`).
- `agentTurnQuietSeconds` (default `30`, range `5-300`): quiet tolerance for async agent turns.
- `autoOpenSwarmBoard` (default `true`): auto-open the Swarm side tab once when `/swarm` starts.
- `commandDescriptionsEnabled` (default `true`): show `toolSummary` on command cards.
- `subagentsDisabled` (default `false`): redirect native subagents to BB child threads (does not affect `/swarm`).
- `acceptEditsApproval` (default `"ask"`): `"ask"`, `"auto-in-sandbox"`, or `"auto-all"` in Accept edits mode.
- `sandbox` (default `false`): pass `--sandbox` for new threads.
- `enabled` (default `true`): show or hide `antigravity-cli`.

## Usage, health, and skills

- Usage reads use `agy -p "/usage" --output-format json` (`5h` ordered before `7d`, automatic cache invalidation on profile/login switches via file mtime metadata).
- Installation & health checks verify `agy >= 1.5.0`, official `agy update` / install instructions, and sign-in state without API hacks.
- Native skills load from workspace `.agents/skills` / `.agent/skills`, user `~/.gemini/...`, and Antigravity plugin manifests (`resolveNativeRoots`).
