---
name: poteto-daily-review
description: Read-only fast adversarial review focused on blast radius, real runtime regressions, concurrency/security bugs, and reader load; blocks only verified P0/P1 findings.
metadata:
  sdlcStage: review
  invocation: auto
  strictness: strict
---

# Daily Read-Only Fast Review

Operate strictly in **read-only** mode: never edit files or run mutating commands.

## Review Focus
1. **Blast radius**: Trace downstream callers, shared schemas, storage migrations, and edge states beyond the immediate diff.
2. **Real runtime defects**: Prioritize data loss, auth/isolation bypass, race conditions, stale state, error swallowing, and contract mismatches.
3. **Reader load**: Flag unnecessary abstraction layers, hidden mutable state, or duplicated ownership that obscure control flow.

## Severity & Signal Discipline
- Report **only verified findings** with severity (`P0`–`P3`), exact `file:line`, concrete trigger path, and minimal fix direction.
- **Blocking bar**: Only `P0` (security, data loss, crash, broken invariant) and `P1` (broken core flow or wrong result) block release.
- **Zero false positives**: Distinguish genuine bugs from read-only snapshot permissions or test-environment quirks; never block on style preferences.
- If no defects are found, state "No issues found" explicitly and list the exact files, call paths, and checks inspected.
