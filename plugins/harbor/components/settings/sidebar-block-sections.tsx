import { useEffect, useState, type ReactNode } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import type { PreviewBlockCategory } from "@/components/settings/sidebar-composer-preview";
import {
  type SettingsSetter,
  SettingsRowLabel,
  SettingsToggle,
} from "@/components/ui/settings-row";
import type { AppearanceValues } from "@/lib/domain/appearance";
import type { SidebarMode } from "@/lib/domain/organization";
import {
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
  resolvePageSize,
} from "@/lib/domain/paging";
import type { HarborPreferences } from "@/lib/domain/preferences";
import { resolveSidebarCapabilities } from "@/lib/domain/sidebar-presets";
import { cn } from "@/lib/ui/utils";
import type { harborRpcContract } from "@/server/contract";

interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

function SegmentedChoice<T extends string>({
  label,
  hint,
  value,
  options,
  disabled = false,
  onChange,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly value: T;
  readonly options: readonly SegmentedOption<T>[];
  readonly disabled?: boolean;
  readonly onChange: (next: T) => void;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 py-2.5",
        disabled && "opacity-55",
      )}
    >
      <SettingsRowLabel label={label} hint={hint} />
      <div className="inline-flex max-w-full flex-wrap items-center rounded-md border border-border/70 bg-muted/40 p-0.5">
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => {
                if (!disabled && !active) onChange(option.value);
              }}
              className={cn(
                "rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors",
                active
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type GroupId = Exclude<PreviewBlockCategory, "all">;

const CATEGORY_TABS: readonly {
  readonly id: PreviewBlockCategory;
  readonly label: string;
}[] = [
  { id: "all", label: "All blocks" },
  { id: "shell", label: "Shell & Chrome" },
  { id: "headers", label: "Groups & Projects" },
  { id: "rows", label: "Thread Rows" },
  { id: "defaults", label: "Defaults & Sync" },
];

function CollapsibleBlockGroup({
  title,
  countLabel,
  expanded,
  forcedOpen,
  onToggle,
  children,
}: {
  readonly title: string;
  readonly countLabel: string;
  readonly expanded: boolean;
  readonly forcedOpen: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const open = forcedOpen || expanded;
  return (
    <section className="rounded-lg border border-border/70 bg-muted/10">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Icon
            name={open ? "ChevronDown" : "ChevronRight"}
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="truncate text-xs font-semibold uppercase tracking-wider text-foreground">
            {title}
          </span>
        </div>
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {countLabel}
        </span>
      </button>
      {open ? (
        <div className="divide-y divide-border/40 border-t border-border/50 px-3 pb-1">
          {children}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Grouped collapsible settings sections covering every composable building block
 * (Shell & Chrome, Group/Project Headers, Thread Rows & Subthreads, and Defaults).
 */
export function SidebarBlockSections({
  values,
  preferences,
  sidebarMode,
  hostCount,
  activeCategory,
  onCategoryChange,
  setSidebarMode,
  setAppearance,
}: {
  readonly values: AppearanceValues;
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly hostCount: number;
  readonly activeCategory: PreviewBlockCategory;
  readonly onCategoryChange: (category: PreviewBlockCategory) => void;
  readonly setSidebarMode: (mode: SidebarMode) => void;
  readonly setAppearance: SettingsSetter;
}) {
  const rpc = useRpc<typeof harborRpcContract>();
  const [expandedGroups, setExpandedGroups] = useState<
    Record<GroupId, boolean>
  >({
    shell: true,
    headers: false,
    rows: true,
    defaults: false,
  });

  const [pageSizeDraft, setPageSizeDraft] = useState(
    String(preferences.pageSize),
  );
  const [refreshingIcons, setRefreshingIcons] = useState(false);
  const [iconRefreshResult, setIconRefreshResult] = useState<string | null>(
    null,
  );

  useEffect(() => {
    setPageSizeDraft(String(preferences.pageSize));
  }, [preferences.pageSize]);

  const commitPageSize = (raw: string) => {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setPageSizeDraft(String(preferences.pageSize));
      return;
    }
    const clamped = resolvePageSize(parsed);
    setPageSizeDraft(String(clamped));
    if (clamped !== preferences.pageSize) {
      setAppearance({ pageSize: clamped });
    }
  };

  const refreshProjectIcons = async () => {
    setRefreshingIcons(true);
    setIconRefreshResult(null);
    try {
      const outcome = await rpc.call("refreshProjectIcons", {});
      const issues =
        outcome.diagnostics.length > 0
          ? ` · ${outcome.diagnostics.length} issue(s): ${outcome.diagnostics[0]}`
          : "";
      setIconRefreshResult(
        `${outcome.refreshed} refreshed · ${outcome.unchanged} unchanged${issues}`,
      );
    } catch (error) {
      setIconRefreshResult(
        error instanceof Error ? error.message : "Could not re-detect icons.",
      );
    } finally {
      setRefreshingIcons(false);
    }
  };

  const toggleGroup = (id: GroupId) => {
    if (activeCategory !== "all") {
      onCategoryChange("all");
      setExpandedGroups((prev) => ({ ...prev, [id]: true }));
      return;
    }
    setExpandedGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const showGroup = (id: GroupId) =>
    activeCategory === "all" || activeCategory === id;

  const capabilities = resolveSidebarCapabilities({
    sidebarMode,
    rowHostDisplay: preferences.rowHostDisplay,
    hostCount,
    showGroupTabs: preferences.showGroupTabs,
    showGroupHeaders: preferences.showGroupHeaders,
    worktreeGrouping: preferences.worktreeGrouping,
    rowShowChildThreads: preferences.rowShowChildThreads,
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Building Blocks
        </span>
        <div
          role="tablist"
          aria-label="Filter building blocks by zone"
          className="flex flex-wrap gap-1"
        >
          {CATEGORY_TABS.map((tab) => {
            const active = activeCategory === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onCategoryChange(tab.id)}
                className={cn(
                  "rounded-md border px-2 py-1 text-[11px] font-medium transition-colors",
                  active
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border/60 bg-muted/20 text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {showGroup("shell") ? (
        <CollapsibleBlockGroup
          title="Shell, Chrome & Navigation"
          countLabel="14 blocks"
          expanded={expandedGroups.shell}
          forcedOpen={activeCategory === "shell"}
          onToggle={() => toggleGroup("shell")}
        >
          <SegmentedChoice
            label="Layout mode"
            hint="Tree organizes by project/worktree; Workspaces surfaces checkout cards; Focus groups into status lanes."
            value={sidebarMode}
            options={[
              { value: "threads", label: "Tree" },
              { value: "workspaces", label: "Workspaces" },
              { value: "focus", label: "Focus" },
            ]}
            onChange={setSidebarMode}
          />
          <SegmentedChoice
            label="Header workspace tabs"
            hint="Top workspace tab strip in the main chat header (Auto shows only when pinned)."
            value={preferences.headerWorkspaceTabs}
            options={[
              { value: "auto", label: "Auto" },
              { value: "always", label: "Always" },
              { value: "off", label: "Off" },
            ]}
            onChange={(headerWorkspaceTabs) =>
              setAppearance({ headerWorkspaceTabs })
            }
          />
          <SettingsToggle
            label="Bottom mode bar"
            hint="Show Tree | Workspaces | Focus bar at the bottom of the sidebar (always switchable in View menu)."
            value={preferences.showModeSwitcher}
            onChange={(showModeSwitcher) => setAppearance({ showModeSwitcher })}
          />
          <SegmentedChoice
            label="Features cockpit"
            hint="Auto shows Features | Projects when ongoing Features exist; Always keeps empty-state creation accessible; Off folds into Projects."
            value={preferences.showFeaturesSurface}
            options={[
              { value: "auto", label: "Auto" },
              { value: "always", label: "Always" },
              { value: "off", label: "Off" },
            ]}
            onChange={(showFeaturesSurface) =>
              setAppearance({ showFeaturesSurface })
            }
          />
          <SettingsToggle
            label="Feature repo count pill"
            hint="Show attached repository count on Features cards."
            value={values.featureRowShowRepoCount}
            onChange={(featureRowShowRepoCount) =>
              setAppearance({ featureRowShowRepoCount })
            }
          />
          <SettingsToggle
            label="Feature new-thread button (+)"
            hint="Show quick-start thread action directly on Feature rows."
            value={values.featureRowShowNewThread}
            onChange={(featureRowShowNewThread) =>
              setAppearance({ featureRowShowNewThread })
            }
          />
          <SettingsToggle
            label="Feature Hub button"
            hint="Show quick link to open the Feature Hub detail modal."
            value={values.featureRowShowHub}
            onChange={(featureRowShowHub) =>
              setAppearance({ featureRowShowHub })
            }
          />
          <SettingsToggle
            label="Feature expand chevron"
            hint="Show collapse/expand caret beside Feature titles."
            value={values.featureRowShowDisclosure}
            onChange={(featureRowShowDisclosure) =>
              setAppearance({ featureRowShowDisclosure })
            }
          />
          <SettingsToggle
            label="Show Group tabs strip"
            hint="Display horizontal scope tabs (All, Core, Personal…) above the list."
            value={preferences.showGroupTabs}
            onChange={(showGroupTabs) => setAppearance({ showGroupTabs })}
          />
          <SettingsToggle
            label="Show Group manager button"
            hint={
              capabilities.groupManageButtonNote ??
              "Show the edit-groups gear icon inside the Group tabs bar."
            }
            value={preferences.showGroupManageButton}
            disabled={!capabilities.groupManageButtonApplicable}
            onChange={(showGroupManageButton) =>
              setAppearance({ showGroupManageButton })
            }
          />
          <SettingsToggle
            label="Show Bulk select button"
            hint="Display the multi-select toggle beside View options."
            value={preferences.showBulkSelectButton}
            onChange={(showBulkSelectButton) =>
              setAppearance({ showBulkSelectButton })
            }
          />
          <SettingsToggle
            label="Show Pinned section at top"
            hint={
              capabilities.showPinnedSectionNote ??
              "Lift pinned conversations into a cross-project section above the tree."
            }
            value={preferences.showPinnedSection}
            disabled={!capabilities.showPinnedSectionApplicable}
            onChange={(showPinnedSection) =>
              setAppearance({ showPinnedSection })
            }
          />
          <SettingsToggle
            label="Isolate Active section"
            hint={
              capabilities.showWorkingSectionNote ??
              "Collect live working and waiting rows into a top Active strip in Tree mode."
            }
            value={preferences.showWorkingSection}
            disabled={!capabilities.showWorkingSectionApplicable}
            onChange={(showWorkingSection) =>
              setAppearance({ showWorkingSection })
            }
          />
          <SettingsToggle
            label="Show Snoozed & Settled shelves"
            hint="Render collapsible Snoozed and Settled drawers at the bottom."
            value={preferences.showParkedShelves}
            onChange={(showParkedShelves) =>
              setAppearance({ showParkedShelves })
            }
          />
          <SettingsToggle
            label="Enable hover card previews"
            hint="Show rich popover details when hovering projects, worktrees, Features, or threads."
            value={preferences.enableHoverPreview}
            onChange={(enableHoverPreview) =>
              setAppearance({ enableHoverPreview })
            }
          />
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("headers") ? (
        <CollapsibleBlockGroup
          title="Groups, Projects & Workspaces"
          countLabel="11 blocks"
          expanded={expandedGroups.headers}
          forcedOpen={activeCategory === "headers"}
          onToggle={() => toggleGroup("headers")}
        >
          <SettingsToggle
            label="Show Group section headers"
            hint="Display horizontal headers for named project groups and machines."
            value={preferences.showGroupHeaders}
            onChange={(showGroupHeaders) => setAppearance({ showGroupHeaders })}
          />
          <SettingsToggle
            label="Group header icon"
            hint={
              capabilities.groupHeaderElementsNote ??
              "Render custom group or machine icons beside section headings."
            }
            value={preferences.groupShowIcon}
            disabled={!capabilities.groupHeaderElementsApplicable}
            onChange={(groupShowIcon) => setAppearance({ groupShowIcon })}
          />
          <SettingsToggle
            label="Group header counts"
            hint={
              capabilities.groupHeaderElementsNote ??
              "Show project and live-thread counts on group headers."
            }
            value={preferences.groupShowRollup}
            disabled={!capabilities.groupHeaderElementsApplicable}
            onChange={(groupShowRollup) => setAppearance({ groupShowRollup })}
          />
          <SegmentedChoice
            label="Project badge style"
            hint="How project identity icons appear next to project headers."
            value={preferences.projectBadgeDisplay}
            options={[
              { value: "icon", label: "Icon" },
              { value: "swatch", label: "Swatch" },
              { value: "dot", label: "Dot" },
              { value: "off", label: "Off" },
            ]}
            onChange={(projectBadgeDisplay) =>
              setAppearance({ projectBadgeDisplay })
            }
          />
          <SettingsToggle
            label="Project running & summary rollup"
            hint="Show active status counts and summary badges on project headers."
            value={preferences.projectShowRollup}
            onChange={(projectShowRollup) =>
              setAppearance({ projectShowRollup })
            }
          />
          <SettingsToggle
            label="Project hover actions"
            hint="Show quick + thread and worktree action buttons on project headers."
            value={preferences.projectShowQuickActions}
            onChange={(projectShowQuickActions) =>
              setAppearance({ projectShowQuickActions })
            }
          />
          <SegmentedChoice
            label="Worktree hierarchy"
            hint={
              capabilities.worktreeGroupingNote ??
              "Group worktrees into subheaders or flatten them directly onto rows."
            }
            value={preferences.worktreeGrouping}
            disabled={!capabilities.worktreeGroupingApplicable}
            options={[
              { value: "multi-only", label: "Multi-only" },
              { value: "always", label: "Always" },
              { value: "flat", label: "Flatten" },
            ]}
            onChange={(worktreeGrouping) => setAppearance({ worktreeGrouping })}
          />
          <SettingsToggle
            label="Show inactive / idle worktrees"
            hint="Include worktrees without active threads inside expanded projects."
            value={preferences.showInactiveWorktrees}
            onChange={(showInactiveWorktrees) =>
              setAppearance({ showInactiveWorktrees })
            }
          />
          <SettingsToggle
            label="Show In-Feature cross-links"
            hint="Display linked Features on repositories and worktrees."
            value={preferences.showFeatureLinkRow}
            onChange={(showFeatureLinkRow) =>
              setAppearance({ showFeatureLinkRow })
            }
          />
          <SettingsToggle
            label="Workspace thread counts"
            hint="Show conversation count badges inside workspace and worktree headers."
            value={preferences.workspaceShowThreadCount}
            onChange={(workspaceShowThreadCount) =>
              setAppearance({ workspaceShowThreadCount })
            }
          />
          <SettingsToggle
            label="Workspace quick actions"
            hint="Show + / archive / delete hover buttons on workspace headers."
            value={preferences.workspaceShowQuickActions}
            onChange={(workspaceShowQuickActions) =>
              setAppearance({ workspaceShowQuickActions })
            }
          />
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("rows") ? (
        <CollapsibleBlockGroup
          title="Thread Rows & Subthreads"
          countLabel="18 blocks"
          expanded={expandedGroups.rows}
          forcedOpen={activeCategory === "rows"}
          onToggle={() => toggleGroup("rows")}
        >
          <SegmentedChoice
            label="Row layout"
            hint="Compact keeps rows on 1 line; Detailed adds a second line for branch, machine, and workspace pills."
            value={preferences.rowDensity}
            options={[
              { value: "compact", label: "Compact" },
              { value: "detailed", label: "Detailed" },
            ]}
            onChange={(rowDensity) => setAppearance({ rowDensity })}
          />
          <SegmentedChoice
            label="Status indicator"
            hint="Show running/attention state as a colored dot, an icon, or hide completely for Ultra Zen."
            value={preferences.statusDisplay}
            options={[
              { value: "dot", label: "Color dot" },
              { value: "icon", label: "Icon" },
              { value: "off", label: "Off" },
            ]}
            onChange={(statusDisplay) => setAppearance({ statusDisplay })}
          />
          <SegmentedChoice
            label="Trailing status text"
            hint="Avoid duplicating left dots: Smart shows time on Unread/blocked rows and compact timers on active runs."
            value={preferences.rowStatusLabel}
            options={[
              { value: "smart", label: "Smart" },
              { value: "always", label: "Always" },
              { value: "off", label: "Time only" },
            ]}
            onChange={(rowStatusLabel) => setAppearance({ rowStatusLabel })}
          />
          <SegmentedChoice
            label="Machine badge"
            hint={
              capabilities.remoteHostNote ??
              "Show a laptop, desktop, or cloud indicator when work lives on another machine or always."
            }
            value={preferences.rowHostDisplay}
            options={[
              { value: "off", label: "Off" },
              { value: "remote-only", label: "Remote" },
              { value: "always", label: "Always" },
            ]}
            onChange={(rowHostDisplay) => setAppearance({ rowHostDisplay })}
          />
          <SettingsToggle
            label="Show branch / worktree"
            hint="Display worktree or branch chip on thread rows."
            value={preferences.rowShowBranch}
            onChange={(rowShowBranch) => setAppearance({ rowShowBranch })}
          />
          <SegmentedChoice
            label="Worktree label format"
            hint="How worktree aliases and branch names appear across workspace and detail rows."
            value={preferences.worktreeLabel}
            disabled={!preferences.rowShowBranch && sidebarMode === "focus"}
            options={[
              { value: "alias-over-branch", label: "Alias first" },
              { value: "alias-and-branch", label: "Both" },
              { value: "branch-only", label: "Branch only" },
            ]}
            onChange={(worktreeLabel) => setAppearance({ worktreeLabel })}
          />
          <SettingsToggle
            label="Show uncommitted diffs (+A -D)"
            hint="Surface added and deleted line counts on workspace and thread rows."
            value={preferences.rowShowDiffCounts}
            onChange={(rowShowDiffCounts) =>
              setAppearance({ rowShowDiffCounts })
            }
          />
          <SettingsToggle
            label="Hide repeated branch & diffs inside worktrees"
            hint={
              capabilities.dedupeWorktreeRowsNote ??
              "Avoid repeating the parent worktree's branch name and diff counts on every nested thread row."
            }
            value={preferences.dedupeWorktreeRows}
            disabled={!capabilities.dedupeWorktreeRowsApplicable}
            onChange={(dedupeWorktreeRows) =>
              setAppearance({ dedupeWorktreeRows })
            }
          />
          <SettingsToggle
            label="Show pull request badge"
            hint="Display linked PR numbers and merge/CI readiness state on rows."
            value={preferences.rowShowPullRequest}
            onChange={(rowShowPullRequest) =>
              setAppearance({ rowShowPullRequest })
            }
          />
          <SettingsToggle
            label="Show agent provider tag"
            hint="Display model/provider indicator (e.g. Claude / Codex) on thread rows."
            value={preferences.rowShowProvider}
            onChange={(rowShowProvider) => setAppearance({ rowShowProvider })}
          />
          <SettingsToggle
            label="Show subagent activity badge"
            hint="Surface running or recent background subagent counts (+N)."
            value={preferences.rowShowSubagents}
            onChange={(rowShowSubagents) => setAppearance({ rowShowSubagents })}
          />
          <SettingsToggle
            label="Show pinned star / pin badge"
            hint="Render the pin marker directly on pinned rows."
            value={preferences.rowShowPinBadge}
            onChange={(rowShowPinBadge) => setAppearance({ rowShowPinBadge })}
          />
          <SettingsToggle
            label="Show conflict / stuck indicator"
            hint="Surface warning marks when a workspace conflict or stalled run occurs."
            value={preferences.rowShowConflictBadge}
            onChange={(rowShowConflictBadge) =>
              setAppearance({ rowShowConflictBadge })
            }
          />
          <SettingsToggle
            label="Show relative time / live timer"
            hint="Display active duration badges and last-updated timestamps."
            value={preferences.rowShowTime}
            onChange={(rowShowTime) => setAppearance({ rowShowTime })}
          />
          <SettingsToggle
            label="Show project pill in cross-project lists"
            hint={
              capabilities.projectBadgeNote ??
              "Identify which project owns each row inside Pinned, Active, and Focus lanes."
            }
            value={preferences.rowShowProjectBadge}
            disabled={!capabilities.projectBadgeApplicable}
            onChange={(rowShowProjectBadge) =>
              setAppearance({ rowShowProjectBadge })
            }
          />
          <SettingsToggle
            label="Show quick actions"
            hint="Show pin, snooze, and settle action buttons on thread rows."
            value={preferences.showQuickActions}
            onChange={(showQuickActions) => setAppearance({ showQuickActions })}
          />
          <SegmentedChoice
            label="Child threads display"
            hint="Render spawned child threads as an indented tree, a compact count chip, or hide completely."
            value={preferences.rowShowChildThreads}
            options={[
              { value: "tree", label: "Tree" },
              { value: "chip-only", label: "Chip only" },
              { value: "off", label: "Off" },
            ]}
            onChange={(rowShowChildThreads) =>
              setAppearance({ rowShowChildThreads })
            }
          />
          <SegmentedChoice
            label="Default subthread expansion"
            hint={
              capabilities.defaultChildExpansionNote ??
              "Initial expansion state when child threads are shown as a tree."
            }
            value={values.defaultChildExpansion}
            disabled={!capabilities.defaultChildExpansionApplicable}
            options={[
              { value: "expanded", label: "Expanded" },
              { value: "collapsed", label: "Collapsed" },
            ]}
            onChange={(defaultChildExpansion) =>
              setAppearance({ defaultChildExpansion })
            }
          />
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("defaults") ? (
        <CollapsibleBlockGroup
          title="Pagination, Discovery & Title Bar"
          countLabel="7 settings"
          expanded={expandedGroups.defaults}
          forcedOpen={activeCategory === "defaults"}
          onToggle={() => toggleGroup("defaults")}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <SettingsRowLabel
              htmlFor="harbor-page-size-input"
              label="Threads per page"
              hint={`Number of root threads shown per group (${MIN_PAGE_SIZE}–${MAX_PAGE_SIZE}).`}
            />
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-7 font-mono text-xs"
                aria-label="Decrease threads per page"
                disabled={preferences.pageSize <= MIN_PAGE_SIZE}
                onClick={() =>
                  commitPageSize(String(preferences.pageSize - 1))
                }
              >
                -
              </Button>
              <Input
                id="harbor-page-size-input"
                type="number"
                inputMode="numeric"
                min={MIN_PAGE_SIZE}
                max={MAX_PAGE_SIZE}
                value={pageSizeDraft}
                onChange={(event) => setPageSizeDraft(event.target.value)}
                onBlur={(event) => commitPageSize(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    commitPageSize(event.currentTarget.value);
                  }
                }}
                className="h-7 w-16 text-center font-mono text-xs"
              />
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-7"
                aria-label="Increase threads per page"
                disabled={preferences.pageSize >= MAX_PAGE_SIZE}
                onClick={() =>
                  commitPageSize(String(preferences.pageSize + 1))
                }
              >
                <Icon name="Plus" className="size-3.5" aria-hidden />
              </Button>
            </div>
          </div>
          <SettingsToggle
            label="Automatic project icons"
            hint="Generate monogram color badges when a project has no custom icon."
            value={preferences.autoProjectIcons}
            onChange={(autoProjectIcons) => setAppearance({ autoProjectIcons })}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <SettingsRowLabel
              label="Re-detect project icons"
              hint="Re-read icon files across checkouts immediately."
            />
            <div className="flex flex-col items-end gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={refreshingIcons}
                onClick={() => void refreshProjectIcons()}
              >
                {refreshingIcons ? "Checking…" : "Re-detect"}
              </Button>
              {iconRefreshResult !== null ? (
                <span className="text-2xs text-muted-foreground">
                  {iconRefreshResult}
                </span>
              ) : null}
            </div>
          </div>
          <SettingsToggle
            label="Group threads by repository"
            hint="Organize worktrees under shared Git repository sections."
            value={preferences.groupByRepository}
            onChange={(groupByRepository) =>
              setAppearance({ groupByRepository })
            }
          />
          <SettingsToggle
            label="Show unregistered worktrees"
            hint="Surface Git worktrees found on disk even before Harbor creates an environment."
            value={preferences.showUnregisteredWorktrees}
            onChange={(showUnregisteredWorktrees) =>
              setAppearance({ showUnregisteredWorktrees })
            }
          />
          <SegmentedChoice
            label="Workspace ownership"
            hint="Match worktrees by disk path or only workspaces explicitly claimed by bb."
            value={preferences.workspaceOwnership}
            options={[
              { value: "filesystem", label: "Filesystem" },
              { value: "claimed", label: "Claimed only" },
            ]}
            onChange={(workspaceOwnership) =>
              setAppearance({ workspaceOwnership })
            }
          />
          <SettingsToggle
            label="Show attention strip in title bar"
            hint="Display compact waiting or unread thread chips in the top app bar."
            value={preferences.showTitleAttention}
            onChange={(showTitleAttention) =>
              setAppearance({ showTitleAttention })
            }
          />
        </CollapsibleBlockGroup>
      ) : null}
    </div>
  );
}
