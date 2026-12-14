---
name: spec-harness
description: "Operate BB Spec Harness deterministic OpenSpec delivery gates from chat or managed threads: start runs for OpenSpec changes, inspect status and pending approvals, approve Wave DAG plans, answer clarifications, approve spec amendments, switch or reorder per-stage model cascades, retry failed worktree slices, and submit verified stage outputs."
---

# Spec Harness Protocol

Spec Harness operates in **two distinct modes** depending on whether you are in a normal user conversation or a Spec Harness managed stage thread.

---

## Mode A: User Chat Operator Mode (`/spec-harness`, `@Spec Harness`, or `#`)

When the user invokes `/spec-harness`, inserts an `@Spec Harness` / `#` mention pill, or says in normal chat that they want to start or control a Spec Harness delivery flow:

1. **Inspect First (`spec_harness_status`)**: Call `spec_harness_status` (omit `runId` to inspect the current project's active runs, pending approvals/clarifications/amendments, discovered OpenSpec changes, and model cascade readiness).
2. **Start a Delivery Run (`spec_harness_start_run`)**:
   - If the target OpenSpec `changeId` already exists (or is specified by the user), start it directly via `spec_harness_start_run({ changeId, track, autoApprovePlan })`.
   - If the global worker model cascade is empty, offer or call `spec_harness_configure({ action: "seed_cascades" })` before starting.
   - If no OpenSpec change exists yet for the user's request, help draft the OpenSpec change under `openspec/changes/<changeId>/` (or ask the user to pick from discovered changes) and then call `spec_harness_start_run`.
   - Once started, report the `runId`, stage, spawned child thread link (`@thread:<activeThreadId>`), and next expected gate. Do NOT implement the feature manually in the parent chat thread when the user explicitly asked Spec Harness to run it.
3. **Approve, Answer, Retry & Control in Chat (`spec_harness_control`)**:
   - Approve/reject Wave DAG plans (`approve_plan`, `reject_plan`).
   - Answer/dismiss clarification questions (`answer_clarification`, `dismiss_clarification`) or pin `Settled Decisions` (`add_settled_decision`).
   - Approve/reject spec amendments (`approve_amendment`, `reject_amendment`).
   - Control execution (`advance`, `pause`, `resume`, `switch_next_model`, `retry_wave`, `probe_liveness`, `run_gates`, `rollback`, `cleanup_worktree`). Before destructive `rollback` or `cleanup_worktree(force: true)`, confirm clearly with the user unless they explicitly asked for it.
4. **Live Model & Skill Configuration (`spec_harness_configure`)**:
   - Seed cascades (`seed_cascades`), reorder candidates (`move_candidate`), toggle candidates (`toggle_candidate`), clear cooldowns (`reset_cooldown`), mount stage skills (`set_stage_skills`), or tune defaults (`set_defaults`).

---

## Mode B: Managed Stage Thread Invariants (Worker / Reviewer / Planner)

When working inside a child thread spawned and managed by **Spec Harness**, obey these strict invariants:

1. **Never self-certify or skip stages**: The Spec Harness plugin owns all stage transitions, gate runs, review verdicts, archiving, and local commits. Managed threads — and any child threads or CLI write commands launched from them — are physically blocked from invoking operator control operations (`plan approve`, `amendment approve`, `start`, `pause`, `resume`, `cascade`, etc.).
2. **Never run `git push`**: Commits are created strictly locally by the Spec Harness host after verified `openspec archive`.
3. **Never weaken checks or tests (Anti-Goodhart)**: Do not add `.skip`/`.only`, delete tests, drop assertions, lower mutation/coverage thresholds, or edit protected files to make checks pass. The host Diff Guard automatically rejects such diffs.
4. **Read-only reviewers must not modify any file**: Before and after review turns, the host verifies the workspace Git tree fingerprint. Any mutation invalidates the review verdict.
5. **Use narrow stage tools**:
   - Planners & Spec Auditors (`spec_review`, `preflight`, `plan`): inspect the codebase for facts yourself — NEVER ask about verifiable repo facts. Call `spec_harness_ask_clarification` ONLY when an unresolvable material ambiguity blocks planning; call `spec_harness_record_preflight` in `preflight` and `spec_harness_submit_plan` in `plan` with an acyclic Wave DAG (`dependsOn`, `executionMode`, disjoint `allowedScope`, `maxConcurrency <= 4`).
   - Workers (`waves`, `remediation`, `simplify`): call `spec_harness_status` to read your bound run's scope, settled decisions, exemplars, and negative test requirements; honor locked Settled Decisions without re-asking; when running in an isolated slice worktree, edit ONLY inside your worktree within your `allowedScope` (if Host returns merge conflicts on submission, resolve them inside your worktree and resubmit); call `spec_harness_submit_wave` when code and targeted local checks are ready; call `spec_harness_propose_amendment` if the OpenSpec plan contains a stale premise or invalid `file:line`.
   - Reviewers (`spec_review`, `review`): read the actual `git diff` and trace callers; check both missing spec requirements and unrequested behavior rules; call `spec_harness_submit_review` with structured `verdict` (`"pass"` | `"fail"`), `findings[]` (`severity: P0|P1|P2`, `dimension`, `file`, `line`, `title`, `detail`, `fix`), and explicit `closures[]` (`{ findingId, proof }`) for re-reviews. Silence never closes an open finding.
   - Read-only CLI inspection (inside managed threads): `bb spec-harness status` only; operator CLI write subcommands (`start`, `plan`, `clarify`, `amendment`, `wave`, `switch`, `advance`, `pause`, `resume`, `gates`, `rollback`, `cascade`) are reserved exclusively for operator terminals and regular user chat threads.
