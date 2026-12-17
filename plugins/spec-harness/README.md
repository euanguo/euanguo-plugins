# Spec Harness for BB

Deterministic, project-agnostic **OpenSpec** delivery harness for [BB](https://getbb.app).

Spec Harness keeps OpenSpec (`openspec/specs/` and `openspec/changes/`) as the single living specification source while moving execution control flow, verification gates, anti-cheating diff guards, heterogeneous code review, and multi-model failover into deterministic BB plugin code.

## Core Capabilities

- **Unified Dynamic Workflow (`entryMode: "auto"`) + Adaptive 3-Track Ceremony (`lite` / `standard` / `strict`) & E3 Advisory Risk Monitor**: Start from one dynamic entrypoint where the strong Planner inspects real codebase complexity and proposes a bounded per-run `EphemeralRunProfile` (`trivial_direct` / `focused` / `multi_module` / `high_risk_arch`) confirmed alongside the Wave DAG in one step — with objective numeric bounds and transparent E3 runtime risk advisories (`diff_size_exceeded`, `tier2_out_of_scope`, `type_escape_detected`, `p0_finding_detected`, `two_strike_breaker`) that never forcibly overwrite operator options, plus 6-handoff cliff warnings (`handoffCount >= 5`) and 2-Strike Diagnostic Slice Replan (`wave.replan_slice`). Explicit tracks and 3-layer efficiency presets (`balanced` [default: `outOfScopeReviewMode: "review_panel"`, `simplifyPolicy: "off"`] / `fast` / `strict_audit` + 15 granular knobs) remain 100% supported.
- **Ordered Per-Stage Model Cascades (8 Stages incl. `worker_strong`) + Seamless Failover**:
  - Configure an ordered list of `(provider, model, reasoningLevel, serviceTier?, permissionMode?)` candidates for each stage (`plan`, `spec_review`, `preflight`, `worker`, `worker_strong`, `diff_review`, `simplify`, `remediation`) and reorder dynamically at runtime. Individual high-shape waves (`workerTier: "strong"`) draw from `worker_strong` (falling back `worker_strong -> remediation -> worker`) and automatically de-escalate back to `worker` on subsequent standard slices.
  - **Same-provider fallback**: reuses the active BB thread directly via `threads.send` with explicit `model` / `reasoningLevel` / optional `compactFirst` (automatically enabled on `worker_strong` / `remediation` escalations).
  - **Cross-provider failover**: spawns a continuation thread reusing the same `environmentId` and injects a deterministic **Handoff Capsule** (transcript summary, task state, `@thread:<oldId>` reference, plus a live `git status` / `git diff --stat` snapshot when `inputAccepted` was true).
  - **Shared-quota-pool cooldown & heterogeneous reviewer anti-collision**: skips exhausted quota pools automatically and avoids matching the reviewer model to the worker's active model. `lite`/`standard` default to 1 strong read-only reviewer seat while `strict` defaults to 2 heterogeneous seats (explicit `parallelReviewers` overrides are respected).
  - **Preflight Health Check & Crash Recovery**: `run.start` emits a non-blocking `run.preflight_health_warning` when key stage cascades are empty or cooled-down (and hints `project detect-gates` for 0-gate projects), while startup reconciliation auto-resumes interrupted Host stages, nudges stalled agent threads at most once, and blocks with a parent notice if still stalled. Worktree merge conflicts self-heal on the original worker thread up to 2 attempts before failing with the worktree preserved.
  - **Round 2+ Anti-Moving-Goalposts Review**: Round 2+ blind-review prompts and the built-in review playbook verify only prior P0/P1 closures plus remediation-delta regressions, forbidding new P1/P2 findings on untouched legacy code unless a real P0 is found.
- **Zero-Trust Host Execution (`host.ts`)**:
  - Runs Fast Gates (per wave), Milestone Gates (once after review), and external **Holdout Verification Slots** stored outside target repositories.
  - Verifies Git tree integrity before and after checks and enforces physical read-only review via before/after tree fingerprints.
  - Creates pre-wave Git checkpoints for one-click safe rollback and performs strictly local `git commit` after `openspec archive` (Host git helpers forbid `git push`; prompts instruct managed agents never to push).
- **Audit-Signal Anti-Goodhart Diff Guard (`audit_warn` Default / `strict_block` Opt-In)**: Hard-blocks Tier-1 `protectedGlobs` edits and `in_place` concurrent `sibling-scope-overlap`, while emitting static heuristics (`.skip` / `.only` / deleted tests / dropped assertions / threshold downgrades / `diff-truncated` / `out-of-scope`) as `warn` audit signals by default (`enforcementMode: "audit_warn"`) injected top-of-prompt into the Blind Review Panel for semantic verification (or `"strict_block"` opt-in), plus custom per-project rules.
- **Fail-Closed Multi-Finding Ledger & Controlled Spec Amendments**:
  - Tracks multiple structured `P0` / `P1` / `P2` findings with anti-downgrade severity chains (`strongerSeverity`), explicit per-ID proof closure, and Fail-Closed blocking of milestone gates and archiving.
  - Supports controlled bidirectional spec amendment proposals (`spec_harness_propose_amendment`) so discovered premise changes are reviewed and synced instead of causing silent drift.
- **External-First Zero-Intrusion Spec Storage**: Defaults to storing OpenSpec changes, delta specs, and archives outside your target Git repo (`<hostDataDir>/spec-harness/specs/<projectSlug>/openspec/` or a custom external path) so business repo commits contain only clean code & tests, while staying automatically backward-compatible with repositories that already contain `openspec/`. Built-in structural validation and non-destructive archiving work even without the `openspec` CLI installed.
- **Chat-First Progressive Disclosure (`@Spec Harness` / `#` / `/spec-harness` / `⌘⇧H`)**: Everyday chats carry only **1 lazy-loaded universal operator tool (`spec_harness_call`)** paired with a **full declarative `bb spec-harness` CLI (`defineCli`)** covering 100% of backend capabilities (`help`/`schema` self-discovery, external `spec.*` CRUD, runs, approvals, cascades, gates, holdouts, settings) — while managed worker/reviewer/planner threads remain strictly locked to narrow stage-scoped submission tools.
- **Zero-Flicker Cached Desktop & Mobile UI**: Unified `useSyncExternalStore` client cache with `localStorage` warm-start, TTL stale-while-revalidate, and `@bb-ui/delayed-loading`, paired with an Action-First 3-tab Workbench (`执行进度` / `审查与缺陷` / `记录与回滚`), Core-3 stage `ModelCascadeEditor` (expandable to all 8 stages incl. `worker_strong`), and touch-friendly narrow-viewport layouts.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin spec-harness
```

## CLI Quick Reference

```sh
bb spec-harness --help
bb spec-harness status [runId] [--project <projectId>] [--json]
bb spec-harness spec list|create|read|update|validate|archive ... [--json]
bb spec-harness start <changeId> [--entry-mode auto|explicit] [--track lite|standard|strict] [--profile <json>] [--parallel-isolation auto|in_place|worktree] [--project <projectId>] [--auto-approve-plan] [--initial-plan-draft --waves-stdin | --skip-plan --waves-stdin] [--preflight-stdin] [--settled-decisions-stdin] [--parent-thread <threadId> | --no-bind-parent]
bb spec-harness plan update-draft|approve|reject [runId] [--summary <text> | --note <text> | --feedback <text>] [--waves-stdin] [--profile <json>]
bb spec-harness clarify answer|dismiss [runId] [--id <clarificationId>] --answer <text>
bb spec-harness decision add [runId] --topic <topic> --decision <text>
bb spec-harness amendment approve|reject [runId] [--id <amendmentId>] [--add-scope a,b] [--wave <waveKey>] [--note <text>]
bb spec-harness finding uphold [runId] --id <findingId> [--guidance <text>]
bb spec-harness finding waive [runId] --id <findingId> --reason <text> [--human-confirmed]
bb spec-harness finding approve-p0 [runId] --id <findingId> [--note <text>] [--human-confirmed]
bb spec-harness finding reject-p0 [runId] --id <findingId> [--guidance <text>]
bb spec-harness finding reopen [runId] --id <findingId> [--note <text>]
bb spec-harness wave retry [runId] [--wave <waveId>]
bb spec-harness wave cleanup [runId] --wave <waveId> [--force]
bb spec-harness wave expand-scope [runId] [--wave <waveKey|waveId>] --paths a,b [--reason <text>]
bb spec-harness wave replan [runId] [--wave <waveKey|waveId>] --diagnosis <text> [--worker-tier standard|strong] [--title <text>] [--split-stdin]
bb spec-harness switch|advance|pause|resume|gates|probe|rollback [runId] ...
bb spec-harness run preview|options|delete [runId] [--efficiency-preset balanced|fast|strict_audit] ...
bb spec-harness cascade list|seed|upsert|move|toggle|remove|copy|reset-override|reset-cooldown ...
bb spec-harness settings get|set [--default-entry-mode auto|explicit] [--default-track lite|standard|strict] [--spec-storage-mode external|repo] [--max-review-rounds 3] [--efficiency-preset balanced|fast|strict_audit] [--review-arbitration-mode on_dispute|split_and_dispute|off] [--p0-waiver-policy human_ui_only|ui_or_explicit_chat] [--parallel-isolation auto|in_place|worktree] [--parent-lead-autonomy autonomous|conservative] [--progress-heartbeat-min 0] [--bind-parent-thread true|false] [--parent-notifications milestones|off|raw_auto]
bb spec-harness project info|update|detect-gates [--project <projectId>] [--default-entry-mode auto|explicit|inherit] [--efficiency-preset balanced|fast|strict_audit|inherit]
bb spec-harness skills list|set --stage <stage> --skills a,b
bb spec-harness holdout list|save|delete [--project <projectId>]
bb spec-harness call <action> [--params <json> | --params-stdin]   # reaches all 61 actions & nested JSON params (`call help` / `call schema`)
bb spec-harness doctor
```

## Architecture & Development

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the complete state machine, SQLite schema, Host/RPC contracts, failover rules, and UI architecture.

```sh
npm install
npm run check
```
