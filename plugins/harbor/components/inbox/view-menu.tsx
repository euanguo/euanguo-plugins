import { Icon } from "@bb-ui/icon";
import { cn } from "@/lib/ui/utils";
import { TOGGLE_OFF_CLASS, TOGGLE_ON_CLASS } from "@/components/inbox/control-styles";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
} from "@/components/ui/menu";
import {
  ORGANIZATION_LABELS,
  ORGANIZATION_MODES,
  validOrganizationMode,
  type OrganizationMode,
  type SidebarMode,
} from "@/lib/domain/organization";
import {
  SIDEBAR_PRESETS,
  detectActiveSidebarPreset,
  resolveSidebarCapabilities,
} from "@/lib/domain/sidebar-presets";
import {
  HOST_BADGE_MODES,
  WORKTREE_GROUPING_OPTIONS,
  type HarborPreferences,
  type HostBadgeMode,
  type WorktreeGroupingMode,
} from "@/lib/domain/preferences";
import type { AppearanceKey, SidebarPresetId } from "@/lib/schemas/settings";
import {
  SCOPE_STRIP_LABELS,
  SCOPE_STRIP_MODES,
  validScopeStripMode,
  type ScopeStripMode,
} from "@/lib/domain/scope-strip";
import {
  THREAD_FILTER_LABELS,
  THREAD_FILTER_PRESETS,
  type ThreadFilterPreset,
} from "@/lib/domain/thread-management";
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

/**
 * The view menu: how the tree below is drawn.
 *
 * It replaced a plain status filter, because filtering, sorting, and folding
 * are the same kind of decision and the sidebar has room for one control. Every
 * top-level row is a submenu, and each one reports its current value on the
 * trigger, so the menu does not have to be opened to read the tree's order.
 *
 * Display toggles (row layout, which metadata shows) stay in Settings:
 * they are `bb.settings`, which the frontend can read but not write, so a menu
 * item could not change them.
 */
const WORKTREE_GROUPING_LABELS: Readonly<Record<WorktreeGroupingMode, string>> = {
  "multi-only": "Multi-worktree only",
  always: "Always show worktrees",
  flat: "Flatten into thread rows",
};

const HOST_BADGE_LABELS: Readonly<Record<HostBadgeMode, string>> = {
  off: "Off",
  "remote-only": "Remote machines only",
  always: "Always show",
};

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
  onPatchAppearance,
  onApplyPreset,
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
  onPatchAppearance: (patch: Partial<Record<AppearanceKey, unknown>>) => void;
  onApplyPreset: (presetId: SidebarPresetId) => void;
  onCollapseAll: () => void;
  onResetView: () => void;
}) {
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
  const organizationLabel = ORGANIZATION_LABELS[organizationMode];
  const scopeStripLabel = SCOPE_STRIP_LABELS[scopeStrip];
  const activePreset = detectActiveSidebarPreset(preferences, sidebarMode);
  const presetLabel =
    activePreset === "custom"
      ? "Custom"
      : (SIDEBAR_PRESETS.find((preset) => preset.id === activePreset)?.label ??
        "Custom");
  const capabilities = resolveSidebarCapabilities({
    sidebarMode,
    rowHostDisplay: preferences.rowHostDisplay,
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

  return (
    <Menu
      label="View options"
      trigger={
        <button
          type="button"
          aria-label={`View options. Filter ${filterLabel}; projects ${projectSortLabel};${threadListVisible ? ` threads ${threadSortLabel};` : ""} worktrees ${worktreeSortLabel}; group tabs ${scopeStripLabel}.`}
          title="View options"
          data-bb-icon-button=""
          className={cn(
            "relative flex size-6 items-center justify-center rounded-md",
            // A fill, not a ring: the ring reads as a stray border on a 24px
            // square, and this trigger in particular keeps `:focus-visible`
            // after the menu closes, so the ring looked like a stuck outline.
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
      }
    >
      <MenuSub label="Layout preset" icon="GridView" hint={presetLabel}>
        <MenuRadioGroup
          value={activePreset}
          onValueChange={(next) => {
            if (
              SIDEBAR_PRESETS.some((preset) => preset.id === next)
            ) {
              onApplyPreset(next as SidebarPresetId);
            }
          }}
        >
          {SIDEBAR_PRESETS.map((preset) => (
            <MenuRadioItem
              key={preset.id}
              value={preset.id}
              label={preset.label}
            />
          ))}
        </MenuRadioGroup>
      </MenuSub>

      <MenuSub label="Sidebar elements" icon="Layers" hint={preferences.rowDensity}>
        <MenuCheckboxItem
          label="Show Features cockpit"
          checked={preferences.showFeaturesSurface}
          keepOpen
          onSelect={() =>
            onPatchAppearance({
              showFeaturesSurface: !preferences.showFeaturesSurface,
            })
          }
        />
        <MenuCheckboxItem
          label="Show Group tabs"
          checked={preferences.showGroupTabs}
          keepOpen
          onSelect={() =>
            onPatchAppearance({ showGroupTabs: !preferences.showGroupTabs })
          }
        />
        {capabilities.showWorkingSectionApplicable ? (
          <MenuCheckboxItem
            label="Isolate Working section"
            checked={preferences.showWorkingSection}
            keepOpen
            onSelect={() =>
              onPatchAppearance({
                showWorkingSection: !preferences.showWorkingSection,
              })
            }
          />
        ) : null}
        {capabilities.showPinnedSectionApplicable ? (
          <MenuCheckboxItem
            label="Show Pinned at top"
            checked={preferences.showPinnedSection}
            keepOpen
            onSelect={() =>
              onPatchAppearance({
                showPinnedSection: !preferences.showPinnedSection,
              })
            }
          />
        ) : null}
        <MenuCheckboxItem
          label="Compact 1-line rows"
          checked={preferences.rowDensity === "compact"}
          keepOpen
          onSelect={() =>
            onPatchAppearance({
              rowDensity:
                preferences.rowDensity === "compact" ? "detailed" : "compact",
            })
          }
        />
        <MenuCheckboxItem
          label="Show uncommitted diffs (+A -D)"
          checked={preferences.rowShowDiffCounts}
          keepOpen
          onSelect={() =>
            onPatchAppearance({
              rowShowDiffCounts: !preferences.rowShowDiffCounts,
            })
          }
        />
        <MenuCheckboxItem
          label="Show branch / worktree on rows"
          checked={preferences.rowShowBranch}
          keepOpen
          onSelect={() =>
            onPatchAppearance({ rowShowBranch: !preferences.rowShowBranch })
          }
        />
        {capabilities.worktreeGroupingApplicable ? (
          <>
            <MenuSeparator />
            <MenuRadioGroup
              value={preferences.worktreeGrouping}
              onValueChange={(next) => {
                if (
                  WORKTREE_GROUPING_OPTIONS.includes(
                    next as WorktreeGroupingMode,
                  )
                ) {
                  onPatchAppearance({ worktreeGrouping: next });
                }
              }}
            >
              {WORKTREE_GROUPING_OPTIONS.map((option) => (
                <MenuRadioItem
                  key={option}
                  value={option}
                  label={WORKTREE_GROUPING_LABELS[option]}
                />
              ))}
            </MenuRadioGroup>
          </>
        ) : null}
        <MenuSeparator />
        <MenuRadioGroup
          value={preferences.rowHostDisplay}
          onValueChange={(next) => {
            if (HOST_BADGE_MODES.includes(next as HostBadgeMode)) {
              onPatchAppearance({ rowHostDisplay: next });
            }
          }}
        >
          {HOST_BADGE_MODES.map((option) => (
            <MenuRadioItem
              key={option}
              value={option}
              label={`Device: ${HOST_BADGE_LABELS[option]}`}
            />
          ))}
        </MenuRadioGroup>
      </MenuSub>

      <MenuSeparator />

      <MenuSub label="Filter" icon="Filter" hint={filterLabel}>
        <MenuRadioGroup
          value={filter}
          onValueChange={(next) => {
            if (THREAD_FILTER_PRESETS.includes(next as ThreadFilterPreset)) {
              onFilterChange(next as ThreadFilterPreset);
            }
          }}
        >
          {THREAD_FILTER_PRESETS.map((preset) => (
            <MenuRadioItem
              key={preset}
              value={preset}
              label={THREAD_FILTER_LABELS[preset]}
            />
          ))}
        </MenuRadioGroup>
      </MenuSub>

      {focusMode ? null : (
        <MenuSub label="Sort projects" icon="ArrowUpDown" hint={projectSortLabel}>
          <MenuRadioGroup
            value={projectSort}
            onValueChange={(next) => {
              if (validProjectSort(next)) onProjectSortChange(next);
            }}
          >
            {PROJECT_SORT_MODES.map((mode) => (
              <MenuRadioItem
                key={mode}
                value={mode}
                label={PROJECT_SORT_LABELS[mode]}
              />
            ))}
          </MenuRadioGroup>
        </MenuSub>
      )}

      {threadListVisible ? (
        <MenuSub label="Sort threads" icon="ListTodo" hint={threadSortLabel}>
          <MenuRadioGroup
            value={threadSort}
            onValueChange={(next) => {
              if (validThreadSort(next)) onThreadSortChange(next);
            }}
          >
            {THREAD_SORT_MODES.map((mode) => (
              <MenuRadioItem
                key={mode}
                value={mode}
                label={THREAD_SORT_LABELS[mode]}
              />
            ))}
          </MenuRadioGroup>
        </MenuSub>
      ) : null}

      {focusMode ? null : (
        <MenuSub label="Sort worktrees" icon="GitBranch" hint={worktreeSortLabel}>
          <MenuRadioGroup
            value={worktreeSort}
            onValueChange={(next) => {
              if (validWorktreeSort(next)) onWorktreeSortChange(next);
            }}
          >
            {WORKTREE_SORT_MODES.map((mode) => (
              <MenuRadioItem
                key={mode}
                value={mode}
                label={WORKTREE_SORT_LABELS[mode]}
              />
            ))}
          </MenuRadioGroup>
        </MenuSub>
      )}

      {showGroupByMenu ? (
        <MenuSub label="Group by" icon="Layers" hint={organizationLabel}>
          <MenuRadioGroup
            value={organizationMode}
            onValueChange={(next) => {
              if (validOrganizationMode(next)) onOrganizationModeChange(next);
            }}
          >
            {organizationModes.map((mode) => (
              <MenuRadioItem
                key={mode}
                value={mode}
                label={ORGANIZATION_LABELS[mode]}
              />
            ))}
          </MenuRadioGroup>
        </MenuSub>
      ) : null}

      {preferences.showGroupTabs ? (
        <MenuSub label="Group tabs" icon="Layers" hint={scopeStripLabel}>
          <MenuRadioGroup
            value={scopeStrip}
            onValueChange={(next) => {
              if (validScopeStripMode(next)) onScopeStripChange(next);
            }}
          >
            {SCOPE_STRIP_MODES.map((mode) => (
              <MenuRadioItem
                key={mode}
                value={mode}
                label={SCOPE_STRIP_LABELS[mode]}
              />
            ))}
          </MenuRadioGroup>
        </MenuSub>
      ) : null}

      {focusMode ? null : (
        <>
          <MenuSeparator />
          <MenuCheckboxItem
            label="Group by repository"
            checked={groupByRepository}
            onSelect={() => onGroupByRepositoryChange(!groupByRepository)}
          />
          <MenuCheckboxItem
            label="Show untracked worktrees"
            checked={showUnregisteredWorktrees}
            onSelect={() =>
              onShowUnregisteredWorktreesChange(!showUnregisteredWorktrees)
            }
          />
        </>
      )}

      <MenuSeparator />
      <MenuItem icon="ChevronDown" label="Collapse all" onSelect={onCollapseAll} />
      <MenuItem
        icon="ArrowTurnBackward"
        label="Reset view"
        onSelect={onResetView}
      />
    </Menu>
  );
}
