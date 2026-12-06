import { useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { RowLayoutPreview } from "@/components/settings/row-layout-preview";
import {
  SegmentedChoice,
  type StudioBlockCategory,
} from "@/components/settings/sidebar-block-controls";
import { SidebarBlockSections } from "@/components/settings/sidebar-block-sections";
import { SidebarPresetGallery } from "@/components/settings/sidebar-preset-gallery";
import { SidebarRowLayoutEditor } from "@/components/settings/sidebar-row-layout-editor";
import { SidebarSectionLayoutEditor } from "@/components/settings/sidebar-section-layout-editor";
import {
  type SettingsSetter,
  SettingsToggle,
} from "@/components/ui/settings-row";
import type { AppearanceValues } from "@/lib/domain/appearance";
import { SIDEBAR_MODE_LABELS, type SidebarMode } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import type { SidebarSectionId } from "@/lib/domain/sidebar-section-layout";
import { isSidebarRowCompact } from "@/lib/domain/thread-row-layout";
import type {
  RenameSidebarPresetInput,
  SaveSidebarPresetInput,
  SidebarPresetViewOrder,
  UserSidebarPreset,
} from "@/lib/schemas/sidebar-preset";
import { cn } from "@/lib/ui/utils";

type StudioComposerTab = "structure" | "rows" | "containers";

export interface ThreadListPanelProps {
  values: AppearanceValues;
  preferences: HarborPreferences;
  sidebarMode: SidebarMode;
  viewOrder: SidebarPresetViewOrder;
  hostCount?: number;
  userPresets: readonly UserSidebarPreset[];
  presetBusy: boolean;
  presetError: string | null;
  lastAppliedPresetId: string | null;
  onApplyPreset: (presetId: string) => void;
  onSavePreset: (input: SaveSidebarPresetInput) => Promise<UserSidebarPreset | null>;
  onRenamePreset: (
    input: RenameSidebarPresetInput,
  ) => Promise<UserSidebarPreset | null>;
  onDeletePreset: (id: string) => Promise<boolean>;
  onClearPresetError: () => void;
  setSidebarMode: (mode: SidebarMode) => void;
  setAppearance: SettingsSetter;
}

/**
 * Harbor Studio `Sidebar & Layout` workbench:
 * 1. Top presets gallery with dynamic macro+row wireframes & diff revert
 * 2. 3-tab Dual Composer (`Sidebar Structure` | `Row Layout` | `Containers & Rules`)
 * 3. Sticky live whole-sidebar interactive preview (`RowLayoutPreview`)
 */
export function ThreadListPanel({
  values,
  preferences,
  sidebarMode,
  viewOrder,
  hostCount = 1,
  userPresets,
  presetBusy,
  presetError,
  lastAppliedPresetId,
  onApplyPreset,
  onSavePreset,
  onRenamePreset,
  onDeletePreset,
  onClearPresetError,
  setSidebarMode,
  setAppearance,
}: ThreadListPanelProps) {
  const [composerTab, setComposerTab] = useState<StudioComposerTab>("structure");
  const [activeCategory, setActiveCategory] =
    useState<StudioBlockCategory>("all");
  const [mobilePreviewExpanded, setMobilePreviewExpanded] = useState(false);
  const [highlightedSection, setHighlightedSection] =
    useState<SidebarSectionId | null>(null);
  const compactRows = isSidebarRowCompact(preferences.sidebarRowLayout);

  return (
    <div className="@container/studio">
      <div className="flex flex-col gap-6 @[760px]/studio:grid @[760px]/studio:grid-cols-[minmax(0,1fr)_344px] @[1060px]/studio:grid-cols-[minmax(0,1fr)_380px] @[760px]/studio:items-start @[760px]/studio:gap-7">
        <div className="order-2 min-w-0 space-y-6 @[760px]/studio:order-1">
          <SidebarPresetGallery
            preferences={preferences}
            sidebarMode={sidebarMode}
            viewOrder={viewOrder}
            userPresets={userPresets}
            busy={presetBusy}
            error={presetError}
            lastAppliedPresetId={lastAppliedPresetId}
            onApplyPreset={onApplyPreset}
            onSavePreset={onSavePreset}
            onRenamePreset={onRenamePreset}
            onDeletePreset={onDeletePreset}
            onClearError={onClearPresetError}
            setAppearance={setAppearance}
          />

          <Tabs
            value={composerTab}
            onValueChange={(next) => setComposerTab(next as StudioComposerTab)}
            className="space-y-4"
          >
            <TabsList
              aria-label="Sidebar Studio workbench tabs"
              className="grid h-auto min-h-10 w-full grid-cols-3 gap-1 rounded-xl border border-border/70 bg-muted/30 p-1"
            >
              {(
                [
                  {
                    id: "structure",
                    label: "Sidebar Structure",
                    icon: "Layers",
                  },
                  {
                    id: "rows",
                    label: "Row Layout",
                    icon: "SlidersHorizontal",
                  },
                  {
                    id: "containers",
                    label: "Containers & Rules",
                    icon: "GridView",
                  },
                ] as const
              ).map((tab) => (
                <TabsTrigger
                  key={tab.id}
                  value={tab.id}
                  className="inline-flex h-auto min-h-8 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs"
                >
                  <Icon name={tab.icon} className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{tab.label}</span>
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="structure" className="mt-0">
              <div className="rounded-xl border border-border/70 bg-muted/10 p-4">
                <SidebarSectionLayoutEditor
                  preferences={preferences}
                  sidebarMode={sidebarMode}
                  setSidebarMode={setSidebarMode}
                  setAppearance={setAppearance}
                  onHighlightSection={setHighlightedSection}
                />
              </div>
            </TabsContent>

            <TabsContent value="rows" className="mt-0">
              <div className="space-y-4">
                <div className="rounded-xl border border-border/70 bg-muted/10 p-4">
                  <SidebarRowLayoutEditor
                    layout={preferences.sidebarRowLayout}
                    setAppearance={setAppearance}
                  />
                </div>

                <div className="divide-y divide-border/40 rounded-xl border border-border/70 bg-muted/10 px-4 py-1">
                  <SegmentedChoice
                    label="Sidebar text size"
                    hint="Adjust reading scale inside the sidebar and live preview without browser zoom."
                    value={preferences.sidebarTextSize}
                    options={[
                      { value: "compact", label: "Compact" },
                      { value: "default", label: "Default" },
                      { value: "large", label: "Large" },
                    ]}
                    onChange={(sidebarTextSize) =>
                      setAppearance({ sidebarTextSize })
                    }
                  />
                  <SettingsToggle
                    label="Hover quick actions"
                    hint="Show inline Pin, Snooze, and Settle buttons on row hover."
                    value={preferences.showQuickActions}
                    onChange={(showQuickActions) =>
                      setAppearance({ showQuickActions })
                    }
                  />
                </div>
              </div>
            </TabsContent>

            <TabsContent value="containers" className="mt-0">
              <SidebarBlockSections
                values={values}
                preferences={preferences}
                sidebarMode={sidebarMode}
                hostCount={hostCount}
                activeCategory={activeCategory}
                lastAppliedPresetId={lastAppliedPresetId}
                userPresets={userPresets}
                onCategoryChange={setActiveCategory}
                setSidebarMode={setSidebarMode}
                setAppearance={setAppearance}
              />
            </TabsContent>
          </Tabs>
        </div>

        {/* Responsive preview: sticky 2nd column >=760px; non-blocking slim sticky Peek drawer below 760px */}
        <div className="order-1 relative @[760px]/studio:order-2 @[760px]/studio:sticky @[760px]/studio:top-4 max-[759px]:sticky max-[759px]:top-2 max-[759px]:z-20">
          <div className="flex items-center justify-between rounded-xl border border-border/80 bg-background/95 px-3.5 py-2 shadow-xs backdrop-blur-sm @[760px]/studio:hidden">
            <span className="truncate text-xs font-medium text-foreground">
              Live canvas · {SIDEBAR_MODE_LABELS[sidebarMode]} ·{" "}
              {compactRows ? "1-line" : "multi-line"} · {preferences.sidebarTextSize}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={mobilePreviewExpanded}
              onClick={() => setMobilePreviewExpanded((prev) => !prev)}
              className="h-auto shrink-0 gap-1 border-border/70 bg-muted/40 px-2.5 py-1 text-xs font-medium text-foreground shadow-none hover:bg-muted"
            >
              <Icon
                name={mobilePreviewExpanded ? "ChevronUp" : "ChevronDown"}
                className="size-3.5"
                aria-hidden
              />
              <span>{mobilePreviewExpanded ? "Hide preview" : "Peek preview"}</span>
            </Button>
          </div>
          <div
            className={cn(
              mobilePreviewExpanded
                ? "mt-2 max-h-[68vh] overflow-y-auto rounded-xl bg-background shadow-2xl @[760px]/studio:mt-0 @[760px]/studio:max-h-none @[760px]/studio:overflow-visible @[760px]/studio:bg-transparent @[760px]/studio:shadow-none max-[759px]:absolute max-[759px]:inset-x-0 max-[759px]:top-full"
                : "hidden @[760px]/studio:block",
            )}
          >
            <RowLayoutPreview
              preferences={preferences}
              sidebarMode={sidebarMode}
              onChangeSidebarMode={setSidebarMode}
              highlightedSection={highlightedSection}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
