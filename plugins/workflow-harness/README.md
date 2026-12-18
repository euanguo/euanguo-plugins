# Workflow Harness (`bb-plugin-workflow-harness`)

A declarative workflow graph engine for [BB](https://getbb.app): a structured
authoring spec compiles into one normalized graph IR, five orthogonal node
primitives execute it, and a hard policy layer — not prompt text — decides what
may write to a checkout.

> **Status: M0 (anti-decay foundation).** The plugin loads, exposes its panel and
> settings section, and ships the two permanent gates below. The graph kernel,
> host physics, store, and action surface land in M1–M3.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin workflow-harness
```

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
