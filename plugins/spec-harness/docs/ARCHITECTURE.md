# Spec Harness Architecture (`plugins/spec-harness`)

This document is the living source of truth for **Spec Harness** — a project-agnostic, deterministic OpenSpec delivery gate for BB.

---

## 1. Design Principles & Invariants

1. **Bridge OpenSpec, Never Fork Specs**: OpenSpec (`openspec/specs/` and `openspec/changes/`, plus OpenSpec Stores) remains the single living specification store. Spec Harness owns execution state, verification evidence, model routing, and review gating in plugin-private SQLite.
2. **Zero Intrusion Into Target Repositories**: Spec Harness never writes `.agents/`, `.claude/`, rules, or plugin state into business repositories or Git worktrees. All skills are served globally by BB's plugin skill loader; external Holdout scripts live under `<hostDataDir>/spec-harness/holdouts/<projectKey>/`.
3. **Zero Trust in Agent Self-Reports**: Agents never advance stages directly, never self-certify checks, and never run `git push`. The BB Host daemon (`host.ts`) executes all Fast Gates, Milestone Gates, External Holdouts, Anti-Goodhart Diff Guards, tree fingerprints, `openspec validate --strict`, `openspec archive`, and strictly local `git commit`.
4. **Fail-Closed Verification & Physical Read-Only Review**:
   - Unparseable review verdicts, timed-out reviewers, dirty tree mutations during review, or open `P0` / `P1` findings physically block transition to `milestone_gate` and `archive_commit`.
   - Before and after every review thread runs, `host.ts` compares the workspace Git tree fingerprint (`HEAD` + status/diff hash). Any unexpected edit invalidates the review pass.
5. **Strict Local Git Policy**: Spec Harness commits locally after verified archive only. `git push` is physically absent from `host/git-ops.ts`.
6. **Project-Agnostic Configuration**: No repository-specific commands, languages, or paths are hardcoded. Configuration resolves through 3 layers: Global Defaults -> OpenSpec Preset (optional) -> Plugin-external Per-Project SQLite Override.

---

## 2. Adaptive 3-Track Stage State Machine

| Track | Intended Scope | Active Stages |
| --- | --- | --- |
| `lite` | Small scoped fixes / single-slice tasks | `waves` (single wave) -> `fast_gate` -> `diff_guard` -> `review` (1-pass) -> `remediation` (if findings) -> `archive_commit` -> `completed` |
| `standard` | Medium multi-file features & refactors | `preflight` -> `waves` (single-writer) -> `fast_gate` -> `diff_guard` -> `review` (2-stage: Spec Compliance + Code Quality) -> `remediation` -> `milestone_gate` -> `archive_commit` -> `completed` |
| `strict` | High-risk / cross-module architecture changes | `spec_review` -> `preflight` -> `waves` -> `fast_gate` -> `diff_guard` -> `holdout_gate` -> `review` (2-stage + Cross-Wave Convergence) -> `remediation` -> `simplify` -> `milestone_gate` -> `archive_commit` -> `completed` |

### Hard State Guards & Circuit Breakers
- **Single-Writer Wave Discipline**: At most one wave thread executes per run against a working checkout.
- **2-Strike Premise Circuit Breaker**: 2 consecutive failures sharing the same root-cause hypothesis fingerprint (`premiseHash`) pause the run as `blocked` and escalate to the operator.
- **Budget Ceilings**: Configurable max tokens, max wall-clock duration, and max review/remediation rounds (`maxReviewRounds`) pause the run cleanly before runaway spend.
- **Pre-Wave Git Checkpoints**: Before each wave starts, Host captures a Git checkpoint (`headSha` + `stashTreeSha` for uncommitted work), enabling one-click lossless rollback.

---

## 3. Ordered Per-Stage Model Cascade & Smart Failover

Every stage (`plan`, `spec_review`, `preflight`, `worker`, `diff_review`, `simplify`, `remediation`) maintains an **ordered array of model candidates** `[M1, M2, M3, ...]`:

```ts
interface ModelCandidate {
  id: string;
  providerId: string;
  model: string;
  reasoningLevel?: string;
  serviceTier?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  enabled: boolean;
  compactOnSwitch?: boolean;
  maxRetries?: number;
  cooldownMs?: number;
}
```

### Runtime Routing & Failover Rules
1. **Live Catalog Validation**: Every candidate is validated against BB's live `system.executionOptions` / `providers.list` catalog on the target host.
2. **Dynamic Hot Reordering**: Operators can reorder (`moveUp` / `moveDown` / `pinFirst` / `reorder`), enable/disable, or reset cooldowns via UI or CLI at any time; the next dispatch or failover immediately obeys the new order.
3. **Failure Classification & Shared Quota Pool Cooldown**:
   - Transient transport / 5xx errors: short in-place retry on the same thread up to `maxRetries` (default `1`).
   - Auth (`401` / `403`), quota/rate-limit exhaustion (`429` blocked / `budget-exceeded`), repeated failure, or timeout: marks `(hostId, providerId, model)` — and any sibling candidate sharing the same detected `quotaPoolKey` — into cooldown, then advances to the next healthy candidate.
4. **Same-Provider Thread Reuse vs Cross-Provider Handoff**:
   - **Same provider (`next.providerId === current.providerId`)**: Reuses the **same BB thread** via `bb.sdk.threads.send({ threadId, mode: "auto", model: next.model, reasoningLevel: next.reasoningLevel, serviceTier: next.serviceTier, permissionMode: next.permissionMode, executionInputSources: { model: "explicit", ... }, compactFirst })`. Zero context loss.
   - **Cross provider (`next.providerId !== current.providerId`)**: Spawns a new thread reusing the exact same `environmentId` (preserving the live workspace), injecting a deterministic **Handoff Capsule** containing:
     - Structured run/wave progress, remaining tasks, and failure reason;
     - Bounded transcript digest of the outgoing thread (`events.list` / `output`);
     - Explicit `@thread:<oldThreadId>` reference so the successor can inspect raw history if needed;
     - **`inputAccepted` Safety Split**: When `inputAccepted === false` (refused before execution), auto-failover proceeds immediately with zero dirty-state risk. When `inputAccepted === true` (crashed mid-turn), `host.ts` captures live `git status` + `git diff --stat` into the capsule (and optionally pauses for human confirmation on high-risk stages).
5. **Heterogeneous Reviewer Anti-Collision**: When selecting a candidate for `diff_review` / `spec_review`, the router prefers the highest-priority healthy candidate whose `(providerId, model)` differs from the last active `worker` model, falling back gracefully only if no distinct candidate exists.

---

## 4. Zero-Trust Host Layer (`host.ts`)

1. **`host/openspec-bridge.ts`**: Discovers local `openspec/` roots and registered OpenSpec Stores, parses active changes (`proposal.md`, `specs/`, `design.md`, `tasks.md`), and executes `openspec validate --strict` and `openspec archive --yes` directly via `execFile`.
2. **`host/git-ops.ts`**: Computes deterministic workspace tree fingerprints (`HEAD` + `git status --porcelain` + staged/unstaged diff SHA-256), captures/restores pre-wave checkpoints, extracts bounded `git diff base..HEAD`, and runs strictly local `git add` + `git commit` (**zero `git push` capability**).
3. **`host/gate-runner.ts`**: Executes Fast Gate commands, Milestone Gate commands, and External Holdout scripts from `<hostDataDir>/spec-harness/holdouts/<projectKey>/` with strict timeouts, bounded log capture, and pre/post tree tamper detection.
4. **`host/anti-goodhart.ts`**: Deterministic diff analyzer scanning added/removed lines and changed paths against built-in generic rules:
   - `test-skip-added`: detects newly added `.skip(`, `.only(`, `xit(`, `xdescribe(`, `test.fixme(`, `@pytest.mark.skip`, `t.Skip(`.
   - `test-file-deleted`: flags deleted test/spec files unless explicitly authorized.
   - `assertion-drop`: flags test files where removed assertion calls significantly outnumber added ones.
   - `threshold-downgrade`: flags newly added zeroed/weakened thresholds (e.g. `minKillRatePct: 0`, `coverageThreshold: 0`, `minCoverage: 0`, `@ts-ignore`, `@ts-nocheck`, `eslint-disable` spikes).
   - `protected-path` & `out-of-scope`: rejects edits to protected globs or outside the wave's declared allowed scope.
   - Supports arbitrary per-project custom regex/glob rules.

---

## 5. Findings Ledger & Controlled Spec Amendments

- **Multi-Finding Ledger (`server/findings.ts`)**: Stores structured arrays of findings (`id`, `chainKey`, `severity: P0|P1|P2`, `maxSeverity`, `dimension: spec|code|convergence|security|goodhart`, `file`, `line`, `title`, `detail`, `fix`, `status: open|fixed|waived`, `closureProof`). Re-raised findings inherit `strongerSeverity` and cannot be silently softened; closing requires explicit per-finding `proof`.
- **Controlled Spec Amendments**: Workers discovering stale specs call `spec_harness_propose_amendment` instead of silently diverging. Amendments enter `pending` status in SQLite and are approved/rejected by the operator or Spec Reviewer before being applied.

---

## 6. SQLite Schema & Project Identity

All tables live in BB's plugin SQLite database (`bb.storage.database()`):
- `sh_settings`: Global plugin JSON configuration (model cascades, default track, budgets, failover policy, global Anti-Goodhart rules).
- `sh_projects`: Canonical project registry keyed by `projectKey` (`git-common-dir` / normalized remote / explicit non-Git directory — cleanly isolating Git worktrees and multi-repo containers without cross-talk), storing per-project gate commands, protected globs, custom Anti-Goodhart rules, and holdout descriptors.
- `sh_runs`: Delivery runs (`id`, `project_key`, `change_id`, `track`, `stage`, `status`, `base_sha`, `current_wave_index`, `active_thread_id`, `active_model_stage`, `active_candidate_id`, `active_provider_id`, `active_model`, `last_worker_provider_id`, `last_worker_model`, `review_pre_fp_json`, `review_round`, `premise_strikes`, `last_premise_hash`, `tokens_used`, `attempted_candidates_json`, `compacted_threads_json`, `preflight_json`, `holdout_gate_json`, `milestone_gate_json`, `commit_sha`, `blocked_reason`, `started_at`, `updated_at`, `completed_at`).
- `sh_waves`: Single-writer waves (`id`, `run_id`, `seq`, `title`, `task_items_json`, `allowed_scope_json`, `exemplars_json`, `negative_cases_json`, `status`, `thread_id`, `checkpoint_id`, `fast_gate_json`, `diff_guard_json`, `summary`).
- `sh_checkpoints`: Pre-wave Git checkpoints (`id`, `run_id`, `wave_id`, `head_sha`, `stash_tree_sha`, `branch_name`, `untracked_files_json`, `created_at`, `restored_at`).
- `sh_findings`: Multi-finding ledger (`id`, `run_id`, `chain_key`, `severity`, `max_severity`, `dimension`, `file`, `line`, `title`, `detail`, `fix`, `status`, `closure_proof`, `review_round`, `created_at`, `updated_at`).
- `sh_amendments`: Controlled spec amendments (`id`, `run_id`, `wave_id`, `target_file`, `reason`, `proposed_change`, `impact`, `status`, `decision_note`, `created_at`, `decided_at`).
- `sh_model_health`: Provider/model/quota-pool cooldown & failure counters (`key`, `host_id`, `provider_id`, `model`, `quota_pool_key`, `consecutive_failures`, `cooldown_until`, `last_error`, `updated_at`).
- `sh_events`: Append-only audit log of state transitions, gate verdicts, failover hops, handoffs, and rollbacks.
- `sh_run_threads`: Managed thread registry (`thread_id`, `run_id`, `stage`, `provider_id`, `model`, `created_at`) for thread history lookups while write/submit authorization remains pinned strictly to `sh_runs.active_thread_id`.

---

## 7. Desktop & Mobile-First UI Surface (`app.tsx`)

- **Shared Primitives**: Subscribes to `packages/bb-ui` via `bb-ui.json`, adhering strictly to native `@bb-ui/*` sizing, typography, and portal scoping (`[data-bb-plugin="spec-harness"]` + `light-dark(...)` tokens): native `Dialog` (`ResponsiveDrawerShell`), `ConfirmDeleteDialog` for destructive/high-risk actions (checkpoint rollback, delete run/gate/holdout/candidate), `SettingsSection`/`SettingsRowList`/`SettingsWithControl`/`SettingsListItem`, `Skeleton`, `Alert`, `Pill`, `Collapsible`, `DropdownMenu`, `Tooltip`, and `OverflowFade` scroll cues.
- **Navigation Workbench (`navPanel`)**:
  - Desktop (`>= 960px`): Two-pane layout with filterable sidebar (status filters + attention inbox + standalone Project Config drawer) and active detail workspace featuring direct BB thread navigation (`navigate.toThread`), live budget/duration/circuit-breaker dashboard, embedded OpenSpec tasks & live `git diff --stat` preview, managed thread chain, manual next-model failover, amendment decision notes, and 5 detail tabs (`Pipeline`, `Findings`, `Models`, `Gates & Holdouts`, `Amendments`).
  - Mobile & Narrow Viewports (`< 768px`): Single-column card layout with top run switcher + project config shortcut + cross-run attention bar, sticky bottom thumb-reachable action bar (respecting `env(safe-area-inset-bottom)`), single-row touch-scrollable tab/stage strips with native `@bb-ui/overflow-fade`, native `@bb-ui/coarse-pointer-sizing` (`h-9`/`h-10` on coarse pointers for compact icon buttons and inputs), native `@bb-ui/dialog` (`ResponsiveDrawerShell`) bottom sheets with keyboard-inset avoidance, and zero horizontal page overflow.
- **Thread Right Panel (`experimental_tab`)**: Compact run status, live budget/duration metrics, direct thread jump, manual next-model switch, Findings cards, quick model cascade reorder, and amendment approval with decision notes right beside the active conversation.
- **Settings (`settingsSection`) & Standalone Project Config (`ProjectConfigDrawer`)**: Per-stage ordered model cascade editor with one-click online-provider auto-seeding, cross-stage copy, in-place candidate edit, heterogeneous review collision warnings, project override reset-to-global, auto-detected gate command suggestions (`package.json` / `Cargo.toml` / `go.mod` / `pyproject.toml`), and a unified sticky unsaved-changes bar.
