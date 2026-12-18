# Workflow Harness (`bb-plugin-workflow-harness`)

A declarative workflow graph engine for [BB](https://getbb.app): a structured
authoring spec compiles into one normalized graph IR, five orthogonal node
primitives execute it, and a hard policy layer — not prompt text — decides what
may write to a checkout.

> **Status: M5.** The typed condition AST, graph IR, structured-flow compiler,
> static policy proofs, pure graph kernel, hardened host physics, real SQLite
> `5 + 1` store, four-tier preset **and single-node skill pack** libraries, the
> composer cascading picker, streaming DAG canvas with Safe 3-Control hot
> editing, human-gate drawer and inline gate card, settings surface, and
> RPC/CLI/agent tools are landed. Covered by real SQLite, auth-matrix, and
> real-git end-to-end tests.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin workflow-harness
```

## What ships

- **Five built-in presets**: `tdd-bugfix`, `arena-interrogate`, `research-rfc`,
  `openspec-delivery`, and `poteto-engineering`, plus capability profiles in
  `presets/default-profiles.json`.
- **Four writable tiers**: `builtin` < `global` < `project_external` <
  `project_repo`, with dynamic run graphs promotable into any writable tier.
- **Five built-in single-node skill packs**: `research`, `code-review`,
  `poteto-architect`, and `poteto-simplify` inline their bundled skills into one
  turn; `parallel-research` runs as a one-node engine fan-out. Packs live across
  the same four tiers as presets.
- **Composer picker**: one icon (or `⌘⇧W`) opens a two-column popup with every
  pack and preset by tier; a preset cascades open so any single step can be
  inserted inline or run on the engine alone.
- **Smart entry routing & mid-graph slicing**: `run.create` freezes a preset's
  full graph or a policy-proved mid-graph suffix (`startFromNodeId` +
  `diffBaseRef`); `run.synthesize` compiles real AI-authored `WorkflowSpec`
  graphs or sliced presets; `node_pack.run` freezes one-node graphs. All land in
  the same pre-approval drawer.
- **Adaptive single/multi-wave `poteto-engineering`**: routes dynamically after
  design approval between single-wave TDD and a multi-wave parallel Wave DAG
  spliced after `approve_wave_plan`, with automatic guarded `merge_worktree`
  barriers for isolated slices.
- **Safe 3-Control hot edit**: skip/rewire optional nodes, edit parameters and
  fan-out seats, or save the draft as a preset. Approval submits the edited graph
  itself, so what the person approved is what executes.
- **Inline human gates**: `bb.ui.requestInput` requests rendered with
  `workflow-harness-gate` show an approve/reject/answer card in the thread.

## Layer 0 (M1-A)

`lib/` is a pure, dependency-light domain layer: `zod` plus sibling files, no
Node, BB SDK, SQLite, or React. `compileWorkflowSpec` turns structured
`steps`/`parallel`/`loop`/`branch` blocks into a normalized graph with derived
`sequence` and `loop_back` edges; `validateGraphAgainstPolicy` proves the
zero-gate delivery lock with exact dominators, refuses concurrent checkout
writers and overlapping `scoped_inplace` scopes, bounds loops, rejects
orchestration skills in leaves, and keeps `ui_only` gate kinds un-downgradable.
`WORKFLOW_ACTIONS` is the one table from which the RPC surface is derived.

## Gates that ship from M0

Both run inside `npm run check` and cannot be bypassed by a package-local
exception list.

| Gate | Script | What it enforces |
| --- | --- | --- |
| Structure | `scripts/check-structure.mjs` | No production `.ts`/`.tsx` file over **500 lines**, zero exemptions. Partitioned budgets: `core` (`lib/`, `kernel/`, `server/`, `components/`, entry shells) ≤ 17,800, `host/` ≤ 6,000, total ≤ 24,200. Currently **17,522 / 4,960 / 24,037** over 122 production files, max file **463**. |
| Boundaries | `scripts/check-boundaries.mjs` | Four layers, strictly one direction. `lib/` → `kernel/` → `host/` (and `server/`) → `components/`, no reverse imports, no cycles, no raw form controls in `components/`. Currently **808 static imports, 4 layers, 0 cycles**. |

`bb-ui/`, `dist/`, `node_modules/`, `test/`, and `scripts/` are mirrors, output,
fixtures, or the gate itself, so they are excluded from both walls.

## Development

```sh
cd plugins/workflow-harness
npm install
npm run check          # typecheck, strict typecheck, biome, both gates, tests, build
npm run lint:boundaries
```

## Layout

```text
lib/          # Layer 0 — pure domain: graph IR, policy, contracts (no Node, no SDK, no React)
kernel/       # Layer 1 — pure graph engine (no SDK, no SQLite)
host/         # Layer 2 — machine physics: git hardening, worktrees, gates
server/       # Layer 3a — thin BB server adapters (store, RPC, CLI)
components/   # Layer 3b — React UI on @bb-ui/* primitives
hooks/        # Layer 3b — renderer-free UI logic: RPC query/mutation surface, draft edits, DAG math, catalog vocabulary
presets/      # built-in preset JSON and default capability profiles
node-packs/   # built-in single-node skill packs
server.ts / host.ts / app.tsx   # thin entry shells
skills/       # chat operator skill
scripts/      # the structural and boundary gates
```

The test suite is **280 tests across 82 suites** (`npm run test`), all on real
SQLite, real git fixtures, and a pure Dagre layout module.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the domain model, policy
walls, storage schema, and milestone plan.
