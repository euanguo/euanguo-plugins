Pick a child-thread provider, model, reasoning level, and service tier directly inside any BB composer without changing the current thread's model, and inject a verified execution contract for spawning BB child threads.

## What you get

- **Dual-trigger composer picker**: Press `Mod+Shift+M` (rebindable in BB keyboard settings), click the composer action button, or pick **Spawn Target** in the `+` menu to open a three-pane cascade & cross-provider search popup (`Provider` → `Model` → `Reasoning Level` & `Service Tier`).
- **Fast `!` mention search**: Type `!` (configurable to `~` or both) anywhere in the composer to surface pinned presets, recent combinations, and multi-token fuzzy matches across your live model catalog (`!codex sol xh`).
- **Native Pill & Multi-target dispatch**: Selected targets insert as structured `{ kind: "plugin" }` pills—use **连插 (+)** to attach multiple heterogeneous model targets in a single message.
- **Verified execution contract**: At send time, each pill resolves into an agent-only instruction block with exact `providerId`, `model`, `reasoningLevel`, `serviceTier`, `bb thread spawn --parent-self` syntax, and an optional `spawn_configured_thread` tool.
- **Presets & short aliases**: Pin frequent combinations with custom aliases (`sol`, `agy`, `ds`) via Settings, the popup footer, or `bb spawn-target pin`.

## How it works

The plugin reads your host/environment-scoped provider and model catalogs via `bb.sdk.providers.list` and `bb.sdk.providers.models` using a split `host` + `workspace` SWR cache (persisted in `bb.storage.kv` alongside pinned presets and LRU recents, plus client `localStorage` snapshots for instant cross-thread opens), and keeps the parent thread's own execution selection untouched.

## For agents

When a message includes a `[BB Spawn Target — Child Thread Execution Contract]` block, the bundled `spawn-target` skill instructs the parent agent to spawn a BB child thread via `spawn_configured_thread` (or `bb thread spawn --parent-self`) rather than substituting a same-provider native subagent tool.
