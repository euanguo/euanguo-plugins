---
name: workflow-harness
description: "BB Workflow Harness v2: Routing Playbooks + 4+1 primitives (wh_session, wh_gate, wh_review, wh_workspace, wh_submit_review)."
---

# Workflow Harness v2

## 4+1 Tools

- `wh_session`: `start | status | list | advance | decision | finish | rebind | catalog | playbooks | packs`. Call `status` after `/compact`; `start` takes `parentSessionId`/`waveLabel`/`scopeGlobs` (auto-links ancestors); `status` adds `waveLanes` (`includeDescendants: false`, <=1500 chars); `rebind` moves `origin_thread_id` in-project (never review seats); terminal `finish` cancels reviews/gates & flags uncleaned worktrees.
- `wh_gate`: `run | status | cancel | detect | set_project_gates`. Inline wait then detached job (`logPath`, wakeup); `run` takes `force`/`reuseIfFresh`; `cancel` kills process group.
- `wh_review`: `start | status | cancel | findings | dispute`. Read-only snapshot default (`isolationMode="inplace"` main tree); staggered multi-seat launch, two-stage timeouts, incremental diff, diff-first ordered inspection, filtered findings, commit P1 warnings.
- `wh_workspace`: `checkpoint | rollback | worktree_create | worktree_list | worktree_merge | worktree_cleanup | commit`. Prefers native BB `git-worktree`; cleanup guards active/unarchived threads (`archiveThreads`/`force`); `commit` takes `justifications`, enforces `scopeGlobs`/`frozenSiblingScopes`, returns P1 `warnings`; never push.
- `wh_submit_review` *(seats only)*: fenced `ReviewVerdictOutput`; optional `symbolAnchor`.

Project/workspace/thread auto-bind; never ask for `proj_*`/`env_*` IDs.

## Recipes

```text
wh_session({ "action": "start", "playbookId": "poteto-engineering", "task": "<task>" })
wh_session({ "action": "status", "sessionId": "<id>" })
wh_session({ "action": "rebind", "sessionId": "<id>", "targetThreadId": "<thr>" })
wh_gate({ "action": "run", "tier": "fast" })
wh_review({ "action": "start", "seats": ["blast-radius", "simplicity"], "softTimeoutMin": 12 })
wh_workspace({ "action": "commit", "message": "feat: ...", "paths": ["src/"], "justifications": ["docs/a.md: reason"] })
```

## Hard Boundaries

1. **UI-only locks**: `p0_waiver`, `policy_relaxation`, opt-in `delivery_signoff` require verified BB UI clicks.
2. **Honest audit**: raw `git commit` is never verified; `auditStatus` + `reviewCoverage` reflect live state.
3. **Never push**: `git push` blocked at host git layer.
4. **Severities**: `P0`/`P1` block (`P3` non-blocking); silence never closes findings.
5. **Anti-Goodhart**: `scopeGlobs`/`frozenSiblingScopes` block unauthorized edits; `policy.blockTestDeletion=true` makes unjustified test deletion P0; language-aware scans.
6. **Atomic skills only**: never mount `interrogate`, `arena`, `swarm`, `poteto-mode`, `figure-it-out`, `workflow-harness`, `spec-harness`.
7. **Reuse & context**: reuse same-worktree healthy impl threads for rework (start fresh after cross-tree merge or saturation/derailment); switch workspaces at wave/phase starts; stagger concurrent spawns 1–2s.
