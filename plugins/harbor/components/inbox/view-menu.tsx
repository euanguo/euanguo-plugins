import { useId, useState } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_TEXT_SM_CLASS } from "@bb-ui/coarse-pointer-sizing";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Separator } from "@bb-ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import { SIDEBAR_STUDIO_PANEL_PATH } from "@/app/studio/route";
import { TOGGLE_OFF_CLASS, TOGGLE_ON_CLASS } from "@/components/inbox/control-styles";
import {
  QuickSegmentedRow,
  QuickToggleChip,
  resolvePresetSummaryLabel,
  ViewMenuBlocksTab,
  ViewMenuPresetsTab,
} from "@/components/inbox/view-menu-blocks";
import { OVERLAY_Z_VALUES, Z_DIALOG_POPOVER } from "@/components/ui/overlay-layers";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HarborTooltip } from "@/components/ui/tooltip";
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

function ViewMenuSortRow({
  label,
  value,
  modes,
  labels,
  valid,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly modes: readonly string[];
  readonly labels: Readonly<Record<string, string>>;
  readonly valid: (v: string) => boolean;
  readonly onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3">
      <Label htmlFor={id} className="text-xs font-medium text-foreground">
        {label}
      </Label>
      <Select
        value={value}
        onValueChange={(next) => {
          if (valid(next)) onChange(next);
        }}
      >
        <SelectTrigger
          id={id}
          aria-label={label}
          className={cn(
            "h-auto min-h-7 w-auto min-w-[140px] gap-2 rounded-md border-border/70 bg-background px-2.5 py-1 max-md:pointer-coarse:min-h-9",
            COARSE_POINTER_TEXT_SM_CLASS,
          )}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent
          data-harbor-overlay="dialog-popover"
          data-radix-select-content=""
          className={Z_DIALOG_POPOVER}
          style={{ zIndex: OVERLAY_Z_VALUES.dialogPopover }}
        >
          {modes.map((mode) => (
            <SelectItem key={mode} value={mode}>
              {labels[mode]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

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
      <HarborTooltip content="View options">
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`View options. Filter ${filterLabel}; projects ${projectSortLabel};${threadListVisible ? ` threads ${threadSortLabel};` : ""} worktrees ${worktreeSortLabel}; group tabs ${scopeStripLabel}.`}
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
          </Button>
        </PopoverTrigger>
      </HarborTooltip>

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
                <Badge
                  variant="secondary"
                  className="shrink-0 bg-primary/12 px-1.5 py-0.5 text-2xs font-medium text-primary"
                >
                  +{presetSummary.diffCount}
                </Badge>
              ) : null}
            </div>
            <div className="text-2xs text-muted-foreground">{SIDEBAR_MODE_LABELS[sidebarMode]}</div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={openFullStudio}
            className="h-auto min-h-7 shrink-0 gap-1.5 px-2.5 py-1 text-xs shadow-2xs"
          >
            <Icon name="SlidersHorizontal" className="size-3" aria-hidden />
            <span>Full Studio</span>
          </Button>
        </div>

        <ToggleGroup
          type="single"
          value={sidebarMode}
          aria-label="Sidebar layout mode"
          onValueChange={(next) => {
            if (next) onChangeSidebarMode(next as SidebarMode);
          }}
          className="grid w-full grid-cols-3 gap-1 border-b border-border/50 bg-muted/15 px-2.5 py-1.5"
        >
          {SIDEBAR_MODES.map((mode) => (
            <ToggleGroupItem
              key={mode}
              value={mode}
              className="h-auto min-h-6 rounded-md px-1.5 py-1 text-2xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-2xs"
            >
              {SIDEBAR_MODE_SHORT_LABELS[mode]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <Tabs
          value={activeTab}
          onValueChange={(next) => setActiveTab(next as QuickComposerTab)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <div className="border-b border-border/50 bg-background px-2.5 py-1.5">
            <TabsList
              aria-label="Quick composer sections"
              className="grid h-auto min-h-8 w-full grid-cols-3 gap-1 bg-transparent p-0"
            >
              {(
                [
                  { id: "presets", label: "Presets" },
                  { id: "blocks", label: "Quick Blocks" },
                  { id: "order", label: "Sort & Filter" },
                ] as const
              ).map((tab) => (
                <TabsTrigger
                  key={tab.id}
                  value={tab.id}
                  className="relative h-auto min-h-7 gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-2xs"
                >
                  <span>{tab.label}</span>
                  {tab.id === "order" && active ? (
                    <span aria-hidden className="size-1.5 rounded-full bg-primary" />
                  ) : null}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
            <TabsContent value="presets" className="mt-0">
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
            </TabsContent>

            <TabsContent value="blocks" className="mt-0">
              <ViewMenuBlocksTab
                preferences={preferences}
                capabilities={capabilities}
                onPatchAppearance={onPatchAppearance}
                onChangeSidebarMode={onChangeSidebarMode}
                onOpenFullStudio={openFullStudio}
              />
            </TabsContent>

            <TabsContent value="order" className="mt-0 space-y-3">
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">Thread filter</span>
                <ToggleGroup
                  type="single"
                  value={filter}
                  aria-label="Thread filter"
                  onValueChange={(next) => {
                    if (next) onFilterChange(next as ThreadFilterPreset);
                  }}
                  className="flex flex-wrap justify-start gap-1.5"
                >
                  {THREAD_FILTER_PRESETS.map((preset) => (
                    <ToggleGroupItem
                      key={preset}
                      value={preset}
                      variant="outline"
                      className="h-auto min-h-7 rounded-md border-border/60 bg-background px-2.5 py-1 text-xs font-medium text-muted-foreground hover:border-border hover:bg-background hover:text-foreground data-[state=on]:border-primary/50 data-[state=on]:bg-primary/10 data-[state=on]:text-foreground"
                    >
                      {THREAD_FILTER_LABELS[preset]}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>

              {sortSelects.map((s) =>
                s.visible ? (
                  <ViewMenuSortRow
                    key={s.label}
                    label={s.label}
                    value={s.value}
                    modes={s.modes}
                    labels={s.labels as Readonly<Record<string, string>>}
                    valid={s.valid as (v: string) => boolean}
                    onChange={s.onChange as (v: string) => void}
                  />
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
                <>
                  <QuickSegmentedRow
                    label="Group tabs"
                    value={scopeStrip}
                    options={SCOPE_STRIP_MODES}
                    labels={SCOPE_STRIP_LABELS}
                    onChange={(mode) => {
                      if (validScopeStripMode(mode)) onScopeStripChange(mode);
                    }}
                  />
                  {organizationMode === "project" ? (
                    <QuickToggleChip
                      label="Hide All when all grouped"
                      checked={preferences.hideAllGroupTabWhenGrouped}
                      onToggle={() =>
                        onPatchAppearance({
                          hideAllGroupTabWhenGrouped: !preferences.hideAllGroupTabWhenGrouped,
                        })
                      }
                    />
                  ) : null}
                </>
              ) : null}

              {!focusMode ? (
                <div className="space-y-2.5 pt-0.5">
                  <Separator />
                  <div className="grid grid-cols-1 gap-1.5">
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
                </div>
              ) : null}
            </TabsContent>
          </div>
        </Tabs>

        <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/25 px-3 py-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onCollapseAll();
              setOpen(false);
            }}
            className="h-auto min-h-7 gap-1.5 px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Icon name="ChevronDown" className="size-3.5" aria-hidden />
            <span>Collapse all</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onResetView();
              setOpen(false);
            }}
            className="h-auto min-h-7 gap-1.5 px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Icon name="ArrowTurnBackward" className="size-3.5" aria-hidden />
            <span>Reset view</span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
