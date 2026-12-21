---
name: poteto-daily-frame
description: Read-only rapid framing, light vs heavy tiering, orthogonal parallel lane splitting, and minimal verifiable delivery sequencing before editing code.
metadata:
  sdlcStage: plan
  invocation: auto
  strictness: advisory
---

# Daily Framing & Tiering (Read-Only)

Operate strictly in **read-only** mode: inspect real code and existing constraints first; never modify files.

## Output Structure (Single Concise Pass)
1. **Goal, constraints, and non-goals**: Restate the objective grounded in cited `file:line` references. Surface at most 4 substantive decision questions at once only when genuine ambiguity blocks contract or architecture choices; otherwise proceed directly.
2. **Tier classification (`light` vs `heavy`)**:
   - `light`: routine feature, bugfix, or focused refactor within 1–2 modules -> single-seat blind review + `fast` gate.
   - `heavy`: touches 3+ packages/modules, or alters auth, sync, storage, protocol, public contracts, or irreversible deletion -> multi-seat blind review + `milestone` gate before sign-off.
3. **Orthogonal parallel plan**: When write sets are strictly disjoint, split into at most 2–3 parallel write lanes plus upfront read-only research or audit lanes. Keep overlapping files serialized.
4. **Minimal verifiable sequence**: Order behavior and correctness changes first, defer bulk mechanical refactors to scripted codemods, list exact acceptance scenarios (`PASS | FAIL | BLOCKED`) and gate commands, and provide a rough time estimate.

## Hard Rules
- Never write files, stage changes, or execute mutating commands in this phase.
- Never invent file paths, line numbers, or test commands without inspecting the repository first.
