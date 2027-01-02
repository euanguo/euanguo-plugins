## Multi-repo Features & Feature Hub

Harbor replaces BB's flat scrolling thread list with a project-first sidebar and a focused **Feature Hub** for cross-repository work. Track active or parked features across repositories (drafting in `harbor-drafts/` and materializing into `harbor-features/<slug>` once named or branched), orchestrate threads from **Feature Hub → Threads** with fan-out dispatch and per-feature model defaults, manage repos and readiness in **Delivery**, and keep goals, links, questions, notes, and confirmed decisions together in **Now** and **Brief**.

## Projects, Groups, Workspaces & Workspace Tabs

- Switch across **Tree**, **Workspaces**, and **Focus** views with project groups, custom ordering, and workspace aliases.
- Surface personal **Bots** (`bb--bots`) in a composable, auto-hiding top `Bots` section (`top[0]` by default) across **Tree** and **Workspaces** — with per-thread Bot avatars, configurable status badge (`On avatar` vs `Separate`), one-click Bot creation, clean tree deduplication, and virtual header tabs (`__bots__`).
- Start a conversation from any workspace row — including multi-host checkouts, unregistered Feature worktrees, and re-homed cross-project workspaces — with automatic environment resolution, recovery from errored records, and preserved composer switches.
- Browse per-workspace tabs in stable `created-desc` order (pinned left-fixed, zero reshuffling, including pinnable promoted orphan roots) backed by a unified family resolver: cross-project, cross-workspace, and settled-parent active threads promote cleanly with **Back to parent**, cross-workspace descendants surface as **In other workspaces** pills/rows with cascade-safe settle guards, off-screen activity surfaces in a pinned overflow pill and `All (N)` dot, and split panes keep isolated scroll state.
- Access the full host + Harbor thread action set (`Copy thread ID`, `Open Feature Hub`, `Link/Unlink Feature`, `Snooze`, `Settle`, `Wake`, `Captain`, and tab-local bulk close with explainable disabled details) uniformly across desktop tab & sub-bar right-click menus, the mobile/narrow `H3` compact bar (`[Thread ⋯]` + `FolderGit`/`Folder` workspace menu), and the three-level single-sheet `AllConversationsMenu` (Level 1 list + `+ New chat` -> Level 2 `Thread family` -> Level 3 `Actions`), with coarse-pointer non-overlapping tab controls and touch spacing across phones and tablets.
- Jump back to a parent, external parent, or adopted Captain via the back control, orphan-root sub-bar, or `Alt+ArrowUp`; cycle family members with `Alt+ArrowLeft/Right`.
- Customize thread rows directly in the **Thread Row Composer**.

## Configurable Workspace Cards & Harbor Studio

- Choose feature row icons and tune density, group organization, and workspace ownership (`filesystem` vs `claimed`) inside **Harbor Studio**.
- Configure **Workspaces** cards independently from thread rows: 1-line or non-wrapping auto-collapsing 2-line cards with second-line alignment (`left` / `spread` / `right`), zero-jitter corner status badges on directory/branch icons (`separate` vs `merged`), coarse-safe quick actions (`always` / `hover` / `off`), two-axis machine badges (`remote-only` / `always` / `off` × `icon` / `label`, remote icon-only by default), four diff formats (`full`, `±total`, `≥50L`, `dot`), and six per-badge toggles — available in the Quick View Popover, Harbor Studio live preview, and workspace right-click menu.

## Migration from Nest

- One-click migration from `Nest` (`bb-plugin-nested-sidebar`) imports existing project groups, sort order, workspace aliases, and display preferences.

## Agent Access & CLI

- Three-tier agent control: `off`, `read-only` (`harbor_sidebar_map`, `harbor_feature_list`, `harbor_inbox`, `harbor_feature_brief`, `harbor_feature_git_status`), or `full` (`harbor_feature_meta`, `harbor_feature_note`, `harbor_feature_ask`, `harbor_feature_plan`, `harbor_feature_repos`, `harbor_feature_lifecycle`, `harbor_sidebar_organize`, `harbor_thread_spawn`, `harbor_admin_delete` with batch `worktree_remove` up to 50 environments).
- Live feature context (notes, questions, planned tasks, event journal) flows via a per-thread Feature Context Card and incremental `harbor_feature_brief` (`since_version`).
- Ephemeral review snapshots are isolated under one `ephemeral-snapshot-residue` diagnostic per project while protecting project checkouts and git worktrees.

## Harbor Captain (Experimental)

- Off by default under **Settings → Agent & Features → Captain mode**; when disabled, zero Captain subscriptions, tools, or UI chunks load.
- Promote any top-level thread to a **Feature Captain** (paired with Feature Hub → Threads) or a **Standalone Captain** (dedicated right-panel **Captain** tab for cross-project orchestration across repositories like `acme-web` and `acme-api`).
- Hand off existing threads or promote/demote Captains from any thread menu (active thread header `...` menu, mobile bottom drawer, sidebar context menu, and multi-select bulk menu across `workspaces`, `threads`, `focus`, and native sidebars) via universal `experimental_threadAction` registrations, or drag directly onto the center zone of any Captain row (including pinned Captains) while keeping edge drops for reordering.
- In `workspaces` mode and on mobile, open standalone or fallback Captains in one tap from the `Captain` header button next to `Hub` and `Changes` (with a compact pending badge and subtle `Compass` tab marker).

## Requirements

- **BB**: `0.51` or newer
- **BB Plugin SDK**: `0.6.252` or newer

[Source and documentation](https://github.com/euanguo/euanguo-plugins/tree/main/plugins/harbor#readme)
