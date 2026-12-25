# Steward

Autonomous file-backed stewards for BB with persistent `hold: "user"` Steward Home environments, three-tier markdown memory with CAS writes, six-state work items, hidden Home/Topic sessions, and a Harbor-safe zero-`zod` UI shell.

## Wave 1 Scope

- Immutable 5-table SQLite schema (`stewards`, `steward_chats`, `steward_items`, `steward_item_events`, `steward_schedules`)
- Persistent `hold: "user"` personal environments seeded with `steward.json`, `SOUL.md`, `MEMORY.md`, `memory/archive.md`, `AGENTS.md`, `CLAUDE.md`, and optional template skills
- SHA-256 CAS file writes, `<steward-memory-data>` untrusted-data fencing, deterministic monthly journal appends, and `MemoryReaddGuard`
- Hidden canonical `home` chat and `topic` chats reusing `homeEnvironmentId`, `<first-run>` lifecycle, safe `switchStewardRuntime` (same-provider in-place vs cross-provider/cross-host continuity handoff), and 25-minute idle hidden-thread reaper
- Minimal Harbor-safe `app.tsx` shell registering `navPanel`, fixed `home` / `chats` tabs, `steward-card` fence & directive renderers, and `settingsSection` without touching `experimental_threadList` or `experimental_sidebarNavigation`

## Attribution

Inspired by concepts from `stablyai/orca` (re-architected natively for BB Plugin SDK contracts and storage semantics).
