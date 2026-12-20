# Belay BB Plugin Architecture

This document is the source of truth for `plugins/belay/`'s layer boundaries, RPC surface, agent tools, storage schema, and UI architecture.

## 1. Layer Boundaries (`scripts/check-boundaries.mjs` & `scripts/check-structure.mjs`)

- `belay-core/`: Pure mirrored domain schemas, kernel reducers, SQLite ledger store contract, and services. Zero `node:*`, `@get-bb/*`, `react`, or outer layers.
- `belay-host/`: Non-native host physics (git inspection, fingerprints, detached jobs, snapshot/worktree lifecycle, skill discovery & audit). Zero `@ast-grep/*`, SQLite drivers, `@get-bb/*`, or UI imports.
- `lib/`: Pure shared contracts (`rpc-contracts.ts`, `bb-domain.ts`, `bb-policy.ts`, `host-schemas.ts`, `icon-names.ts`).
- `host/` & `host.ts`: Machine-side host adapter bridging Anti-Goodhart checks to the external `belay` CLI.
- `server/` & `server.ts`: BB server runtime wiring Belay services into BB SQLite, `belay.*` RPC handlers, 4+1 ACI agent tools, CLI commands, and the `@belay` mention provider.
- `hooks/`, `components/`, `app.tsx`: Pure React UI consuming `BELAY_ACTIONS` / `toBelayRpcMethodName` and `@bb-ui/*` primitives only (zero raw `<button>`/`<input>`/`<select>`/`<textarea>`, zero `node:*`, zero server/host imports).
- Every hand-written `.ts`/`.tsx` file stays `<= 500` lines.

## 2. Storage & Metadata Schema (`server/bb-sqlite-adapter.ts`)

Uses BB's managed SQLite database via the thin `SqlDatabaseLike` adapter (`BELAY_BB_MIGRATIONS`):

- Mirrored `BELAY_SCHEMA_V1_STATEMENTS`: sessions, acceptance scenarios, receipts, branch debt, gate ledgers, review rounds, seats (`nonceHash` only), findings, commits, worktrees, loop breaker state, and events.
- BB metadata tables:
  - `belay_bb_session_meta`: `session_id`, `project_id`, `host_id`, `environment_id`, `origin_thread_id`, `playbook_id`, `signoff_json`, `updated_at`.
  - `belay_bb_kv`: global/project monotonic policy (`policy:global`, `policy:project:<id>`) and blind-review seat profiles (`profile.ids`, `profile:<id>`).
  - `belay_bb_finding_waivers`: UI-only finding waivers with `waived_severity` so later severity escalation automatically revokes stale waivers.

## 3. RPC Contract & High-Authority Locks (`lib/rpc-contracts.ts`)

All UI RPC methods are namespaced as `belay.<action>`:

- **Read**: `session.list`, `session.status`, `catalog.list`, `skills.list`, `skills.audit`, `recipes.list`, `recipes.get`, `policy.get`, `profile.list`, `gate.detect`.
- **Standard mutations**: `session.init`, `session.finish`, `scenario.add`, `accept.run`, `accept.verify`, `debt.add`, `debt.resolve`, `gate.run`, `gate.cancel`, `review.start`, `review.cancel`, `review.dispute`, `workspace.checkpoint`, `workspace.rollback`, `workspace.worktree_cleanup`, `profile.upsert`.
- **UI-only high-authority (`ui_only_high_authority`)**: `review.waive`, `debt.waive`, `session.approve_signoff`, `loop.reset_breaker`, `policy.update`. Rejected server-side unless `caller.kind === "ui_rpc" && caller.verifiedUiClient`.

Monotonic policy merging (`lib/bb-policy.ts`) enforces that project overlays can only tighten global floors: `.belay/**` and `.git/**` remain immutable floor globs, `requireSignoff` only ratchets to `true`, `minBlockingSeverity` only tightens toward `P0`, and `maxDeferredDebtPerBranch` / timeout caps only decrease.

## 4. Agent Tools (4+1) & Mention Provider

- **Parent/regular threads**: `belay_session`, `belay_verify`, `belay_review`, `belay_workspace` (all `format: "concise" | "detailed"`, compact plain-text/TOON output, spill-to-file handles, implicit context binding).
- **Active review seat threads only**: `belay_submit_review` (enforced by `bb.agents.configure` and single-use hashed seat tokens).
- **`@belay` mention provider** (`server/mention-provider.ts`): resolves `recipe:<id>` built-in recipes and `skills:<projectId>:<names>` bundles with fair character-budget splitting across multi-skill mentions.

## 5. UI Surfaces & Realtime (`app.tsx`, `hooks/`, `components/`)

All CSS stays strictly scoped under `.belay-root`, `.belay-scroll`, and `.belay-workbench-drawer` (`components/workbench/workbench.css`). Every control composes native `@bb-ui/*` primitives synced via `bb-ui.json`.

- **Data hooks (`hooks/use-belay-data.ts`)**: stale-request cancellation, `invalidationListeners`, `useRealtime("belay", ...)`, reconnect auto-refresh, and `useBelayAttentionCount` (counting open `P0`, `TRIPPED` breaker, or required sign-off).
- **Nav Panel (`belay`) — 3-Space Workbench (`components/workbench/BelayWorkbenchPage.tsx`)**:
  - `任务总览` (`SessionCockpitView.tsx`): desktop left rail / mobile `<Select>` filter (`all | active | paused | completed | abandoned`), header CircuitBreaker badge + UI-only reset, `AuditStatusBanner`, `ScenariosAndDebtPanel`, and tabbed evidence (`门禁` | `盲审` | `提交` | `事件`).
  - `技能体检` (`components/skills/SkillsAuditView.tsx`): `agentskills.io` L1–L3 discovery (`belay.skills.list`) and bounded-concurrency security audit (`belay.skills.audit`) with `all | warn | error` filter and collapsible finding evidence.
  - `配置` (`components/settings/BelaySettingsSection.tsx`): embedded policy & seat profile editors.
- **Fixed Thread Tab (`belay-run`)**: 360px sidebar (`SessionThreadTab.tsx`) with `本线程` / `项目全部` toggle, `完整视图 ↗`, `AuditStatusBanner`, `ScenariosAndDebtPanel`, and `EvidenceSections scope="all"`.
- **Composer Cascading Picker (`components/composer/`)**: `⌘⇧B` shortcut, plus-menu entry, search + `全部 / 校验配方 / 原子技能` pills, direct row insert, and trailing preview drawer (recipe steps or lazy `skills.audit`).
- **Settings Section (`belay-settings`)**: standalone BB Settings door with scope selector and link to `belay/skills`.
