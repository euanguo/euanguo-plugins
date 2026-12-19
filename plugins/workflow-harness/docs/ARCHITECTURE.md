# Workflow Harness v2 Architecture

Workflow Harness v2 replaces the legacy 32-node static DAG compiler, React Flow canvas, and node-execution runtime with **Routing Playbooks (路由 Skill) + 4+1 Deterministic Primitives**.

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
4. **Layer 3 (`server/` + `server.ts`)** — BB SDK + SQLite + 4+1 tools:
   - `migrations.ts`: append-only (statements 0..20 kept verbatim; v2 drops legacy DAG tables while preserving `wh_config` and creates 9 v2 session/gate/review/finding/worktree/commit/event tables).
   - `playbook-store.ts` & `skill-pack-store.ts`: 4-tier `tiered-store.ts` (`builtin < global < project_external < project_repo`).
   - `session-service.ts`, `gate-service.ts` (sync `<= 60s` + async `HostJobManager` handoff), `review-service.ts` (`parentNotifications: "off"`, immediate schema validation, cascade retry, fail-closed `incomplete`, single consolidated wakeup), `workspace-service.ts` (pre/post-merge Anti-Goodhart, multi-commit `paths[]`).
   - `agent-tools.ts`: 4 parent tools (`wh_session`, `wh_gate`, `wh_review`, `wh_workspace`) + 1 seat-only callback (`wh_submit_review`).
   - `cli-register.ts`: kebab-case top-level groups (`session`, `gate`, `review`, `workspace`, `playbook`, `skill-pack`, `profile`, `policy`, `call`).
   - `mention-provider.ts`: resolves `playbook:*`, `phase:*`, `pack:*`.
5. **Wave 1 UI Shell (`app.tsx`, `hooks/`, `components/`)** — keeps `catalog-pickers.tsx`, `workflow-glyphs.tsx`, `row-identity.ts`, `workbench.css`, `WorkflowComposerAction.tsx`, `picker-ids.ts`, and Settings editors compiling cleanly against `lib/contracts.ts` for Wave 2 Cockpit/Studio/Composer implementation.
