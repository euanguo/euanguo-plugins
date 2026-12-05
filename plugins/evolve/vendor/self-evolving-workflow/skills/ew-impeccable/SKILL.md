---
name: ew-impeccable
description: "【前端单轮打磨】承接 DESIGN.md/PRODUCT.md 的前端实现、UX 审查、精修与动效优化 — Use when the user wants contracted frontend implementation, UX design review, audit, critique, polish, simplify, harden, animate, live browser iteration, or design-system extraction/documentation (`DESIGN.md`, tokens). Inherits visual direction from an approved `/ew-prototype` `DESIGN.md` and `PRODUCT.md`. Not for visual world rolling, backend-only tasks, or multi-round iterative UI campaigns (route campaigns to ew-odyssey / ew-odyssey-ui)."
version: 4.9.2
user-invocable: true
session-mode: run
contract:
  contract_version: 2.1
  consumes: []
  produces: []
argument-hint: "[shape · audit|critique · animate|bolder|colorize|delight|layout|overdrive|quieter|typeset · adapt|clarify|distill · harden|onboard|optimize|polish · init|document|extract|live|generate · hooks|doctor|foundations|pin|teach] [target]"
license: Apache-2.0
---

<!-- Modified for Self-Evolving Workflow. See UPSTREAM.md. -->

Impeccable 4.9.2 (Craft, Audit, Polish & Live Engine) for Self-Evolving Workflow. Visual style discovery, brand selection, and multi-variant layout prototyping live upstream in `ew-prototype` (`frontend` track); `ew-impeccable` inherits the approved prototype's `DESIGN.md`, `.impeccable/design.json`, `design-ref/MASTER.md`, and `PRODUCT.md` to implement, inspect, refine, and document UI surfaces. See [provenance](UPSTREAM.md).

Invoke via your host's Skill or slash command (`audit <target>` / `polish <target>` / `shape <feature>`), or ask the host to read `skills/ew-impeccable/SKILL.md` with your target.

For a bound Evolve Run, use the command and target in its packet, read this entry and the selected playbook with `evolve run read skill`, resolve `<impeccable-base>` and verify script parity against `<bound-commit>` (see **Self-Evolving Workflow Adapter** below), and record verification in the Run `report.md` (`evolve skill workflows show session-run`).

- **Knowledge Gate first (`evolve search --mode context`, distinct from `impeccable context`)**: In an Evolve-managed project, satisfy the Evolve Knowledge Gate **before** opening project files or running `impeccable context`. Inside a bound Evolve Run, follow `evolve skill workflows show session-run` (read `session-priors` via `evolve run read artifact` only when `lookup_scopes` matches; otherwise use CLI `evolve search "<query>" --mode context --session <session> --reads "<run_dir>/knowledge-reads.json" [--task <task>] [--path <path>]`). In standalone invocations, run `evolve search "<1-3 keywords>" --mode context` (see `evolve skill workflows show ew-knowledge`). `PRODUCT.md`, `DESIGN.md`, and `.impeccable/*` are command-authorized workspace outputs.

Core principles:
- **Inherit the approved prototype contract**: Never override or invent a visual direction when `DESIGN.md` / `design-ref/MASTER.md` / `PRODUCT.md` already exist; when starting greenfield UI with no `DESIGN.md` and no incumbent styles, route style exploration to `ew-prototype` first.
- **Scale ambition to the surface's mode**: Persuade and Experience surfaces earn distinctive focus and committed execution; Operate and Read surfaces prioritize precision, scanability, consistency, and native usability.
- **Verify visually and batch fixes**: Inspect the rendered UI at real shipping viewports and batch fixes between inspection rounds.

## Setup

1. Run `node <impeccable-base>/scripts/impeccable.mjs context` (**`impeccable context`**, the design-engine context command — distinct from the Evolve Knowledge Gate `evolve search --mode context`) once per session with `cwd` at project root. Pass a named source file or route as `--target <path>`. It loads `PRODUCT.md`, `DESIGN.md`, any matching surface brief, and native-platform guidance when applicable; follow its directives and do not rerun it.
2. Load the request's playbook from the Commands table below, or [reference/new-work.md](reference/new-work.md) for implementing/extending a surface inside an approved system (and [reference/critique-rubric.md](reference/critique-rubric.md) when Critique Assessment A runs inline).
3. Immediately before ANY UI edit (including small refinements), read [reference/craft-floor.md](reference/craft-floor.md). Do not load it for read-only audits or planning-only runs.

**Launcher unavailable:** On refusal or failure, send a separate message **before the next tool call**: “Context loading did not run; I’ll read the existing project context directly.” Then read existing `PRODUCT.md`, `DESIGN.md`, and `design-ref/MASTER.md` directly (for a bare no-argument invocation, follow the static menu fallback in [reference/routing.md](reference/routing.md)), follow applicable steps 2–3 including reading [reference/craft-floor.md](reference/craft-floor.md) before any UI edit, and continue cleanly.

## Design Discipline

- **Approved prototype wins**: Honor `DESIGN.md` tokens, `design-ref/tokens.css`, typography, polarity, and constraints over generic habits.
- **Refinement preserves; redesign starts with `/ew-prototype`**: Targeted refinement preserves incumbent identity, behavior, copy, and tokens. If a user asks for a brand-new visual identity or full aesthetic overhaul when none is settled, run `ew-prototype` (`frontend` track) to compare candidates and lock a new `DESIGN.md` before building.
- **Loaded symbols stay out of decoration**: Never introduce hate/supremacist/militaristic emblems as motifs or badges.

## Modes

Choose mode from the requested surface:

- **Persuade:** Landing pages, marketing, campaigns, pricing — clarity of offer, clear primary action, credible proof.
- **Operate:** Dashboards, editors, engineering workbenches, admin, settings — scanability, state completeness, task ergonomics (`see` [operate.md](reference/operate.md)).
- **Read:** Docs, articles, guides, help — reading measure, hierarchy, wayfinding.
- **Experience:** Portfolios, galleries, showcases — artifact leads from viewport one.

## Commands

| Command | Category | Description | Reference |
|---|---|---|---|
| `shape [feature]` | Build | Clarify UX requirements and states into a design brief without code | [reference/shape.md](reference/shape.md) |
| `init` | Build | Capture durable product context in `PRODUCT.md` | [reference/init.md](reference/init.md) |
| `document` | Build | Extract / synchronize `DESIGN.md` and `.impeccable/design.json` from implemented code | [reference/document.md](reference/document.md) |
| `extract [target]` | Build | Pull repeated styles/patterns into reusable design tokens and components | [reference/extract.md](reference/extract.md) |
| `new-work [target]` | Build | Implement or extend a UI surface inheriting `DESIGN.md` / prototype spec | [reference/new-work.md](reference/new-work.md) |
| `critique [target]` | Evaluate | UX design review with heuristic scoring and detector evidence | [reference/critique.md](reference/critique.md) |
| `audit [target]` | Evaluate | Technical quality checks (a11y, perf, responsive, craft-floor) | [reference/audit.md](reference/audit.md) · native: [reference/audit.native.md](reference/audit.native.md) |
| `polish [target]` | Refine | Final quality pass (alignment, spacing, consistency) before shipping | [reference/polish.md](reference/polish.md) |
| `bolder [target]` | Refine | Amplify safe or flat sections within existing design-system tokens | [reference/bolder.md](reference/bolder.md) |
| `quieter [target]` | Refine | Tone down visual intensity while preserving existing elements | [reference/quieter.md](reference/quieter.md) |
| `distill [target]` | Refine | Strip redundant elements and structural complexity to essence | [reference/distill.md](reference/distill.md) |
| `harden [target]` | Refine | Production-ready: error states, i18n, overflow, edge cases | [reference/harden.md](reference/harden.md) |
| `onboard [target]` | Refine | Design first-run flows, empty states, activation | [reference/onboard.md](reference/onboard.md) |
| `animate [target]` | Enhance | Add purposeful functional motion and transitions | [reference/animate.md](reference/animate.md) |
| `colorize [target]` | Enhance | Add strategic semantic color within confirmed brand palette | [reference/colorize.md](reference/colorize.md) |
| `typeset [target]` | Enhance | Improve typography hierarchy and readability | [reference/typeset.md](reference/typeset.md) |
| `layout [target]` | Enhance | Fix spacing, rhythm, and visual hierarchy | [reference/layout.md](reference/layout.md) |
| `delight [target]` | Enhance | Add earned character moments without breaking clarity | [reference/delight.md](reference/delight.md) |
| `overdrive [target]` | Enhance | Technically ambitious interactions (always propose options before coding) | [reference/overdrive.md](reference/overdrive.md) |
| `clarify [target]` | Fix | Improve UX copy, labels, and error messages | [reference/clarify.md](reference/clarify.md) |
| `adapt [target]` | Fix | Adapt across screen sizes, breakpoints, and devices | [reference/adapt.md](reference/adapt.md) · native: [reference/adapt.native.md](reference/adapt.native.md) |
| `optimize [target]` | Fix | Diagnose and fix UI runtime/rendering performance | [reference/optimize.md](reference/optimize.md) |
| `live` | Iterate | In-browser element selection and real-time CSS/JSX variant iteration | [reference/live.md](reference/live.md) |
| `generate [n] [action] [element]` | Iterate | Fast-lane element variant cycling on a running dev server | [reference/generate.md](reference/generate.md) |
| `hooks [action]` | Utility | Manage design detector hooks (`status`, `on`, `off`, `reset`, `ignore-*`) | [reference/hooks.md](reference/hooks.md) |
| `doctor [target]` | Utility | Diagnose and repair `PRODUCT.md`, `DESIGN.md`, config, and hook drift | [reference/doctor.md](reference/doctor.md) |
| `foundations [id]` | Utility | Check shipped product-foundation essentials (contrast, reduced motion, icons) | [reference/foundations.md](reference/foundations.md) |
| `pin <pin\|unpin> <command>` | Utility | Create or remove explicit `/<command>` shortcut skills | `node <impeccable-base>/scripts/impeccable.mjs pin` |
| `teach` | Utility | Alias for `init` (`PRODUCT.md` setup) | [reference/init.md](reference/init.md) |

Routing:

- **No argument:** read [routing.md](reference/routing.md) and present its context-aware menu (always excluding deprecated `craft`, and routing open aesthetic selection to `ew-prototype`).
- **Explicit or implied command:** load its reference (native variant when `ios`/`android`/`adaptive`) and follow it:
  - `delight` vs `polish` / `animate`: `polish` fixes alignment, spacing, and defects; `animate` adds functional motion; `delight` adds brand character moments.
  - `distill` vs `quieter`: `distill` removes redundant structural complexity; `quieter` reduces visual intensity while keeping structure.
- **Workflow questions:** read [Workflow questions](reference/routing.md#workflow-questions).
- **Greenfield / undefined visual direction:** if neither `DESIGN.md` nor coherent code tokens exist, direct/chain via `ew-prototype` (`frontend`) to settle style, preview candidates, and emit `DESIGN.md`, `PRODUCT.md`, and `design-ref/MASTER.md` before `ew-impeccable` builds or polishes. Note: legacy direction-rolling/raster-comp verbs (`world`, `concept-seed`, `serve-question`, `build-phase`, `generate-image`, `comp-spec`) have been permanently removed from `ew-impeccable`.

## Self-Evolving Workflow Adapter

### Boundary with `ew-prototype`, `ew-odyssey-ui` & Orchestration

- **`ew-prototype` (`frontend`)** owns style/brand selection, multi-variant `?variant=` exploration, and initial `DESIGN.md` / `MASTER.md` emission.
- **`ew-impeccable`** owns **contracted single-pass** UI work: `shape`, `new-work` (inheriting `DESIGN.md`), read-only `audit`/`critique`, refinement passes (`polish`, `harden`, `adapt`, `extract`, etc.), `live`/`generate`, and post-build `document`.
- **`ew-odyssey --mode ui`** owns **multi-round iterative UI audit/fix campaigns** across subsystems (`SURVEY -> AUDIT -> FIX -> VERIFY`), preserving `impeccable context`, `PRODUCT.md`, `DESIGN.md`, and [reference/craft-floor.md](reference/craft-floor.md).

### Base Directory & Bound-Run Script Verification

- **Standalone invocation**: `<impeccable-base>` is the directory containing the loaded `SKILL.md` (`skills/ew-impeccable` or host skill directory), with `cwd` at project root.
- **Bound Evolve Run (`session-mode: run`)**: `evolve run read skill` reads only `.md` files from `<bound-commit>`. Resolve `<impeccable-base>` to `<project>/skills/ew-impeccable` (or installed host dir), verify `git diff --quiet <bound-commit> -- skills/ew-impeccable/scripts` (or compare `scripts/VERSION` against `<bound-commit>`), and log `<bound-commit>` and parity status in `report.md`.

### Run Lifecycle & Verification Mapping

- **Single-turn commands** (`audit`, `polish`, `harden`, `adapt`, `optimize`, `bolder`, `quieter`, `distill`, `clarify`, `colorize`, `typeset`, `layout`, `delight`, `animate`, `onboard`, `extract`, `document`, `doctor`, `hooks`, `foundations`, `pin`): finish work, write `report.md`, run `evolve run check`, and seal via `evolve run complete`.
- **Interactive commands (`shape`, `critique`, `overdrive`, `init`, `generate`, `new-work`)**: keep the Run `running` across user-question pauses; seal via `evolve run complete` once final deliverable lands (or transition `blocked` if unanswered/aborted).
- **`live` mode**: keep Run `running` across `live-poll` iterations until `exit` cleanup finishes, then seal.

### Contract, Subagents & Standalone Closeout

- `ew-impeccable` declares `produces: []` (workspace files `PRODUCT.md`, `DESIGN.md`, `.impeccable/*`, and edited sources are the outputs; `shape` outputs a conversational design brief only).
- Every spawned subagent (`critique` Assessment A/B, `impeccable-finish-reviewer`, `impeccable-documenter`, `impeccable-motion-reviewer`, `impeccable-manual-edit-applier`) MUST be joined or cleanly cancelled before ending scope (`reference/degraded/*.md` documents inline fallback ONLY when no subagent tool exists, with explicit disclosure).
- Standalone lessons persist via `evolve kb add --kind episodic`; defer `kb harvest` until explicit closeout (`/ew-knowledge`) or post-`session complete`.
