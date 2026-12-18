---
name: workflow-harness
description: "Operate BB Workflow Harness declarative workflow graphs from user chat: inspect and fork four-tier presets, create a run from a preset or synthesize a dynamic graph, read status, answer clarification gates, and preview the read-only spec-harness asset migration."
---

# Workflow Harness Operator Protocol

> **Status: M3.** The pure graph kernel, hardened host layer, SQLite `5 + 1`
> store, four builtin presets, four-tier preset library, streaming DAG canvas,
> Safe 3-Control hot edit, human-gate surfaces, RPC/CLI/agent-tool APIs, and the
> read-only `spec-harness` migration are shipped.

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
- Four preset tiers, one physical source per tier: `builtin` < `global` <
  `project_external` < `project_repo`; dynamic run graphs are promotable into any
  writable tier.
- `bb workflow-harness` CLI, plugin RPC, and four chat tools: `wh_call`,
  `wh_status`, `wh_submit_node`, `wh_request_gate`.
- Settings → 迁移 provides a dry-run preview and apply for the legacy
  `spec-harness` assets.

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
bb workflow-harness preset list --json
bb workflow-harness preset get tdd-bugfix --json
bb workflow-harness run status <runId> --json
bb workflow-harness call preset.validate --params '{"graph": {...}}'
```

## 3. Starting and approving a run

- `run.create` is the only way to run one preset's own graph. Pass `presetId`,
  `presetScope`, `projectId`, `projectKey`, `environmentPath`, `environmentId`,
  `hostId`, and `originThreadId`; an OpenSpec preset takes `runInput.changeId`.
  A custom global or project preset runs exactly what it declares.
- `run.synthesize` drafts a skeleton-first dynamic graph when no preset fits.
- Both land in `failed`-safe pre-approval state, `awaiting_graph_approval`.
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
  surface it instead of hiding it.
- Failures fail closed: an unconfigured gate tier, a protected-path write, a
  stale fence, or a missing scope snapshot is a refusal, not a warning.

## 6. Legacy migration

- `bb workflow-harness migrate-spec-harness <dbPath> [--project <key>]
  [--dry-run | --apply]` opens the old SQLite database read-only and never
  writes it.
- A missing flag is a preview (`dryRun` defaults to true); only `--apply` (or a
  verified-client `dryRun: false`) writes. The result lists imported profile ids,
  per-project gate/holdout/glob counts, and warnings.
- Imported cascades come first and existing candidates are kept as fallbacks;
  gates and protected globs are unioned monotonically. `externalSpecsBaseDir`
  is reported as a warning because the external OpenSpec root is host-owned, not
  a project-policy field.
- A real write requires a verified client (Settings UI) or an explicit CLI run
  outside a managed thread.

## 7. Boundaries

- Never mount orchestration-class skills (`interrogate`, `arena`, `swarm`,
  `poteto-mode`, `figure-it-out`) inside leaf worker nodes.
- Do not edit `bb-ui/` by hand; it mirrors BB's registry.
- Keep every production file under 500 lines and dependencies one-way:
  `lib/` -> `kernel/`; `host/` and `server/` stay below the UI layer.
- The repository is public: use neutral placeholders in fixtures and docs, never
  real machine paths or live BB identifiers.
