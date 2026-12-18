---
name: workflow-harness
description: "Operate BB Workflow Harness runs from chat: inspect, launch preset/mid-graph/synthesized/single-node runs, control lifecycle and project gates."
---

# Workflow Harness Operator

## Tools

- `wh_inspect`: read-only `runs`/`run`/`presets`/`preset`/`packs`/`pack`/`catalog`/`artifacts`/`artifact`/`policy`/`profiles`. Compact TOON/line output; `format="detailed"` spills payloads >4 KB to a file path for `read_file`.
- `wh_launch`: draft a run awaiting UI approval — `mode="preset"` (full or mid-graph via `startFromNodeId`), `mode="synthesize"` (custom `WorkflowSpec`), or `mode="node_pack"` (`packId`, or `presetId`+`nodeId`).
- `wh_control`: `start`/`pause`/`resume`/`cancel`/`retry_node`/`rollback`, `detect_gates`, `set_project_gates`, `validate_graph`, presets/packs/profiles, `pin_artifact`, `reset_cooldown`.
- Project/workspace/thread bind automatically — never ask for opaque `proj_*`/`env_*` IDs; pass `projectId`/`repoPath` only to override.
- Managed workers only receive `wh_status`, `wh_submit_node`, `wh_request_gate`.

## Recipes

```text
wh_inspect({ "target": "runs" })
wh_inspect({ "target": "run", "id": "<runId>" })
wh_inspect({ "target": "catalog", "sections": ["providers", "skills", "openspec"], "query": "spec" })
wh_inspect({ "target": "preset", "id": "tdd-bugfix" })
wh_launch({ "mode": "preset", "presetId": "tdd-bugfix", "task": "<task>" })
wh_launch({ "mode": "preset", "presetId": "tdd-bugfix", "startFromNodeId": "<nodeId>", "diffBaseRef": "<ref>", "priorContext": "<summary>", "task": "<task>" })
wh_launch({ "mode": "synthesize", "task": "<task>", "spec": <WorkflowSpec> })
wh_launch({ "mode": "node_pack", "packId": "research", "task": "<task>" })
wh_launch({ "mode": "node_pack", "presetId": "tdd-bugfix", "nodeId": "<nodeId>", "task": "<task>" })
wh_control({ "action": "detect_gates" })
wh_control({ "action": "set_project_gates", "gates": { "fast": ["npm test"], "milestone": ["npm run build"] } })
```

## Scopes

Priority: `builtin < global < project_external < project_repo`. A `dynamic` run graph is frozen in its snapshot and promotable into any writable scope (`global`, `project_external`, `project_repo`). Builtin documents are read-only.

## Hard Rules

1. **UI-only decisions**: graph approval, gate approve/reject/answer, sign-off, P0 waivers, and policy relaxation are BB UI only. Never fabricate approval or node results.
2. **Atomic skills only**: never mount `interrogate`, `arena`, `swarm`, `poteto-mode`, or `figure-it-out` on a leaf node or pack.
3. **Managed submissions**: use `wh_submit_node` with the exact `nodeExecId`, `visitIndex`, `attempt`, `fence` from the prompt and follow `# Output Contract` verbatim.
4. **Report honestly**: surface `missingGateTiers`, fallback events (`node_cascade_fallback` / `fanout_seat_cascade_fallback`), and open P0/P1 findings; never hide failures or weakened gates.
