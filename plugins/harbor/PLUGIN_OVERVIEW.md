## Multi-repo Features & Feature Hub

Harbor replaces BB's flat scrolling thread list with a project-first sidebar and a focused **Feature Hub** for cross-repository work. Track active or parked features across repositories (starting isolated in `harbor-drafts/` during early discussion and materializing cleanly into `harbor-features/<slug>` once named or branched), orchestrate all feature threads (root, member worktrees, adopted worktrees, and linked external threads) from **Feature Hub → Threads** with stay-and-fan-out dispatch and per-feature model defaults, manage repos and delivery readiness in **Delivery**, and keep requirements, external links, and confirmed decisions together in **Brief**.

## Projects, Groups, Workspaces & Workspace Tabs

- Switch across **Tree**, **Workspaces**, and **Focus** views with project groups, custom ordering, and workspace display aliases.
- Start a conversation from any workspace row, including Feature member worktrees that BB has not registered yet; the first spawn adopts that member directory.
- Browse per-workspace tabs cleanly in stable `created-desc` order (pinned left-fixed, zero click reshuffling) backed by a unified visible-family resolver shared with the sidebar rollup: cross-project and settled-parent active threads promote cleanly as top-level tabs with a **Back to parent** origin cue, off-screen activity surfaces in a pinned overflow attention pill and `All (N)` status dot, and a single-writer scroll state machine keeps split panes isolated without `scrollIntoView` jumps.
- Jump back to a parent from a child with the compact back control, the orphan-root sub-bar, or `Alt+ArrowUp`; cycle family members with `Alt+ArrowLeft/Right`.
- Inspect live thread activity right from the **Thread Row Composer**.
- Keep multi-branch checkouts and sibling conversations separated by workspace context instead of a single chronological feed.

## Configurable Feature Row Icons & Harbor Studio

- Choose clear feature row icons and badges to tell active initiatives, dirty checkouts, and review states apart at a glance.
- Tune layout density, group organization, and workspace presentation inside **Harbor Studio**.

## Migration from Nest

- Migrating from `Nest` (`bb-plugin-nested-sidebar`) is one click: Harbor imports your existing project groups, sort order, workspace aliases, and display preferences cleanly.

## Agent Access & CLI

- Control whether BB agents receive no access, read-only visibility (`harbor_sidebar_map`, `harbor_feature_list`, `harbor_inbox`, `harbor_feature_brief`, `harbor_feature_git_status`), or full management actions (`harbor_feature_meta`, `harbor_feature_note`, `harbor_feature_ask`, `harbor_feature_plan`, `harbor_feature_repos`, `harbor_feature_lifecycle`, `harbor_sidebar_organize`, `harbor_thread_spawn`, `harbor_admin_delete` with batch `worktree_remove` up to 50 environments).
- Feature context flows to every thread through a per-thread Feature Context Card (goal, task intent, open questions, active decisions, recent notes, suggested tasks, state version) injected at session start; live state (notes, questions, planned tasks, event journal) lives in SQLite and is read incrementally via `harbor_feature_brief` with `since_version`. Feature Hub lands on **Now** (what needs a person, proposed plan, running threads, recent notes); **Threads**, **Delivery**, and **Brief** (which now carries Questions and Notes) stay as drill-downs.
- Aggregate ephemeral Belay / Workflow Harness review snapshots (strictly namespaced, rejecting traversal and plain business directories) under a single `ephemeral-snapshot-residue` diagnostic per project (isolating them from fake `multi-repo-project` / `orphan-workspace` alerts and folding idle rows immediately), keeping mixed visible/hidden `Features` diagnostics intact while protecting project checkouts (across symlink `realPath` and all projects' sources), non-snapshot external directories, and symlink-escaped or git-backed snapshots from disk deletion.
- Inspect and organize features and workspace mappings from the BB CLI alongside the desktop sidebar.

## Requirements

- **BB**: `0.51` or newer
- **BB Plugin SDK**: `0.6.216` or newer

[Source and documentation](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/harbor#readme)
