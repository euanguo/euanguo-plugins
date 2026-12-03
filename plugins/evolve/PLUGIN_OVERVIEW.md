## Zero-Intrusion Project Memory, Wiki & Self-Evolving Workflows

**Evolve** brings the full [`catlog22/self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) engine (`MemoryStore`, structured Markdown `Wiki`, `KnowledgeStore`, `Topic Sessions`, `Closeout`, and `CodeGraph`) directly into BB **without writing a single file into your business repositories**.

Instead of injecting `AGENTS.md`, `skills/`, `.evolve/`, `wiki/`, or `.codegraph/` into project checkouts, Evolve automatically resolves each BB project and all of its Git worktrees (main checkouts, BB managed worktrees, Harbor Feature worktrees, and manual `git worktree add` folders) onto a shared external workspace inside BB plugin storage, and injects live project context strictly in-memory via `bb.agents.configure`.

## Unified Project & Multi-Worktree Sharing

Every worktree belonging to the same Git repository shares one external `projectKey` (`git-remote` / `git-common-dir` canonical identity), while preserving per-worktree CodeGraph indexes:

- **Shared across all worktrees**: Long-term working memories (SQLite + hybrid search + CJK segmentation), external Markdown Wiki (`purpose.md`, `schema.md`, `entries/`), Project Rule Overlays, pending Closeout candidates, and cross-worktree Topic Sessions.
- **Isolated per worktree via external sandboxes**: Host workers index each checkout inside a separate symlink-forest sandbox in BB host data storage—zero `.codegraph/` folders or `.git/info/exclude` mutations ever touch user checkouts.
- **Private external Git versioning**: Rule Overlays and bundled upstream skills sit in an external Git repository per project so upstream workflow commit pinning (`WorkflowStore` / `bindWorkflowSkill`) continues to work cleanly offline.

## Visual Workbench & Thread Companion

Open **Evolve** from the left navigation rail (with live pending-candidate badges) or use the **Evolve** tab inside any thread's right panel:

- **Workbench (`navPanel` + `experimental_sidebar`)**: Browse projects and worktrees in the sidebar or mobile header switcher, inspect zero-intrusion status matrices, approve or promote Closeout candidates (`Memory` / `Rule Overlay` / `Wiki`), search hybrid memory, author and lint external Wiki pages, preview exact `bb.agents.configure` injection budgets, manage Topic Sessions, and explore CodeGraph symbol call graphs.
- **Thread Right Panel (`experimental_tab`) & Context Row**: Inspect *"What Agent Sees"* for the active turn, run unified recall across Memory + Wiki + CodeGraph, insert snippets directly into the composer, capture constraints on the spot, or trigger on-demand Closeout extraction.
- **Per-project activation & Closeout model picker**: Enable or disable Evolve per project from Settings, the Workbench header (`开启项目`), or `bb evolve enable|disable`; pick any installed BB provider, model, and reasoning level via cascading Settings dropdowns, and review or batch-clear Closeout candidates with built-in question/duplicate filtering.
- **CLI & Agent Tools**: Exposes native `evolve_recall`, `evolve_record`, `evolve_wiki`, `evolve_session`, `evolve_code`, and `evolve_closeout` tools, the embedded upstream `ew-*` workflow skill suite, plus `bb evolve status`, `bb evolve sync`, `bb evolve enable`, and `bb evolve disable`.

## Requirements

BB 0.48 or newer and Plugin SDK 0.6.157 or newer. Works offline by default; includes one-click host runtime recovery when installed under `--omit=optional`.
