# Harbor design

This document records the invariants behind Harbor V3. It describes why the
sidebar, Feature Hub, Settings, and agent surface are shaped this way; the
operational details live in [PLUGIN_OVERVIEW.md](../PLUGIN_OVERVIEW.md) and
[docs/USAGE.md](USAGE.md).

## Why groups first

The sidebar's model is `group -> project -> worktree -> thread`. A group is a
named bucket above projects, and a project belongs to at most one group; the
project list is bb's project list, so every project gets a row even before it
has a thread. This keeps ownership legible before conversations are drawn and
lets a project or worktree outlive the work currently running in it.

**All** and **Ungrouped** are scopes, not groups: they cannot be named,
reordered, removed, or filled with projects. Ungrouped appears only when groups
exist and it has a project, so it is never a second All or an empty destination.
**All** stays visible by default, and `hideAllGroupTabWhenGrouped` optionally
hides it when organizing by project groups once groups exist and every project
belongs to a group (`ungroupedCount === 0`), resolving `"__all__"` onto the first
group tab and bringing **All** back automatically if an ungrouped project appears.

**Features** is a strictly separate top-level scope for multi-repository work.
Feature folders and Feature-owned worktrees are never mixed into `Projects → All`
and are never flagged as external `unseen-worktree` diagnostics under projects.

The scope strip above the tree has one layout: every group is a badge with a
thin coloured border and neutral text when unselected, filling with its group
colour and white text when selected (`components/ui/semantic-tones.css`,
`components/inbox/group-tabs.tsx`). Each badge starts as a single-character
tile and grows into a pill showing as much of the name as the strip can hold
(`lib/ui/scope-strip-fit.ts`, `hooks/use-scope-strip-fit.ts`, measured from a
hidden probe so what is drawn cannot feed back into its own fit). Identity
therefore does not change with the sidebar's width. `scopeStrip` is the standing
choice over how much of a name a badge has to show: `auto` lets the badges
shorten to fit, `labels` pins every badge to its whole name and lets the strip
scroll sideways. A cached record without the field, or with a value this build
does not know, keeps the rest of its preferences and takes the default.

The allocation is held still while the badges fit: shrinking reduces only the
widest badges one step at a time (`shrinkCompactTabLevels`), and growing waits
for a full `COMPACT_GROW_BAND_PX` wider than the width of the last change and
only advances from the current levels (`fitCompactTabLevels` with
`initialLevels`). Resizing therefore never reshuffles adjacent tabs or flickers
characters off and on during a slow drag.

## Stable order and worktree tiering

Projects and complete root/child families stay where the user puts them. Drag
uses existing row affordances, keyboard reordering uses the same focus targets,
and the arrangement is kept on the server so it follows clients and reloads.
Children remain attached to their root families, and pinned roots retain their
leading partition.

Worktrees use active-first two-tier disclosure (`classifyWorktreeTier`): active,
named, open-PR, or recently created worktrees remain primary rows, while older
idle worktrees with zero active threads collapse into a single summary row
(`▸ N inactive worktrees`) with batch survey and cleanup. Ephemeral read-only
review snapshot paths (`lib/domain/ephemeral-snapshot.ts`, matching Belay
`rvr_*` and Workflow Harness `rev_*` directories) remain visible while active
(`openFamilyCount > 0` or `isActiveWorkspace`), manually ordered, or aliased,
and immediately fold to `inactive` once idle. Time- and name-based sorts are
lenses over the stored manual order, so switching back restores that order
untouched.

## Derived ownership

A project record is bookkeeping and can be wrong; a repository is a fact on
disk. Workspace ownership therefore defaults to **Filesystem**: the project
checkout anchors same-repository worktrees, a directory inside the anchor
belongs to the nearest project source, and ambiguous or unreadable claims are
reported rather than guessed. `bb claims` restores bb's stored ownership when it
was deliberate.

In `inferRepos` (`lib/domain/repo-identity.ts`), ephemeral review snapshots
that are neither a main worktree nor a configured project source are isolated
from `repos` and aggregated into one `ephemeral-snapshot-residue` diagnostic per
project (subjects `[projectId, ...environmentIds]`) so they never spawn fake
`multi-repo-project` or per-snapshot `orphan-workspace` alerts; every configured
source path across each project (not only its default source) is protected from
snapshot isolation. Environments in normal `lifecycle.phase === "teardown"`
(`teardown.needsRecovery !== true && teardown.status !== "failed"`) are filtered
from the sidebar index immediately while failed or recovery teardowns remain
visible. Feature-owned directories are exempted from `orphan-workspace`, and
`harbor_sidebar_map` (`renderSidebarMap`) hides diagnostics whose subjects all
resolve to hidden feature projects, their environments, or their non-shared
paths (plus single-project `multi-repo-project` / `ephemeral-snapshot-residue`
diagnostics for hidden projects), while keeping mixed visible/hidden conflicts
visible and truncating `subjects` past 25 items.

## Two modes and Feature Hub

**Threads** and **Workspaces** hold the same tree and never move rows between
owners. The mode changes only where conversations are drawn: Threads expands a
workspace into thread families and keeps Pinned above the tree; Workspaces stops
at the workspace and draws its conversations as tabs under the thread header.

Server-placed personal **Bots** (`providerId === "bb--bots"`, `environment === null`)
live outside physical git workspaces. Harbor registers `"bots"` as a first-class
composable section in `sidebarSectionLayout` (`top[0]` as `"bots:all-groups"` by
default — also inserted at `top[0]` for older saved layouts that omit `"bots"`,
supporting `"all-groups"` and `"active-group"` forms, auto-hiding at zero bots,
and staying visible across both `Projects` and `Features` surfaces to prevent
layout shift when toggling the switcher). In both **Threads** and **Workspaces**
modes, `extractBotFamilies` (`lib/domain/bots.ts`) isolates unpinned Bot families
into `BotsSection` — preventing single-checkout projects from splitting into
artificial multi-workspace trees while preserving single-instance `FamilyRow`
deduplication (`Pinned` wins over `Bots` in Threads mode; `Workspaces` omits
`Pinned` so pinned Bots remain visible in `Bots`; `Focus` leaves Bots in
attention lanes). When `"bots"` is hidden by the user, fallback `NO_WORKSPACE_KEY`
buckets label pure-Bot groups `"Bots"` (icon `"Bot"`) and non-Bot environmentless
groups `"No workspace"`. `ProviderGlyph` forwards `threadId` to
`experimental_ProviderIcon` so BB's `agentPresentation` custom Bot avatars render
across sidebar rows and header tabs; `ThreadCard` and `ChildThreadRow` always
render the Bot avatar (`size-4` / `size-3.5`) for `isBotThread` threads
(independent of the generic `provider` row token, suppressing duplicate
trailing provider icons). The configurable `botStatusDisplay` preference
(`"badge"` default | `"separate"`) controls whether active status renders as a
top-right corner dot (`ring-[1.5px] ring-sidebar`, hidden when idle/stale)
directly on the leading Bot avatar to save horizontal space, or in a separate
leading status column beside the avatar; `WorkspaceTabs` / `WorkspaceBreadcrumb` resolve environmentless threads
through virtual workspace keys (`__bots__` and `__no_workspace__:<projectId>`)
so sibling Bots remain switchable and launchable (`defaultProviderId: "bb--bots"`)
in the header strip.
In Workspaces mode, `variant="card"` uses an independent 1-line or auto-collapsing
2-line layout (`workspaceRowLayout`, shared via `hasWorkspaceCardSecondLine`
between live rows and Harbor Studio's `WorkspaceRowsPreview`): line 1 shows the
fixed-width leading glyph, workspace title, and quick actions; line 2 aligns via
`workspaceMetaAlign` (`"spread"` by default — branch subtitle on the left,
badges and age grouped flush right; `"left"` or `"right"` pack the whole second
line to one side without wrapping onto a third line: trailing badges stay
`shrink-0` while optional branch pills shrink and truncate) and carries
enabled metadata badges (opt-in `workspaceShowBranch: false`, `workspaceShowConflict`, host
badge, `workspaceShowThreadCount`, non-interactive `workspaceShowPullRequest`,
`workspaceShowDiff`, and trailing `workspaceShowLastActive`), automatically
collapsing back to a 1-line card whenever zero line-2 items apply (for example,
clean idle worktrees with `threadCount <= 1`). `workspaceGlyphMode` defaults to
`"separate"`, overlaying a corner status dot onto the fixed `size-4`
directory/branch icon so active and idle sibling rows keep `0px` horizontal label
shift (`"merged"` preserves the legacy single-slot `status -> pull-request ->
type` fallback, and respects `statusDisplay === "off"`).
`workspaceActionsVisibility` (`"always" | "hover" | "off"`) gates only inline
`+` / `⋯` row actions — never `RollupJump` or `RowDisclosure` — and stays inline
on `pointer: coarse` touch devices where hover does not exist.
Both modes share a two-axis machine badge model (`scope: "remote-only" | "always"
| "off"` × `style: "icon" | "label"`), defaulting to `remote-icon` (remote
machines, `size-3` icon only) on both Thread rows (`sidebarRowLayout` tokens
`remote-icon` / `remote` / `icon` / `always`, edited via `hostAxesFromLayout` /
`applyHostAxesToLayout`) and Workspace rows (`workspaceHostScope` /
`workspaceHostStyle`). `diffDisplayMode` (`"full" | "compact" | "major-only" |
"dot"`) formats uncommitted diff badges uniformly across `WorkspaceRow`,
`ThreadCard`, and Studio previews via `describeDiffDisplay` (hiding changes
below `50` total lines in `"major-only"`), while main-pane header tabs and
Feature Hub inspector cards retain exact `+ins -del` counts.
Both modes resolve a workspace row's `+` through one launch contract: a
canonical environment opens the workspace's new-chat page, an unseen worktree
activates first, and a known host path without a bb environment opens the
seeded composer so the first spawn can register it. The action is disabled only
when none of those launch paths exists. This keeps Feature member worktrees
launchable immediately after Harbor creates them and prevents the same
workspace from behaving differently between Threads and Workspaces.
All thread-spawn paths (`spawnThread` RPC, `activateOrphan`, `harbor_thread_spawn`,
and `harborAgentActions.spawnThread`) share one server-side resolver
(`server/resolve-spawn-environment.ts`) paired with `resolveWorkspaceSpawnSeed`
and `buildSpawnRequestPayload` on the client: cross-project re-homed workspaces
automatically swap to an active environment filed under the target project (via
index or live host lookup across symlink spellings) or fall back to
`{ type: "host", hostId, workspace: { type: "unmanaged", path } }` so bb creates
the owning project's environment instead of failing with 409; destroyed,
errored, tearing-down, cleanup-failed, or truncated (>500) environment records
fall back to live `environments.get` / `environments.list` recovery; foreign
BB-managed worktrees and managed provider environments, personal-workspace
cross-project reuses (by `providerId` or `workspaceProvisionType`), and
live-verified dangling missing directories (bypassing the 30s `repoFacts` TTL)
fail fast with actionable messages; multi-source projects match ownership and
`project-checkout` classification across all configured host sources;
`workspaceOwnership` (`"filesystem"` vs `"claimed"`) is honored on the server;
and unlocked composer submits preserve explicit user project or environment
switches.
In the non-compact strip, the selected conversation renders as a 3-piece
browser-tab cutout (`cap-start`, `body`, `cap-end`) over a recessed track so its
`var(--background)` fill merges seamlessly into the conversation canvas below;
tab clicks launch optimistic compositor-only Web Animations API keyframes
immediately and hand off `document.timeline` `startTime` across host header
remounts. Horizontal scrolling is owned by a single-writer scroll anchor state
machine (`hooks/use-tab-strip-scroll.ts` + `lib/ui/tab-strip-scroll-math.ts`):
there are zero `scrollIntoView` calls on either the main strip or the contextual
sub-bar, a renderless `<TabStripScrollAnchorSync>` sibling runs strictly before
`<WorkspaceTabShape>` so cutout measurement sees the restored `scrollLeft` on
frame 1, every programmatic write notifies `TabShapeController.notifyProgrammaticScroll`
so reveal scrolls never cancel active 190ms WAAPI slides, zero-width unlaid-out
strips defer without consuming handoffs, collapsing to compact resets handled
state so widening back re-reveals the active tab, clicking an already visible
tab yields `ΔscrollLeft === 0`, background updates (`lastReadAt`, titles, status,
`tabs.length`) never trigger scrolling, and click-only one-shot `ScrollHandoff`
plus bounded `TabShapeMemory` stores (keyed by `scopeKey`, `stripLeft`, and
`stripTop` with a 1.5s TTL — never written on ordinary unmount) isolate both
horizontal and vertical split panes.

Sidebar rollups, title-bar attention chips, and header tabs share one pure
visible-family resolver (`lib/domain/workspace-family-view.ts` and
`lib/domain/workspace-family-nav.ts` — `resolveWorkspaceFamilies`,
`shouldSurfaceThread`, `visibleRootOf`, `resolveLandingThreadId`,
`resolveHeaderBackTarget`) plus `useEffectiveWorkspaceOwnership()` (gating
`repoFacts.workspaceOwnership` strictly on `workspaceOwnership === "filesystem"`)
and `mergeSettledThreads` (keeping settled archived parents addressable for
`Back to parent`). Both sides apply per-thread shelf filtering before upward
promotion (keeping the opened `currentThreadId` visible so parked views stay
intact), surface `isHidden` threads only when opened or carrying an actionable
signal (`failed` / `needs-you` / `working` / `unread`), resolve both
same-workspace and cross-workspace parent cycles deterministically at the
lexicographically smallest thread ID (`findParentCycleAnchors`), and split
families whenever the parent is archived, settled, snoozed, quiet-hidden,
missing, or in another project/workspace (`orphanReason` + optional
`externalParent`). To keep strict `I1` parity between sidebar rollups and
header tabs, `tab.children`, `tab.status`, `computeHiddenAttention`, and the
`All (N)` workspace dot aggregate only same-workspace `[root, ...children]`,
while `resolveWorkspaceFamilies` additionally walks full `allByParent`
(bridging across intermediate settled, snoozed, archived, or hidden nodes) to
populate optional cross-workspace and cross-project `externalChildren` (with
human-readable `projectNames` labels), `totalChildCount`, and
`allChildrenStatus`. `tree.ts` backfills `refsByKey` from `workspaceIndex.byKey`
when two projects share one physical directory in `claimed` mode so no family
drops silently. Because `bb.sdk.threads.archive` cascades across all
descendants regardless of workspace, `canSettleWorkspaceTab` and
`idleSettleableTabIds` guard root + same-workspace + promoted local +
`externalChildren` (whereas `canSnoozeWorkspaceTab` guards only root + direct
same-workspace children), and `explainWorkspaceTabParkBlocker` shares its five
blocker copy constants with `harbor-thread-action-builders.ts`.
The desktop strip keeps pinned tabs left-fixed by `pinSortKey` (numeric
`pinnedAt` fallback) and sorts unpinned tabs strictly `created-desc` (tie-break
`id` ascending) so clicking or reading a tab never reshuffles the strip
(`safeLastReadAt` guards any `0` read timestamps); all real root tabs,
including promoted orphan roots, may be pinned (`canPinWorkspaceTab`).
Workspace landing targets (`workspaceOpenTarget`, `workspaceSwitchTarget`,
`untitledCloseTarget`) share one priority order: `failed` lead → `needs-you`
lead → valid `lastActiveId` (including promoted orphan roots and descendants) →
`working` lead → `tabs[0]` (newest visible). When actionable tabs scroll
outside `<ScrollStrip>`, a pinned `OverflowAttentionPill` (`@bb-ui/button` +
`HarborTooltip` + `FamilyStatusIcon`) appears beside `All (N)` to jump and
reveal them, and `All (N)` carries a matching status dot whenever the workspace
is active.

The header is a family tree driven by a three-axis responsive layout hook
(`components/header/use-workspace-header-layout.ts`: `isCompactViewport`
`<= 767px`, `isNarrowPane` `520/560px` container hysteresis, and
`isCoarsePointer` `(pointer: coarse)` across all widths including `768×1024`
tablets), paired with **unified compact mobile & coarse density** across the
sidebar and workspace header. Sidebar structural rows (`GroupSection` `h-6.5`
`26px`, `ProjectNode` / `FeatureNode` / single-line `WorkspaceRow` `h-7` /
`min-h-7` `28px`) retain compact row heights on coarse pointers with `24×24`
(`[@media(pointer:coarse)]:size-6`) row controls separated by `gap-1` (`4px`).
Desktop narrow split panes (`isNarrowPane && !isCompactViewport &&
!isCoarsePointer`) collapse into the compact switcher pill with floating Radix
menus, while coarse tablets and phones keep the conversation switcher capsule
compact (`min-h-7`, `28px`) alongside slightly roomier `32×32` (`size-8`,
`18px` icon) header action buttons and `gap-1.5` (`6px`) compact-bar spacing,
with touch affordances (always-visible row `⋯` buttons, non-overlapping
active-tab close, and half-screen height-capped single-sheet drawers). The main
desktop strip locks to visible `h-7` (`28px`) root tabs (including promoted orphan roots marked with a
`CornerUpLeft` origin indicator and pinnable like any other root). Every root
tab wraps in `<HarborThreadContextMenu>` with tab-local `Close others / left /
right` (`inline`, carrying explainable disabled `detail` copy), renders a
compact `h-[18px]` `Workflow <totalChildCount>` pill tinted by
`allChildrenStatus` whenever local or external children exist, and on coarse
pointers renders a dedicated non-overlapping status slot plus an active-tab-only
`size-5` (`20×20`, `size-3` icon) inline `X` close button (inactive coarse tabs
omit inline `X` to prevent accidental closes). Beneath the strip, the
contextual `WorkspaceFamilySubbar` renders compactly (`min-h-8`, `h-6` pills,
`gap-1` scroll strip) when `totalTabChildCount > 0` or an orphan root has an
`externalParent`: it pins `Main` outside `<ScrollStrip>`, wraps `Main`, every
local child pill (`depth >= 2` with `ChevronRight` and `via <parent>` tooltip),
and every dashed/tinted cross-workspace/cross-project external child pill
(`ArrowUpRight` + monospace `scopeLabel`) in `<HarborThreadContextMenu>`, and
pins an `h-6` `All N` overflow menu on the right at `totalChildCount >= 4` or
horizontal scroll overflow.

Compact panes and phones use the `H3` single bar (`min-h-[38px] gap-1.5 px-2
py-0.5` on touch, `min-h-9 gap-1 px-1.5 py-0.5` on fine-pointer narrow desktop):
a `@bb-ui/button` (`variant="ghost" size="icon"`) `size-8` (`32×32` on touch,
`size-7` on fine desktop) leading `+` or monochrome `ArrowLeft` Back button
resolved by `resolveHeaderBackTarget` (covering native parents, promoted orphan
`externalParent`, and `adopted` Captain crew), a center `min-h-7` (`28px`)
`rounded-md` segmented switcher pill (`WorkspaceTabSwitcher`) with compact
two-line subtitle (`◎ <Captain>`, `↑ <parent> · <reason>`, or `Parent
unavailable`) and `min-h-7 gap-1 px-2 text-xs` `Workflow N` (`totalChildCount`)
right trigger, and a `gap-1.5` (`6px` on touch, `gap-1` on fine desktop)
trailing cluster of at most two `size-8` (`32×32` on touch) buttons:
`[Thread ⋯]` (`<CompactThreadActionsButton>`, using Harbor's height-capped
`<Menu>` + `<ThreadActionDrilldownBody>` on compact mobile viewports and
`<HarborThreadActionsButton>` on floating desktop/tablet menus; omitted on
`untitled` `NewChatPage`) + `<WorkspaceMenu>` (`FolderGit` for git repos/worktrees or
`Folder` otherwise — never `MoreHorizontal` — consolidating `New conversation
in workspace`, `Open Feature Hub`, `Open Captain (N pending)`, and `All
changes` at the top with pending/changes badges; wide desktop `WorkspaceMenu`
omits those inline duplicates; virtual `__bots__` / `__no_workspace__` scopes
render `Captain` beside `[Thread ⋯]`). Both halves of the mobile split pill
drive one shared three-level single-sheet drawer (`AllConversationsMenu` +
`all-conversations-row.tsx` + `all-conversations-actions.tsx` +
`workspace-family-menu.tsx`, capped at `max-h-[min(48dvh,calc(84dvh-var(--bb-drawer-keyboard-inset,0px)))]`
on `Menu` with inner scroll lists bounded to `36dvh`/`38dvh`/`40dvh` so the top
drag handle stays within thumb reach for easy pull-down dismissal while keeping
search results visible above the mobile software keyboard, plus
`max-md:pointer-coarse:py-1.5` on `MENU_ITEM_CLASS` and `p-1.5` compact sheet
padding): Level 1 (`Conversations` + count + `h-6` `New chat` button, `h-8` search input, `min-h-8` `32px`
primary rows with `max-md:pointer-coarse:py-1`, `h-6` `24px` family drill
chips, `size-6` `24×24` trailing `⋯` buttons always visible on coarse pointers
separated by `gap-1` on every root and search-expanded local/external child
row, plus `min-h-8` `Clean up N idle`), Level 2 (`FamilyDrilldownBody`: `h-6`
Back, `h-8` search, `Back to parent` or `Parent unavailable`, `Main` card,
`Children (M)` with pure Tailwind depth classes `pl-2`–`pl-11` and
`↳ <immediateParent>` subtitles, `In other workspaces (K)` with `ArrowUpRight`
+ monospace `scopeLabel`, `min-h-8` touch rows, and `size-6` per-row `⋯`), and
Level 3 (`ThreadActionDrilldownBody` backed by `experimental_useThreadActions`
+ tab-local `Close others / left / right`, `h-6` Back, `min-h-8` touch rows,
grouped separators, `text-2xs` 2nd-line disabled `detail`, inline `choices`
sub-step, and `<RenameDialog>` hoisted above `<Menu>` so closing the menu never
unmounts rename dialogs). `WorkspaceBreadcrumb` keeps compact height while
preserving coarse-pointer tap-to-rename when no sibling workspaces exist.
Whenever Harbor's workspace header strip renders at least one tab for the
active thread (including virtual `__bots__` and `__no_workspace__:<projectId>`
scopes via `resolveFamilySegmentVisibility`), Harbor's composer-row
`FamilySegment` yields so the screen never duplicates family chips.
`Alt+ArrowUp` follows `resolveHeaderBackTarget` (including adopted Captain
crew), and `Alt+ArrowLeft` / `Alt+ArrowRight` cycle attached family members
when focus is outside inputs and overlays.

**Feature Hub** is the single multi-repo orchestration workbench with three
focused tabs: **Threads** (feature thread board with urgent `Needs you` and
`Draft decisions` banners, compact status filters, **Status / Repo** lane
grouping, inline stay-and-fan-out **+ Dispatch** with `Save as feature default`,
external thread **+ Link**, live semantic subtitles, and hover `Stop` /
`Settle` / `Unlink` actions), **Delivery** (responsive cross-repo **Delivery
Matrix** that switches between stacked narrow-dock cards and a full 6-column
table, active thread chips linking back to `Threads`, clean-repo batch push,
collapsible **+ Add repo** for writable worktrees, read-only `ref` symlinks, and
presets, plus **Linked Workspaces** showing real checkout diffs and one-click
`Adopt`), and **Brief** (pending draft decision confirmation at top, read-only
requirement summary with inline **Edit**, external links & tickets, and
append-only decision log). Feature-level lifecycle actions (Park/Wake, Rename,
Finish/Reopen, Copy folder / `.code-workspace`, Delete) live in the header `⋯`
menu. Opening Feature Hub without an explicit section lands on **Threads** when
`Needs you` waits, else **Brief** when unconfirmed draft decisions wait, else
**Threads**. Per-repo staging, diff inspection, and commits remain on bb's
native git surface rather than being reimplemented inside Harbor.

Thread-to-feature resolution uses one canonical 4-tier resolver
(`lib/domain/feature-membership.ts`: member path > root path > adopted worktree
> linked thread) shared across the sidebar, Feature Hub, parked auto-wake, and
agent `insideFeature` scoping. External threads linked via
`feature_thread_links` stay in place inside the **Projects** tree (preserving
Filesystem derived ownership) with a lightweight Feature pill linking to
Feature Hub, while appearing in the feature's **Threads** board, its expanded
sidebar `Linked threads (N)` section, and its attention/activity rollups.
Per-feature dispatch defaults live in a dedicated `FeatureDispatchStore`
(`feature_dispatch_policies`: default provider, model, reasoning level, and
`autoAttachBrief`) and apply consistently to both UI `+ Dispatch` and
`harbor_thread_spawn`.

Features use an explicit two-phase lifecycle (`phase: "draft" | "materialized"`
plus `draft_root_path` on `features`):
- **Draft isolation (`harbor-drafts/<featureId>`)**: Discussions created with a
  draft name or read-only `ref` symlinks start under `harbor-drafts/<id>` (never
  creating writable git worktrees there) and are tracked in `feature_containers`
  so they stay hidden from `Projects` and `harbor_sidebar_map`. All draft
  conversations reuse the host's single `"Features"` BB project
  (`harbor-features`), never creating a duplicate `"Features"` project for
  `harbor-drafts`.
- **One-time materialization (`draft` → `materialized`)**: Calling `materialize`
  (optionally with `name`, `slug`, and branch/ref initialization params),
  adding a writable `worktree`, or upgrading a `ref` promotes the feature into
  `harbor-features/<slug>` —
  migrating `AGENTS.md` user notes, user files, and `ref` symlinks, auto-linking
  open draft threads via `feature_thread_links` (preserving single-root
  `featureForPath` identity), and removing the old directory and empty draft
  environment immediately when 0 threads live there (or leaving a quiet
  Harbor-managed `AGENTS.md` stub under `draft_root_path` until draft threads
  move or finish, then removing both the stub and orphaned draft environment via
  `cleanupRetiredDraftRoots` on thread activity/deletion, `syncContextFiles`, or
  `remove`).
- **Post-materialization decoupling**: Once `materialized`, `rename` updates
  `name` and optional `slug` (and replaces `<old-slug>.code-workspace`)
  while keeping `rootPath` fixed so live worktree git metadata stays intact.

Inside the **Features** surface, Feature rows represent the orchestrator root
folder rather than repeating it as a synthetic child row: clicking any Active or
Parked Feature row jumps straight to its urgent, remembered, or latest
conversation (or the full-screen `NewChatPage` at the feature root), while the
row's **Layers** button opens **Feature Hub** in the non-blocking right app
panel whenever a conversation exists. Features stay collapsed by default across
both modes and support local pinning and sorting (`activity`, `status`, `name`,
`manual`), while the header breadcrumb stays mounted for Features in both
modes to make multi-repo switching one click away.

## Stored and derived

Group membership, workspace aliases, manual order, feature metadata,
`appearance:v2` display settings, and `agentAccess:v1` agent permissions are
stored by Harbor. Repository identity, workspace kind, and tree ownership are
derived from bb records and the filesystem each time they are needed, so a wrong
record can be compensated for in the view without corrupting bb's source of
truth.

Browser-local view state covers the selected tab, filter, open shelves, and
manual expand/collapse choices under `bb.harbor.view-state.v2`. Server-stored
order and sort modes are shared across clients.

## Palette and settings

State is never communicated by colour alone. Every family reports **Failed**,
**Needs you**, **Working**, **Unread**, **Inactive**, or seven-day **Stale**
with a label, a distinct shape, animation or motion cue, accessible help, and a
semantic colour.

Settings live in a single-layer 3-section workbench (**Sidebar & Layout**,
**Agent & Features**, and **Diagnostics**) rather than a host `Configuration`
wall. `appearance:v2` stores `47` curated display, workspace-card, diff, host,
and feature defaults (including opt-in `showTitleAttention: false`,
`workspaceRowLayout: "two-line"`, `workspaceMetaAlign: "spread"`,
`workspaceGlyphMode: "separate"`,
`workspaceActionsVisibility: "always"`, `workspaceHostScope: "remote-only"`,
`workspaceHostStyle: "icon"`, 6 independent Workspace badge flags, and
`diffDisplayMode: "full"`), and `sidebarPresets:v1` captures `38` block keys
plus optional view-order snapshots. Workspace row layout, badges, and machine
badge scope/style are surfaced consistently in three places: the mode-aware
Quick View Popover (`ViewMenuWorkspaceBlocks` in Workspaces mode; 2-axis host +
diff controls in Threads/Focus mode), Harbor Studio (`SidebarBlockSections`
with dynamic rule counts, preset wireframes reflecting 2-line vs 1-line cards,
`SidebarRowLayoutEditor` disambiguating `"Icon"`, `"All · Icon"`, and `"All"`
host chip badges, and live auto-collapsing `WorkspaceRowsPreview`), and the
workspace row right-click menu (`Row layout & badges` multi-select submenu and
`Machine badge` single-select submenu). The palette offers three curated presets
— **Default**, **High contrast**, and **Colorblind-friendly** — instead of
eighteen individual hex inputs.

## Native BB UI and overlay governance

Harbor's interactive primitives come from BB's canonical shared-ui library rather
than a parallel custom UI kit:

- Root `packages/bb-ui` mirrors `get-bb/bb`'s registry via
  `scripts/sync-bb-ui.mjs`, and `plugins/harbor/bb-ui/` holds the declared
  closure (`plugins/harbor/bb-ui.json`, aliased as `@bb-ui/*`). All interactive
  controls — including `Select` (desktop popovers and mobile sheets),
  `Checkbox` + `Label`, `Toggle` / `ToggleGroup`, `Tabs` (using `h-auto` for
  mobile `pointer: coarse` typography scaling), `Table`, `Alert`, `Badge`,
  `Card`, `Collapsible`, `EmptyState`, `ScrollArea`, and
  `coarse-pointer-sizing` tokens — come from `@bb-ui/*`, while clipboard copies
  delegate to `@get-bb/plugin-sdk/app`'s `experimental_copyToClipboard`. Both
  the root and plugin mirrors are drift-checked by
  `node scripts/sync-bb-ui.mjs --check` and `test/bb-ui-sync.test.ts` so
  git-installed plugins compile standalone while preserving host and
  third-party theme selectors (`data-radix-*`, `[data-tab-pill]`,
  `ResponsiveDrawerShell`).
- Host-delegated thread menus and machine glyphs:
  - Harbor registers six universal `app.slots.experimental_threadAction` items
    (`harbor-copy-id`, `harbor-feature-hub`, `harbor-feature-link`,
    `harbor-snooze-tomorrow`, `harbor-settle`, `harbor-wake`) in `app.tsx`
    backed by `useHarborThreadActionData` (`components/inbox/harbor-thread-actions.ts`)
    and pure `harbor-thread-action-builders.ts` alongside W4's `captain-role`
    and `captain-crew`. `WorkspaceTabs` registers its active-pane root-tab
    settle guard and neighbour-first handoff via
    `registerWorkspaceSettleInterceptor` (`lib/ui/workspace-settle-handoff.ts`)
    so settling a root tab from any menu enforces pinned / sole-tab /
    cascade-safe descendant guards and switches to the neighbour before
    settling, and both `HarborThreadHeaderTitle` and `WorkspaceTabs` invoke
    `useConsumePendingFeatureHubOpen` so cross-thread Feature Hub opens land
    reliably even if another plugin owns `experimental_threadHeaderTitle`.
  - `<HarborThreadContextMenu>` (`components/inbox/thread-menu-items.tsx`,
    wrapping host `experimental_ThreadActionsContextMenu` + sibling
    `RenameDialog` + `overlayCoordinator`) backs sidebar rows (`ThreadRowMenu`,
    passing only tree-row-local `harbor-toggle-children` via `inline`),
    desktop `WorkspaceTabItem` tabs, and `WorkspaceFamilySubbar` pills;
    `<HarborThreadActionsButton>` (`experimental_ThreadActionsMenu` + sibling
    `RenameDialog`) backs surfaces outside `<Menu>` such as the compact header
    `[Thread ⋯]` button, while menus inside `<Menu>` (`AllConversationsMenu`
    and `WorkspaceFamilyMenu`) transition in-place to Level-3
    `ThreadActionDrilldownBody` (`experimental_useThreadActions`) to prevent
    nested overlay self-destruction. Feature Hub thread cards
    (`FeatureThreadCard`) keep a `⋯` button powered by
    `experimental_ThreadActionsMenu` (pointer-events-disabled when hidden on
    desktop; inline-visible on coarse touch devices).
  - Host device pills (`HostDeviceBadge` in `components/inbox/row-metadata.tsx`)
    render `experimental_Icon` using `thread.host.experimental_icon` or
    `WorkspaceHostDescriptor.icon` (derived server-side in
    `server/sidebar-index-service.ts` via `experimental_machineIconName`),
    falling back to `HostDeviceIcon` when unavailable.
  - Main sidebar live threads (`hooks/use-thread-view.ts`) share BB's single
    uncapped `experimental_useSidebarThreads()` subscription with every other
    Harbor surface (`useHarborStore`, `WorkspaceTabs`, `Features`,
    `TitleAttention`) so the client never maintains duplicate queries or
    truncates Features/search/attention views.
- Thin Harbor adapters in `components/ui/{modal,popover,menu,hover-card,tooltip}.tsx`
  and `components/inbox/row-context-menu.tsx` connect `@bb-ui/*` overlays to
  `overlayCoordinator` mutual exclusion and strict z-index tiers
  (`overlay-layers.ts`), preventing stacked hover cards, tooltips, context menus,
  dialogs, and nested `SelectContent` popovers (`isChildOverlayTarget` inside
  `PopoverContent`) from colliding or prematurely dismissing parent drawers.

## Transport, bundle, and regression boundaries

Harbor converges client initialization, realtime transport, and browser
packaging around a strict backend/frontend split:

- **Converged RPC & realtime surface**: `server/contract.ts` consolidates
  domain operations into 25 top-level RPC endpoints (including
  `featureThreads` for thread link/unlink, dispatch, and dispatch policy
  updates, and `captain` for Harbor Captain lifecycle/crew/wake operations),
  and `lib/realtime-channels.ts` broadcasts over 3 coarse domain
  channels (`harbor:sidebar`, `harbor:config`, `harbor:features`) instead of 11
  separate channels.
- **Single cold-start store & leader election**: `useHarborStore`
  (`lib/ui/harbor-store.ts`, `hooks/use-harbor-store.ts`) deduplicates
  multi-slot initialization into at most 2 cold-start RPCs
  (`getSidebarBootstrap` + `getWorkspaceState`), preserves strict `Object.is`
  referential identity on untouched slices during scoped `refreshBootstrap`, and
  elects a single realtime listener owner via `useHarborRealtimeBridge` with
  automatic unmount failover.
- **Zero-`zod` browser bundle & lazy routes**: Frontend code imports
  `@/server/contract` strictly as `import type`, validating localStorage
  snapshots with pure runtime codecs (`lib/persistence/store-persistence.ts`)
  so `zod` and server modules stay completely out of `dist/app.js` and its
  chunks, while non-initial surfaces (`Settings`, `Studio`, `FeatureHub`,
  `NewChat`, `TitleAttention`, info/context rows) load via SDK
  `experimental_lazy` chunks so BB prefetches them after startup settles.
- **Loopback read resilience & single-flight workspace refresh**: Server-only
  `server/loopback-retry.ts` retries strictly idempotent SDK reads (`list`,
  `get`, `pathsExist` — never mutating RPCs) on transient loopback socket
  errors (`ECONNRESET` and related codes, or `TypeError("fetch failed")` without
  HTTP 4xx/5xx status) up to 2 times with jittered `50ms -> 150ms` backoff,
  exits immediately on caller disconnect/abort or plugin dispose, propagates
  non-network programming errors, and rate-limits repeated warnings to once per
  `60_000ms`. `sidebar-index-service.ts` shares `loadWorkspaceDescriptors()`
  via single-flight `refreshAndReadDescriptors()` so `getWorkspaceState` scans
  `environments.list` / `projects.list` / `hosts.list` once instead of twice,
  falling back to `lastKnownDescriptors` on transient failures; similarly
  `readSettledThreads` keeps the last known settled snapshot on transient
  archive-list errors. On the client, `useLifecycle.unsnooze` routes errors
  through `runAction`, `useProjectIcons` batches pending icon probes into a
  single `mutateProjectBadge({ action: "detectIcons", projectIds })` RPC
  (server concurrency cap 4; legacy single-project `detectIcon` stays supported)
  and locks `askedProjectIcons` only after the call resolves (with a `10_000ms`
  retry cooldown on failure), and `useTitleBarBand` skips its `document.body`
  `MutationObserver` on compact coarse-pointer viewports (`max-width: 767px` and
  `pointer: coarse`).
- **Server-placed & machine-aware workspace resolution**: Threads lacking a
  direct `environment` (such as server-placed `bb harness` sessions) resolve
  across all attached `experimental_workEnvironmentIds` (via shared
  `threadEnvironmentIds`) in `workspaceRefOf`, `ownerProjectIdForThread`,
  `workspaceOfThread`, `activeWorkspaceConflictIds`, `ThreadCard`,
  `useInboxSources`, and `feature-thread-board` memberships; backend
  recovery/archive reads defensively derive machine icons via
  `experimental_machineIconName({ kind: host.kind ?? null, os: host.os ?? null })`
  and forward `workEnvironmentIds` on `RecoveryThreadRow`.
- **Permanent regression firewall**: Historical fixes and architectural
  invariants are locked in five automated suites covering DOM/CSS overlay and
  pointer-event contracts (`test/regression-dom-and-css.test.ts`), BB shared-UI
  and clipboard best-practice guards (`test/ui-best-practices-guard.test.ts`),
  property-based scope/patch/worktree/tab-strip invariants
  (`test/regression-properties-and-invariants.test.ts`), incremental SQLite
  migration parity, icon caching, and agent security gating
  (`test/regression-backend-and-migrations.test.ts`), and bundle/cold-start
  convergence (`test/regression-bundle-and-bootstrap.test.ts`).

## Security and storage

Harbor stores its own shelves, order, and feature metadata in the plugin's bb
SQLite database and key-value rows (`appearance:v2`, `agentAccess:v1`); the
browser caches view state and working-since clocks under `harbor:v1:*` and
`bb.harbor.*`. bb removes the plugin database on uninstall but does not clear web
storage.

Agent access uses a single three-tier setting stored under `agentAccess:v1` and
defaulting to **`read-only`**:

- **`off`**: registers zero active session tools, injects zero skills, and
  contributes `null` system instructions.
- **`read-only`** *(default)*: exposes only read-only inspection tools
  (`harbor_sidebar_map`, `harbor_feature_list`, `harbor_inbox`, plus
  `harbor_feature_brief` — the full feature context: brief, decisions,
  questions, notes, tasks, active threads, and `since_version` deltas — and
  `harbor_feature_git_status` inside feature folders, adopted worktrees, or
  linked threads) with compact sidebar context kept under 1,000 tokens.
- **`full`**: enables all 14 consolidated Harbor tools, adding
  `harbor_feature_meta` (`brief`, `decide`, `link`), `harbor_feature_note`
  (shared progress/handoff/blocker/finding log), `harbor_feature_ask`
  (structured `Q<n>` questions for a person), `harbor_feature_plan` (proposed
  parallel tasks dispatched from Feature Hub → Now), `harbor_feature_repos`,
  `harbor_feature_lifecycle` (supporting single or batch `feature_ids`,
  including `finish` / `park` / `unpark` / `reopen` / `delete` /
  `link_thread` / `unlink_thread`), `harbor_sidebar_organize` (single and
  batch organization with name-or-ID target resolution), `harbor_thread_spawn`
  (single or `spawns` fan-out inheriting per-feature dispatch defaults and
  optional brief prelude), and `harbor_admin_delete` (including batch
  `worktree_remove` backed by bounded-concurrency `batchSurvey` / `batchRemove`,
  single-use `preview_token` (subset-checked against previewed IDs and placed
  ahead of item lists to avoid truncation), and up to 50 `environment_ids` per
  batch; `surveyWorktree` probes `realPath` and `.git` across every same-host
  project source, blocking disk deletion for project sources/parents,
  non-snapshot external directories, symlink-escaped or git-backed snapshots,
  and unverified probe failures while allowing clean idle snapshots to be
  removed or released).

A single canonical table (`lib/domain/agent-access.ts`) drives tool visibility
in `bb.agents.configure`, runtime execution gating in `registerTool`, and the
tool list advertised by `contributeInstructions`, preventing prompt/tool drift.
All destructive actions (`harbor_admin_delete`, `harbor_feature_lifecycle`
delete, and `harbor_feature_repos` remove) enforce two-step confirmation
(`acknowledged: true` after preview, plus `expected_name` for project
deletion). List reordering is never exposed to agents.

## Harbor Captain (Experimental)

Harbor Captain adds optional multi-thread coordination on top of the existing
sidebar, Feature Hub, and agent runtime without adding baseline overhead when
disabled.

- **Dual-mode scope**: A root thread (`parentThreadId === null`) can be promoted
  to either a **Feature Captain** (bound to one active Feature, enforced by the
  partial unique active-feature index `captains_active_feature_idx`) or a
  **Standalone Captain** (cross-project coordinator across repositories such as
  `acme-web` and `acme-api`).
- **Default-off gating**: Settings persist under KV key `captainSettings:v1`
  with `enabled: false` by default (`wakeMode: "coalesced" | "manual"`,
  `maxConcurrency`, `moveSettleMs`, `turnCoalesceMs`, `breakerWindowMs`,
  `breakerMaxWakes`). When off, Captain registers zero active session tools,
  renders zero extra composer/header DOM, and fetches zero lazy UI chunks.
- **Hybrid crew ownership**: Newly dispatched crew threads (`origin: "spawned"`)
  set `parentThreadId` to the Captain thread and `parentNotifications: "off"` so
  BB's native single-event parent pings do not compete with Harbor's coalescer.
  Existing threads handed off from elsewhere (`origin: "adopted"`, e.g.
  `thr_sample0001`) are recorded exclusively in `captain_members` so their
  original thread trees and filesystem ownership remain untouched.
- **SQLite schema (migrations `39 -> 47`)**: `CAPTAIN_MIGRATIONS` appends 4
  tables and 4 indexes (`captains` + `captains_active_feature_idx`,
  `captain_members` + `captain_members_captain_idx`, `captain_inbox` +
  `captain_inbox_pending_idx`, and `captain_wake_log` +
  `captain_wake_log_captain_idx`), bringing `HARBOR_MIGRATIONS.length` to 47.
- **Consolidated RPC & independent ACI tools**: `server/contract-captain.ts`
  registers 1 top-level `captain` RPC endpoint (`25` total in
  `server/contract.ts`), broadcasting invalidations over `harbor:sidebar`
  (`{ scopes: ["captain"] }`, keeping realtime channels at 3). Four Captain ACI
  tools (`harbor_captain_roster`, `harbor_captain_dispatch`,
  `harbor_captain_control`, `harbor_captain_status`) register directly via
  `bb.agents.registerTool` in `server/captain/tools.ts`, leaving
  `HARBOR_AGENT_TOOL_SPECS.length` strictly at `14`.
- **Coalesced wake state machine & safety**: `server/captain/wake-coalescer.ts`
  and `server/captain/reactor.ts` debounce routine updates, wake immediately for
  `needs_you` and `failed` events, use atomic claim/release/deliver leases,
  apply exponential backoff to transient send errors (excluded from circuit
  breaker counts), pause automatically if the wake breaker trips, suppress
  cascading wakes during `stopAll` / `isSettling`, and resurface settled
  Captains when fresh urgent events arrive after `settledAt`.
- **UI mounting slots & lazy boundaries**:
  - `app.tsx` statically imports only lightweight
    `components/captain/captain-tab-ref.ts` (`CAPTAIN_TAB_REF`,
    `useCaptainPanelVisible`), `components/captain/captain-thread-actions.ts`
    (universal `experimental_threadAction` data hook + pure builders re-exported
    from `captain-thread-action-builders.ts`), and the zero-overhead composer
    gate wrappers in `components/captain/captain-composer-banners.tsx`, while
    loading `CaptainPanel`, `CaptainContextCardRow`, and `CaptainInfoRow` via
    `experimental_lazy`.
  - Universal thread actions (`captain-role` at `order: 20` and `captain-crew`
    at `order: 21` in `experimental_THREAD_ACTION_GROUPS.organize`) register via
    `app.slots.experimental_threadAction`, reusing `useCaptainTreeActions` with an
    O(1) disabled fast path so every surface — active thread header `...` menu,
    mobile bottom drawer, sidebar context menus, and multi-select bulk menus
    across `workspaces`, `threads`, `focus`, and BB's native sidebar — shares a
    single source of truth. Promoting to Standalone Captain (or a Feature
    Captain without a Feature Hub) best-effort opens `CAPTAIN_TAB_REF` when
    `panel.openTab` is available. Crew actions enforce server-side
    `assertSingleLayerAdopt` (active crew only expose `Release` with `Unlink`,
    never cross-Captain handoff), and `featureHasCaptain` checks
    `active | paused` (more conservative than `captains_active_feature_idx`) to
    avoid promote-then-resume conflicts.
  - Composer banners mount via `app.composer.customize({ id: "harbor-captain", scopes: ["thread"], banners: [{ id: "captain-requests", chrome: "bare" }, { id: "captain-worker", chrome: "bare" }] })`.
  - Command palette action `open-captain` and `useCaptainPanelVisible` both call
    the shared 4-tier resolver in `components/captain/captain-visibility.ts`
    (`resolveCaptainPanelVisibility`), reading the live thread's environment ID
    via `palette-bridge`'s `environmentIdOf` when the inbox is mounted (falling
    back to `threadLinks` when unmounted) so tab and palette availability never
    diverge.
  - `AgentFeaturesPanel` mounts `CaptainSettingsSection` via `React.lazy`.
  - `FeatureHubThreads` mounts `CaptainHeaderStrip` and `CaptainHandoffDialog`
    via `React.lazy` above status filters only when the Feature has an active
    Captain.
  - `WorkspaceBreadcrumb` displays a `Cross-project (N)` `@bb-ui/badge` across
    all 4 return branches (Bots `workspaces` mode, default `threads`,
    single-workspace, and sibling-switcher menu) when a Captain's active crew
    spans multiple projects.
  - `WorkspaceTabs` renders a compact `Captain` button
    (`data-harbor-header-captain`, `h-7` / `[@media(pointer:coarse)]:size-7`, compact
    pending count badge) next to `Hub` and `Changes` whenever
    `resolveCaptainPanelVisibility` is true (including virtual workspaces where
    `workspace === undefined`, without duplicating `Hub` for Feature Captains
    already bound to a Feature Hub), opening `CAPTAIN_TAB_REF` in one tap.
    `WorkspaceTabItem` adds a lightweight `Compass` icon marker on active or
    paused Captain tabs.
  - Inbox context menus (`components/inbox/thread-menu-items.tsx`) no longer
    duplicate Captain single-select or bulk `inline` items (which now flow
    through `experimental_threadAction` inside
    `experimental_ThreadActionsContextMenu`), keeping `bulkInline` strictly `[]`
    and zero direct `use-harbor-store` or `use-captain` imports in menu modules.
    `TreeActions.captain` remains wired from `hooks/use-captain-tree-actions.ts`
    for `ThreadCard` micro-badges and 25% / 50% / 25% drag adoption.
  - `ThreadCard` renders compact Captain / adopted-crew micro-badges and uses
    `components/inbox/captain-row-helpers.ts` for root-card-scoped 25% / 50% /
    25% drag zones (excluding expanded child lists, checking `closest("[data-harbor-root-card]")`
    on drag start, running adopt checks before `pinned` guards, rejecting
    already-assigned active crew, clearing drop highlights on global
    `dragend`/`drop`, and ignoring unrelated MIME types).
