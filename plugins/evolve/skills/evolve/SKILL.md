---
name: evolve
description: "【Evolve 底座】零侵入外置记忆、Wiki、规则叠加与代码图谱工具说明 — Zero-intrusion project memory, external Markdown Wiki, Rule Overlays, workflow sessions, and sandboxed CodeGraph bridged from self-evolving-workflow into BB."
---

# Evolve (BB Zero-Intrusion Edition)

All project knowledge lives **outside** target business repositories inside BB's per-project external store (`evolveRoot`), shared across the main repository checkout and every Git worktree of the same repository.

Never create `.evolve/`, `wiki/`, `.codegraph/`, `AGENTS.md`, `skills/`, or `.git/info/exclude` inside any user project or worktree.

## Tools Available in Every Thread

- `evolve_recall`: Search external project Memory (`MemoryStore`), `Wiki`, and sandboxed `CodeGraph`.
- `evolve_record`: Record a decision, constraint, pitfall, preference, or fact into the external project store or Pending Candidates queue.
- `evolve_wiki`: Read, update, rebuild index, or lint the project's external Markdown Wiki.
- `evolve_session`: Inspect or advance external `WorkflowStore` Topic Sessions and Runs pinned against the external private skills repository.
- `evolve_code`: Inspect symbols, callers/callees, trace paths, or trigger sandboxed CodeGraph indexing/sync for the current worktree without modifying repository files.
- `evolve_closeout`: Run closeout harvest on a thread to extract candidate learnings or retrospective signals into the external review queue.
