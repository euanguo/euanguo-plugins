---
name: spec-harness
description: "Operate BB Spec Harness deterministic OpenSpec delivery gates from user chat: external OpenSpec CRUD, run start/control, approvals, cascades/gates/holdouts/settings."
---

# Spec Harness Protocol (User Chat Operator Mode)

> For regular user chat threads only. Managed stage threads use `buildManagedThreadInstructions` + their Built-In Stage Playbook instead.

## 1. CLI-first + Universal Fallback
- Prefer `bb spec-harness <cmd> --json` (`--help`; `call help` / `call <action> --params <json>` reaches all actions).
- Shell-less/multi-line JSON: `spec_harness_call({ action, params, detail? })` (61 actions + `help`/`schema`; default `concise`, 16 KiB cap).

## 2. Semantic Routing: Direct vs Spec Harness
After reading codebase context, decide semantically (no rigid file-count/keyword rules):
- **Direct (main thread)**: clear, self-contained, edit + verify in one pass (tests/typecheck/lint) — do not create OpenSpec or start Harness.
- **Spec Harness**: multi-module Wave DAG, isolation, blind review, unattended delivery, or explicit request. Choose `entryMode: "auto"` or explicit `lite` / `standard` / `strict`.

## 3. External-First OpenSpec (Zero Repo Intrusion)
Default `specStorageMode: "external"` stores plans under BB host data (`<hostDataDir>/spec-harness/specs/<projectSlug>/openspec/` or configured base); in-repo `openspec/` stays supported.
- NEVER create `openspec/` in a clean target repo unless `repo` storage was explicitly requested.
- Use `spec.create`/`spec.update` (or `spec create <changeId>`) so Host writes to the resolved directory.

## 4. Tracks, Boundaries & Defaults
- **`auto` (recommended)**: lead synthesizes bounded `ephemeralProfile` (`difficultyTier`: `trivial_direct|focused|multi_module|high_risk_arch`, grounded `difficultySignals[]`, `rationale`, `profileOverrides`) + shape-based `workerTier` (`standard|strong`).
- **Host boundaries**: numeric bounds + explicit `strict` anti-downgrade + 5 physical redlines (no `git push`; `expectedBranch`/Tier-1 `protectedGlobs`; `in_place` `sibling-scope-overlap`; read-only reviewer tree fingerprint; honest 0-gate + budget/round/P0-waiver Fail-Closed); E3 is advisory only.
- **Review/isolation**: `standard`/`lite` default single strong-model read-only review; `strict` defaults two-seat blind review; `worktree` recommended on `strict`.
- **Scope**: default `flexible` + `audit_warn` allows non-protected cross-layer edits, recommending `outOfScopeJustifications`; only `strict_block`/`strict` hard-blocks.
- Explicit `standard` supports `waves[] + skipPlan: true`; explicit `strict` forbids `skipPlan`/`initialPlanDraft`; compact parent chat near ~60% context (or `handoffCliffWarning` at >= 5 spawns).

## 5. Three Touchpoints & Parent Lead Autonomy
1. **Touchpoint 1 — Requirement Alignment**: clarify freely read-only BEFORE `run.start`; if self-contained, edit/verify directly in chat. Never launch workers while requirements are open.
2. **Touchpoint 2 — Business Delivery Blueprint**: write external OpenSpec (`spec.create`), pin `settledDecisions[]`, present a concise business blueprint by default (**交付物 / 不做项 / 验证条件**), folding internal DAG/isolation/tiering unless needed.
   - **Path A (repo grounded; `auto`/explicit `standard`, forbidden on explicit `strict`/`lite`)**: `run.start({ changeId, entryMode: "auto", ephemeralProfile, waves, preflight, settledDecisions, initialPlanDraft: true })` → `plan:draft` → tweak via `plan.update_draft` → `plan.approve` (or `skipPlan: true` if exact blueprint already approved).
   - **Path B (broad/unfamiliar repo or explicit `strict`)**: `run.start({ changeId, entryMode: "auto", settledDecisions })` (or `track: "strict"`) spawns read-only `plan`; pre-audit with `plan.reject` up to 2 rounds on major flaws (beyond that craft `waves[]`), then present Touchpoint 2 blueprint.
3. **Execution & Touchpoint 3**: after approval stay quiet (heartbeat `0`; `advisory` only on real risk signals) and honor `parentLeadAutonomy`:
   - `autonomous` (default): answer settled clarifications, approve mechanical/scope-alignment amendments, arbitrate P1 disputes, run safe first-line recovery (`wave.replan_slice`/`run.switch_model`/`wave.expand_scope`/`run.resume`). Escalate only P0 waivers, material requirement/contract amendments, new business decisions, or repeated/budget/destructive blockers.
   - `conservative`: resolve settled clarifications/P1 arbitrations, but when blocked STOP and wait for user decision — no mutating recovery (`wave.replan_slice`/`run.resume`/`run.update_options`/`run.switch_model`/`wave.expand_scope`); ALWAYS escalate ALL Spec Amendments to the user.
   - **Finale**: when `oversight.approve_delivery` returns `status: "completed"` (No Self-Echo suppresses duplicate completion echo) or a `completed` notice arrives, deliver a **Touchpoint 3 User Effect Inspection Report**: delivered capabilities, exact commands/UI steps to inspect live effect, gate/review summary, local `commitSha` (never pushed).

## 6. Operator Flow & Startup Health
1. **Inspect first**: `bb spec-harness status --json` or `spec_harness_call({ action: "status" })` (runs, approvals, spec root, cascades, cooldowns).
2. **Create external spec** via `spec.create`; if worker cascade is empty, offer/call `cascade.seed`.
3. **Health hints**: `run.preflight_health_warning` (key cascades empty/cooling) and `project.gates_unconfigured_hint` (0 gates) — use `project detect-gates`, `cascade upsert`/`run.switch_model`, or `doctor`.
4. **Start**: `bb spec-harness start <changeId> --entry-mode auto [--initial-plan-draft | --skip-plan] [--waves-stdin] [--profile-stdin] [--settled-decisions-stdin] --json` or `run.start`. Report `runId`, spec path, `@thread:<activeThreadId>`, next gate; after Touchpoint 2 never edit code in the parent thread.

## 7. Common Controls (`help` lists all 61 actions)
- **Plan**: `plan.update_draft` (in-place, no planner spawn), `plan.approve` (optional `waves[]`/`ephemeralProfile`), `plan.reject`.
- **Clarify/Decisions**: `clarify.answer`, `clarify.dismiss`, `decision.add`.
- **Amendments**: `amendment.approve` (optional `applyScopeAdditions[]`/`targetWaveKey`), `amendment.reject`, `wave.expand_scope`.
- **Findings/Arbitration**: `finding.uphold`, `finding.waive` (P0 intercepted to human confirmation under `p0WaiverPolicy: "human_ui_only"`), `finding.approve_p0_waiver`, `finding.reject_p0_waiver`, `finding.reopen`.
- **Oversight**: `oversight.add_focus|approve_milestone|approve_delivery|request_remediation`. Before delivery sign-off, triage residual open P2 findings via `oversight.approve_delivery` `p2Dispositions` (`waive`/`defer` + reason) or `deferAllOpenP2Reason` (CLI `--defer-open-p2 <reason>`), or call `request_remediation` for real architectural defects.
- **Wave/Run**: `wave.replan_slice` (prefer over blind `wave.retry` after failure/2-strike; root-cause `diagnosis`, revise brief/scope/`workerTier` or split 2–3 waves with `dependsOn` rewiring), `run.advance|pause|resume|update_options|switch_model|run_gates|probe_liveness|preview`, `wave.retry|cleanup`, `run.rollback|delete`.
- **Config**: `cascade.*`, `settings.*`, `project.info|update|detect_gates`, `skills.list|set`, `holdout.*` (`help` lists variants).

## 8. Hard Redlines
1. **P0 waivers require explicit human confirmation** (default `human_ui_only`; AI threads cannot waive P0 directly).
2. **Budget/round ceilings are Fail-Closed**: escalate to the user; never self-raise `maxReviewRounds`/`maxDurationMin`/`maxTokens` via `run.update_options`.
3. **Destructive operations require user confirmation** (`run.rollback`, `run.delete`, `wave.cleanup(force: true)`).
4. **Never edit code in the main thread to bypass the pipeline** after Touchpoint 2, and never bypass Host gates/check-ledger/0-gate honesty.
