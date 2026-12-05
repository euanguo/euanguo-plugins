import { useMemo, useState } from "react";
import { Button } from "@bb-ui/button";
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
import type { AppearanceKey, AppearanceValues } from "@/lib/domain/appearance";
import type { SidebarMode } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  SIDEBAR_PRESETS,
  diffPresetBlocks,
  extractPresetBlocksFromPreferences,
  resolveSidebarCapabilities,
} from "@/lib/domain/sidebar-presets";
import {
  setSidebarSectionVisible,
  storedSidebarSectionLayout,
} from "@/lib/domain/sidebar-section-layout";
import {
  moveSidebarRowToken,
  setSidebarRowTokenForm,
  storedSidebarRowLayout,
} from "@/lib/domain/thread-row-layout";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";
import {
  CHILD_EXPANSION_SEGMENT_OPTIONS,
  type ControlOption,
  HEADER_TABS_SEGMENT_OPTIONS,
  PROJECT_BADGE_SEGMENT_OPTIONS,
  STUDIO_BOOL_SPECS,
  WORKTREE_GROUPING_SEGMENT_OPTIONS,
  WORKTREE_LABEL_SEGMENT_OPTIONS,
} from "@/lib/ui/appearance-controls";
import type { SidebarElementCapabilities } from "@/lib/domain/sidebar-presets";
import { cn } from "@/lib/ui/utils";

interface SegmentedSpec {
  readonly key: AppearanceKey;
  readonly group: "containers" | "defaults";
  readonly terms: string;
  readonly label: string;
  readonly hint: string;
  readonly options: readonly ControlOption[];
  readonly read: (v: AppearanceValues, p: HarborPreferences) => string;
  readonly disabled?: (c: SidebarElementCapabilities) => boolean;
  readonly resolveHint?: (c: SidebarElementCapabilities) => string | null;
  readonly quickFixLabel?: string;
  readonly onQuickFix?: (ctx: {
    setSidebarMode: (m: SidebarMode) => void;
    preferences: HarborPreferences;
    setAppearance: SettingsSetter;
  }) => void;
}

const SEGMENTED_SPECS: readonly SegmentedSpec[] = [
  {
    key: "worktreeGrouping",
    group: "containers",
    terms: "Worktree hierarchy multi always flat",
    label: "Worktree hierarchy",
    hint: "Keep threads flat under projects, always group under worktrees, or group only with multiple worktrees.",
    options: WORKTREE_GROUPING_SEGMENT_OPTIONS,
    read: (_v, p) => p.worktreeGrouping,
    disabled: (c) => !c.worktreeGroupingApplicable,
    resolveHint: (c) => c.worktreeGroupingNote,
    quickFixLabel: "Switch to Tree mode",
    onQuickFix: ({ setSidebarMode }) => setSidebarMode("threads"),
  },
  {
    key: "projectBadgeDisplay",
    group: "containers",
    terms: "Project badge style icon swatch dot off",
    label: "Project badge style",
    hint: "How project identity icons appear next to project headers.",
    options: PROJECT_BADGE_SEGMENT_OPTIONS,
    read: (_v, p) => p.projectBadgeDisplay,
  },
  {
    key: "worktreeLabel",
    group: "containers",
    terms: "Worktree label format alias branch",
    label: "Worktree label format",
    hint: "How worktree aliases and branches appear in worktree headers and Workspace cards.",
    options: WORKTREE_LABEL_SEGMENT_OPTIONS,
    read: (_v, p) => p.worktreeLabel,
  },
  {
    key: "headerWorkspaceTabs",
    group: "defaults",
    terms: "Header workspace tabs auto always off",
    label: "Header workspace tabs",
    hint: "Top workspace tab strip in the main chat header (Auto shows only when pinned).",
    options: HEADER_TABS_SEGMENT_OPTIONS,
    read: (_v, p) => p.headerWorkspaceTabs,
  },
  {
    key: "defaultChildExpansion",
    group: "defaults",
    terms: "Default subthread expansion expanded collapsed",
    label: "Default subthread expansion",
    hint: "Initial expansion state when the Children block is set to Expandable tree.",
    options: CHILD_EXPANSION_SEGMENT_OPTIONS,
    read: (v) => v.defaultChildExpansion,
    disabled: (c) => !c.defaultChildExpansionApplicable,
    resolveHint: (c) => c.defaultChildExpansionNote,
    quickFixLabel: "Enable Children tree block",
    onQuickFix: ({ preferences, setAppearance }) => {
      const moved = moveSidebarRowToken(
        preferences.sidebarRowLayout,
        "children",
        "bottom",
        Number.POSITIVE_INFINITY,
      );
      setAppearance({
        sidebarRowLayout: storedSidebarRowLayout(setSidebarRowTokenForm(moved, "children", "tree")),
      });
    },
  },
];

/** Container card chrome, gated Features row icons, and tree/workspace defaults. */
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
  const [expandedGroups, setExpandedGroups] = useState<Record<GroupId, boolean>>({
    containers: true,
    features: false,
    defaults: false,
  });

  const capabilities = resolveSidebarCapabilities({ sidebarMode, preferences, hostCount });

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
    return new Set<string>(
      diffPresetBlocks(extractPresetBlocksFromPreferences(preferences), baselineBlocks).map(
        (d) => d.key,
      ),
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

  const chipsFor = (group: "containers" | "features"): ChipBlockItem[] =>
    STUDIO_BOOL_SPECS.filter((spec) => spec.group === group)
      .map((spec): ChipBlockItem => {
        const checked = spec.read(preferences);
        const disabled = spec.isDisabled?.(capabilities) ?? false;
        let quickFixLabel: string | undefined;
        let onQuickFix: (() => void) | undefined;
        if (spec.id === "groupShowIcon" || spec.id === "groupShowRollup") {
          if (!preferences.showGroupHeaders) {
            quickFixLabel = "Show group headers";
            onQuickFix = () => setAppearance({ showGroupHeaders: true });
          }
        } else if (spec.id === "dedupeWorktreeRows") {
          quickFixLabel = "Switch to Tree";
          onQuickFix = () => {
            setSidebarMode("threads");
            if (preferences.worktreeGrouping === "flat")
              setAppearance({ worktreeGrouping: "always" });
          };
        }
        return {
          id: spec.id,
          label: spec.label,
          hint: spec.resolveHint?.(capabilities) ?? spec.hint,
          checked,
          disabled,
          changed: changedKeys.has(spec.id),
          quickFixLabel,
          onQuickFix,
          onToggle: () => setAppearance({ [spec.patchKey]: !checked }),
        };
      })
      .filter((item) => matchesFilter(item.id, item.label, item.hint));

  const featureDisabled = !capabilities.featuresModuleActive;

  const renderSegments = (group: "containers" | "defaults") =>
    SEGMENTED_SPECS.filter((s) => s.group === group && matchesFilter(s.key, s.terms, s.label)).map(
      (s) => (
        <SegmentedChoice
          key={s.key}
          label={s.label}
          hint={s.resolveHint?.(capabilities) ?? s.hint}
          value={s.read(values, preferences)}
          disabled={s.disabled?.(capabilities) ?? false}
          changed={changedKeys.has(s.key)}
          quickFixLabel={s.quickFixLabel}
          onQuickFix={
            s.onQuickFix
              ? () => s.onQuickFix?.({ setSidebarMode, preferences, setAppearance })
              : undefined
          }
          options={s.options}
          onChange={(next) => setAppearance({ [s.key]: next })}
        />
      ),
    );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Filter container and behavior groups"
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
              <span>Changed ({changedKeys.size})</span>
            </button>
          ) : null}
          <div className="relative min-w-[170px]">
            <Input
              type="search"
              value={searchQuery}
              placeholder="Search rules…"
              aria-label="Search sidebar container rules"
              onChange={(e) => setSearchQuery(e.target.value)}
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

      {showGroup("containers") ? (
        <CollapsibleBlockGroup
          title="Trees, Projects & Worktrees"
          countLabel="12 rules"
          expanded={expandedGroups.containers}
          forcedOpen={activeCategory === "containers" || filteringAll}
          onToggle={() => toggleGroup("containers")}
        >
          {renderSegments("containers")}
          <BlockToggleGrid items={chipsFor("containers")} />
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("features") ? (
        <CollapsibleBlockGroup
          title="Features Row & Cross-Links"
          countLabel={featureDisabled ? "Hidden in structure" : "5 controls"}
          expanded={expandedGroups.features}
          forcedOpen={activeCategory === "features" || filteringAll}
          onToggle={() => toggleGroup("features")}
        >
          {featureDisabled ? (
            <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs text-muted-foreground">
              <span>{capabilities.featuresModuleNote}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  setAppearance({
                    sidebarSectionLayout: storedSidebarSectionLayout(
                      setSidebarSectionVisible(
                        preferences.sidebarSectionLayout,
                        "featuresSwitch",
                        true,
                      ),
                    ),
                  })
                }
                className="h-7 px-2.5 text-xs"
              >
                Enable Features block
              </Button>
            </div>
          ) : null}
          <BlockToggleGrid items={chipsFor("features")} />
        </CollapsibleBlockGroup>
      ) : null}

      {showGroup("defaults") ? (
        <>
          <CollapsibleBlockGroup
            title="Workbench Header & Thread Behavior"
            countLabel="3 rules"
            expanded={expandedGroups.defaults}
            forcedOpen={activeCategory === "defaults" || filteringAll}
            onToggle={() => toggleGroup("defaults")}
          >
            {renderSegments("defaults")}
            {matchesFilter("enableHoverPreview", "Hover card previews popover details") ? (
              <BlockToggleGrid
                items={[
                  {
                    id: "enableHoverPreview",
                    label: "Hover card previews",
                    hint: "Rich details popover on pointer hover",
                    checked: preferences.enableHoverPreview,
                    changed: changedKeys.has("enableHoverPreview"),
                    onToggle: () =>
                      setAppearance({ enableHoverPreview: !preferences.enableHoverPreview }),
                  },
                ]}
              />
            ) : null}
          </CollapsibleBlockGroup>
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
