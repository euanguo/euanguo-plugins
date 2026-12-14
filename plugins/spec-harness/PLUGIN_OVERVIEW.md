## What you get

**Spec Harness** pairs OpenSpec's living specifications with a deterministic, zero-trust BB execution gate — without writing config clutter into your repositories.

- **Three proportional tracks (`lite`, `standard`, `strict`) with Wave DAG & parallel worktrees:** Keep small fixes lightweight while protecting larger changes with preflight grounding, acyclic Wave DAG planning (with optional operator DAG approval gate), isolated Git worktree parallel slice execution (up to 4 concurrent slices, reverse-merge + sequential per-merge Fast Gate & Diff Guard, dynamic 429 concurrency backoff, side-effect liveness probing, and Pause Safely), lightweight material-ambiguity clarification & `Settled Decisions`, parallel heterogeneous blind review, and a final milestone gate.
- **Ordered per-stage model cascades, Vendor Family anti-collision & optional Stage Skills:** Configure multiple models in priority order for every stage (`plan`, `spec_review`, `preflight`, `worker`, `diff_review`, `simplify`, `remediation`), optionally mount locally installed BB skills per stage, and reorder models live. Same-provider fallbacks switch models inside the existing thread; cross-provider fallbacks hand off cleanly into a new thread on the same workspace with a structured Handoff Capsule and `@thread:<id>` pointer.
- **Host-executed gates & external Holdout slots:** Fast per-wave checks, final milestone checks, and worker-inaccessible holdout validation commands run directly on the BB host with Git tree tamper detection.
- **Generic Anti-Goodhart Diff Guard:** Blocks test skipping (`.skip` / `.only`), deleted tests, assertion drops, lowered check thresholds, protected-path edits, and out-of-scope changes before spending review tokens.
- **Fail-Closed multi-finding review & controlled spec amendments:** Independent reviewers run on a heterogeneous model with physical before/after tree read-only verification. Open `P0` / `P1` findings block milestone gates and archiving until closed with per-finding proof. Workers can propose controlled spec amendments instead of silently drifting.
- **Safe checkpoints & local-only Host commits:** Every wave records a Git checkpoint for one-click rollback; completed runs invoke `openspec validate --strict` and `openspec archive` and create strictly local commits from the Host layer (Host helpers forbid `git push`, and prompts instruct agents never to push).
- **Desktop and mobile-ready UI:** Built with BB's native UI kit, featuring touch-friendly model reordering, narrow-viewport card layouts, and zero horizontal overflow across desktop, thread side panels, and mobile browsers.

## Requirements

- BB `>=0.51` with Plugin SDK `>=0.6.252` and Git on the workspace host.
- Optional OpenSpec CLI (`openspec`) on the workspace host for CLI validation, stores, and archiving (local `openspec/` folders are also read directly).
- At least one configured BB agent provider; model turns use your existing provider accounts and quotas.
