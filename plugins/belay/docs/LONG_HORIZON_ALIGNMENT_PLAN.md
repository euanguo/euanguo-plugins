# Belay BB Extension — Long-Horizon Alignment & Thin-Shell Refactor Plan (`plugins/belay/` · Rev 2)

> **Status**: Finalized Rev 2 (all downstream Plan Review findings incorporated — ready for Wave L4 after upstream Waves L1–L3)  
> **Single Source of Truth**: Upstream `@euanguo/belay` (`docs/LONG_HORIZON_ARCHITECTURE_PLAN.md` Rev 2).  
> **Core Principle**: `plugins/belay/` is strictly a **thin BB host/UI extension** — it MUST NOT re-implement or extend core verification/lifecycle/breaker logic. Wave L4 achieves **net code subtraction** inside `plugins/belay/server/` by delegating duplicated breaker and watchdog internals back to mirrored `@euanguo/belay` core services.

---

## 1. Ownership Boundary After Re-Alignment (Net Subtraction)

| Subsystem | Upstream `@euanguo/belay` (Core SSOT) | `plugins/belay/` (Thin BB Extension) |
| --- | --- | --- |
| **Multi-Wave Session & Contract** | `wave_base_sha` (advanced on `commit` & `worktreeMerge`), `commitGateTier`, `finishGateTier`, `requireAcceptanceScenarios`, Refined Option 2A `worktreeTreeSha` + `submoduleDigest`, SQL-sorted `listFindings` / `listUnresolvedFindings`, `stale_tree_closure` | Append-only SQLite v7 migration + full monotonic `applyPolicyConfigOverlay` + Settings UI |
| **Blind Review Context & Diff Scope** | Server-trusted `<ledger_open_findings>` (data-only, `origin_trust`, `file_changed`, per-finding caps), `diffScope: "wave" \| "session"` with rebase fallback, untrusted-instructions warning | Tool/RPC passthrough + Cockpit display |
| **Dual-Mode `CircuitBreaker`** | `kernel/circuit-breaker.ts` (`loop` vs `interactive`, `seenFailedKeys`) + `core/services/breaker-service.ts` (exempting `submitSeat`, filtering validation/state error noise) | **DELETE** duplicated observer & wrapper from `server/runtime-breaker.ts` (~300 lines removed); pass pure policy resolver into core `createBreakerService`; add `seenFailedKeys` to `BelayCircuitBreakerViewSchema` |
| **Async Watchdog, Wakeup & Seat GC** | `ports/adapters.ts` (`NotificationPort`, `TimerPort`, `VerifierPort.tokensSurviveRestart?`, `VerifierPort.archiveSeat?`) + `core/services/lifecycle-service.ts` (`reconcileGate`, `onReviewRoundSettled`, `reconcileRunning`, atomic `notified_at` + transient release) | **DELETE** hand-rolled watchdog & `watchdogHolder` from `server/runtime-review.ts` & `server/runtime.ts`; bind 3 tiny BB ports (`threads.send`, `threads.archive`, `setTimeout`); keep `tokensSurviveRestart = false` so startup fails dead-token rounds immediately + wakes parent |
| **Resume Capsule & Self-Healing ACI** | `DecisionService.buildResume` (`signoffStatus`, `wave_base`, `SOFT_CAP=100/HARD_CAP=250`) + `formatAciError(err, usageHint)` + `getBelayToolActionUsage` | Pass `meta?.signoff ? "approved" : "none"` to `buildResume`; pass `getBelayToolActionUsage` into `formatAciError` |

---

## 2. Downstream Append-Only SQLite v7 Migration (`server/bb-sqlite-migrations.ts`)

- **Hard rule**: `BELAY_BB_V1_FROZEN_STATEMENTS` through `BELAY_BB_V6_E4_STATEMENTS` remain **100% byte-for-byte frozen**.
- Append `BELAY_BB_V7_LONG_HORIZON_STATEMENTS` to `BELAY_BB_MIGRATIONS` (matching upstream v7 constraints verbatim — fixes P2-6):
  1. `ALTER TABLE belay_sessions ADD COLUMN wave_base_sha TEXT`
  2. `UPDATE belay_sessions SET wave_base_sha = base_sha WHERE wave_base_sha IS NULL AND base_sha IS NOT NULL`
  3. `ALTER TABLE belay_gate_ledgers ADD COLUMN notified_at INTEGER`
  4. `CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_fresh_tree ON belay_gate_ledgers(repo_path, tier, tree_content_digest, commands_digest, status)`
  5. `ALTER TABLE belay_review_rounds ADD COLUMN diff_scope TEXT NOT NULL DEFAULT 'wave' CHECK(diff_scope IN ('wave', 'session', 'explicit'))`
  6. `ALTER TABLE belay_review_rounds ADD COLUMN notified_at INTEGER`
- Update the 4 existing migration tail-slice tests (`test/wave-e2a-bb.test.ts`, `test/wave-e2b-bb.test.ts`, `test/wave-e3-bb.test.ts`, `test/wave-e4-bb.test.ts`) to account for v7 appended after v6 while preserving v1–v6 hash immutability checks.

---

## 3. Thin BB Port Bindings & Wiring Order (`server/bb-adapters.ts`, `server/runtime.ts`, `server/runtime-review.ts`)

1. **`NotificationPort` (`createBbNotificationPort`)**:
   - Resolves `originThreadId` from `metaStore.getSessionMeta(event.sessionId)?.originThreadId`.
   - Checks effective policy `notifyParentOnAsyncSettle` (if `false`, returns `{ permanentFailure: true }` so `notified_at` stays claimed without retrying).
   - Verifies `originThreadId` exists and is not an active review seat; sends ONE wakeup via `bb.sdk.threads.send({ threadId: originThreadId, mode: "auto", input: [{ type: "text", text: event.formattedText, mentions: [] }] })`.
   - Distinguishes permanent failure (`isThreadMissing` → `{ permanentFailure: true }`) vs transient IPC error (rethrows so core releases `notified_at` for bounded retry).
   - Always emits UI realtime `notify(event.sessionId)`.
2. **`VerifierPort` additions (`createBbVerifierPort`)**:
   - Sets `tokensSurviveRestart: false` explicitly (P0-1: in-memory `spawnNonces` cannot survive server restarts).
   - Implements `async archiveSeat(actorId: string): Promise<void>` calling `bb.sdk.threads.archive({ threadId: actorId })` (swallowing missing-thread errors cleanly).
   - `runtime-review.ts` cleans `authorizedSeats.delete(actorId)` on **every** terminal seat transition (`submit`, `cancel`, `hardTimeout`, `settleOrFailSeat`) and removes `assertBreakerAllowsMutation` from `submitSeatFromTool` (P0-2!).
3. **`TimerPort`**:
   - Thin 6-line wrapper around `setTimeout(...).unref?.()` / `clearTimeout(...)` injected into `CoreServiceContext.timers` (injectable fake timers in tests).
4. **Acyclic Initialization & Startup Reconciliation (`server/runtime.ts`)**:
   - Construct `breakerService` and `lifecycle = createLifecycleService(...)` **before** wrapping `reviews.start` / `reviews.cancel` (eliminating `watchdogHolder` completely — fixes P2-5).
   - Wire `jobProgress(finished)` and `onWorkerExit` directly to `lifecycle.reconcileGate(...)`.
   - On startup (guarded by `options.reconcileOnStart !== false`), run `void lifecycle.reconcileRunning().catch(...)` — recovering in-flight host gates and immediately failing/cleaning pre-existing dead-token review rounds with `[belay_review]` parent wakeup!

---

## 4. Full Monotonic Policy Overlay, Schema Parity & UI Alignment

1. **Full Monotonic Policy Overlay (`lib/bb-policy.ts`, `server/policy-guards.ts`, `server/bb-sqlite-adapter.ts`) — Fixes P1-6**:
   - Mirror new core fields into `BelayGlobalPolicySchema` & `BelayProjectPolicySchema`:
     - `commitGateTier` & `finishGateTier`: monotonic tightening `none < fast < milestone`.
     - `requireAcceptanceScenarios`: monotonic ratchet `false → true`.
     - `autoArchiveReviewSeats` (`"all" | "clean_only" | "never"`, default `"all"`) & `notifyParentOnAsyncSettle` (`boolean`, default `true`): operational preferences customizable per project.
   - Replace `applyPolicyGatesFallback` with **`applyPolicyConfigOverlay(loaded, policy)`** applying monotonic tightening across ALL fields (`gates`, `minBlockingSeverity`, `commitGateTier`, `finishGateTier`, `requireAcceptanceScenarios`, `maxDisproveRoundsPerFinding`, `allowAutoCloseDisprovedP1`, `autoArchiveReviewSeats`, `notifyParentOnAsyncSettle`).
   - Fix `metaStore.findLatestProjectIdByRepoPath(repoPath)` to also match `belay_worktrees.worktree_path` (so linked worktrees inherit the exact project policy instead of silently falling back to global!).
2. **Strict Schema & Tool Surface (`lib/bb-domain.ts`, `server/tool-schemas.ts`, `server/agent-tool-*.ts`)**:
   - Add `seenFailedKeys: z.array(z.string()).optional()` to `BelayCircuitBreakerViewSchema` (`z.strictObject` — fixes P2-4!).
   - Extend `belay_review(start)` & `review.start` RPC with optional `diffScope: z.enum(["wave", "session"]).optional()`; surface `warnings[]` (incl. `UNTRUSTED_INSTRUCTIONS_NO_P0_P1_CLOSURE`) prominently in ACI output.
   - `belay_verify(gate_run)`: omit forced `waitSec` override so core smart defaults (`fast=25s`, `milestone=10s`) apply; render `async_wakeup: enabled` when returning `running`.
   - `action-handlers-decision.ts#handleSessionResume`: pass `signoffStatus: meta?.signoff ? "approved" : "none"`.
   - All 4+1 tool wrappers pass `getBelayToolActionUsage(tool, action)` into `formatAciError` on validation failures.
3. **UI Surfaces (`@bb-ui/*` only, zero raw HTML controls)**:
   - `SessionCockpitView.tsx` / `AuditStatusBanner`: show `wave_base` short SHA alongside `base_sha` when they differ; display required gate tiers cleanly.
   - `components/settings/PolicyEditor.tsx`: expose `commitGateTier`, `finishGateTier`, `requireAcceptanceScenarios`, `autoArchiveReviewSeats`, and `notifyParentOnAsyncSettle` (soft 1000-line guideline; split only if genuinely helpful for cohesion).
4. **Living Docs & Comprehensive Tests (`test/wave-l4-bb.test.ts`)**:
   - Update `plugins/belay/docs/ARCHITECTURE.md`, `plugins/belay/PLUGIN_OVERVIEW.md`, and `plugins/belay/skills/belay/SKILL.md` (`<= 60` lines).
   - Update `test/wave-e1b-core.test.ts:571` (`NO_PROGRESS_LIMIT` → `REPEATED_ERROR_LIMIT` under interactive mode) and verify `test/belay-server-e2e.test.ts` & `test/wave-e1b-policy-watchdog.test.ts`.
   - Add `test/wave-l4-bb.test.ts` covering: v1→v7 migration + v1–v6 hash immutability; background gate & review single-delivery `[belay_gate]`/`[belay_review]` wakeup + transient IPC release/retry + zero wakeup for sync gates; terminal seat auto-archive + `authorizedSeats` cleanup; restart reconciliation failing dead-token rounds immediately while recovering running host gates; `submitSeatFromTool` succeeding while breaker `TRIPPED`; healthy `fast → review → milestone → commit` zero false breaker trip; uncommitted fix → zero-instruction re-review → P1 closed → guarded commit → `waveBaseSha` advanced; linked worktree policy resolution.
   - Both `cd plugins/belay && npm run check` and root `cd euanguo-plugins && npm run check` must exit `0`.
