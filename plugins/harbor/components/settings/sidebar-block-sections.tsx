import { useMemo, useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Toggle } from "@bb-ui/toggle";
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
  DIFF_DISPLAY_SEGMENT_OPTIONS,
  HEADER_TABS_SEGMENT_OPTIONS,
  HOST_SCOPE_SEGMENT_OPTIONS,
  HOST_STYLE_SEGMENT_OPTIONS,
  PROJECT_BADGE_SEGMENT_OPTIONS,
  STUDIO_BOOL_SPECS,
  BOT_STATUS_DISPLAY_SEGMENT_OPTIONS,
  WORKSPACE_ACTIONS_SEGMENT_OPTIONS,
  WORKSPACE_GLYPH_SEGMENT_OPTIONS,
  WORKSPACE_META_ALIGN_SEGMENT_OPTIONS,
  WORKSPACE_ROW_LAYOUT_SEGMENT_OPTIONS,
  WORKTREE_GROUPING_SEGMENT_OPTIONS,
  WORKTREE_LABEL_SEGMENT_OPTIONS,
} from "@/lib/ui/appearance-controls";
import type { SidebarElementCapabilities } from "@/lib/domain/sidebar-presets";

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
    key: "workspaceRowLayout",
    group: "containers",
    terms: "Workspace card layout single two line compact density",
    label: "Workspace card layout",
    hint: "1-line cards stay compact; 2-line cards add metadata below and auto-collapse when empty.",
    options: WORKSPACE_ROW_LAYOUT_SEGMENT_OPTIONS,
    read: (_v, p) => p.workspaceRowLayout,
  },
  {
    key: "workspaceMetaAlign",
    group: "containers",
    terms: "Workspace second line alignment left split spread right badges",
    label: "Workspace second-line alignment",
    hint: "Align second-line badges to the left, split branch left and badges right, or pack everything flush right.",
    options: WORKSPACE_META_ALIGN_SEGMENT_OPTIONS,
    read: (_v, p) => p.workspaceMetaAlign,
    disabled: (c) => !c.workspaceMetaAlignApplicable,
    resolveHint: (c) => c.workspaceMetaAlignNote,
    quickFixLabel: "Switch to 2-line cards",
    onQuickFix: ({ setAppearance }) => setAppearance({ workspaceRowLayout: "two-line" }),
  },
  {
    key: "workspaceGlyphMode",
    group: "containers",
    terms: "Workspace status type icon glyph separate merged corner dot",
    label: "Workspace status & type icon",
    hint: "Overlay a corner status dot on the directory/branch glyph, or merge them into one slot.",
    options: WORKSPACE_GLYPH_SEGMENT_OPTIONS,
    read: (_v, p) => p.workspaceGlyphMode,
  },
  {
    key: "botStatusDisplay",
    group: "containers",
    terms: "Bot avatar status dot badge corner overlay separate",
    label: "Bot status indicator",
    hint: "Show active status as a corner badge on the Bot avatar (hiding idle dots), or in a separate leading slot.",
    options: BOT_STATUS_DISPLAY_SEGMENT_OPTIONS,
    read: (_v, p) => p.botStatusDisplay,
  },
  {
    key: "workspaceActionsVisibility",
    group: "containers",
    terms: "Workspace quick actions always hover off plus menu",
    label: "Workspace quick actions",
    hint: "Show inline + actions always, on pointer hover (always inline on touch), or hide them.",
    options: WORKSPACE_ACTIONS_SEGMENT_OPTIONS,
    read: (_v, p) => p.workspaceActionsVisibility,
  },
  {
    key: "workspaceHostScope",
    group: "containers",
    terms: "Workspace machine host scope remote all off",
    label: "Workspace machine scope",
    hint: "Show the machine badge on remote machines only, on every workspace, or hide it.",
    options: HOST_SCOPE_SEGMENT_OPTIONS,
    read: (_v, p) => p.workspaceHostScope,
    resolveHint: (c) => c.remoteHostNote,
  },
  {
    key: "workspaceHostStyle",
    group: "containers",
    terms: "Workspace machine host style icon label name compact",
    label: "Workspace machine style",
    hint: "Display the workspace machine badge as icon only or icon with short hostname.",
    options: HOST_STYLE_SEGMENT_OPTIONS,
    read: (_v, p) => p.workspaceHostStyle,
    disabled: (c) => !c.workspaceHostStyleApplicable,
    resolveHint: (c) => c.workspaceHostStyleNote,
    quickFixLabel: "Enable machine badge",
    onQuickFix: ({ setAppearance }) => setAppearance({ workspaceHostScope: "remote-only" }),
  },
  {
    key: "diffDisplayMode",
    group: "containers",
    terms: "Diff display format full compact total major 50 dot changes uncommitted",
    label: "Diff display format",
    hint: "Full (+N -M), Compact (±Total), Major (≥50 lines), or dirty dot across sidebar rows and previews.",
    options: DIFF_DISPLAY_SEGMENT_OPTIONS,
    read: (_v, p) => p.diffDisplayMode,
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
        } else if (spec.id === "hideAllGroupTabWhenGrouped") {
          if (!capabilities.hideAllGroupTabApplicable) {
            quickFixLabel = "Show group tabs";
            onQuickFix = () =>
              setAppearance({
                sidebarSectionLayout: storedSidebarSectionLayout(
                  setSidebarSectionVisible(
                    preferences.sidebarSectionLayout,
                    "groupTabs",
                    true,
                  ),
                ),
              });
          }
        } else if (spec.id === "dedupeWorktreeRows") {
          quickFixLabel = "Switch to Tree";
          onQuickFix = () => {
            setSidebarMode("threads");
            if (preferences.worktreeGrouping === "flat")
              setAppearance({ worktreeGrouping: "always" });
          };
        } else if (
          spec.id === "workspaceShowBranch" &&
          !capabilities.workspaceBranchSubtitleApplicable
        ) {
          quickFixLabel = "Use Alias + Branch";
          onQuickFix = () => setAppearance({ worktreeLabel: "alias-over-branch" });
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
  const containerRuleCount =
    SEGMENTED_SPECS.filter((s) => s.group === "containers").length +
    STUDIO_BOOL_SPECS.filter((s) => s.group === "containers").length;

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
    <Tabs
      value={activeCategory}
      onValueChange={(next) => {
        setChangedOnly(false);
        onCategoryChange(next as StudioBlockCategory);
      }}
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList
          aria-label="Filter container and behavior groups"
          className="flex h-auto min-h-8 flex-wrap gap-1.5 bg-transparent p-0"
        >
          {CATEGORY_TABS.map((tab) => (
            <TabsTrigger
              key={tab.id}
              value={tab.id}
              className="h-auto rounded-lg border border-border/60 bg-muted/20 px-3 py-1.5 text-xs font-medium text-muted-foreground shadow-none hover:bg-muted/40 hover:text-foreground data-[state=active]:border-primary data-[state=active]:bg-primary/10 data-[state=active]:text-foreground data-[state=active]:shadow-none"
            >
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <div className="flex flex-wrap items-center gap-2">
          {changedKeys.size > 0 ? (
            <Toggle
              variant="outline"
              size="sm"
              pressed={changedOnly}
              onPressedChange={setChangedOnly}
              className="h-auto min-h-8 gap-1.5 rounded-md border-border/70 bg-muted/20 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground data-[state=on]:border-primary data-[state=on]:bg-primary/10 data-[state=on]:text-primary"
            >
              <span className="size-1.5 rounded-full bg-primary" />
              <span>Changed ({changedKeys.size})</span>
            </Toggle>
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
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
                className="absolute right-1 top-1/2 size-6 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <Icon name="X" className="size-3.5" aria-hidden />
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      <TabsContent value={activeCategory} className="mt-0 space-y-4">

      {showGroup("containers") ? (
        <CollapsibleBlockGroup
          title="Trees, Projects & Worktrees"
          countLabel={`${containerRuleCount} rules`}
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
      </TabsContent>
    </Tabs>
  );
}
