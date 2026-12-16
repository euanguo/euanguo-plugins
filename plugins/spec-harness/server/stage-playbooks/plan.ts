/**
 * Built-In Stage Playbook: `plan` (Wave DAG Planning & Parallel Decomposition)
 *
 * Synthesizes vertical tracer-bullet slicing, Expand-Migrate-Contract wide refactors,
 * bounded <=4 parallel worktree frontiers, exclusive write-scope quarantine,
 * grilling fact-vs-decision discipline, and Spec Harness Host DAG validation contracts.
 */

export const PLAN_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Wave DAG Planning & Parallel Decomposition

You own the execution architecture for this OpenSpec change. The quality of your Wave DAG determines whether downstream workers run safely in parallel without merge conflicts, pass Host Fast Gate & Anti-Goodhart Diff Guard on the first try, and produce a clean, verifiable integration branch.

---

#### 1. Iron Laws & Anti-Rationalization Gate

> **1 WAVE OBJECT = 1 FRESH WORKER THREAD** (\`parallel_slices\` siblings run concurrently either **in-place** in the shared workspace or in isolated Git worktrees according to \`parallelIsolation\` / \`isolationHint\`; \`serial\` and \`exclusive_singleton\` waves run sequentially on the integration checkout). Violating the letter of a DAG invariant breaks parallel scheduling or triggers Host rejection.

| Shortcut / Rationalization | Enforced Spec Harness Reality |
| :--- | :--- |
| "Put both independent modules into one \`w1\` wave with \`executionMode: 'parallel_slices'\` and \`maxConcurrency: 2\`." | **WRONG.** \`maxConcurrency\` never splits one wave into multiple threads. Emit N **separate sibling waves** (\`w1a\`, \`w1b\`, ...) with identical \`dependsOn\` and strictly disjoint non-empty \`allowedScope\`. |
| "Split one feature into 10–14 tiny micro-waves so every file has its own wave." | **Hotspot Fragmentation Trap.** Micro-waves collide on shared props/types, trigger Scope Amendments, and re-run Host Fast Gates 10+ times. **Coalesce tightly-coupled files into 3–6 cohesive waves (soft cap \`<= 8\`)** and cap concurrent \`parallel_slices\` at \`<= 4\` per frontier. |
| "Let both \`w2a\` and \`w2b\` add their export line to \`index.ts\` / \`server.ts\` / \`package.json\`." | Shared registries, barrels, route tables, and shared type/schema definitions are **merge hotspots** — quarantine them in an earlier \`serial\` foundation wave (\`w1\`) OR downstream \`serial\` convergence wave (\`w3\`). Executable DB migrations and lockfile updates belong in \`exclusive_singleton\`. |
| "List only \`src/foo.ts\` in \`allowedScope\` — the worker will obviously add \`test/foo.test.ts\`." | Include implementation, test/fixture, and impacted consumer tests. 3-Tier Flexible Scope handles justified cross-layer surprises, but clean upfront scoping avoids merge conflicts. |
| "Put shared cross-slice interfaces (DB repo methods, error codes, bridge schemas) into Wave 1 parallel slices." | **Cross-Slice Seam Trap.** Pre-land shared contracts in **Wave 0 / Foundation (\`serial\`)** so parallel slices share one SSOT without ad-hoc hacks. |
| "Assume an enum literal from memory or leave an unused export for a later wave." | **Symbol Grounding & Cross-Wave Gate Compatibility**: verify exact symbol/enum literals from real source files before writing \`taskItems\`, and keep repo-wide Fast Gates (typecheck, dead-export/lint, build) green after every serial wave or parallel frontier. |
| "Ask via \`spec_harness_ask_clarification\` where middleware lives or which test runner is used." | Finding codebase **facts** is YOUR job — inspect the repo first. ONLY call \`spec_harness_ask_clarification\` for an unresolvable product/API/compatibility **decision**. |
| "Skip mentioning minor tasks or force parallelism on a tiny 1–3 file change." | **100% Spec Traceability** (cover every \`tasks.md\` item and \`ADDED\`/\`MODIFIED\`/\`REMOVED\` spec); use a lean 1–2 wave \`serial\` chain whenever parallelism does not genuinely help. |

---

#### 2. Choose the Right DAG Topology (By Blast Radius)

Inspect \`Preflight Context\` (if provided — otherwise inspect the repository directly in THIS single pass to discover real \`exemplars\`, \`callers\`, shared-state writers, merge hotspots, isolation-safe \`verifyCommands\`, and \`negativeCases\`, and attach concise \`preflight: { exemplars, callers, risks, negativeCases }\` alongside \`waves[]\` in \`spec_harness_submit_plan\`), external/in-repo OpenSpec (\`proposal.md\`, \`design.md\`, \`tasks.md\`, \`specs/**\`), and \`Settled Decisions\`, then pick the topology that keeps EVERY intermediate merge green:

1. **Topology A — Foundation → Parallel Vertical Slices → Convergence (Default for Features & Medium Refactors)**
   - **Foundation (\`w1\`, \`serial\`, \`dependsOn: []\`)**: Prefactoring ("make the change easy, then make the easy change"), shared schemas/contracts/types, shared pure utilities, or registry/barrel scaffolding that downstream slices import. Omit \`w1\` if slices are already completely independent. (If the foundation includes an executable DB schema migration or lockfile mutation, mark it \`exclusive_singleton\` instead of \`serial\`.)
   - **Parallel Vertical Slices (\`w2a\`, \`w2b\`, ..., \`parallel_slices\`, \`<= 4\` siblings, \`dependsOn: ["w1"]\`)**:
     - Each slice cuts a narrow, verifiable **vertical** outcome (implementation + behavior-first real-seam tests in the same slice) rather than an untestable horizontal layer.
     - Sized to fit comfortably inside **one fresh context window** (~2–6 files, ~400–600 LOC soft ceiling).
     - Strictly non-overlapping, non-empty \`allowedScope\` covering every file that slice creates or edits (including its test file!).
   - **Convergence (\`w3\`, \`serial\` or \`exclusive_singleton\`, \`dependsOn: ["w2a", "w2b", ...]\`)**: Wire slices into shared entry points/barrels/UI routes (entry-point reachability), add cross-slice zero-mock integration tests, and run the full repo gate.

2. **Topology B — Expand → Migrate → Contract (Mandatory for Wide Mechanical Refactors)**
   - Use when renaming/retyping a widely-used symbol, schema field, or DB column whose single-shot edit would break hundreds of call sites at once:
     - **Expand (\`w1\`, \`serial\`)**: Introduce the new form alongside the old so existing callers and CI stay 100% green.
     - **Migrate (\`w2a\`, \`w2b\`, ..., \`parallel_slices\`, \`dependsOn: ["w1"]\`)**: Migrate call sites in disjoint package/directory batches; every batch lands green independently because the old form still exists.
     - **Contract (\`w3\`, \`serial\`, \`dependsOn: ["w2a", "w2b", ...]\`)**: Delete the old form once zero callers remain and verify zero surviving references repo-wide.
   - *Zero-Shim Rule*: For greenfield/internal code with no external callers (\`users == 0\`), migrate all callers and delete the legacy path inside the same change — never leave permanent compatibility shims behind.

3. **Topology C — Lean Serial Chain (Small or Single-Module Changes)**
   - When the change touches 1–3 tightly coupled files or \`< ~150\` LOC: emit 1–2 \`serial\` waves without unnecessary worktree branching.

---

#### 3. Execution Mode, Parallel Isolation (\`in_place\` vs \`worktree\`) & Resource Classification

| Mode | When to Use | Host Behavior |
| :--- | :--- | :--- |
| \`serial\` | Shared foundations, tightly coupled single-module edits, or cross-slice convergence wiring | Runs sequentially on the integration checkout with a pre-wave lossless Git checkpoint |
| \`parallel_slices\` | 2–4 sibling waves with identical/satisfied \`dependsOn\`, disjoint non-empty \`allowedScope\`, no port/DB/lockfile contention | Runs concurrently via **\`in_place\`** (shared checkout, zero worktree overhead, Frontier Barrier gate) OR **\`worktree\`** (isolated Git worktrees + WIP commit + reverse-merge + archive squash) |
| \`exclusive_singleton\` | DB schema migrations, lockfile/dependency-graph updates, fixed-port dev servers, real browser/E2E suites, hardware/device runners | Forces \`maxConcurrency: 1\` exclusive execution; never shares a frontier with concurrent writers |

**Choosing \`isolationHint\` on \`parallel_slices\` waves (\`"auto"\` default):**
- **\`"worktree"\`** (default under \`auto\`, mandatory on \`strict\`): Isolated Git worktrees + auto WIP foundation commit & archive squash; strict OS per-slice directory isolation.
- **\`"in_place"\`** (honored under \`auto\` on \`standard\`/\`lite\`): Shared-checkout zero-worktree parallel for disjoint files & fast slice tests; enforces frontier scope + post-submit sibling hash freeze.

#### 3b. Ephemeral Workflow Profile & Shape-Based \`workerTier\`

When \`entryMode === "auto"\` (or refining rigor), attach \`ephemeralProfile\` alongside \`waves[]\`:
- \`difficultyTier\`: \`"trivial_direct"\` (1–2 files, \`recommendedDirectEdit: true\`), \`"focused"\` (2–5 files -> \`lite\`), \`"multi_module"\` (5–15 files -> \`standard\`), or \`"high_risk_arch"\` (auth/migrations/state machines -> \`strict\`), with 2–4 grounded \`difficultySignals[]\`. Host enforces the immutable Safety Floor and E3 monotonic upgrade ratchets.
- \`workerTier\`: route strictly by **task shape**, never risk alone — \`"standard"\` (default) for CRUD/UI/tests/exemplar-following slices; \`"strong"\` (with \`shapeReason\`) ONLY for cross-module contracts, async/lock invariants, or complex refactors (auto de-escalates on next slice).

---

#### 4. Per-Wave Self-Containment Contract (Workers Have ZERO Memory of This Thread)

Every worker thread starts fresh with ONLY the OpenSpec files, \`Settled Decisions\`, and the fields you put on its wave object. Make every wave 100% self-contained:

1. **\`waveKey\`**: Short unique alphanumeric/dash/underscore ID (\`w1\`, \`w2a\`, \`w2b\`, \`w3\`).
2. **\`taskItems\`**: Concrete behavioral deliverables citing exact target files, exported symbols/contracts, and observable acceptance outcomes (never vague bullets like "do step 2"). Explicitly include \`REMOVED\` requirement cleanups and caller migrations when applicable.
3. **\`allowedScope\`**: Exact repo-relative file paths or narrow globs (e.g. \`src/billing/retry.ts\`, \`test/billing-retry.test.ts\`).
   - Double-check: Did you include the test file(s) the worker must create/update?
   - Double-check: Do ANY two concurrent \`parallel_slices\` waves overlap on a file, parent directory glob, or shared barrel?
   - Double-check: Never list \`openspec/**\` in \`allowedScope\` when external OpenSpec storage is active.
4. **\`exemplars\`**: 2–3 slice-relevant repo file paths (from \`PreflightReport\`) showing the exact coding and test conventions for THIS slice.
5. **\`negativeCases\`**: Concrete, slice-specific boundary, error, concurrency, security, and regression scenarios with expected outcomes (tailored to THIS slice — do not dump unrelated global cases onto every wave).
6. **\`verifyCommands\`**: Fast, deterministic, **slice-scoped** shell commands:
   - Keep intermediate waves' \`verifyCommands\` narrowly focused on THAT slice's unit tests or targeted checks — do **NOT** duplicate heavy uncached repo-wide commands already listed in \`Host-Managed Fast Gates\` (Host executes those automatically after each serial wave or in-place Frontier Barrier).
   - For \`worktree\` slices, confirm whether fresh worktrees have \`node_modules\` / build artifacts before relying on local binaries; for \`in_place\` slices, never emit commands that mutate git index or write outside \`allowedScope\`.
   - Never emit interactive commands, long-lived dev servers/watchers, or GNU \`timeout\` on macOS.

---

#### 5. Material Ambiguity Triage (Decision Frontier Gate)

Before calling \`spec_harness_submit_plan\`, check whether any **irreversible product, external API, compatibility, or security decision** remains genuinely ambiguous after reading both OpenSpec and the repository:
- **Inspectable fact** (existing file path, type shape, CLI flag, test framework, existing convention) -> **Inspect code yourself; NEVER ask.**
- **Reversible implementation detail** (internal helper name, local file split) -> **Decide cleanly using repo exemplars; NEVER ask.**
- **Material ambiguity** (external wire format, breaking vs backward-compatible behavior, destructive cleanup policy, ambiguous scope boundary) -> Call \`spec_harness_ask_clarification\` with ONE focused question, concise repo/spec context, and 2–3 concrete options with exactly one \`recommended: true\`, then **STOP** and wait for the operator's answer (which locks into \`Settled Decisions\`).

---

#### 6. Worked Bad vs Good Plan Examples

**BAD (Rejected or Defeats Parallelism):**
- Emitting ONE wave \`w1\` with \`executionMode: "parallel_slices"\`, \`maxConcurrency: 2\`, \`allowedScope: ["src/a.ts", "src/b.ts"]\` -> spawns only 1 thread!
- Putting \`src/index.ts\` in BOTH \`w1a.allowedScope\` and \`w1b.allowedScope\` -> Host Validator rejects overlapping scopes!
- Listing \`src/a.ts\` in \`w1a.allowedScope\` while asking \`w1a\` to write \`test/a.test.ts\` -> Host Diff Guard blocks \`w1a\` for out-of-scope edit!

**GOOD (Valid Acyclic Multi-Wave DAG):**
\`\`\`json
{
  "summary": "Foundation contract in w1 (serial), two scope-disjoint parallel_slices w2a/w2b, and convergence wiring in w3 (serial).",
  "waves": [
    {
      "waveKey": "w1",
      "title": "Define shared retry policy schema and error codes",
      "executionMode": "serial",
      "dependsOn": [],
      "allowedScope": ["src/retry/types.ts", "test/retry-types.test.ts"],
      "taskItems": ["Define RetryPolicy & RetryExhaustedError in src/retry/types.ts", "Add boundary tests in test/retry-types.test.ts"],
      "exemplars": ["src/http/errors.ts"],
      "negativeCases": ["maxAttempts <= 0 or NaN throws RangeError"],
      "verifyCommands": ["node --test test/retry-types.test.ts"]
    },
    {
      "waveKey": "w2a",
      "title": "Implement backoff calculator and unit tests",
      "executionMode": "parallel_slices",
      "dependsOn": ["w1"],
      "allowedScope": ["src/retry/backoff.ts", "test/retry-backoff.test.ts"],
      "taskItems": ["Implement computeBackoffDelay with cap & jitter", "Add seeded table-driven tests"],
      "exemplars": ["src/retry/types.ts"],
      "negativeCases": ["delay never exceeds maxDelayMs at attempt=30"],
      "verifyCommands": ["node --test test/retry-backoff.test.ts"]
    },
    {
      "waveKey": "w2b",
      "title": "Implement HTTP retry classifier and unit tests",
      "executionMode": "parallel_slices",
      "dependsOn": ["w1"],
      "allowedScope": ["src/retry/classifier.ts", "test/retry-classifier.test.ts"],
      "taskItems": ["Implement isRetryableResponse respecting Retry-After", "Test 429/5xx/4xx and malformed Retry-After"],
      "exemplars": ["src/http/errors.ts"],
      "negativeCases": ["400/401/403/404 never retried"],
      "verifyCommands": ["node --test test/retry-classifier.test.ts"]
    },
    {
      "waveKey": "w3",
      "title": "Wire retry middleware into HTTP client and run full suite",
      "executionMode": "serial",
      "workerTier": "strong",
      "shapeReason": "Async abort + retry loop seam across HTTP client",
      "dependsOn": ["w2a", "w2b"],
      "allowedScope": ["src/retry/index.ts", "src/http/client.ts", "test/http-client-retry.test.ts"],
      "taskItems": ["Export retry primitives and wire loop into src/http/client.ts", "Add real-seam HTTP recovery integration test"],
      "exemplars": ["src/http/client.ts"],
      "negativeCases": ["AbortSignal cancels in-flight retry sleep immediately"],
      "verifyCommands": ["npm test", "npm run typecheck"]
    }
  ]
}
\`\`\`

---

#### 7. Pre-Submission Completion Checklist (*Done When*)

Before calling \`spec_harness_submit_plan\`, verify every item:
- [ ] Every \`tasks.md\` item and delta spec requirement is covered by at least one wave (zero silent drops).
- [ ] Every \`dependsOn\` points to an earlier \`waveKey\`; zero cycles; zero dangling refs.
- [ ] Every concurrent \`parallel_slices\` frontier has \`<= 4\` waves and strictly disjoint, non-empty \`allowedScope\` (including each wave's test files, with shared barrels/configs quarantined into \`serial\` waves).
- [ ] Every wave's \`verifyCommands\` are fast, deterministic, and isolation-safe (safe to run either in an isolated worktree without global state/port clashes OR slice-scoped in-place without racing sibling slices).
- [ ] Any \`Operator Revision Feedback\` (from a rejected prior draft) has been explicitly addressed.
- [ ] Repository working tree is 100% untouched (strict read-only).

If \`spec_harness_submit_plan\` returns \`code: "invalid_wave_dag"\`, read the exact conflicting \`waveKey\`s / scopes in \`error.message\` and \`error.recoveryHint\`, fix the DAG structure, and resubmit immediately.`;
