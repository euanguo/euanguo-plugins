import { Icon } from "@bb-ui/icon";
import { SIDEBAR_MODE_LABELS } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  SIDEBAR_PRESETS,
  diffPresetBlocks,
  extractPresetBlocksFromPreferences,
  type ActivePresetMatch,
  type SidebarElementCapabilities,
} from "@/lib/domain/sidebar-presets";
import {
  CHILD_THREAD_DISPLAY_OPTIONS,
  FEATURES_SURFACE_MODES,
  HOST_BADGE_MODES,
  ROW_STATUS_LABEL_MODES,
  SIDEBAR_MODES,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  STATUS_DISPLAY_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  type AppearanceKey,
  type ChildThreadDisplayMode,
  type FeaturesSurfaceMode,
  type HostBadgeMode,
  type RowDensity,
  type RowStatusLabelMode,
  type SidebarMode,
  type SidebarTextSize,
  type StatusDisplay,
  type WorktreeGroupingMode,
} from "@/lib/schemas/settings";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";
import { cn } from "@/lib/ui/utils";

const TEXT_SIZE_SHORT_LABELS: Readonly<Record<SidebarTextSize, string>> = {
  compact: "Compact",
  default: "Default",
  large: "Large",
};

const ROW_DENSITY_SHORT_LABELS: Readonly<Record<RowDensity, string>> = {
  compact: "Compact",
  detailed: "Detailed",
};

const STATUS_DISPLAY_SHORT_LABELS: Readonly<Record<StatusDisplay, string>> = {
  dot: "Dot",
  icon: "Icon",
  off: "Hidden",
};

const ROW_STATUS_SHORT_LABELS: Readonly<Record<RowStatusLabelMode, string>> = {
  smart: "Smart",
  always: "Always",
  off: "Time only",
};

const WORKTREE_GROUPING_SHORT_LABELS: Readonly<
  Record<WorktreeGroupingMode, string>
> = {
  "multi-only": "Multi",
  always: "Always",
  flat: "Flat",
};

const CHILD_THREAD_SHORT_LABELS: Readonly<
  Record<ChildThreadDisplayMode, string>
> = {
  tree: "Tree",
  "chip-only": "Count",
  off: "Hidden",
};

const FEATURES_SURFACE_SHORT_LABELS: Readonly<
  Record<FeaturesSurfaceMode, string>
> = {
  auto: "Auto",
  always: "Always",
  off: "Off",
};

const HOST_BADGE_SHORT_LABELS: Readonly<Record<HostBadgeMode, string>> = {
  off: "Off",
  "remote-only": "Remote",
  always: "All",
};

function QuickSegmentedRow<T extends string>({
  label,
  value,
  options,
  labels,
  disabled = false,
  note,
  quickFixLabel,
  onQuickFix,
  onChange,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly T[];
  readonly labels: Readonly<Record<T, string>>;
  readonly disabled?: boolean;
  readonly note?: string | null;
  readonly quickFixLabel?: string;
  readonly onQuickFix?: () => void;
  readonly onChange: (next: T) => void;
}) {
  return (
    <div className={cn("space-y-1.5", disabled && "opacity-65")}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">{label}</span>
        {disabled && quickFixLabel && onQuickFix ? (
          <button
            type="button"
            onClick={onQuickFix}
            className="text-2xs font-medium text-primary hover:underline"
          >
            {quickFixLabel}
          </button>
        ) : null}
      </div>
      <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5">
        {options.map((option) => {
          const selected = option === value;
          return (
            <button
              key={option}
              type="button"
              disabled={disabled}
              aria-pressed={selected}
              onClick={() => {
                if (!disabled && !selected) onChange(option);
              }}
              className={cn(
                "h-7 rounded-md px-2 text-xs font-medium transition-colors",
                selected
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {labels[option]}
            </button>
          );
        })}
      </div>
      {note ? <p className="text-2xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function QuickToggleChip({
  label,
  checked,
  disabled = false,
  onToggle,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={checked}
      onClick={() => {
        if (!disabled) onToggle();
      }}
      className={cn(
        "flex h-8 items-center justify-between gap-2 rounded-lg border px-2.5 text-left text-xs transition-colors",
        checked
          ? "border-primary/45 bg-primary/8 font-medium text-foreground"
          : "border-border/60 bg-background text-muted-foreground hover:border-border hover:text-foreground",
        disabled && "cursor-not-allowed opacity-55",
      )}
    >
      <span className="truncate">{label}</span>
      <span
        aria-hidden
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded border text-2xs",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-border/80 bg-muted/40 text-transparent",
        )}
      >
        <Icon name="Check" className="size-2.5" />
      </span>
    </button>
  );
}

export function resolvePresetSummaryLabel(input: {
  readonly activePresetMatch: ActivePresetMatch;
  readonly userPresets: readonly UserSidebarPreset[];
  readonly lastAppliedPresetId: string | null;
  readonly preferences: HarborPreferences;
}): {
  readonly label: string;
  readonly diffCount: number;
  readonly dirtyUserPreset: UserSidebarPreset | null;
} {
  const { activePresetMatch, userPresets, lastAppliedPresetId, preferences } =
    input;
  if (activePresetMatch.kind === "user") {
    return {
      label: activePresetMatch.preset.name,
      diffCount: 0,
      dirtyUserPreset: null,
    };
  }
  if (activePresetMatch.kind === "builtin") {
    return {
      label: activePresetMatch.preset.label,
      diffCount: 0,
      dirtyUserPreset: null,
    };
  }
  const currentBlocks = extractPresetBlocksFromPreferences(preferences);
  const dirtyUserPreset =
    lastAppliedPresetId !== null
      ? (userPresets.find((preset) => preset.id === lastAppliedPresetId) ?? null)
      : null;
  if (dirtyUserPreset !== null) {
    return {
      label: dirtyUserPreset.name,
      diffCount: diffPresetBlocks(
        currentBlocks,
        dirtyUserPreset.snapshot.blocks,
      ).length,
      dirtyUserPreset,
    };
  }
  const dirtyBuiltin =
    lastAppliedPresetId !== null
      ? (SIDEBAR_PRESETS.find((preset) => preset.id === lastAppliedPresetId) ??
        null)
      : null;
  if (dirtyBuiltin !== null) {
    return {
      label: dirtyBuiltin.label,
      diffCount: diffPresetBlocks(currentBlocks, dirtyBuiltin.appearance)
        .length,
      dirtyUserPreset: null,
    };
  }
  return {
    label: "Custom",
    diffCount: 0,
    dirtyUserPreset: null,
  };
}

/**
 * Presets + layout mode tab inside the Quick Composer Popover.
 */
export function ViewMenuPresetsTab({
  sidebarMode,
  userPresets,
  activePresetMatch,
  dirtyUserPreset,
  onApplyPreset,
  onChangeSidebarMode,
  onRequestSavePreset,
  onUpdateUserPreset,
  onClosePopover,
}: {
  readonly sidebarMode: SidebarMode;
  readonly userPresets: readonly UserSidebarPreset[];
  readonly activePresetMatch: ActivePresetMatch;
  readonly dirtyUserPreset: UserSidebarPreset | null;
  readonly onApplyPreset: (presetId: string) => void;
  readonly onChangeSidebarMode: (mode: SidebarMode) => void;
  readonly onRequestSavePreset: () => void;
  readonly onUpdateUserPreset?: (preset: UserSidebarPreset) => void;
  readonly onClosePopover: () => void;
}) {
  const activePresetId =
    activePresetMatch.kind === "user" || activePresetMatch.kind === "builtin"
      ? activePresetMatch.preset.id
      : "";

  return (
    <div className="space-y-3">
      <QuickSegmentedRow
        label="Layout mode"
        value={sidebarMode}
        options={SIDEBAR_MODES}
        labels={SIDEBAR_MODE_LABELS}
        onChange={onChangeSidebarMode}
      />

      {userPresets.length > 0 ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              My presets
            </span>
            {dirtyUserPreset !== null && onUpdateUserPreset !== undefined ? (
              <button
                type="button"
                onClick={() => onUpdateUserPreset(dirtyUserPreset)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-medium text-primary hover:bg-primary/10"
              >
                <Icon name="Edit" className="size-2.5" aria-hidden />
                <span>Update “{dirtyUserPreset.name}”</span>
              </button>
            ) : null}
          </div>
          <div className="space-y-1">
            {userPresets.map((preset) => {
              const selected = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onApplyPreset(preset.id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors",
                    selected
                      ? "border-primary/50 bg-primary/8 text-foreground"
                      : "border-border/60 bg-background hover:border-border hover:bg-muted/40",
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-foreground">
                      {preset.name}
                    </div>
                    <div className="text-2xs text-muted-foreground">
                      {SIDEBAR_MODE_LABELS[preset.snapshot.sidebarMode]}
                    </div>
                  </div>
                  {selected ? (
                    <Icon
                      name="Check"
                      className="size-3.5 shrink-0 text-primary"
                      aria-hidden
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <span className="block text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          Built-in presets
        </span>
        <div className="space-y-1.5">
          {SIDEBAR_PRESETS.map((preset) => {
            const selected = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onApplyPreset(preset.id)}
                className={cn(
                  "flex w-full items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors",
                  selected
                    ? "border-primary/50 bg-primary/8"
                    : "border-border/60 bg-background hover:border-border hover:bg-muted/40",
                )}
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-foreground">
                      {preset.label}
                    </span>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                      {SIDEBAR_MODE_LABELS[preset.sidebarMode]}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-2xs leading-snug text-muted-foreground">
                    {preset.tagline}
                  </p>
                </div>
                {selected ? (
                  <Icon
                    name="Check"
                    className="mt-0.5 size-3.5 shrink-0 text-primary"
                    aria-hidden
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          onClosePopover();
          onRequestSavePreset();
        }}
        className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/80 bg-muted/20 px-3 text-xs font-medium text-foreground hover:border-border hover:bg-muted/50"
      >
        <Icon name="Plus" className="size-3.5" aria-hidden />
        <span>Save current as preset…</span>
      </button>
    </div>
  );
}

/**
 * High-frequency building-block controls surfaced cleanly in one flat tab.
 */
export function ViewMenuBlocksTab({
  preferences,
  capabilities,
  onPatchAppearance,
  onChangeSidebarMode,
  onOpenFullStudio,
}: {
  readonly preferences: HarborPreferences;
  readonly capabilities: SidebarElementCapabilities;
  readonly onPatchAppearance: (
    patch: Partial<Record<AppearanceKey, unknown>>,
  ) => void;
  readonly onChangeSidebarMode: (mode: SidebarMode) => void;
  readonly onOpenFullStudio: () => void;
}) {
  const toggle = (key: AppearanceKey, current: boolean) => {
    onPatchAppearance({ [key]: !current });
  };

  return (
    <div className="space-y-3">
      <QuickSegmentedRow
        label="Text size"
        value={preferences.sidebarTextSize}
        options={SIDEBAR_TEXT_SIZE_OPTIONS}
        labels={TEXT_SIZE_SHORT_LABELS}
        onChange={(sidebarTextSize) => onPatchAppearance({ sidebarTextSize })}
      />

      <QuickSegmentedRow
        label="Row density"
        value={preferences.rowDensity}
        options={["compact", "detailed"] as const}
        labels={ROW_DENSITY_SHORT_LABELS}
        onChange={(rowDensity) => onPatchAppearance({ rowDensity })}
      />

      <QuickSegmentedRow
        label="Status indicator"
        value={preferences.statusDisplay}
        options={STATUS_DISPLAY_OPTIONS}
        labels={STATUS_DISPLAY_SHORT_LABELS}
        onChange={(statusDisplay) => onPatchAppearance({ statusDisplay })}
      />

      <QuickSegmentedRow
        label="Trailing status text"
        value={preferences.rowStatusLabel}
        options={ROW_STATUS_LABEL_MODES}
        labels={ROW_STATUS_SHORT_LABELS}
        onChange={(rowStatusLabel) => onPatchAppearance({ rowStatusLabel })}
      />

      <div className="space-y-1.5">
        <span className="block text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          Regions & sections
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          <QuickToggleChip
            label="Group tabs"
            checked={preferences.showGroupTabs}
            onToggle={() => toggle("showGroupTabs", preferences.showGroupTabs)}
          />
          <QuickToggleChip
            label="Group headers"
            checked={preferences.showGroupHeaders}
            onToggle={() =>
              toggle("showGroupHeaders", preferences.showGroupHeaders)
            }
          />
          <QuickToggleChip
            label="Pinned section"
            checked={preferences.showPinnedSection}
            disabled={!capabilities.showPinnedSectionApplicable}
            onToggle={() =>
              toggle("showPinnedSection", preferences.showPinnedSection)
            }
          />
          <QuickToggleChip
            label="Active strip"
            checked={preferences.showWorkingSection}
            disabled={!capabilities.showWorkingSectionApplicable}
            onToggle={() =>
              toggle("showWorkingSection", preferences.showWorkingSection)
            }
          />
          <QuickToggleChip
            label="Parked shelves"
            checked={preferences.showParkedShelves}
            onToggle={() =>
              toggle("showParkedShelves", preferences.showParkedShelves)
            }
          />
          <QuickToggleChip
            label="Bottom mode bar"
            checked={preferences.showModeSwitcher}
            onToggle={() =>
              toggle("showModeSwitcher", preferences.showModeSwitcher)
            }
          />
        </div>
      </div>

      <QuickSegmentedRow
        label="Worktree hierarchy"
        value={preferences.worktreeGrouping}
        options={WORKTREE_GROUPING_OPTIONS}
        labels={WORKTREE_GROUPING_SHORT_LABELS}
        disabled={!capabilities.worktreeGroupingApplicable}
        note={capabilities.worktreeGroupingNote}
        quickFixLabel="Switch to Tree"
        onQuickFix={() => onChangeSidebarMode("threads")}
        onChange={(worktreeGrouping) => onPatchAppearance({ worktreeGrouping })}
      />

      <QuickSegmentedRow
        label="Features cockpit"
        value={preferences.showFeaturesSurface}
        options={FEATURES_SURFACE_MODES}
        labels={FEATURES_SURFACE_SHORT_LABELS}
        onChange={(showFeaturesSurface) =>
          onPatchAppearance({ showFeaturesSurface })
        }
      />

      <QuickSegmentedRow
        label="Child threads"
        value={preferences.rowShowChildThreads}
        options={CHILD_THREAD_DISPLAY_OPTIONS}
        labels={CHILD_THREAD_SHORT_LABELS}
        onChange={(rowShowChildThreads) =>
          onPatchAppearance({ rowShowChildThreads })
        }
      />

      <QuickSegmentedRow
        label="Machine badge"
        value={preferences.rowHostDisplay}
        options={HOST_BADGE_MODES}
        labels={HOST_BADGE_SHORT_LABELS}
        note={capabilities.remoteHostNote}
        onChange={(rowHostDisplay) => onPatchAppearance({ rowHostDisplay })}
      />

      <div className="space-y-1.5">
        <span className="block text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          Row details
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          <QuickToggleChip
            label="Branch pill"
            checked={preferences.rowShowBranch}
            onToggle={() => toggle("rowShowBranch", preferences.rowShowBranch)}
          />
          <QuickToggleChip
            label="Diff counts"
            checked={preferences.rowShowDiffCounts}
            onToggle={() =>
              toggle("rowShowDiffCounts", preferences.rowShowDiffCounts)
            }
          />
          <QuickToggleChip
            label="PR badge"
            checked={preferences.rowShowPullRequest}
            onToggle={() =>
              toggle("rowShowPullRequest", preferences.rowShowPullRequest)
            }
          />
          <QuickToggleChip
            label="Agent provider"
            checked={preferences.rowShowProvider}
            onToggle={() =>
              toggle("rowShowProvider", preferences.rowShowProvider)
            }
          />
          <QuickToggleChip
            label="Subagent count"
            checked={preferences.rowShowSubagents}
            onToggle={() =>
              toggle("rowShowSubagents", preferences.rowShowSubagents)
            }
          />
          <QuickToggleChip
            label="Hover preview"
            checked={preferences.enableHoverPreview}
            onToggle={() =>
              toggle("enableHoverPreview", preferences.enableHoverPreview)
            }
          />
        </div>
      </div>

      <button
        type="button"
        onClick={onOpenFullStudio}
        className="flex h-8 w-full items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-2.5 text-xs font-medium text-foreground hover:bg-muted/60"
      >
        <span>Edit all 44 blocks with live preview</span>
        <Icon name="ArrowRight" className="size-3.5 text-muted-foreground" aria-hidden />
      </button>
    </div>
  );
}
