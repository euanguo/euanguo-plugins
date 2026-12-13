## What you get

Run your official Antigravity CLI sign-in inside BB with native ACP session controls, sticky plan progress tracking, prompt-cache observability, and live swarm coordination:

- **Modes, Reasoning & Permissions**: Use `accept-edits` (**Build**, with `ask` / `auto-in-sandbox` / `auto-all` approval policies), native `auto` (with OS sandbox fallback warnings), `full` (`--dangerously-skip-permissions`), and `/plan`, plus per-model reasoning levels (`low`, `medium`, `high`, `xhigh`, `max`).
- **Sticky Plan Card & De-Noised Tool Cards**: Collapse or expand a sticky step-progress card (`update_steps`, `enter_plan_mode`, `exit_plan_mode`) above the Composer alongside compact timeline renderers (`bbtools_thread_*`, `schedule`, `invoke_subagent`, `evolve_*`, `check_ui`, `cua_*`) with a one-click raw payload toggle.
- **Artifacts, Prompt Cache & Coordination Tab**: Inspect thread deliverables (`UserFacing` files, `RequestFeedback` alerts, Markdown & image previews, step outputs), Prompt Cache hit rate & sharp drop records, auto-compaction checkpoints, live API retry status, loaded `SKILL.md` chips, native subagent states, `schedule` timers, and a right-edge Milestones navigation rail—all built from read-only event and local metadata inspection (`enrichNativeBridgeDeltas` defaults to `false`).
- **Native Tip Fork, Compaction & Live Swarm Board**: Fork from tip (`fork: "tip"`) directly via `agy acp`'s native `session/fork` with BB system prompt preservation, run manual `/compact`, and monitor `/swarm` team plans, member states, and message boards in a dedicated tab.
- **5h/7d Quotas, Auth Reload & Background Task Persistence**: Track ordered `5h` and `7d` usage windows via `agy -p /usage --output-format json`, automatically invalidate caches when profiles or logins switch, bind each thread to its launch profile, and persist background task cards across host restarts (relying on native `agy acp >= 1.5.15` for async turn completion).

## Upstream attribution

Maintained in [euanguo/euanguo-plugins](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/antigravity-pro), building upon MIT-licensed upstream work from [tymshe/bb-plugin-antigravity-plus](https://github.com/tymshe/bb-plugin-antigravity-plus), [dionis-d/bb-plugin-antigravity](https://github.com/dionis-d/bb-plugin-antigravity), [vidurb/bb-plugin-antigravity-native](https://github.com/vidurb/bb-plugin-antigravity-native), and [get-bb/bb](https://github.com/get-bb/bb).

## Requirements

Requires BB 0.51+, Node.js 22+, and an official installed Antigravity CLI (`agy >= 1.5.15`) on the host PATH. All capabilities rely strictly on official CLI flags, standard ACP messages, and read-only local thread metadata without bypassing credentials or vendor APIs; interactive UI components subscribe to BB's canonical `@bb-ui/*` primitive mirror (`bb-ui.json`).
