# Workflow Harness v2 Architecture

Workflow Harness v2 replaces the legacy 32-node static DAG compiler, React Flow canvas, and node-execution runtime with **Routing Playbooks (路由 Skill) + 4+1 Deterministic Primitives** and a complete `@bb-ui/*`-native UI.

## Layers (strict one-way dependencies, enforced by `scripts/check-boundaries.mjs`)

1. **Layer 0 (`lib/`)** — pure TypeScript & Zod schemas (zero `node:*`, BB SDK, SQLite, React):
   - `domain-types.ts`: `P0 | P1 | P2 | P3` findings (`P3` non-blocking), `SessionStatus`, `PhaseStatus`, `AuditStatus`, `UiOnlyLockKind`, `TreeFingerprint`, `ReviewVerdictOutputSchema`.
   - `skill-pack.ts`: isomorphic v2 `SkillPackSpec`, Class B orchestrator blocklist, fair-budget `compileSkillPackPrompt`.
   - `playbook.ts`: soft `PlaybookSpec`, `< 1.4 KB` `compilePlaybookToRoutingSkill`, Composer `@` wire codecs (`playbook:*`, `phase:*`, `pack:*`).
   - `policy-schema.ts` / `policy.ts`: monotonic global-to-project policy (`uiOnlyLocks` defaults to `["p0_waiver", "policy_relaxation"]`; `delivery_signoff` is opt-in).
   - `contracts.ts` / `contracts-resources.ts`: single-source `WORKFLOW_ACTIONS` powering RPC, CLI, agent tools, and UI hooks.
2. **Layer 1 (`kernel/`)** — pure deterministic guards (zero IO, zero BB SDK):
   - `finding-reducer.ts`: cross-seat veto, proof >= 8 chars, dispute cap = 1, severity escalation revokes waivers, UI-only guard for P0 waivers.
   - `review-prompt.ts`: blind read-only seat prompt with provenance redaction and contract derived directly from `FINDING_SEVERITIES`.
   - `commit-guard.ts`: honest live `auditStatus` (`verified | stale_gate | unverified_commit | open_blocking_findings | protected_violation`) and commit eligibility checks.
   - `model-cascade.ts`: cooldown-aware heterogeneous seat selection with transparent `degraded` fallback.
3. **Layer 2 (`host/`)** — machine physics (reused intact from v1):
   - `host/git/`: `run-git.ts` (blocks `git push`, isolates hooks/fsmonitor), `fingerprint.ts`, `commit-checkpoint.ts`, `inspect.ts`, `read-diff.ts`.
   - `host/gates/`: `anti-goodhart.ts`, `gate-runner.ts`, `host-job-manager.ts`, `shell-run.ts`.
   - `host/worktree/`: `lifecycle.ts`, `paths.ts`, `seed-and-merge.ts`.
   - `host/openspec/`: external-root OpenSpec operations.
   - `host/presets/`: `repo-presets.ts` confined to `<repo>/.bb/playbooks/` and `<repo>/.bb/node-packs/`.
4. **Layer 3a (`server/` + `server.ts`)** — BB SDK + SQLite + 4+1 tools:
   - `migrations.ts`: append-only (statements 0..20 kept verbatim; v2 drops legacy DAG tables while preserving `wh_config` and creates 9 v2 session/gate/review/finding/worktree/commit/event tables).
   - `playbook-store.ts` & `skill-pack-store.ts`: 4-tier `tiered-store.ts` (`builtin < global < project_external < project_repo`).
   - `session-service.ts`, `gate-service.ts` (sync `<= 60s` + async `HostJobManager` handoff), `review-service.ts` (`parentNotifications: "off"`, immediate schema validation, cascade retry, fail-closed `incomplete`, single consolidated wakeup), `workspace-service.ts` (pre/post-merge Anti-Goodhart, multi-commit `paths[]`).
   - `agent-tools.ts`: 4 parent tools (`wh_session`, `wh_gate`, `wh_review`, `wh_workspace`) + 1 seat-only callback (`wh_submit_review`).
   - `cli-register.ts`: kebab-case top-level groups (`session`, `gate`, `review`, `workspace`, `playbook`, `skill-pack`, `profile`, `policy`, `call`).
   - `mention-provider.ts`: resolves `playbook:*`, `phase:*`, `pack:*`.
5. **Layer 3b (`app.tsx`, `hooks/`, `components/`)** — `@bb-ui/*` native, mobile-first UI (lazy-loaded slots):
   - **Pure UI logic (`hooks/`)**: `composer-picker-logic.ts` (tier grouping & mention codecs), `cockpit-logic.ts` (audit/status metadata, finding counts, subPath parsing), `studio-logic.ts` (drafts, phase reorder, validation, live `compilePlaybookToRoutingSkill` byte counter), `catalog-logic.ts` (`UI_ONLY_LOCK_LABELS`, pickers), `use-workflow-data.ts` (single typed RPC/realtime hook layer).
   - **Composer (`components/composer/`)**: `WorkflowComposerAction.tsx` + `WorkflowComposerPopup.tsx` (cascading desktop two-column / mobile drill-down popup; blurs active input on touch devices, focuses search on fine-pointer desktop).
   - **Shared Cockpit & Thread Sidebar (`components/cockpit/`)**: `AuditStatusBanner.tsx`, `PhasePipeline.tsx` (vertical/horizontal), `EvidenceSections.tsx` (review rounds/seats with `子线程 ↗`, host gate ledgers, P0–P3 findings, checkpoint rollback omitting `targetSha` so server resolves `checkpointSha ?? baseSha`, worktrees, commits, events), `WaiveAndSignoffDialogs.tsx` (`DialogContent` + `COMPACT_DIALOG_SHELL_CLASS`), and `SessionThreadTab.tsx` (360px sidebar).
   - **3-Space Workbench (`components/workbench/`)**: `WorkflowWorkbenchPage.tsx` (`任务总览 | 工作室 | 配置`) + `SessionCockpitView.tsx`.
   - **Studio (`components/studio/`)**: `StudioView.tsx`, `PlaybookEditorView.tsx` (live Routing Skill preview with exact UTF-8 byte counter vs `1400 B`), `SkillPackEditorView.tsx`.
   - **Settings (`components/settings/`)**: `WorkflowSettingsSection.tsx`, `ProfileEditor.tsx`, `PolicyEditor.tsx` (exposing all 3 v2 `uiOnlyLocks`).
   - **Shared UI contracts**: zero raw `<button>/<input>/<select>/<textarea>` in `components/`; zero edits to `bb-ui/**`; every `<SelectTrigger>`/`<SelectContent>` applies `SELECT_TRIGGER_CLASS`/`SELECT_CONTENT_CLASS`; every `<DialogContent>` applies `COMPACT_DIALOG_SHELL_CLASS`; every CSS grid declares `grid-cols-1`.
