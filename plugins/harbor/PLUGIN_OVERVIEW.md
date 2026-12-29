## Multi-repo Features & Feature Hub

Harbor replaces BB's flat scrolling thread list with a project-first sidebar and a focused **Feature Hub** for cross-repository work. Track active or parked features across repositories (drafting cleanly in `harbor-drafts/` and materializing into `harbor-features/<slug>` once named or branched), orchestrate feature threads from **Feature Hub → Threads** with stay-and-fan-out dispatch and per-feature model defaults, manage repos and delivery readiness in **Delivery**, and keep goals, links, questions, notes, and confirmed decisions together in **Now** and **Brief**.

## Projects, Groups, Workspaces & Workspace Tabs

- Switch across **Tree**, **Workspaces**, and **Focus** views with project groups, custom ordering, and workspace aliases.
- Start a conversation from any workspace row — including multi-host checkouts, unregistered Feature member worktrees, and virtually re-homed cross-project workspaces — with automatic environment resolution, recovery from destroyed/errored records, and preservation of explicit composer project or environment switches.
- Browse per-workspace tabs in stable `created-desc` order (pinned left-fixed, zero click reshuffling) backed by a unified visible-family resolver: cross-project and settled-parent active threads promote as top-level tabs with a **Back to parent** origin cue, off-screen activity surfaces in a pinned overflow pill and `All (N)` status dot, and a single-writer scroll state machine keeps split panes isolated without jump scrolls.
- Jump back to a parent with the compact back control, orphan-root sub-bar, or `Alt+ArrowUp`; cycle family members with `Alt+ArrowLeft/Right`.
- Inspect live thread activity right from the **Thread Row Composer**.

## Configurable Feature Row Icons & Harbor Studio

- Choose clear feature row icons and badges to tell active initiatives, dirty checkouts, and review states apart at a glance.
- Tune layout density, group organization, workspace ownership (`filesystem` vs `claimed`), and presentation inside **Harbor Studio**.
- Configure **Workspaces** cards independently from thread rows: 1-line or auto-collapsing 2-line cards with configurable second-line alignment (`left` / `spread` / `right`, defaulting to split branch-left & badges-right), zero-jitter corner status badges overlaid on directory/branch icons (`separate` vs `merged`), coarse-safe quick actions (`always` / `hover` / `off`), two-axis machine badges (`remote-only` / `always` / `off` × `icon` / `label`, defaulting to remote icon-only), four diff formats (`full`, `±total`, `≥50L`, `dot`), and six per-badge toggles — reachable from the Quick View Popover, Harbor Studio with live auto-collapsing preview, and the workspace row right-click menu (`Row layout & badges` / `Second-line align` / `Machine badge`).

## Migration from Nest

- Migrating from `Nest` (`bb-plugin-nested-sidebar`) is one click: Harbor imports your existing project groups, sort order, workspace aliases, and display preferences cleanly.

## Agent Access & CLI

- Control whether BB agents receive no access, read-only visibility (`harbor_sidebar_map`, `harbor_feature_list`, `harbor_inbox`, `harbor_feature_brief`, `harbor_feature_git_status`), or full management actions (`harbor_feature_meta`, `harbor_feature_note`, `harbor_feature_ask`, `harbor_feature_plan`, `harbor_feature_repos`, `harbor_feature_lifecycle`, `harbor_sidebar_organize`, `harbor_thread_spawn`, `harbor_admin_delete` with batch `worktree_remove` up to 50 environments).
- Feature context flows to every thread via a per-thread Feature Context Card; live state (notes, questions, planned tasks, event journal) lives in SQLite and is read incrementally via `harbor_feature_brief` with `since_version`.
- Ephemeral Belay / Workflow Harness review snapshots are isolated under a single `ephemeral-snapshot-residue` diagnostic per project while protecting configured project checkouts and git-backed worktrees from accidental deletion.
- Inspect and organize features and workspace mappings from the BB CLI alongside the desktop sidebar.

## Requirements

- **BB**: `0.51` or newer
- **BB Plugin SDK**: `0.6.252` or newer

[Source and documentation](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/harbor#readme)
