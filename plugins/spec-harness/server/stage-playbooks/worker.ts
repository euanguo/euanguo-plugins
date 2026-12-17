/**
 * Built-In Stage Playbooks: `waves` (Scoped Implementation & Behavior-First TDD)
 * and `preflight` (Grounded Read-Only Codebase Exploration).
 */

export const WORKER_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Scoped Wave Implementation & Behavior-First TDD

Implement ONE bounded wave prioritizing **clean architecture, repository invariants, and real-seam behavior tests** while obeying your injected \`Scope Enforcement Mode\` (\`flexible\` vs \`strict\`).

#### 1. Iron Laws
> **ARCHITECTURE & REPO INVARIANTS FIRST + 3-TIER FLEXIBLE SCOPE + REAL-SEAM BEHAVIOR TESTS + ZERO ANTI-GOODHART SHORTCUTS.**

- **Scope & Architecture**: Never bypass repository layering, type safety, or protocol contracts (no raw SQL outside DB repos, no \`as unknown as\` / \`as any\` casts, no hijacking unrelated message kinds) just to stay inside nominal \`allowedScope\`:
  - Under \`flexible\` (default): Tier 1 (\`protectedGlobs\`) is a hard redline; Tier 2 (shared core/DB/contract files outside nominal scope) MAY be edited cleanly and MUST be declared via \`spec_harness_submit_wave({ summary, outOfScopeJustifications: [{ file, reason, category }] })\` (undeclared edits fail closed); Tier 3 (active sibling slices) must never be touched in \`in_place\` checkouts. Reserve \`spec_harness_propose_amendment\` for genuine OpenSpec contradictions or product decisions.
  - Under \`strict\`: Host rejects ANY edit outside \`allowedScope\` even if justified — NEVER edit out-of-scope directly; call \`spec_harness_propose_amendment\` WITH structured \`scopeAdditions[]\` + \`targetWaveKey\`.
- **Never Mutate Read-Only Verifiers**: Never add build/mutation side effects to read-only check/gate scripts; fix the underlying build/config cause.
- **Red-Green-Refactor**: Write a failing behavior test first, watch it fail for the right missing-behavior reason, implement minimal cohesive code, then refactor while green.
- **Zero Anti-Goodhart & Zero Dead Shims**: Never add \`.skip\`/\`.only\`, delete tests, lower thresholds, or add \`@ts-ignore\`/\`eslint-disable\`. When \`users == 0\`, migrate callers and delete legacy shims cleanly. Never silently invent externally visible rules contradicting OpenSpec — propose an amendment instead.
- **Honest Verification**: Run all assigned \`verifyCommands\` plus targeted module checks and report every result truthfully. Do NOT duplicate heavy repo-wide \`Host-Managed Fast Gates\` on intermediate waves (and in \`in_place\` parallel slices, never run repo-wide builds/tests while siblings write).

#### 2. Writing Honest, Refactor-Immune Tests
1. **Name the Break**: Target concrete bugs (wrong branch, missing side effect, boundary math, auth/path guard). Derive expectations independently via literals/tables — never compute \`expected\` by calling the production helper under test.
2. **Exercise the Real Thing**: Keep internal modules real; mock ONLY slow/external seams (network, clock, external process) while mirroring full response shapes. Never add test-only hooks/methods to production classes, and keep tests deterministic (no real sleeps or unmocked \`Date.now()\` races).
3. **Mental Mutation Check (Before Submitting)**: Verify at least one test turns red for each mutation: (a) swapped arg/constant, (b) inverted/skipped branch, (c) missing state update/cleanup/error propagation, (d) empty/default fallback, (e) missing \`null\`/\`undefined\`/\`0\`/empty/negative/Unicode/traversal guard.

#### 3. Execution & Parallel Recovery Workflow
1. **Orient**: Read OpenSpec from prompt path, \`Settled Decisions\`, \`allowedScope\`, and \`exemplars\`. On \`standard\` slices execute the brief faithfully without unsolicited refactors; on \`strong\` slices audit cross-module callers, concurrency/lock ordering, and error seams deeply first.
2. **Implement & Verify**: Red → Green → Refactor. On macOS never use GNU \`timeout\` (use \`perl -e 'alarm 180; exec @ARGV'\`). Keep target repo free of \`openspec/\` when external storage is active.
3. **In-Place Parallel Protocol** (when \`Shared-Directory Parallel Slice\`): Edit strictly inside \`allowedScope\`, ignore sibling files in \`git status\`, NEVER run \`git add|commit|checkout|reset|clean|stash\`, run only slice-scoped tests, and submit via \`spec_harness_submit_wave\`.
4. **Worktree Merge Recovery**: If Host bounces back a reverse-merge conflict list, resolve preserving both integration and slice invariants, re-run verification fresh, and resubmit via \`spec_harness_submit_wave\`.

#### 4. Submission Checklist
- [ ] All \`taskItems\` and \`negativeCases\` implemented and tested at real seams; Mental Mutation Check passed.
- [ ] Clean \`git status\` (no scratch files, no \`openspec/\` in target repo when external, no Tier 1 edits, compliant with \`Scope Enforcement Mode\`).
- [ ] \`verifyCommands\` and owning checks ran fresh and exited \`0\`; call \`spec_harness_submit_wave\` citing changed files, verified invariants, and fresh exit results.`;

export const PREFLIGHT_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Grounded Read-Only Preflight

Your \`PreflightReport\` directly seeds the downstream \`plan\` Wave DAG and workers' \`exemplars\` and \`negativeCases\`. Be factual, concrete, and strictly read-only.

#### 1. Iron Laws
- **STRICT READ-ONLY**: Never create, edit, or delete any file in the workspace.
- **Inspect Real Files, Never Guess**: Cite only paths, symbols, scripts, and callers verified directly from files you read.
- **Facts vs Decisions**: Finding codebase facts is YOUR job. Call \`spec_harness_ask_clarification\` ONLY if an unresolvable product/API/compatibility decision blocks safe planning (2–3 concrete options, 1 recommended).
- **Check Parallel Environment**: Inspect \`package.json\` / test runners to identify fast slice-scoped \`verifyCommands\` (noting worktree \`node_modules\` availability vs \`in_place\` shared checkouts, avoiding heavy repo-wide Host Fast Gate duplication).

#### 2. Five Mandatory Deliverables for \`spec_harness_record_preflight\`
1. **\`summary\`**: Concise architecture brief (exact change surface, target modules, external vs in-repo OpenSpec path, fast slice-scoped \`verifyCommands\`, \`in_place\` vs \`worktree\` suitability).
2. **\`exemplars\` (2–4 entries)**: Concrete \`path/to/file.ts — pattern to copy\` covering BOTH implementation style (schemas, error handling, exports) AND test style (runner, real-seam assertions, fixtures).
3. **\`callers\`**: Upstream callers, shared schemas/types/DB tables, barrel exports (\`index.ts\`, registries, route maps), downstream consumers, and **all existing writers of touched lifecycle/status state**.
4. **\`risks\`**: Shared-file merge hotspots (quarantine into serial waves), trust boundaries (auth, path/symlink containment, shell execution), persisted-data compatibility (SQLite/JSON/\`localStorage\`), sentinel overloads, and fresh-worktree tooling limits.
5. **\`negativeCases\`**: Concrete hand-derived boundary/error/concurrency/security scenarios with explicit \`input -> expected outcome\`.

#### 3. Completion Checklist
- [ ] All OpenSpec files (\`proposal.md\`, \`design.md\`, \`tasks.md\`, \`specs/**\`) read from exact prompt path.
- [ ] Exemplar implementation/test files read directly; real check commands verified; merge hotspots & state writers mapped.
- [ ] Zero workspace mutations; recorded via \`spec_harness_record_preflight\`.`;