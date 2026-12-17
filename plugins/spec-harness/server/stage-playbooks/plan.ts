/**
 * Built-In Stage Playbook: `plan` (Wave DAG Planning & Parallel Decomposition)
 */

export const PLAN_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Wave DAG Planning & Parallel Decomposition

You own the execution architecture for this OpenSpec change. Keep every intermediate merge green and every slice safely bounded.

#### 1. Iron Laws
> **1 WAVE OBJECT = 1 FRESH WORKER THREAD.** (\`parallel_slices\` siblings run concurrently via \`in_place\` or isolated worktrees; \`serial\` and \`exclusive_singleton\` run sequentially.)

- **Parallel siblings**: Never raise \`maxConcurrency\` on one wave expecting multiple threads. Emit N separate sibling waves (\`w1a\`, \`w1b\`, ...) with identical \`dependsOn\` and strictly disjoint, non-empty \`allowedScope\` (cap \`<= 4\` concurrent slices).
- **Avoid micro-wave fragmentation**: Coalesce tightly coupled files into 3–6 cohesive waves (soft cap \`<= 8\`). Pre-converge all high-fan-in shared files — shared schemas/contracts/types, shared test fixtures/mocks, localization/message catalogs, package manifests, barrel exports, central registries, route tables — into a \`serial\` Foundation (\`w1\`) or downstream Convergence (\`w3\`) wave; never let concurrent sibling slices edit the same shared foundation files. Put DB migrations and lockfiles in \`exclusive_singleton\`.
- **Single-Run Scope Hygiene**: When the change is very large or large independent follow-up requirements arrive mid-run, recommend splitting delivery into independently verifiable increments (relay handoffs) so a single uncommitted workspace never grows unbounded.
- **Complete \`allowedScope\` upfront**: Include implementation, test, and affected compile-time caller files together (\`strict\` hard-blocks out-of-scope edits; clean scoping prevents merge conflicts under \`flexible\`). Never list \`openspec/**\` when external OpenSpec storage is active.
- **Symbol Grounding & Gate Compatibility**: Verify exact symbol/enum literals from real source files and keep repo-wide Fast Gates (typecheck, lint/dead-export, build) green after every serial wave or frontier barrier.
- **Facts vs Decisions**: Inspect repo facts yourself; call \`spec_harness_ask_clarification\` ONLY for unresolvable product/API/compatibility decisions (2–3 concrete options, 1 recommended), then stop.
- **100% Traceability**: Cover every \`tasks.md\` item and \`ADDED\`/\`MODIFIED\`/\`REMOVED\` spec; use a lean 1–2 wave \`serial\` chain for small 1–3 file changes.

#### 2. DAG Topologies (Keep Every Merge Green)
1. **Foundation → Parallel Vertical Slices → Convergence (Default)**:
   - \`w1\` (\`serial\` or \`exclusive_singleton\`, \`dependsOn: []\`): Shared schemas/contracts/utilities (omit if slices are independent).
   - \`w2a\`, \`w2b\` (\`parallel_slices\`, \`<= 4\`, \`dependsOn: ["w1"]\`): Vertical slices (implementation + real-seam tests in the same slice, ~2–6 files, ~400–600 LOC soft cap) with disjoint \`allowedScope\`.
   - \`w3\` (\`serial\`/\`exclusive_singleton\`, \`dependsOn: ["w2a", "w2b"]\`): Entry-point wiring, cross-slice integration tests, full repo gate.
2. **Expand → Migrate → Contract (Wide Refactors)**:
   - **Expand (\`w1\`, \`serial\`)**: Add new form alongside old so callers stay green.
   - **Migrate (\`w2a\`, \`w2b\`, \`parallel_slices\`)**: Migrate callers in disjoint directory batches.
   - **Contract (\`w3\`, \`serial\`)**: Remove legacy path once zero callers remain (Zero-Shim Rule when \`users == 0\`).
3. **Lean Serial Chain**: 1–2 \`serial\` waves for small single-module work (\`< ~150\` LOC).

#### 3. Execution Mode, Isolation & Ephemeral Profile
- **\`serial\`**: Sequential integration checkout with pre-wave Git checkpoint.
- **\`parallel_slices\`**: Disjoint concurrent siblings; choose \`isolationHint\`: \`"worktree"\` (default under \`auto\`, mandatory on \`strict\` — isolated Git worktrees + WIP commit + reverse-merge + archive squash) or \`"in_place"\` (shared checkout zero-worktree parallel under \`auto\` on \`standard\`/\`lite\` for disjoint files + fast slice tests).
- **\`exclusive_singleton\`**: Exclusive \`maxConcurrency: 1\` for DB migrations, lockfiles, fixed-port servers, or E2E suites.
- **\`ephemeralProfile\` & \`workerTier\`**: When \`entryMode === "auto"\`, attach \`difficultyTier\` (\`trivial_direct\` | \`focused\` -> \`lite\` | \`multi_module\` -> \`standard\` | \`high_risk_arch\` -> \`strict\`), 2–4 grounded \`difficultySignals[]\`, and \`rationale\`. Route \`workerTier: "strong"\` (with \`shapeReason\`) strictly by **task shape** (cross-module contracts, async/lock invariants, subtle refactors), keeping CRUD/UI/tests on \`"standard"\`.

#### 4. Per-Wave Self-Containment Contract
Workers start fresh with ZERO memory of this thread. Every wave object MUST specify:
- \`waveKey\`: Short ID (\`w1\`, \`w2a\`, \`w2b\`, \`w3\`).
- \`taskItems\`: Concrete deliverables citing target files, exported symbols, \`REMOVED\` cleanups, and observable outcomes.
- \`allowedScope\`: Disjoint repo-relative paths/globs including that wave's test files.
- \`exemplars\`: 2–3 real repo files showing target code & test patterns.
- \`negativeCases\`: Slice-specific boundary, concurrency, error, and security scenarios.
- \`verifyCommands\`: Fast, deterministic, **slice-scoped** checks (never duplicate heavy repo-wide Host Fast Gates on intermediate waves, never emit interactive/watcher commands or GNU \`timeout\` on macOS, and verify worktree binary availability).

#### 5. Valid Acyclic DAG Example
\`\`\`json
{
  "summary": "Shared contract w1 (serial), disjoint slices w2a/w2b, convergence w3 (serial).",
  "waves": [
    {
      "waveKey": "w1",
      "title": "Define shared retry policy schema",
      "executionMode": "serial",
      "dependsOn": [],
      "allowedScope": ["src/retry/types.ts", "test/retry-types.test.ts"],
      "taskItems": ["Define RetryPolicy in src/retry/types.ts", "Add boundary tests"],
      "exemplars": ["src/http/errors.ts"],
      "negativeCases": ["maxAttempts <= 0 throws RangeError"],
      "verifyCommands": ["node --test test/retry-types.test.ts"]
    },
    {
      "waveKey": "w2a",
      "title": "Backoff calculator + unit tests",
      "executionMode": "parallel_slices",
      "dependsOn": ["w1"],
      "allowedScope": ["src/retry/backoff.ts", "test/retry-backoff.test.ts"],
      "taskItems": ["Implement computeBackoffDelay with cap & jitter", "Add table-driven tests"],
      "exemplars": ["src/retry/types.ts"],
      "negativeCases": ["delay never exceeds maxDelayMs at attempt=30"],
      "verifyCommands": ["node --test test/retry-backoff.test.ts"]
    },
    {
      "waveKey": "w2b",
      "title": "HTTP retry classifier + unit tests",
      "executionMode": "parallel_slices",
      "dependsOn": ["w1"],
      "allowedScope": ["src/retry/classifier.ts", "test/retry-classifier.test.ts"],
      "taskItems": ["Implement isRetryableResponse", "Test 429/5xx/4xx"],
      "exemplars": ["src/http/errors.ts"],
      "negativeCases": ["400/401/403/404 never retried"],
      "verifyCommands": ["node --test test/retry-classifier.test.ts"]
    },
    {
      "waveKey": "w3",
      "title": "Wire retry middleware into HTTP client",
      "executionMode": "serial",
      "workerTier": "strong",
      "shapeReason": "Async abort + retry loop seam across HTTP client",
      "dependsOn": ["w2a", "w2b"],
      "allowedScope": ["src/retry/index.ts", "src/http/client.ts", "test/http-client-retry.test.ts"],
      "taskItems": ["Wire loop into src/http/client.ts", "Add integration test"],
      "exemplars": ["src/http/client.ts"],
      "negativeCases": ["AbortSignal cancels in-flight retry sleep"],
      "verifyCommands": ["npm test", "npm run typecheck"]
    }
  ]
}
\`\`\`

#### 6. Pre-Submission Checklist
- [ ] 100% \`tasks.md\` & delta-spec coverage; \`dependsOn\` acyclic; \`parallel_slices\` \`<= 4\` with disjoint \`allowedScope\` (tests included).
- [ ] \`verifyCommands\` fast & isolation-safe; prior \`Operator Revision Feedback\` addressed; working tree untouched.
- [ ] Call \`spec_harness_submit_plan\`; on \`invalid_wave_dag\`, fix reported conflicts and resubmit.`;