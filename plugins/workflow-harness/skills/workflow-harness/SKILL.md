---
name: workflow-harness
description: "Operate BB Workflow Harness declarative workflow graphs from user chat: start a run from a preset or a described workflow, approve the graph, answer human gates, and read run status. M0 ships the plugin scaffold and its gates only — no run controls exist yet."
---

# Workflow Harness Operator Protocol

> **Status: M0.** This plugin currently registers no tools, no RPC methods, and
> no CLI commands. It loads, shows its panel and settings section, and enforces
> its two build gates. Do not tell a user a run can be started, approved, or
> inspected until M1 lands; say the graph kernel is not shipped yet.

## 1. What to do today

- To check the plugin builds and its walls hold: `cd plugins/workflow-harness && npm run check`.
- To change anything in it, read `plugins/workflow-harness/docs/ARCHITECTURE.md` first.
- If someone asks for a delivery flow before M1, use the existing tool that ships
  today rather than promising this one.

## 2. Operator protocol from M1 onward

The sections below describe the intended surface. They are contracts to build
toward, not capabilities of the shipped plugin.

### 2.1 Start a run

- Prefer a named preset (`tdd-bugfix`, `arena-interrogate`, `research-rfc`,
  `openspec-delivery`) over a hand-built graph.
- When the workflow is new, describe it in structured terms so the kernel can
  compile it: steps, parallel fan-out, and bounded loops with `maxVisits`.
- State the workspace mode honestly: whether review is read-only over the
  repository tree, or isolated in a worktree. "Read-only" locks the tree and
  `.git` metadata; it is not an OS sandbox.

### 2.2 Approve the graph

- Read the graph before approving: node kinds, capability profiles, fan-out
  seats, workspace modes, and which node proves each delivery gate.
- Three safe edits are allowed before approval: enable/skip toggles (some nodes
  are locked because a downstream input or a required gate depends on them),
  node parameter hot-edits with live policy validation, and fan-out seat changes
  or preset promotion.
- Delivery gates are not optional. A graph that reaches a commit or merge
  without a host-verified gate is rejected at validation time.

### 2.3 Human gates

- `ui_only` gates — P0 waiver and delivery sign-off — must be answered in the BB
  UI by the user. Never claim one is approved from chat, CLI, or another agent.
- Clarifications and approval gates answer only what is asked; send the user to
  the panel for waiver and sign-off.

### 2.4 Reading status

- Findings are reduced, not concatenated: report open P0/P1 findings and the
  deterministic `effectivePassed` value, never a single reviewer's "pass".
- A "non-heterogeneous" run means model degradation happened and the run was
  recorded as such; surface it instead of hiding it.
- Failures fail closed: an unconfigured gate tier, a protected-path write, or a
  stale fence is a refusal, not a warning.

### 2.5 Boundaries

- Never mount orchestration-class skills (`interrogate`, `arena`, `swarm`)
  inside leaf worker nodes.
- Do not edit `bb-ui/` by hand; it mirrors BB's registry.
- Keep every production file under 500 lines and keep dependencies one-way:
  `lib/` → `kernel/` → `host/` and `server/` → `components/`.
