import { useState } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Icon } from "@bb-ui/icon";
import { SIDEBAR_STUDIO_PANEL_PATH } from "@/app/studio/route";
import { TOGGLE_OFF_CLASS, TOGGLE_ON_CLASS } from "@/components/inbox/control-styles";
import {
  QuickSegmentedRow,
  QuickToggleChip,
  resolvePresetSummaryLabel,
  ViewMenuBlocksTab,
  ViewMenuPresetsTab,
} from "@/components/inbox/view-menu-blocks";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  ORGANIZATION_LABELS,
  ORGANIZATION_MODES,
  SIDEBAR_MODE_LABELS,
  SIDEBAR_MODE_SHORT_LABELS,
  SIDEBAR_MODES,
  validOrganizationMode,
  type OrganizationMode,
  type SidebarMode,
} from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  SCOPE_STRIP_LABELS,
  SCOPE_STRIP_MODES,
  validScopeStripMode,
  type ScopeStripMode,
} from "@/lib/domain/scope-strip";
import { matchSidebarPreset, resolveSidebarCapabilities } from "@/lib/domain/sidebar-presets";
import { isSidebarSectionVisible } from "@/lib/domain/sidebar-section-layout";
import {
  PROJECT_SORT_LABELS,
  PROJECT_SORT_MODES,
  THREAD_SORT_LABELS,
  THREAD_SORT_MODES,
  WORKTREE_SORT_LABELS,
  WORKTREE_SORT_MODES,
  validProjectSort,
  validThreadSort,
  validWorktreeSort,
  type ProjectSortMode,
  type ThreadSortMode,
  type WorktreeSortMode,
} from "@/lib/domain/sort-modes";
import {
  THREAD_FILTER_LABELS,
  THREAD_FILTER_PRESETS,
  type ThreadFilterPreset,
} from "@/lib/domain/thread-management";
import type { AppearanceKey } from "@/lib/schemas/settings";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";
import { cn } from "@/lib/ui/utils";

type QuickComposerTab = "presets" | "blocks" | "order";

/** 3-tab Quick Composer Popover ("Presets", "Quick Blocks", "Sort & Filter"). */
export function ViewMenu({
  sidebarMode,
  hostCount,
  filter,
  onFilterChange,
  projectSort,
  onProjectSortChange,
  threadSort,
  onThreadSortChange,
  worktreeSort,
  onWorktreeSortChange,
  organizationMode,
  onOrganizationModeChange,
  scopeStrip,
  onScopeStripChange,
  groupByRepository,
  onGroupByRepositoryChange,
  showUnregisteredWorktrees,
  onShowUnregisteredWorktreesChange,
  preferences,
  userPresets,
  lastAppliedPresetId,
  onPatchAppearance,
  onApplyPreset,
  onChangeSidebarMode,
  onRequestSavePreset,
  onUpdateUserPreset,
  onCollapseAll,
  onResetView,
}: {
  sidebarMode: SidebarMode;
  hostCount: number;
  filter: ThreadFilterPreset;
  onFilterChange: (v: ThreadFilterPreset) => void;
  projectSort: ProjectSortMode;
  onProjectSortChange: (v: ProjectSortMode) => void;
  threadSort: ThreadSortMode;
  onThreadSortChange: (v: ThreadSortMode) => void;
  worktreeSort: WorktreeSortMode;
  onWorktreeSortChange: (v: WorktreeSortMode) => void;
  organizationMode: OrganizationMode;
  onOrganizationModeChange: (v: OrganizationMode) => void;
  scopeStrip: ScopeStripMode;
  onScopeStripChange: (v: ScopeStripMode) => void;
  groupByRepository: boolean;
  onGroupByRepositoryChange: (v: boolean) => void;
  showUnregisteredWorktrees: boolean;
  onShowUnregisteredWorktreesChange: (v: boolean) => void;
  preferences: HarborPreferences;
  userPresets: readonly UserSidebarPreset[];
  lastAppliedPresetId: string | null;
  onPatchAppearance: (patch: Partial<Record<AppearanceKey, unknown>>) => void;
  onApplyPreset: (presetId: string) => void;
  onChangeSidebarMode: (mode: SidebarMode) => void;
  onRequestSavePreset: () => void;
  onUpdateUserPreset?: (preset: UserSidebarPreset) => void;
  onCollapseAll: () => void;
  onResetView: () => void;
}) {
  const navigate = useBbNavigate();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<QuickComposerTab>("presets");

  const focusMode = sidebarMode === "focus";
  const threadListVisible = sidebarMode === "threads" || focusMode;
  const showMachineOption = hostCount > 1;
  const organizationModes = ORGANIZATION_MODES.filter((m) => m !== "machine" || showMachineOption);
  const showGroupByMenu = !focusMode && (showMachineOption || organizationMode !== "project");
  const filterLabel = THREAD_FILTER_LABELS[filter];
  const projectSortLabel = PROJECT_SORT_LABELS[projectSort];
  const threadSortLabel = THREAD_SORT_LABELS[threadSort];
  const worktreeSortLabel = WORKTREE_SORT_LABELS[worktreeSort];
  const scopeStripLabel = SCOPE_STRIP_LABELS[scopeStrip];

  const activePresetMatch = matchSidebarPreset({
    preferences,
    sidebarMode,
    userPresets,
    viewOrder: { projectSort, threadSort, worktreeSort, organizationMode, scopeStrip },
  });
  const presetSummary = resolvePresetSummaryLabel({
    activePresetMatch,
    userPresets,
    lastAppliedPresetId,
    preferences,
  });
  const capabilities = resolveSidebarCapabilities({ sidebarMode, preferences, hostCount });

  const active =
    filter !== "all" ||
    projectSort !== "manual" ||
    (threadListVisible && threadSort !== "manual") ||
    worktreeSort !== "manual" ||
    organizationMode !== "project" ||
    scopeStrip !== "auto" ||
    groupByRepository ||
    showUnregisteredWorktrees;

  const openFullStudio = () => {
    setOpen(false);
    navigate.toPluginPanel(SIDEBAR_STUDIO_PANEL_PATH);
  };

  const sortSelects = [
    {
      visible: !focusMode,
      label: "Sort projects",
      value: projectSort,
      modes: PROJECT_SORT_MODES,
      labels: PROJECT_SORT_LABELS,
      valid: validProjectSort,
      onChange: onProjectSortChange,
    },
    {
      visible: threadListVisible,
      label: "Sort threads",
      value: threadSort,
      modes: THREAD_SORT_MODES,
      labels: THREAD_SORT_LABELS,
      valid: validThreadSort,
      onChange: onThreadSortChange,
    },
    {
      visible: !focusMode,
      label: "Sort worktrees",
      value: worktreeSort,
      modes: WORKTREE_SORT_MODES,
      labels: WORKTREE_SORT_LABELS,
      valid: validWorktreeSort,
      onChange: onWorktreeSortChange,
    },
  ] as const;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`View options. Filter ${filterLabel}; projects ${projectSortLabel};${threadListVisible ? ` threads ${threadSortLabel};` : ""} worktrees ${worktreeSortLabel}; group tabs ${scopeStripLabel}.`}
          title="View options"
          data-bb-icon-button=""
          className={cn(
            "relative flex size-6 items-center justify-center rounded-md focus-visible:outline-none",
            active ? TOGGLE_ON_CLASS : TOGGLE_OFF_CLASS,
          )}
        >
          <Icon name="SlidersHorizontal" className="size-3.5" aria-hidden />
          {active ? (
            <span
              aria-hidden
              className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary"
            />
          ) : null}
        </button>
      </PopoverTrigger>

      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        mobileTitle="Sidebar View & Studio"
        className="flex max-h-[min(560px,var(--radix-popover-content-available-height,calc(100vh-2rem)))] w-[340px] flex-col overflow-hidden p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-foreground">
                {presetSummary.label}
              </span>
              {presetSummary.diffCount > 0 ? (
                <span className="shrink-0 rounded bg-primary/12 px-1.5 py-0.5 text-2xs font-medium text-primary">
                  +{presetSummary.diffCount}
                </span>
              ) : null}
            </div>
            <div className="text-2xs text-muted-foreground">{SIDEBAR_MODE_LABELS[sidebarMode]}</div>
          </div>
          <button
            type="button"
            onClick={openFullStudio}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border/70 bg-background px-2.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:bg-muted"
          >
            <Icon name="SlidersHorizontal" className="size-3" aria-hidden />
            <span>Full Studio</span>
          </button>
        </div>

        <fieldset className="m-0 grid grid-cols-3 gap-1 border-0 border-b border-border/50 bg-muted/15 px-2.5 py-1.5">
          <legend className="sr-only">Sidebar layout mode</legend>
          {SIDEBAR_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={sidebarMode === mode}
              onClick={() => onChangeSidebarMode(mode)}
              className={cn(
                "inline-flex h-6 items-center justify-center rounded-md text-2xs font-medium transition-colors",
                sidebarMode === mode
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {SIDEBAR_MODE_SHORT_LABELS[mode]}
            </button>
          ))}
        </fieldset>

        <div
          role="tablist"
          aria-label="Quick composer sections"
          className="grid grid-cols-3 gap-1 border-b border-border/50 bg-background px-2.5 py-1.5"
        >
          {(
            [
              { id: "presets", label: "Presets" },
              { id: "blocks", label: "Quick Blocks" },
              { id: "order", label: "Sort & Filter" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "relative inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium transition-colors",
                activeTab === tab.id
                  ? "bg-muted text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{tab.label}</span>
              {tab.id === "order" && active ? (
                <span aria-hidden className="size-1.5 rounded-full bg-primary" />
              ) : null}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
          {activeTab === "presets" ? (
            <ViewMenuPresetsTab
              sidebarMode={sidebarMode}
              userPresets={userPresets}
              activePresetMatch={activePresetMatch}
              dirtyUserPreset={presetSummary.dirtyUserPreset}
              onApplyPreset={onApplyPreset}
              onChangeSidebarMode={onChangeSidebarMode}
              onRequestSavePreset={onRequestSavePreset}
              onUpdateUserPreset={onUpdateUserPreset}
              onClosePopover={() => setOpen(false)}
            />
          ) : null}

          {activeTab === "blocks" ? (
            <ViewMenuBlocksTab
              preferences={preferences}
              capabilities={capabilities}
              onPatchAppearance={onPatchAppearance}
              onChangeSidebarMode={onChangeSidebarMode}
              onOpenFullStudio={openFullStudio}
            />
          ) : null}

          {activeTab === "order" ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">Thread filter</span>
                <div className="flex flex-wrap gap-1.5">
                  {THREAD_FILTER_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={filter === preset}
                      onClick={() => onFilterChange(preset)}
                      className={cn(
                        "h-7 rounded-md border px-2.5 text-xs font-medium transition-colors",
                        filter === preset
                          ? "border-primary/50 bg-primary/10 text-foreground"
                          : "border-border/60 bg-background text-muted-foreground hover:border-border hover:text-foreground",
                      )}
                    >
                      {THREAD_FILTER_LABELS[preset]}
                    </button>
                  ))}
                </div>
              </div>

              {sortSelects.map((s) =>
                s.visible ? (
                  <label key={s.label} className="flex items-center justify-between gap-3">
                    <span className="text-xs font-medium text-foreground">{s.label}</span>
                    <select
                      aria-label={s.label}
                      value={s.value}
                      onChange={(e) => {
                        if ((s.valid as (v: string) => boolean)(e.target.value))
                          (s.onChange as (v: string) => void)(e.target.value);
                      }}
                      className="h-7 rounded-md border border-border/70 bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
                    >
                      {s.modes.map((mode) => (
                        <option key={mode} value={mode}>
                          {s.labels[mode as keyof typeof s.labels]}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null,
              )}

              {showGroupByMenu ? (
                <QuickSegmentedRow
                  label="Group by"
                  value={organizationMode}
                  options={organizationModes}
                  labels={ORGANIZATION_LABELS}
                  onChange={(mode) => {
                    if (validOrganizationMode(mode)) onOrganizationModeChange(mode);
                  }}
                />
              ) : null}

              {isSidebarSectionVisible(preferences.sidebarSectionLayout, "groupTabs") ? (
                <QuickSegmentedRow
                  label="Group tabs layout"
                  value={scopeStrip}
                  options={SCOPE_STRIP_MODES}
                  labels={SCOPE_STRIP_LABELS}
                  onChange={(mode) => {
                    if (validScopeStripMode(mode)) onScopeStripChange(mode);
                  }}
                />
              ) : null}

              {!focusMode ? (
                <div className="grid grid-cols-1 gap-1.5 border-t border-border/50 pt-2.5">
                  <QuickToggleChip
                    label="Group by repository"
                    checked={groupByRepository}
                    onToggle={() => onGroupByRepositoryChange(!groupByRepository)}
                  />
                  <QuickToggleChip
                    label="Show untracked worktrees"
                    checked={showUnregisteredWorktrees}
                    onToggle={() => onShowUnregisteredWorktreesChange(!showUnregisteredWorktrees)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/25 px-3 py-2">
          <button
            type="button"
            onClick={() => {
              onCollapseAll();
              setOpen(false);
            }}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Icon name="ChevronDown" className="size-3.5" aria-hidden />
            <span>Collapse all</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onResetView();
              setOpen(false);
            }}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Icon name="ArrowTurnBackward" className="size-3.5" aria-hidden />
            <span>Reset view</span>
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
