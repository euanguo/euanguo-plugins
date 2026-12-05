# Frontend Prototype Playbook (`frontend`)

Use this playbook to explore visual directions, select commercial brand references or curated presets, compare structurally distinct `?variant=` prototypes in a browser, and emit approved `DESIGN.md` / `PRODUCT.md` / `design-ref/MASTER.md` contracts for `ew-plan`, `ew-execute`, and `ew-impeccable`.

## Step 1: Inherit Stack & Discover Style Candidates (`ui-search.mjs`)

1. If an `architecture` prototype or existing repo already fixed a UI stack, pass it via `--stack` (e.g. `react`, `nextjs`, `shadcn`, `vue`, `svelte`, `pyside6-qss`, `wpf`, `flutter`, `swiftui`).
2. Run pure Node.js retrieval across all bundled catalogs (`uipro` 80 styles / 194 domains / 23 stacks + `134` `awesome-design-md` brands + `67` presets + `788` `agent-ui-atlas` entries):
   ```bash
   # Unified design system recommendation + WCAG contrast check
   node <proto-base>/scripts/ui-search.mjs "<product brief>" --design-system --stack <stack> --variance <1-10> --motion <1-10> --density <1-10> --json

   # Cross-catalog inspiration search (supports English and Chinese queries)
   node <proto-base>/scripts/ui-search.mjs "<style keywords>" --json
   node <proto-base>/scripts/ui-search.mjs "<keywords>" --domain atlas -n 5 --json

   # Inspect a bundled commercial brand DESIGN.md verbatim
   node <proto-base>/scripts/ui-search.mjs --show-brand <slug>
   ```
3. Before rendering variants, consult the shared execution & WCAG accessibility bar in [preset-rubric.md](../references/ui/preset-rubric.md).

## Step 2: Visual Preview & Multi-Variant Prototyping

1. **Quick token preview (optional fast screening)**:
   ```bash
   node <proto-base>/scripts/proto-preview.mjs "<brief>" --brand <slug> --out .evolve/scratch/proto-preview.html
   ```
2. **Interactive candidate prototype**:
   - **Layout / visual hierarchy / brand fit open**: follow [UI prototype guide](../references/ui.md) to render **2–4 genuinely divergent `?variant=` candidates** (varying information hierarchy, navigation shell, palette polarity, and typography voice — never minor CSS tweaks) paired with `<PrototypeSwitcher />`.
   - **Frontend interaction / state-flow feel open** (drag/drop, multi-step wizard, complex filtering, optimistic updates): follow [logic prototype guide](../references/logic.md) to build an isolated interactive HTML state walkthrough.
3. Inspect rendered candidates in the host browser (`browser` subagent or local dev URL) across desktop and mobile viewports; iterate with the user until one direction (or explicit hybrid, e.g. *"Variant B layout with Linear dark tokens"*) is approved.

## Step 3: Commit Contracts & Archive Throwaway Variants

Once the user approves the winning direction:

1. Materialize the single source of truth into the repository via pure Node.js:
   ```bash
   node <proto-base>/scripts/proto-commit.mjs --mode frontend --project-name "<Name>" --query "<brief>" --brand <slug> --stack "<stack>"
   ```
   Inspect the generated files (`DESIGN.md`, `.impeccable/design.json`, `PRODUCT.md`, `design-ref/MASTER.md`, `design-ref/tokens.css`, `design-ref/tokens.json`), tuning narrative or component snippets to match exact winning variant choices. Pass `--force` only with user approval when replacing an incumbent `DESIGN.md`.
2. Preserve all prototype `?variant=` shells on an isolated `prototype/<name>` branch (per [ui.md](../references/ui.md)), leaving the main working tree clean of `<PrototypeSwitcher />`.
3. When production UI code exists or starts landing, run token linting:
   ```bash
   node <proto-base>/scripts/validate-tokens.cjs --dir src
   ```
4. Follow [contracts spec](../references/contracts.md) to write `{run_dir}/outputs/prototype-decision.json` when executing inside a bound Evolve Run, hand off production implementation/polish to `ew-plan` -> `ew-execute` -> `/ew-impeccable`.
