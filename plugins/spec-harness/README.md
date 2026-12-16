# Spec Harness for BB

Deterministic, project-agnostic **OpenSpec** delivery harness for [BB](https://getbb.app).

Spec Harness keeps OpenSpec (`openspec/specs/` and `openspec/changes/`) as the single living specification source while moving execution control flow, verification gates, anti-cheating diff guards, heterogeneous code review, and multi-model failover into deterministic BB plugin code.

## Core Capabilities

- **Adaptive 3-Track Ceremony (`lite` / `standard` / `strict`) & 3-Layer Configurable Context Efficiency**: Match verification rigor to task size, and tune Round 2+ incremental review thread reuse (with 4 fail-safe escape hatches), warm-thread in-place repair on first wave gate failure, tiered wave-grouped diff indexing for large changes, single-round review arbitration (`on_dispute` / `split_and_dispute` / `off`) with tamper-proof P0 human waiver guardrail, `strict` preflight merging, and conditional `simplify` across Global Settings, per-Project overrides, and per-Run options (`balanced` [default] / `fast` / `strict_audit` presets + 13 granular knobs).
- **Ordered Per-Stage Model Cascades + Seamless Failover**:
  - Configure an ordered list of `(provider, model, reasoningLevel, serviceTier?, permissionMode?)` candidates for each stage (`plan`, `spec_review`, `preflight`, `worker`, `diff_review`, `simplify`, `remediation`) and reorder dynamically at runtime.
  - **Same-provider fallback**: reuses the active BB thread directly via `threads.send` with explicit `model` / `reasoningLevel` / optional `compactFirst`.
  - **Cross-provider failover**: spawns a continuation thread reusing the same `environmentId` and injects a deterministic **Handoff Capsule** (transcript summary, task state, `@thread:<oldId>` reference, plus a live `git status` / `git diff --stat` snapshot when `inputAccepted` was true).
  - **Shared-quota-pool cooldown & heterogeneous reviewer anti-collision**: skips exhausted quota pools automatically and avoids matching the reviewer model to the worker's active model.
- **Zero-Trust Host Execution (`host.ts`)**:
  - Runs Fast Gates (per wave), Milestone Gates (once after review), and external **Holdout Verification Slots** stored outside target repositories.
  - Verifies Git tree integrity before and after checks and enforces physical read-only review via before/after tree fingerprints.
  - Creates pre-wave Git checkpoints for one-click safe rollback and performs strictly local `git commit` after `openspec archive` (Host git helpers forbid `git push`; prompts instruct managed agents never to push).
- **Generic Pluggable Anti-Goodhart Diff Guard**: Deterministically scans `git diff` to block test weakening (`.skip` / `.only` / deleted tests / dropped assertions), threshold/config downgrades (e.g. `0%` mutation or coverage baselines, `@ts-ignore` / `eslint-disable` spikes), protected paths, and out-of-scope edits, plus custom per-project rules.
- **Fail-Closed Multi-Finding Ledger & Controlled Spec Amendments**:
  - Tracks multiple structured `P0` / `P1` / `P2` findings with anti-downgrade severity chains (`strongerSeverity`), explicit per-ID proof closure, and Fail-Closed blocking of milestone gates and archiving.
  - Supports controlled bidirectional spec amendment proposals (`spec_harness_propose_amendment`) so discovered premise changes are reviewed and synced instead of causing silent drift.
- **External-First Zero-Intrusion Spec Storage**: Defaults to storing OpenSpec changes, delta specs, and archives outside your target Git repo (`<hostDataDir>/spec-harness/specs/<projectSlug>/openspec/` or a custom external path) so business repo commits contain only clean code & tests, while staying automatically backward-compatible with repositories that already contain `openspec/`. Built-in structural validation and non-destructive archiving work even without the `openspec` CLI installed.
- **Chat-First Progressive Disclosure (`@Spec Harness` / `#` / `/spec-harness` / `⌘⇧H`)**: Everyday chats carry only **1 lazy-loaded universal operator tool (`spec_harness_call`)** paired with a **full declarative `bb spec-harness` CLI (`defineCli`)** covering 100% of backend capabilities (`help`/`schema` self-discovery, external `spec.*` CRUD, runs, approvals, cascades, gates, holdouts, settings) — while managed worker/reviewer/planner threads remain strictly locked to narrow stage-scoped submission tools.
- **Zero-Flicker Cached Desktop & Mobile UI**: Unified `useSyncExternalStore` client cache with `localStorage` warm-start, TTL stale-while-revalidate, and `@bb-ui/delayed-loading`, paired with an Action-First 3-tab Workbench (`执行进度` / `审查与缺陷` / `记录与回滚`), Core-3 stage `ModelCascadeEditor` (expandable to all 7 stages), and touch-friendly narrow-viewport layouts.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin spec-harness
```

## CLI Quick Reference

```sh
bb spec-harness --help
bb spec-harness status [runId] [--project <projectId>] [--json]
bb spec-harness spec list|create|read|update|validate|archive ... [--json]
bb spec-harness start <changeId> [--track lite|standard|strict] [--parallel-isolation auto|in_place|worktree] [--project <projectId>] [--auto-approve-plan] [--skip-plan --waves-stdin] [--preflight-stdin] [--parent-thread <threadId> | --no-bind-parent]
bb spec-harness plan approve|reject [runId] [--note <text> | --feedback <text>]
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
bb spec-harness switch|advance|pause|resume|gates|probe|rollback [runId] ...
bb spec-harness run preview|options|delete [runId] [--efficiency-preset balanced|fast|strict_audit] ...
bb spec-harness cascade list|seed|upsert|move|toggle|remove|copy|reset-override|reset-cooldown ...
bb spec-harness settings get|set [--spec-storage-mode external|repo] [--max-review-rounds 3] [--efficiency-preset balanced|fast|strict_audit] [--review-arbitration-mode on_dispute|split_and_dispute|off] [--p0-waiver-policy human_ui_only|ui_or_explicit_chat] [--parallel-isolation auto|in_place|worktree] [--progress-heartbeat-min 30] [--bind-parent-thread true|false] [--parent-notifications milestones|off|raw_auto]
bb spec-harness project info|update|detect-gates [--project <projectId>] [--efficiency-preset balanced|fast|strict_audit|inherit]
bb spec-harness skills list|set --stage <stage> --skills a,b
bb spec-harness holdout list|save|delete [--project <projectId>]
bb spec-harness call <action> [--params <json> | --params-stdin]   # reaches all 55 actions & nested JSON params (`call help` / `call schema`)
bb spec-harness doctor
```

## Architecture & Development

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the complete state machine, SQLite schema, Host/RPC contracts, failover rules, and UI architecture.

```sh
npm install
npm run check
```
