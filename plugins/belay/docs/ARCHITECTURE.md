# Belay BB Plugin Architecture

This document is the source of truth for `plugins/belay/`'s layer boundaries, RPC surface, agent tools, storage schema, and UI architecture.

## 1. Layer Boundaries (`scripts/check-boundaries.mjs` & `scripts/check-structure.mjs`)

- `belay-core/`: Pure mirrored domain schemas, kernel reducers, SQLite ledger store contract, and services. Zero `node:*`, `@get-bb/*`, `react`, or outer layers.
- `belay-host/`: Non-native host physics (git inspection, fingerprints, detached jobs, snapshot/worktree lifecycle, skill discovery & audit). Zero `@ast-grep/*`, SQLite drivers, `@get-bb/*`, or UI imports.
- `lib/`: Pure shared contracts (`rpc-contracts.ts`, `bb-domain.ts`, `bb-policy.ts`, `belay-recipes.ts`, `host-schemas.ts`, `icon-names.ts`).
- `host/` & `host.ts`: Machine-side host adapter bridging Anti-Goodhart checks to the external `belay` CLI and merging plugin-bundled atomic skills (`host/bundled-skills.ts`, `source: "builtin"`, overridden by repo/global/lockfile bundles of the same name).
- `server/` & `server.ts`: BB server runtime wiring Belay services into BB SQLite, `belay.*` RPC handlers, 4+1 ACI agent tools, CLI commands, and the `@belay` mention provider. Wave E1b adds `server/bb-sqlite-migrations.ts` (frozen v1 + append-only v2 + local migration runner), `server/review-seat-policy.ts` (unified seat floor/anti-downgrade resolver), `server/runtime-breaker.ts` (non-bypassable interactive `CircuitBreaker` guard), and timer-cleaned review watchdogs in `server/runtime-review.ts`.
- `hooks/`, `components/`, `app.tsx`: Pure React UI consuming `BELAY_ACTIONS` / `toBelayRpcMethodName` and `@bb-ui/*` primitives only (zero raw `<button>`/`<input>`/`<select>`/`<textarea>`, zero `node:*`, zero server/host imports).
- Every hand-written `.ts`/`.tsx` file stays `<= 500` lines.

## 2. Storage & Metadata Schema (`server/bb-sqlite-migrations.ts`, `server/bb-sqlite-adapter.ts`)

Uses BB's managed SQLite database via the thin `SqlDatabaseLike` adapter (`BELAY_BB_MIGRATIONS`):

- **Frozen v1 snapshot** (`BELAY_BB_V1_FROZEN_STATEMENTS`): verbatim historical BB migration baseline (never derived from the mirrored `belay-core` schema) so BB SDK's index-based statement hashing remains append-only.
- **Append-only v2** (`BELAY_BB_V2_STATEMENTS`): canonical `tree_content_digest` columns on receipts/gate ledgers/review rounds, `min_blocking_severity` on review rounds, `vendor_family` on seats, fresh-content gate index, and `belay_loop_state` rebuild with composite `PRIMARY KEY(session_id, scope)` for `'loop'` / `'interactive'` breaker isolation.
- **Wave E2a append-only v3** (`BELAY_BB_V3_E2A_STATEMENTS`): adds `intent` on review rounds; `lens`, `guidance_trust`, `instructions_digest`, `skill_names_json` on review seats; `raised_by_lenses_json`, `corroborated_count` on findings. Mirrored `HostPort.readBoundedTextFile` is wired end-to-end through `lib/host-schemas.ts`, `lib/host-contract.ts`, `host.ts` (`belay-host/support/read-bounded.ts`), and `server/bb-adapters.ts`. Review seat specs and agent tools accept lens/guidance/skill fields while `vendorFamily`/`guidanceTrust` remain server-derived and structurally rejected from agent input; `review.start` resolves `diffBaseRef` through `inspectWorkspace` to an exact commit SHA and fails closed with `INVALID_DIFF_BASE_REF`; round/seat/finding serializers and ACI projections expose `intent`, `lens`, `trust`, `corrob`, and `lenses`.
- **Unified migration runner** (`applyBelayMigrationsToLocalDb`): `options.db` and production storage share the same ordered statements; `_belay_local_migrations(idx, sha256, applied_at)` skips applied indices, verifies historical hashes, and keeps repeated startup idempotent. Runtime also enables `PRAGMA recursive_triggers = ON` best-effort.
- Mirrored core tables: sessions, acceptance scenarios, receipts, branch debt, gate ledgers, review rounds, seats (`nonceHash` only), findings, commits, worktrees, loop breaker state, repo leases, and events.
- BB metadata tables:
  - `belay_bb_session_meta`: `session_id`, `project_id`, `host_id`, `environment_id`, `origin_thread_id`, `playbook_id`, `signoff_json`, `updated_at`.
  - `belay_bb_kv`: global/project monotonic policy (`policy:global`, `policy:project:<id>`) and blind-review seat profiles (`profile.ids`, `profile:<id>`).
  - `belay_bb_finding_waivers`: UI-only finding waivers with `waived_severity` so later severity escalation automatically revokes stale waivers.

## 3. RPC Contract & High-Authority Locks (`lib/rpc-contracts.ts`)

All UI RPC methods are namespaced as `belay.<action>`:

- **Read**: `session.list`, `session.status`, `catalog.list`, `skills.list`, `skills.audit`, `recipes.list`, `recipes.get`, `policy.get`, `profile.list`, `gate.detect`.
- **Standard mutations**: `session.init`, `session.finish`, `scenario.add`, `accept.run`, `accept.verify`, `debt.add`, `debt.resolve`, `gate.run`, `gate.cancel`, `review.start`, `review.cancel`, `review.dispute`, `workspace.checkpoint`, `workspace.rollback`, `workspace.worktree_cleanup`.
- **UI-only high-authority (`ui_only_high_authority`)**: `profile.upsert`, `review.waive`, `debt.waive`, `session.approve_signoff`, `loop.reset_breaker`, `policy.update`. Rejected server-side unless `caller.kind === "ui_rpc" && caller.verifiedUiClient` (prevents agents/CLI from tampering with `vendorFamily`, `reasoningLevel`, or `enabled`).
- **BB SDK `experimental_caller` semantics (`server/agent-tools.ts`)**: `ExperimentalPluginRpcCaller` is a discriminated union object — `{ kind: "client" }` covers app UI, CLI, and direct clients, while `{ kind: "plugin", pluginId }` covers plugin-to-plugin `callRpc`. The RPC adapter checks `ctx?.experimental_caller?.kind === "client"`, and structural omission from `server/tool-schemas.ts` and `server/cli-register.ts` remains the primary agent/CLI vs UI isolation boundary.
- **Structured RPC refusals**: Expected `BelayServiceError` domain rejections (excluding unexpected `HOST_ERROR` failures) are mapped to `experimental_PluginRpcRefusal`: `NOT_FOUND` / `NO_SESSION` / `*_NOT_FOUND` → `"not_found"`, authority/policy/scope codes → `"forbidden"`, `INVALID_INPUT` / `VALIDATION_ERROR` → `"invalid"`, and remaining domain rejections (e.g. `SCENARIOS_INCOMPLETE`, `OPEN_BRANCH_DEBT`, `STALE_HEAD`) → `"conflict"`.
- **Audit trail events**: `scenario.add` (`scenario_added`), `accept.run` (`accept_run`), `accept.verify` (`accept_verified`), `workspace.checkpoint` (`workspace_checkpoint`), and `workspace.rollback` (`workspace_rollback`) append ledger events via `stores.ledger.appendEvent`.

Monotonic policy merging (`lib/bb-policy.ts`) enforces that project overlays can only tighten global floors: `.belay/**` and `.git/**` remain immutable floor globs, `requireSignoff` only ratchets to `true`, `minBlockingSeverity` only tightens toward stricter blocking thresholds, `maxDeferredDebtPerBranch` / timeout caps only decrease, `minSeatCount` / `minDistinctVendorFamilies` only increase via `Math.max`, and `producers` preserve global argv-only registrations while allowing project supplement ids.

### Wave E1b hardening invariants
- **Live detail**: `buildSessionDetail` is async, revokes escalated waivers before `await sessions.inspectLiveStatus({ hostId, minBlockingSeverity })`, never overrides `protected_violation` with `open_blocking_findings`, exposes stale scenario/gate and protected-violation audit fields, and reads breaker state across both `loop` and `interactive` scopes (preferring `TRIPPED`).
- **Zero-intrusion producers**: `runRegisteredProducer` accepts strict argv-only `policyProducers` from effective policy; repo `.belay/config.json` stays clean-gated and takes precedence, falling back to policy producers when absent.
- **Runtime CircuitBreaker**: `TRIPPED` in either `interactive` or `loop` scope blocks `workspace.commit` / `worktreeCreate` / `worktreeMerge`, `reviews.start` / `submitSeat` / `submitSeatFromTool`, `gates.run`, and `accept.run`; read-only/safe ops (`checkpoint`, `rollback`, `worktreeCleanup`, `reviews.cancel`, `gates.cancel`, UI-only `loop.reset_breaker`) remain available. Terminal/async observations persist to `scope = "interactive"` with normalized error signatures; UI reset clears both scopes.
- **Seat floor & anti-downgrade**: unified `resolveAndValidateReviewSeats` covers `seats[]` and `profileIds[]`, backfills missing `reasoningLevel` from matched profiles, rejects unknown/lower-ranked levels and unconfigured agent models, enforces `minSeatCount` / `minDistinctVendorFamilies` fail-closed, and resolves `vendorFamily` server-side from profiles only.
- **Watchdog & reminders**: `runtime-review.ts` tracks per-round soft/hard timers (injectable clock/timers, `unref()`ed by default), clears them on submit/cancel/failure/dispose, and hard-fails via DB-guarded `failRoundAndClearNonces` + actor stop + nonce revoke + snapshot cleanup + `review_round_timed_out` event. `thread.idle` routes active/authorized seat threads to seat settlement first; other main threads receive a non-intrusive `{ kind: "attention" }` publish for stale gates, protected violations, or open P0 findings.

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
