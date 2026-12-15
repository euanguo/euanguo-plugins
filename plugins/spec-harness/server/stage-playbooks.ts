import type { RunStage } from "../lib/schemas.ts";

export type BuiltInPlaybookStage =
  | "spec_review"
  | "plan"
  | "waves"
  | "review"
  | "remediation"
  | "simplify";

export interface BuiltInStagePlaybook {
  readonly id: string;
  readonly stage: BuiltInPlaybookStage;
  readonly title: string;
  readonly content: string;
}

const PLAN_PLAYBOOK = `### Built-In Stage Playbook: Wave DAG Planning & Parallel Decomposition

#### Iron Laws
| Anti-Pattern | Enforced Spec Harness Reality |
| :--- | :--- |
| Packing 2+ independent files into 1 \`parallel_slices\` wave with \`maxConcurrency: 2\` | **1 wave object = 1 worker thread = 1 isolated Git worktree.** To parallelize N independent slices, emit N **separate sibling wave objects** (e.g. \`w1a\`, \`w1b\`) sharing the same \`dependsOn\`, each with strictly disjoint non-empty \`allowedScope\`. |
| Putting a shared barrel/schema/config (\`index.ts\`, \`package.json\`, \`db.ts\`) in two concurrent slices | Shared files collide on merge. Place shared foundations in an earlier \`serial\` wave (\`w1\`) or final wiring in a downstream \`serial\` convergence wave. |
| Scheduling >4 concurrent slices in one frontier layer | Hard cap is **<=4 concurrent slices per layer** to prevent O(N^2) runtime seam drift and merge thrash. |
| Asking \`spec_harness_ask_clarification\` about repo files, symbols, or tests | Inspect the codebase yourself for facts. ONLY call \`spec_harness_ask_clarification\` for unresolvable product/API/compatibility ambiguity (2–3 concrete options, 1 recommended). |
| Dropping tasks from \`tasks.md\` or omitting verification | Every item in \`tasks.md\` MUST map to a wave, and every wave should declare fast, worktree-safe \`verifyCommands\`. |

#### Decomposition Patterns
1. **Default — Foundation → Parallel Vertical Slices → Convergence**:
   - Early \`serial\` wave (\`w1\`): shared schemas, public types/interfaces, DB migrations, or common helpers imported by downstream slices.
   - Middle \`parallel_slices\` siblings (\`w2a\`, \`w2b\`, ..., <=4): independent vertical slices sized to one fresh context window (~3–6 files / ~400–600 LOC) with non-overlapping \`allowedScope\` and slice-local behavior tests.
   - Final \`serial\` or \`exclusive_singleton\` wave (\`w3\`): cross-slice wiring, integration/E2E verification, and full repo checks.
2. **Wide Mechanical Refactors — Expand → Migrate → Contract**:
   - When renaming or retyping a widely-imported symbol/schema that would break intermediate builds:
     - \`w1\` (\`serial\`, Expand): add new form alongside old so CI stays green.
     - \`w2a\`/\`w2b\` (\`parallel_slices\`, Migrate): migrate disjoint packages/directories concurrently.
     - \`w3\` (\`serial\`, Contract): delete legacy form once zero callers remain.
3. **Mode Selection**:
   - \`serial\`: foundation or convergence waves running on the integration checkout.
   - \`parallel_slices\`: sibling waves with disjoint non-empty \`allowedScope\` and no shared port/DB/lockfile contention.
   - \`exclusive_singleton\`: DB migrations, fixed-port harnesses, browser E2E runs, lockfile or build-graph mutations.

#### Pre-Submission Self-Check & Worked Example
Before calling \`spec_harness_submit_plan\`, verify:
- Acyclic \`dependsOn\` referencing valid earlier \`waveKey\`s;
- Every concurrent \`parallel_slices\` sibling has non-empty, non-overlapping \`allowedScope\`;
- Slice-specific \`exemplars\` and \`negativeCases\` (tailored to each slice, not dumped verbatim everywhere);
- 100% coverage of \`tasks.md\`.

Example payload shape (2 parallel slices + 1 dependent test wave):
\`\`\`json
{
  "summary": "Parallel vertical slices w1a/w1b for disjoint modules, followed by serial integration tests in w2.",
  "waves": [
    {
      "waveKey": "w1a",
      "title": "Implement module A",
      "executionMode": "parallel_slices",
      "dependsOn": [],
      "allowedScope": ["src/mod-a.ts"],
      "taskItems": ["Implement module A per design.md"],
      "verifyCommands": ["node --check src/mod-a.ts"]
    },
    {
      "waveKey": "w1b",
      "title": "Implement module B",
      "executionMode": "parallel_slices",
      "dependsOn": [],
      "allowedScope": ["src/mod-b.ts"],
      "taskItems": ["Implement module B per design.md"],
      "verifyCommands": ["node --check src/mod-b.ts"]
    },
    {
      "waveKey": "w2",
      "title": "Add cross-module integration tests",
      "executionMode": "serial",
      "dependsOn": ["w1a", "w1b"],
      "allowedScope": ["test/mod-ab.test.ts"],
      "taskItems": ["Test A+B real seam and boundary cases"],
      "verifyCommands": ["npm test"]
    }
  ]
}
\`\`\``;

const REVIEW_PLAYBOOK = `### Built-In Stage Playbook: Adversarial Independent Blind Review

#### Iron Laws
| Anti-Pattern | Enforced Spec Harness Reality |
| :--- | :--- |
| Editing, formatting, or writing temp files inside the workspace | **STRICT READ-ONLY**: Host compares pre/post Git tree fingerprint; any workspace mutation immediately invalidates the review pass. |
| Approving based only on diff hunks or author claims | Read surrounding callers, shared contracts, and external OpenSpec files; run real read-only verification commands (tests/typecheck/lint) before passing. |
| Remaining silent on a previously open finding | **Silence NEVER closes a finding.** Explicitly close resolved items in \`closures: [{ findingId, proof }]\` (citing file:line or command output) or re-raise unresolved items in \`findings[]\` carrying their exact \`findingId\` and \`chainKey\`. |
| Filing speculative style nits as P0/P1 | Report only evidence-backed defects. Style preferences never block shipping. |

#### Severity & Dimension Calibration
- **P0 (Blocker)**: Data loss/corruption, privilege or trust-boundary bypass, deadlock/crash, broken core contract.
- **P1 (Blocker)**: Functional bug, missing OpenSpec requirement, race condition, broken caller/regression, Anti-Goodhart shortcut (skipped/weakened tests, mock-only seam proof), unhandled critical edge case.
- **P2 (Non-Blocking)**: Unrequested externally visible behavior outside OpenSpec (\`dimension: "spec"\`), minor edge case, maintainability/observability gap.

#### Audit Checklist
1. **Forward Spec Completeness**: Every requirement, boundary rule, and task in OpenSpec + Confirmed Behavior Specifications is genuinely implemented and exercised by real tests.
2. **Reverse Scope Audit**: Flag any unrequested externally visible behavior rule introduced outside the spec as \`P2\` (\`dimension: "spec"\`).
3. **Caller & Lifecycle Safety**: Trace callers, error propagation, cleanup paths, rollback/idempotency, concurrency/re-entrancy, and zero-trust boundaries.
4. **Submission Rule**: Call \`spec_harness_submit_review\` with \`verdict: "pass"\` ONLY if zero open P0/P1 defects remain; otherwise \`verdict: "fail"\` with concrete \`file\`, \`line\`, \`detail\`, and \`fix\`.`;

const SPEC_REVIEW_PLAYBOOK = `### Built-In Stage Playbook: Pre-Execution OpenSpec Audit

#### Iron Laws
- **STRICT READ-ONLY**: Never create, edit, or delete any repository file.
- **Facts vs Ambiguity**: Inspect the repository to verify file paths, callers, and existing contracts. Call \`spec_harness_ask_clarification\` ONLY when an unresolvable product/API/compatibility decision cannot be inferred from code or OpenSpec (provide 2–3 concrete options, 1 recommended).
- **Ledger Continuity**: Close resolved prior spec findings via \`closures: [{ findingId, proof }]\`; re-raise unresolved ones with their \`findingId\` and \`chainKey\`.

#### Pre-Coding Audit Dimensions (\`dimension: "spec"\`)
1. **Verifiable Acceptance Criteria**: Every requirement has concrete observable outcomes, error behavior, and boundary rules (no vague "handle appropriately" clauses).
2. **Failure Modes & Trust Boundaries**: Input validation, rollback/cleanup behavior, compatibility impact, and explicit out-of-scope guards are stated.
3. **Slice Decomposability**: Tasks can be partitioned into clean single-writer waves without hidden shared-state conflicts or circular dependencies.
4. **Verdict**: Call \`spec_harness_submit_review\` with \`verdict: "pass"\` when implementable without blocking gaps, or \`"fail"\` with actionable P0/P1 spec defects.`;

const WORKER_PLAYBOOK = `### Built-In Stage Playbook: Scoped Wave Implementation

#### Iron Laws
| Anti-Pattern | Enforced Spec Harness Reality |
| :--- | :--- |
| Editing files outside \`allowedScope\` or creating \`openspec/\` in a clean repo | Host Diff Guard rejects out-of-scope edits. Keep external specs in the external OpenSpec path; touch ONLY declared \`allowedScope\` files inside your assigned checkout/worktree. |
| Adding \`.skip\`/\`.only\`, deleting tests, weakening thresholds, or mock-only seam tests | Host Anti-Goodhart Diff Guard fails the wave. Write behavior-first tests exercising real module seams and every listed negative/boundary case. |
| Silently working around a stale/contradictory OpenSpec requirement | Call \`spec_harness_propose_amendment\` with \`targetFile\`, \`reason\`, \`proposedChange\`, \`impact\` and stop until approved. |
| Leaving temporary legacy shims when no external callers remain | Migrate all in-scope callers cleanly and delete dead paths in the same wave. Never run \`git push\`. |

#### Execution Loop
1. **Orient**: Read the wave's \`exemplars\`, \`Settled Decisions\`, \`allowedScope\`, and external OpenSpec files first so naming, error handling, and test style match the codebase.
2. **Implement Minimal Deep Changes**: Keep modules cohesive and explicit; avoid unrelated refactors outside scope.
3. **Verify Locally**: Run every assigned \`verifyCommands\` plus targeted tests covering positive paths and every \`negativeCases\` boundary; confirm real-seam behavior passes with exit 0.
4. **Merge Conflict Recovery (Parallel Slices)**: If Host bounces back a reverse-merge conflict list, resolve conflicts strictly inside your slice worktree preserving both integration changes and slice invariants, re-run verification, then call \`spec_harness_submit_wave\`.
5. **Factual Submission**: Call \`spec_harness_submit_wave\` with changed files, key invariants verified, and exact command results observed.`;

const REMEDIATION_PLAYBOOK = `### Built-In Stage Playbook: Root-Cause Remediation

#### Iron Laws
- **Reproduce & Trace Root Cause First**: Read the exact failing gate log, Anti-Goodhart violation, or blocking \`P0\`/\`P1\` finding along with surrounding callers before writing code.
- **2-Strike Premise Falsification**: Never stack another band-aid patch on a premise that already failed. If a prior fix failed on the same hypothesis, falsify the assumption and inspect the upstream contract or caller before editing.
- **No Gate Gaming**: Never suppress lint/type checks, skip tests, weaken assertions, or lower thresholds to turn CI green. Never \`git push\`.

#### Remediation Loop
1. Map every open blocking \`findingId\`, failed gate command, and Diff Guard violation to its concrete root cause.
2. Apply minimal, structural fixes within allowed scope; add or strengthen regression tests that would fail without the fix and pass with it.
3. Re-run the exact failing checks locally and confirm fresh exit 0.
4. Call \`spec_harness_submit_wave\` with a structured mapping of each \`findingId\` / gate failure -> changed \`file:line\` + fresh verification command output so independent reviewers can verify and close every item.`;

const SIMPLIFY_PLAYBOOK = `### Built-In Stage Playbook: Behavior-Preserving Simplification

#### Iron Laws
- **Diff-Scoped Only**: Inspect and simplify ONLY code files changed in this OpenSpec delivery; never touch unrelated legacy modules.
- **Preserve Safety & Proof Tests**: NEVER remove or weaken trust-boundary validation, permission/symlink/path guards, error handling, rollback safety, accessibility affordances, or the proof tests added/updated for this change.
- **Zero-Churn Exit**: If the implementation is already clear, minimal, and idiomatic, make zero edits and call \`spec_harness_submit_wave({ summary: "no changes needed" })\`. Never \`git push\`.

#### What to Simplify
1. Remove dead helpers, unused imports/exports, redundant pass-through wrappers, and duplicated logic introduced across parallel waves.
2. Prune comments that merely narrate code; keep concise *why* comments documenting invariants, edge constraints, or trust boundaries.
3. Re-run targeted tests/typecheck/lint after any edit before calling \`spec_harness_submit_wave\`.`;

export const BUILT_IN_STAGE_PLAYBOOKS: Readonly<
  Record<BuiltInPlaybookStage, BuiltInStagePlaybook>
> = {
  spec_review: {
    id: "builtin:spec_review",
    stage: "spec_review",
    title: "Pre-Execution OpenSpec Audit",
    content: SPEC_REVIEW_PLAYBOOK,
  },
  plan: {
    id: "builtin:plan",
    stage: "plan",
    title: "Wave DAG Planning & Parallel Decomposition",
    content: PLAN_PLAYBOOK,
  },
  waves: {
    id: "builtin:worker",
    stage: "waves",
    title: "Scoped Wave Implementation",
    content: WORKER_PLAYBOOK,
  },
  review: {
    id: "builtin:review",
    stage: "review",
    title: "Adversarial Independent Blind Review",
    content: REVIEW_PLAYBOOK,
  },
  remediation: {
    id: "builtin:remediation",
    stage: "remediation",
    title: "Root-Cause Remediation",
    content: REMEDIATION_PLAYBOOK,
  },
  simplify: {
    id: "builtin:simplify",
    stage: "simplify",
    title: "Behavior-Preserving Simplification",
    content: SIMPLIFY_PLAYBOOK,
  },
};

export function getBuiltInStagePlaybook(
  stage: RunStage,
  enabled = true,
): BuiltInStagePlaybook | null {
  if (!enabled) return null;
  if (stage in BUILT_IN_STAGE_PLAYBOOKS) {
    return BUILT_IN_STAGE_PLAYBOOKS[stage as BuiltInPlaybookStage];
  }
  return null;
}
