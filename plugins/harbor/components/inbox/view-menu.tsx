import { useState } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Icon } from "@bb-ui/icon";
import { SIDEBAR_STUDIO_PANEL_PATH } from "@/app/studio/route";
import {
  TOGGLE_OFF_CLASS,
  TOGGLE_ON_CLASS,
} from "@/components/inbox/control-styles";
import {
  ViewMenuBlocksTab,
  ViewMenuPresetsTab,
  resolvePresetSummaryLabel,
} from "@/components/inbox/view-menu-blocks";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  SIDEBAR_MODE_LABELS,
  SIDEBAR_MODE_SHORT_LABELS,
  SIDEBAR_MODES,
  ORGANIZATION_LABELS,
  ORGANIZATION_MODES,
  validOrganizationMode,
  type OrganizationMode,
  type SidebarMode,
} from "@/lib/domain/organization";
import { isSidebarSectionVisible } from "@/lib/domain/sidebar-section-layout";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  SCOPE_STRIP_LABELS,
  SCOPE_STRIP_MODES,
  validScopeStripMode,
  type ScopeStripMode,
} from "@/lib/domain/scope-strip";
import {
  matchSidebarPreset,
  resolveSidebarCapabilities,
} from "@/lib/domain/sidebar-presets";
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

/**
 * 3-tab Quick Composer Popover ("Presets", "Quick Blocks", "Sort & Filter")
 * replacing the multi-level dropdown cascade while linking directly to Full Studio.
 */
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
  onFilterChange: (value: ThreadFilterPreset) => void;
  projectSort: ProjectSortMode;
  onProjectSortChange: (value: ProjectSortMode) => void;
  threadSort: ThreadSortMode;
  onThreadSortChange: (value: ThreadSortMode) => void;
  worktreeSort: WorktreeSortMode;
  onWorktreeSortChange: (value: WorktreeSortMode) => void;
  organizationMode: OrganizationMode;
  onOrganizationModeChange: (value: OrganizationMode) => void;
  scopeStrip: ScopeStripMode;
  onScopeStripChange: (value: ScopeStripMode) => void;
  groupByRepository: boolean;
  onGroupByRepositoryChange: (enabled: boolean) => void;
  showUnregisteredWorktrees: boolean;
  onShowUnregisteredWorktreesChange: (enabled: boolean) => void;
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

  const threadsMode = sidebarMode === "threads";
  const focusMode = sidebarMode === "focus";
  const threadListVisible = threadsMode || focusMode;
  const showMachineOption = hostCount > 1;
  const organizationModes = ORGANIZATION_MODES.filter(
    (mode) => mode !== "machine" || showMachineOption,
  );
  const showGroupByMenu =
    !focusMode && (showMachineOption || organizationMode !== "project");
  const filterLabel = THREAD_FILTER_LABELS[filter];
  const projectSortLabel = PROJECT_SORT_LABELS[projectSort];
  const threadSortLabel = THREAD_SORT_LABELS[threadSort];
  const worktreeSortLabel = WORKTREE_SORT_LABELS[worktreeSort];
  const scopeStripLabel = SCOPE_STRIP_LABELS[scopeStrip];

  const activePresetMatch = matchSidebarPreset({
    preferences,
    sidebarMode,
    userPresets,
    viewOrder: {
      projectSort,
      threadSort,
      worktreeSort,
      organizationMode,
      scopeStrip,
    },
  });
  const presetSummary = resolvePresetSummaryLabel({
    activePresetMatch,
    userPresets,
    lastAppliedPresetId,
    preferences,
  });
  const capabilities = resolveSidebarCapabilities({
    sidebarMode,
    preferences,
    hostCount,
  });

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

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`View options. Filter ${filterLabel}; projects ${projectSortLabel};${threadListVisible ? ` threads ${threadSortLabel};` : ""} worktrees ${worktreeSortLabel}; group tabs ${scopeStripLabel}.`}
          title="View options"
          data-bb-icon-button=""
          className={cn(
            "relative flex size-6 items-center justify-center rounded-md",
            // A fill, not a ring: the ring reads as a stray border on a 24px
            // square, and this trigger keeps `:focus-visible` after closing.
            "focus-visible:outline-none",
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
            <div className="text-2xs text-muted-foreground">
              {SIDEBAR_MODE_LABELS[sidebarMode]}
            </div>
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
          {SIDEBAR_MODES.map((mode) => {
            const selected = sidebarMode === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={selected}
                onClick={() => onChangeSidebarMode(mode)}
                className={cn(
                  "inline-flex h-6 items-center justify-center rounded-md text-2xs font-medium transition-colors",
                  selected
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {SIDEBAR_MODE_SHORT_LABELS[mode]}
              </button>
            );
          })}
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
          ).map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "relative inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium transition-colors",
                  selected
                    ? "bg-muted text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span>{tab.label}</span>
                {tab.id === "order" && active ? (
                  <span
                    aria-hidden
                    className="size-1.5 rounded-full bg-primary"
                  />
                ) : null}
              </button>
            );
          })}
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
                <span className="block text-xs font-medium text-foreground">
                  Thread filter
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {THREAD_FILTER_PRESETS.map((preset) => {
                    const selected = filter === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => onFilterChange(preset)}
                        className={cn(
                          "h-7 rounded-md border px-2.5 text-xs font-medium transition-colors",
                          selected
                            ? "border-primary/50 bg-primary/10 text-foreground"
                            : "border-border/60 bg-background text-muted-foreground hover:border-border hover:text-foreground",
                        )}
                      >
                        {THREAD_FILTER_LABELS[preset]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {!focusMode ? (
                <label className="flex items-center justify-between gap-3">
                  <span className="text-xs font-medium text-foreground">
                    Sort projects
                  </span>
                  <select
                    aria-label="Sort projects"
                    value={projectSort}
                    onChange={(event) => {
                      if (validProjectSort(event.target.value)) {
                        onProjectSortChange(event.target.value);
                      }
                    }}
                    className="h-7 rounded-md border border-border/70 bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
                  >
                    {PROJECT_SORT_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {PROJECT_SORT_LABELS[mode]}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {threadListVisible ? (
                <label className="flex items-center justify-between gap-3">
                  <span className="text-xs font-medium text-foreground">
                    Sort threads
                  </span>
                  <select
                    aria-label="Sort threads"
                    value={threadSort}
                    onChange={(event) => {
                      if (validThreadSort(event.target.value)) {
                        onThreadSortChange(event.target.value);
                      }
                    }}
                    className="h-7 rounded-md border border-border/70 bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
                  >
                    {THREAD_SORT_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {THREAD_SORT_LABELS[mode]}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {!focusMode ? (
                <label className="flex items-center justify-between gap-3">
                  <span className="text-xs font-medium text-foreground">
                    Sort worktrees
                  </span>
                  <select
                    aria-label="Sort worktrees"
                    value={worktreeSort}
                    onChange={(event) => {
                      if (validWorktreeSort(event.target.value)) {
                        onWorktreeSortChange(event.target.value);
                      }
                    }}
                    className="h-7 rounded-md border border-border/70 bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
                  >
                    {WORKTREE_SORT_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {WORKTREE_SORT_LABELS[mode]}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {showGroupByMenu ? (
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-foreground">
                    Group by
                  </span>
                  <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5">
                    {organizationModes.map((mode) => {
                      const selected = organizationMode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            if (validOrganizationMode(mode)) {
                              onOrganizationModeChange(mode);
                            }
                          }}
                          className={cn(
                            "h-7 rounded-md px-2 text-xs font-medium transition-colors",
                            selected
                              ? "bg-background text-foreground shadow-2xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {ORGANIZATION_LABELS[mode]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {isSidebarSectionVisible(preferences.sidebarSectionLayout, "groupTabs") ? (
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-foreground">
                    Group tabs layout
                  </span>
                  <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5">
                    {SCOPE_STRIP_MODES.map((mode) => {
                      const selected = scopeStrip === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            if (validScopeStripMode(mode)) {
                              onScopeStripChange(mode);
                            }
                          }}
                          className={cn(
                            "h-7 rounded-md px-2 text-xs font-medium transition-colors",
                            selected
                              ? "bg-background text-foreground shadow-2xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {SCOPE_STRIP_LABELS[mode]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {!focusMode ? (
                <div className="space-y-1.5 border-t border-border/50 pt-2.5">
                  <button
                    type="button"
                    aria-pressed={groupByRepository}
                    onClick={() =>
                      onGroupByRepositoryChange(!groupByRepository)
                    }
                    className="flex h-8 w-full items-center justify-between rounded-lg border border-border/60 bg-background px-2.5 text-xs text-foreground hover:bg-muted/40"
                  >
                    <span>Group by repository</span>
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-4 items-center justify-center rounded border",
                        groupByRepository
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border/80 bg-muted/40 text-transparent",
                      )}
                    >
                      <Icon name="Check" className="size-2.5" />
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={showUnregisteredWorktrees}
                    onClick={() =>
                      onShowUnregisteredWorktreesChange(
                        !showUnregisteredWorktrees,
                      )
                    }
                    className="flex h-8 w-full items-center justify-between rounded-lg border border-border/60 bg-background px-2.5 text-xs text-foreground hover:bg-muted/40"
                  >
                    <span>Show untracked worktrees</span>
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-4 items-center justify-center rounded border",
                        showUnregisteredWorktrees
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border/80 bg-muted/40 text-transparent",
                      )}
                    >
                      <Icon name="Check" className="size-2.5" />
                    </span>
                  </button>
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
