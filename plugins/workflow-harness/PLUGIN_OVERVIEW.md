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
- **Two honest entry points.** `run.create` freezes one resolved preset's exact
  graph — including custom global and project presets — while `run.synthesize`
  drafts a skeleton-first dynamic graph. Both open the same pre-approval drawer.
- **Streaming DAG canvas.** `@xyflow/react` for the surface, `@dagrejs/dagre`
  for rank layout, and two custom card/edge components: icon-led cards with a
  status ring and a policy footer, forward edges that march while work moves,
  and `loop_back` edges arcing outside the graph on numbered lanes. The canvas
  renders `run.status.graph`, so a reload or a dynamic `expand_wave_plan` patch
  shows exactly what the engine will execute.
- **Safe 3-Control hot edit.** Skip and rewire optional nodes, edit parameters,
  profiles, and fan-out seats, or save the draft into any writable preset tier.
  Approval sends the edited graph itself, so the person's changes execute.
- **Real human gates.** A `ui_only` gate drawer renders input forms from
  `formSchema`, and a `pendingInteraction` card answers `bb.ui.requestInput`
  requests inline in the thread.
- **Live catalog pickers, no typed ids.** Projects, environments, providers,
  models, reasoning levels, and leaf skills come from a read-only `catalog.list`
  over the BB SDK, so a new run or a model cascade is picked, never hand-typed.
- **Gates and policy edited in place.** `policy.detect_gates` reads the chosen
  repository's own scripts into three gate tiers, and the hard policy is
  editable on both scopes: the global floor (verified client only) and a
  monotonic project overlay with an explicit, flagged relaxation unlock. Preset
  DAGs preview and hot-edit inside Settings.

Four built-in presets ship: `tdd-bugfix`, `arena-interrogate`, `research-rfc`,
and `openspec-delivery`. Presets resolve across `builtin` < `global` <
`project_external` < `project_repo`, and a dynamic run graph is promotable into
any writable tier.

## Requirements

- BB `0.51` or newer
- Node.js `22.16` or newer

[Source and documentation](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/workflow-harness#readme)
