import {
  MenuCheckboxItem,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
} from "@/components/ui/menu";
import { SIDEBAR_MODE_LABELS } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  SIDEBAR_PRESETS,
  type ActivePresetMatch,
  type SidebarElementCapabilities,
} from "@/lib/domain/sidebar-presets";
import {
  CHILD_EXPANSION_OPTIONS,
  CHILD_THREAD_DISPLAY_OPTIONS,
  FEATURES_SURFACE_MODES,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_MODES,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  ROW_STATUS_LABEL_MODES,
  SIDEBAR_MODES,
  STATUS_DISPLAY_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
  type AppearanceKey,
  type ChildExpansionOption,
  type ChildThreadDisplayMode,
  type FeaturesSurfaceMode,
  type HeaderWorkspaceTabsMode,
  type HostBadgeMode,
  type ProjectBadgeDisplayMode,
  type RowStatusLabelMode,
  type SidebarMode,
  type StatusDisplay,
  type WorktreeGroupingMode,
  type WorktreeLabelOption,
} from "@/lib/schemas/settings";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";

const WORKTREE_GROUPING_LABELS: Readonly<Record<WorktreeGroupingMode, string>> = {
  "multi-only": "Multi-worktree only",
  always: "Always show worktrees",
  flat: "Flatten into thread rows",
};

const WORKTREE_LABEL_LABELS: Readonly<Record<WorktreeLabelOption, string>> = {
  "alias-over-branch": "Alias over branch",
  "alias-and-branch": "Alias & branch",
  "branch-only": "Branch only",
};

const HOST_BADGE_LABELS: Readonly<Record<HostBadgeMode, string>> = {
  off: "Off",
  "remote-only": "Remote machines",
  always: "All machines",
};

const STATUS_DISPLAY_LABELS: Readonly<Record<StatusDisplay, string>> = {
  dot: "Colored dot",
  icon: "Status icon",
  off: "Hidden",
};

const ROW_STATUS_LABEL_LABELS: Readonly<Record<RowStatusLabelMode, string>> = {
  smart: "Smart (hide redundant)",
  always: "Always show text",
  off: "Time only",
};

const FEATURES_SURFACE_LABELS: Readonly<Record<FeaturesSurfaceMode, string>> = {
  auto: "Auto (when active)",
  always: "Always visible",
  off: "Hidden",
};

const HEADER_TABS_LABELS: Readonly<Record<HeaderWorkspaceTabsMode, string>> = {
  auto: "Auto (pinned tabs)",
  always: "Always visible",
  off: "Hidden",
};

const PROJECT_BADGE_LABELS: Readonly<Record<ProjectBadgeDisplayMode, string>> = {
  icon: "Custom icon",
  swatch: "Color swatch",
  dot: "Minimal dot",
  off: "Hidden",
};

const CHILD_THREAD_LABELS: Readonly<Record<ChildThreadDisplayMode, string>> = {
  tree: "Expandable tree",
  "chip-only": "Count pill only",
  off: "Hidden",
};

const CHILD_EXPANSION_LABELS: Readonly<Record<ChildExpansionOption, string>> = {
  expanded: "Expanded by default",
  collapsed: "Collapsed by default",
};

/**
 * View menu composition blocks: built-in + custom presets, layout mode,
 * and categorized building-block controls covering every visible element.
 */
export function ViewMenuPresetsAndBlocks({
  sidebarMode,
  preferences,
  userPresets,
  activePresetMatch,
  lastAppliedPresetId,
  capabilities,
  onPatchAppearance,
  onApplyPreset,
  onChangeSidebarMode,
  onRequestSavePreset,
  onUpdateUserPreset,
}: {
  readonly sidebarMode: SidebarMode;
  readonly preferences: HarborPreferences;
  readonly userPresets: readonly UserSidebarPreset[];
  readonly activePresetMatch: ActivePresetMatch;
  readonly lastAppliedPresetId: string | null;
  readonly capabilities: SidebarElementCapabilities;
  readonly onPatchAppearance: (
    patch: Partial<Record<AppearanceKey, unknown>>,
  ) => void;
  readonly onApplyPreset: (presetId: string) => void;
  readonly onChangeSidebarMode: (mode: SidebarMode) => void;
  readonly onRequestSavePreset: () => void;
  readonly onUpdateUserPreset?: (preset: UserSidebarPreset) => void;
}) {
  const activePresetId =
    activePresetMatch.kind === "user" || activePresetMatch.kind === "builtin"
      ? activePresetMatch.preset.id
      : "";

  const dirtyUserPreset =
    activePresetMatch.kind === "custom" && lastAppliedPresetId !== null
      ? (userPresets.find((preset) => preset.id === lastAppliedPresetId) ?? null)
      : null;

  const dirtyBuiltinPreset =
    activePresetMatch.kind === "custom" &&
    lastAppliedPresetId !== null &&
    dirtyUserPreset === null
      ? (SIDEBAR_PRESETS.find((preset) => preset.id === lastAppliedPresetId) ??
        null)
      : null;

  const presetHint =
    activePresetMatch.kind === "user"
      ? activePresetMatch.preset.name
      : activePresetMatch.kind === "builtin"
        ? activePresetMatch.preset.label
        : dirtyUserPreset !== null
          ? `${dirtyUserPreset.name} *`
          : dirtyBuiltinPreset !== null
            ? `${dirtyBuiltinPreset.label} *`
            : "Custom";

  const toggle = (key: AppearanceKey, current: boolean) =>
    onPatchAppearance({ [key]: !current });

  return (
    <>
      <MenuSub label="Layout preset" icon="GridView" hint={presetHint}>
        <MenuRadioGroup
          value={activePresetId}
          onValueChange={onApplyPreset}
        >
          {userPresets.length > 0 ? (
            <>
              <MenuLabel>My presets</MenuLabel>
              {userPresets.map((preset) => (
                <MenuRadioItem
                  key={preset.id}
                  value={preset.id}
                  label={preset.name}
                />
              ))}
              <MenuSeparator />
            </>
          ) : null}
          <MenuLabel>Built-in</MenuLabel>
          {SIDEBAR_PRESETS.map((preset) => (
            <MenuRadioItem
              key={preset.id}
              value={preset.id}
              label={preset.label}
            />
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        {dirtyUserPreset !== null && onUpdateUserPreset !== undefined ? (
          <MenuItem
            icon="Edit"
            label={`Update “${dirtyUserPreset.name}”`}
            onSelect={() => onUpdateUserPreset(dirtyUserPreset)}
          />
        ) : null}
        <MenuItem
          icon="Plus"
          label="Save current as preset…"
          onSelect={onRequestSavePreset}
        />
      </MenuSub>

      <MenuSub
        label="Layout mode"
        icon="Target"
        hint={SIDEBAR_MODE_LABELS[sidebarMode]}
      >
        <MenuRadioGroup
          value={sidebarMode}
          onValueChange={(next) => {
            if (SIDEBAR_MODES.includes(next as SidebarMode)) {
              onChangeSidebarMode(next as SidebarMode);
            }
          }}
        >
          {SIDEBAR_MODES.map((mode) => (
            <MenuRadioItem
              key={mode}
              value={mode}
              label={SIDEBAR_MODE_LABELS[mode]}
            />
          ))}
        </MenuRadioGroup>
      </MenuSub>

      <MenuSub
        label="Sidebar blocks"
        icon="Layers"
        hint={preferences.rowDensity}
      >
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
          label="Features cockpit"
          checked={preferences.showFeaturesSurface !== "off"}
          keepOpen
          onSelect={() =>
            onPatchAppearance({
              showFeaturesSurface:
                preferences.showFeaturesSurface === "off" ? "always" : "off",
            })
          }
        />
        <MenuCheckboxItem
          label="Group tabs strip"
          checked={preferences.showGroupTabs}
          keepOpen
          onSelect={() => toggle("showGroupTabs", preferences.showGroupTabs)}
        />
        <MenuCheckboxItem
          label="Bottom mode bar"
          checked={preferences.showModeSwitcher}
          keepOpen
          onSelect={() =>
            toggle("showModeSwitcher", preferences.showModeSwitcher)
          }
        />
        <MenuCheckboxItem
          label="Hover card previews"
          checked={preferences.enableHoverPreview}
          keepOpen
          onSelect={() =>
            toggle("enableHoverPreview", preferences.enableHoverPreview)
          }
        />
        {capabilities.showWorkingSectionApplicable ? (
          <MenuCheckboxItem
            label="Isolate Active section"
            checked={preferences.showWorkingSection}
            keepOpen
            onSelect={() =>
              toggle("showWorkingSection", preferences.showWorkingSection)
            }
          />
        ) : null}
        {capabilities.showPinnedSectionApplicable ? (
          <MenuCheckboxItem
            label="Pinned section at top"
            checked={preferences.showPinnedSection}
            keepOpen
            onSelect={() =>
              toggle("showPinnedSection", preferences.showPinnedSection)
            }
          />
        ) : null}

        <MenuSeparator />

        <MenuSub
          label="Shell & header"
          icon="Puzzle"
          hint={HEADER_TABS_LABELS[preferences.headerWorkspaceTabs]}
        >
          <MenuCheckboxItem
            label="Bottom mode switcher"
            checked={preferences.showModeSwitcher}
            keepOpen
            onSelect={() =>
              toggle("showModeSwitcher", preferences.showModeSwitcher)
            }
          />
          <MenuCheckboxItem
            label="Bulk select button"
            checked={preferences.showBulkSelectButton}
            keepOpen
            onSelect={() =>
              toggle("showBulkSelectButton", preferences.showBulkSelectButton)
            }
          />
          <MenuCheckboxItem
            label="Group tabs strip"
            checked={preferences.showGroupTabs}
            keepOpen
            onSelect={() => toggle("showGroupTabs", preferences.showGroupTabs)}
          />
          {capabilities.groupManageButtonApplicable ? (
            <MenuCheckboxItem
              label="Group manager button"
              checked={preferences.showGroupManageButton}
              keepOpen
              onSelect={() =>
                toggle("showGroupManageButton", preferences.showGroupManageButton)
              }
            />
          ) : null}
          <MenuCheckboxItem
            label="Parked shelves"
            checked={preferences.showParkedShelves}
            keepOpen
            onSelect={() =>
              toggle("showParkedShelves", preferences.showParkedShelves)
            }
          />
          <MenuCheckboxItem
            label="Hover card previews"
            checked={preferences.enableHoverPreview}
            keepOpen
            onSelect={() =>
              toggle("enableHoverPreview", preferences.enableHoverPreview)
            }
          />
          <MenuSeparator />
          <MenuLabel>Features cockpit</MenuLabel>
          <MenuRadioGroup
            value={preferences.showFeaturesSurface}
            onValueChange={(next) => {
              if (
                FEATURES_SURFACE_MODES.includes(next as FeaturesSurfaceMode)
              ) {
                onPatchAppearance({ showFeaturesSurface: next });
              }
            }}
          >
            {FEATURES_SURFACE_MODES.map((option) => (
              <MenuRadioItem
                key={option}
                value={option}
                label={FEATURES_SURFACE_LABELS[option]}
              />
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuLabel>Header workspace tabs</MenuLabel>
          <MenuRadioGroup
            value={preferences.headerWorkspaceTabs}
            onValueChange={(next) => {
              if (
                HEADER_WORKSPACE_TABS_OPTIONS.includes(
                  next as HeaderWorkspaceTabsMode,
                )
              ) {
                onPatchAppearance({ headerWorkspaceTabs: next });
              }
            }}
          >
            {HEADER_WORKSPACE_TABS_OPTIONS.map((option) => (
              <MenuRadioItem
                key={option}
                value={option}
                label={HEADER_TABS_LABELS[option]}
              />
            ))}
          </MenuRadioGroup>
        </MenuSub>

        <MenuSub
          label="Groups & projects"
          icon="FolderGit"
          hint={PROJECT_BADGE_LABELS[preferences.projectBadgeDisplay]}
        >
          <MenuCheckboxItem
            label="Group section headers"
            checked={preferences.showGroupHeaders}
            keepOpen
            onSelect={() =>
              toggle("showGroupHeaders", preferences.showGroupHeaders)
            }
          />
          {capabilities.groupHeaderElementsApplicable ? (
            <>
              <MenuCheckboxItem
                label="Group header icon"
                checked={preferences.groupShowIcon}
                keepOpen
                onSelect={() => toggle("groupShowIcon", preferences.groupShowIcon)}
              />
              <MenuCheckboxItem
                label="Group header rollups"
                checked={preferences.groupShowRollup}
                keepOpen
                onSelect={() =>
                  toggle("groupShowRollup", preferences.groupShowRollup)
                }
              />
            </>
          ) : null}
          <MenuCheckboxItem
            label="Project running rollup"
            checked={preferences.projectShowRollup}
            keepOpen
            onSelect={() =>
              toggle("projectShowRollup", preferences.projectShowRollup)
            }
          />
          <MenuCheckboxItem
            label="Project quick actions"
            checked={preferences.projectShowQuickActions}
            keepOpen
            onSelect={() =>
              toggle(
                "projectShowQuickActions",
                preferences.projectShowQuickActions,
              )
            }
          />
          <MenuCheckboxItem
            label="Inactive worktrees"
            checked={preferences.showInactiveWorktrees}
            keepOpen
            onSelect={() =>
              toggle("showInactiveWorktrees", preferences.showInactiveWorktrees)
            }
          />
          <MenuCheckboxItem
            label="In-Feature cross-links"
            checked={preferences.showFeatureLinkRow}
            keepOpen
            onSelect={() =>
              toggle("showFeatureLinkRow", preferences.showFeatureLinkRow)
            }
          />
          <MenuCheckboxItem
            label="Workspace thread counts"
            checked={preferences.workspaceShowThreadCount}
            keepOpen
            onSelect={() =>
              toggle(
                "workspaceShowThreadCount",
                preferences.workspaceShowThreadCount,
              )
            }
          />
          <MenuCheckboxItem
            label="Workspace quick actions"
            checked={preferences.workspaceShowQuickActions}
            keepOpen
            onSelect={() =>
              toggle(
                "workspaceShowQuickActions",
                preferences.workspaceShowQuickActions,
              )
            }
          />
          <MenuSeparator />
          <MenuLabel>Project badge</MenuLabel>
          <MenuRadioGroup
            value={preferences.projectBadgeDisplay}
            onValueChange={(next) => {
              if (
                PROJECT_BADGE_DISPLAY_OPTIONS.includes(
                  next as ProjectBadgeDisplayMode,
                )
              ) {
                onPatchAppearance({ projectBadgeDisplay: next });
              }
            }}
          >
            {PROJECT_BADGE_DISPLAY_OPTIONS.map((option) => (
              <MenuRadioItem
                key={option}
                value={option}
                label={PROJECT_BADGE_LABELS[option]}
              />
            ))}
          </MenuRadioGroup>
          {capabilities.worktreeGroupingApplicable ? (
            <>
              <MenuSeparator />
              <MenuLabel>Worktree grouping</MenuLabel>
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
        </MenuSub>

        <MenuSub
          label="Rows & subthreads"
          icon="MessageSquare"
          hint={STATUS_DISPLAY_LABELS[preferences.statusDisplay]}
        >
          <MenuCheckboxItem
            label="Branch / worktree pill"
            checked={preferences.rowShowBranch}
            keepOpen
            onSelect={() => toggle("rowShowBranch", preferences.rowShowBranch)}
          />
          <MenuCheckboxItem
            label="Diff counts (+A -D)"
            checked={preferences.rowShowDiffCounts}
            keepOpen
            onSelect={() =>
              toggle("rowShowDiffCounts", preferences.rowShowDiffCounts)
            }
          />
          {capabilities.dedupeWorktreeRowsApplicable ? (
            <MenuCheckboxItem
              label="Hide repeated branch & diff in worktrees"
              checked={preferences.dedupeWorktreeRows}
              keepOpen
              onSelect={() =>
                toggle("dedupeWorktreeRows", preferences.dedupeWorktreeRows)
              }
            />
          ) : null}
          <MenuCheckboxItem
            label="Pull request badge"
            checked={preferences.rowShowPullRequest}
            keepOpen
            onSelect={() =>
              toggle("rowShowPullRequest", preferences.rowShowPullRequest)
            }
          />
          <MenuCheckboxItem
            label="Agent provider tag"
            checked={preferences.rowShowProvider}
            keepOpen
            onSelect={() => toggle("rowShowProvider", preferences.rowShowProvider)}
          />
          <MenuCheckboxItem
            label="Subagent activity badge"
            checked={preferences.rowShowSubagents}
            keepOpen
            onSelect={() =>
              toggle("rowShowSubagents", preferences.rowShowSubagents)
            }
          />
          <MenuCheckboxItem
            label="Pinned row badge"
            checked={preferences.rowShowPinBadge}
            keepOpen
            onSelect={() => toggle("rowShowPinBadge", preferences.rowShowPinBadge)}
          />
          <MenuCheckboxItem
            label="Conflict / stuck badge"
            checked={preferences.rowShowConflictBadge}
            keepOpen
            onSelect={() =>
              toggle("rowShowConflictBadge", preferences.rowShowConflictBadge)
            }
          />
          <MenuCheckboxItem
            label="Timestamp"
            checked={preferences.rowShowTime}
            keepOpen
            onSelect={() => toggle("rowShowTime", preferences.rowShowTime)}
          />
          <MenuCheckboxItem
            label="Project pill (cross-project)"
            checked={preferences.rowShowProjectBadge}
            keepOpen
            onSelect={() =>
              toggle("rowShowProjectBadge", preferences.rowShowProjectBadge)
            }
          />
          <MenuCheckboxItem
            label="Row hover actions"
            checked={preferences.showQuickActions}
            keepOpen
            onSelect={() =>
              toggle("showQuickActions", preferences.showQuickActions)
            }
          />
          <MenuSeparator />
          <MenuLabel>Status indicator</MenuLabel>
          <MenuRadioGroup
            value={preferences.statusDisplay}
            onValueChange={(next) => {
              if (STATUS_DISPLAY_OPTIONS.includes(next as StatusDisplay)) {
                onPatchAppearance({ statusDisplay: next });
              }
            }}
          >
            {STATUS_DISPLAY_OPTIONS.map((option) => (
              <MenuRadioItem
                key={option}
                value={option}
                label={STATUS_DISPLAY_LABELS[option]}
              />
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuLabel>Trailing status text</MenuLabel>
          <MenuRadioGroup
            value={preferences.rowStatusLabel}
            onValueChange={(next) => {
              if (
                ROW_STATUS_LABEL_MODES.includes(next as RowStatusLabelMode)
              ) {
                onPatchAppearance({ rowStatusLabel: next });
              }
            }}
          >
            {ROW_STATUS_LABEL_MODES.map((option) => (
              <MenuRadioItem
                key={option}
                value={option}
                label={ROW_STATUS_LABEL_LABELS[option]}
              />
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuLabel>Child threads</MenuLabel>
          <MenuRadioGroup
            value={preferences.rowShowChildThreads}
            onValueChange={(next) => {
              if (
                CHILD_THREAD_DISPLAY_OPTIONS.includes(
                  next as ChildThreadDisplayMode,
                )
              ) {
                onPatchAppearance({ rowShowChildThreads: next });
              }
            }}
          >
            {CHILD_THREAD_DISPLAY_OPTIONS.map((option) => (
              <MenuRadioItem
                key={option}
                value={option}
                label={CHILD_THREAD_LABELS[option]}
              />
            ))}
          </MenuRadioGroup>
          {capabilities.defaultChildExpansionApplicable ? (
            <>
              <MenuSeparator />
              <MenuLabel>Child default state</MenuLabel>
              <MenuRadioGroup
                value={
                  preferences.defaultChildrenExpanded ? "expanded" : "collapsed"
                }
                onValueChange={(next) => {
                  if (
                    CHILD_EXPANSION_OPTIONS.includes(
                      next as ChildExpansionOption,
                    )
                  ) {
                    onPatchAppearance({ defaultChildExpansion: next });
                  }
                }}
              >
                {CHILD_EXPANSION_OPTIONS.map((option) => (
                  <MenuRadioItem
                    key={option}
                    value={option}
                    label={CHILD_EXPANSION_LABELS[option]}
                  />
                ))}
              </MenuRadioGroup>
            </>
          ) : null}
          <MenuSeparator />
          <MenuLabel>Device badge</MenuLabel>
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
                label={HOST_BADGE_LABELS[option]}
              />
            ))}
          </MenuRadioGroup>
        </MenuSub>

        <MenuSub
          label="Features & worktree labels"
          icon="GitBranch"
          hint={WORKTREE_LABEL_LABELS[preferences.worktreeLabel]}
        >
          <MenuCheckboxItem
            label="Feature repo count pill"
            checked={preferences.featureRowIcons.repoCount}
            keepOpen
            onSelect={() =>
              toggle(
                "featureRowShowRepoCount",
                preferences.featureRowIcons.repoCount,
              )
            }
          />
          <MenuCheckboxItem
            label="Feature new thread button"
            checked={preferences.featureRowIcons.newThread}
            keepOpen
            onSelect={() =>
              toggle(
                "featureRowShowNewThread",
                preferences.featureRowIcons.newThread,
              )
            }
          />
          <MenuCheckboxItem
            label="Feature Hub button"
            checked={preferences.featureRowIcons.hub}
            keepOpen
            onSelect={() =>
              toggle("featureRowShowHub", preferences.featureRowIcons.hub)
            }
          />
          <MenuCheckboxItem
            label="Feature disclosure chevron"
            checked={preferences.featureRowIcons.disclosure}
            keepOpen
            onSelect={() =>
              toggle(
                "featureRowShowDisclosure",
                preferences.featureRowIcons.disclosure,
              )
            }
          />
          <MenuSeparator />
          <MenuLabel>Worktree label style</MenuLabel>
          <MenuRadioGroup
            value={preferences.worktreeLabel}
            onValueChange={(next) => {
              if (
                WORKTREE_LABEL_OPTIONS.includes(next as WorktreeLabelOption)
              ) {
                onPatchAppearance({ worktreeLabel: next });
              }
            }}
          >
            {WORKTREE_LABEL_OPTIONS.map((option) => (
              <MenuRadioItem
                key={option}
                value={option}
                label={WORKTREE_LABEL_LABELS[option]}
              />
            ))}
          </MenuRadioGroup>
        </MenuSub>
      </MenuSub>
    </>
  );
}
