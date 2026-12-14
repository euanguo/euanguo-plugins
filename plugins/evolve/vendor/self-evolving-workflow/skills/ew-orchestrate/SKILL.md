---
name: ew-orchestrate
description: "【主力工作流】需求规划、执行、调试、验证与复盘一条龙编排 — Route, initialize, brainstorm, grill, blueprint, roadmap, analyze, plan, execute, verify, test, debug, review, retrospect and recover work over one canonical Session/Run chain"
argument-hint: <intent> [--goal <goal>] [--auto] [--resume <session-id>] [-y] [-c] [--amend]
session-mode: run
contract:
  discovery: self-described
  consumes: []
  produces: []
version: 0.8.0
---

<deferred_reading>
- [Chain catalog](references/ew-orchestrate.md) — initial intent classification, cold-start fallback, and step thresholds.
- [Planning and chain creation](references/planning.md) — Session chain creation, readonly status short-circuit, and decomposition.
- [Automatic & goal policy](references/auto-policy.md) — `--auto` and `--goal` long-chain stage mapping, decision gates, and retry guards.
- [Goal amendment](references/goal.md) — `--amend` pending-tail change protocol.
- [Boundary grill](references/boundary-grill.md) — embedded mini-review protocol for scope, module, and locked-decision conflicts.
- [Run loop and recovery](references/orchestrator-run-loop.md) — fenced `evolve` CLI dispatch, CLI reads, host mapping, and recovery.
- [Agent usage](references/agent-usage.md) — host subagent dispatch, `evolve agent` CLI options, prompt contract, worktree isolation, and retry rules.
- [Visual review & enhanced reports](references/visual-report.md) — rendered UI visual checks, Mermaid diagrams, and optional self-contained HTML reports (`--visual`).
- [Companion route](references/companion-route.md) — bounded `ew-companion` fast path.
- Steps (loaded when dispatched): [ew-companion](steps/ew-companion/SKILL.md), [ew-init](steps/ew-init/SKILL.md), [ew-brainstorm](steps/ew-brainstorm/SKILL.md), [ew-grill](steps/ew-grill/SKILL.md), [ew-blueprint](steps/ew-blueprint/SKILL.md), [ew-roadmap](steps/ew-roadmap/SKILL.md), [ew-analyze](steps/ew-analyze/SKILL.md), [ew-plan](steps/ew-plan/SKILL.md), [ew-execute](steps/ew-execute/SKILL.md), [ew-verify](steps/ew-verify/SKILL.md), [ew-test](steps/ew-test/SKILL.md), [ew-auto-test](steps/ew-auto-test/SKILL.md), [ew-review](steps/ew-review/SKILL.md), [ew-debug](steps/ew-debug/SKILL.md), [ew-retrospective](steps/ew-retrospective/SKILL.md).
</deferred_reading>

<purpose>
Route a user intent to the lightest sufficient **task execution** path. For durable multi-step or verifiable edit work in an Evolve-managed project (or when explicitly invoked via `/ew-orchestrate`), open one canonical topic Session (`evolve session create`) and drive it through the shared Run loop (`orchestrator-run-loop.md`). Standalone knowledge governance, closeout harvesting, Wiki publication, and legacy `.workflow/` migration route to `ew-knowledge` (`evolve skill workflows show ew-knowledge`). Heavyweight multi-iteration campaigns (`arch|debug|improve|planex|review|security|defensive|ui`) belong strictly to explicit `/ew-odyssey --mode <mode>` (`disable-model-invocation: true`, see `references/ew-orchestrate.md`). Modifying Skill packages / Harness behavior itself belongs strictly to explicit `/workflow-evolve` (`disable-model-invocation: true`), never auto-invoked inside task execution.
</purpose>

## Routing Boundaries

<goal_long_chain>
`--goal <goal>` selects long-chain mode. Read `references/auto-policy.md` (and `references/goal.md` when `--amend` is present) to map `<goal>` to `Session.objective` and derive `--definition-of-done`, `boundary_contract`, and observable `goals` persisted on `evolve session create` (`--boundary-contract`, `--goals`, `--goal-mode`, `--auto`), binding `post-goal-audit` before `session complete`. Child steps under `steps/` remain steps of this Session rather than standalone Skill invocations.
</goal_long_chain>

<companion_route>
Inside an Evolve-initialized workspace (or an explicit `/ew-orchestrate` task), raise the bar before opening a new Session:
- **Zero-Session `END` threshold**: pure read-only Q&A, status/CLI queries, **read-only diagnostics / probe scripts / parameter calculations that do not modify production source or project deliverables**, **trivial single-turn edits** (e.g., 1–2 line config/doc/test tweaks needing no durable Run audit or artifact handoff), and standalone edits in projects that have not adopted Evolve Session/Run orchestration exit via `END` without opening a Session (record non-obvious lessons directly via `evolve kb add --kind episodic`).
- **`ew-companion` threshold & Topic Session reuse**: route non-trivial **single-concern deliverable/source edits** (or explicit `/ew-orchestrate` requests) that warrant durable Run tracking — when scope is localizable and no multi-phase architecture decomposition, downstream typed artifact handoff (`current-plan` / `current-execution`), or formal decision gate (`--goal` / `post-*`) is required — to `references/companion-route.md` (`ew-companion` on the canonical Session/Run lifecycle), **regardless of file count**. Check `evolve session list --status open` first: if an open Session on the same topic/module scope already exists (even if prior steps completed), append a step with `evolve session step add` (and `evolve session amend` if needed) rather than opening a duplicate Session. For ongoing multi-turn topic work, seal each turn with `evolve run complete` and keep the Topic Session `open` until the topic milestone finishes (closing with `evolve session complete` at topic wrap-up); simple deliverable fixes skip `outputs/companion-log.md` and `knowledge-reads.json` ceremony unless needed. Execute directly with full model capability in the single Run (no `ew-analyze`/`ew-plan` ceremony and no default subagent fan-out), escalating in the same Session (`run cancel` -> `session step delete` -> `session step add` for `ew-analyze`/`ew-debug` -> `ew-plan` -> `ew-execute` -> `ew-verify`/`ew-review`) only if unexpected cross-module coupling or root-cause ambiguity emerges.
</companion_route>

## Public Flags & Host Mapping

- `-y` — auto-confirm low-risk classification and proposals; NEVER bypasses high risk, confidence < 60, ambiguity requiring user input, failed gates, or drift escalation (and NEVER authorizes Wiki publication).
- `-c` — continue the unique live compatible open Session via `evolve session list --status open` (if 0 match, run cold-start fallback; if >1 match, ask the user to select).
- `--resume <session-id>` — resume exact Session via `evolve session get` / `evolve run get`.
- `--auto` — sets `policy.auto_mode` (`continuation.authority = automatic`) with bounded retries (default `--retry-max 3` attached via `session step add|replace`) and recovery policy (`auto-policy.md`).
- `--goal <goal>` — durable outcome-driven chain (`--goal-mode`, `auto-policy.md`); `<goal>` becomes `Session.objective` and drives `--definition-of-done`, `--boundary-contract`, and `--goals` JSON.
- `--amend` — amend live Session `objective`/`--definition-of-done` and pending-tail chain (`references/goal.md`; Runtime appends `CHG-NNN` automatically).
- **Host capabilities**: use capability-neutral host primitives (parallel/subagent execution with mandatory join/cancel before advancing, structured user prompts, web search, and browser rendering/verification); resolve host-specific tool names via [Host Adapter Mapping](references/orchestrator-run-loop.md#host-adapter-mapping).

<invariants>
1. **One chain** — one canonical Session/Run protocol; no executor-specific Session types.
2. **Session before execution** — `evolve session create` precedes allocating any step Run (except read-only `END` queries). Local or bundled Skills bind through immutable snapshots without Git initialization or commits; validate the package before opening an `ew-init` Session.
3. **Creator owns decomposition** — Evolve persists `boundary_contract` and outcome `goals` on the Session; downstream steps consume without overwriting.
4. **Runtime owns mutation** — never edit SQLite/protocol state directly or bypass fenced CLI commands.
5. **Coordinator proposal & gate discipline** — chain updates follow Run `report.md` `next` (`chain-proposal/1.0`, validated at Run completion) and fenced `evolve session step add|update|delete` + `evolve run decide`. Decision gates under `--auto`/`--goal` MUST pass `--confidence <0-100>`; `CONFIDENCE_SCORE < 60` or `REGROUND_HALT` prevents automatic `proceed` and requires `escalate` (or `fix` with explicit target/evidence) alongside Runtime `--confidence` / `--target-step` validation.
6. **Verdict advances** — advance execution steps only via fenced `evolve run complete ... --verdict done|done_with_concerns` (pass `--next` to seal and immediately allocate the next pending Run in one CLI call), and decision steps via fenced `evolve run decide` (exact CLI syntax and `report.md` verdict mapping in `orchestrator-run-loop.md`).
7. **Historical similarity is read-only** — never selects a Session or binds outputs (Session resolution uses `evolve session list --status open`).
8. **Auto is bounded** — `-y` never skips high risk, low confidence, ambiguity, failed gates, or drift halts.
9. **Running means continue** — when `continuation.authority` is `automatic`, execute the next action and re-read the receipt in the same turn without ending on soft warnings.
</invariants>

<state_machine>
```text
S_PARSE:
  -> S_AMEND    WHEN --amend                  (follow references/goal.md)
  -> S_CONTINUE WHEN --resume <id> OR -c      (resolve live Session)
  -> S_CLASSIFY WHEN intent present           (follow references/ew-orchestrate.md + planning.md)
  -> S_FALLBACK OTHERWISE                     (ask for intent / disambiguation)

# Evaluate S_CLASSIFY guards in exact priority order per references/planning.md:
S_CLASSIFY:
  -> END         WHEN `status` / `状态` / `dashboard` read-only short-circuit (present status and stop)
  -> END         WHEN pure read-only Q&A, read-only diagnostics/probes/calculations (zero deliverable mutation), or trivial 1-turn micro-edits needing no durable Run audit
  -> S_CONTINUE  WHEN `continue` / `next` / `go` / `继续` / `下一步`
  -> S_RUN_LOOP  WHEN existing compatible open Session found (reuse via `session step add` + `run create` when continuing the same topic)
  -> S_FALLBACK  WHEN confidence < 60 or target/intent remains ambiguous
  -> S_DECOMPOSE -> S_CREATE WHEN --goal/--auto long-chain OR broad/cross-boundary (`>= 3` coupled modules or cross-package interfaces or `>= 2` open scope/constraint/DoD questions) OR explicit multi-phase pipeline requested
  -> S_CREATE    WHEN explicit typed step/gate requested (e.g. `analyze`/`plan`/`review`/`verify`/`test`/`blueprint`/`brainstorm`/`grill`/`prototype`, bound `current-plan` for `ew-execute`, tracked issue `--gaps` needing DAG, or UI design/polish routing to `ew-prototype` / `ew-impeccable`)
  -> S_COMPANION WHEN non-trivial single-concern deliverable/source change or verifiable fix warrants durable Run tracking without typed handoff or decision gate — file count irrelevant (references/companion-route.md)

S_AMEND:
  -> S_RUN_LOOP  WHEN amendment committed and pending chain valid
  -> S_FALLBACK  WHEN 0 or >1 open Sessions match, or goals/boundary change requires user decision
  -> END         WHEN cancelled

S_CONTINUE:
  -> S_RECOVER   WHEN active Run is blocked/stuck/failed
  -> S_RUN_LOOP  WHEN unique compatible open Session has next/decide/complete action
  -> S_CLASSIFY  WHEN 0 open Sessions match (cold-start fallback)
  -> S_FALLBACK  WHEN >1 open Sessions match (ask user to choose)

S_RECOVER:
  -> S_RUN_LOOP  WHEN Run transitioned/cancelled/unblocked or escalate resolved
  -> END         WHEN aborted or escalated awaiting user action

S_CREATE -> S_RUN_LOOP WHEN -y AND risk != high AND confidence >= 60 (else S_CONFIRM)
S_CONFIRM -> S_RUN_LOOP (confirmed) | S_CLASSIFY (revised) | END (cancelled)
S_RUN_LOOP -> END (session complete / closeout via ew-knowledge) | S_RECOVER (Run blocked/failed/retry exhausted/escalated) | S_CONFIRM (high-risk amendment)
S_COMPANION -> END (verified) | S_CLASSIFY (scope expands / self-check fails -> cancel active run if any, `session step delete`, and `session step add` in same Session)
S_FALLBACK -> S_CLASSIFY (intent clarified) | S_CONTINUE (Session selected) | END (cancelled)
```
</state_machine>

<task_tracking>
Keep any host UI plan mirrored (never authoritative over SQLite Session state): initialize steps after `session create`, mark `in_progress` on `run create`, `completed` on `run complete`, and record failure reason on `run transition failed`. At Run/phase boundaries (never mid-phase), apply the `Continue -> /clear -> /handoff -> Subagent -> /compact` context hygiene tree in `references/orchestrator-run-loop.md`.
</task_tracking>

<success_criteria>
- Classification is auditable (`ew-orchestrate.md`) and Session exists before step execution.
- Steps execute via `run create` (or `run complete --next`), seal via `run complete`, decide via `run decide`, and recover via `run check` / `run get` / `run transition`.
- Chain amendments use fenced `session step add|update|delete`; post-session closeout and Wiki governance hand off to `ew-knowledge`.
</success_criteria>
