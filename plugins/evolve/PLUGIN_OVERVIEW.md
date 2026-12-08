## Zero-Intrusion Project Memory, Wiki & Self-Evolving Workflows

**Evolve** brings the full [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) (`v0.12.0 + PR #6`) engine (Tiered `MemoryStore` + Fuzzy consolidation, structured Markdown `Wiki`, `KnowledgeStore`, Telemetry/Lineage/Conflicts/Export, `Topic Sessions`, `Closeout`, and `CodeGraph` hubs) into BB **without writing a single file into your business repositories**.

Instead of injecting `AGENTS.md`, `skills/`, `.evolve/`, `wiki/`, or `.codegraph/` into checkouts, Evolve maps each BB project and all of its Git worktrees (main checkouts, BB managed worktrees, Harbor Feature worktrees, and manual `git worktree add` folders) to a shared external workspace inside BB plugin storage, injecting live context purely in-memory via `bb.agents.configure`.

## Unified Project & Multi-Worktree Sharing

Every worktree of the same Git repository shares one external `projectKey` (`git-remote` / `git-common-dir` identity) while keeping per-worktree CodeGraph indexes:

- **Shared across all worktrees**: Working memories (SQLite hybrid search + CJK segmentation), external Markdown Wiki (`purpose.md`, `schema.md`, `entries/`), Project Rule Overlays, pending Closeout candidates, and Topic Sessions.
- **Sandboxed per-worktree CodeGraph**: Host workers index each checkout inside an external symlink-forest sandbox—zero `.codegraph/` or `.git/info/exclude` writes touch user repos.
- **External private Git versioning**: Rule Overlays and bundled upstream skills live in an isolated external Git repo per project so `WorkflowStore` / `bindWorkflowSkill` commit pinning works offline.

## Visual Workbench & Thread Companion

Open **Evolve** from the left rail (with live pending badges) or use the **Evolve** tab in any thread's right panel:

- **Visual Workbench (`navPanel` + `experimental_sidebar`)**: Single-click project sidebar with global pending inbox and composite member drilldown; compact Command Bar with `⌘K` unified search (`Memory` + `Wiki` + `CodeGraph`); and seven focused views — **Overview**, **Memory & Candidates** (batch resolve, tier/topic filters, Fuzzy clustering & Dry-Run preview, `MemoryDetailSheet` lineage/feedback/promotion drawer), **Wiki** (Master-Detail with inline edit, SHA-256 `propose → experimental_Diff → apply`, and outlinks/backlinks), **Rules & Skills** (real injection preview & searchable bilingual skills), **Health & Export** (Telemetry hotspots/zero-hit gaps, P0/P1/P2 Lint + 4-tier breakdown, Wiki Diff & Conflict adjudication, and external export), **Sessions**, and **CodeGraph** (Hubs overview & Callers/Callees drilldown trail).
- **Thread Right Panel (`experimental_tab`) & Context Row**: Sticky turn-budget bar (`contextBudgetChars`), 3-tab companion (**检索 & 快记** with `[FUZZY]` inline drilldown & helpful feedback, **待审** in-place candidate triage, **注入透视** *"What Agent Sees"*), one-click composer insert, and on-demand Closeout extraction.
- **Activation & Model Picker**: Enable/disable Evolve per project from Settings, the Workbench header, or `bb evolve enable|disable`; toggle `batchCompareOnCloseout` and `autoConsolidateOnWrite`; choose any installed BB provider, model, and reasoning level for Closeout extraction.
- **CLI & Agent Tools**: Exposes `evolve_recall`, `evolve_record`, `evolve_wiki`, `evolve_session`, `evolve_code`, `evolve_closeout`, the upstream `ew-*` skill suite (including `ew-knowledge-curate`), and `bb evolve status|sync|recall|topics|consolidate|enable|disable`.

## Requirements

BB 0.51+ and Plugin SDK 0.6.216+. Works offline by default with one-click host runtime recovery under `--omit=optional`.
