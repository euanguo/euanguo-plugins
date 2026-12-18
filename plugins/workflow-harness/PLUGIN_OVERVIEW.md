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
- **Smart entry routing & mid-graph slicing.** `run.create` accepts an optional
  `startFromNodeId` and `diffBaseRef` to start mid-workflow via pure Layer-0
  graph slicing (`sliceGraphFromEntry`) while preserving the full 0-Gate
  delivery lock and UI-only gates; `run.synthesize` compiles real AI-authored
  specs or sliced presets with no hardcoded skeleton table. Both open the same
  pre-approval drawer, and preset `@` mentions supply an entry routing table so
  chat AI can jump straight to the right stage.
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
- **Single-node skill packs.** One runnable node bundled with its own skills,
  instructions, profile, and workspace policy is a first-class document across
  `builtin` < `global` < `project_external` < `project_repo`. Five ship builtin
  (`research`, `code-review`, `parallel-research`, `poteto-architect`,
  `poteto-simplify`), a leaf pack can never mount an orchestrator skill, and
  `node_pack.run` compiles it into a one-node graph that still passes the
  project's static policy proof.
- **Composer picker with preset cascade.** A composer icon and `⌘⇧W` open a
  two-column native popup listing every pack and preset by tier. One click
  inserts a pack's pill; a preset expands in place so any single step can be
  inserted on its own — inline, or as a one-node engine run.
- **Live catalog pickers, no typed ids.** Projects, environments, providers,
  models, reasoning levels, and leaf skills come from a read-only `catalog.list`
  over the BB SDK, so a new run or a model cascade is picked, never hand-typed.
- **Gates and policy edited in place.** `policy.detect_gates` reads the chosen
  repository's own scripts into three gate tiers, and the hard policy is
  editable on both scopes: the global floor (verified client only) and a
  monotonic project overlay with an explicit, flagged relaxation unlock. Preset
  DAGs preview and hot-edit inside Settings.

Five built-in presets ship: `tdd-bugfix`, `arena-interrogate`, `research-rfc`,
`openspec-delivery`, and `poteto-engineering`. Presets and single-node packs
resolve across `builtin` < `global` < `project_external` < `project_repo`, and
a dynamic run graph is promotable into any writable tier. Both libraries are
managed in the Studio space, where any agent or fan-out node of a preset can be
extracted into a standalone pack with one click.

## Requirements

- BB `0.51` or newer
- Node.js `22.16` or newer

[Source and documentation](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/workflow-harness#readme)
