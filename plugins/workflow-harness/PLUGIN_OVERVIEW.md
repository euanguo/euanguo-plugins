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

This entry currently ships **M1-A**: the full pure Layer 0 — typed conditions,
graph IR, structured-flow compiler, Mermaid export, four pre-proved skeletons,
static policy proofs, four-scope presets with monotonic inheritance, the
single-source action registry, and the complete host RPC contract — plus the
two permanent quality gates. The kernel, host physics, and canvas arrive in
M1-B/M2.

## Requirements

- BB `0.51` or newer
- Node.js `22.16` or newer

[Source and documentation](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/workflow-harness#readme)
