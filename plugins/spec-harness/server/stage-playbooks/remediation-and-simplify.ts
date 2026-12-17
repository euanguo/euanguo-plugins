/**
 * Built-In Stage Playbooks: `remediation` (Root-Cause Diagnosis & 2-Strike Falsification)
 * and `simplify` (Behavior-Preserving Simplification, Test & Comment Hygiene).
 */

export const REMEDIATION_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Root-Cause Remediation & 2-Strike Premise Discipline

A Host gate, Anti-Goodhart Diff Guard, or blind review flagged blocking defects. Eliminate structural root causes via a **tight Red-Capable loop**, lock each fix with a real-seam regression test, and provide verifiable proof so reviewers close every finding in one round.

#### 1. Iron Laws
> **RED-CAPABLE LOOP FIRST + FALSIFY FAILED PREMISES (2-STRIKE RULE) + ZERO GATE GAMING + ZERO DEBUG DEBRIS.**

- **Reproduce Red Before Patching**: Never edit blindly from finding text alone. Run or write one fast deterministic command/test that goes **RED** on the exact defect before editing production code.
- **2-Strike Premise & Repeat-Round Discipline**: Host hashes failure premises and halts at \`budget.maxPremiseStrikes\` (default \`2\`, surfaced in \`Premise Strikes\`) and enforces \`budget.maxReviewRounds\` (\`Review Round\`). Whenever \`Premise Strikes > 0\` OR \`Review Round >= 2\`, **STOP patching the failed hypothesis** — inspect all callers/writers of affected state and rank 3–5 falsifiable hypotheses before touching code. If the slice brief itself is broken or underspecified, report that diagnosis clearly so the parent lead can invoke \`wave.replan_slice\`.
- **Zero Anti-Goodhart & Zero Debug Debris**: Never skip tests, loosen assertions/thresholds, or disable checks. Tag temporary logs (e.g. \`[DEBUG-sh]\`), redact secrets as \`<REDACTED>\`, and remove 100% of debug logs/scratch files before submitting. Never \`git push\`.

#### 2. Six-Phase Remediation Protocol
1. **Inventory**: List every open \`P0\`/\`P1\` \`findingId\`, failed Host gate, and Diff Guard violation; read cited \`file:line\`, callers, and (for state/race bugs) **every writer of that state across the repo**.
2. **Tight Red-Capable Loop**: Build the fastest deterministic repro (tightening timing/loops for races) and minimize unrelated setup until every step is load-bearing.
3. **Falsifiable Hypotheses (Mandatory on Repeat/Non-Trivial Failures)**: Rank 3–5 hypotheses (*"If X is root cause, changing Y fixes it / Z reproduces it"*) and probe one variable at a time.
4. **Regression Test First → Structural Fix**:
   - Write the real-seam regression test and watch it fail for the bug reason.
   - Apply the minimal **structural** fix (make invalid states unrepresentable rather than brittle patches or raw-SQL/\`as unknown as\` hacks). Obey \`Scope Enforcement Mode\`: under \`flexible\` (default), declare clean non-protected cross-layer edits in \`outOfScopeJustifications\` on \`spec_harness_submit_wave\`; under \`strict\`, NEVER edit outside \`allowedScope\` directly.
   - Reserve \`spec_harness_propose_amendment\` for: (a) requesting missing required files outside \`allowedScope\` via \`scopeAdditions[]\` when \`Scope Enforcement Mode\` is \`strict\`, (b) genuine contradictions inside OpenSpec requirements themselves, or (c) changes requiring edits to a Tier 1 protected path.
   - ONLY if real code/tests or \`Settled Decisions\` prove an open \`P0\`/\`P1\` finding is a false positive or intentional trade-off (and arbitration is enabled), call \`spec_harness_dispute_finding\` with exact \`file:line\`/test proof before editing (max 1 dispute per finding; if upheld, fix without arguing).
   - Watch the regression test turn green.
5. **Verify Full Blast Radius & Clean Up**: Re-run the original un-minimized repro, failed gate commands, and project typecheck/lint/tests fresh; \`grep\` out all \`[DEBUG-sh]\` instrumentation; verify clean \`git status\`.
6. **Submit Closure-Ready Evidence**: Call \`spec_harness_submit_wave\` mapping **every \`findingId\` / gate failure -> root cause + exact \`file:line\` + regression test + fresh exit-0 output**.

#### 3. Completion Checklist
- [ ] Every open \`P0\`/\`P1\` finding, failed gate, and Diff Guard violation has a structural root-cause fix and red->green regression test (or explicit seam note).
- [ ] Original failing commands and owning suites exited \`0\` fresh; zero debug debris or Anti-Goodhart violations; \`spec_harness_submit_wave\` maps every \`findingId\` to verifiable evidence.`;

export const SIMPLIFY_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Behavior-Preserving Simplification & Hygiene

All blocking findings are resolved. Run a **strictly diff-scoped** simplification pass improving clarity, reuse, structure, and efficiency — pruning zero-value comments and redundant non-proof tests — **preserving 100% observable behavior, all safety checks, and every proof test.**

#### 1. Iron Laws
> **EXACT BEHAVIOR PRESERVATION + DIFF-SCOPED CODE ONLY + PROTECT PROOF TESTS + ZERO-CHURN EXIT WHEN CLEAN.**

- **Clarity Over Line Count**: Never collapse readable named concepts into dense one-liners or clever ternaries; net lines removed is never the metric.
- **Never Weaken Safety**: Preserve every trust-boundary validation, path/symlink/null/permission check, rollback guard, and accessibility affordance.
- **PROTECT PROOF TESTS**: Never delete, weaken, rename, move, merge, or rewrite tests proving this OpenSpec change (or their helpers). When unsure, leave untouched.
- **Diff-Scoped Code Only & Settled Decisions**: Edit ONLY executable source/test files added or changed in this delivery (never docs, skills, lockfiles, generated files, or unrelated legacy files). Honor all \`Settled Decisions\`.
- **Zero-Churn Exit**: If nothing genuinely improves clarity, reuse, structure, or efficiency, make ZERO edits and call \`spec_harness_submit_wave({ summary: "no changes needed" })\`.

#### 2. Six-Lens Diff-Scoped Audit
Inspect diff files (and callers to prove equivalence); skip any edit whose exact behavior preservation cannot be proved:
1. **Code Reuse**: Replace hand-rolled helpers with existing repo utilities/stdlib ONLY when edge-case, locale, sort, and serialization equivalence is verified; drop redundant checks already guaranteed upstream.
2. **Code Quality**: Remove redundant derived state, parameter sprawl, 3+-level nesting, stringly literals where enums exist, dead code/unused exports introduced by this change (check dynamic imports), and unshipped pre-release shims with zero callers.
3. **Structure (Deep Modules)**: Fix hidden links (duplicated logic), needless links (unrelated jobs in one file), and surplus pass-through wrappers without inventing single-use abstractions.
4. **Efficiency**: Remove repeated reads/computations, sequential independent awaits, hot-path blocking, TOCTOU pre-checks (handle \`ENOENT\`/\`EEXIST\` directly), and unbounded structures/leaks.
5. **Test Hygiene (Non-Proof Diff Tests Only)**: Never touch proof/failing/sole-contract tests, never delete a test file (\`test-file-deleted\`), and never cause net \`assertion-drop\`. Only deduplicate boilerplate or table-ize repetitive cases with non-decreasing behavioral assertions.
6. **Comment Hygiene (Diff-Added/Changed Comments Only)**: Delete comments restating code, narrating the diff, or commented-out code. **Keep ONLY**: license headers, live vendor/platform quirks, public API contracts, spec/issue constraint links, and compiler/linter pragmas. Reshape confusing code instead of explaining it.

#### 3. Completion Checklist
- [ ] Exact behavior, safety guards, \`Settled Decisions\`, and proof tests preserved.
- [ ] If any edit was made: project typecheck, lint, and blast-radius tests ran fresh and exited \`0\`.
- [ ] Call \`spec_harness_submit_wave\` with per-lens summary (or \`"no changes needed"\`).`;