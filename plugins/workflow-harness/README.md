# Workflow Harness (`bb-plugin-workflow-harness`)

A **Routing Playbook (路由 Skill) + 4+1 Deterministic Primitives** plugin for [BB](https://getbb.app): soft Playbooks guide the strong parent model across phases, atomic Skill Packs mount leaf skills cleanly, and deterministic host primitives — not prompt text — enforce gates, heterogeneous blind review, guarded local commits, and honest git audits.

> **Status: v2 Complete (Wave 1 Core + Wave 2 UI).** Includes 4-tier Playbook & Skill Pack stores, `< 1.4 KB` Routing Skill compilation, `wh_session` / `wh_gate` / `wh_review` / `wh_workspace` + `wh_submit_review`, SQLite v2 migration, Composer `@` cascading picker, 360px Thread Cockpit sidebar, 3-space Workbench & Studio with live Routing Skill byte-budget preview, UI-only P0 waiver / sign-off dialogs, and Settings.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin workflow-harness
```

## What ships

- **Five built-in Playbooks** (`playbooks/`): `poteto-engineering`, `tdd-bugfix`, `openspec-delivery`, `research-rfc`, and `security-hardening`, compiled to `< 1.4 KB` Routing Skill Markdown (`compilePlaybookToRoutingSkill`).
- **Five built-in atomic Skill Packs** (`node-packs/`): `code-review`, `parallel-research`, `poteto-architect`, `poteto-simplify`, and `research`. Class B orchestrator skills (`arena`, `interrogate`, `swarm`, etc.) are blocked statically.
- **Four-tier stores**: `builtin` < `global` < `project_external` < `project_repo` (`<repo>/.bb/playbooks/` & `<repo>/.bb/node-packs/`).
- **Composer `@` Cascading Picker (`⌘⇧W`)**: Search + filter (`全部 | 路由工作流 | 单节点包`), grouped by tier (`当前项目 → 全局 → 内置`). Skill Packs insert directly (with optional detail preview); Playbooks drill into phase cards with **`插入整套路由`**, **`只跑这一步`**, and **`从此步接续`**.
- **360px Thread Cockpit Sidebar**: `本线程` vs `项目全部` scope toggle, `AuditStatusBanner`, vertical `PhasePipeline`, and shared evidence blocks (review rounds/seats with `子线程 ↗` links, host gate ledgers with expandable `outputTail`, P0–P3 findings ledger with UI-only P0 waiver, checkpoints/rollback, worktrees, and commits).
- **3-Space Workbench & Studio**:
  - **任务总览 (`sessions`)**: desktop left rail + mobile `<Select>` switcher, responsive horizontal/vertical `PhasePipeline`, tabbed evidence panels (`概览与门禁`, `盲审与 Findings`, `提交与 Worktree`, `事件流`), and pause/complete/abandon controls.
  - **工作室 (`studio`)**: searchable gallery, Playbook editor (ordered phases, `skillPackId`, `requireGateTier`, `reviewPreset`, switches, and **live Routing Skill preview** with exact UTF-8 `xxx / 1400 B` budget counter), and Skill Pack editor.
  - **配置 (`config`)**: embedded `WorkflowSettingsSection` with capability profiles, project gate detection, monotonic floor policy, and 3 explicit `uiOnlyLocks` (`P0 豁免必须界面确认`, `策略放宽必须界面确认`, `交付签收需界面确认（可选）`).
- **4+1 Deterministic Agent Tools**: `wh_session`, `wh_gate`, `wh_review`, `wh_workspace`, plus seat-only `wh_submit_review`. Local commits only — `git push` is physically blocked in `host/git/run-git.ts`.

## Gates

Both run inside `npm run check`:

| Gate | Script | What it enforces |
| --- | --- | --- |
| Structure | `scripts/check-structure.mjs` | No production `.ts`/`.tsx` file over **500 lines**, zero exemptions. Budgets: `core` ≤ 12,500, `host` ≤ 5,500, total ≤ 18,500. Currently **11,464 / 4,960 / 17,408** over **89** production files, max file **488**. |
| Boundaries | `scripts/check-boundaries.mjs` | Four layers, strictly one direction (`lib/` → `kernel/` → `host/` / `server/` → `components/`), zero cycles, zero raw form controls in `components/`. Currently **512 static imports, 4 layers, 0 cycles**. |

## Development

```sh
cd plugins/workflow-harness
npm install
npm run check          # typecheck, typecheck:strict, biome lint, both gates, tests, build
npm run lint:boundaries
```

## Layout

```text
lib/          # Layer 0 — pure domain types, Playbook/SkillPack codecs, monotonic policy, contracts
kernel/       # Layer 1 — pure guards: finding reducer, blind review prompt, commit audit, model cascade
host/         # Layer 2 — machine physics: hardened git, fingerprints, worktrees, gates, Anti-Goodhart
server/       # Layer 3a — SQLite v2 store, 4-tier stores, services, 4+1 tools, RPC/CLI, mention provider
components/   # Layer 3b — React UI on @bb-ui/* (composer/, cockpit/, workbench/, studio/, settings/, ui/)
hooks/        # Layer 3b — pure UI logic & RPC query/mutation hooks
playbooks/    # built-in v2 Playbook JSON
node-packs/   # built-in atomic Skill Pack JSON
presets/      # default capability profiles
skills/       # chat operator skill (<= 60 lines)
scripts/      # structure and boundary gates
```

The test suite runs **50 tests across 18 suites** (`npm run test`), covering real SQLite migration, real git fixtures, honest audits, blind review cascades, and v2 UI pure logic.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full contract.
