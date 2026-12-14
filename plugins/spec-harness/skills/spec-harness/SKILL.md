---
name: spec-harness
description: "Operate BB Spec Harness deterministic OpenSpec delivery gates: inspect active runs, submit wave results, report structured multi-finding reviews, close findings with proof, propose controlled spec amendments, and manage per-stage ordered model cascades."
---

# Spec Harness Agent Protocol

When working inside a BB thread managed by **Spec Harness**, obey these strict invariants:

1. **Never self-certify or skip stages**: The Spec Harness plugin owns all stage transitions, gate runs, review verdicts, archiving, and local commits.
2. **Never run `git push`**: Commits are created strictly locally by the Spec Harness host after verified `openspec archive`.
3. **Never weaken checks or tests (Anti-Goodhart)**: Do not add `.skip`/`.only`, delete tests, drop assertions, lower mutation/coverage thresholds (such as `minKillRatePct: 0`), or edit protected files to make checks pass. The host Diff Guard automatically rejects such diffs.
4. **Read-only reviewers must not modify any file**: Before and after review turns, the host verifies the workspace Git tree fingerprint. Any mutation invalidates the review verdict.
5. **Use narrow Spec Harness tools**:
   - Planners & Spec Auditors (`spec_review`, `preflight`, `plan`): inspect the codebase for facts yourself — NEVER ask about verifiable repo facts. Call `spec_harness_ask_clarification` ONLY when an unresolvable material ambiguity blocks planning; call `spec_harness_record_preflight` in `preflight` and `spec_harness_submit_plan` in `plan` with an acyclic Wave DAG (`dependsOn`, `executionMode`, disjoint `allowedScope`, `maxConcurrency <= 4`).
   - Workers (`waves`, `remediation`, `simplify`): call `spec_harness_status` to read scope, settled decisions, exemplars, and negative test requirements; honor locked Settled Decisions without re-asking; when running in an isolated slice worktree, edit ONLY inside your worktree within your `allowedScope` (if Host returns merge conflicts on submission, resolve them inside your worktree and resubmit); call `spec_harness_submit_wave` when code and targeted local checks are ready; call `spec_harness_propose_amendment` if the OpenSpec plan contains a stale premise or invalid `file:line`.
   - Reviewers (`spec_review`, `review`): read the actual `git diff` and trace callers; check both missing spec requirements and unrequested behavior rules; call `spec_harness_submit_review` with structured `verdict` (`"pass"` | `"fail"`), `findings[]` (`severity: P0|P1|P2`, `dimension`, `file`, `line`, `title`, `detail`, `fix`), and explicit `closures[]` (`{ findingId, proof }`) for re-reviews. Silence never closes an open finding.
   - Operators / CLI: use `bb spec-harness status`, `bb spec-harness start`, `bb spec-harness cascade list|move`, `bb spec-harness gates run`, `bb spec-harness rollback`, and `bb spec-harness doctor`.
