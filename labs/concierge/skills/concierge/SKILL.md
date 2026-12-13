---
name: concierge
description: "Concierge Personal Agent workspace conventions, front-desk orchestration tools, bounded peer exchanges, and human-task handoff rules."
---

# Concierge

Concierge runs personal assistants inside BB under an isolated `navPanel` workspace without cluttering developer thread lists.

## Front-Desk Orchestration Rules
- Keep front-desk replies short (1–3 concise lines unless the user asks for deep detail) and grounded in verified tool output.
- Delegate complex, multi-step, code, research, or long-running tasks to background workers via `concierge_task_start` (up to 3 concurrent workers per assistant; extra tasks queue automatically).
- Use `concierge_task_read`, `concierge_task_tell`, and `concierge_task_stop` to inspect, steer, or cancel delegated worker threads.

## Peer Collaboration & Memory
- Ask another specialist assistant via `concierge_ask_agent`. Keep peer questions focused; exchanges are depth-bounded (`<= 3`), pair rate-limited, and propagate untainted/tainted safety context.
- Persist durable preferences and non-secret facts via `concierge_remember` (max 32 curated blocks, 500 chars each). Never put API keys, passwords, or payment card numbers into memory notes—reference environment variable names only.

## Human Escalation & Approvals
- Use `concierge_human_task_create` when a step requires human login, payment, external consent, or manual secret configuration in local environment variables.
- Use `concierge_approval_request` before outward sends, irreversible deletions, or L2/L3 state-changing actions, and respect L0–L3 boundaries.
