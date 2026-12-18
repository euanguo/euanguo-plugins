# Workflow Harness (`bb-plugin-workflow-harness`)

A declarative workflow graph engine for [BB](https://getbb.app): a structured
authoring spec compiles into one normalized graph IR, five orthogonal node
primitives execute it, and a hard policy layer — not prompt text — decides what
may write to a checkout.

> **Status: M1-A (pure Layer 0).** The typed condition AST, graph IR, structured
> flow compiler, Mermaid export, four pre-proved skeletons, static policy proofs,
> monotonic policy merge, single-source 27-action registry, and the full host RPC
> contract are landed and covered by adversarial tests. The kernel, host physics,
> store, and runnable presets land in M1-B; the canvas in M2.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin workflow-harness
```

## Layer 0 (M1-A)

`lib/` is a pure, dependency-light domain layer: `zod` plus sibling files, no
Node, BB SDK, SQLite, or React. `compileWorkflowSpec` turns structured
`steps`/`parallel`/`loop`/`branch` blocks into a normalized graph with derived
`sequence` and `loop_back` edges; `validateGraphAgainstPolicy` proves the
zero-gate delivery lock with exact dominators, refuses concurrent checkout
writers and overlapping `scoped_inplace` scopes, bounds loops, rejects
orchestration skills in leaves, and keeps `ui_only` gate kinds un-downgradable.
`WORKFLOW_ACTIONS` is the one table from which the RPC surface is derived.

## Gates that ship with M0

Both run inside `npm run check` and cannot be bypassed by a package-local
exception list.

| Gate | Script | What it enforces |
| --- | --- | --- |
| Structure | `scripts/check-structure.mjs` | No production `.ts`/`.tsx` file over **500 lines**, zero exemptions. Partitioned budgets: `core` (`lib/`, `kernel/`, `server/`, `components/`, entry shells) ≤ 16,000, `host/` ≤ 6,000, total ≤ 22,000. |
| Boundaries | `scripts/check-boundaries.mjs` | Four layers, strictly one direction. `lib/` → `kernel/` → `host/` (and `server/`) → `components/`, no reverse imports, no cycles, no raw form controls in `components/`. |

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
server.ts / host.ts / app.tsx   # thin entry shells
skills/       # chat operator skill
scripts/      # the structural and boundary gates
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the domain model, policy
walls, storage schema, and milestone plan.
