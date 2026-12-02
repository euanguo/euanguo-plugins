import { useMemo, useState } from "react";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import {
  BlockToggleGrid,
  CATEGORY_TABS,
  type ChipBlockItem,
  CollapsibleBlockGroup,
  type GroupId,
  SegmentedChoice,
  SidebarDefaultsGroup,
} from "@/components/settings/sidebar-block-controls";
import type { PreviewBlockCategory } from "@/components/settings/sidebar-preview-elements";
import type { SettingsSetter } from "@/components/ui/settings-row";
import type { AppearanceValues } from "@/lib/domain/appearance";
import type { SidebarMode } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  SIDEBAR_PRESETS,
  diffPresetBlocks,
  extractPresetBlocksFromPreferences,
  resolveSidebarCapabilities,
} from "@/lib/domain/sidebar-presets";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";
import { cn } from "@/lib/ui/utils";

/**
 * 3-layer Studio building-block composer:
 * 1. Search & Changed-only filter + zone category pills
 * 2. Prominent 7-card `Essentials` layer
 * 3. Compact 2-column chip matrices with explicit dependency quick-fixes
 */
export function SidebarBlockSections({
  values,
  preferences,
  sidebarMode,
  hostCount,
  activeCategory,
  lastAppliedPresetId = null,
  userPresets = [],
  onCategoryChange,
  setSidebarMode,
  setAppearance,
}: {
  readonly values: AppearanceValues;
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly hostCount: number;
  readonly activeCategory: PreviewBlockCategory;
  readonly lastAppliedPresetId?: string | null;
  readonly userPresets?: readonly UserSidebarPreset[];
  readonly onCategoryChange: (category: PreviewBlockCategory) => void;
  readonly setSidebarMode: (mode: SidebarMode) => void;
  readonly setAppearance: SettingsSetter;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<
    Record<GroupId, boolean>
  >({
    essentials: true,
    shell: false,
    headers: false,
    rows: false,
    defaults: false,
  });

  const capabilities = resolveSidebarCapabilities({
    sidebarMode,
    rowHostDisplay: preferences.rowHostDisplay,
    hostCount,
    showGroupTabs: preferences.showGroupTabs,
    showGroupHeaders: preferences.showGroupHeaders,
    worktreeGrouping: preferences.worktreeGrouping,
    rowShowChildThreads: preferences.rowShowChildThreads,
  });

  const baselineBlocks = useMemo(() => {
    const userMatch = lastAppliedPresetId
      ? userPresets.find((p) => p.id === lastAppliedPresetId)
      : undefined;
    if (userMatch) return userMatch.snapshot.blocks;
    const builtinMatch = lastAppliedPresetId
      ? SIDEBAR_PRESETS.find((p) => p.id === lastAppliedPresetId)
      : undefined;
    return builtinMatch?.appearance ?? SIDEBAR_PRESETS[0]?.appearance ?? null;
  }, [lastAppliedPresetId, userPresets]);

  const changedKeys = useMemo(() => {
    if (!baselineBlocks) return new Set<string>();
    const current = extractPresetBlocksFromPreferences(preferences);
    return new Set<string>(
      diffPresetBlocks(current, baselineBlocks).map((d) => d.key),
    );
  }, [baselineBlocks, preferences]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const matchesFilter = (key: string, label: string, hint = ""): boolean => {
    if (changedOnly && !changedKeys.has(key)) return false;
    if (normalizedSearch.length === 0) return true;
    return (
      label.toLowerCase().includes(normalizedSearch) ||
      hint.toLowerCase().includes(normalizedSearch) ||
      key.toLowerCase().includes(normalizedSearch)
    );
  };

  const toggleGroup = (id: GroupId) => {
    if (activeCategory !== "all") {
      onCategoryChange("all");
      setExpandedGroups((prev) => ({ ...prev, [id]: true }));
      return;
    }
    setExpandedGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const filteringAll = normalizedSearch.length > 0 || changedOnly;
  const showGroup = (id: GroupId) =>
    filteringAll || activeCategory === "all" || activeCategory === id;

  const shellChipItems: ChipBlockItem[] = (
    [
      {
        id: "showModeSwitcher",
        label: "Bottom mode bar",
        hint: "Show Tree | Workspaces | Focus bar at bottom",
        checked: preferences.showModeSwitcher,
        onToggle: () =>
          setAppearance({ showModeSwitcher: !preferences.showModeSwitcher }),
      },
      {
        id: "showGroupTabs",
        label: "Group tabs strip",
        hint: "Horizontal All / Core / Personal tabs",
        checked: preferences.showGroupTabs,
        onToggle: () =>
          setAppearance({ showGroupTabs: !preferences.showGroupTabs }),
      },
      {
        id: "showGroupManageButton",
        label: "Group manager button",
        hint: capabilities.groupManageButtonNote ?? "Gear button next to Group tabs",
        checked: preferences.showGroupManageButton,
        disabled: !capabilities.groupManageButtonApplicable,
        quickFixLabel: "Enable Group tabs",
        onQuickFix: () => setAppearance({ showGroupTabs: true }),
        onToggle: () =>
          setAppearance({
            showGroupManageButton: !preferences.showGroupManageButton,
          }),
      },
      {
        id: "showBulkSelectButton",
        label: "Bulk select button",
        hint: "Multi-select thread toggle beside View options",
        checked: preferences.showBulkSelectButton,
        onToggle: () =>
          setAppearance({
            showBulkSelectButton: !preferences.showBulkSelectButton,
          }),
      },
      {
        id: "showPinnedSection",
        label: "Pinned section at top",
        hint:
          capabilities.showPinnedSectionNote ??
          "Lift pinned chats into top cross-project strip",
        checked: preferences.showPinnedSection,
        disabled: !capabilities.showPinnedSectionApplicable,
        quickFixLabel: "Switch to Tree",
        onQuickFix: () => setSidebarMode("threads"),
        onToggle: () =>
          setAppearance({ showPinnedSection: !preferences.showPinnedSection }),
      },
      {
        id: "showWorkingSection",
        label: "Isolate Active section",
        hint:
          capabilities.showWorkingSectionNote ??
          "Pin working & blocked chats into top Active strip",
        checked: preferences.showWorkingSection,
        disabled: !capabilities.showWorkingSectionApplicable,
        quickFixLabel: "Switch to Tree",
        onQuickFix: () => setSidebarMode("threads"),
        onToggle: () =>
          setAppearance({ showWorkingSection: !preferences.showWorkingSection }),
      },
      {
        id: "showParkedShelves",
        label: "Snoozed & Settled shelves",
        hint: "Collapsible drawers at the bottom of sidebar",
        checked: preferences.showParkedShelves,
        onToggle: () =>
          setAppearance({ showParkedShelves: !preferences.showParkedShelves }),
      },
      {
        id: "enableHoverPreview",
        label: "Hover card previews",
        hint: "Rich details popover on projects & threads",
        checked: preferences.enableHoverPreview,
        onToggle: () =>
          setAppearance({ enableHoverPreview: !preferences.enableHoverPreview }),
      },
      {
        id: "featureRowShowRepoCount",
        label: "Feature repo count",
        hint: "Repo count pill on Feature rows",
        checked: values.featureRowShowRepoCount,
        onToggle: () =>
          setAppearance({
            featureRowShowRepoCount: !values.featureRowShowRepoCount,
          }),
      },
      {
        id: "featureRowShowNewThread",
        label: "Feature + button",
        hint: "Inline new-conversation button on Feature rows",
        checked: values.featureRowShowNewThread,
        onToggle: () =>
          setAppearance({
            featureRowShowNewThread: !values.featureRowShowNewThread,
          }),
      },
      {
        id: "featureRowShowHub",
        label: "Feature Hub button",
        hint: "Inline link to Feature Hub modal",
        checked: values.featureRowShowHub,
        onToggle: () =>
          setAppearance({ featureRowShowHub: !values.featureRowShowHub }),
      },
      {
        id: "featureRowShowDisclosure",
        label: "Feature expand chevron",
        hint: "Collapse/expand arrow on Feature rows",
        checked: values.featureRowShowDisclosure,
        onToggle: () =>
          setAppearance({
            featureRowShowDisclosure: !values.featureRowShowDisclosure,
          }),
      },
    ] satisfies ChipBlockItem[]
  )
    .map((item) => ({ ...item, changed: changedKeys.has(item.id) }))
    .filter((item) => matchesFilter(item.id, item.label, item.hint));

  const headerChipItems: ChipBlockItem[] = (
    [
      {
        id: "showGroupHeaders",
        label: "Group section headers",
        hint: "Horizontal headings for groups and machines",
        checked: preferences.showGroupHeaders,
        onToggle: () =>
          setAppearance({ showGroupHeaders: !preferences.showGroupHeaders }),
      },
      {
        id: "groupShowIcon",
        label: "Group header icon",
        hint: capabilities.groupHeaderElementsNote ?? "Group/machine icon",
        checked: preferences.groupShowIcon,
        disabled: !capabilities.groupHeaderElementsApplicable,
        quickFixLabel: capabilities.groupHeaderElementsApplicable ? undefined : "Enable headers",
        onQuickFix: () =>
          sidebarMode === "focus"
            ? setSidebarMode("threads")
            : setAppearance({ showGroupHeaders: true }),
        onToggle: () =>
          setAppearance({ groupShowIcon: !preferences.groupShowIcon }),
      },
      {
        id: "groupShowRollup",
        label: "Group header counts",
        hint: capabilities.groupHeaderElementsNote ?? "Active & repo counts",
        checked: preferences.groupShowRollup,
        disabled: !capabilities.groupHeaderElementsApplicable,
        onToggle: () =>
          setAppearance({ groupShowRollup: !preferences.groupShowRollup }),
      },
      {
        id: "projectShowRollup",
        label: "Project summary rollup",
        hint: "Live status badges on project headers",
        checked: preferences.projectShowRollup,
        onToggle: () =>
          setAppearance({ projectShowRollup: !preferences.projectShowRollup }),
      },
      {
        id: "projectShowQuickActions",
        label: "Project hover actions",
        hint: "Inline +, menu & collapse buttons",
        checked: preferences.projectShowQuickActions,
        onToggle: () =>
          setAppearance({
            projectShowQuickActions: !preferences.projectShowQuickActions,
          }),
      },
      {
        id: "showInactiveWorktrees",
        label: "Idle worktrees drawer",
        hint: "Folded inactive worktrees under projects",
        checked: preferences.showInactiveWorktrees,
        onToggle: () =>
          setAppearance({
            showInactiveWorktrees: !preferences.showInactiveWorktrees,
          }),
      },
      {
        id: "showFeatureLinkRow",
        label: "In-Feature cross-links",
        hint: "Show which Feature owns a worktree",
        checked: preferences.showFeatureLinkRow,
        onToggle: () =>
          setAppearance({
            showFeatureLinkRow: !preferences.showFeatureLinkRow,
          }),
      },
      {
        id: "workspaceShowThreadCount",
        label: "Workspace thread count",
        hint: "Conversation count pill on workspaces",
        checked: preferences.workspaceShowThreadCount,
        onToggle: () =>
          setAppearance({
            workspaceShowThreadCount: !preferences.workspaceShowThreadCount,
          }),
      },
      {
        id: "workspaceShowQuickActions",
        label: "Workspace hover actions",
        hint: "Inline + / archive / delete buttons",
        checked: preferences.workspaceShowQuickActions,
        onToggle: () =>
          setAppearance({
            workspaceShowQuickActions: !preferences.workspaceShowQuickActions,
          }),
      },
    ] satisfies ChipBlockItem[]
  )
    .map((item) => ({ ...item, changed: changedKeys.has(item.id) }))
    .filter((item) => matchesFilter(item.id, item.label, item.hint));

  const rowChipItems: ChipBlockItem[] = (
    [
      {
        id: "rowShowBranch",
        label: "Branch / worktree pill",
        hint: "Git branch or worktree alias chip",
        checked: preferences.rowShowBranch,
        onToggle: () =>
          setAppearance({ rowShowBranch: !preferences.rowShowBranch }),
      },
      {
        id: "rowShowDiffCounts",
        label: "Diff counts (+A -D)",
        hint: "Uncommitted added & deleted line counters",
        checked: preferences.rowShowDiffCounts,
        onToggle: () =>
          setAppearance({ rowShowDiffCounts: !preferences.rowShowDiffCounts }),
      },
      {
        id: "dedupeWorktreeRows",
        label: "Dedupe inside worktrees",
        hint:
          capabilities.dedupeWorktreeRowsNote ??
          "Hide repeated branch & diff inside worktree sections",
        checked: preferences.dedupeWorktreeRows,
        disabled: !capabilities.dedupeWorktreeRowsApplicable,
        quickFixLabel: "Group worktrees",
        onQuickFix: () => {
          if (sidebarMode !== "threads") setSidebarMode("threads");
          setAppearance({ worktreeGrouping: "always" });
        },
        onToggle: () =>
          setAppearance({
            dedupeWorktreeRows: !preferences.dedupeWorktreeRows,
          }),
      },
      {
        id: "rowShowPullRequest",
        label: "Pull request badge",
        hint: "PR number & CI merge readiness chip",
        checked: preferences.rowShowPullRequest,
        onToggle: () =>
          setAppearance({ rowShowPullRequest: !preferences.rowShowPullRequest }),
      },
      {
        id: "rowShowProvider",
        label: "Agent provider tag",
        hint: "Claude / Codex / Gemini icon",
        checked: preferences.rowShowProvider,
        onToggle: () =>
          setAppearance({ rowShowProvider: !preferences.rowShowProvider }),
      },
      {
        id: "rowShowSubagents",
        label: "Subagent counter (+N)",
        hint: "Background subagent activity counter",
        checked: preferences.rowShowSubagents,
        onToggle: () =>
          setAppearance({ rowShowSubagents: !preferences.rowShowSubagents }),
      },
      {
        id: "rowShowPinBadge",
        label: "Pin badge",
        hint: "Pin icon marker on pinned rows",
        checked: preferences.rowShowPinBadge,
        onToggle: () =>
          setAppearance({ rowShowPinBadge: !preferences.rowShowPinBadge }),
      },
      {
        id: "rowShowConflictBadge",
        label: "Conflict / stuck marker",
        hint: "Warning badge on shared checkout conflict",
        checked: preferences.rowShowConflictBadge,
        onToggle: () =>
          setAppearance({
            rowShowConflictBadge: !preferences.rowShowConflictBadge,
          }),
      },
      {
        id: "rowShowTime",
        label: "Timestamp / duration",
        hint: "Relative update time and active timers",
        checked: preferences.rowShowTime,
        onToggle: () => setAppearance({ rowShowTime: !preferences.rowShowTime }),
      },
      {
        id: "rowShowProjectBadge",
        label: "Cross-project pill",
        hint:
          capabilities.projectBadgeNote ??
          "Project badge inside Focus, Pinned & Active",
        checked: preferences.rowShowProjectBadge,
        disabled: !capabilities.projectBadgeApplicable,
        quickFixLabel: "Switch to Focus",
        onQuickFix: () => setSidebarMode("focus"),
        onToggle: () =>
          setAppearance({
            rowShowProjectBadge: !preferences.rowShowProjectBadge,
          }),
      },
      {
        id: "showQuickActions",
        label: "Row hover actions",
        hint: "Pin, snooze & settle hover icons",
        checked: preferences.showQuickActions,
        onToggle: () =>
          setAppearance({ showQuickActions: !preferences.showQuickActions }),
      },
    ] satisfies ChipBlockItem[]
  )
    .map((item) => ({ ...item, changed: changedKeys.has(item.id) }))
    .filter((item) => matchesFilter(item.id, item.label, item.hint));

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Building Blocks
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {changedKeys.size > 0 ? (
              <button
                type="button"
                aria-pressed={changedOnly}
                onClick={() => setChangedOnly((prev) => !prev)}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
                  changedOnly
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border/70 bg-muted/20 text-muted-foreground hover:text-foreground",
                )}
              >
                <span className="size-1.5 rounded-full bg-primary" />
                <span>Changed only ({changedKeys.size})</span>
              </button>
            ) : null}
            <div className="relative min-w-[180px]">
              <Input
                type="search"
                value={searchQuery}
                placeholder="Search blocks…"
                aria-label="Search building blocks"
                onChange={(event) => setSearchQuery(event.target.value)}
                className="h-8 pr-7 text-xs"
              />
              {searchQuery ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <Icon name="X" className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Filter building blocks by zone"
          className="flex flex-wrap gap-1.5"
        >
          {CATEGORY_TABS.map((tab) => {
            const active = activeCategory === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setChangedOnly(false);
                  onCategoryChange(tab.id);
                }}
                className={cn(
                  "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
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

      {showGroup("essentials") ? (
        <CollapsibleBlockGroup
          title="Essentials — Core Shape & Readability"
          countLabel="7 core blocks"
          expanded={expandedGroups.essentials}
          forcedOpen={activeCategory === "essentials" || filteringAll}
          onToggle={() => toggleGroup("essentials")}
        >
          <SegmentedChoice
            label="Layout mode"
            hint="Tree organizes by project & worktree; Workspaces lifts folder cards; Focus triages across projects."
            value={sidebarMode}
            options={[
              { value: "threads", label: "Tree" },
              { value: "workspaces", label: "Workspaces" },
              { value: "focus", label: "Focus" },
            ]}
            onChange={setSidebarMode}
          />
          {matchesFilter("rowDensity", "Row layout Compact Detailed") ? (
            <SegmentedChoice
              label="Row layout"
              hint="Compact keeps chats on 1 line; Detailed adds line 2 for branch, host, diffs & PR."
              value={preferences.rowDensity}
              changed={changedKeys.has("rowDensity")}
              options={[
                { value: "compact", label: "Compact" },
                { value: "detailed", label: "Detailed" },
              ]}
              onChange={(rowDensity) => setAppearance({ rowDensity })}
            />
          ) : null}
          {matchesFilter(
            "sidebarTextSize",
            "Sidebar text size Compact Default Large reading scale",
          ) ? (
            <SegmentedChoice
              label="Sidebar text size"
              hint="Adjust reading scale across rows, headers, timestamps, and branch pills without changing app zoom."
              value={preferences.sidebarTextSize}
              changed={changedKeys.has("sidebarTextSize")}
              options={[
                { value: "compact", label: "Compact" },
                { value: "default", label: "Default" },
                { value: "large", label: "Large" },
              ]}
              onChange={(sidebarTextSize) => setAppearance({ sidebarTextSize })}
            />
          ) : null}
          {matchesFilter(
            "statusDisplay",
            "Status indicator color dot icon hidden",
          ) ? (
            <SegmentedChoice
              label="Status indicator"
              hint="Show running or waiting state on the left edge as a colored dot, semantic icon, or hide completely."
              value={preferences.statusDisplay}
              changed={changedKeys.has("statusDisplay")}
              options={[
                { value: "dot", label: "Color dot" },
                { value: "icon", label: "Icon" },
                { value: "off", label: "Off" },
              ]}
              onChange={(statusDisplay) => setAppearance({ statusDisplay })}
            />
          ) : null}
          {matchesFilter(
            "rowStatusLabel",
            "Trailing status text smart always time only unread",
          ) ? (
            <SegmentedChoice
              label="Trailing status text"
              hint="Smart avoids repeating left dots: Unread shows relative time and live runs show compact timers."
              value={preferences.rowStatusLabel}
              changed={changedKeys.has("rowStatusLabel")}
              options={[
                { value: "smart", label: "Smart" },
                { value: "always", label: "Always" },
                { value: "off", label: "Time only" },
              ]}
              onChange={(rowStatusLabel) => setAppearance({ rowStatusLabel })}
            />
          ) : null}
          {matchesFilter(
            "worktreeGrouping",
            "Worktree hierarchy multi only always flatten",
          ) ? (
            <SegmentedChoice
              label="Worktree hierarchy"
              hint={
                capabilities.worktreeGroupingNote ??
                "Group worktrees under collapsible subheaders or flatten directly into thread rows."
              }
              value={preferences.worktreeGrouping}
              disabled={!capabilities.worktreeGroupingApplicable}
              changed={changedKeys.has("worktreeGrouping")}
              quickFixLabel={
                capabilities.worktreeGroupingApplicable
                  ? undefined
                  : "Switch to Tree"
              }
              onQuickFix={() => setSidebarMode("threads")}
              options={[
                { value: "multi-only", label: "Multi-only" },
                { value: "always", label: "Always" },
                { value: "flat", label: "Flatten" },
              ]}
              onChange={(worktreeGrouping) => setAppearance({ worktreeGrouping })}
            />
          ) : null}
          {matchesFilter(
            "showFeaturesSurface",
            "Features cockpit auto always off switch",
          ) ? (
            <SegmentedChoice
              label="Features cockpit"
              hint="Auto shows Features | Projects when ongoing Features exist; Always keeps empty-state creation accessible; Off folds into Projects."
              value={preferences.showFeaturesSurface}
              changed={changedKeys.has("showFeaturesSurface")}
              options={[
                { value: "auto", label: "Auto" },
                { value: "always", label: "Always" },
                { value: "off", label: "Off" },
              ]}
              onChange={(showFeaturesSurface) =>
                setAppearance({ showFeaturesSurface })
              }
            />
          ) : null}
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("shell") ? (
        <CollapsibleBlockGroup
          title="Shell, Navigation & Feature Row"
          countLabel="13 blocks"
          expanded={expandedGroups.shell}
          forcedOpen={activeCategory === "shell" || filteringAll}
          onToggle={() => toggleGroup("shell")}
        >
          {matchesFilter(
            "headerWorkspaceTabs",
            "Header workspace tabs auto always off",
          ) ? (
            <SegmentedChoice
              label="Header workspace tabs"
              hint="Top workspace tab strip in the main chat header (Auto shows only when pinned)."
              value={preferences.headerWorkspaceTabs}
              changed={changedKeys.has("headerWorkspaceTabs")}
              options={[
                { value: "auto", label: "Auto" },
                { value: "always", label: "Always" },
                { value: "off", label: "Off" },
              ]}
              onChange={(headerWorkspaceTabs) =>
                setAppearance({ headerWorkspaceTabs })
              }
            />
          ) : null}
          <BlockToggleGrid items={shellChipItems} />
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("headers") ? (
        <CollapsibleBlockGroup
          title="Groups, Projects & Workspaces"
          countLabel="10 blocks"
          expanded={expandedGroups.headers}
          forcedOpen={activeCategory === "headers" || filteringAll}
          onToggle={() => toggleGroup("headers")}
        >
          {matchesFilter(
            "projectBadgeDisplay",
            "Project badge style icon swatch dot off",
          ) ? (
            <SegmentedChoice
              label="Project badge style"
              hint="How project identity icons appear next to project headers."
              value={preferences.projectBadgeDisplay}
              changed={changedKeys.has("projectBadgeDisplay")}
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
          ) : null}
          <BlockToggleGrid items={headerChipItems} />
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("rows") ? (
        <CollapsibleBlockGroup
          title="Row Elements & Subthreads"
          countLabel="15 blocks"
          expanded={expandedGroups.rows}
          forcedOpen={activeCategory === "rows" || filteringAll}
          onToggle={() => toggleGroup("rows")}
        >
          {matchesFilter(
            "rowHostDisplay",
            "Machine badge device host remote always off",
          ) ? (
            <SegmentedChoice
              label="Machine badge"
              hint={
                capabilities.remoteHostNote ??
                "Show a laptop, desktop, or cloud indicator when work lives on another machine or always."
              }
              value={preferences.rowHostDisplay}
              changed={changedKeys.has("rowHostDisplay")}
              options={[
                { value: "off", label: "Off" },
                { value: "remote-only", label: "Remote" },
                { value: "always", label: "Always" },
              ]}
              onChange={(rowHostDisplay) => setAppearance({ rowHostDisplay })}
            />
          ) : null}
          {matchesFilter(
            "worktreeLabel",
            "Worktree label format alias branch",
          ) ? (
            <SegmentedChoice
              label="Worktree label format"
              hint="How worktree aliases and branch names appear across workspace and detail rows."
              value={preferences.worktreeLabel}
              disabled={!preferences.rowShowBranch && sidebarMode === "focus"}
              changed={changedKeys.has("worktreeLabel")}
              quickFixLabel="Show branches"
              onQuickFix={() => setAppearance({ rowShowBranch: true })}
              options={[
                { value: "alias-over-branch", label: "Alias first" },
                { value: "alias-and-branch", label: "Both" },
                { value: "branch-only", label: "Branch only" },
              ]}
              onChange={(worktreeLabel) => setAppearance({ worktreeLabel })}
            />
          ) : null}
          {matchesFilter(
            "rowShowChildThreads",
            "Child threads display subthreads tree chip off",
          ) ? (
            <SegmentedChoice
              label="Child threads display"
              hint="Render spawned child threads as an indented tree, a compact count chip, or hide completely."
              value={preferences.rowShowChildThreads}
              changed={changedKeys.has("rowShowChildThreads")}
              options={[
                { value: "tree", label: "Tree" },
                { value: "chip-only", label: "Chip only" },
                { value: "off", label: "Off" },
              ]}
              onChange={(rowShowChildThreads) =>
                setAppearance({ rowShowChildThreads })
              }
            />
          ) : null}
          {matchesFilter(
            "defaultChildExpansion",
            "Default subthread expansion expanded collapsed",
          ) ? (
            <SegmentedChoice
              label="Default subthread expansion"
              hint={
                capabilities.defaultChildExpansionNote ??
                "Initial expansion state when child threads are shown as a tree."
              }
              value={values.defaultChildExpansion}
              disabled={!capabilities.defaultChildExpansionApplicable}
              changed={changedKeys.has("defaultChildExpansion")}
              quickFixLabel="Enable tree children"
              onQuickFix={() => setAppearance({ rowShowChildThreads: "tree" })}
              options={[
                { value: "expanded", label: "Expanded" },
                { value: "collapsed", label: "Collapsed" },
              ]}
              onChange={(defaultChildExpansion) =>
                setAppearance({ defaultChildExpansion })
              }
            />
          ) : null}
          <BlockToggleGrid items={rowChipItems} />
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("defaults") ? (
        <SidebarDefaultsGroup
          preferences={preferences}
          expanded={expandedGroups.defaults}
          forcedOpen={activeCategory === "defaults" || filteringAll}
          matchesFilter={matchesFilter}
          onToggle={() => toggleGroup("defaults")}
          setAppearance={setAppearance}
        />
      ) : null}
    </div>
  );
}
