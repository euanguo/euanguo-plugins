/**
 * Built-In Stage Playbook: `plan` (Wave DAG Planning & Parallel Decomposition)
 */

export const PLAN_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Wave DAG Planning & Parallel Decomposition

Design an execution architecture that keeps every merge green and every slice bounded. Inspect repo/OpenSpec directly; call \`spec_harness_ask_clarification\` only for unresolvable product/API/compatibility decisions (2–3 options, 1 recommended).

#### 1. Core Invariants
- **1 WAVE OBJECT = 1 FRESH WORKER THREAD.** \`parallel_slices\` siblings run concurrently (\`in_place\` or worktrees); \`serial\` / \`exclusive_singleton\` sequentially. Emit sibling waves (\`w1a\`, \`w1b\`, ...) with identical \`dependsOn\` and disjoint non-empty \`allowedScope\` (cap \`<= 4\`); never raise \`maxConcurrency\` expecting multiple threads.
- **Cohesive boundaries**: group tightly coupled work into natural, verifiable waves (small changes may be 1–2 serial waves); concurrent siblings never share files.
- **High-fan-in shared files pre-converge**: put shared schemas/contracts/types, test fixtures/mocks, localization catalogs, package manifests, barrel exports, and central registries into a \`serial\` Foundation or downstream Convergence wave; put migrations and lockfiles in \`exclusive_singleton\`.
- **Single-Run Scope Hygiene**: for very large changes or mid-run follow-ups, recommend splitting into independently verifiable increments so one uncommitted workspace never grows unbounded.
- **Complete \`allowedScope\` upfront**: include implementation, tests, and affected compile-time callers together (\`strict\` blocks out-of-scope edits; clean scoping prevents merge conflicts under \`flexible\`). Never list \`openspec/**\` when external OpenSpec storage is active.
- **Symbol grounding & gates**: verify exact symbols/enums from real source and keep repo-wide Fast Gates green after each serial wave or frontier barrier; cover every \`tasks.md\` item and \`ADDED\`/\`MODIFIED\`/\`REMOVED\` spec.

#### 2. DAG Topologies
1. **Foundation → Parallel Vertical Slices → Convergence (default)**: shared foundation wave (omit if independent) → disjoint \`parallel_slices\` vertical slices (implementation + real-seam tests) → serial wiring/integration wave.
2. **Expand → Migrate → Contract (wide refactors)**: add new path alongside old (\`serial\`) → migrate callers in disjoint batches (\`parallel_slices\`) → remove legacy path once zero callers remain (\`serial\`).
3. **Lean Serial Chain**: 1–2 \`serial\` waves for small single-module work.

#### 3. Execution Mode, Isolation & Tiering
- \`serial\`: sequential integration checkout with pre-wave Git checkpoint.
- \`parallel_slices\`: disjoint concurrent siblings. \`isolationHint\`: \`"worktree"\` is the isolated default (recommended on \`strict\` when worktrees are enabled; WIP commit + reverse-merge + archive squash); \`"in_place"\` shares the checkout for strictly disjoint files + fast slice tests.
- \`exclusive_singleton\`: exclusive \`maxConcurrency: 1\` for migrations, lockfiles, fixed-port servers, or E2E suites.
- \`ephemeralProfile\` & \`workerTier\`: when \`entryMode === "auto"\`, attach \`difficultyTier\` (\`trivial_direct\` | \`focused\` -> \`lite\` | \`multi_module\` -> \`standard\` | \`high_risk_arch\` -> \`strict\`), grounded \`difficultySignals[]\`, and \`rationale\`. Route \`workerTier: "strong"\` (with \`shapeReason\`) by **task shape** (cross-module contracts, async/lock invariants, subtle refactors); keep CRUD/UI/mechanical tests on \`"standard"\`.

#### 4. Per-Wave Self-Containment
Workers start fresh with zero memory of this thread. Every wave needs: \`waveKey\`; concrete \`taskItems\` citing files, symbols, \`REMOVED\` cleanups, and outcomes; disjoint \`allowedScope\` including its tests; real repo \`exemplars\`; slice-specific \`negativeCases\`; and fast deterministic slice-scoped \`verifyCommands\` (never duplicate heavy repo-wide Host Fast Gates on intermediate waves, never emit interactive/watcher commands or GNU \`timeout\` on macOS, verify worktree binary availability).

#### 5. Pre-Submission Checklist
- [ ] 100% \`tasks.md\`/delta-spec coverage; \`dependsOn\` acyclic; \`parallel_slices\` \`<= 4\` with disjoint \`allowedScope\`.
- [ ] \`verifyCommands\` fast and isolation-safe; prior \`Operator Revision Feedback\` addressed; working tree untouched.
- [ ] Call \`spec_harness_submit_plan\`; on \`invalid_wave_dag\`, fix conflicts and resubmit.`;
