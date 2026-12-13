## Multi-repo Features & Feature Hub

Harbor replaces BB's flat scrolling thread list with a project-first sidebar and a focused **Feature Hub** for cross-repository work. Track active or parked features across repositories (starting isolated in `harbor-drafts/` during early discussion and materializing cleanly into `harbor-features/<slug>` once named or branched), orchestrate all feature threads (root, member worktrees, adopted worktrees, and linked external threads) from **Feature Hub → Threads** with stay-and-fan-out dispatch and per-feature model defaults, manage repos and delivery readiness in **Delivery**, and keep requirements, external links, and confirmed decisions together in **Brief**.

## Projects, Groups, Workspaces & Workspace Tabs

- Switch across **Tree**, **Workspaces**, and **Focus** views with project groups, custom ordering, and workspace display aliases.
- Start a conversation from any workspace row, including Feature member worktrees that BB has not registered yet; the first spawn adopts that member directory.
- Browse per-workspace tabs cleanly; root conversations stay single tabs while their child/workflow threads open from a status-tinted `Workflow N` pill, a contextual desktop sub-bar with a pinned `Main` and an `All N` overflow trigger, or a single-sheet mobile drill-down drawer (`All` ⇄ `Thread family`).
- Jump back to a parent from a child with the compact back control, the orphan-child sub-bar, or `Alt+ArrowUp`; cycle family members with `Alt+ArrowLeft/Right`.
- Inspect live thread activity right from the **Thread Row Composer**.
- Keep multi-branch checkouts and sibling conversations separated by workspace context instead of a single chronological feed.

## Configurable Feature Row Icons & Harbor Studio

- Choose clear feature row icons and badges to tell active initiatives, dirty checkouts, and review states apart at a glance.
- Tune layout density, group organization, and workspace presentation inside **Harbor Studio**.

## Migration from Nest

- Migrating from `Nest` (`bb-plugin-nested-sidebar`) is one click: Harbor imports your existing project groups, sort order, workspace aliases, and display preferences cleanly.

## Agent Access & CLI

- Control whether BB agents receive no access, read-only visibility (`harbor_sidebar_map`, `harbor_feature_list`), or full management actions (`harbor_feature_lifecycle`, `harbor_sidebar_organize`, `harbor_thread_spawn`).
- Inspect and organize features and workspace mappings from the BB CLI alongside the desktop sidebar.

## Requirements

- **BB**: `0.51` or newer
- **BB Plugin SDK**: `0.6.216` or newer

[Source and documentation](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/harbor#readme)
