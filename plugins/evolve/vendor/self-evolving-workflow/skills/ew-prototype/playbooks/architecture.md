# Architecture Prototype Playbook (`arch`)

Use this playbook to answer system-topology, tech-stack, data-pipeline, or core logic questions with quantitative scoring, codebase boundary grounding, and minimal runnable Spikes before locking ADRs for `ew-blueprint`, `ew-analyze`, or `ew-plan`.

## Step 1: Boundary Triage & Existing Code Scan

1. **Check refactoring vs architecture selection boundary**:
   - If the request targets an **established codebase** solely to eliminate shallow modules or refactor internal seams without changing technology stacks, recommend `/ew-odyssey --mode arch` instead.
   - Proceed here when choosing stacks/topologies, designing cross-domain boundaries, evaluating migration/TCO tradeoffs, or building runnable Spikes for high-risk subsystems.
2. **Ground existing codebase (if brownfield)**:
   ```bash
   node <proto-base>/scripts/arch-scan.mjs --dir . --format json
   ```
   When `.codegraph/graph.db` exists (or after `evolve code build`), also trace critical symbols via `evolve code graph <symbol>` so topology analysis uses AST-verified call chains rather than directory heuristics alone.

## Step 2: YAGNI Pre-Gate & Domain Specialization (`Dual Loads`)

1. Apply the 3 pre-gate questions from `data/arch/decision-trees.json`:
   - What **specific** scaling, coupling, correctness, or latency problem does the proposed complexity solve?
   - What is the simplest alternative preserving primary quality scenarios?
   - Can complex boundaries stay modularized in-process first before physical network/process splitting?
2. Read **only** the specialist reference matching the project domain:
   - **Desktop / Engineering UI Shell** (`Tauri`, `Qt/PySide6`, `WPF/WinUI`, `Electron`): [desktop-architecture.md](../references/arch/desktop-architecture.md)
   - **Scientific Computing / MDO / Solvers** (`OpenMDAO`, CFD/FEA kernels, HDF5/Arrow/Parquet): [scientific-mdo.md](../references/arch/scientific-mdo.md)
   - **AI Agent / Workflow Orchestration Platforms**: [agent-workflow.md](../references/arch/agent-workflow.md)
   - **General Backend, Modularity, Clean/Hexagonal/DDD, DB/MQ/Auth**: [patterns.md](../references/arch/patterns.md)

## Step 3: Quantitative Evaluation (`stack-eval.mjs`)

Compare 2–4 realistic candidate stacks/topologies with explicit constraints and weights:

```bash
# Weighted domain scoring + sensitivity drivers
node <proto-base>/scripts/stack-eval.mjs compare --domain <desktop|scientific|agent|database|frontend|backend> --weights "performance=30,developer_experience=25" --use-case "<context>"

# Or pass custom measured scores via JSON (--input comparison.json)
# Multi-year cost & migration risk (when replacing an existing stack)
node <proto-base>/scripts/stack-eval.mjs tco --tech "<winner>" --team-size <n> --years 5 --monthly-hosting <usd> --json
node <proto-base>/scripts/stack-eval.mjs migration --from "<old>" --to "<new>" --loc <n> --team <n> --json
```

When comparing novel interfaces (`DESIGN-IT-TWICE`), evaluate at least 2 orthogonal shapes across policy ownership, authoritative data store, failure/recovery semantics, and evolutionary fitness checks.

## Step 4: Runnable Technical Spike (High-Risk Verification)

Whenever candidate lead margin is narrow (`close-call`), performance/IPC/numerical convergence is unverified, or an interactive state machine feels uncertain:

1. For pure logic / state-machine / reducer questions, follow the isolated single-file [logic prototype guide](../references/logic.md).
2. For IPC throughput, FFI memory sharing, solver convergence, or DB contention risks, build the smallest runnable CLI/HTML benchmark spike under a clearly marked scratch directory (`prototype/<name>` branch for archival) and record measured numbers. Mark any unverified capability explicitly as `provisional`.

## Step 5: Approve & Commit Architecture Contracts

Once the user confirms the direction (`-y` selects top evidence-backed recommendation if zero high-risk gaps remain, otherwise stops for decision confirmation):

1. Commit `docs/adr/ADR-NNN-*.md` and `architecture-decision.json` via:
   ```bash
   node <proto-base>/scripts/proto-commit.mjs --mode arch --arch-json <summary.json> --adr-title "<title>" --stack "<chosen_stack>"
   ```
2. Follow [contracts spec](../references/contracts.md) to emit `outputs/prototype-decision.json` (when inside a bound Evolve Run) containing `architecture_template_evidence[]` so `ew-analyze` / `ew-plan` consume the chosen stack and ADR directly.
3. If the task is `fullstack` with UI still open, transition to [frontend playbook](frontend.md) carrying the locked `--stack <ui_stack>`.
