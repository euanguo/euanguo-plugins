import { useId } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import {
  QUICK_DIFF_DISPLAY_LABELS,
  QUICK_HOST_SCOPE_LABELS,
  QUICK_HOST_STYLE_LABELS,
  ViewMenuWorkspaceBlocks,
} from "@/components/inbox/view-menu-workspace-blocks";
import type { AppearanceKey } from "@/lib/domain/appearance";
import {
  DIFF_DISPLAY_MODES,
  HOST_BADGE_SCOPES,
  HOST_BADGE_STYLES,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  type SidebarMode,
  type SidebarTextSize,
  type WorktreeGroupingMode,
} from "@/lib/domain/constants";
import { applyHostAxesToLayout, hostAxesFromLayout } from "@/lib/domain/host-identity";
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
  findSidebarSectionPlacement,
  isSidebarSectionVisible,
  setSidebarSectionVisible,
  storedSidebarSectionLayout,
  type SidebarSectionLayout,
} from "@/lib/domain/sidebar-section-layout";
import {
  DEFAULT_STORED_ROW_LAYOUT,
  findSidebarRowItemPlacement,
  isSidebarRowCompact,
  isSidebarRowItemVisible,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  storedSidebarRowLayout,
  toggleSidebarRowItemVisibility,
  type SidebarRowItemId,
  type SidebarRowLayout,
} from "@/lib/domain/thread-row-layout";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";
import {
  applyPinnedChoiceLayout,
  applyRowTokenChoice,
  applySectionVisibilityForm,
  QUICK_ONE_LINE_LAYOUT,
  readPinnedChoice,
  type QuickFeaturesChoice,
  type QuickModeBarChoice,
  type QuickPinnedChoice,
} from "@/lib/ui/appearance-controls";
import { cn } from "@/lib/ui/utils";

const TEXT_SIZE_LABELS: Readonly<Record<SidebarTextSize, string>> = {
  compact: "Compact",
  default: "Default",
  large: "Large",
};
const GROUPING_LABELS: Readonly<Record<WorktreeGroupingMode, string>> = {
  "multi-only": "Multi",
  always: "Always",
  flat: "Flat",
};

export function QuickSegmentedRow<T extends string>({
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
  const labelId = useId();
  return (
    <div className={cn("space-y-1", disabled && "opacity-60")}>
      <div className="flex items-center justify-between gap-2">
        <Label id={labelId} className="text-xs font-medium text-foreground">
          {label}
        </Label>
        {disabled && quickFixLabel && onQuickFix ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onQuickFix}
            className="h-auto px-1.5 py-0.5 text-2xs font-medium text-primary hover:bg-primary/10 hover:text-primary"
          >
            {quickFixLabel}
          </Button>
        ) : null}
      </div>
      <ToggleGroup
        type="single"
        value={value}
        aria-labelledby={labelId}
        disabled={disabled}
        onValueChange={(next) => {
          if (next && !disabled && next !== value) onChange(next as T);
        }}
        className="grid w-full auto-cols-fr grid-flow-col gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5"
      >
        {options.map((option) => (
          <ToggleGroupItem
            key={option}
            value={option}
            className="h-auto min-h-6.5 rounded-md px-1.5 py-1 text-2xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-2xs"
          >
            {labels[option]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {note ? (
        <p className="text-2xs leading-snug text-muted-foreground">{note}</p>
      ) : null}
    </div>
  );
}

export function QuickToggleChip({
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
  const id = useId();
  return (
    <Label
      htmlFor={id}
      className={cn(
        "flex h-auto min-h-8 cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors",
        checked
          ? "border-primary/45 bg-primary/8 font-medium text-foreground"
          : "border-border/60 bg-background text-muted-foreground hover:border-border hover:text-foreground",
        disabled && "cursor-not-allowed opacity-55",
      )}
    >
      <span className="truncate">{label}</span>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={() => {
          if (!disabled) onToggle();
        }}
      />
    </Label>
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
  const { activePresetMatch, userPresets, lastAppliedPresetId, preferences } = input;
  if (activePresetMatch.kind === "user")
    return { label: activePresetMatch.preset.name, diffCount: 0, dirtyUserPreset: null };
  if (activePresetMatch.kind === "builtin")
    return { label: activePresetMatch.preset.label, diffCount: 0, dirtyUserPreset: null };
  const currentBlocks = extractPresetBlocksFromPreferences(preferences);
  const dirtyUserPreset =
    lastAppliedPresetId !== null
      ? (userPresets.find((p) => p.id === lastAppliedPresetId) ?? null)
      : null;
  if (dirtyUserPreset)
    return {
      label: dirtyUserPreset.name,
      diffCount: diffPresetBlocks(currentBlocks, dirtyUserPreset.snapshot.blocks).length,
      dirtyUserPreset,
    };
  const dirtyBuiltin =
    lastAppliedPresetId !== null
      ? (SIDEBAR_PRESETS.find((p) => p.id === lastAppliedPresetId) ?? null)
      : null;
  if (dirtyBuiltin)
    return {
      label: dirtyBuiltin.label,
      diffCount: diffPresetBlocks(currentBlocks, dirtyBuiltin.appearance).length,
      dirtyUserPreset: null,
    };
  return { label: "Custom", diffCount: 0, dirtyUserPreset: null };
}

/** Presets + layout mode tab inside the Quick Composer Popover. */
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
            {dirtyUserPreset && onUpdateUserPreset ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onUpdateUserPreset(dirtyUserPreset)}
                className="h-auto gap-1 px-1.5 py-0.5 text-2xs font-medium text-primary hover:bg-primary/10 hover:text-primary"
              >
                <Icon name="Edit" className="size-2.5" aria-hidden />
                <span>Update “{dirtyUserPreset.name}”</span>
              </Button>
            ) : null}
          </div>
          <div className="space-y-1">
            {userPresets.map((preset) => {
              const selected = activePresetId === preset.id;
              return (
                <Button
                  key={preset.id}
                  type="button"
                  variant="outline"
                  aria-pressed={selected}
                  onClick={() => onApplyPreset(preset.id)}
                  className={cn(
                    "h-auto w-full items-center justify-between gap-2 whitespace-normal px-2.5 py-2 text-left font-normal shadow-none",
                    selected
                      ? "border-primary/50 bg-primary/8 text-foreground hover:bg-primary/10"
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
                    <Icon name="Check" className="size-3.5 shrink-0 text-primary" aria-hidden />
                  ) : null}
                </Button>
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
              <Button
                key={preset.id}
                type="button"
                variant="outline"
                aria-pressed={selected}
                onClick={() => onApplyPreset(preset.id)}
                className={cn(
                  "h-auto w-full items-start justify-between gap-2 whitespace-normal px-2.5 py-2 text-left font-normal shadow-none",
                  selected
                    ? "border-primary/50 bg-primary/8 hover:bg-primary/10"
                    : "border-border/60 bg-background hover:border-border hover:bg-muted/40",
                )}
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-foreground">{preset.label}</span>
                    <Badge
                      variant="secondary"
                      className="px-1.5 py-0.5 text-2xs font-normal text-muted-foreground"
                    >
                      {SIDEBAR_MODE_LABELS[preset.sidebarMode]}
                    </Badge>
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
              </Button>
            );
          })}
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          onClosePopover();
          onRequestSavePreset();
        }}
        className="h-auto min-h-8 w-full justify-center gap-1.5 border-dashed border-border/80 bg-muted/20 px-3 py-1.5 text-xs font-medium text-foreground shadow-none hover:border-border hover:bg-muted/50"
      >
        <Icon name="Plus" className="size-3.5" aria-hidden />
        <span>Save current as preset…</span>
      </Button>
    </div>
  );
}

const ROW_TOKEN_TOGGLES: readonly {
  readonly id: Exclude<SidebarRowItemId, "spacer" | "title">;
  readonly label: string;
  readonly line?: "top" | "bottom";
}[] = [
  { id: "branch", label: "Branch pill" },
  { id: "diff", label: "Diff counts" },
  { id: "pullRequest", label: "PR badge" },
  { id: "provider", label: "AI provider" },
  { id: "subagents", label: "Subagents" },
  { id: "pin", label: "Pin badge", line: "top" },
];

const QUICK_SECTION_ITEMS: readonly {
  readonly key: "groupTabs" | "working" | "snoozed" | "settled";
  readonly label: string;
}[] = [
  { key: "groupTabs", label: "Group tabs" },
  { key: "working", label: "Active strip" },
  { key: "snoozed", label: "Snoozed shelf" },
  { key: "settled", label: "Settled shelf" },
];

/** High-frequency sidebar and row-token controls mapped cleanly onto `sidebarRowLayout`. */
export function ViewMenuBlocksTab({
  preferences,
  capabilities,
  onPatchAppearance,
  onChangeSidebarMode,
  onOpenFullStudio,
}: {
  readonly preferences: HarborPreferences;
  readonly capabilities: SidebarElementCapabilities;
  readonly onPatchAppearance: (patch: Partial<Record<AppearanceKey, unknown>>) => void;
  readonly onChangeSidebarMode: (mode: SidebarMode) => void;
  readonly onOpenFullStudio: () => void;
}) {
  const rowLayout = preferences.sidebarRowLayout;
  const sectionLayout = preferences.sidebarSectionLayout;
  const saveRowLayout = (next: SidebarRowLayout) =>
    onPatchAppearance({ sidebarRowLayout: storedSidebarRowLayout(next) });
  const saveSectionLayout = (next: SidebarSectionLayout) =>
    onPatchAppearance({ sidebarSectionLayout: storedSidebarSectionLayout(next) });

  const statusP = findSidebarRowItemPlacement(rowLayout, "status");
  const statusChoice = !statusP.visible ? "off" : statusP.form === "icon" ? "icon" : "dot";
  const timeForm = findSidebarRowItemPlacement(rowLayout, "time").form;
  const timeChoice =
    timeForm === "always" ? "always" : timeForm === "time-only" ? "time-only" : "smart";
  const childrenP = findSidebarRowItemPlacement(rowLayout, "children");
  const childrenChoice = !childrenP.visible ? "off" : childrenP.form === "chip" ? "chip" : "tree";
  const hostAxes = hostAxesFromLayout(rowLayout);
  const isWorkspaces = capabilities.sidebarMode === "workspaces";
  const featP = findSidebarSectionPlacement(sectionLayout, "featuresSwitch");
  const featuresChoice: QuickFeaturesChoice =
    featP.zone === "hidden" ? "off" : featP.token.form === "auto" ? "auto" : "always";
  const modeP = findSidebarSectionPlacement(sectionLayout, "modeSwitcher");
  const modeBarChoice: QuickModeBarChoice =
    modeP.zone === "hidden" ? "off" : modeP.token.form === "compact" ? "compact" : "full";

  const sectionBlocks: readonly {
    readonly key: string;
    readonly label: string;
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly onToggle: () => void;
  }[] = [
    ...QUICK_SECTION_ITEMS.map((item) => {
      const checked = isSidebarSectionVisible(sectionLayout, item.key);
      return {
        key: item.key,
        label: item.label,
        checked,
        disabled: item.key === "working" ? !capabilities.showWorkingSectionApplicable : undefined,
        onToggle: () =>
          saveSectionLayout(setSidebarSectionVisible(sectionLayout, item.key, !checked)),
      };
    }),
    {
      key: "showGroupHeaders",
      label: "Group headers",
      checked: preferences.showGroupHeaders,
      onToggle: () => onPatchAppearance({ showGroupHeaders: !preferences.showGroupHeaders }),
    },
    {
      key: "showBulkSelectButton",
      label: "Bulk select icon",
      checked: preferences.showBulkSelectButton,
      onToggle: () =>
        onPatchAppearance({ showBulkSelectButton: !preferences.showBulkSelectButton }),
    },
  ];

  return (
    <div className="space-y-3">
      <QuickSegmentedRow
        label="Text size"
        value={preferences.sidebarTextSize}
        options={SIDEBAR_TEXT_SIZE_OPTIONS}
        labels={TEXT_SIZE_LABELS}
        onChange={(sidebarTextSize) => onPatchAppearance({ sidebarTextSize })}
      />
      {isWorkspaces ? (
        <ViewMenuWorkspaceBlocks
          preferences={preferences}
          capabilities={capabilities}
          onPatchAppearance={onPatchAppearance}
        />
      ) : (
        <>
          <QuickSegmentedRow
            label="Row density"
            value={isSidebarRowCompact(rowLayout) ? "compact" : "detailed"}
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
            value={rowLayout.keepLines.length > 0 ? "same" : "fit"}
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
            onChange={(next) => saveRowLayout(applyRowTokenChoice(rowLayout, "status", next, "top"))}
          />
          <QuickSegmentedRow
            label="Trailing status text"
            value={timeChoice}
            options={["smart", "always", "time-only"] as const}
            labels={{ smart: "Smart", always: "Always", "time-only": "Time only" }}
            onChange={(next) => saveRowLayout(applyRowTokenChoice(rowLayout, "time", next, "top"))}
          />
          <QuickSegmentedRow
            label="Child threads"
            value={childrenChoice}
            options={["tree", "chip", "off"] as const}
            labels={{ tree: "Tree", chip: "Count", off: "Hidden" }}
            onChange={(next) =>
              saveRowLayout(applyRowTokenChoice(rowLayout, "children", next, "bottom"))
            }
          />
          <QuickSegmentedRow
            label="Machine scope"
            value={hostAxes.scope}
            options={HOST_BADGE_SCOPES}
            labels={QUICK_HOST_SCOPE_LABELS}
            note={capabilities.remoteHostNote}
            onChange={(scope) =>
              saveRowLayout(applyHostAxesToLayout(rowLayout, scope, hostAxes.style, "bottom"))
            }
          />
          <QuickSegmentedRow
            label="Machine style"
            value={hostAxes.style}
            options={HOST_BADGE_STYLES}
            labels={QUICK_HOST_STYLE_LABELS}
            disabled={hostAxes.scope === "off"}
            note={
              hostAxes.scope === "off"
                ? "Set Machine scope to Remote or All to choose Icon vs Name."
                : null
            }
            quickFixLabel="Enable"
            onQuickFix={() =>
              saveRowLayout(
                applyHostAxesToLayout(rowLayout, "remote-only", hostAxes.style, "bottom"),
              )
            }
            onChange={(style) =>
              saveRowLayout(applyHostAxesToLayout(rowLayout, hostAxes.scope, style, "bottom"))
            }
          />
          <QuickSegmentedRow
            label="Diff display"
            value={preferences.diffDisplayMode}
            options={DIFF_DISPLAY_MODES}
            labels={QUICK_DIFF_DISPLAY_LABELS}
            onChange={(diffDisplayMode) => onPatchAppearance({ diffDisplayMode })}
          />

          <div className="space-y-1.5">
            <span className="block text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              Row tokens
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {ROW_TOKEN_TOGGLES.map((t) => (
                <QuickToggleChip
                  key={t.id}
                  label={t.label}
                  checked={isSidebarRowItemVisible(rowLayout, t.id)}
                  onToggle={() =>
                    saveRowLayout(
                      toggleSidebarRowItemVisibility(
                        rowLayout,
                        t.id,
                        !isSidebarRowItemVisible(rowLayout, t.id),
                        t.line ?? "bottom",
                      ),
                    )
                  }
                />
              ))}
            </div>
          </div>
        </>
      )}

      <div className="space-y-1.5">
        <span className="block text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          Sidebar blocks
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          {sectionBlocks.map((b) => (
            <QuickToggleChip
              key={b.key}
              label={b.label}
              checked={b.checked}
              disabled={b.disabled}
              onToggle={b.onToggle}
            />
          ))}
        </div>
      </div>

      <QuickSegmentedRow
        label="Pinned section"
        value={readPinnedChoice(sectionLayout)}
        options={["all-top", "tab-top", "tab-stream", "off"] as const}
        labels={{
          "all-top": "All · Top",
          "tab-top": "Tab · Top",
          "tab-stream": "Tab · Stream",
          off: "Hidden",
        }}
        disabled={!capabilities.showPinnedSectionApplicable}
        note={capabilities.showPinnedSectionNote}
        onChange={(choice: QuickPinnedChoice) =>
          saveSectionLayout(applyPinnedChoiceLayout(sectionLayout, choice))
        }
      />
      <QuickSegmentedRow
        label="Mode bar"
        value={modeBarChoice}
        options={["full", "compact", "off"] as const}
        labels={{ full: "Full", compact: "Compact", off: "Hidden" }}
        onChange={(choice) =>
          saveSectionLayout(applySectionVisibilityForm(sectionLayout, "modeSwitcher", choice))
        }
      />
      <QuickSegmentedRow
        label="Features module"
        value={featuresChoice}
        options={["always", "auto", "off"] as const}
        labels={{ always: "Always", auto: "Auto", off: "Hidden" }}
        onChange={(choice) =>
          saveSectionLayout(applySectionVisibilityForm(sectionLayout, "featuresSwitch", choice))
        }
      />
      <QuickSegmentedRow
        label="Worktree hierarchy"
        value={preferences.worktreeGrouping}
        options={WORKTREE_GROUPING_OPTIONS}
        labels={GROUPING_LABELS}
        disabled={!capabilities.worktreeGroupingApplicable}
        note={capabilities.worktreeGroupingNote}
        quickFixLabel="Switch to Tree"
        onQuickFix={() => onChangeSidebarMode("threads")}
        onChange={(worktreeGrouping) => onPatchAppearance({ worktreeGrouping })}
      />

      <Button
        type="button"
        variant="outline"
        onClick={onOpenFullStudio}
        className="h-auto min-h-8 w-full justify-between border-border/70 bg-muted/30 px-2.5 py-1.5 text-xs font-medium text-foreground shadow-none hover:bg-muted/60"
      >
        <span>Arrange sidebar & row blocks in Full Studio</span>
        <Icon name="ArrowRight" className="size-3.5 text-muted-foreground" aria-hidden />
      </Button>
    </div>
  );
}
