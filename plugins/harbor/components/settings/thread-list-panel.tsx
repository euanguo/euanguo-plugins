import { useState } from "react";
import { Icon } from "@bb-ui/icon";
import { RowLayoutPreview } from "@/components/settings/row-layout-preview";
import type { StudioBlockCategory } from "@/components/settings/sidebar-block-controls";
import { SidebarBlockSections } from "@/components/settings/sidebar-block-sections";
import { SidebarPresetGallery } from "@/components/settings/sidebar-preset-gallery";
import { SidebarRowLayoutEditor } from "@/components/settings/sidebar-row-layout-editor";
import type { SettingsSetter } from "@/components/ui/settings-row";
import type { AppearanceValues } from "@/lib/domain/appearance";
import { SIDEBAR_MODE_LABELS, type SidebarMode } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import { isSidebarRowCompact } from "@/lib/domain/thread-row-layout";
import type {
  RenameSidebarPresetInput,
  SaveSidebarPresetInput,
  SidebarPresetViewOrder,
  UserSidebarPreset,
} from "@/lib/schemas/sidebar-preset";
import { cn } from "@/lib/ui/utils";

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
 * 1. Sticky real-renderer `<RowLayoutPreview>` (resizable right border + Shuffle)
 * 2. Preset gallery with wireframe cards + diff revert
 * 3. T3-style 4-lane drag-and-drop `<SidebarRowLayoutEditor>`
 * 4. Shell, Group, and Tree container settings `<SidebarBlockSections>`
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
  const [activeCategory, setActiveCategory] =
    useState<StudioBlockCategory>("essentials");
  const [mobilePreviewExpanded, setMobilePreviewExpanded] = useState(true);
  const compactRows = isSidebarRowCompact(preferences.sidebarRowLayout);

  return (
    <div className="@container/studio">
      <div className="flex flex-col gap-6 @[920px]/studio:grid @[920px]/studio:grid-cols-[minmax(0,1fr)_360px] @[1120px]/studio:grid-cols-[minmax(0,1fr)_390px] @[920px]/studio:items-start @[920px]/studio:gap-7">
        <div className="order-2 min-w-0 space-y-7 @[920px]/studio:order-1">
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

        <div className="rounded-xl border border-border/70 bg-muted/10 p-4">
          <SidebarRowLayoutEditor
            layout={preferences.sidebarRowLayout}
            setAppearance={setAppearance}
          />
        </div>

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
      </div>

      {/* Single DOM preview: inline collapsible header below 920px container width, sticky right column above */}
      <div className="order-1 @[920px]/studio:order-2 @[920px]/studio:sticky @[920px]/studio:top-4">
        <div className="mb-2 flex items-center justify-between rounded-xl border border-border/80 bg-background/95 px-3.5 py-2 shadow-xs @[920px]/studio:hidden">
          <span className="text-xs font-medium text-foreground">
            Live canvas · {SIDEBAR_MODE_LABELS[sidebarMode]} ·{" "}
            {compactRows ? "1-line" : "multi-line"} · {preferences.sidebarTextSize}
          </span>
          <button
            type="button"
            onClick={() => setMobilePreviewExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
          >
            <Icon
              name={mobilePreviewExpanded ? "ChevronUp" : "ChevronDown"}
              className="size-3.5"
              aria-hidden
            />
            <span>{mobilePreviewExpanded ? "Hide canvas" : "Show canvas"}</span>
          </button>
        </div>
        <div
          className={cn(
            mobilePreviewExpanded ? "block" : "hidden @[920px]/studio:block",
          )}
        >
          <RowLayoutPreview preferences={preferences} />
        </div>
      </div>
      </div>
    </div>
  );
}
