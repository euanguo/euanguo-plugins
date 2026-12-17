/**
 * Built-In Stage Playbooks: `waves` (Scoped Wave Implementation)
 * and `preflight` (Grounded Read-Only Codebase Exploration).
 */

export const WORKER_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Scoped Wave Implementation

Deliver ONE bounded wave with clean architecture, repository invariants, and honest behavior tests, respecting your injected \`Scope Enforcement Mode\` (\`flexible\` vs \`strict\`).

#### 1. Boundaries & Principles
- **Architecture first**: never bypass layering, type safety, or protocol contracts (no raw SQL outside DB repos, no \`as unknown as\`/\`as any\` contract hacks, no hijacking unrelated message kinds) just to stay inside nominal \`allowedScope\`.
- **Scope**: Tier 1 (\`protectedGlobs\`) is a hard redline, and \`in_place\` sibling files must never be touched. Under \`flexible\` (default), clean cross-layer edits to non-protected files are allowed — declare each exact file + reason in \`spec_harness_submit_wave({ outOfScopeJustifications })\` for blind review (Host hard-blocks only under \`strict_block\` or \`scopeEnforcementMode === "strict"\`). Under \`strict\`, never edit outside \`allowedScope\` directly; call \`spec_harness_propose_amendment\` with \`scopeAdditions[]\` + \`targetWaveKey\`.
- **Zero Anti-Goodhart & clean types**: never add \`.skip\`/\`.only\`, delete tests, drop assertions, lower thresholds, or mutate read-only verifier scripts. Do not use type escapes (\`@ts-ignore\`/\`@ts-expect-error\`/\`as any\`) or lint disables to bypass checks; use them narrowly only for genuine third-party type gaps or negative type tests. When \`users == 0\`, migrate callers and delete legacy shims.
- **Behavior tests**: cover new/changed behavior and key failure/boundary scenarios with real-seam automation — avoid mock-only tests, mirror assertions, or test-only production hooks; keep tests deterministic.
- **Posture**: fulfill wave deliverables faithfully. If you spot an obvious adjacent defect or type hazard, fix it cleanly; avoid large refactors. On \`strong\` slices, audit cross-module seams, concurrency/lock ordering, and callers first.

#### 2. Execution & Recovery
1. Orient from the injected OpenSpec path, \`Settled Decisions\`, \`allowedScope\`, and real repo \`exemplars\`; never create \`openspec/\` in the target repo when external.
2. Implement, then run assigned \`verifyCommands\` and report results truthfully. Do not duplicate heavy repo-wide Host Fast Gates on intermediate waves; in \`in_place\` slices never run repo-wide builds/tests while siblings write. On macOS never use GNU \`timeout\` (use \`perl -e 'alarm 180; exec @ARGV'\` or tool timeout).
3. **In-place parallel protocol**: edit strictly inside \`allowedScope\`, ignore sibling files in \`git status\`, never run \`git add|commit|checkout|reset|clean|stash\`, run only slice-scoped tests, submit via \`spec_harness_submit_wave\`.
4. **Worktree conflict self-heal**: if Host bounces back a reverse-merge conflict list, resolve preserving both integration and slice invariants, re-run verification fresh, and resubmit.

#### 3. Submission Checklist
- [ ] \`taskItems\` and \`negativeCases\` implemented and covered at real seams; no test weakening or read-only script mutation.
- [ ] Clean \`git status\` (no scratch files or Tier 1/sibling edits); \`verifyCommands\` exited \`0\` fresh.
- [ ] Call \`spec_harness_submit_wave\` with changed files, invariants verified, and fresh exit results.`;

export const PREFLIGHT_STAGE_PLAYBOOK = `### Built-In Stage Playbook: Grounded Read-Only Preflight

Your \`PreflightReport\` seeds the Wave DAG and workers' \`exemplars\`/\`negativeCases\`. Be factual, concrete, and strictly read-only (never create, edit, or delete files).

#### 1. Core Rules
- **Inspect real files, never guess**: cite only paths, symbols, scripts, and callers verified directly from files you read.
- **Facts vs decisions**: finding codebase facts is your job; call \`spec_harness_ask_clarification\` only if an unresolvable product/API/compatibility decision blocks safe planning (2–3 options, 1 recommended).
- **Parallel environment**: inspect \`package.json\` / test runners for fast slice-scoped \`verifyCommands\` (note worktree \`node_modules\` vs \`in_place\` shared checkouts; avoid duplicating heavy Host Fast Gates).

#### 2. Deliverables for \`spec_harness_record_preflight\`
1. **\`summary\`**: concise architecture brief (change surface, target modules, external vs in-repo OpenSpec path, fast slice-scoped \`verifyCommands\`, \`in_place\` vs \`worktree\` suitability).
2. **\`exemplars\`**: concrete \`path/to/file.ts — pattern to copy\` entries covering implementation and test style.
3. **\`callers\`**: upstream callers, shared schemas/types/DB tables, barrel exports/registries/route maps, downstream consumers, and all writers of touched lifecycle/status state.
4. **\`risks\`**: shared-file merge hotspots, trust boundaries (auth, path/symlink, shell execution), persisted-data compatibility, sentinel overloads, and fresh-worktree tooling limits.
5. **\`negativeCases\`**: concrete boundary/error/concurrency/security scenarios with explicit \`input -> expected outcome\`.

#### 3. Completion Checklist
- [ ] All OpenSpec files read from the prompt path; exemplar files read directly; real check commands verified; hotspots and state writers mapped.
- [ ] Zero workspace mutations; recorded via \`spec_harness_record_preflight\`.`;
