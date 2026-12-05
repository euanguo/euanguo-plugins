# AI Agent & Workflow Platform Architecture Guide

Specialized architecture selection and Spike guide for coding agents (e.g., WebCodex), research workflow platforms, and multi-agent orchestrators.

## 1. Orchestration Core Topology

| Pattern | Fit | Trade-offs |
| --- | --- | --- |
| **Deterministic FSM Session/Run** | Enterprise coding pipelines, audit trails, resumable multi-step tasks, strict approval gates | Requires explicit state transitions, schema contracts, and revision fencing (`orchestration_revision`) |
| **Stateful DAG / Graph Runtime** | Parallel multi-angle research/eval pipelines, fixed fan-out/fan-in workflows | Clean trace visualization; less natural when step count must mutate dynamically at runtime |
| **Autonomous Loop + Tool Sandbox** | Exploratory coding/debugging assistants, open-ended triage | High flexibility; needs strict loop-stall caps, context budgeting, and permission guardrails to avoid runaway costs |

**Hybrid Sweet Spot**: Keep a **deterministic outer Session/Run coordinator** for artifacts, approvals, and recovery, while permitting **bounded subagent/worker loops** inside isolated Run sandboxes (always joined or cancelled before step completion).

## 2. Five Critical Seams for Agent Platforms

1. **Revision-Fenced State Store (`SQLite WAL` / Postgres)**:
   - Use optimistic concurrency (`expected_revision`) + idempotency keys (`request_id`) so concurrent workers or UI actions never overwrite state silently.
2. **Context Window & Dual-Loads Hygiene**:
   - Separate always-loaded compact routing (<150 lines) from heavy on-demand playbooks and tool outputs (`context` vs `merged` search budgets, truncated snippets + exact ID fetch).
3. **Knowledge & Memory Governance**:
   - Distinguish **unverified working/episodic observations** from **governed canonical rules/Wiki** via explicit staging (`propose -> baseline hash diff -> apply`). Never let auto-extracted logs mutate formal policy unreviewed.
4. **Execution & Workspace Isolation**:
   - Code-editing parallel workers need isolated git worktrees / temporary sandboxes (`share` or `branch` strategy); read-only analysts share parent workspace read-only.
5. **Host / Transport Adapter Parity (`CLI + HTTP + MCP`)**:
   - Domain core owns storage and state machine; expose thin adapters for CLI, web workbench SSE/REST, and MCP (`visibility: ["app"]` for mutating UI panels so the model context remains lean).

## 3. Recommended Evaluation & Spikes

- Run a Spike verifying **crash/resume recovery** (kill worker mid-step and verify fence rejection + clean re-dispatch) and **subagent join/cancellation** (confirm zero orphan background processes).
- Benchmark matrix:
  ```bash
  node <proto-base>/scripts/stack-eval.mjs compare --domain agent --weights "enterprise_readiness=25,scalability=25,developer_experience=25,performance=25" --use-case agent
  ```
