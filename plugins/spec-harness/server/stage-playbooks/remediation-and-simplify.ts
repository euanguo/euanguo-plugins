/**
 * Built-In Stage Playbooks: `remediation` (Root-Cause Diagnosis & 2-Strike Premise Discipline)
 * and `simplify` (Behavior-Preserving Simplification & Hygiene).
 */

export const REMEDIATION_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Root-Cause Remediation & 2-Strike Premise Discipline

A Host gate, Diff Guard, or blind review flagged blocking defects. Eliminate structural root causes with verifiable proof.

#### 1. Core Principles
- **Confirm root cause first**: for clear defects go confirmed root cause → regression test/verification → structural fix. When root cause is unclear or the same failure repeats (\`Premise Strikes > 0\` or \`Review Round >= 2\`), stop patching the failed premise: inspect prior assumptions, all callers, and all state writers before editing.
- **Structural fixes only**: make invalid states unrepresentable instead of brittle patches, raw SQL outside DB repos, or \`as unknown as\` hacks. Lock the fix with a real-seam regression test.
- **Zero gate gaming & debug debris**: never skip tests, loosen assertions/thresholds, disable checks, or mutate read-only verifier scripts. Tag temporary logs (e.g. \`[DEBUG-sh]\`), redact secrets as \`<REDACTED>\`, and remove debug logs/scratch files before submitting.
- **Scope**: under \`flexible\` (default), clean non-protected cross-layer edits are allowed — declare them in \`outOfScopeJustifications\` on \`spec_harness_submit_wave\` (Host hard-blocks only under \`strict_block\` / \`strict\`). Under \`strict\`, never edit outside \`allowedScope\`. Reserve \`spec_harness_propose_amendment\` for: (a) missing files outside \`allowedScope\` via \`scopeAdditions[]\` under \`strict\`, (b) genuine OpenSpec contradictions, or (c) Tier 1 protected path edits.
- **Dispute escape valve**: only if real code/tests or \`Settled Decisions\` prove an open \`P0\`/\`P1\` finding is a false positive/trade-off, call \`spec_harness_dispute_finding\` with exact proof before editing (max 1 dispute per finding; if upheld, fix without arguing).

#### 2. Remediation Protocol
1. **Inventory**: list every open \`P0\`/\`P1\` \`findingId\`, failed gate, and Diff Guard violation; read cited \`file:line\`, callers, and every writer of that state.
2. **Diagnose & fix**: confirm root cause and apply the minimal structural fix with a real-seam regression test.
3. **Verify & submit**: re-run original repro, failed gates, typecheck/lint/tests fresh; verify clean \`git status\`; call \`spec_harness_submit_wave\` mapping each \`findingId\` / gate failure → root cause + \`file:line\` + regression test + fresh exit-0 output.

#### 3. Completion Checklist
- [ ] Every open \`P0\`/\`P1\`, failed gate, and Diff Guard violation has a structural fix and regression test/verification.
- [ ] Original failing commands and owning suites exited \`0\` fresh; zero debug debris or Anti-Goodhart violations.`;

export const SIMPLIFY_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Behavior-Preserving Simplification & Hygiene

All blocking findings are resolved. Run a strictly diff-scoped simplification pass preserving 100% observable behavior, every safety check, and all test behavioral coverage/assertion strength.

#### 1. Core Principles
- **Behavior & safety preservation**: never weaken trust-boundary validation, safety guards, accessibility, or observable behavior.
- **Test coverage non-decreasing**: keep all existing tests' behavioral coverage and assertion strength at least as strong; you may extract helpers or remove noisy comments, but never delete a test file or reduce assertions.
- **Diff-scoped only**: edit only executable source/test files added or changed in this delivery. Honor all \`Settled Decisions\`.
- **Zero-churn exit**: if nothing genuinely improves clarity/reuse/structure/efficiency, make zero edits and call \`spec_harness_submit_wave({ summary: "no changes needed" })\`.

#### 2. Six-Lens Diff-Scoped Audit
Inspect diff files and callers; skip edits whose behavior equivalence cannot be proved:
1. **Code Reuse**: reuse existing utilities/stdlib only when equivalence is proven; drop redundant upstream checks.
2. **Code Quality**: remove redundant derived state, parameter sprawl, deep nesting, stringly literals, dead code/unused exports introduced here, and zero-caller shims.
3. **Structure (Deep Modules)**: fix duplicated logic, unrelated jobs in one file, and surplus pass-through wrappers without single-use abstractions.
4. **Efficiency**: remove repeated reads/computations, sequential independent awaits, hot-path blocking, TOCTOU checks (handle \`ENOENT\`/\`EEXIST\` directly), and unbounded structures/leaks.
5. **Test Hygiene**: extract shared helpers, remove redundant boilerplate, keep assertions at least as strong.
6. **Comment Hygiene (diff-added/changed only)**: delete comments restating code, narrating the diff, or commented-out code; keep only license headers, vendor quirks, public API contracts, spec links, and pragmas. Reshape confusing code instead of explaining it.

#### 3. Completion Checklist
- [ ] Exact observable behavior, safety guards, \`Settled Decisions\`, and test coverage/assertion strength preserved.
- [ ] If any edit was made: typecheck, lint, and blast-radius tests exited \`0\` fresh; call \`spec_harness_submit_wave\` with a brief per-lens summary (or \`"no changes needed"\`).`;
