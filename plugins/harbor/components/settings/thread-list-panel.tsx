import { useState } from "react";
import { SidebarBlockSections } from "@/components/settings/sidebar-block-sections";
import {
  type PreviewBlockCategory,
  SidebarRowPreview,
} from "@/components/settings/sidebar-composer-preview";
import { SidebarPresetGallery } from "@/components/settings/sidebar-preset-gallery";
import type { SettingsSetter } from "@/components/ui/settings-row";
import { Icon } from "@bb-ui/icon";
import type { AppearanceValues } from "@/lib/domain/appearance";
import { SIDEBAR_MODE_LABELS, type SidebarMode } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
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
  setSidebarMode: (mode: SidebarMode) => void;
  onApplyPreset: (presetId: string) => void;
  onSavePreset: (
    input: SaveSidebarPresetInput,
  ) => Promise<UserSidebarPreset | null>;
  onRenamePreset: (
    input: RenameSidebarPresetInput,
  ) => Promise<UserSidebarPreset | null>;
  onDeletePreset: (id: string) => Promise<boolean>;
  onClearPresetError: () => void;
  setAppearance: SettingsSetter;
}

/**
 * Spacious Studio sidebar composer: sticky side-by-side interactive preview on
 * wide viewports, sticky collapsible drawer on narrower viewports, wireframe
 * preset gallery, and layered Essentials + Fine-tuning block builder.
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
  setSidebarMode,
  onApplyPreset,
  onSavePreset,
  onRenamePreset,
  onDeletePreset,
  onClearPresetError,
  setAppearance,
}: ThreadListPanelProps) {
  const [activeCategory, setActiveCategory] =
    useState<PreviewBlockCategory>("essentials");
  const [mobilePreviewExpanded, setMobilePreviewExpanded] = useState(true);

  const previewCanvas = (
    <SidebarRowPreview
      preferences={preferences}
      sidebarMode={sidebarMode}
      activeCategory={activeCategory}
      onSelectCategory={setActiveCategory}
      onChangeSidebarMode={setSidebarMode}
      setAppearance={setAppearance}
    />
  );

  return (
    <div className="flex flex-col gap-6 min-[920px]:grid min-[920px]:grid-cols-[minmax(0,1fr)_330px] min-[1140px]:grid-cols-[minmax(0,1fr)_370px] min-[920px]:items-start min-[920px]:gap-7">
      <div className="order-2 min-w-0 space-y-7 min-[920px]:order-1">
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

      {/* Compact/medium viewports: sticky collapsible bar above blocks; wide viewports: sticky right column */}
      <div className="order-1 sticky top-2 z-20 min-[920px]:order-2 min-[920px]:top-4 min-[920px]:z-auto">
        <div className="mb-2 flex items-center justify-between rounded-xl border border-border/80 bg-background/95 px-3.5 py-2 shadow-sm backdrop-blur-xs min-[920px]:hidden">
          <span className="text-xs font-medium text-foreground">
            Live canvas · {SIDEBAR_MODE_LABELS[sidebarMode]} ·{" "}
            {preferences.rowDensity} · {preferences.sidebarTextSize}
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
            mobilePreviewExpanded ? "block" : "hidden min-[920px]:block",
          )}
        >
          {previewCanvas}
        </div>
      </div>
    </div>
  );
}
