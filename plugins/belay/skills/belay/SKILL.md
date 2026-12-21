---
name: belay
description: Deterministic verification & anti-drift harness for BB — acceptance contracts, host-verified gates, blind review, guarded local commits, and branch debt.
metadata:
  sdlcStage: verify,review,release
  invocation: explicit
  strictness: strict
---

# Belay Operator Guide

Verify work against flat `PASS | FAIL | BLOCKED` contracts, host gates, blind review, and branch debt.

## Tools (4 parent + 1 seat)
- `belay_session`: `init | status | list | finish | skills | resume | decision_add | decision_list` — start sessions, resume after `/compact`, record immutable decisions.
- `belay_verify`: `audit | gate_run | gate_status | gate_cancel | scenario_add | scenario_list | accept_run | accept_verify` — scenarios, producers/receipts, `fast | milestone | holdout` gates.
- `belay_review`: `start | status | cancel | findings | dispute` — read-only snapshot blind review and P0-P3 findings.
- `belay_workspace`: `fingerprint | checkpoint | rollback | worktree_* | commit | verify_tree | debt_*` — local-only commits, clean-tree proof, optional `reversibility`.
- `belay_submit_review`: **review seats only** — verdict, findings, closures.

## Common Recipes
1. **Verified delivery**: `belay_session(init)` -> `belay_verify(scenario_add)` -> `accept_run` -> `gate_run(milestone)` -> `belay_review(start)` -> `belay_workspace(commit)` -> `finish`.
2. **TDD bugfix**: `checkpoint` -> failing `scenario_add` -> fix -> `accept_run` -> `gate_run(fast)` -> `commit(reversibility="two_way")`.
3. **Clean-tree proof**: `belay_workspace(verify_tree, expectedTreeSha=<HEAD^{tree}>)`; add `expectedTreeContentDigest` for canonical anchoring.
4. **Skill audit**: `belay_session(skills)` -> `belay_verify(audit)`.

## Output & Context
- Default `concise` < 1.5 KB; use `detailed` for full records.
- Oversized output spills to a path; inspect selectively with `read_file`.
- Omit `projectId`/`repoPath` inside project threads (auto-bound).

## Hard Boundaries
- **UI-only**: `review.waive`, `debt.waive`, `session.approve_signoff`, `loop.reset_breaker`, `policy.update`, `decision.supersede` — never via agents/CLI.
- **No silent PASS/SKIP**: missing controls, drift, untrusted receipts, or unmet `benchmarkRequirement` yield `BLOCKED`/`FAIL`.
- **No push / dirty `.belay/config.json`**: local commits only; record `one_way` decisions via `belay_session(decision_add)`.
- **P0 findings & Anti-Goodhart rules cannot be deferred as debt**.
