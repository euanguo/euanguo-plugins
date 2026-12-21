---
name: belay
description: Deterministic verification & anti-drift harness for BB — acceptance contracts, host-verified gates, isolated blind review, guarded local commits, and cross-session branch debt.
---

# Belay Operator Guide

Use Belay to verify engineering work against flat `PASS | FAIL | BLOCKED` contracts, clean host gates, blind reviews, and branch debt ledgers.

## Tools (4 parent + 1 seat)
- `belay_session`: `init | status | list | finish | skills | resume | decision_add | decision_list` — start a session, render the bounded resume capsule, and append/list immutable decisions; call `resume` or `status` first after `/compact` or restart.
- `belay_verify`: `audit | gate_run | gate_status | gate_cancel | scenario_add | scenario_list | accept_run | accept_verify` — manage scenarios, run producers/receipts, and execute gate tiers (`fast | milestone | holdout`).
- `belay_review`: `start | status | cancel | findings | dispute` — launch read-only snapshot blind reviews and inspect or dispute deduplicated P0-P3 findings.
- `belay_workspace`: `fingerprint | checkpoint | rollback | worktree_create | worktree_list | worktree_merge | worktree_cleanup | commit | debt_add | debt_list` — guarded local-only commits (no push) and cross-session debt.
- `belay_submit_review`: **review seats only** — submit verdict, findings, and explicit closures.

## Common Recipes
1. **Verified delivery**: `belay_session(init)` -> `belay_verify(scenario_add)` -> `belay_verify(accept_run)` -> `belay_verify(gate_run, tier="milestone")` -> `belay_review(start)` -> `belay_workspace(commit)` -> `belay_session(finish, finishStatus="completed")`.
2. **TDD bugfix**: `belay_workspace(checkpoint)` -> `belay_verify(scenario_add)` -> fix -> `belay_verify(accept_run)` -> `belay_verify(gate_run, tier="fast")` -> `belay_workspace(commit)`.
3. **Skill audit**: `belay_session(skills)` -> `belay_verify(audit)`.

## Output & Context
- Default `format="concise"` stays under 1.5 KB; pass `format="detailed"` for full records.
- Oversized outputs spill to a local path handle; inspect selectively with `read_file(StartLine, EndLine)`.
- Omit `projectId`/`repoPath` inside project threads; Belay binds context automatically.

## Hard Boundaries (Never Bypass)
- **UI-only high-authority actions**: `review.waive`, `debt.waive`, `session.approve_signoff`, `loop.reset_breaker`, `policy.update`, and `decision.supersede` are forbidden from agents and CLI. Ask the human operator to use the Belay UI panel (superseding protected decisions only works through `decision.supersede`).
- **No silent PASS/SKIP**: missing controls, drift, or untrusted receipts yield `BLOCKED`.
- **No `git push` or dirty `.belay/config.json`**: commits are strictly local; restore protected config before gates or producers.
- **P0 findings & Anti-Goodhart rules cannot be deferred as debt**.
