---
name: workflow-harness
description: "Operate BB Workflow Harness declarative workflow graphs from user chat: inspect and fork four-tier presets and single-node skill packs, run one node on its own, create a run from a preset or synthesize a dynamic graph, read status, and answer clarification gates."
---

# Workflow Harness Operator Protocol

> **Status: M6.** The pure graph kernel, hardened host layer, SQLite `5 + 1`
> store, five builtin presets, five builtin single-node skill packs, four-tier
> libraries for both, the composer cascading picker, full-bleed three-space
> workbench (responsive on mobile), streaming DAG canvas, Safe 3-Control hot
> edit, human-gate surfaces, and RPC/CLI/agent-tool APIs are shipped.

## 1. What ships today

- **`tdd-bugfix`** (builtin): reproduce with a test, fix in declared scope, run
  fast gates, blind-review with a different vendor, remediate in a bounded loop,
  run milestone gates, then commit locally.
- **`arena-interrogate`** (builtin): two heterogeneous candidate worktrees
  seeded from the working tree, host-verified reproduction probes inside each
  adversary worktree, a cross-judge winner, fast gates, selected-worktree merge,
  and cleanup.
- **`research-rfc`** (builtin): read-only parallel investigation, synthesis, and
  a reviewable research artifact.
- **`openspec-delivery`** (builtin): multi-wave OpenSpec delivery with a
  pre-checked remediation loop and a delivery sign-off gate.
- **`poteto-engineering`** (builtin): adaptive engineering workflow built from
  pstack atomic craft and principle skills — first-principles domain design,
  approval gate, dynamic branch routing (`route_execution`) between single-wave
  subtract-first TDD and multi-wave parallel Wave DAG (`plan_waves` →
  `approve_wave_plan` → slices + auto `merge_worktree` → `wave_gates`), blind
  blast-radius/simplicity review, bounded remediation, comment-stripping polish,
  milestone gates, and UI sign-off.
- Five builtin single-node skill packs: `research` (read-only multi-source
  investigation), `code-review` (read-only review with P0/P1/P2 evidence),
  `parallel-research` (two read-only seats, engine-managed),
  `poteto-architect` (read-only first-principles domain design), and
  `poteto-simplify` (behavior-preserving comment stripping and redundancy
  removal).
- Four tiers for presets **and** packs, one physical source per tier: `builtin` <
  `global` < `project_external` < `project_repo`; dynamic run graphs are
  promotable into any writable tier.
- `bb workflow-harness` CLI, plugin RPC, and four chat tools: `wh_call`,
  `wh_status`, `wh_submit_node`, `wh_request_gate`.
- Two read-only discovery actions behind the UI pickers: `catalog.list` (live BB
  projects, environments, providers, models, reasoning levels, leaf skills, and
  OpenSpec changes) and `policy.detect_gates` (a repository's own
  `fast` / `milestone` / `holdout` gate commands plus the files they came from).
  `catalog.list` with a `repoPath` scans OpenSpec changes by default and returns
  the resolved `openspecRoot`; pass `compact: true` (the agent-tool default) for
  a payload that fits a tool result.

## 2. Presets

| Scope | Where it lives | Editing |
| --- | --- | --- |
| `builtin` | bundled `presets/*.json` | Read-only; fork to a writable scope |
| `global` | server data dir `presets/<id>.json` | Personal workflows across projects |
| `project_external` | server data dir `projects/<projectKey>/presets/<id>.json` | Project-specific, zero git footprint |
| `project_repo` | `<repo>/.bb/workflows/<id>.json` | Team-shared, versioned with the repository |
| `dynamic` | frozen only in `wh_runs.graph_json` | Promote into any writable tier |

Never edit `builtin` presets in place; the store throws
`BUILTIN_PRESET_READ_ONLY` and points at the writable scopes. Preset ids match
`^[a-z0-9][a-z0-9._-]{0,63}$`. Saving can target a new id, which is how a
builtin is forked under a new name. Starting a run freezes the resolved preset,
graph hash, and policy snapshot, so editing a preset never changes a live run.

Useful commands:

```sh
bb workflow-harness --help
bb workflow-harness catalog list --json
bb workflow-harness policy detect-gates --repo-path /repos/acme-app --json
bb workflow-harness preset list --json
bb workflow-harness preset get tdd-bugfix --json
bb workflow-harness run status <runId> --json
bb workflow-harness call preset.validate --params '{"graph": {...}}'
```

## 2.1 Single-node skill packs

A pack is one node plus its skills, instructions, profile, and workspace policy.
`executionMode` decides how a mention of it behaves:

- `inline` — the mention resolves to a bounded instruction block carrying the
  node's instructions and every bundled `SKILL.md`; do that work in this turn.
- `harness_run` — the mention resolves to
  `wh_call("node_pack.run", { "id": ..., "scope": ..., "task": ... })`; run it as
  a one-node workflow instead of answering directly.

`node_pack.run` accepts `fromPreset: { presetId, presetScope, nodeId }` to run
one node lifted out of any preset. It compiles a one-node graph, validates it
against the project's effective policy, and opens `awaiting_graph_approval`, so
a single node never bypasses a project wall.

Leaf packs may only mount atomic skills: `interrogate`, `arena`, `swarm`,
`poteto-mode`, and `figure-it-out` are refused on save and on run. Extract a
node into a standalone pack from Settings (`提取为单节点`) instead of hand-editing
a preset.

```sh
bb workflow-harness node-pack list --json
bb workflow-harness node-pack get research --json
bb workflow-harness node-pack run research --project-id proj_sample0001 --environment-path /repos/acme-app
```

## 3. Starting and approving a run

- `run.create` runs a preset's full graph or a policy-proved mid-graph suffix.
  Pass `presetId`, `presetScope`, optional `startFromNodeId` (for mid-graph
  entry) and `diffBaseRef` (git ref/SHA when commits already exist; otherwise
  auto `merge-base` against `baseBranch`), `projectId`, `projectKey`,
  `environmentPath`, `environmentId`, `hostId`, and `originThreadId`; an
  OpenSpec preset takes `runInput.changeId`. Illegal mid-graph entries (such as
  skipping `project_gates`, entering inside a loop body, or an empty pre-check
  loop) fail closed.
- `run.synthesize` compiles a real AI-authored `spec` (`WorkflowSpec`) or slices
  an existing `basePresetId` (+ optional `startFromNodeId`) into a dynamic draft
  when no preset fits directly. It takes the same target fields as `run.create`
  (`projectId`, `projectKey`, `repoPath`, `environmentPath`, `environmentId`,
  `hostId`, `baseBranch`, `originThreadId`, `title`, `runInput`) and auto-fills
  project/environment from the calling thread when they are omitted:

  ```sh
  bb workflow-harness call run.synthesize --params '{"request": "harden the importer", "basePresetId": "poteto-engineering", "runInput": {"task": "harden the importer"}}'
  ```

- Both land in `failed`-safe pre-approval state, `awaiting_graph_approval`. When
  the graph references a `project_gates` tier the effective policy has no
  commands for, the response carries `missingGateTiers` and the canvas shows an
  amber warning with one-click detection; fix the project policy **before**
  approval, because `run.approve_graph` refreshes the draft's frozen policy
  snapshot at that moment.
- `run.status` / `run.list` report `projectId`, `baseBranch`, and `baseSha`, so
  the diff anchor of a run is readable without a second call.
- Approval is a human UI decision. `run.approve_graph` accepts the frozen
  `graphHash` plus an optional `editedGraph`; the server re-validates the edit,
  increments the graph version, recomputes the hash, and executes that graph.
  Approval from chat, CLI, another plugin, or an agent tool is refused.
- Delivery is gated. A graph that reaches `git_local_commit`,
  `merge_selected_worktree`, or a worktree merge without a dominating host
  `project_gates` node is rejected at validation time, and the runtime
  MutationGate re-checks the ledger, command-set hash, tree fingerprint, and
  protected globs at the write itself.

## 4. Managed threads and submissions

- A managed node thread may receive `wh_status`, `wh_submit_node`, and
  `wh_request_gate`, and only after a one-time spawn nonce or an already
  registered active thread authorizes it. Forged `pluginMetadata.managed` gets
  read-only status and a tombstone.
- `wh_submit_node` requires the exact `nodeExecId`, `visitIndex`, `attempt`, and
  `fence` from the prompt. Stale tuples and submissions from another thread are
  rejected.
- A rejected submission that settles the node `failed` (for example
  `readonly_tree_drift (status)` or `invalid_wave_plan`) drives the engine at
  once, so the run moves to `blocked` or to the next cascade seat instead of
  staying `running`. Report the failure text, which now names the drifted
  fingerprint fields, and the `node_cascade_fallback` /
  `fanout_seat_cascade_fallback` event when a fallback fired.
- Worker prompts carry an `# Output Contract` section with the exact
  `expand_wave_plan` / `review_verdict` / `replan_slice` JSON shape and the
  registered `profile` ids. Follow it verbatim; do not search plugin sources for
  the schema, and do not invent a `profile` id that is not listed.
- `wh_request_gate` records `clarification`, `approval`, or one-per-finding
  `dispute` requests. It never self-approves a human gate.
- CLI non-read actions from inside a thread fail with
  `FORBIDDEN_AGENT_CLI_MUTATION`; use the agent tools or the UI instead.
- An inline `pendingInteraction` card (renderer `workflow-harness-gate`) answers
  a `bb.ui.requestInput` gate with the same verified-client RPC.

## 5. Reading status

- The canvas and the inspector read `run.status.graph` and the execution rows;
  report those values, not a remembered draft. When a run's graph changes
  (`expand_wave_plan`, hot-edit approval), its `graphVersion` changes too.
- Findings are reduced, not concatenated: report open P0/P1 findings and the
  deterministic `effectivePassed` value, never a single reviewer's `pass`.
- A "non-heterogeneous" event means model degradation happened and was recorded;
  surface it instead of hiding it. A `node_cascade_fallback` or
  `fanout_seat_cascade_fallback` event means the next model in the profile
  cascade took over after a provider refused the model or the spawn.
- Failures fail closed: an unconfigured gate tier, a protected-path write, a
  stale fence, or a missing scope snapshot is a refusal, not a warning.

## 6. Boundaries

- Never mount orchestration-class skills (`interrogate`, `arena`, `swarm`,
  `poteto-mode`, `figure-it-out`) inside leaf worker nodes.
- Do not edit `bb-ui/` by hand; it mirrors BB's registry.
- Edit the hard policy on the right scope: `policy.update { global }` is a
  verified-client action (`FORBIDDEN_GLOBAL_POLICY_UPDATE` otherwise), while
  `policy.update { projectId, project }` is a monotonic overlay that may only
  loosen a cap behind `allowRelaxation`, and is refused for chat/CLI callers.
- Keep every production file under 500 lines and dependencies one-way:
  `lib/` -> `kernel/`; `host/` and `server/` stay below the UI layer.
- The repository is public: use neutral placeholders in fixtures and docs, never
  real machine paths or live BB identifiers.
