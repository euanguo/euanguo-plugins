# Spec Harness Architecture (`plugins/spec-harness`)

This document is the living source of truth for **Spec Harness** — a project-agnostic, deterministic OpenSpec delivery gate for BB.

---

## 1. Design Principles & Invariants

1. **External-First OpenSpec Storage (Zero Target-Repo Intrusion, In-Repo Compatible)**: By default (`specStorageMode: "external"`), Spec Harness stores OpenSpec plans (`proposal.md`, `design.md`, `tasks.md`, `specs/`, `changes/archive/`) outside business repositories under `<hostDataDir>/spec-harness/specs/<projectSlug>/openspec/` (or a user-configured `externalSpecsBaseDir` / per-project `openspecRoot`), keeping target Git repos 100% clean (`git status` and `localCommit` contain business code & tests only). Repositories that already have an in-repo `openspec/` directory remain automatically supported without migration.
2. **Zero Intrusion Into Target Repositories**: Spec Harness never writes `.agents/`, `.claude/`, rules, or plugin state into business repositories or Git worktrees. All skills are served globally by BB's plugin skill loader; external Holdout scripts live under `<hostDataDir>/spec-harness/holdouts/<projectKey>/` and managed specs live under `<hostDataDir>/spec-harness/specs/<projectSlug>/openspec/`.
3. **Zero Trust in Agent Self-Reports**: Agents never advance stages directly and never self-certify checks. The BB Host daemon (`host.ts`) executes all Fast Gates, Milestone Gates, External Holdouts, Anti-Goodhart Diff Guards, tree fingerprints, `openspec validate --strict`, `openspec archive`, and strictly local `git commit`.
4. **Fail-Closed Verification & Physical Read-Only Review**:
   - Unparseable review verdicts, timed-out reviewers, dirty tree mutations during review, or open `P0` / `P1` findings physically block transition to `milestone_gate` and `archive_commit`.
   - Before and after every review thread runs, `host.ts` compares the workspace Git tree fingerprint (`HEAD` + status/diff hash). Any unexpected edit invalidates the review pass.
5. **Local-Only Host Git Policy & Agent Permission Boundary**: Spec Harness Host helpers (`host/git-ops.ts`, `host/worktree-ops.ts`) strictly forbid `git push` at the Host `runGit` boundary and only implement local `git commit` after verified archive. Managed agent threads are instructed via stage prompts and `SKILL.md` never to run `git push`; note that BB's current Plugin SDK (`bb.agents.configure`) does not sandbox provider shell tools, so operators who require hard OS/tool-level push blocking on agent threads should use tighter per-candidate `permissionMode` (e.g., `accept-edits`/`auto` instead of `full`) or host-side remote restrictions.
6. **Project-Agnostic Configuration**: No repository-specific commands, languages, or paths are hardcoded. Configuration resolves through 3 layers: Global Defaults -> OpenSpec Preset (optional) -> Plugin-external Per-Project SQLite Override.

---

## 2. Adaptive 3-Track Stage State Machine

| Track | Intended Scope | Active Stages |
| --- | --- | --- |
| `lite` | Small scoped fixes / single-slice tasks | `waves` (single wave) -> `fast_gate` -> `diff_guard` -> `review` (1-pass) -> `remediation` (if findings) -> `archive_commit` -> `completed` |
| `standard` | Medium multi-file features & refactors | `preflight` -> `plan` (Wave DAG + optional approval pause) -> `waves` -> `fast_gate` -> `diff_guard` -> `review` (parallel heterogeneous blind panel) -> `remediation` -> `milestone_gate` -> `archive_commit` -> `completed` |
| `strict` | High-risk / cross-module architecture changes | `spec_review` -> `preflight` -> `plan` (Wave DAG + optional approval pause) -> `waves` -> `fast_gate` -> `diff_guard` -> `holdout_gate` -> `review` (parallel heterogeneous blind panel + convergence) -> `remediation` -> `simplify` (Proof-Test protected) -> `milestone_gate` -> `archive_commit` -> `completed` |

### Hard State Guards, Wave DAG, Parallel Worktrees & Clarification Gate
- **Acyclic Wave DAG Validation & Dynamic Frontier Scheduler (`server/wave-dag.ts`)**: `plan` stage decomposes tasks into waves (`waveKey`, `dependsOn[]`, `executionMode: serial | parallel_slices | exclusive_singleton`, `maxConcurrency <= 4`, `allowedScope[]`, `verifyCommands[]`). Host rejects cyclic graphs, dangling references, or overlapping/empty `allowedScope` across concurrent `parallel_slices` waves. By default (`autoApprovePlan: false`), the run pauses in `waiting_approval` for operator DAG review (with one-click approval or rejection with revision feedback); operators can opt into `autoApprovePlan: true` globally or per run.
- **Isolated Worktree Parallel Execution & Sequential Merge Gate (`host/worktree-ops.ts`)**: When `failover.enableParallelWorktrees` is enabled and `>= 2` scope-disjoint `parallel_slices` waves are ready (up to `min(effectiveConcurrency, 4)`), Host provisions isolated Git worktrees under `<daemonDataDir>/spec-harness-worktrees/<runId>/<waveKey>` (lifted out of `<daemonDataDir>/plugins/<id>/host-data` so BB permits spawning unmanaged workspaces without HTTP 409 `bb-managed storage` rejection; Fail-Closed if the integration checkout has uncommitted tracked edits), spreads worker candidates across distinct `quotaPoolKey`s and providers (`selectParallelWaveCandidates`), and spawns threads with BB unmanaged host workspaces (`environment: { type: "host", hostId, workspace: { type: "unmanaged", path } }`). Each submitted slice is serialized through `withRunLock`: commit local edits -> reverse-merge latest integration tip into slice (returning conflict files to the slice worker on conflict) -> `--no-ff` merge into integration -> per-merge Host Fast Gate + scoped Anti-Goodhart Diff Guard -> safe worktree cleanup & immediate Dynamic Frontier unlock of downstream waves. On gate failure, integration rolls back cleanly to `beforeSha` while preserving the slice worktree for inspection or `retryFailedWave`.
- **Resilience Controls (429 Dynamic Backoff, Side-Effect Liveness Probe & Pause Safely)**:
  - HTTP `429` / rate-limit failures during `waves` step down `effectiveConcurrency` (`4 -> 2 -> 1`) while failing over the slice inside the exact same `worktreePath` without disrupting healthy siblings.
  - Periodic (60s) and on-demand (`probeWaveLiveness`) Host probes hash live `git status` + diff + `HEAD` (`sideEffectHash`); waves unchanged past `waveStuckTimeoutSec` are flagged `stalledAt` and audited (`wave.stalled`).
  - `pauseRun` ("Pause Safely") halts active threads across waves and review panels via `bb.sdk.threads.stop` while preserving every slice worktree on disk; `resumeRun` re-dispatches paused slices into their preserved worktrees.
- **Lightweight Clarification Gate & Settled Decisions**: During `spec_review`, `preflight`, or `plan`, agents MUST resolve codebase facts themselves and ONLY invoke `spec_harness_ask_clarification` when uncovering a genuine material ambiguity that cannot be answered from the repo or OpenSpec. Answering locks a `SettledDecisionRecord` (`user-approved` / `user-directed`) into SQLite and wakes the waiting thread automatically. Downstream workers receive locked decisions so they never re-ask or override them; independent blind reviewers receive only neutral confirmed specs (with settlement provenance stripped) so review independence is preserved.
- **2-Strike Premise Circuit Breaker**: 2 consecutive failures sharing the same root-cause hypothesis fingerprint (`premiseHash`) pause the run as `blocked` and escalate to the operator.
- **Budget Ceilings**: Configurable max tokens, max wall-clock duration, and max review/remediation rounds (`maxReviewRounds`) pause the run cleanly before runaway spend.
- **Pre-Wave Git Checkpoints**: Before each serial wave starts, Host captures a Git checkpoint (`headSha` + `stashTreeSha` + baseline `untrackedFiles`), enabling one-click lossless rollback without deleting pre-existing untracked files.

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
5. **Vendor Family Heterogeneous Anti-Collision & Parallel Blind Review Panel (`server/review-panel.ts`)**:
   - Infers underlying Vendor Family (`anthropic`, `openai`, `google`, `deepseek`, `xai`, `qwen`, `moonshot`, `zhipu`, `minimax`, `mistral`, `meta`, etc.) so cross-provider aliases of the same model family do not defeat heterogeneous review.
   - In `standard` / `strict` tracks, spawns up to `failover.parallelReviewers` (`1–3`, default `2`) concurrent blind reviewers across distinct Vendor Families and `quotaPoolKey`s with orthogonal lenses (`spec-and-edge`, `security-and-regressions`, `convergence`), enforcing bidirectional completeness checks (missing spec requirements AND unrequested behavior rules).
   - **Strict Consensus & `GAP != PASS`**: Every spawned review slot must complete cleanly; a failed/idle-without-JSON slot triggers slot-level failover or records an explicit `GAP` that blocks passing. Findings merge by normalized `chainKey` with `strongerSeverity`, and closures proposed by one reviewer are rejected if another reviewer re-raises the same `chainKey` in the same round.
6. **Built-In Stage Playbooks (`server/stage-playbooks.ts`, `server/stage-playbooks/*.ts`) & Optional Per-Stage `skills[]` Slot (`StageSkillsConfig`)**:
   - **Built-In Stage Playbooks (Default On via `enableBuiltInStagePlaybooks`)**: Ships 7 deep, Spec-Harness-tailored stage playbooks covering every active LLM stage (`spec_review`: 5-dimension pre-coding OpenSpec & delta audit + facts-vs-decisions gate; `preflight`: grounded exemplar/caller/state-writer/hotspot/worktree-check extraction; `plan`: Wave DAG vertical slicing + Expand-Migrate-Contract wide refactor + `1 wave = 1 fresh worker thread` (`parallel_slices` run in isolated Git worktrees while `serial` / `exclusive_singleton` run sequentially on the integration checkout) + merge-hotspot quarantine + bad/good worked JSON examples; `waves`: behavior-first Red-Green-Refactor TDD + `Name the Break` / `Exercise the Real Thing` / `Mental Mutation Check` + amendment & reverse-merge recovery; `review`: strict read-only adversarial multi-lens audit aligned to `spec-and-edge` / `security-and-regressions` / `convergence`, anchored confidence 100/75/50/25 rubric, shared lifecycle state writers, stand-in guard fidelity, and explicit closure consensus; `remediation`: 6-phase tight red-loop diagnosis + 2-Strike Host-gate premise & repeat-review falsification + closure-ready proof table; `simplify`: 6-lens diff-scoped simplification protecting safety guards, `Settled Decisions`, and proof tests with delete-by-default comment keep-list and zero-churn exit). Injected strictly into matching managed threads via `bb.agents.configure({ instructions })` (every stage well within BB's 32 KiB cap; self-contained fallback rules emitted in `prompts.ts` when disabled) so normal chats keep zero `/` slash-menu clutter and zero token overhead.
   - **Optional External Stage Skills**: Operators can layer locally installed BB/user/project skills per `ModelStage` (global defaults + per-project overrides via `stageSkillsOverrides`), discovered live via `bb.sdk.skills.list` and injected alongside the built-in stage playbook while keeping `bb.agents.configure({ skills: ["spec-harness"] })` strictly limited to this plugin's single public manifest skill.

---

## 4. Zero-Trust Host Layer (`host.ts`)

1. **`host/openspec-bridge.ts`**: Resolves the effective OpenSpec root with external-first priority (`project.openspecRoot` explicit override / `"external"` / `"repo"` > existing `<hostDataDir>/spec-harness/specs/<projectSlug>/openspec/` > existing in-repo `<cwd>/openspec/` backward compatibility > default external managed root). Supports full external CRUD (`createOpenSpecChange`, `readOpenSpecChange`, `updateOpenSpecFile`) with path-traversal and symlink containment guards, runs `openspec validate --strict` and `openspec archive --yes` against `path.dirname(openspecRoot)` when available, and provides a native zero-dependency structural validator and non-destructive delta-merging archive fallback when the `openspec` CLI is not installed or when using a custom directory layout.
2. **`host/git-ops.ts`**: Computes deterministic workspace tree fingerprints (`HEAD` + `git status --porcelain` + staged/unstaged diff SHA-256), captures/restores pre-wave checkpoints, extracts bounded `git diff base..HEAD`, and runs strictly local `git add` + `git commit` (Host `runGit` guard forbids `git push`).
3. **`host/worktree-ops.ts`**: Provisions and inspects managed parallel slice worktrees under `<daemonDataDir>/spec-harness-worktrees/<runId>/<waveKey>` (beside BB's reserved `plugins/` and `worktrees/` roots), computes side-effect liveness hashes, executes commit + reverse-merge + `--no-ff` integration merge + clean integration rollback, and enforces safe cleanup (refuses dirty/unmerged worktree removal unless explicitly forced).
4. **`host/gate-runner.ts`**: Executes Fast Gate commands, Milestone Gate commands, and External Holdout scripts from `<hostDataDir>/spec-harness/holdouts/<projectKey>/` with strict timeouts, bounded log capture, and pre/post tree tamper detection.
5. **`host/anti-goodhart.ts`**: Deterministic diff analyzer scanning added/removed lines and changed paths against built-in generic rules:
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
- `sh_settings`: Global plugin JSON configuration (model cascades, optional per-stage `stageSkills`, default track, `autoApprovePlan`, `specStorageMode`, `externalSpecsBaseDir`, budgets, failover & `parallelReviewers` policy, global Anti-Goodhart rules).
- `sh_projects`: Canonical project registry keyed by `projectKey` (`git-common-dir` / normalized remote / explicit non-Git directory — cleanly isolating Git worktrees and multi-repo containers without cross-talk), storing per-project gate commands, explicit `openspecRoot` override (`null` follows automatic external-first resolution), protected globs, custom Anti-Goodhart rules, cascade overrides, `stageSkillsOverrides`, and holdout descriptors.
- `sh_runs`: Delivery runs (`id`, `project_key`, `change_id`, `openspec_root`, `spec_location`, `track`, `stage`, `status`, `base_sha`, `current_wave_index`, `active_thread_id`, `active_model_stage`, `active_candidate_id`, `active_provider_id`, `active_model`, `last_worker_provider_id`, `last_worker_model`, `review_pre_fp_json`, `review_round`, `premise_strikes`, `last_premise_hash`, `tokens_used`, `attempted_candidates_json`, `compacted_threads_json`, `auto_approve_plan`, `plan_status`, `plan_summary`, `max_wave_concurrency`, `effective_concurrency`, `preflight_json`, `holdout_gate_json`, `milestone_gate_json`, `commit_sha`, `blocked_reason`, `started_at`, `updated_at`, `completed_at`). Each run snapshots its resolved `openspec_root` and `spec_location` at creation and injects the exact external/in-repo change path into all stage prompts and managed thread instructions.
- `sh_waves`: Wave DAG & worktree slice records (`id`, `run_id`, `seq`, `wave_key`, `title`, `depends_on_json`, `execution_mode`, `max_concurrency`, `task_items_json`, `allowed_scope_json`, `exemplars_json`, `negative_cases_json`, `verify_commands_json`, `status`, `thread_id`, `checkpoint_id`, `worktree_path`, `branch_name`, `base_sha`, `merged_sha`, `merge_status`, `active_candidate_id`, `active_provider_id`, `active_model`, `attempted_candidates_json`, `last_activity_at`, `last_side_effect_hash`, `stalled_at`, `fast_gate_json`, `diff_guard_json`, `summary`).
- `sh_clarifications`: Lightweight Clarification Gate questions (`id`, `run_id`, `stage`, `question`, `context`, `options_json`, `recommended_option`, `status`, `answer`, `decision_class`, `created_at`, `answered_at`).
- `sh_settled_decisions`: Locked run decisions (`id`, `run_id`, `topic`, `decision`, `rationale`, `source`, `source_id`, `decision_class`, `created_at`) injected into workers/planners and stripped of provenance during blind review.
- `sh_review_votes`: Parallel heterogeneous review panel slots (`id`, `run_id`, `review_round`, `slot_index`, `thread_id`, `candidate_id`, `provider_id`, `model`, `vendor_family`, `lens`, `status`, `verdict`, `summary`, `findings_count`, `verdict_json`, `error`, `created_at`, `completed_at`).
- `sh_checkpoints`: Pre-wave Git checkpoints (`id`, `run_id`, `wave_id`, `head_sha`, `stash_tree_sha`, `branch_name`, `untracked_files_json`, `created_at`, `restored_at`).
- `sh_findings`: Multi-finding ledger (`id`, `run_id`, `chain_key`, `severity`, `max_severity`, `dimension`, `file`, `line`, `title`, `detail`, `fix`, `status`, `closure_proof`, `review_round`, `created_at`, `updated_at`).
- `sh_amendments`: Controlled spec amendments (`id`, `run_id`, `wave_id`, `target_file`, `reason`, `proposed_change`, `impact`, `status`, `decision_note`, `created_at`, `decided_at`).
- `sh_model_health`: Provider/model/quota-pool cooldown & failure counters (`key`, `host_id`, `provider_id`, `model`, `quota_pool_key`, `consecutive_failures`, `cooldown_until`, `last_error`, `updated_at`).
- `sh_events`: Append-only audit log of state transitions, gate verdicts, failover hops, handoffs, and rollbacks.
- `sh_run_threads`: Per-run managed thread history (`thread_id`, `run_id`, `stage`, `provider_id`, `model`, `created_at`) for UI thread chain display while write/submit authorization remains pinned strictly to `sh_runs.active_thread_id`, active `'running'` rows in `sh_waves` during parallel worktree execution, and active `'running'` rows in `sh_review_votes` during parallel review.
- `sh_managed_threads`: Permanent Zero-Trust tombstone registry (`thread_id`, `run_id`, `stage`, `created_at`) recording every Spec Harness managed thread and detected descendant — intentionally never purged by `deleteRun()` so historical managed threads and their descendants remain permanently locked to read-only access even after a run is deleted or the plugin restarts.

---

## 7. Chat-First Operator Controls, `@`/`#`/`/` Mentions & CLI Parity

Users can drive the full Spec Harness lifecycle directly inside any normal BB chat thread without opening the Workbench UI:

- **Composer `@` / `#` Mention Provider (`server/mention-provider.ts`)**: Registered via `bb.ui.registerMentionProvider({ id: "spec-harness", triggers: ["@", "#"] })` with bounded TTL-cached OpenSpec change discovery (15s TTL, max 30 projects, 1.5s search timeout + `AbortSignal` cancellation). Hidden inside managed execution threads and side-chat forks. Searching surfaces active runs, project OpenSpec changes, quick flow starters (`standard` / `lite` / `strict`), and status overview; resolving injects structured CLI-first + `spec_harness_call` routing instructions at send time.
- **Slash Skill & Shortcut Quick Insertion (`app.tsx`, `skills/spec-harness/SKILL.md`)**: Exposes `/spec-harness` in every provider's slash menu and `Mod+Shift+H` (`spec-harness-insert-flow`), inserting a clean `@Spec Harness` mention pill so the user can continue typing naturally and have the agent auto-route to the matching delivery action.
- **Scheme A Progressive-Disclosure Operator Surface (`server/operator-actions.ts`, `server/cli-spec.ts`, `server/tools-and-cli.ts`, `server.ts`)**:
  - **Single-Source Unified Operator Registry (`server/operator-actions.ts`)**: 50 typed Zod-validated actions covering 100% of backend capabilities (`inspect`, external `spec.*` CRUD/validate/archive, `run.*` / `plan.*` / `clarify.*` / `decision.add` / `amendment.*` / `finding.*` / `wave.*`, `cascade.*`, `settings.*` / `project.*` / `skills.*` / `holdout.*`), plus built-in self-discovery (`help` and `schema` with concrete parameter examples).
  - **Minimal Idle Context Footprint & Token-Optimized Tool I/O (`server/tool-io.ts`, `server/tools-and-cli.ts`)**: Regular user chat threads receive **ONLY 1 lightweight, non-`alwaysListed` universal tool (`spec_harness_call`)** with a strict `z.enum` action schema + the `spec-harness` skill. All AI tool responses emit compact JSON stripping `null`/telemetry-noise fields (preserving semantic empty collections and config objects), enforce a default `16 KiB` character truncation envelope with filter recovery hints (aligned with `spec.read`'s JSON-encoded `maxChars` budget up to `64 KiB` plus envelope headroom so structured spec reads never chop into raw previews), support `detail: "concise" | "detailed"` (default `"concise"`, omitting duplicated `activeWave` and 64-char SHA fingerprints unless `treeTampered === true`), support filtering/pagination on `dashboard` (`bbProjectId`, `activeOnly`, `limit`), `providers.list` (`providerId`, `query`, `limit`), and `spec.read` (`files[]`, `maxChars`), provide complete Zod `.describe()` metadata across all 6 narrow managed stage tools, and return unified structured error envelopes (`{ ok: false, error: { code, message, issues?, recoveryHint, retryable } }`).
  - **Full Declarative CLI (`server/cli-spec.ts`, BB SDK `defineCli`)**: Built with `defineCli` + `cliCommand` + `PluginCliError` (auto `--help` at every level, nearest-match typo hints, `--json` error envelopes, `--<opt>-stdin` support), exposing ergonomic first-class subcommands for everyday operations (`status`, `dashboard`, `doctor`, `providers`, `spec list|create|read|update|validate|archive`, `start`, `plan`, `clarify`, `decision`, `amendment`, `finding`, `wave`, `switch`, `advance`, `pause`, `resume`, `gates`, `probe`, `rollback`, `run preview|delete`, `cascade list|seed|upsert|move|toggle|remove|copy|reset-override|reset-cooldown`, `settings get|set`, `project info|update|detect-gates`, `skills list|set`, `holdout list|save|delete`) plus the universal `bb spec-harness call <action> [--params <json> | --params-stdin]` dispatcher reaching 100% of all 50 actions and nested JSON parameters (such as `spec.create` `specFiles`, `run.start` `waves`, `plan.approve` `waves`, `cascade.move` `orderedIds`).
  - **Strict Zero-Trust Separation**: Active managed execution threads remain strictly pinned to narrow stage-scoped submission tools (`spec_harness_status` + 1–2 submission tools); historical managed threads (including pre-upgrade `pluginMetadata.managed` records), side-chat forks (`ctx.origin.kind === "fork"`), and any child/descendant threads spawned beneath managed threads (`parentThreadId` / `sourceThreadId`) are persisted into `sh_managed_threads` and locked to read-only `spec_harness_status` only. Every mutating operator action AND every non-`status` operator inspection action (preventing workers/reviewers from reading external Holdouts or other runs) enforces Fail-Closed `assertOperatorChatCaller` / `inspectCallerThreadPrivilege` + managed-worktree `cwd` rejection across both `spec_harness_call` and `bb spec-harness` CLI. Note: external operator terminals invoke `bb spec-harness ...` without `ctx.threadId`; just as with the `git push` boundary in Section 1.5, operators who need OS-level prevention against a `full`-permission agent shell unsetting `BB_THREAD_ID` should narrow candidate `permissionMode`.

---

## 8. Zero-Flicker Client Cache & Streamlined Desktop/Mobile UI (`app.tsx`)

- **Unified Client Cache Store (`lib/client-cache.ts`, `hooks/use-harness-data.ts`)**:
  - Single `useSyncExternalStore` cache covering 8 data slices (`dashboard`, `runDetails` LRU 20, `providerCatalogs` 5m TTL, `availableSkills` 5m TTL, `workspacePreviews` LRU 16 / lazy-loaded, `projectInfos` LRU 12 / 30s TTL, `projectChanges` LRU 12 / 20s TTL, `threadSnapshots` LRU 30 / 12s TTL).
  - `localStorage` Warm-Start snapshots (`dashboard`, `lastRun`, `providerCatalog`) are strictly validated through Zod schemas (`dashboardDataSchema`, `runDetailSchema`, `providerCatalogEntrySchema`) with clock-skew checks and automatic self-healing eviction on malformed/outdated entries; valid entries render in 0ms while silently revalidating in the background (`loading: false, refreshing: true`) with generation-guarded `force` refresh, refcounted active-view tracking, immediate `run.deleted` eviction, and store-owned coalesced single-leader realtime invalidation.
  - Cold-start skeletons are wrapped in native `@bb-ui/delayed-loading` (200ms reveal delay) so fast or cached renders never flicker.
- **Shared Primitives**: Subscribes to `packages/bb-ui` via `bb-ui.json`, adhering strictly to native `@bb-ui/*` sizing, typography, and portal scoping (`[data-bb-plugin="spec-harness"]` + `light-dark(...)` tokens): native `Dialog` (`ResponsiveDrawerShell`), `ConfirmDeleteDialog`, `DelayedLoading`, `SettingsSection`/`SettingsRowList`/`SettingsWithControl`/`SettingsListItem`, `Skeleton`, `Alert`, `Pill`, `Collapsible`, `DropdownMenu`, `Tooltip`, and `OverflowFade` scroll cues.
- **Streamlined Action-First Workbench (`navPanel`)**:
  - Compact header with single contextual primary CTA + inline collapsible budget/concurrency strip + stage progress bar.
  - **Action-First Focus Area** above tabs immediately surfacing blocking operator actions (`Clarifications`, `Plan DAG Approval`, `Pending Spec Amendments`, `Blocked / Failed Wave Recovery`) without tab hunting.
  - Condensed **3 focused tabs**: `执行进度` (Wave DAG, worktrees, Diff Guard), `审查与缺陷` (parallel blind review votes, open/resolved findings ledger, amendment history), and `记录与回滚` (lazy-loaded OpenSpec tasks & `git diff --stat`, on-demand Host gates & reports, `Settled Decisions`, thread chain, Git checkpoints & audit events). All project-level config (`Models`, `Gates`, `Holdouts`, `Skills`, `Basics`) lives cleanly in `ProjectConfigDrawer` with direct tab deep-linking.
  - Mobile & Narrow Viewports (`< 768px`): Single-column card layout with top run switcher, cross-run attention bar, sticky bottom thumb-reachable action bar (`env(safe-area-inset-bottom)`), `@bb-ui/overflow-fade` touch-scrollable strips, `@bb-ui/coarse-pointer-sizing`, and zero horizontal overflow.
- **Thread Right Panel (`experimental_tab`)**: Zero-flicker cached run status, budget metrics, direct thread jump, manual next-model switch, findings cards, compact model cascade editor, and amendment approval beside the conversation.
- **Settings (`settingsSection`) & Core-3 Stage `ModelCascadeEditor`**: Displays the 3 core stages (`worker`, `diff_review`, `plan`) by default with an expandable toggle for the 4 advanced stages (`spec_review`, `preflight`, `simplify`, `remediation`), plus one-click online-provider seeding, cross-stage copy, vendor-family collision warnings, project override reset-to-global, auto-detected gate suggestions, and unified sticky unsaved-changes bar.
