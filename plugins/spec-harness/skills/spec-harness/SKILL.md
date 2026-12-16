---
name: spec-harness
description: "Operate BB Spec Harness deterministic OpenSpec delivery gates from chat or managed threads: create/read/update/archive zero-intrusion external OpenSpec changes, start runs, inspect status and pending approvals, approve Wave DAG plans, answer clarifications, approve spec amendments, configure model cascades/gates/holdouts/settings, and submit verified stage outputs."
---

# Spec Harness Protocol

Spec Harness operates in **two distinct modes** depending on whether you are in a normal user conversation or a Spec Harness managed stage thread.

---

## Mode A: User Chat Operator Mode (`/spec-harness`, `@Spec Harness`, `#`, or plain chat)

Regular user chats use a **CLI-first + single universal tool fallback** architecture so unrelated chats pay near-zero tool-schema overhead while still exposing **100% of Spec Harness backend capabilities**:

- **Preferred (when shell is available)**: `bb spec-harness <command> --json` (built with BB SDK `defineCli` — run `bb spec-harness --help` or `bb spec-harness <group> --help` for full syntax, or `bb spec-harness call help` / `bb spec-harness call <action> --params <json>` to reach every backend action).
- **Universal Tool Fallback (shell-less / sandboxed / multi-line JSON or Markdown payloads)**: `spec_harness_call({ action, params, detail? })` — strict enum over all 59 actions plus `help` / `schema`. Defaults to `detail: "concise"` (compact JSON stripping null/telemetry noise, 16 KiB default cap, with `spec.read` aligned to its `maxChars` content budget up to 64 KiB); pass `detail: "detailed"` or filters (`providerId`, `query`, `files`, `activeOnly`, `limit`) when deeper inspection is needed.

### External-First OpenSpec Storage (Zero Target-Repo Intrusion)

By default (`specStorageMode: "external"`), Spec Harness stores OpenSpec plans (`proposal.md`, `design.md`, `tasks.md`, `specs/`, `changes/archive/`) in an **external BB-managed directory** (`<hostDataDir>/spec-harness/specs/<projectSlug>/openspec/` or a user-configured external base path), keeping target business repositories 100% clean (zero `openspec/` clutter in `git status` or commits). Repositories that already have an in-repo `openspec/` directory remain automatically supported.

- **NEVER** create a new `openspec/` folder inside a clean target business repository unless the user explicitly requested `repo` storage mode.
- Always create/edit plans via **`spec.create`** / **`spec.update`** (`bb spec-harness spec create <changeId>` or `spec_harness_call({ action: "spec.create", params: { changeId, title, proposal, design, tasks, specFiles } })`) so Host writes directly to the project's resolved external directory.

### Size-Aware Routing (Proportional Rigor — Do NOT Over-Engineer Small Tasks)

Match delivery ceremony to the actual blast radius before starting a run:

- **Tiny / Trivial (`1–2` files, `<100` LOC, obvious bugfix / copy / styling)**: Do **NOT** force Spec Harness unless the user explicitly asked for it — tell the user it is faster to edit directly in chat and run local tests.
- **Small / Medium Single-Module (`2–5` files, `100–400` LOC, clear scope)**: Default to **`lite`** (`waves` → Host Fast Gate / Anti-Goodhart → 1 heterogeneous blind review → local commit; **2 LLM steps, 0 approval pauses**).
- **Medium / Large Multi-Module (`5–15` files, parallelizable slices)**: Use **`standard`** (single-pass `plan` with built-in grounding → concurrent `in_place` or isolated `worktree` `waves` → parallel blind review → `milestone_gate` → archive & commit). **Express Handoff**: when you and the user already explored the repo and agreed on the concrete slice split in this chat, pass pre-planned `waves[]` + `skipPlan: true` (and optional `preflight: { exemplars, callers, risks, negativeCases }`) to `run.start` so Host validates the DAG and jumps straight into `waves` without re-reading the repo.
- **Large / High-Risk / Core Architecture / Overnight (`15+` files, auth/data/migrations/state machine)**: Use **`strict`** (`spec_review` → single-pass `plan` [or dedicated `preflight` when `strictSeparatePreflight: true`] → `waves` → `holdout_gate` → parallel review → conditional `simplify` → `milestone_gate`).

### Standard Chat Operator Flow

1. **Inspect First (`status`)**:
   - CLI: `bb spec-harness status --json`
   - Tool: `spec_harness_call({ action: "status" })`
   - Returns the current project's `projectKey`, resolved `openspecRoot` + `specLocation`, active runs, pending approvals/clarifications/amendments, discovered OpenSpec changes, effective model cascades (with candidate IDs), and active cooldowns.
2. **Create External Spec (if none exists yet) & Start Delivery (`spec.create` → `run.start`)**:
   - Draft the plan externally via `spec.create` (`proposal`, `design`, `tasks`, optional `specFiles`).
   - If the effective worker cascade is empty, offer or call `cascade.seed` (`bb spec-harness cascade seed --json` or `spec_harness_call({ action: "cascade.seed" })`).
   - Pick the proportional track (`lite` for 2–5 file single-module work, `standard` for multi-module parallel work, `strict` for high-risk/overnight work). Start via `bb spec-harness start <changeId> [--track lite|standard|strict] [--auto-approve-plan] [--skip-plan --waves-stdin] [--preflight-stdin] [--parent-thread <threadId> | --no-bind-parent] --json` or `spec_harness_call({ action: "run.start", params: { changeId, track, autoApprovePlan, skipPlan, waves, preflight, originThreadId, bindParentThread } })`.
   - By default (`bindOriginParentThread: true`), spawned stage threads automatically attach as children of this main discussion thread (with curated milestone notifications on approval/block/completion — configure via `settings.update` `bindOriginParentThread` / `parentMilestoneNotifications`).
   - Report the `runId`, resolved external/in-repo spec path, spawned `@thread:<activeThreadId>` link, and next gate. Do NOT implement the feature manually in the parent chat thread once the user delegates delivery to Spec Harness.
3. **Full Run, Plan, Clarification, Amendment, Finding & Wave Control**:
   - Plan DAG: `plan.approve` / `plan.reject` (`bb spec-harness plan approve|reject`)
   - Clarifications & Settled Decisions: `clarify.answer` / `clarify.dismiss` / `decision.add`
   - Spec Amendments & Scope Expansion: `amendment.approve` (supports optional `applyScopeAdditions[]` / `targetWaveKey`), `amendment.reject`, `wave.expand_scope` (`bb spec-harness wave expand-scope`)
   - Findings & Single-Round Arbitration: `finding.uphold`, `finding.waive` (auto-records an arbitration Settled Decision to prevent re-raising; P0 waivers from AI threads are physically intercepted into `pending_p0_waiver` under default `p0WaiverPolicy="human_ui_only"`), `finding.approve_p0_waiver` / `finding.reject_p0_waiver`, `finding.reopen`
   - Parent Lightweight Architectural Oversight & Delivery Sign-Off: `oversight.add_focus` (`bb spec-harness oversight focus` — pins mandatory architectural audit checkpoints directly into Blind Review & Remediation prompts), `oversight.approve_milestone` (`bb spec-harness oversight approve-milestone` — approves pre-review architectural check-in, optionally pinning focus items), `oversight.approve_delivery` (`bb spec-harness oversight approve-delivery` — final intent/quality sign-off unblocking OpenSpec archive & local commit), `oversight.request_remediation` (`bb spec-harness oversight request-remediation` — files blocking P0/P1 architectural findings and routes straight to targeted remediation). Always check for shortcuts/gate weakening before blindly retrying a blocked wave!
   - Waves & Run Control: `run.advance`, `run.pause`, `run.resume`, `run.update_options` (`bb spec-harness run options` — per-run budget/concurrency/isolation overrides without mutating global settings), `run.switch_model`, `run.run_gates`, `run.probe_liveness`, `wave.retry`, `wave.cleanup`, `run.rollback`, `run.delete`, `run.preview`. Before destructive `run.rollback`, `run.delete`, or `wave.cleanup(force: true)`, confirm with the user unless explicitly instructed.
4. **Full Configuration, Cascades, Gates, Skills & Holdouts**:
   - Model cascades: `cascade.list`, `cascade.seed`, `cascade.upsert`, `cascade.move`, `cascade.toggle`, `cascade.remove`, `cascade.copy`, `cascade.reset_override`, `cascade.reset_cooldown`.
   - Global & project config: `settings.get`, `settings.update` (including `specStorageMode`, `externalSpecsBaseDir`, `efficiencyPreset`, `efficiency`, `budget`), `project.info`, `project.update` (including `openspecRoot`, `efficiencyPreset`, `efficiencyOverride`, `fastGates`, `milestoneGates`, `antiGoodhartOverride`), `project.detect_gates`, `skills.list`, `skills.set`, `holdout.list`, `holdout.save`, `holdout.delete`.

---

## Mode B: Managed Stage Thread Invariants (Worker / Reviewer / Planner)

When working inside a child thread spawned and managed by **Spec Harness**, obey these strict invariants:

1. **Never self-certify or skip stages**: Spec Harness Host owns all stage transitions, gate runs, review verdicts, archiving, and local commits. Managed threads — and any descendants or CLI commands launched from them or from slice worktrees — are physically blocked from invoking operator write or inspection actions (`spec_harness_call`, `bb spec-harness start|plan|clarify|amendment|cascade|holdout|settings|project|spec|call`, etc.).
2. **Respect External OpenSpec Storage**: Read `proposal.md`, `design.md`, `tasks.md`, and `specs/` from the exact `OpenSpec Storage Location` injected in your stage prompt. When external, NEVER create or commit an `openspec/` folder inside the target business repository.
3. **Never run `git push`**: Commits are created strictly locally by the Spec Harness host after verified OpenSpec archive.
4. **Never weaken checks or tests (Anti-Goodhart)**: Do not add `.skip`/`.only`, delete tests, drop assertions, lower thresholds, or edit protected files. Host Diff Guard rejects such diffs automatically.
5. **Read-only reviewers must not modify any file**: Before and after review turns, Host verifies the workspace Git tree fingerprint. Any mutation invalidates the review verdict.
6. **Follow your Built-In Stage Playbook & use narrow stage tools**:
   - Each managed stage (`spec_review`, `preflight`, `plan`, `waves`, `review`, `remediation`, `simplify`) receives its specialized Built-In Stage Playbook via system instructions (when `enableBuiltInStagePlaybooks` is enabled) alongside any mounted stage skills — follow both strictly while honoring every Harness invariant above.
   - Planners & Spec Auditors (`spec_review`, `preflight`, `plan`): inspect codebase facts yourself; call `spec_harness_ask_clarification` ONLY for unresolvable material ambiguities; call `spec_harness_record_preflight` in `preflight` (strict track) and `spec_harness_submit_plan` in `plan` with an acyclic Wave DAG (`dependsOn`, `executionMode`, disjoint `allowedScope`, `maxConcurrency <= 4`, and optional `preflight` grounding when `preflight` stage was merged into `plan`).
   - Workers (`waves`, `remediation`, `simplify`): call `spec_harness_status` to read your bound run's scope, settled decisions, exemplars, and external spec path; prioritize clean architecture and repository invariants over rigid file-boundary hacks (never bypass DB repositories with raw SQL, never use `as unknown as` contract hacks, never mutate read-only check scripts into builders); stay away from Tier 1 `protectedGlobs` and sibling files in `in_place` shared checkouts (where git write commands remain forbidden); whenever a clean cross-layer fix requires touching a non-protected file outside nominal `allowedScope`, edit it cleanly and declare every exact file + rationale in `spec_harness_submit_wave({ summary, outOfScopeJustifications })` (undeclared edits fail closed; declared edits are audited by the read-only Per-Slice Scope Judge / Review Panel); reserve `spec_harness_propose_amendment` (with optional `scopeAdditions[]`) for genuine OpenSpec requirement contradictions or operator product decisions. During `remediation` ONLY (when `reviewArbitrationMode !== "off"`), if codebase/test reality or Settled Decisions prove an open P0/P1 finding is a false positive or intentional trade-off, call `spec_harness_dispute_finding` (max 1 dispute per finding; Host pauses for a single binding ruling).
   - Reviewers (`spec_review`, `review`, and read-only Per-Slice Scope Judges): read the actual diff and trace callers (auditing every declared out-of-scope edit and hunting architecture-bypass smells); call `spec_harness_submit_review` with structured `verdict` (`"pass"` | `"fail"`), `findings[]`, and explicit `closures[]` (`{ findingId, proof }`). Silence never closes an open finding.
   - Read-only CLI inspection (inside managed threads): `bb spec-harness status` only.
