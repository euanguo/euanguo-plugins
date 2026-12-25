---
name: belay
description: Deterministic verification & anti-drift harness for BB — acceptance contracts, gates, blind review, guarded commits, branch debt.
metadata:
  sdlcStage: verify,review,release
  invocation: explicit
  strictness: strict
---

# Belay Operator Guide

## Tools (4 parent + 1 seat)
- `belay_session`: `init | status | list | finish | skills | resume | decision_add | decision_list` (`finish` uses `status="completed"|"paused"|"abandoned"`).
- `belay_verify`: `audit | gate_run | gate_status | gate_cancel | scenario_add | scenario_list | accept_run | accept_verify`.
- `belay_review`: `start | status | cancel | findings | dispute` (`mode`, `diffScope`).
- `belay_workspace`: `fingerprint | checkpoint | rollback | worktree_* | commit | verify_tree | debt_*`.
- `belay_submit_review`: **seats only** — verdict, findings, closures, disproofs.

## Recipes
1. **Wave**: `init` → `scenario_add` → `accept_run` → `gate_run(fast)` → `review(start)` → fix → `gate_run(fast)` → `commit` → `gate_run(milestone)` → `finish(status="completed")`.
2. **TDD bugfix**: `checkpoint` → failing `scenario_add` → fix → `accept_run` → `gate_run(fast)` → `commit(reversibility="two_way")`.
3. **Clean tree**: `verify_tree(expectedTreeSha=<HEAD^{tree}>)` (+ `expectedTreeContentDigest`).
4. **Skills**: `belay_session(skills)` → `belay_verify(audit)`.

## Gates & Waves
- Omit `waitSec` to inherit Core defaults (`fast=25s`, `milestone=10s`, `holdout=0s`); `waitSec=0` is fire-and-forget only.
- `running` prints `async_wakeup: enabled|disabled`: keep working and wait for one `[belay_gate]`/`[belay_review]` wakeup; never poll `gate_status`.
- `commit` needs a passed `commitGateTier` (default `fast`); `finish(status="completed")` needs `finishGateTier` (default `milestone`) on the current tree.

## Review Loop
- `diffScope="wave"` (default, since `wave_base_sha`) or `"session"`; `diffBaseRef` for explicit window.
- Omit `seats` unless configured in Settings; **never** bypass Belay by spawning raw review threads on a dirty tree.
- After a failing round: fix, then re-review **with zero `instructions`** so `<ledger_open_findings>` closes P0/P1 (else `UNTRUSTED_INSTRUCTIONS_NO_P0_P1_CLOSURE`).
- Use `closures[{findingKey, proof}]` only for truly fixed findings.

## Output
- `concise` < 1.5 KB; `detailed` for full records; spills return a path for `read_file`.
- Omit `projectId`/`repoPath` in project threads. On `INVALID_INPUT`, follow `usage:`.
- `bb belay cleanup-snapshots [--dry-run] [--json]` sweeps orphaned snapshot envs.

## Hard Boundaries
- **UI-only**: `review.waive`, `debt.waive`, `session.approve_signoff`, `loop.reset_breaker`, `policy.update`, `decision.supersede`.
- **No silent PASS/SKIP**: add ≥1 `scenario_add` before coding; missing controls, drift, untrusted receipts, or unmet `benchmarkRequirement` → `BLOCKED`/`FAIL`.
- **No push / dirty `.belay/config.json`**; log `one_way` via `decision_add`.
- **P0/Anti-Goodhart never debt**. `TRIPPED` blocks mutations, never `belay_submit_review`.
