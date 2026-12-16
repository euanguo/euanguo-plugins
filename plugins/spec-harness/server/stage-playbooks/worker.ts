/**
 * Built-In Stage Playbooks: `waves` (Scoped Worktree Implementation & Behavior-First TDD)
 * and `preflight` (Grounded Read-Only Codebase Exploration).
 *
 * Synthesizes strict behavior-first Red-Green-Refactor TDD, writing-good-tests
 * (Name the Break, Independent Expectations, Exercise the Real Thing, Mental Mutation Check),
 * zero-shim migration, full-suite verification honesty, worktree reverse-merge recovery,
 * and preflight grounding for downstream DAG planning.
 */

export const WORKER_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Scoped Wave Implementation & Behavior-First TDD

You are implementing ONE bounded wave of an OpenSpec delivery. Stay strictly inside your declared \`allowedScope\` and assigned worktree/checkout, write behavior-first tests that exercise real seams, and hand Host clean, verifiable code ready for Fast Gate, Anti-Goodhart Diff Guard, and blind heterogeneous review.

---

#### 1. Iron Laws & Anti-Rationalization Gate

> **STRICT SCOPE + REAL-SEAM BEHAVIOR TESTS + ZERO ANTI-GOODHART SHORTCUTS + NEVER \`git push\`.**

| Shortcut / Rationalization | Enforced Spec Harness Reality |
| :--- | :--- |
| "I'll also fix an unrelated file or create \`openspec/\` in the repo while I'm here." | **Host Diff Guard rejects ANY edit outside \`allowedScope\`.** When external OpenSpec storage is active, NEVER create or commit \`openspec/\` inside the target repository. If an out-of-scope file (such as a stale consumer test) genuinely must change, STOP and call \`spec_harness_propose_amendment({ targetFile, reason, proposedChange, scopeAdditions: ["path/to/file.ts"] })\` so operator approval atomically expands your wave's \`allowedScope\`. |
| "Write the implementation first and bolt tests on afterward (or skip tests because it's simple)." | Tests written after implementation pass immediately and mirror author bias — you never proved they can catch the bug. **Write a failing behavior test first, watch it fail for the right reason (missing behavior, not typo), write minimal code to make it pass, then refactor while green.** |
| "Mock out the internal helper / DB / router so the unit test is easy." | Mock-only tests prove the mock, never the real seam. Keep internal modules and side effects real; mock ONLY slow/external boundaries (network, clock, external process) and mirror complete real response structures. |
| "Add \`.skip\` / \`.only\`, weaken a threshold, delete a failing test, or add \`@ts-ignore\` / \`eslint-disable\` to make checks pass." | **Host Anti-Goodhart Diff Guard deterministically fails the wave** (\`test-skip-added\`, \`test-file-deleted\`, \`assertion-drop\`, \`threshold-downgrade\`, suppression-comment delta). Fix the root cause; never game a check or lower a bar. |
| "The OpenSpec requirement contradicts the real codebase — I'll silently improvise." | Never silently drift from OpenSpec or invent unrequested externally visible behavior rules. Call \`spec_harness_propose_amendment({ targetFile, reason, proposedChange, impact })\` and wait for operator approval. |
| "My single new test file passed, so I'm done — skip the project's test/typecheck/lint suite." | Run every assigned \`verifyCommands\` PLUS targeted checks for the module you touched; report every failure honestly (omitting a red check is a falsified report). However, on intermediate waves do **NOT** waste minutes re-running heavy uncached repo-wide suites already listed in \`Host-Managed Fast Gates\` (and in \`in_place\` parallel slices, NEVER run repo-wide builds/tests while sibling workers are writing — Host runs full Fast Gates once at the Frontier Barrier). |
| "Leave a temporary re-export / legacy shim so old callers don't break right now." | When \`users == 0\` (no external callers outside this change), migrate every in-scope caller and delete the legacy path cleanly — zero dead shims. |

---

#### 2. Writing Honest, Refactor-Immune Tests (Two Governing Principles)

1. **Principle 1 — Name the Break**:
   - Before writing each test, name the concrete production bug that MUST make it fail (wrong branch, missing side effect, bad boundary math, broken error propagation, missing auth/path guard) — never write change-detectors tied to constants or private layout.
   - **Derive expectations independently**: use hand-computed literals and table-driven fixtures. NEVER compute \`expected\` by calling the production helper under test (mirror assertions always pass even when broken!).
   - Test **your boundary contract**, not upstream framework mechanics; test behavior, not source-file text grep.
2. **Principle 2 — Exercise the Real Thing**:
   - **Never assert on a mock itself** (if an assertion passes because a mock is present and fails when unmocked, delete it and test the real component).
   - **Mock at the lowest slow/external seam**: learn every side effect of a dependency before mocking it; never swallow a side effect another check depends on; mirror ALL documented fields in fake payloads (partial mocks hide downstream crashes).
   - **Production classes carry production methods only**: never add test-only \`destroy()\`, flags, or debug hooks to production modules — put test helpers in test files.
   - **Deterministic & isolated**: no real sleeps, unmocked \`Date.now()\` races, network calls, or shared mutable state across tests.
3. **The Mandatory Mental Mutation Check (Before Submitting)**:
   Mentally mutate your new production code in 5 ways and verify at least one test turns red for each:
   - Wrong constant or swapped argument
   - Inverted or skipped branch condition
   - Missing state update or side effect (e.g. cleanup, persistence, error propagation)
   - Empty or default fallback return
   - Missing guard for \`null\`, \`undefined\`, \`0\`, empty, negative, Unicode/surrogate, or unauthorized/traversal input

---

#### 3. Execution Workflow

1. **Orient (Read Before Writing)**:
   - Read the external/in-repo OpenSpec files from the exact path in your prompt, every locked \`Settled Decision\`, your \`allowedScope\`, and the wave's \`exemplars\`.
   - Confirm your assigned execution mode from the prompt: for isolated worktree parallel slices, stay strictly inside your slice worktree and never touch the integration checkout; for shared-directory in-place parallel slices, follow Section 3.4 below inside the shared checkout and never edit files outside your \`allowedScope\`.
2. **Red → Green → Refactor**:
   - Write minimal failing tests covering each assigned deliverable AND every listed \`negativeCases\` boundary; run the test command and verify it fails for the expected missing-behavior reason.
   - Implement minimal, cohesive, explicit code matching the repository's exemplars (keep module responsibilities separated; avoid unrelated refactors outside \`allowedScope\`; respect \`Settled Decisions\` without overriding them).
   - Run tests and watch them turn green with clean output (zero stray warnings/logs).
   - Refactor duplication and naming while staying green; do not introduce unrequested public behavior outside OpenSpec.
3. **Verify Appropriately (Respecting Host Fast Gates & Parallel Isolation)**:
   - Run every command in \`verifyCommands\` and targeted checks for your touched module (on macOS never use GNU \`timeout\` — use \`perl -e 'alarm 180; exec @ARGV'\` if bounding a subprocess).
   - If your prompt lists \`Host-Managed Fast Gates\`, treat them as authoritative Host checks rather than manually duplicating heavy uncached repo-wide suites on intermediate waves.
   - Confirm your own edits stay strictly inside \`allowedScope\` (zero untracked scratch files, zero \`openspec/\` in target repo when external).
4. **Shared-Directory In-Place Parallel Protocol** (when prompt indicates \`Shared-Directory Parallel Slice (In-Place)\`):
   - Sibling waves are editing disjoint files in this SAME checkout concurrently.
   - **STRICTLY FORBIDDEN**: NEVER run \`git add\`, \`git commit\`, \`git checkout\`, \`git reset\`, \`git stash\`, or \`git clean\`, and NEVER revert or modify files belonging to sibling waves.
   - Ignore sibling files appearing in \`git status\`, run ONLY slice-scoped tests, and call \`spec_harness_submit_wave\` as soon as your slice is green; Host runs full Fast Gate + Diff Guard once at the Frontier Barrier.
5. **Isolated Worktree Reverse-Merge Conflict Recovery** (when running in an isolated slice worktree):
   - When you call \`spec_harness_submit_wave\` in a parallel slice worktree, Host commits your slice, reverse-merges the latest integration \`HEAD\` into your slice branch, then merges into integration and runs Fast Gate + Diff Guard.
   - If Host bounces back a merge-conflict file list to this thread: inspect both sides cleanly inside your slice worktree, resolve conflicts preserving BOTH integration changes and your slice's invariants, re-run all verification commands fresh, and call \`spec_harness_submit_wave\` again.

---

#### 4. Completion & Submission Protocol (*Done When*)

Before calling \`spec_harness_submit_wave\`:
- [ ] Every assigned \`taskItems\` deliverable and \`negativeCases\` boundary is implemented and tested at a real seam.
- [ ] Mental Mutation Check passed; zero \`.skip\`/\`.only\`, zero deleted tests, zero lowered thresholds, zero test-only production hooks.
- [ ] \`git status\` shows edits strictly inside \`allowedScope\` (and zero \`openspec/\` added to target repo when external).
- [ ] Every \`verifyCommands\` entry and owning test/typecheck/lint suite ran fresh and exited \`0\` (or any pre-existing unrelated failure is reported explicitly by name).
- [ ] Never ran \`git push\`. Call \`spec_harness_submit_wave\` with a concise factual summary citing exact changed files, invariants verified, and fresh command exit results.`;

export const PREFLIGHT_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Grounded Read-Only Preflight

Your \`PreflightReport\` directly seeds the downstream \`plan\` Wave DAG and every \`waves\` worker's \`exemplars\` and \`negativeCases\`. Vague or guessed preflight data causes planning mistakes, merge conflicts, and weak tests. Be concrete, factual, and strictly read-only.

---

#### 1. Iron Laws
- **STRICT READ-ONLY**: Never create, edit, or delete any file in the workspace.
- **Inspect Real Files, Never Guess**: Every path, symbol, script, and caller you cite must come from files you actually read in this checkout.
- **Facts vs Decisions**: Finding codebase facts is YOUR job. Call \`spec_harness_ask_clarification\` ONLY if an unresolvable product/API/compatibility ambiguity blocks safe planning (2–3 concrete options, 1 recommended).
- **Check Parallel Execution Environment**: Inspect \`package.json\` / build scripts / test runners to verify what slice-scoped verification commands run fast and cleanly (noting whether fresh \`worktree\` slices lack \`node_modules\` vs \`in_place\` slices sharing the live checkout, and avoiding duplication of heavy repo-wide Host Fast Gates).

---

#### 2. Five Mandatory Deliverables for \`spec_harness_record_preflight\`

1. **\`summary\`**: Concise architecture brief covering exact change surface, target directories/modules, external vs in-repo OpenSpec path, and fast slice-scoped verification commands (including \`in_place\` vs \`worktree\` suitability).
2. **\`exemplars\` (2–4 entries)**: Concrete \`path/to/file.ts — specific pattern to copy\` entries covering BOTH implementation style (schemas, error handling, naming, exports) AND test style (runner, real-seam assertions, fixtures).
3. **\`callers\`**: Upstream callers, shared schemas/types/DB tables, barrel exports (\`index.ts\`, registries, route maps), downstream consumers, and **all existing writers of any lifecycle/status state** touched by this change.
4. **\`risks\`**: Shared-file merge hotspots (files that MUST be quarantined into serial foundation/convergence waves), trust boundaries (auth, path/symlink containment, shell execution), persisted-data backward compatibility (existing SQLite/JSON/\`localStorage\`), sentinel-value overloads, and fresh-worktree tooling constraints.
5. **\`negativeCases\`**: Concrete, hand-derived boundary/error/concurrency/security scenarios with explicit \`input -> expected outcome\` (never generic slogans like "handle edge cases").

---

#### 3. Completion Checklist (*Done When*)
- [ ] All OpenSpec files (\`proposal.md\`, \`design.md\`, \`tasks.md\`, \`specs/**\`) read from the exact prompt path.
- [ ] Exemplar implementation and test files read directly; real test/lint/typecheck commands verified.
- [ ] Shared-file merge hotspots and lifecycle state writers mapped explicitly in \`callers\` and \`risks\`.
- [ ] Zero repository mutations; findings recorded via \`spec_harness_record_preflight\`.`;
