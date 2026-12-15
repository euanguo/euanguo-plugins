# Spec Harness for BB

Deterministic, project-agnostic **OpenSpec** delivery harness for [BB](https://getbb.app).

Spec Harness keeps OpenSpec (`openspec/specs/` and `openspec/changes/`) as the single living specification source while moving execution control flow, verification gates, anti-cheating diff guards, heterogeneous code review, and multi-model failover into deterministic BB plugin code.

## Core Capabilities

- **Adaptive 3-Track Ceremony (`lite` / `standard` / `strict`)**: Match verification rigor to task size so small fixes stay fast and large multi-wave changes receive full preflight grounding, single-writer waves, two-stage review, and milestone verification.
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
- **Chat-First Invocation (`@Spec Harness` / `#` / `/spec-harness` / `⌘⇧H`)**: Start and drive the entire delivery flow directly inside any BB conversation via `@` / `#` mention autocomplete, composer `+` menu / `⌘⇧H` clean pill insertion (auto-routing natural follow-up text to the right stage/action), `/spec-harness` skill, and operator tools — with strict Zero-Trust isolation preventing managed worker/reviewer threads from invoking operator controls.
- **Zero-Flicker Cached Desktop & Mobile UI**: Unified `useSyncExternalStore` client cache with `localStorage` warm-start, TTL stale-while-revalidate, and `@bb-ui/delayed-loading`, paired with an Action-First 3-tab Workbench (`执行进度` / `审查与缺陷` / `记录与回滚`), Core-3 stage `ModelCascadeEditor` (expandable to all 7 stages), and touch-friendly narrow-viewport layouts.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin spec-harness
```

## CLI Quick Reference

```sh
bb spec-harness status [--run <runId>] [--json]
bb spec-harness changes [--project <projectId>] [--json]
bb spec-harness start <changeId> [--track lite|standard|strict] [--project <projectId>] [--auto-approve-plan]
bb spec-harness plan <approve|reject> <runId> [--note <text> | --feedback <text>]
bb spec-harness clarify <answer|dismiss> <runId> [--id <clarificationId>] --answer <text>
bb spec-harness amendment <approve|reject> <runId> [--id <amendmentId>] [--note <text>]
bb spec-harness wave <retry|probe|cleanup> <runId> [--wave <waveId>] [--force]
bb spec-harness switch <runId> [--reason <text>]
bb spec-harness cascade list [--stage <stage>]
bb spec-harness cascade move --stage <stage> --id <entryId> --to <index>
bb spec-harness gates run --run <runId> --kind fast|milestone|holdout
bb spec-harness rollback --run <runId> --checkpoint <checkpointId>
bb spec-harness doctor
```

## Architecture & Development

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the complete state machine, SQLite schema, Host/RPC contracts, failover rules, and UI architecture.

```sh
npm install
npm run check
```
