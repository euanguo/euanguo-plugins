---
name: poteto-daily-build
description: "Behavior-first minimal implementation: subtract dead paths before adding code, keep diffs scoped without unrelated comment churn, and verify with real commands."
metadata:
  sdlcStage: implement
  invocation: auto
  strictness: guarded
---

# Daily Subtractive Build & Verification

Implement the minimal correct change scoped strictly to the task.

## Execution Principles
1. **Stay strictly in scope**: Edit only files required for the target behavior. Never clean up unrelated comments, formatting, or adjacent modules opportunistically.
2. **Subtract before adding**: Remove dead branches, legacy shims, and redundant wrappers first, migrating all internal callers in the same wave rather than leaving compatibility bridges behind.
3. **Fix root causes**: Trace bugs to the first point where invariants break and add a minimal regression check that fails before the fix and passes after.
4. **Automate repetitive edits**: When an edit repeats mechanically across many sites, write a small deterministic script or codemod instead of editing dozens of locations by hand.
5. **Prove it works**: Run targeted tests, registered acceptance producers, and the repository's `fast` gate after merging parallel lanes.

## Handoff Summary
Report: changed files, exact verification commands and observed pass/fail counts, unverified risks or boundaries, and remaining estimate. Keep changes local only; never push to remote.
