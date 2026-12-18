## What you get

Workflow Harness replaces stage-shaped, hand-written pipelines with a
declarative workflow graph:

- **One authoring surface, one execution surface.** A structured spec (`steps`,
  `parallel`, bounded `loop`) compiles deterministically into a normalized graph
  of nodes plus explicit `sequence` / `loop_back` edges, so an invalid cycle is
  impossible to write.
- **Five orthogonal node primitives.** `agent`, `fanout`, `host_exec`,
  `human_gate`, and `router` cover execution, parallel review, host-verified
  gates, human decisions, and bounded looping. No sixth primitive is needed to
  express an industry workflow.
- **Hard walls where prompts used to be.** Delivery gates, protected paths,
  read-only tree locks, and real-human approvals are enforced by host code and
  fail closed, not by asking a model to behave.
- **Streaming DAG canvas.** Nodes lay out by topology, fan-out expands in place,
  and connections are drawn from live element geometry — no overlapping cards,
  no pixel-coordinate layout file.

This entry currently ships **M1**: Layer 0 plus the graph kernel, hardened host
physics, the `5 + 1` SQLite store, four-tier presets, RPC/CLI/tools, and both
flagship presets (`tdd-bugfix`, `arena-interrogate`). The canvas and dynamic
synthesis UI arrive in M2.

## Requirements

- BB `0.51` or newer
- Node.js `22.16` or newer

[Source and documentation](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/workflow-harness#readme)
