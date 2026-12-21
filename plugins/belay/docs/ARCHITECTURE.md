# Belay BB Plugin Architecture

This document is the source of truth for `plugins/belay/`'s layer boundaries, RPC surface, agent tools, storage schema, and UI architecture.

## 1. Layer Boundaries (`scripts/check-boundaries.mjs` & `scripts/check-structure.mjs`)

- `belay-core/`: Pure mirrored domain schemas, kernel reducers, SQLite ledger store contract, and services. Zero `node:*`, `@get-bb/*`, `react`, or outer layers.
- `belay-host/`: Non-native host physics (git inspection, fingerprints, detached jobs, snapshot/worktree lifecycle, skill discovery & audit). Zero `@ast-grep/*`, SQLite drivers, `@get-bb/*`, or UI imports.
- `lib/`: Pure shared contracts (`rpc-contracts.ts`, `bb-domain.ts`, `bb-policy.ts`, `belay-recipes.ts`, `host-schemas.ts`, `icon-names.ts`).
- `host/` & `host.ts`: Machine-side host adapter bridging Anti-Goodhart checks to the external `belay` CLI and merging plugin-bundled atomic skills (`host/bundled-skills.ts`, `source: "builtin"`, overridden by repo/global/lockfile bundles of the same name).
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
- **BB SDK `experimental_caller` semantics (`server/agent-tools.ts`)**: `ExperimentalPluginRpcCaller` is a discriminated union object — `{ kind: "client" }` covers app UI, CLI, and direct clients, while `{ kind: "plugin", pluginId }` covers plugin-to-plugin `callRpc`. The RPC adapter checks `ctx?.experimental_caller?.kind === "client"`, and structural omission from `server/tool-schemas.ts` and `server/cli-register.ts` remains the primary agent/CLI vs UI isolation boundary.
- **Structured RPC refusals**: Expected `BelayServiceError` domain rejections (excluding unexpected `HOST_ERROR` failures) are mapped to `experimental_PluginRpcRefusal`: `NOT_FOUND` / `NO_SESSION` / `*_NOT_FOUND` → `"not_found"`, authority/policy/scope codes → `"forbidden"`, `INVALID_INPUT` / `VALIDATION_ERROR` → `"invalid"`, and remaining domain rejections (e.g. `SCENARIOS_INCOMPLETE`, `OPEN_BRANCH_DEBT`, `STALE_HEAD`) → `"conflict"`.
- **Audit trail events**: `scenario.add` (`scenario_added`), `accept.run` (`accept_run`), `accept.verify` (`accept_verified`), `workspace.checkpoint` (`workspace_checkpoint`), and `workspace.rollback` (`workspace_rollback`) append ledger events via `stores.ledger.appendEvent`.

Monotonic policy merging (`lib/bb-policy.ts`) enforces that project overlays can only tighten global floors: `.belay/**` and `.git/**` remain immutable floor globs, `requireSignoff` only ratchets to `true`, `minBlockingSeverity` only tightens toward `P0`, and `maxDeferredDebtPerBranch` / timeout caps only decrease.

## 4. Agent Tools (4+1) & Mention Provider

- **Parent/regular threads**: `belay_session`, `belay_verify`, `belay_review`, `belay_workspace` (all `format: "concise" | "detailed"`, compact plain-text/TOON output, spill-to-file handles, implicit context binding).
- **Active review seat threads only**: `belay_submit_review` (enforced by `bb.agents.configure` and single-use hashed seat tokens).
- **`@belay` mention provider** (`server/mention-provider.ts`): resolves `recipe:<id>` built-in recipes (`verified-delivery`, `poteto-flow`, `release-story-hunt`, `tdd-bugfix`, `blind-review`, `skill-audit`) and `skills:<projectId>:<names>` bundles (repo, global, lockfile, plus plugin-bundled `builtin` atomic skills `poteto-daily-frame`, `poteto-daily-build`, `poteto-daily-review`, `story-path-hunt`) with fair character-budget splitting across multi-skill mentions.

## 5. UI Surfaces & Realtime (`app.tsx`, `hooks/`, `components/`)

All CSS stays strictly scoped under `.belay-root`, `.belay-scroll`, and `.belay-workbench-drawer` (`components/workbench/workbench.css`). Every control composes native `@bb-ui/*` primitives synced via `bb-ui.json`.

- **Data hooks (`hooks/use-belay-data.ts`)**: stale-request cancellation, `invalidationListeners`, `useRealtime("belay", ...)`, reconnect auto-refresh, and `useBelayAttentionSummary` (backing `app.tsx`'s `experimental_useBadge` with `{ count, tone, label }`: `"critical"` for `TRIPPED` breaker, open blocking/P0 findings, `gate_failed`, or `protected_violation`; `"warning"` for open branch debt, `FAIL` scenarios, or missing required sign-off). `useBelayAttentionCount` remains exported as a thin wrapper.
- **Nav Panel (`belay`) — 3-Space Workbench (`components/workbench/BelayWorkbenchPage.tsx`)**:
  - `任务总览` (`SessionCockpitView.tsx`): desktop left rail / mobile `<Select>` filter (`all | active | paused | completed | abandoned`), header CircuitBreaker badge + UI-only reset, `AuditStatusBanner`, `ScenariosAndDebtPanel`, and tabbed evidence (`门禁` | `盲审` | `提交` | `事件`).
  - `技能体检` (`components/skills/SkillsAuditView.tsx`): `agentskills.io` L1–L3 discovery (`belay.skills.list`) and bounded-concurrency security audit (`belay.skills.audit`) with `all | warn | error` filter and collapsible finding evidence.
  - `配置` (`components/settings/BelaySettingsSection.tsx`): embedded policy & seat profile editors.
- **Fixed Thread Tab (`belay-run`)**: 360px sidebar (`SessionThreadTab.tsx`) with `本线程` / `项目全部` toggle, `完整视图 ↗`, `AuditStatusBanner`, `ScenariosAndDebtPanel`, and `EvidenceSections scope="all"`.
- **Composer Cascading Picker (`components/composer/`)**: `⌘⇧B` shortcut, plus-menu entry, search + `全部 / 校验配方 / 原子技能` pills, direct row insert, and trailing preview drawer (recipe steps or lazy `skills.audit`).
- **Settings Section (`belay-settings`)**: standalone BB Settings door rendering `BelaySettingsSection` directly inside BB's outer section heading (no nested `<SettingsSection>`) with scope selector and link to `belay/skills`.
