# Workflow Harness — Architecture

> Source of truth for this package. Any change to graph shapes, policy walls,
> storage, RPC/host contracts, agent surfaces, or `@bb-ui/*` wiring updates this
> file in the same change.

## 1. What this plugin is

A BB plugin that executes a declared workflow as a graph instead of a fixed
stage pipeline. The authoring surface is a structured spec; the execution
surface is a normalized graph IR. Everything that must not be bypassed — gate
proof, protected paths, read-only trees, real-human approvals — lives in host
code and fails closed. Models are workers and reviewers, never the enforcement
layer.

**Design invariants**

1. Data structures come first: graph IR, strongly typed conditions, and a
   `5 + 1` table schema are fixed before behavior.
2. Storage is minimal; domain invariants are not. Findings, wave plans, and
   scope decisions are reduced by pure functions in the kernel, not delegated to
   prompt discipline.
3. Boundaries are physical: `lib/` has no external dependency, `kernel/` never
   imports the BB SDK or SQLite (it talks through `ports.ts`).
4. Operations are idempotent: one run lock across `await`, SQLite transactions
   for atomic persistence, fencing tokens and a worktree registry for restart
   convergence.
5. Laziness is a feature: no handwritten expression parser, no YAML dependency,
   no pixel-coordinate layout, no untyped adapter ids.
6. Lessons live in structure: the structural wall and the dependency wall are
   part of `npm run check` from M0.

## 2. Milestones and budgets

| Milestone | Scope | Production LOC |
| --- | --- | ---: |
| **M0 · foundation** | Scaffold, registry, `bb-ui`, biome, dual strict tsconfigs, structural + boundary gates | ~600 |
| **M1-A · pure Layer 0** *(landed)* | Typed condition AST, graph IR, structured-flow compiler, four pre-proved builtin presets, static policy proofs, four-scope presets, monotonic policy merge, single-source action registry, full host RPC contract | ~5,200 |
| **M1-B · kernel + host + presets** *(landed)* | `kernel/` (run lock, five executors, mutation gate, finding reducer, heterogeneous broker), hardened `host/`, `server/` with the `5 + 1` tables, four-tier preset store, RPC/CLI/tools, and both flagship presets | within the 16,000 core / 6,000 host budgets |
| **M2 · canvas + dynamic synthesis** *(landed)* | Streaming DAG canvas, unified human gate on `@bb-ui/dialog`, capability/policy/preset settings, skeleton-first synthesis, graph patches, OpenSpec module | landed within the core budget |
| **M3 · UI alignment** *(landed)* | Canvas reads `run.status.graph`, hot-edit approval submits `editedGraph`, inline `pendingInteraction` gate card, living docs and skill | landed |
| **M4 · catalog + policy editing** *(landed)* | Live BB catalog pickers (`catalog.list`), project gate auto-detection (`policy.detect_gates`), editable global + project policy, preset DAG preview/node edit inside Settings, workbench project filter and in-page config dialog | landed within the core budget |
| **M5 · single-node packs + composer cascading picker** *(landed)* | First-class `node_pack.*` actions and a four-tier pack store, three builtin packs, the composer icon + two-column cascading popup (packs, whole presets, and one node lifted out of any preset), a pack manager with one-click node extraction, and the Wave 1 canvas polish | raised the ceiling once to `core` 17,800 / `host` 6,000 / total 24,200 |
| **M6 · three-space workbench** *(landed)* | `/workflow-harness` rebuilt as 运行 · 工作室 · 配置 with one header, a full-bleed canvas, an on-demand right drawer, inline graph approval, and a full-bleed studio. The two modal surfaces (`GraphApprovalDialog`, `PresetManager`, `NodePackManager`) were deleted, not relocated | landed inside the unchanged M5 ceiling |
| **M7 · dogfooding hardening** *(landed)* | Nine real-run findings fixed end to end: ignored-file drift false positives with named drift fields, zombie `running` runs after a rejected submission, live model resolution plus sync/async cascade fallback, exact reducer contracts in worker prompts, missing-gate warnings and approval-time policy refresh, `run.synthesize` target parity, compact catalog reads, CLI `--help`, and deduplicated slice rewrites with diff anchors in `run.status` | 122 production files; `core` 17,520 / `host` 4,960 / total 24,035 |

Measured after M7 over **122 production files**: `core` **17,520 / 17,800**,
`host/` **4,960 / 6,000**, total **24,035 / 24,200**, largest file **463 lines**,
**808** static imports across 4 layers with 0 cycles, and **280 tests in 82
suites**. M7 added the drift helper, the cascade fallback (sync and async), the
prompt output contract, and the approval-time checks without moving the
ceiling: the three duplicate `fingerprintDrifted` predicates became one
`diffTreeFingerprints`, the thread-reuse and spawn-cascade blocks are shared by
the agent and fan-out executors, `run.create` and `run.synthesize` share one
target schema, and the two pure-logic modules that shipped inside
`components/graph/` (`dag-layers.ts`, `graph-draft.ts`) moved to `hooks/`,
where the rest of the renderer-free UI logic already lives. Budgets are
enforced by `scripts/check-structure.mjs`: they ratchet down between milestones,
and M5 raised that ceiling exactly once for the new surfaces (recorded above
rather than hidden in a diff). The per-file wall never moved; the structural wall
is the reason the kernel cannot grow a 12,000-line `runtime.ts`.

## 3. Layers and the dependency wall

```text
lib/          Layer 0  pure domain: graph IR, spec compiler, policy, contracts
kernel/       Layer 1  pure graph engine: scheduler, executors, reducers, broker
host/         Layer 2  machine physics: hardened git, worktrees, gate runner
server/       Layer 3a thin BB adapters: store, action router, host port
components/   Layer 3b React UI on @bb-ui/* primitives
hooks/        Layer 3b renderer-free UI logic: catalog vocabulary, draft edits, DAG math
server.ts, host.ts, app.tsx        thin entry shells
```

`scripts/check-boundaries.mjs` enforces the direction:

| Layer | May import | Must never import |
| --- | --- | --- |
| `lib/**` | pure utility packages (`zod`) | `node:*`, `@get-bb/plugin-sdk*`, `better-sqlite3`, `react`/`react-dom`, any layer above |
| `kernel/**` | `lib/**`, pure utility packages | `node:fs`, `node:child_process`, `@get-bb/plugin-sdk*`, `better-sqlite3`, `react`, `host/**`, `server/**`, `components/**`, entry shells |
| `host/**` | `lib/**`, `node:*` | `@get-bb/plugin-sdk*`, `react`, `kernel/**`, `server/**`, `components/**`, entry shells |
| `components/**` | `lib/**`, `hooks/**`, `bb-ui/**`, `@get-bb/plugin-sdk/app`, `react` | `node:*`, `@get-bb/plugin-sdk` (root or non-`app`), `kernel/**`, `host/**`, `server/**`, entry shells |
| `hooks/**` | `lib/**`, `react`, `@get-bb/plugin-sdk/app` | `node:*`, `kernel/**`, `host/**`, `server/**`, `components/**` |

The same script rejects cycles across all production files and raw
`<button>` / `<input>` / `<select>` / `<textarea>` in `components/`: form
controls come from `@bb-ui/*`, and `@bb-ui/card` may be the clickable container.

## 4. Domain model — Layer 0

### 4.1 Authoring spec compiles to one graph

`WorkflowSpec` is what a person or an agent writes: structured `steps`,
`parallel`, and bounded `loop { maxVisits, until, body }`. `lib/compile-spec.ts`
turns it into a normalized `WorkflowGraph` with explicit `sequence` and
`loop_back` edges. Handwritten illegal cycles and forgotten edges stop existing
at the type level and at compile time.

### 4.2 Five orthogonal node primitives

| Primitive | Purpose |
| --- | --- |
| `agent` | One model worker with a capability profile, declared inputs, workspace mode, optional deterministic commit reducer, optional bounded thread reuse |
| `fanout` | Flat parallel items (arena, blind panel, parallel research) with join policy, optional pre-merge guard, optional worktree seeding |
| `host_exec` | Host-executed work: project gates (`fast` / `milestone` / `holdout`), read-only probes, git checkpoint/commit, worktree merge or cleanup, anti-goodhart scan, OpenSpec validate/archive |
| `human_gate` | `approve_graph`, `approval`, `clarification`, `p0_waiver`, `dispute`, `delivery_signoff`, `input_form` |
| `router` | Bounded branch selection over typed conditions, with `maxVisits` and an escalation policy |

`fanout` stays flat and purpose-built. Multi-wave dependency graphs grow through
a **graph patch**: a planner agent returns a typed `WavePlan` with one slice per
wave member, and the kernel compiles it into real nodes plus `host_exec` fast
gates, then writes a new `graph_version` atomically. Every patch re-passes the
full policy validation; completed upstream nodes never re-run.

### 4.3 One condition type, no expression parser

```ts
type Condition =
  | { kind: "allOf"; items: readonly Condition[] }
  | { kind: "anyOf"; items: readonly Condition[] }
  | { kind: "not"; item: Condition }
  | { kind: "cmp"; path: string; op: "eq" | "neq" | "gt" | "gte" | "lt" | "in" | "empty"; value?: unknown }
  | { kind: "has_open_findings"; minSeverity: "P0" | "P1" | "P2" }
  | { kind: "node_passed"; nodeId: NodeId }
  | { kind: "all_items_passed"; nodeId: NodeId };
```

It is ~80 lines, has no prototype-chain risk, and renders directly as readable
chips in the UI. An agent cannot produce a syntax error in a grammar that does
not exist.

### 4.4 Workspace modes

| Mode | Guarantee |
| --- | --- |
| `repo_tree_readonly` | Fingerprint before and after: non-ignored status, untracked content hashes, `.git` metadata hash. Ignored entries (`!!`) move `ignoredDigest` only, so a background dev server writing a `.gitignore`d WAL file or cache never looks like drift; real drift fails with the exact field list (`readonly_tree_drift (status, untracked, …)`). Honest label: this locks the repository tree, not an OS sandbox. |
| `worktree` | Isolated `git worktree` per execution item. |
| `scoped_inplace` | Shared checkout with statically non-empty, pairwise disjoint `allowedScope`, plus per-file post-submit hashes frozen at the frontier. |
| `shared_checkout` | Serial exclusive use; statically refused alongside any concurrent writer. |

### 4.5 Layer 0 module map (M1-A)

| Module | Responsibility |
| --- | --- |
| `lib/ids.ts` | Node, profile, preset, run, and artifact identifier regexes |
| `lib/canonical-json.ts` | Deterministic serializer for graph hashes and snapshots; rejects cycles, non-finite numbers, and functions |
| `lib/condition.ts` | Recursive `Condition` schema, pure evaluator, `Object.hasOwn` path walker that refuses `__proto__`, `constructor`, and `prototype` |
| `lib/domain-types.ts` | Workspace modes, run/node/worktree/artifact statuses, fingerprints, gate ledger, findings, review verdicts, wave plans, slice replans, capability profiles, and the one `diffTreeFingerprints` comparison every drift check uses |
| `lib/node-schemas.ts` | The five node primitives, input bindings, heterogeneity, fan-out join policies, host operations, human gates, routers |
| `lib/graph-ir.ts` | Graph/edge schemas, graph queries over nodes, and the mutating/delivery classifiers the policy uses |
| `lib/graph-query.ts` | Adjacency, reachability, Kahn topological order, exact dominators, path intersections |
| `lib/scope-glob.ts` | Conservative glob overlap and protected-path matching |
| `lib/flow-spec.ts` | The structured `steps` / `parallel` / `loop` / `branch` authoring schema |
| `lib/compile-flow.ts` | Deterministic compiler that derives every sequence and loop-back edge |
| `lib/compile-spec.ts` | Public compiler facade, preset schema, and the skeleton-id → builtin-preset map |
| `lib/policy-schema.ts` | Global/project/effective policy schemas, defaults, monotonic merge |
| `lib/policy-structure.ts` | Ids, entry, edge endpoints, references, reachability |
| `lib/policy-concurrency.ts` | Exclusive checkouts, dynamic/empty/overlapping scopes, protected globs |
| `lib/policy-delivery.ts` | Dominator and mutation-free-path proof for every delivery |
| `lib/policy.ts` | Policy facade, caps, Class-B skills, git/read-only/UI-only guards, and `missingGateTiersForGraph` (the draft-time warning for unconfigured gate tiers) |
| `lib/host-schemas.ts`, `lib/host-contract.ts` | Strict input/output schemas and the 25-method host RPC contract plus `jobProgress` / `gateProgress` signals; the three repository-document methods take an optional `subdir` (`workflows` \| `node-packs`) so packs add no new host method |
| `lib/default-profiles.ts` | Built-in capability profiles seeded into `wh_config` when absent |
| `lib/action-types.ts`, `lib/contracts-presets.ts`, `lib/contracts-node-packs.ts`, `lib/contracts.ts` | Single-source 35-action registry and the RPC contract derived from it with zero schema duplication |
| `lib/node-pack.ts` | `WorkflowNodePack` schema, the one-node graph compiler, the atomic-skill refusal, and the `node` / `node-run` / `preset` / `preset-node[-run]` mention wire format shared by the composer and the server |
| `lib/icon-names.ts` | One icon vocabulary for the SVG glyphs and for server-side mention rows |

A structured `loop` compiles to a router after the body by default; a loop with `preCheck` enters at the router first so a satisfied `until` skips the body entirely (used by the OpenSpec remediation loop). The router routes `until` to the exit and its loop-back edge re-enters the body head, so removing loop-back edges leaves a DAG. The policy additionally re-runs the delivery proof with each loop-back target as the dominator root, so a gate that only ran before the loop cannot authorize a commit on iteration two.

Concurrency is judged by reachability: two nodes with no path in either direction are potentially concurrent. This is deliberately conservative for mutually exclusive `branch` arms — serialize them with a router-to-router edge or use isolated worktrees when both arms write the same scope.

### 4.6 Findings and verdicts

`kernel/reducers/finding-reducer.ts` (~220 lines, pure) reduces a review verdict
atomically:

1. Silence never closes a finding: an open finding absent from `closures[]`
   stays open.
2. Cross-seat dedupe by chain key and `file:line ±5`; a seat claiming closure
   while another seat re-raises it keeps it open.
3. Promotion revokes a waiver: a waived P1 re-raised as P0 reopens automatically.
4. One dispute per artifact, enforced by the kernel.
5. It returns a boolean `effectivePassed`; routers read `has_open_findings(P1)`
   and never a single seat's `verdict` string.

### 4.7 Server adapters (M1-B)

| Module | Responsibility |
| --- | --- |
| `server/migrations.ts` | Append-only `5 + 1` schema migrations |
| `server/store-sqlite.ts` | `StorePort` over BB's synchronous SQLite handle, including synchronous helpers used by the agent-configuration hot path |
| `server/preset-store.ts` | Four-tier preset resolution, atomic writes, builtin fork refusal, dynamic-run promotion |
| `server/node-pack-store.ts` | The same four-tier resolution for single-node skill packs, including the repository tier through `subdir: "node-packs"` |
| `server/node-pack-actions.ts` | The five `node_pack.*` actions: list/get/save/delete and the one-node run compilation |
| `server/mention-provider.ts` | One `@` provider for packs, presets, and single preset nodes: bounded inline instruction blocks with fair per-skill budgeting (`read_file:` pointers when truncated) and exact `wh_launch` / `wh_inspect` instructions |
| `server/run-target.ts` | Best-effort host/environment/path/base-branch resolution shared by every run entry point |
| `server/store-paths.ts`, `server/atomic-json.ts`, `server/action-errors.ts` | Shared store identities, atomic JSON writes, and action error codes |
| `server/bb-adapters.ts` | Host RPC, thread spawn/send/output, UI gate input, skill pre-resolution, clock/hash/logger, one-time spawn nonce registry, and `resolveCandidate`: a 60-second-cached read of the live provider/model catalog that maps a profile candidate onto this host (exact, vendor-prefixed, or `provider:model`) and fails open when no catalog is reachable |
| `server/action-router.ts` | Single-source `WORKFLOW_ACTIONS` dispatcher for RPC, CLI, and tools; verified-client checks, fenced submissions, and the global-vs-project policy split |
| `server/bb-catalog.ts` | One defensive read of live BB projects, environments, providers, models, and skills for the UI pickers; every SDK area is optional. A `repoPath` scans OpenSpec changes by default and returns the resolved `openspecRoot`; `compact` drops descriptions and reasoning levels so the payload fits an agent-tool result |
| `server/agent-tools.ts` | The 3 task-level operator tools (`wh_inspect`, `wh_launch`, `wh_control`), upgraded `wh_status`, managed tools (`wh_submit_node`, `wh_request_gate`), implicit project/workspace context binding, and plain-text actionable errors |
| `server/agent-format.ts` | Compact plain-text/TOON formatters for runs, presets, packs, catalog slices, artifacts, policy, and profiles; detailed payloads over 4 KB spill to `<dataDir>/spills/` with 40-file pruning |
| `server/cli-register.ts` | `bb workflow-harness ...` command parsing over the same dispatcher; `--help` / `-h` / `help` / a bare invocation print the plugin summary and every usage line and exit 0, and a refusal is printed as `CODE: message` exactly once; help descriptors are one kebab-case top-level group per `cliPath` prefix because BB rejects any `commands[i].name` that is not `[a-z0-9-]+` |

`bb.agents.configure` is synchronous and has three tiers: side-chat forks and
historical/descendant managed threads get `wh_status` only; an active managed
node thread gets `wh_status`, `wh_submit_node`, and `wh_request_gate` only after
a valid one-time spawn nonce bound to `(runId, nodeExecId, visitIndex, attempt)`
or an already registered active `thread_id`; a regular human chat thread gets
`wh_inspect`, `wh_launch`, and `wh_control` plus the plugin skill. `pluginMetadata.runId`
alone never grants submission tools. The operator tools are structurally
UI-only-safe: `run.approve_graph`, `gate.*`, `artifact.waive`, global policy
updates, and `allowRelaxation` are absent, and `wh_control.set_project_gates` only
adds or tightens project gate commands through the same `policy.update` guard.
`catalog.list` takes optional `sections` (skipping unrequested SDK reads) and
`skillQuery`; `wh_inspect` returns compact TOON/line text by default and
`format="detailed"` spills oversized payloads to files instead of truncating.

## 5. Policy walls

Six host-physical invariants and one explicitly advisory guardrail. A soft
constraint is never described as a physical lock.

| # | Policy | Static entry check | Runtime check (fail-closed) |
| --- | --- | --- | --- |
| 1 | Zero-gate delivery lock | Every path to `git_local_commit`, `merge_worktrees`, or `merge_selected_worktree` is dominated by `host_exec(project_gates)` with no writer between | One `MutationGate` verifies executed count, command-set hash, tree fingerprint, exit code; unconfigured tier is `blocked_unconfigured` |
| 2 | `.git/` RCE hardening | Non-git directories refused for `worktree` and `repo_tree_readonly` | All git calls inject empty `core.hooksPath`, disable fsmonitor/untracked cache, `GIT_CONFIG_NOSYSTEM=1`, `--no-verify`; `.git` metadata snapshot compared before and after |
| 3 | Tier-1 redlines and checkout mutual exclusion | `allowedScope` may not cover protected globs; no unordered concurrent `shared_checkout`; concurrent `scoped_inplace` requires static, non-empty, non-overlapping scopes | A global checkout write lock serializes merges; per-file hashes re-verified at the frontier; merge re-scans protected globs and anti-goodhart rules |
| 4 | Read-only tree lock | No write operation or non-allowlisted command in `repo_tree_readonly` | Expanded fingerprint (non-ignored status, untracked content, `.git` metadata, external spec root); one byte of non-ignored drift rejects the submission and names the field list. Ignored content is compared only when a caller asks for it (`includeIgnored`), so a `.gitignore`d database WAL is never a false positive |
| 5 | Bounded loops and budgets | Removing `loop_back` edges leaves a DAG; every loop edge comes from a bounded router | The broker hard-caps total nodes, fan-out width, cost, and active duration (human waiting time excluded) |
| 6 | Real-human gate lock | `ui_only` gate kinds cannot be configured as `auto_if` or `chat_or_ui` | RPC handlers verify the caller is the client and the owner; thread-side gates go through the BB input request; waiving a P0 finding outside a real client is refused |
| 7 | Skill recursion guard (advisory boundary) | Orchestration-class skills (`interrogate`, `arena`, `swarm`) are rejected inside leaf nodes | CLI handlers refuse mutating commands from inside a managed thread; prompts open with a three-line host-precedence notice, explicitly marked advisory |

## 6. Persistence — `5 + 1` orthogonal tables

Implemented in `server/store-sqlite.ts` over BB's synchronous database handle;
the kernel only knows `StorePort`. The same store exposes synchronous run,
execution, and config reads so `bb.agents.configure` can authorize a thread
without an `await`.

1. `wh_runs` — project/host/environment identity, preset id and scope, graph
   version/hash/json, frozen policy snapshot, status, base and checkpoint SHAs,
   active duration, spend.
2. `wh_node_executions` — one row per node visit and attempt, plus one child
   row per fan-out seat (`parent_exec_id`, `item_key`), with fence token,
   thread/model/vendor/quota pool, workspace mode and path, scope JSON,
   before/after fingerprints, post-submit hashes, output and error. Parent
   attempts are unique per `(run_id, node_id, visit_index, attempt)`; child
   rows are unique per `(run_id, parent_exec_id, item_key)` among **live** rows
   (`status != 'stale'`), so a cascade replacement can take the seat of a stale
   failed attempt whose row stays behind as audit history.
3. `wh_artifacts` — typed payloads by kind and key.
4. `wh_events` — append-only audit stream, `UNIQUE(run_id, event_key)`.
5. `wh_run_worktrees` — registry of created worktrees and branches so crash
   leftovers and BB environments can be reconciled.
6. `wh_config` — global settings, capability profiles, cooldown pools, per
   project policy, preset index, managed-thread tombstones.

Concurrency: `withRunLock(runId)` serializes across `await`; `finalizeExecution`
wraps execution + artifacts + run + graph patch in one SQLite transaction. Every
dispatch increments a fence; a submit carrying a stale
`(nodeExecId, visitIndex, attempt, fence)` tuple is refused. Fan-out seats are
real child executions that settle through the normal submission path, so no
executor polls a thread under the run lock. Long host work
(jumbo builds, end-to-end holdouts) runs as `host_job.{start,poll,cancel}` plus
progress signals instead of holding a 30-minute RPC open.

## 7. Presets — one physical truth per scope

| Priority | Scope | Location | Behavior |
| ---: | --- | --- | --- |
| 1 | `builtin` | `presets/*.json` in the plugin (read-only) | Edit forks to a higher scope; mutation throws and names the writable scopes |
| 2 | `global` | `<storeDataDir>/presets/<id>.json` | Personal workflows across projects and hosts; atomic temp-file + rename |
| 3 | `project_external` | `<storeDataDir>/projects/<projectKey>/presets/<id>.json` | Project-specific, zero git footprint |
| 4 | `project_repo` | `<repo>/.bb/workflows/<id>.json` | Team-shared, versioned with the repository, written through the host RPC |
| — | `dynamic` | frozen into `wh_runs.graph_json` only | One-off synthesized graph; promotable to any writable scope above |

Five presets ship builtin: `tdd-bugfix` (reproduce, fix, gate, blind review,
bounded remediation, milestone gate, local commit), `arena-interrogate` (two
heterogeneous candidate worktrees, host-verified reproduction probes, a
cross-judge winner, merge, cleanup), `research-rfc` (read-only parallel
investigation and synthesis), `openspec-delivery` (multi-wave OpenSpec
delivery with post-approval slice expansion, guarded worktree merge barriers,
and a pre-checked remediation loop), and `poteto-engineering` (adaptive pstack
engineering workflow with a dynamic `route_execution` branch choosing single-wave
TDD or multi-wave parallel Wave DAG after design approval, followed by blind
blast-radius/simplicity review, bounded remediation, comment-stripping polish,
milestone gates, and UI sign-off). `presets/default-profiles.json` seeds the
six capability profiles.

Two run entry points exist and both end in the same approval drawer:

- `run.create({ presetId, presetScope, startFromNodeId, diffBaseRef, projectId,
  projectKey, repoPath, environmentPath, environmentId, hostId, originThreadId,
  runInput })` freezes the resolved preset's compiled graph (or its Layer-0
  `sliceGraphFromEntry` suffix starting at `startFromNodeId`, with soft upstream
  references rewritten audibly and `diffBaseRef` / `merge-base` anchored at
  `startRun`) plus its effective policy snapshot. Illegal mid-graph entries
  (bypassing `project_gates`, inside a loop body, or empty pre-check loops) fail
  closed before the run is created.
- `run.synthesize({ projectId, environmentPath, request, spec, basePresetId,
  basePresetScope, startFromNodeId, diffBaseRef })` compiles a real AI-authored
  `WorkflowSpec` or slices an existing preset into a dynamic draft frozen in
  `wh_runs` only (no hardcoded skeleton table).

When a workflow preset is mentioned in chat, `server/mention-provider.ts` emits
an entry routing table computed by `inspectEntryPoints(graph, policy)` so the
chat AI inspects conversation context and git state read-only and routes directly
to a full run, a mid-graph `startFromNodeId` run, or a single-step pack, with
human approval still enforced in the canvas. Wave expansion (`expand_wave_plan`)
splices slices *after* an immediate `approve_graph` gate, inherits coder skills
and upstream design inputs via `waveSliceDefaults`, and auto-generates a
`host_exec(merge_worktree)` barrier (guarded by `verifyWorktreeCandidate` +
`verifyPostMerge` and enforced statically by `ORPHAN_WORKTREE_WRITER`) for every
layer containing `worktree` slices. Branch reconvergence is handled deterministically
by `computeLiveNodes` in `kernel/state.ts` and dominator-based `areMutuallyExclusive`
in `lib/graph-query.ts`.

`storeDataDir` is BB's plugin storage directory
(`bb.storage.experimental_directory()`). Resolution merges the four tiers by id
and reports `contentHash` plus `overriddenScopes`, so the UI can show exactly
which lower scope a preset shadows. `promoteRunToPreset` turns any frozen run
graph into a preset in `global`, `project_external`, or `project_repo`.

Capability profiles follow the same global → project inheritance. Hard policy
inherits monotonically: a project policy may only tighten the global one
(extra protected globs, lower budgets, more `ui_only` gates). Loosening requires
an explicit, visibly flagged unlock. Starting a run freezes the resolved preset,
graph hash, and policy snapshot, so later preset edits never touch live or
archived runs.

### 7.1 Single-node skill packs (M5)

A single-node skill pack is one runnable node bundled with its own skills,
instructions, profile, and workspace policy. It is a first-class document, not a
one-step preset:

| Priority | Scope | Location |
| ---: | --- | --- |
| 1 | `builtin` | `node-packs/*.json` (read-only) |
| 2 | `global` | `<storeDataDir>/node-packs/<id>.json` |
| 3 | `project_external` | `<storeDataDir>/projects/<projectKey>/node-packs/<id>.json` |
| 4 | `project_repo` | `<repo>/.bb/node-packs/<id>.json` |

Resolution, atomic writes, overwrite refusal, and the builtin read-only fork
message all mirror the preset store, and the repository tier reuses the same
host RPC trio with an added `subdir: "node-packs"`, so no new host method and no
second containment implementation exist. That one field keeps the strict
`^[a-z][a-z0-9_-]{0,47}$` filename grammar and the realpath/symlink fence for
both directories and nowhere else.

Five packs ship builtin: `research` (read-only multi-source investigation),
`code-review` (read-only review with P0/P1/P2 evidence), `parallel-research`
(two read-only seats collected by the engine, hence `executionMode: "harness_run"`),
`poteto-architect` (read-only first-principles domain modeling and verifiable
unit planning), and `poteto-simplify` (behavior-preserving comment stripping
and redundancy removal). A pack carries `executionMode`:

- `inline` — the mention resolves to a bounded instruction block carrying the
  node's instructions and every bundled `SKILL.md` (16,000 characters total,
  3,500 per skill), so a single chat turn really follows the whole pack.
- `harness_run` — the mention resolves to one exact
  `wh_launch({ "mode": "node_pack", ... })` invocation; the engine opens a normal
  `awaiting_graph_approval` run.

`node_pack.run` compiles the pack into a one-node `WorkflowGraph`, validates it
against the project's **effective** policy, and freezes it exactly like
`run.create`, so a single-node run can never bypass a project wall or a
`ui_only` lock. `fromPreset: { presetId, presetScope, nodeId }` runs one node
lifted out of any preset through the same path. A lifted node drops input
bindings that pointed at sibling nodes (`node_output`, per-visit git diffs) and
refuses shapes that need a whole graph (fan-out items from another node's
output, worktree merges that need their own gate proof), so a mid-workflow step
is either honestly runnable alone or refused with a named reason.

`node_pack.save` and `node_pack.run` both re-run `assertNodePackAtomicSkills`:
`interrogate`, `arena`, `swarm`, `poteto-mode`, and `figure-it-out` (including
`plugin:arena` / `poteto_mode` spellings) are refused on a leaf, so a pack can
never recurse into orchestration.

`preset.list` now carries `nodeCount` plus a capped `nodes` summary (id, label,
kind, profile, skillCount, skills, workspaceMode). The composer cascades over
that summary with zero network reads on hover, and its search box matches
internal node labels across every preset.

### 7.2 Composer icon and cascading picker (M5)

`app.composer.customize` registers one tiny eager action button (the workflow
mark) and one lazy popup body, so the icon mounts with no flicker and the
cascading surface never enters the entry bundle. `⌘⇧W` and the composer `+` menu
open the same popup.

The popup is a two-column native surface: left, every pack and preset grouped by
tier (`当前项目` → `全局` → `内置`) with a search box and a 全部/单节点/工作流
filter, rows drawn as borderless palette rows (`rounded-md px-2 py-1.5`, muted
hover, `bg-muted` when active) instead of a stack of bordered cards; right, the
focused item in detail. Clicking a pack inserts its pill and closes; clicking a
preset **selects** it, so its steps appear on the right with `插入单步` and an
engine trigger per runnable node — inspecting a workflow can never close the
popup by accident. Every insertion closes the popup *before* it focuses the
composer, so the caret lands in the composer instead of in a popup that is about
to unmount. Every insertion is one mention pill whose
wire id is produced by `encodeWorkflowMentionId`, and the host namespaces it as
`workflow-harness:<id>`.

The server side is one `@` provider: search lists packs first, then presets, and
`resolve` turns the exact same wire id into either the bounded inline skill
bundle or the precise `node_pack.run` / `run.create` invocation. Missing skills
are listed by name as unresolved instead of being hallucinated, and a missing
project or skill port degrades to that same honest list rather than throwing.

Settings gets a second library under the 预设 tab: `单节点技能包` lists the four
tiers, authors a pack with the live profile selector, workspace selector, and
`SkillPicker`, forks it into any writable tier, and deletes the shadowing copy.
`PresetManager` gains `提取为单节点`, which saves the selected agent/fan-out node
as a standalone pack (`<presetId>-<nodeId>`, bounded to 48 characters so the
repository tier's stricter grammar also accepts it) into the chosen tier.

## 8. The three-space workbench

`/workflow-harness` is one page with one header and three spaces, plus a
`subPath` route per space so browser Back and a deep link both work:

| Space | `subPath` | What it is |
| --- | --- | --- |
| 运行 | `""`, `run/<id>` | The run rail, one full-bleed canvas, an on-demand drawer |
| 工作室 | `studio`, `studio/preset/<id>`, `studio/pack/<id>` | The two libraries and their full-bleed editors |
| 配置 | `config` | Capability profiles and the hard policy |

The header is one `border-b border-border px-4 py-2` row with the project
switcher on the left (it drives all three spaces), a three-tab segmented
switcher in the middle, and `+ 新建运行` plus a refresh icon on the right. The 运行 tab wears a subtle numeric badge when
runs are waiting on a person, so "anything for me?" is one glance.

**Cold start.** Zero runs renders a `max-w-4xl` quick-start stage instead of an
empty rail: one goal box that drafts a graph (`run.synthesize`), the template
grid, and the single-node packs, with the one fact worth knowing — every pack is
also reachable from any chat composer.

**Run space & mobile responsiveness.** On desktop (`>= 768px`), a `w-60` rail
(four filter pills, borderless hover rows, no lifecycle buttons to mis-click
while scrolling) sits beside a full-bleed canvas. On mobile (`< 768px`), the
rail collapses into a top run-switcher bar so the canvas keeps 100% width,
`WorkflowDagCanvas` automatically defaults to vertical (`TB`) layout with the
minimap hidden and 40px coarse-pointer hit targets on midpoint `(+)` triggers,
and `WorkflowComposerPopup` switches from two-column side-by-side into a
two-step list ↔ detail drill-down. Scoped `.wh-root` CSS guards coarse-pointer
16px input font sizing, `overscroll-behavior: contain`, `touch-action: none` on
the canvas pane, and `env(safe-area-inset-bottom)` clearance. The bar above the
canvas is the whole signature surface during approval: run title, status, tier,
a live policy-proof shield (`通过策略校验` / `N 条策略违规` with the violation
list one click away), `另存为预设`, and `▶ 批准并启动` (or `应用修改并启动` when
the draft is dirty), which calls `run.approve_graph({ runId, graphHash,
editedGraph? })` and `run.start` in one click. After approval the same bar
carries the four operator moves and, when a gate is open, a prominent
`处理门禁`.

**The drawer.** Selecting a node renders `WorkbenchDrawer` — a `22rem` right
sibling on desktop (`md:`) and an overlaid bottom sheet with a tap-to-close
backdrop on mobile (`< md`), with a `×` button and an `Esc` handler, only while
something is selected. In approval it holds `NodeEditDrawer`; in monitor mode
it holds `NodeInspectorPanel`. Nothing in the run space opens a second window.

**Progressive disclosure in the inspector.** Execution history, fan-out seats,
the gate ledger, open findings, and artifacts each render only when they carry
signal. A node that has not run yet shows its parameters and stops; there is no
"没有检查账本" sentence describing an absence.

**Studio.** The gallery lists both libraries behind one search box and one
`全部 / 工作流模板 / 单节点技能包` filter. A workflow opens a full-bleed authoring
page (inline title and id, target tier, live policy badge, `保存` / `Fork 到该层`,
`▶ 试跑`, `删除` for writable tiers) whose canvas is the page and whose node
edits happen in the same drawer, with one-click `提取为独立单节点`. A single-node
pack opens its own calm form: identity, two execution-mode cards
(`轻量直驱` vs `引擎托管`), kind/profile/workspace, the live `SkillPicker`, and a
`rows={8}` instruction box.

**Config.** `WorkflowSettingsSection` gained an `embedded` prop: inside the
Workbench it drops the outer `<SettingsSection>` header and reuses the header's
project switcher; inside BB's global Settings it keeps the header and offers
`前往工作室编排工作流与单节点 ↗`. Presets and packs left Settings entirely.

## 9. Canvas, inspector, and human gates

The canvas is `@xyflow/react` (MIT) with geometry from `@dagrejs/dagre` (MIT),
kept in one pure module (`components/graph/flow-layout.ts`): only forward edges
enter the rank graph, so a `loop_back` can never bend the ranks, and cards carry
fixed footprints so the same graph always lays out identically. `loop_back`
edges are lifted out as numbered outer lanes, drawn as dashed amber arcs outside
the graph bounds with a visit-cap badge.

**A pre-check loop body hangs off its router.** `findLoopOnlyBranches` (in
`dag-layers.ts`, shared by both layout modules) finds every node that has no
forward predecessor and whose only way in is a router's `loop_back`, then walks
`sequence` edges until the chain closes back onto that router. The shipped
`openspec-delivery` graph is the case that matters: `remediate` had zero
forwards-in-edges, so stripping `loop_back` floated the whole remediation chain
onto rank 0 beside `spec_review`. The rank graph now omits the body's closing
edge `tail -> router` and adds a **layout-only** `router -> head` edge, so the
main spine stays one straight row and `remediate → reverify_gates →
blind_review_again` sits underneath the router. The body's declaration order is
moved after the spine, because Dagre breaks a sibling tie by declaration order
and would otherwise put the retry branch on the top row. Loop bodies are returned
as `returnEdges` (drawn as one outer amber lane) and `branchEdges` (a dashed
`修复分支 · 最多 N 轮` hop from router to head).

**The first frame is readable, not complete.** `fitViewport` is the whole-graph
fit — padding, cap, centre — and the toolbar's `适配全图` still uses it. The
initial frame is `initialViewport`: a graph whose whole fit lands at ≥ 0.62×
opens framed; a wider one (fourteen nodes across eleven ranks is ~3800px and
fits at 0.27×) opens at `READABLE_ZOOM` 0.78× anchored on the first
`awaiting_human` / `running` / `failed` node, else the entry node. Cards are
razor-sharp on first glance, the minimap and `适配全图` show the whole pipeline,
and nobody reads a pipeline as a thumbnail.

**The 360px thread tab** renders `computeStepTimeline`, not raw ranks: the main
spine from `entryNodeId`, each loop body indented right under the router that
owns it behind a `↺ 循环修复分支 · 最多 N 轮` header, then the rest of the spine.
`computeDagLayers` stays the honest forward walk — a loop body really has no
forward predecessor — so its unit tests and the `并行 · N 步` grouping are
untouched.
Each canvas owns its own `ReactFlowProvider`, and wheel zoom is enabled only for
the full Workbench surface — dialogs, settings, and the 360px thread tab never
trap scroll. The CLI preview remains a fifteen-line topological walk over the
same graph IR.

`minZoom={0.1}` matches the compact fit floor instead of clipping tall graphs,
and `proOptions={{ hideAttribution: true }}` keeps the surface clean. React Flow
stamps its own `.light` / `.dark` word on the canvas root and would force
`.light` inside a dark BB shell, so `useDocumentTheme` mirrors BB's real
`<html class>` onto `colorMode` with a `MutationObserver`: the CSS re-anchor and
that attribute always agree, whatever skin (including a third-party one) is
installed.

`connectedNeighborhood` spotlights the hovered node's whole lineage and fades
unrelated branches, and `fitBounds` extends the frame over the outer loop lanes
(`+46 + 26·lanes` in LR, `+48 + 28·lanes` in TB) so a retry arc and its visit-cap
pill can never clip. The 360px thread tab renders the same graph as a vertical
step stream (`WorkflowStepList`) instead of a canvas too small to read: one status
rail, `并行 · N 步` headers on layers that really fan out, and the one direct
action each status admits (child thread, gate, retry).

**The canvas is rendered from `run.status.graph`.** There is no in-memory graph
cache and no preset-graph fallback: a page reload, a `run.create` from a custom
preset, a dynamic `expand_wave_plan` patch, and the hot-edited approval all show
the same graph the engine holds. `useWorkflowQuery` drops its data when the
input key changes, so switching runs can never paint the previous run's nodes.

**Safe hot edit** replaces a fragile edge-dragging editor:

1. Skip/rewire an optional node (greyed out when a downstream `node_output` or a
   required gate depends on it) and re-run the static policy proof.
2. Hot-edit parameters, profiles, skills, and fan-out seats in the right-hand
   drawer beside the canvas, with live policy validation.
3. Insert a node into one exact transition: every forward edge carries a midpoint
   `(+)` that opens an inline menu headed with both node labels (never raw ids),
   listing the live Single-Node Skill Packs under `单节点技能包` above the four
   `基础节点` primitives. Picking a pack clones it through
   `clonePackNodeForGraph` so its id cannot collide with the graph's own, then
   `insertNodeOnEdge` splices the edge, keeps the incoming half's label, rewires
   a router that routed straight at the old target, and re-proves the graph
   before the drawer paints it.
4. Save the draft as a preset, optionally under a new preset id, into `global`,
   `project_external`, or `project_repo`.

Approval itself calls `run.approve_graph({ runId, graphHash, editedGraph })`
when the draft differs from the frozen graph. The engine re-validates the edited
graph, increments `graph_version`, recomputes the hash, and executes that graph.

The node inspector shows the real execution metadata `run.status` returns
(`providerId`, `model`, `vendorFamily`, `quotaPoolKey`, `fence`, `error`,
`outputSummary`), links fan-out seat rows through `parentExecId`, and filters
artifacts by `nodeExecId` or the `<node>:` key prefix so `wave_plan` is visible
and findings never mix across unrelated nodes. Retry is enabled only for a
failed latest visit and reports a server refusal instead of swallowing it.

**Human gates.** The `@bb-ui/dialog` drawer handles every gate kind, renders
JSON-schema `formSchema` properties as text / switch / enum fields, resets its
draft when the `(runId, nodeId, artifactId)` target changes, and gates a P0
waiver behind a mandatory reason. `app.slots.pendingInteraction` registers
`workflow-harness-gate`: a `bb.ui.requestInput` request whose payload names
`runId`, `nodeId`, optional `visitIndex`, `gateKind`, `policy`, and `label`
renders an inline approve / reject / answer card that resolves through the same
verified-client RPC.

Both drawers use an `@container` shell so their two-column desktop layouts
(`@min-[52rem]`, `@min-[36rem]`) actually apply.

**Live catalog, zero typed ids (M4).** `catalog.list` is a read that unions the
BB SDK (`projects`, `environments`, `hosts`, `providers` + `models`, `skills`)
with the host's OpenSpec list, degrading to empty arrays whenever an SDK area is
absent. `components/ui/catalog-pickers.tsx` renders it through `@bb-ui/select`
only: `ProjectSelect` (with an optional 全部项目 / 全局配置 sentinel row),
`EnvironmentSelect` (name + base branch of the chosen project),
`ProviderModelPicker` (provider → model → reasoning level, with a custom
fallback), and `SkillPicker` (leaf skills only, orchestrator-class skills
filtered out). The pure label/resolution/gate-text logic lives in
`hooks/catalog-logic.ts` so it is unit-tested without a renderer, and one
`GATE_KIND_LABELS` map means no raw gate enum string reaches the UI.

`useWorkflowCatalog` never subscribes to `workflow-harness` `state_changed`
ticks: a model list is a host read, so running workflows cannot spam it. Read
RPCs (`artifact.read`, `preset.get`, `preset.validate`, `policy.detect_gates`) go
through a non-invalidating `read()` path that leaves the mutation `pending`
indicator alone and does not refetch every mounted query.

**Policy editing.** `WorkflowSettingsSection` keeps one scope bar for 能力画像 and
硬安全策略: 全局配置 edits the global floor, and a live BB project adds its
`project_external` / `project_repo` tiers plus gate auto-detection. `policy.update` accepts `{ global }` (verified client RPC only,
`FORBIDDEN_GLOBAL_POLICY_UPDATE` otherwise) alongside the unchanged
`{ projectId, project }` overlay, which keeps the monotonic merge and the
`FORBIDDEN_POLICY_RELAXATION` guard. `policy.detect_gates` maps the host's
detected tiers into `fast` / `milestone` / `holdout` command lists plus the files
they came from, so a project gate editor starts from the repository's own
scripts. Presets and packs are not in Settings any more: the studio owns them, and
`WorkflowSettingsSection`'s non-embedded form links there with
`前往工作室编排工作流与单节点 ↗`.

`server.ts` resolves the active BB host on startup (`resolveHostId`), so
host-side reads work before any run has named a host instead of waiting for
`host_unresolved` to be replaced by a run creation.

UI constraints: `@bb-ui/dialog` (never the mirror `sheet`, which lacks the
responsive drawer shell), `@bb-ui/card` for clickable rows, `@bb-ui/badge`,
`@bb-ui/button`, `@bb-ui/settings-section` for settings rows, no raw form
controls, and no `h-auto` / font overrides on `@bb-ui/*` controls.

## 10. Gates and commands

```sh
npm run typecheck        # tsc --noEmit
npm run typecheck:strict # exactOptionalPropertyTypes + noUncheckedIndexedAccess over lib/kernel/host/server
npm run lint             # biome
npm run lint:boundaries  # dependency wall + structural wall
npm run test             # 280 tests: gate fixtures, condition/compiler, adversarial policy, contracts, catalog, node packs, mention wire format, flow layout + loop branches + initial viewport, dogfooding regressions
npm run build            # bb plugin build .
npm run check            # all of the above
```

`typecheck:strict` deliberately covers the hand-written source layers and the
entry shells, not the generated `bb-ui/` mirror: the mirror is never edited by
hand and must stay byte-identical to BB's registry.

## 11. Public-repository hygiene

This repository is public. Fixtures, docs, and tests use neutral placeholders
(`acme-app`, `proj_sample0001`, `/repos/acme-app`) and never real machine paths,
live BB identifiers, private remotes, or internal project names.
`npm run check:sanitize` enforces it.

## 12. Dogfooding hardening — the nine findings

One table, one row per real-run failure, so a regression has a name to fail on.
`test/dogfood-fixes.test.ts` covers every row.

| ID | Failure seen in a real run | Fix |
| --- | --- | --- |
| **P0-1** | A background dev server wrote a `.gitignore`d WAL file and every read-only agent plus the gate ledger failed with a bare `readonly_tree_drift` | `statusDigest` hashes only non-ignored status records; one `diffTreeFingerprints` (default: status/untracked/gitMeta/externalSpec) replaces three duplicate predicates, and a failure now names the fields: `readonly_tree_drift (status, untracked)`; `stale_ledger_fingerprint` gets the same detail |
| **P0-2** | `wh_submit_node` rejected a submission that settled the node `failed`, so `driveRun` was skipped and the run stayed `running` forever | The tool drives the engine when the execution settled (`accepted || status === "failed"`); a fenced-out `stale_fence` still does not drive |
| **P0-3** | A builtin profile named `pi/deepseek-v4.1-flash-free` / `claude-code/claude-sonnet-4-5` on a host that prefixes model ids or lacks the provider: the spawn either threw or failed asynchronously after `thread.start`, hiding the real cause | `WorkflowThreadPort.resolveCandidate` reads the live catalog (60 s cache, fail-open without one); `spawnWithCascade` retries down `modelCascade` on an unresolvable candidate or a spawn throw; `failExecutionByThread` cascades an async `thread.failed` — an agent gets `bumpRetryAllowance` + `node_cascade_fallback`, a fan-out seat gets a `stale` row + a `${parent}:${item}:fb${n}` replacement + `fanout_seat_cascade_fallback`, and the join ignores stale rows. Event listeners now keep the richest provider error text |
| **P0-4** | `plan_waves` workers burned a dozen tool calls reading plugin sources to discover the `commitReducer` JSON shape | `compilePrompt` emits an `# Output Contract` before `# Submission`: the exact `WavePlan` / `ReviewVerdictOutput` / `SliceReplan` shapes, their superRefine rules, the registered `profile` ids, and any node `outputSchema` |
| **P0-5** | A graph with `project_gates` was approved against an empty `policy.gates`, and project policy edited after `run.create` never reached the draft | `missingGateTiersForGraph` is reported by `run.create` / `run.synthesize`, the canvas shows an amber warning with one-click gate detection, and `run.approve_graph` refreshes the draft's policy snapshot while it is still `awaiting_graph_approval` |
| **P1-6** | `run.synthesize` rejected `projectKey` / `hostId` / `environmentId` / `originThreadId` / `runInput` / `title` and demanded `projectId` + `environmentPath` even when the caller carried them | One strict `RunTargetInputSchema` is shared with `run.create`; both actions auto-fill project/environment from the caller and merge `runInput` with `{ task, request }`. `projectPolicy` stays strictly rejected |
| **P1-7** | `catalog.list` returned >12 KB and defaulted `includeOpenSpec` to false even with `repoPath` | A `repoPath` scans OpenSpec by default and returns `openspecRoot`; `compact` (the agent-tool default for this action) drops descriptions and reasoning levels |
| **P1-8** | `bb workflow-harness --help` failed with `UNKNOWN_COMMAND: UNKNOWN_COMMAND: --help` | `--help` / `-h` / `help` / bare argv print the summary and every usage line and exit 0; refusals print `error.message` once, since the error already carries `CODE: ` |
| **P2-9** | Mid-graph slicing emitted duplicate rewrite notices, and `run.status` hid the diff anchor | `waveSliceDefaults.inheritInputsFrom` pushes `dropped_slice_inherit`, notices are deduplicated by `(nodeId, kind, targetNodeId)`, and `run.status` / `run.list` carry `projectId`, `baseBranch`, `baseSha` |
