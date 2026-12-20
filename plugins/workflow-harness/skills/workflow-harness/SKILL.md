---
name: workflow-harness
description: "Operate BB Workflow Harness v2: Routing Playbooks + 4+1 primitives (wh_session, wh_gate, wh_review, wh_workspace, wh_submit_review)."
---

# Workflow Harness v2

## 4+1 Tools

- `wh_session`: `start | status | list | advance | decision | finish | catalog | playbooks | packs`. Call `status` first after `/compact`; terminal `finish` cancels reviews/gates (`cancelRunningGates`) and warns on uncleaned worktrees.
- `wh_gate`: `run | status | cancel | detect | set_project_gates`. Inline wait (`fast` 45s, `milestone`/`holdout` 5s, max 60s) then detached job (`logPath`, wakeup); `run` takes `force`/`reuseIfFresh`; `cancel` kills process group.
- `wh_review`: `start | status | cancel | findings | dispute`. Default `isolationMode="snapshot"` (hard read-only, no `node_modules`; `"inplace"` checks main tree); `softTimeoutMin` steer + `hardTimeoutMin` cascade, one wakeup; incremental tree diff; `findings` filters `findingKey`/`statusFilter`/`severity`/`limit`/`offset`.
- `wh_workspace`: `checkpoint | rollback | worktree_create | worktree_list | worktree_merge | worktree_cleanup | commit`. Prefers BB native `git-worktree` env (`backing=bb_environment`, no branch drift; legacy fallback); `worktree_cleanup` blocks on active/unarchived threads (`archiveThreads`/`force`). Clean up after merge; never push.
- `wh_submit_review` *(seats only)*: fenced `ReviewVerdictOutput`; optional `symbolAnchor`; bad schema keeps seat open.

Project/workspace/thread bind automatically; never ask for `proj_*`/`env_*` IDs.

## Recipes

```text
wh_session({ "action": "start", "playbookId": "poteto-engineering", "task": "<task>" })
wh_session({ "action": "advance", "sessionId": "<id>", "phaseId": "blind_review", "note": "<why>" })
wh_gate({ "action": "set_project_gates", "gates": { "fast": ["npm test"], "milestone": ["npm run build"] } })
wh_gate({ "action": "run", "tier": "fast" })
wh_gate({ "action": "status", "ledgerId": "<id>" })
wh_gate({ "action": "cancel", "ledgerId": "<id>" })
wh_review({ "action": "start", "seats": ["blast-radius", "simplicity"], "softTimeoutMin": 12 })
wh_review({ "action": "cancel", "roundId": "<id>", "reason": "<why>" })
wh_review({ "action": "findings", "sessionId": "<id>", "findingKey": "<key>" })
wh_workspace({ "action": "worktree_create", "label": "slice-a" })
wh_workspace({ "action": "commit", "message": "feat: ...", "paths": ["src/"] })
```

## Hard Boundaries

1. **UI-only locks**: `p0_waiver`, `policy_relaxation`, opt-in `delivery_signoff` need a verified BB UI click.
2. **Honest audit**: raw `git commit` is never verified; `auditStatus` is `verified | gate_failed | stale_gate | unverified_commit | open_blocking_findings | protected_violation` + `reviewCoverage`.
3. **Never push**: `git push` is blocked at the host git layer.
4. **Severities**: `P0`/`P1` block by default (`P3` non-blocking); silence never closes a finding.
5. **Atomic skills only**: never mount `interrogate`, `arena`, `swarm`, `poteto-mode`, `figure-it-out`, `workflow-harness`, or `spec-harness`.
