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
  type StudioBlockCategory,
} from "@/components/settings/sidebar-block-controls";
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
import {
  moveSidebarRowToken,
  setSidebarRowTokenForm,
  storedSidebarRowLayout,
} from "@/lib/domain/thread-row-layout";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";
import { cn } from "@/lib/ui/utils";

/**
 * Container, navigation shell, and tree/workspace defaults editor.
 * Individual per-row elements live in `<SidebarRowLayoutEditor>`.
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
  readonly activeCategory: StudioBlockCategory;
  readonly lastAppliedPresetId?: string | null;
  readonly userPresets?: readonly UserSidebarPreset[];
  readonly onCategoryChange: (category: StudioBlockCategory) => void;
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
    defaults: false,
  });

  const capabilities = resolveSidebarCapabilities({
    sidebarMode,
    preferences,
    hostCount,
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
        id: "showQuickActions",
        label: "Hover quick actions",
        hint: "Pin, Snooze & Settle overlay",
        checked: preferences.showQuickActions,
        onToggle: () =>
          setAppearance({ showQuickActions: !preferences.showQuickActions }),
      },
      {
        id: "showGroupTabs",
        label: "Group tabs strip",
        hint: "Horizontal filter bar",
        checked: preferences.showGroupTabs,
        onToggle: () =>
          setAppearance({ showGroupTabs: !preferences.showGroupTabs }),
      },
      {
        id: "showModeSwitcher",
        label: "Bottom mode bar",
        hint: "Tree | Workspaces | Focus",
        checked: preferences.showModeSwitcher,
        onToggle: () =>
          setAppearance({ showModeSwitcher: !preferences.showModeSwitcher }),
      },
      {
        id: "showGroupManageButton",
        label: "Group manager button",
        hint: capabilities.groupManageButtonNote ?? "Gear button next to tabs",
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
        hint: "Multi-thread selection mode",
        checked: preferences.showBulkSelectButton,
        onToggle: () =>
          setAppearance({
            showBulkSelectButton: !preferences.showBulkSelectButton,
          }),
      },
      {
        id: "showPinnedSection",
        label: "Pinned top section",
        hint: capabilities.showPinnedSectionNote ?? "Keep starred threads on top",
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
          "Pin working/needs-you threads to top",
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
        hint: "Collapsible parked queues",
        checked: preferences.showParkedShelves,
        onToggle: () =>
          setAppearance({ showParkedShelves: !preferences.showParkedShelves }),
      },
      {
        id: "enableHoverPreview",
        label: "Hover card previews",
        hint: "Rich details on pointer hover",
        checked: preferences.enableHoverPreview,
        onToggle: () =>
          setAppearance({ enableHoverPreview: !preferences.enableHoverPreview }),
      },
      {
        id: "featureRowShowRepoCount",
        label: "Feature repo count",
        hint: "Repo tally badge on Feature rows",
        checked: preferences.featureRowIcons.repoCount,
        onToggle: () =>
          setAppearance({
            featureRowShowRepoCount: !preferences.featureRowIcons.repoCount,
          }),
      },
      {
        id: "featureRowShowNewThread",
        label: "Feature new chat",
        hint: "Quick + button on Feature rows",
        checked: preferences.featureRowIcons.newThread,
        onToggle: () =>
          setAppearance({
            featureRowShowNewThread: !preferences.featureRowIcons.newThread,
          }),
      },
      {
        id: "featureRowShowHub",
        label: "Feature Hub button",
        hint: "Open Feature cockpit inline",
        checked: preferences.featureRowIcons.hub,
        onToggle: () =>
          setAppearance({
            featureRowShowHub: !preferences.featureRowIcons.hub,
          }),
      },
      {
        id: "featureRowShowDisclosure",
        label: "Feature chevron",
        hint: "Inline expand/collapse arrow",
        checked: preferences.featureRowIcons.disclosure,
        onToggle: () =>
          setAppearance({
            featureRowShowDisclosure: !preferences.featureRowIcons.disclosure,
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
        label: "Group headers",
        hint: "Collapsible group/machine dividers",
        checked: preferences.showGroupHeaders,
        onToggle: () =>
          setAppearance({ showGroupHeaders: !preferences.showGroupHeaders }),
      },
      {
        id: "groupShowIcon",
        label: "Group icons",
        hint:
          capabilities.groupHeaderElementsNote ?? "Custom icon before group title",
        checked: preferences.groupShowIcon,
        disabled: !capabilities.groupHeaderElementsApplicable,
        quickFixLabel: !preferences.showGroupHeaders
          ? "Show group headers"
          : undefined,
        onQuickFix: !preferences.showGroupHeaders
          ? () => setAppearance({ showGroupHeaders: true })
          : undefined,
        onToggle: () =>
          setAppearance({ groupShowIcon: !preferences.groupShowIcon }),
      },
      {
        id: "groupShowRollup",
        label: "Group counts",
        hint: capabilities.groupHeaderElementsNote ?? "Folded status tallies",
        checked: preferences.groupShowRollup,
        disabled: !capabilities.groupHeaderElementsApplicable,
        quickFixLabel: !preferences.showGroupHeaders
          ? "Show group headers"
          : undefined,
        onQuickFix: !preferences.showGroupHeaders
          ? () => setAppearance({ showGroupHeaders: true })
          : undefined,
        onToggle: () =>
          setAppearance({ groupShowRollup: !preferences.groupShowRollup }),
      },
      {
        id: "projectShowRollup",
        label: "Project rollup",
        hint: "Counts when project is folded",
        checked: preferences.projectShowRollup,
        onToggle: () =>
          setAppearance({ projectShowRollup: !preferences.projectShowRollup }),
      },
      {
        id: "projectShowQuickActions",
        label: "Project hover actions",
        hint: "Add chat, menu & chevron buttons",
        checked: preferences.projectShowQuickActions,
        onToggle: () =>
          setAppearance({
            projectShowQuickActions: !preferences.projectShowQuickActions,
          }),
      },
      {
        id: "dedupeWorktreeRows",
        label: "Dedupe worktree rows",
        hint:
          capabilities.dedupeWorktreeRowsNote ??
          "Omit repeated branch/diff under worktrees",
        checked: preferences.dedupeWorktreeRows,
        disabled: !capabilities.dedupeWorktreeRowsApplicable,
        quickFixLabel: "Switch to Tree",
        onQuickFix: () => {
          setSidebarMode("threads");
          if (preferences.worktreeGrouping === "flat") {
            setAppearance({ worktreeGrouping: "multi-only" });
          }
        },
        onToggle: () =>
          setAppearance({ dedupeWorktreeRows: !preferences.dedupeWorktreeRows }),
      },
      {
        id: "showInactiveWorktrees",
        label: "Inactive worktrees",
        hint: "Folded drawer for quiet worktrees",
        checked: preferences.showInactiveWorktrees,
        onToggle: () =>
          setAppearance({
            showInactiveWorktrees: !preferences.showInactiveWorktrees,
          }),
      },
      {
        id: "showFeatureLinkRow",
        label: "In-Feature cross-links",
        hint: "Links from project trees to Features",
        checked: preferences.showFeatureLinkRow,
        onToggle: () =>
          setAppearance({ showFeatureLinkRow: !preferences.showFeatureLinkRow }),
      },
      {
        id: "workspaceShowThreadCount",
        label: "Workspace thread count",
        hint: "Conversation badge on Workspaces",
        checked: preferences.workspaceShowThreadCount,
        onToggle: () =>
          setAppearance({
            workspaceShowThreadCount: !preferences.workspaceShowThreadCount,
          }),
      },
      {
        id: "workspaceShowQuickActions",
        label: "Workspace actions",
        hint: "New chat & context menu buttons",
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

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Shell, Groups & Containers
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
                placeholder="Search settings…"
                aria-label="Search sidebar settings"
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
          aria-label="Filter container blocks by zone"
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
          title="Essentials — Text Scale, Mode & Cockpit"
          countLabel="4 controls"
          expanded={expandedGroups.essentials}
          forcedOpen={activeCategory === "essentials" || filteringAll}
          onToggle={() => toggleGroup("essentials")}
        >
          <SegmentedChoice
            label="Layout mode"
            hint="Tree groups by project & worktree; Workspaces lifts folder cards; Focus triages across projects."
            value={sidebarMode}
            options={[
              { value: "threads", label: "Tree" },
              { value: "workspaces", label: "Workspaces" },
              { value: "focus", label: "Focus" },
            ]}
            onChange={setSidebarMode}
          />
          {matchesFilter(
            "sidebarTextSize",
            "Sidebar text size reading scale large compact",
          ) ? (
            <SegmentedChoice
              label="Sidebar text size"
              hint="Adjust reading size inside the sidebar and live preview without affecting browser zoom."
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
            "worktreeGrouping",
            "Worktree hierarchy multi always flat",
          ) ? (
            <SegmentedChoice
              label="Worktree hierarchy"
              hint={
                capabilities.worktreeGroupingNote ??
                "Group threads under worktrees when multi-worktree, always, or keep flat."
              }
              value={preferences.worktreeGrouping}
              disabled={!capabilities.worktreeGroupingApplicable}
              changed={changedKeys.has("worktreeGrouping")}
              quickFixLabel="Switch to Tree mode"
              onQuickFix={() => setSidebarMode("threads")}
              options={[
                { value: "multi-only", label: "Multi-only" },
                { value: "always", label: "Always" },
                { value: "flat", label: "Flat" },
              ]}
              onChange={(worktreeGrouping) =>
                setAppearance({ worktreeGrouping })
              }
            />
          ) : null}
          {matchesFilter(
            "showFeaturesSurface",
            "Features cockpit switcher auto always off",
          ) ? (
            <SegmentedChoice
              label="Features cockpit"
              hint="Show the Features | Projects top switch automatically, always, or hide completely."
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
          countLabel="14 blocks"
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
          title="Groups, Projects & Worktrees"
          countLabel="12 blocks"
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
          {matchesFilter(
            "worktreeLabel",
            "Worktree label format alias branch",
          ) ? (
            <SegmentedChoice
              label="Worktree label format"
              hint="How worktree aliases and branches appear in worktree headers and Workspace cards."
              value={preferences.worktreeLabel}
              changed={changedKeys.has("worktreeLabel")}
              options={[
                { value: "alias-over-branch", label: "Alias first" },
                { value: "alias-and-branch", label: "Both" },
                { value: "branch-only", label: "Branch only" },
              ]}
              onChange={(worktreeLabel) => setAppearance({ worktreeLabel })}
            />
          ) : null}
          <BlockToggleGrid items={headerChipItems} />
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("defaults") ? (
        <>
          {matchesFilter(
            "defaultChildExpansion",
            "Default subthread expansion expanded collapsed",
          ) ? (
            <SegmentedChoice
              label="Default subthread expansion"
              hint={
                capabilities.defaultChildExpansionNote ??
                "Initial expansion state when the Children block is set to Expandable tree."
              }
              value={values.defaultChildExpansion}
              disabled={!capabilities.defaultChildExpansionApplicable}
              changed={changedKeys.has("defaultChildExpansion")}
              quickFixLabel="Enable Children tree block"
              onQuickFix={() => {
                const moved = moveSidebarRowToken(
                  preferences.sidebarRowLayout,
                  "children",
                  "bottom",
                  Number.POSITIVE_INFINITY,
                );
                const enabled = setSidebarRowTokenForm(moved, "children", "tree");
                setAppearance({
                  sidebarRowLayout: storedSidebarRowLayout(enabled),
                });
              }}
              options={[
                { value: "expanded", label: "Expanded" },
                { value: "collapsed", label: "Collapsed" },
              ]}
              onChange={(defaultChildExpansion) =>
                setAppearance({ defaultChildExpansion })
              }
            />
          ) : null}
          <SidebarDefaultsGroup
            preferences={preferences}
            expanded={expandedGroups.defaults}
            forcedOpen={activeCategory === "defaults" || filteringAll}
            matchesFilter={matchesFilter}
            onToggle={() => toggleGroup("defaults")}
            setAppearance={setAppearance}
          />
        </>
      ) : null}
    </div>
  );
}
