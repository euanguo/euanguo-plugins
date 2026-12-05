## What you get

Use your official Antigravity CLI sign-in to run threads inside BB with full ACP support:

- **Modes & Permissions**: `accept-edits` (**Build**, with `ask` / `auto-in-sandbox` / `auto-all` policies), `auto` (with sandbox fallback & warning), `full` (`--dangerously-skip-permissions`), and `/plan`.
- **Reasoning & Models**: Host-scoped discovery from your signed-in CLI (`low`, `medium`, `high`, `xhigh`, `max`).
- **Tip Fork & Compaction**: Fork from tip (`fork: "tip"`, native `session/fork` or isolated local SQLite snapshot + UUID swap) and run manual `/compact` or observe auto-compaction checkpoints.
- **Usage, Quotas & Health**: Ordered `5h` -> `7d` usage windows via `agy -p /usage --output-format json`, automatic cache invalidation on profile/login switches, official installer/updater maintenance (`provider/health`, `provider/installation/*`), and quota exhaustion notices.
- **Swarm Board & Thread UI**: Live **Swarm** and **Artifacts** side-panel tabs, sticky composer plan progress card (`update_steps`), Prompt Cache / compaction / API retry telemetry, pending feedback & deliverable previews, formatted timeline renderers (`bbtools_thread_*`, `schedule`, `invoke_subagent`, `evolve_*`, `check_ui`, `cua_*`), batch sidebar badges, milestones rail, persistent failed-thread indicators, interactive `ask_question` cards, and live background task + silent-turn recovery.
- **Skills & Turn Stability**: Resolves user/project and plugin-installed skill roots (`experimental_resolvesNativeRoots`), preserves custom/BB system prompts across ACP session reloads via official ACP proxy transport, and extends async agent turn quiet windows (`agentTurnQuietSeconds`).

## Requirements

Requires BB 0.50+, Node.js 22+, and an official installed Antigravity CLI (`agy >= 1.5.0`) on the host PATH. All features rely exclusively on official CLI commands, standard ACP protocol messages, and read-only local thread metadata without bypassing credentials or vendor APIs.
