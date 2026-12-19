---
name: workflow-harness
description: "Operate BB Workflow Harness v2 sessions using Routing Playbooks and 4+1 deterministic primitives: wh_session, wh_gate, wh_review, wh_workspace, and wh_submit_review."
---

# Workflow Harness v2

## 4+1 Tools

- `wh_session`: `start | status | list | advance | decision | finish | catalog | playbooks | packs`. Call `status` first after `/compact` or restart.
- `wh_gate`: `run | status | detect | set_project_gates`. Waits up to 60s inline, then hands off to a background host job and wakes you once on completion.
- `wh_review`: `start | status | findings | dispute`. Spawns heterogeneous read-only blind-review seats and wakes you once with a consolidated verdict. `start` inherits the active phase `reviewPreset` + skill pack unless overridden; pass `repoPath` to pin a worktree review; `findings` accepts `statusFilter`, `severity`, `limit`, `offset`.
- `wh_workspace`: `checkpoint | rollback | worktree_create | worktree_merge | worktree_cleanup | commit`. Local-only commits (never `git push`).
- `wh_submit_review` *(review seats only)*: submit fenced `ReviewVerdictOutput` JSON; invalid schemas return field hints so you can resubmit immediately.

Project, workspace, and thread bind automatically — never ask for opaque `proj_*`/`env_*` IDs.

## High-Frequency Recipes

```text
wh_session({ "action": "start", "playbookId": "poteto-engineering", "task": "<task>" })
wh_session({ "action": "status" })
wh_session({ "action": "advance", "sessionId": "<id>", "phaseId": "blind_review", "note": "<why>" })
wh_gate({ "action": "detect" })
wh_gate({ "action": "set_project_gates", "gates": { "fast": ["npm test"], "milestone": ["npm run build"] } })
wh_gate({ "action": "run", "tier": "fast" })
wh_review({ "action": "start", "seats": ["blast-radius", "simplicity"] })
wh_review({ "action": "findings", "sessionId": "<id>", "statusFilter": "open", "severity": "P1", "limit": 20, "offset": 0 })
wh_workspace({ "action": "worktree_create", "label": "slice-a" })
wh_workspace({ "action": "commit", "message": "feat: ...", "paths": ["src/"] })
```

## Hard Boundaries

1. **UI-only locks**: `p0_waiver` and `policy_relaxation` (plus `delivery_signoff` when enabled in policy or playbook) require a verified BB UI click.
2. **Honest audit**: raw shell `git commit` is never silently treated as verified; `wh_session.status` reports `auditStatus` (`verified | stale_gate | unverified_commit | open_blocking_findings | protected_violation`).
3. **Never push**: `git push` is physically blocked at the host git layer.
4. **Severities**: `P0`/`P1` block by default (`P3` is non-blocking); silence never closes a finding.
5. **Atomic skills only**: never mount `interrogate`, `arena`, `swarm`, `poteto-mode`, `figure-it-out`, `workflow-harness`, or `spec-harness` in a Skill Pack.
