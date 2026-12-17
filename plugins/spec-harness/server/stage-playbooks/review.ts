/**
 * Built-In Stage Playbooks: `review` (Independent Adversarial Blind Diff Review,
 * dynamically trimmed by review lens) and `spec_review` (Pre-Execution OpenSpec Audit).
 */
import type { ReviewLens } from "../../lib/schemas.ts";

const REVIEW_CORE = `### Built-In Stage Playbook: Adversarial Independent Blind Review

Merge bar: **genuine OpenSpec fulfillment, zero high-impact regressions or security/data-loss risks, honest real-seam test proof.** Judge against spec/project standards, never a preferred rewrite.

#### 1. Iron Laws
- **Read-only tree**: never modify tracked files or leave unignored temp files (Host verifies tree fingerprint); read-only tests/typecheck/lint encouraged.
- **Trace callers & verify**: inspect callers/interfaces, never judge isolated hunks, run applicable read-only checks.
- **Explicit closures**: silence never closes a finding. Close fixed items in \`closures: [{ findingId, proof }]\` (\`>= 8\` char proof); re-raise unresolved ones with exact \`findingId\` & \`chainKey\`.
- **Evidence-backed & anti-anchoring**: report \`P0\`/\`P1\` only for real defects backed by code or executed command evidence; unverified speculation and style preferences are not findings. \`verdict: "pass"\` needs zero open P0/P1 and verified checks; audit \`Mandatory Architectural Audit Focus\` independently.

#### 2. Severity Scale
- **\`P0\`**: data loss/corruption, security/privilege bypass, crash/deadlock/infinite loop, broken core contract, workspace tampering.
- **\`P1\`**: high-impact bug, missing requirement/\`REMOVED\` behavior, race, broken caller/regression, Anti-Goodhart bypass (weakened/mock-only tests), unhandled critical error.
- **\`P2\`**: moderate edge case, maintainability/perf trap, or externally visible behavior violating OpenSpec.

#### 3. Noise Suppression
Do NOT flag formatting/naming taste, unreachable defensive checks, reasonable defensive validations, consistent error messages, untouched pre-existing debt, settled rulings, or generic advice without a concrete defect.

#### 4. Re-Verification Discipline (Round 2+ Anti-Moving-Goalposts)
- Round 2+ verify ONLY: (1) prior open \`P0\`/\`P1\` are genuinely fixed with code + test evidence and explicit \`closures[]\`; (2) the remediation delta adds zero regressions, contract breaks, or security defects.
- Never excavate new \`P1\`/\`P2\` on untouched legacy code; there open a finding ONLY for a real \`P0\` (crash, data loss/corruption, deadlock, security bypass).`;

const REVIEW_LENS_GUIDES: Readonly<Record<Exclude<ReviewLens, "general">, string>> = {
  "spec-and-edge": `#### Lens A · \`spec-and-edge\`
1. **OpenSpec Delta Completeness**: read \`proposal.md\`, \`design.md\`, \`tasks.md\`, \`specs/**\`, and \`Confirmed Behavior Specifications\` (respecting \`skip_specs: true\` in \`.openspec.yaml\`). Verify \`ADDED\`/\`MODIFIED\` scenarios have real implementations + tests, \`REMOVED\` behavior is gone, and \`RENAMED\` (\`FROM:\`/\`TO:\`) survived intact; flag only genuine deviations from the OpenSpec contract.
2. **Test Fidelity (\`dimension: "goodhart"\` / \`"code"\`)**: catch mirror assertions, mocks supplying expected behavior, untested \`if/else\`/\`catch\`/cleanup paths, sentinel-overload (\`null\`/\`[]\`) ambiguities, nondeterminism (\`Date.now()\`/sleeps), and test-only production hooks.`,
  "security-and-regressions": `#### Lens B · \`security-and-regressions\`
1. **Logic, Lifecycle Races & UI**: check off-by-one/null/error paths. Search **All Writers of Shared Lifecycle State** for status/claim/lease/counter/timestamp fields; test duplicate arrival, stale overwrites, races, and lock release on throw. Verify deleted files have no surviving imports, and UI \`useEffect\`s clean up on exit.
2. **Security (\`dimension: "security"\`)**: trace untrusted input to sinks (injection CWE-89/78/79, path/symlink CWE-22, SSRF CWE-918, auth/IDOR CWE-284/639, secrets CWE-798).
3. **Stand-In Guards & Chaos**: flag missing timeouts, swallowed errors, gates/scripts that mutate/pass green-while-red, dirty workarounds (raw SQL bypassing repos, \`as unknown as\`/\`as any\` casts, hijacked message kinds), and probe empty/max/concurrent bursts.`,
  convergence: `#### Lens C · \`convergence\`
1. **Contract Parity**: shared IDs, schemas, error shapes, defaults, nullability match via one SSOT.
2. **Entry-Point Reachability**: every new module, route, RPC, CLI, or UI slot is wired live (no orphaned code).
3. **Cross-Wave Integration & Declared Out-of-Scope Edits**: check persisted SQLite/JSON/\`localStorage\` compatibility, duplicated state/mutexes across slices, and audit every file in \`Declared Out-of-Scope Architectural Edits\` for cleanliness, minimality, and zero regressions.`,
};

const REVIEW_GENERAL_LENS = `#### General Lens (Merged Concise Guide)
1. **Spec & Tests**: verify OpenSpec \`ADDED\`/\`MODIFIED\`/\`REMOVED\`/\`RENAMED\` deltas are implemented and tested; flag genuine contract deviations and weak/mock-only tests.
2. **Regressions & Security**: trace callers and all writers of shared lifecycle state for races/cleanup/error gaps; trace untrusted input to sinks and catch Anti-Goodhart/gate weakening or architecture workarounds.
3. **Convergence**: verify shared contract parity, live entry-point wiring, persistence compatibility, and audit declared out-of-scope edits for cleanliness/minimality.`;

export function buildReviewStagePlaybook(lens?: ReviewLens): string {
  if (lens && lens !== "general") {
    return `${REVIEW_CORE}\n\n${REVIEW_LENS_GUIDES[lens]}`;
  }
  return `${REVIEW_CORE}\n\n${REVIEW_GENERAL_LENS}`;
}

export const REVIEW_STAGE_PLAYBOOK = buildReviewStagePlaybook();

export const SPEC_REVIEW_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Pre-Execution OpenSpec Audit

Perform a **strictly read-only** spec quality gate before planning/coding so ambiguous contracts or impossible repo assumptions surface early. Host verifies the tree fingerprint; never create, edit, or delete files.

#### 1. Core Rules
- **Facts vs Decisions**: inspect files directly; call \`spec_harness_ask_clarification\` ONLY for an unresolvable product, contract, compatibility, or security decision (2–3 options, 1 recommended), then stop.
- **Respect intentional spec omissions**: check \`.openspec.yaml\` first — \`skip_specs: true\` is valid when a change has no spec-level behavior deltas; audit \`proposal.md\`, \`design.md\`, \`tasks.md\` directly.
- **Actionable findings & explicit closures**: log vague clauses ("handle gracefully") as \`P1\` (\`dimension: "spec"\`). Silence never closes a finding — close resolved items in \`closures: [{ findingId, proof }]\` or re-raise unresolved ones with \`findingId\` & \`chainKey\`.

#### 2. Five-Dimension Audit (\`dimension: "spec"\`)
1. **Goal-Backward Verifiability**: observable outcomes and acceptance criteria are concrete and testable; \`ADDED\`/\`MODIFIED\`/\`REMOVED\`/\`RENAMED\` deltas are unambiguous.
2. **Failure Modes, Boundaries & Sentinels**: error handling, boundary inputs (empty/null/zero/max/unicode/malformed), idempotency/retries, rollback, and out-of-scope guards are defined; sentinels (\`null\`/\`[]\`) never conflate "empty" with "error".
3. **Trust Boundaries & Compatibility**: auth/permissions, path/symlink containment, validation, and persisted DB/\`localStorage\`/config compatibility are covered.
4. **Repo Reality Grounding**: cross-check cited paths, symbols, CLI flags, and scripts against the real repo; flag stale paths or conflicting contracts as \`P1\`.
5. **Wave Decomposability & Test Seams**: tasks partition cleanly into single-writer waves without circular deps or shared-file contention.

#### 3. Submission Checklist
- [ ] All OpenSpec and referenced repo files inspected read-only.
- [ ] Concrete gaps submitted via \`spec_harness_submit_review({ verdict: "fail", ... })\`; prior findings explicitly closed or re-raised; \`verdict: "pass"\` only with zero blocking P0/P1 gaps.`;
