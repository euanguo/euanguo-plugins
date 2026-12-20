---
name: workflow-harness
description: "BB Workflow Harness v2: Routing Playbooks + 4+1 primitives (wh_session, wh_gate, wh_review, wh_workspace, wh_submit_review)."
---

# Workflow Harness v2

## 4+1 Tools

- `wh_session`: `start | status | list | advance | decision | finish | rebind | catalog | playbooks | packs`. Call `status` first after `/compact`; `start` takes `parentSessionId`/`waveLabel`/`scopeGlobs` (auto-links ancestors); `status` adds `waveLanes` (`includeDescendants: false` opts out) in <=1500-char concise; `rebind` moves `origin_thread_id` to a same-project thread (never a review seat); terminal `finish` cancels reviews/gates and warns on uncleaned worktrees.
- `wh_gate`: `run | status | cancel | detect | set_project_gates`. Inline wait then detached job (`logPath`, wakeup); `run` takes `force`/`reuseIfFresh`; `cancel` kills the process group.
- `wh_review`: `start | status | cancel | findings | dispute`. Default read-only snapshot (`isolationMode="inplace"` checks main tree); two-stage timeouts, incremental diff, filtered findings; recent commit P1 warnings feed seat prompts.
- `wh_workspace`: `checkpoint | rollback | worktree_create | worktree_list | worktree_merge | worktree_cleanup | commit`. Prefers native BB `git-worktree` env; cleanup guards active/unarchived threads (`archiveThreads`/`force`); `commit` takes `justifications` (`path: reason`), enforces `scopeGlobs`/`frozenSiblingScopes`, returns P1 `warnings`; never push.
- `wh_submit_review` *(seats only)*: fenced `ReviewVerdictOutput`; optional `symbolAnchor`.

Project/workspace/thread bind automatically; never ask for `proj_*`/`env_*` IDs.

## Recipes

```text
wh_session({ "action": "start", "playbookId": "poteto-engineering", "task": "<task>" })
wh_session({ "action": "status", "sessionId": "<id>" })
wh_session({ "action": "rebind", "sessionId": "<id>", "targetThreadId": "<thr>" })
wh_gate({ "action": "run", "tier": "fast" })
wh_gate({ "action": "cancel", "ledgerId": "<id>" })
wh_review({ "action": "start", "seats": ["blast-radius", "simplicity"], "softTimeoutMin": 12 })
wh_workspace({ "action": "commit", "message": "feat: ...", "paths": ["src/"], "justifications": ["docs/a.md: reason"] })
```

## Hard Boundaries

1. **UI-only locks**: `p0_waiver`, `policy_relaxation`, opt-in `delivery_signoff` need a verified BB UI click.
2. **Honest audit**: raw `git commit` is never verified; `auditStatus` is `verified | gate_failed | stale_gate | unverified_commit | open_blocking_findings | protected_violation` + `reviewCoverage`.
3. **Never push**: `git push` is blocked at the host git layer.
4. **Severities**: `P0`/`P1` block by default (`P3` non-blocking); silence never closes a finding.
5. **Anti-Goodhart**: `scopeGlobs`/`frozenSiblingScopes` block unauthorized edits; `policy.blockTestDeletion=true` makes unjustified test deletion P0; test-skip/type-escape scans are language-aware.
6. **Atomic skills only**: never mount `interrogate`, `arena`, `swarm`, `poteto-mode`, `figure-it-out`, `workflow-harness`, or `spec-harness`.
