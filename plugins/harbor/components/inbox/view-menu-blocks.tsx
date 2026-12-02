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
  DEFAULT_STORED_ROW_LAYOUT,
  findSidebarRowItemPlacement,
  isSidebarRowCompact,
  isSidebarRowItemVisible,
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
  storedSidebarRowLayout,
  toggleSidebarRowItemVisibility,
  type SidebarRowItemForm,
  type SidebarRowItemId,
  type SidebarRowLayout,
} from "@/lib/domain/thread-row-layout";
import {
  findSidebarSectionPlacement,
  isSidebarSectionVisible,
  moveSidebarSection,
  setSidebarSectionForm,
  setSidebarSectionVisible,
  storedSidebarSectionLayout,
  type SidebarSectionLayout,
} from "@/lib/domain/sidebar-section-layout";
import {
  SIDEBAR_TEXT_SIZE_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  type AppearanceKey,
  type SidebarMode,
  type SidebarTextSize,
  type WorktreeGroupingMode,
} from "@/lib/schemas/settings";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";
import { cn } from "@/lib/ui/utils";

const TEXT_SIZE_SHORT_LABELS: Readonly<Record<SidebarTextSize, string>> = {
  compact: "Compact",
  default: "Default",
  large: "Large",
};

const WORKTREE_GROUPING_SHORT_LABELS: Readonly<
  Record<WorktreeGroupingMode, string>
> = {
  "multi-only": "Multi",
  always: "Always",
  flat: "Flat",
};

type QuickPinnedChoice = "all-top" | "tab-top" | "tab-stream" | "off";
type QuickFeaturesChoice = "always" | "auto" | "off";
type QuickModeBarChoice = "full" | "compact" | "off";

const QUICK_ONE_LINE_LAYOUT = resolveSidebarRowLayout({
  top: [
    "status:dot",
    "pin",
    "title:truncate",
    "spacer",
    "host:remote",
    "diff",
    "pullRequest",
    "children:tree",
    "time:smart",
  ],
  middle: [],
  bottom: [],
  hidden: [
    "project:cross-project",
    "branch:wide",
    "conflict",
    "subagents",
    "provider",
  ],
  keep: [],
});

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
  userPresets,
  activePresetMatch,
  dirtyUserPreset,
  onApplyPreset,
  onRequestSavePreset,
  onUpdateUserPreset,
  onClosePopover,
}: {
  readonly sidebarMode?: SidebarMode;
  readonly userPresets: readonly UserSidebarPreset[];
  readonly activePresetMatch: ActivePresetMatch;
  readonly dirtyUserPreset: UserSidebarPreset | null;
  readonly onApplyPreset: (presetId: string) => void;
  readonly onChangeSidebarMode?: (mode: SidebarMode) => void;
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
 * High-frequency sidebar and row-token controls mapped cleanly onto
 * `sidebarRowLayout` without legacy shims, linking to Full Studio for drag-and-drop.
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
  const rowLayout = preferences.sidebarRowLayout;
  const saveRowLayout = (next: SidebarRowLayout) => {
    onPatchAppearance({ sidebarRowLayout: storedSidebarRowLayout(next) });
  };

  const sectionLayout = preferences.sidebarSectionLayout;
  const saveSectionLayout = (next: SidebarSectionLayout) => {
    onPatchAppearance({
      sidebarSectionLayout: storedSidebarSectionLayout(next),
    });
  };

  const toggleContainer = (key: AppearanceKey, current: boolean) => {
    onPatchAppearance({ [key]: !current });
  };

  const pinnedPlacement = findSidebarSectionPlacement(sectionLayout, "pinned");
  const pinnedChoice: QuickPinnedChoice =
    pinnedPlacement.zone === "hidden"
      ? "off"
      : pinnedPlacement.token.form === "active-group"
        ? pinnedPlacement.zone === "before" || pinnedPlacement.zone === "after"
          ? "tab-stream"
          : "tab-top"
        : "all-top";

  const applyPinnedChoice = (choice: QuickPinnedChoice) => {
    if (choice === "off") {
      saveSectionLayout(setSidebarSectionVisible(sectionLayout, "pinned", false));
      return;
    }
    const targetZone = choice === "tab-stream" ? "before" : "top";
    const targetForm = choice === "all-top" ? "all-groups" : "active-group";
    const moved =
      pinnedPlacement.zone === targetZone
        ? sectionLayout
        : moveSidebarSection(
            sectionLayout,
            "pinned",
            targetZone,
            targetZone === "top" ? Math.min(1, sectionLayout.top.length) : 0,
          );
    saveSectionLayout(setSidebarSectionForm(moved, "pinned", targetForm));
  };

  const featuresPlacement = findSidebarSectionPlacement(
    sectionLayout,
    "featuresSwitch",
  );
  const featuresChoice: QuickFeaturesChoice =
    featuresPlacement.zone === "hidden"
      ? "off"
      : featuresPlacement.token.form === "auto"
        ? "auto"
        : "always";

  const applyFeaturesChoice = (choice: QuickFeaturesChoice) => {
    if (choice === "off") {
      saveSectionLayout(
        setSidebarSectionVisible(sectionLayout, "featuresSwitch", false),
      );
      return;
    }
    const visibleLayout = setSidebarSectionVisible(
      sectionLayout,
      "featuresSwitch",
      true,
    );
    saveSectionLayout(setSidebarSectionForm(visibleLayout, "featuresSwitch", choice));
  };

  const modeBarPlacement = findSidebarSectionPlacement(
    sectionLayout,
    "modeSwitcher",
  );
  const modeBarChoice: QuickModeBarChoice =
    modeBarPlacement.zone === "hidden"
      ? "off"
      : modeBarPlacement.token.form === "compact"
        ? "compact"
        : "full";

  const applyModeBarChoice = (choice: QuickModeBarChoice) => {
    if (choice === "off") {
      saveSectionLayout(
        setSidebarSectionVisible(sectionLayout, "modeSwitcher", false),
      );
      return;
    }
    const visibleLayout = setSidebarSectionVisible(
      sectionLayout,
      "modeSwitcher",
      true,
    );
    saveSectionLayout(setSidebarSectionForm(visibleLayout, "modeSwitcher", choice));
  };

  const compactRow = isSidebarRowCompact(rowLayout);
  const statusPlacement = findSidebarRowItemPlacement(rowLayout, "status");
  const statusChoice: "dot" | "icon" | "off" = !statusPlacement.visible
    ? "off"
    : statusPlacement.form === "icon"
      ? "icon"
      : "dot";

  const timePlacement = findSidebarRowItemPlacement(rowLayout, "time");
  const timeChoice: "smart" | "always" | "time-only" =
    timePlacement.form === "always"
      ? "always"
      : timePlacement.form === "time-only"
        ? "time-only"
        : "smart";

  const childrenPlacement = findSidebarRowItemPlacement(rowLayout, "children");
  const childrenChoice: "tree" | "chip" | "off" = !childrenPlacement.visible
    ? "off"
    : childrenPlacement.form === "chip"
      ? "chip"
      : "tree";

  const hostPlacement = findSidebarRowItemPlacement(rowLayout, "host");
  const hostChoice: "remote" | "always" | "icon" | "off" = !hostPlacement.visible
    ? "off"
    : hostPlacement.form === "icon"
      ? "icon"
      : hostPlacement.form === "always"
        ? "always"
        : "remote";

  const toggleRowToken = (
    id: Exclude<SidebarRowItemId, "spacer" | "title">,
    preferredLine: "top" | "bottom" = "bottom",
  ) => {
    saveRowLayout(
      toggleSidebarRowItemVisibility(
        rowLayout,
        id,
        !isSidebarRowItemVisible(rowLayout, id),
        preferredLine,
      ),
    );
  };

  const setTokenFormOrLine = (
    id: Exclude<SidebarRowItemId, "spacer" | "title">,
    next: string,
    defaultLine: "top" | "bottom",
  ) => {
    if (next === "off") {
      saveRowLayout(
        moveSidebarRowToken(rowLayout, id, "hidden", Number.POSITIVE_INFINITY),
      );
      return;
    }
    const placement = findSidebarRowItemPlacement(rowLayout, id);
    const ensured = placement.visible
      ? rowLayout
      : toggleSidebarRowItemVisibility(rowLayout, id, true, defaultLine);
    saveRowLayout(
      setSidebarRowTokenForm(ensured, id, next as SidebarRowItemForm),
    );
  };

  const sameHeight = rowLayout.keepLines.length > 0;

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
        value={compactRow ? "compact" : "detailed"}
        options={["compact", "detailed"] as const}
        labels={{ compact: "1-line", detailed: "Multi-line" }}
        onChange={(next) =>
          saveRowLayout(
            next === "compact"
              ? QUICK_ONE_LINE_LAYOUT
              : resolveSidebarRowLayout(DEFAULT_STORED_ROW_LAYOUT),
          )
        }
      />

      <QuickSegmentedRow
        label="Row height"
        value={sameHeight ? "same" : "fit"}
        options={["fit", "same"] as const}
        labels={{ fit: "Fit each", same: "Same height" }}
        onChange={(next) =>
          saveRowLayout(
            setSidebarRowLineKept(
              setSidebarRowLineKept(rowLayout, "middle", next === "same"),
              "bottom",
              next === "same",
            ),
          )
        }
      />

      <QuickSegmentedRow
        label="Status indicator"
        value={statusChoice}
        options={["dot", "icon", "off"] as const}
        labels={{ dot: "Dot", icon: "Icon", off: "Hidden" }}
        onChange={(next) =>
          setTokenFormOrLine(
            "status",
            next,
            "top",
          )
        }
      />

      <QuickSegmentedRow
        label="Trailing status text"
        value={timeChoice}
        options={["smart", "always", "time-only"] as const}
        labels={{ smart: "Smart", always: "Always", "time-only": "Time only" }}
        onChange={(next) => setTokenFormOrLine("time", next, "top")}
      />

      <QuickSegmentedRow
        label="Child threads"
        value={childrenChoice}
        options={["tree", "chip", "off"] as const}
        labels={{ tree: "Tree", chip: "Count", off: "Hidden" }}
        onChange={(next) => setTokenFormOrLine("children", next, "bottom")}
      />

      <QuickSegmentedRow
        label="Machine badge"
        value={hostChoice}
        options={["remote", "always", "icon", "off"] as const}
        labels={{ remote: "Remote", always: "All", icon: "Icon", off: "Off" }}
        note={capabilities.remoteHostNote}
        onChange={(next) => setTokenFormOrLine("host", next, "bottom")}
      />

      <div className="space-y-1.5">
        <span className="block text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          Row tokens
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          <QuickToggleChip
            label="Branch pill"
            checked={isSidebarRowItemVisible(rowLayout, "branch")}
            onToggle={() => toggleRowToken("branch")}
          />
          <QuickToggleChip
            label="Diff counts"
            checked={isSidebarRowItemVisible(rowLayout, "diff")}
            onToggle={() => toggleRowToken("diff")}
          />
          <QuickToggleChip
            label="PR badge"
            checked={isSidebarRowItemVisible(rowLayout, "pullRequest")}
            onToggle={() => toggleRowToken("pullRequest")}
          />
          <QuickToggleChip
            label="AI provider"
            checked={isSidebarRowItemVisible(rowLayout, "provider")}
            onToggle={() => toggleRowToken("provider")}
          />
          <QuickToggleChip
            label="Subagents"
            checked={isSidebarRowItemVisible(rowLayout, "subagents")}
            onToggle={() => toggleRowToken("subagents")}
          />
          <QuickToggleChip
            label="Pin badge"
            checked={isSidebarRowItemVisible(rowLayout, "pin")}
            onToggle={() => toggleRowToken("pin", "top")}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <span className="block text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          Sidebar blocks
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          <QuickToggleChip
            label="Group tabs"
            checked={isSidebarSectionVisible(sectionLayout, "groupTabs")}
            onToggle={() =>
              saveSectionLayout(
                setSidebarSectionVisible(
                  sectionLayout,
                  "groupTabs",
                  !isSidebarSectionVisible(sectionLayout, "groupTabs"),
                ),
              )
            }
          />
          <QuickToggleChip
            label="Group headers"
            checked={preferences.showGroupHeaders}
            onToggle={() =>
              toggleContainer("showGroupHeaders", preferences.showGroupHeaders)
            }
          />
          <QuickToggleChip
            label="Active strip"
            checked={isSidebarSectionVisible(sectionLayout, "working")}
            disabled={!capabilities.showWorkingSectionApplicable}
            onToggle={() =>
              saveSectionLayout(
                setSidebarSectionVisible(
                  sectionLayout,
                  "working",
                  !isSidebarSectionVisible(sectionLayout, "working"),
                ),
              )
            }
          />
          <QuickToggleChip
            label="Snoozed shelf"
            checked={isSidebarSectionVisible(sectionLayout, "snoozed")}
            onToggle={() =>
              saveSectionLayout(
                setSidebarSectionVisible(
                  sectionLayout,
                  "snoozed",
                  !isSidebarSectionVisible(sectionLayout, "snoozed"),
                ),
              )
            }
          />
          <QuickToggleChip
            label="Settled shelf"
            checked={isSidebarSectionVisible(sectionLayout, "settled")}
            onToggle={() =>
              saveSectionLayout(
                setSidebarSectionVisible(
                  sectionLayout,
                  "settled",
                  !isSidebarSectionVisible(sectionLayout, "settled"),
                ),
              )
            }
          />
          <QuickToggleChip
            label="Bulk select icon"
            checked={preferences.showBulkSelectButton}
            onToggle={() =>
              toggleContainer(
                "showBulkSelectButton",
                preferences.showBulkSelectButton,
              )
            }
          />
        </div>
      </div>

      <QuickSegmentedRow
        label="Pinned section"
        value={pinnedChoice}
        options={["all-top", "tab-top", "tab-stream", "off"] as const}
        labels={{
          "all-top": "All · Top",
          "tab-top": "Tab · Top",
          "tab-stream": "Tab · Stream",
          off: "Hidden",
        }}
        disabled={!capabilities.showPinnedSectionApplicable}
        note={capabilities.showPinnedSectionNote}
        onChange={applyPinnedChoice}
      />

      <QuickSegmentedRow
        label="Mode bar"
        value={modeBarChoice}
        options={["full", "compact", "off"] as const}
        labels={{ full: "Full", compact: "Compact", off: "Hidden" }}
        onChange={applyModeBarChoice}
      />

      <QuickSegmentedRow
        label="Features module"
        value={featuresChoice}
        options={["always", "auto", "off"] as const}
        labels={{ always: "Always", auto: "Auto", off: "Hidden" }}
        onChange={applyFeaturesChoice}
      />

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

      <button
        type="button"
        onClick={onOpenFullStudio}
        className="flex h-8 w-full items-center justify-between rounded-lg border border-border/70 bg-muted/30 px-2.5 text-xs font-medium text-foreground hover:bg-muted/60"
      >
        <span>Arrange sidebar & row blocks in Full Studio</span>
        <Icon name="ArrowRight" className="size-3.5 text-muted-foreground" aria-hidden />
      </button>
    </div>
  );
}
