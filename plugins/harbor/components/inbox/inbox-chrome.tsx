import type { ComponentProps } from "react";

import { GroupTabs } from "@/components/inbox/group-tabs";
import { PinnedSection } from "@/components/inbox/pinned-section";
import { SegmentedBar } from "@/components/inbox/segmented-bar";
import type { FamilyStatusKind } from "@/lib/domain/family-status";
import type { SidebarSurface } from "@/lib/ui/view-state";
import { ViewMenu } from "@/components/inbox/view-menu";
import { Icon } from "@bb-ui/icon";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "@/components/ui/menu";
import { ScrollStrip } from "@/components/ui/scroll-strip";
import type { useViewPreferences } from "@/hooks/use-view-preferences";
import {
  FEATURE_ROW_ICON_ITEMS,
  visibleFeatureRowIconCount,
  type FeatureRowIcon,
  type FeatureRowIconsPreference,
  type HarborPreferences,
} from "@/lib/domain/preferences";
import { SIDEBAR_MODE_LABELS, type SidebarMode } from "@/lib/domain/organization";
import { matchSidebarPreset } from "@/lib/domain/sidebar-presets";
import type { AppearanceKey } from "@/lib/schemas/settings";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";
import {
  FEATURE_FILTER_DESCRIPTIONS,
  FEATURE_FILTER_LABELS,
  FEATURE_FILTER_PRESETS,
  FEATURE_SORT_LABELS,
  FEATURE_SORT_MODES,
  type FeatureFilterPreset,
  type FeatureSortMode,
} from "@/lib/domain/feature-view";
import type { GroupScope, GroupTab } from "@/lib/domain/groups";
import {
  THREAD_FILTER_LABELS,
  type ThreadFilterPreset,
} from "@/lib/domain/thread-management";
import { cn } from "@/lib/ui/utils";
import { CHROME_EDGE_CLASS } from "@/components/inbox/inbox-layout";
import { TOGGLE_OFF_CLASS, TOGGLE_ON_CLASS } from "@/components/inbox/control-styles";

export interface InboxSelectionChrome {
  readonly active: boolean;
  readonly selectedCount: number;
  readonly selectableCount: number;
  readonly visibleCount: number;
  readonly busy: boolean;
  readonly hintId: string;
  readonly message: string | null;
  readonly outcomes: readonly {
    readonly id: string;
    readonly message: string;
    readonly failed: boolean;
  }[];
  readonly rootTitleById: ReadonlyMap<string, string>;
  readonly onBegin: () => void;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly onRequestDelete: () => void;
  readonly onCancel: () => void;
}

export interface InboxChromeProps {
  readonly announcement: string;
  /** Primary sidebar mode (`threads` | `workspaces` | `focus`). */
  readonly firstLevel: SidebarMode;
  /** Features or projects — the destination the whole list below belongs to. */
  readonly surface: SidebarSurface;
  readonly showFeaturesSurface: boolean;
  readonly onSurfaceChange: (surface: SidebarSurface) => void;
  /** What the Features switch says: how many, how they are doing, and its bar controls. */
  readonly features: {
    readonly count: number;
    readonly statusKind: FamilyStatusKind | null;
    readonly filter: FeatureFilterPreset;
    readonly onFilterChange: (filter: FeatureFilterPreset) => void;
    readonly sort: FeatureSortMode;
    readonly onSortChange: (sort: FeatureSortMode) => void;
    readonly rowIcons: FeatureRowIconsPreference;
    readonly onToggleRowIcon: (icon: FeatureRowIcon, visible: boolean) => void;
    readonly onResetRowIcons: () => void;
    readonly onCreate: () => void;
  };
  readonly pinned: ComponentProps<typeof PinnedSection>;
  readonly tabs: {
    readonly items: readonly GroupTab[];
    readonly activeKey: string;
    readonly panelId: string;
    readonly onSelect: (scope: GroupScope) => void;
    readonly onManage: () => void;
  };
  readonly view: {
    readonly preferences: ReturnType<typeof useViewPreferences>;
    readonly harborPreferences: HarborPreferences;
    readonly hostCount: number;
    readonly filter: ThreadFilterPreset;
    readonly onFilterChange: (filter: ThreadFilterPreset) => void;
    readonly groupByRepository: boolean;
    readonly onGroupByRepositoryChange: (enabled: boolean) => void;
    readonly showUnregisteredWorktrees: boolean;
    readonly onShowUnregisteredWorktreesChange: (enabled: boolean) => void;
    readonly userPresets: readonly UserSidebarPreset[];
    readonly lastAppliedPresetId: string | null;
    readonly onPatchAppearance: (
      patch: Partial<Record<AppearanceKey, unknown>>,
    ) => void;
    readonly onApplyPreset: (presetId: string) => void;
    readonly onChangeSidebarMode: (mode: SidebarMode) => void;
    readonly onRequestSavePreset: () => void;
    readonly onUpdateUserPreset: (preset: UserSidebarPreset) => void;
    readonly onCollapseAll: () => void;
    readonly onReset: () => void;
  };
  readonly selection: InboxSelectionChrome;
}

export function InboxChrome({
  announcement,
  firstLevel,
  surface,
  showFeaturesSurface,
  onSurfaceChange,
  features,
  pinned,
  tabs,
  view,
  selection,
}: InboxChromeProps) {
  const threadSelectionAllowed = firstLevel !== "workspaces";
  const projects = !showFeaturesSurface || surface === "projects";
  const visibleRowIconCount = visibleFeatureRowIconCount(features.rowIcons);
  const hasHiddenRowIcons =
    visibleRowIconCount < FEATURE_ROW_ICON_ITEMS.length;
  const featureViewOptionsActive =
    features.sort !== "activity" || hasHiddenRowIcons;
  const activePresetMatch = matchSidebarPreset({
    preferences: view.harborPreferences,
    sidebarMode: firstLevel,
    userPresets: view.userPresets,
    viewOrder: {
      projectSort: view.preferences.projectSort,
      threadSort: view.preferences.threadSort,
      worktreeSort: view.preferences.worktreeSort,
      organizationMode: view.preferences.organizationMode,
      scopeStrip: view.preferences.scopeStrip,
    },
  });
  const presetLabel =
    activePresetMatch.kind === "user"
      ? activePresetMatch.preset.name
      : activePresetMatch.kind === "builtin"
        ? activePresetMatch.preset.label
        : SIDEBAR_MODE_LABELS[firstLevel];

  const viewMenu = (
    <ViewMenu
      sidebarMode={firstLevel}
      hostCount={view.hostCount}
      filter={view.filter}
      onFilterChange={view.onFilterChange}
      projectSort={view.preferences.projectSort}
      onProjectSortChange={view.preferences.setProjectSort}
      threadSort={view.preferences.threadSort}
      onThreadSortChange={view.preferences.setThreadSort}
      worktreeSort={view.preferences.worktreeSort}
      onWorktreeSortChange={view.preferences.setWorktreeSort}
      organizationMode={view.preferences.organizationMode}
      onOrganizationModeChange={view.preferences.setOrganizationMode}
      scopeStrip={view.preferences.scopeStrip}
      onScopeStripChange={view.preferences.setScopeStrip}
      groupByRepository={view.groupByRepository}
      onGroupByRepositoryChange={view.onGroupByRepositoryChange}
      showUnregisteredWorktrees={view.showUnregisteredWorktrees}
      onShowUnregisteredWorktreesChange={
        view.onShowUnregisteredWorktreesChange
      }
      preferences={view.harborPreferences}
      userPresets={view.userPresets}
      lastAppliedPresetId={view.lastAppliedPresetId}
      onPatchAppearance={view.onPatchAppearance}
      onApplyPreset={view.onApplyPreset}
      onChangeSidebarMode={view.onChangeSidebarMode}
      onRequestSavePreset={view.onRequestSavePreset}
      onUpdateUserPreset={view.onUpdateUserPreset}
      onCollapseAll={view.onCollapseAll}
      onResetView={view.onReset}
    />
  );

  const selectToggle =
    threadSelectionAllowed && view.harborPreferences.showBulkSelectButton ? (
    <button
      type="button"
      aria-label={selection.active ? "Thread selection active" : "Select threads"}
      title={selection.active ? "Thread selection active" : "Select threads"}
      disabled={selection.active}
      data-bb-icon-button=""
      onClick={selection.onBegin}
      className={cn(
        "flex size-6 items-center justify-center rounded-md",
        "focus-visible:outline-none disabled:opacity-50",
        selection.active ? TOGGLE_ON_CLASS : TOGGLE_OFF_CLASS,
      )}
    >
      <Icon name="ListTodo" className="size-3.5" aria-hidden />
    </button>
  ) : null;

  return (
    <>
      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </output>
      {showFeaturesSurface ? (
        <SegmentedBar
          ariaLabel="What the sidebar lists"
          steadyLabel
          value={surface}
          onChange={onSurfaceChange}
          items={[
            {
              value: "features",
              label: "Features",
              icon: "Puzzle",
              ariaControls: tabs.panelId,
              badge:
                features.count > 0 ? (
                  <span className="tabular-nums opacity-70">{features.count}</span>
                ) : undefined,
            },
            {
              value: "projects",
              label: "Projects",
              icon: "GridView",
              ariaControls: tabs.panelId,
            },
          ]}
        />
      ) : null}
      {projects &&
      threadSelectionAllowed &&
      view.harborPreferences.showPinnedSection &&
      pinned.pinned.length > 0 ? (
        <div
          className={cn(
            "shrink-0 max-h-[38vh] overflow-y-auto pb-1.5",
            CHROME_EDGE_CLASS,
          )}
        >
          <PinnedSection {...pinned} />
        </div>
      ) : null}
      {projects ? (
        <div className="shrink-0">
          {view.harborPreferences.showGroupTabs ? (
            <GroupTabs
              tabs={tabs.items}
              activeKey={tabs.activeKey}
              panelId={tabs.panelId}
              onSelect={tabs.onSelect}
              onManage={tabs.onManage}
              scopeStrip={view.preferences.scopeStrip}
              showManageButton={view.harborPreferences.showGroupManageButton}
            >
              {selection.active ? null : viewMenu}
              {selectToggle}
            </GroupTabs>
          ) : (
            <div
              data-harbor-compact-toolbar=""
              className={cn(
                "flex h-8 shrink-0 items-center justify-between gap-1.5 py-1",
                CHROME_EDGE_CLASS,
              )}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-2xs font-medium text-muted-foreground">
                  {presetLabel}
                </span>
                {view.filter !== "all" ? (
                  <button
                    type="button"
                    onClick={() => view.onFilterChange("all")}
                    title="Clear active thread filter"
                    className="inline-flex h-5 shrink-0 items-center gap-1 rounded bg-sidebar-accent px-1.5 text-2xs font-medium text-foreground hover:bg-sidebar-accent/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <span>{THREAD_FILTER_LABELS[view.filter]}</span>
                    <Icon name="X" className="size-2.5 opacity-70" aria-hidden />
                  </button>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {selection.active ? null : viewMenu}
                {selectToggle}
              </div>
            </div>
          )}

          {threadSelectionAllowed && selection.active ? (
            <SelectionBar selection={selection} />
          ) : null}

          {selection.message || selection.outcomes.length > 0 ? (
            <SelectionOutcome selection={selection} />
          ) : null}
        </div>
      ) : (
        <div
          className={cn(
            "flex shrink-0 items-center gap-1 py-1",
            CHROME_EDGE_CLASS,
          )}
        >
          <ScrollStrip
            role="tablist"
            aria-label="Filter features"
            className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
          >
            {FEATURE_FILTER_PRESETS.map((preset) => {
              const selected = features.filter === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  title={FEATURE_FILTER_DESCRIPTIONS[preset]}
                  onClick={() => features.onFilterChange(preset)}
                  className={cn(
                    "h-6 shrink-0 rounded-md px-1.5 text-2xs transition-colors duration-150 ease-out motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                    selected
                      ? "bg-sidebar-accent font-medium text-foreground"
                      : "text-muted-foreground hover:bg-sidebar-accent/50 hover:text-foreground",
                  )}
                >
                  {FEATURE_FILTER_LABELS[preset]}
                </button>
              );
            })}
          </ScrollStrip>
          <Menu
            label="Feature view options"
            trigger={
              <button
                type="button"
                aria-label={`Feature view options. Sort ${FEATURE_SORT_LABELS[features.sort]}; row icons ${visibleRowIconCount} of ${FEATURE_ROW_ICON_ITEMS.length} shown.`}
                title={`Feature view options (Sort: ${FEATURE_SORT_LABELS[features.sort]}, ${visibleRowIconCount}/${FEATURE_ROW_ICON_ITEMS.length} row icons)`}
                data-bb-icon-button=""
                className={cn(
                  "relative flex size-6 shrink-0 items-center justify-center rounded-md focus-visible:outline-none",
                  featureViewOptionsActive ? TOGGLE_ON_CLASS : TOGGLE_OFF_CLASS,
                )}
              >
                <Icon name="SlidersHorizontal" className="size-3.5" aria-hidden />
                {featureViewOptionsActive ? (
                  <span
                    aria-hidden
                    className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary"
                  />
                ) : null}
              </button>
            }
          >
            <MenuLabel>Sort by</MenuLabel>
            <MenuRadioGroup
              value={features.sort}
              onValueChange={(next) => {
                if (FEATURE_SORT_MODES.includes(next as FeatureSortMode)) {
                  features.onSortChange(next as FeatureSortMode);
                }
              }}
            >
              {FEATURE_SORT_MODES.map((mode) => (
                <MenuRadioItem
                  key={mode}
                  value={mode}
                  label={FEATURE_SORT_LABELS[mode]}
                />
              ))}
            </MenuRadioGroup>
            <MenuSeparator />
            <MenuLabel>Row icons</MenuLabel>
            {FEATURE_ROW_ICON_ITEMS.map((item) => (
              <MenuCheckboxItem
                key={item.id}
                icon={item.icon}
                label={item.shortLabel}
                checked={features.rowIcons[item.id]}
                keepOpen
                onSelect={() =>
                  features.onToggleRowIcon(item.id, !features.rowIcons[item.id])
                }
              />
            ))}
            {hasHiddenRowIcons ? (
              <>
                <MenuSeparator />
                <MenuItem
                  icon="ArrowTurnBackward"
                  label="Show all row icons"
                  onSelect={features.onResetRowIcons}
                />
              </>
            ) : null}
          </Menu>
          <button
            type="button"
            aria-label="New feature"
            title="New feature"
            data-bb-icon-button=""
            onClick={features.onCreate}
            className={cn(
              "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-2xs font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              TOGGLE_OFF_CLASS,
            )}
          >
            <Icon name="Plus" className="size-3" aria-hidden />
            <span>New</span>
          </button>
        </div>
      )}
    </>
  );
}

function SelectionBar({ selection }: { selection: InboxSelectionChrome }) {
  return (
    <div
      className={cn(
        "flex h-8 items-center gap-1 border-y border-sidebar-border/70 text-2xs",
        CHROME_EDGE_CLASS,
      )}
    >
      <span id={selection.hintId} className="sr-only">
        Use Shift+click on another checkbox to select or deselect a range.
      </span>
      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
        {selection.selectedCount} selected
      </span>
      <button
        type="button"
        disabled={selection.selectableCount === 0}
        title={`${Math.max(0, selection.visibleCount - selection.selectableCount)} visible protected`}
        onClick={selection.onSelectAll}
        className="h-6 rounded px-1.5 font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40"
      >
        All
      </button>
      <button
        type="button"
        disabled={selection.selectedCount === 0}
        onClick={selection.onClear}
        className="h-6 rounded px-1.5 font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40"
      >
        Clear
      </button>
      <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-sidebar-border" />
      <button
        type="button"
        aria-label={`Delete ${selection.selectedCount} selected thread families`}
        title="Delete selected permanently"
        disabled={selection.selectedCount === 0 || selection.busy}
        data-bb-icon-button=""
        onClick={selection.onRequestDelete}
        className={cn(
          "flex size-6 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40",
          selection.selectedCount > 0
            ? "text-destructive hover:bg-destructive/10"
            : "text-muted-foreground",
        )}
      >
        <Icon
          name={selection.busy ? "Loading" : "Trash2"}
          className={cn(
            "size-3.5",
            selection.busy && "animate-spin motion-reduce:animate-none",
          )}
          aria-hidden
        />
      </button>
      <button
        type="button"
        aria-label="Cancel thread selection"
        title="Cancel selection"
        disabled={selection.busy}
        data-bb-icon-button=""
        onClick={selection.onCancel}
        className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40"
      >
        <Icon name="CircleX" className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}

function SelectionOutcome({
  selection,
}: {
  selection: InboxSelectionChrome;
}) {
  return (
    <div
      className={cn(
        "border-b border-sidebar-border/70 py-1 text-2xs leading-snug text-muted-foreground",
        CHROME_EDGE_CLASS,
      )}
    >
      {selection.message ? (
        <output aria-live="polite">{selection.message}</output>
      ) : null}
      {selection.outcomes.length > 0 ? (
        <ul className="mt-0.5 space-y-0.5" aria-label="Bulk delete outcomes">
          {selection.outcomes.map((outcome) => (
            <li
              key={`${outcome.id}:${outcome.message}`}
              className={cn("truncate", outcome.failed && "text-destructive")}
              title={`${selection.rootTitleById.get(outcome.id) ?? outcome.id}: ${outcome.message}`}
            >
              <span className="font-medium text-foreground/80">
                {selection.rootTitleById.get(outcome.id) ?? outcome.id}
              </span>
              {`: ${outcome.message}`}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
