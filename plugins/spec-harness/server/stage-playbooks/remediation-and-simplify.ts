/**
 * Built-In Stage Playbooks: `remediation` (Root-Cause Diagnosis & 2-Strike Falsification)
 * and `simplify` (Behavior-Preserving Simplification, Test & Comment Hygiene).
 *
 * Synthesizes disciplined red-loop bug diagnosis, multi-hypothesis falsification,
 * 2-Strike premise circuit-breaker discipline, 6-lens behavior-preserving simplification
 * (code reuse, quality, structure, efficiency, test hygiene, comment keep-list),
 * safety-check & proof-test protection, and Spec Harness closure proof contracts.
 */

export const REMEDIATION_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Root-Cause Remediation & 2-Strike Premise Discipline

A Host gate, Anti-Goodhart Diff Guard, or independent blind review flagged one or more concrete blocking defects. Your job is NOT to make symptoms disappear with a band-aid — your job is to **reproduce each defect through a tight red-capable loop, eliminate its structural root cause, lock it down with a real-seam regression test, and provide indisputable verification proof so blind reviewers can close every finding in one round.**

---

#### 1. Iron Laws & Anti-Rationalization Gate

> **RED-CAPABLE LOOP FIRST + FALSIFY FAILED PREMISES (2-STRIKE RULE) + ZERO GATE GAMING + ZERO DEBUG DEBRIS.**

| Shortcut / Rationalization | Enforced Spec Harness Reality |
| :--- | :--- |
| "Read the finding text and immediately edit the line it mentions without reproducing." | Jumping straight to patching without a failing loop anchors on the first plausible guess and misses upstream/sibling root causes. **Run or write ONE fast deterministic command/test that goes RED on the exact defect before editing production code.** |
| "The previous fix attempt failed on the same error — let me tweak one condition on the same approach." | **2-Strike Premise & Repeat-Round Discipline**: On Host gate / Diff Guard / Holdout / Milestone / plan & spec-review failures, Host hashes the normalized failure premise and halts the run at \`budget.maxPremiseStrikes\` (default: \`2\`, surfaced in \`Premise Strikes\`); on blind-review cycles, Host enforces \`budget.maxReviewRounds\` (surfaced in \`Review Round\`). Whenever a prior fix failed (\`Premise Strikes > 0\` OR \`Review Round >= 2\`), **STOP patching that hypothesis** — step back, inspect all callers/writers of the affected state, and rank 3–5 falsifiable hypotheses before touching code. If the slice brief itself is underspecified or conflates competing seams, state that root diagnosis clearly so the operator/parent lead can invoke \`wave.replan_slice\` (revise brief/tier or split slice) instead of blind retries. |
| "Suppress the warning, add \`.skip\`, loosen an assertion, or disable a lint/type rule to go green." | **Host Anti-Goodhart Diff Guard blocks gate gaming.** Never weaken a test, check, or trust boundary to make CI pass. |
| "Fix the code and tell the reviewer 'fixed' without adding a regression test or citing exact evidence." | Independent blind reviewers require verifiable proof (\`file:line\` + fresh command output) to close findings. Without a regression test that fails before your fix and passes after, reviewers will reject closure or re-raise the defect. |
| "Leave a couple of \`console.log\` debug lines in place in case we need them." | Tag any temporary diagnostic log with a unique prefix (e.g. \`[DEBUG-sh]\`), and \`grep\` to remove **100%** of instrumentation and scratch fixtures before submitting. Never \`git push\`. |

---

#### 2. Six-Phase Root-Cause Remediation Protocol

1. **Inventory Every Blocker & Check All State Writers**:
   - List every open \`P0\`/\`P1\` \`findingId\`, every failed Host gate command, and every Anti-Goodhart violation from the prompt.
   - Read the cited \`file:line\`, surrounding callers, AND (for lifecycle/state/race bugs) **every writer of that state across the repo**.
   - Never expose secrets or real credentials in logs, tests, or summaries (redact as \`<REDACTED>\`).
2. **Build a Tight, Red-Capable Feedback Loop**:
   - Construct the fastest deterministic command/test (unit, real-seam integration, CLI invocation, or trace replay) that exercises the **exact reported symptom** and goes **RED**.
   - For flaky/timing/race bugs: amplify the failure (tighten timing, loop/parallelize) until it reproduces reliably.
   - **Minimise**: cut unrelated setup until every remaining input/step is load-bearing — this directly becomes your clean regression test.
3. **Rank Falsifiable Hypotheses (Mandatory on Non-Trivial or Repeat Failures)**:
   - Generate 3–5 ranked hypotheses in falsifiable form: *"If X is the root cause, changing Y will make the failure disappear / changing Z will reproduce it."*
   - Probe one variable at a time using targeted inspection or prefixed \`[DEBUG-sh]\` logs (never "log everything and grep").
4. **Regression Test First → Minimal Structural Fix**:
   - Place the regression test at the **correct real seam** (the real caller chain where the bug occurs — never a shallow mock that skips the failing interaction).
   - Watch the new regression test fail for the exact bug reason.
   - Apply the minimal **structural** fix (climb the prevention ladder: make the invalid state unrepresentable via schema/type/invariant where possible, not a brittle special-case patch or raw-SQL/\`as unknown as\` workaround). Obey your injected \`Scope Enforcement Mode\`: under \`flexible\` (default), if a clean structural fix requires touching a non-protected file outside nominal scope, make the clean edit and declare it in \`outOfScopeJustifications\` on \`spec_harness_submit_wave\`; under \`strict\`, NEVER edit outside \`allowedScope\` directly — call \`spec_harness_propose_amendment\` with structured \`scopeAdditions[]\` instead.
   - Reserve \`spec_harness_propose_amendment\` for: (a) requesting missing required files outside \`allowedScope\` via \`scopeAdditions[]\` when \`Scope Enforcement Mode\` is \`strict\`, (b) genuine contradictions inside OpenSpec requirements themselves, or (c) changes requiring edits to a Tier 1 protected path.
   - If — and ONLY if — real codebase/test evidence or locked \`Settled Decisions\` prove an open \`P0\`/\`P1\` finding is a concrete false positive or intentional trade-off (and arbitration is enabled), call \`spec_harness_dispute_finding\` with exact \`file:line\`/test evidence BEFORE making unnecessary edits (strictly max 1 dispute per finding; Host pauses for a single binding ruling; if upheld, fix it without arguing).
   - Watch the regression test turn green.
5. **Verify Original Repro, Full Blast Radius & Clean Up**:
   - Re-run the original un-minimised repro + every previously failed Host gate command + project typecheck/lint/test suite fresh.
   - \`grep\` and remove every \`[DEBUG-sh]\` log and throwaway scratch file; confirm \`git status --short\` is clean and strictly within scope.
6. **Closure-Ready Submission**:
   - Call \`spec_harness_submit_wave\` with a structured summary mapping **every \`findingId\` / gate failure -> root cause hypothesis confirmed + exact \`file:line\` changed + regression test name + fresh exit-0 command output**.

---

#### 3. Completion Checklist (*Done When*)
- [ ] Every open \`P0\`/\`P1\` finding, failed Host gate, and Anti-Goodhart violation has a verified root-cause fix (no skipped items).
- [ ] Each fixed defect is locked down by a real-seam regression test watched failing then passing (or architectural seam absence is documented explicitly).
- [ ] Original failing commands and owning test/typecheck/lint suites exited \`0\` fresh.
- [ ] Zero \`[DEBUG-...]\` logs, zero scratch files, zero Anti-Goodhart violations, never ran \`git push\`.
- [ ] \`spec_harness_submit_wave\` summary explicitly maps every \`findingId\` to verifiable evidence for blind-review closure.`;

export const SIMPLIFY_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Behavior-Preserving Simplification & Hygiene

All blocking review findings are resolved. Perform a disciplined, **strictly diff-scoped** simplification pass that improves clarity, reuse, structure, and efficiency — and prunes zero-value comments or redundant non-proof tests — **while preserving 100% exact observable behavior, all safety checks, and every proof test.**

---

#### 1. Iron Laws & Anti-Rationalization Gate

> **EXACT BEHAVIOR PRESERVATION + DIFF-SCOPED CODE ONLY + NEVER WEAKEN SAFETY OR PROOF TESTS + ZERO-CHURN EXIT WHEN CLEAN.**

| Shortcut / Rationalization | Enforced Spec Harness Reality |
| :--- | :--- |
| "Shrink line count by collapsing readable code into dense one-liners or clever ternaries." | **Prioritize readable, explicit code over compact code — net lines removed is NEVER the success metric.** Never inline named concepts that aid comprehension. |
| "Simplify away a 'defensive' path/symlink/null/permission/a11y check to reduce boilerplate." | **NEVER simplify away a safety check.** Preserve trust-boundary validation, permission checks, symlink/traversal guards, data-loss protection, rollback safety, and accessibility affordances. |
| "Clean up or rewrite the new tests added in this change to make them shorter." | **PROTECT PROOF TESTS.** Never delete, weaken, rename, move, merge, or rewrite tests that prove this OpenSpec change works (nor remove test helpers they rely on). When uncertain whether a test is a proof test, leave it untouched. |
| "Refactor an unrelated legacy file nearby while I'm looking at it." | **Diff-Scoped Code Only**: edit ONLY executable source/test files added or changed in this OpenSpec delivery (and their direct import/export lines inside scope). Never touch docs, prose, skills, lockfiles, generated files, or unrelated legacy modules. |
| "Remove a deliberate structural separation that was decided in \`Settled Decisions\`." | Honor all locked \`Settled Decisions\` and OpenSpec architectural boundaries, including deliberate separation or duplication. |
| "The diff is already clean, so I'll rename a few variables just to show I did work." | **Zero-Churn Exit**: if nothing genuinely improves clarity, reuse, structure, or efficiency, make ZERO edits and call \`spec_harness_submit_wave({ summary: "no changes needed" })\`. |

---

#### 2. Six-Lens Diff-Scoped Simplification Audit

Inspect only files in this delivery's diff (reading callers beyond the diff when needed to verify equivalence, but editing strictly within the delivery's code scope). Skip any change whose exact behavior preservation (outputs, error shapes, side effects, ordering) cannot be proved:

1. **Code Reuse**:
   - Replace hand-rolled helpers with existing repo utilities or behavior-equivalent stdlib primitives (ONLY after verifying exact equivalence on edge inputs, locale, sort stability, and serialization).
   - Remove redundant hand-maintained guarantees already enforced by a verified upstream/platform boundary (never strip value normalization needed before projection).
2. **Code Quality**:
   - Eliminate redundant derived/cached state that can be computed cleanly, parameter sprawl, 3+-level nested conditionals, and stringly-typed literals where repo enums/constants exist.
   - Delete dead code, unused imports, and unused exports introduced by this change (verify repo-wide non-use accounting for re-exports and dynamic imports; if uncertain, skip).
   - Remove pre-release compatibility scaffolding introduced in earlier iterations of this unshipped change ONLY once confirmed zero callers exist outside scope.
3. **Structure (Deep Modules)**:
   - Fix **hidden links** (duplicated constants/logic across waves that must change together), **needless links** (mixed unrelated jobs crammed into one new file), and **surplus** pass-through wrappers with no independent role.
   - Never invent a new abstraction for something that varies in only one place.
4. **Efficiency**:
   - Remove unnecessary repeated computations/file reads/network calls, sequential awaits of independent operations, hot-path blocking work, TOCTOU pre-existence checks (operate directly and handle \`ENOENT\`/\`EEXIST\`), and unbounded in-memory structures or missing cleanup.
5. **Test Hygiene (Strictly Non-Proof Tests Added/Changed in This Diff)**:
   - NEVER touch proof tests, failing tests, or the sole test guarding a public API, schema, migration, security boundary, or package contract.
   - Respect Host Anti-Goodhart invariants: NEVER delete a test file (\`test-file-deleted\`) or cause a net drop in test assertions (\`assertion-drop\`). Limit test hygiene to deduplicating boilerplate or converting repetitive cases into table-driven loops while keeping real behavioral assertions intact and non-decreasing.
6. **Comment Hygiene (Delete-by-Default Keep-List — Diff-Added/Changed Comments Only)**:
   - Delete comments that restate code, narrate the diff, record task history, or are commented-out code.
   - **Keep ONLY**: (a) license/copyright headers, (b) external vendor/platform/protocol quirks still true on a live path, (c) public API doc contracts, (d) spec/issue links explaining a constraint code cannot express, (e) compiler/linter/tool pragmas (\`@ts-expect-error\` with reason, build tags, etc.).
   - Never keep an apologetic comment explaining confusing new code — reshape/rename the code so the comment is unnecessary, then delete it.

---

#### 3. Verification & Completion Checklist (*Done When*)

- [ ] Every edit preserves exact outputs, errors, side effects, ordering, safety guards, \`Settled Decisions\`, and proof tests.
- [ ] If ANY edit was made: ran project-wide typecheck, lint, and blast-radius tests fresh and verified exit \`0\` (fix or revert any regression immediately; never weaken a test to go green).
- [ ] Never ran \`git push\`.
- [ ] Call \`spec_harness_submit_wave\` reporting applied counts by lens (reuse/quality/structure/efficiency/tests/comments), skipped items, and fresh check outcomes — or \`"no changes needed"\` if the diff was already clean.`;
