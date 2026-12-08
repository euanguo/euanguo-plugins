# bb-plugin-spawn-target

Pick a child-thread `providerId`, `model`, `reasoningLevel`, and `serviceTier` directly inside any BB composer (`thread`, `new-thread`, `queued-message`) via **3-pane popup** or **`!` mention search**, inserting native structured pills that resolve into strict BB child-thread dispatch contracts at send time.

## Features

- **Composer Popup (`Mod+Shift+M` / action icon / `+` menu)**:
  - Empty query: 3-column cascade (`Provider` -> `Model` -> `Reasoning Level` & `Service Tier`) sorted by pinned presets + recency/frequency, auto-restoring recently used `reasoningLevel` & `serviceTier`, responsive step tabs on compact mobile viewports, and 1-click pinned/recent quick chips.
  - Typing query: instant cross-provider pure dynamic ordered-subsequence search (`codex sol xh`, `agy neon h`, `agyhy`, `codex sol fast`) boosted by pinned presets and 32-slot recency+frequency history, with inline `←`/`→` effort stepping, `Enter` to insert & close, and **连插 (+)** / `Mod+Enter` to insert multiple heterogeneous targets in one prompt.
- **Quick Mention Trigger (`!`, configurable to `~` or both)**:
  - Empty `!`: shows pinned presets, up to 32 history recents (protecting high-frequency items beyond slot 16), and one default model per available provider (capped at 10 items).
  - `!codex sol xh` / `!agyhy`: pure dynamic DP subsequence & prefix matching across live environment-scoped catalogs, boosted by pinned presets and recency+frequency.
- **Send-Time Contract & Tool**:
  - `resolve(itemId)` injects an agent-only prompt block specifying exact coordinates, `bb thread spawn --parent-self ...`, and prohibiting native same-provider subagent fallback.
  - Optional `spawn_configured_thread` agent tool (toggleable in plugin settings) wraps `bb.sdk.threads.spawn` with parent thread & environment inheritance.
- **CLI (`bb spawn-target`)**:
  - `bb spawn-target list [--json]`
  - `bb spawn-target search [query] [--provider <id>] [--limit <n>] [--json]`
  - `bb spawn-target pin --provider <id> --model <model> [--reasoning <level>] [--tier <tier>] [--alias <alias>]`
  - `bb spawn-target unpin <idOrAlias>`

## Development & Verification

```sh
cd plugins/spawn-target
npm install
npm run check
```
