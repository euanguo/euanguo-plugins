import { useState } from "react";
import { SidebarBlockSections } from "@/components/settings/sidebar-block-sections";
import {
  type PreviewBlockCategory,
  SidebarRowPreview,
} from "@/components/settings/sidebar-composer-preview";
import { SidebarPresetGallery } from "@/components/settings/sidebar-preset-gallery";
import type { SettingsSetter } from "@/components/ui/settings-row";
import type { AppearanceValues } from "@/lib/domain/appearance";
import type { SidebarMode } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import type {
  RenameSidebarPresetInput,
  SaveSidebarPresetInput,
  SidebarPresetViewOrder,
  UserSidebarPreset,
} from "@/lib/schemas/sidebar-preset";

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
 * Tier-2 / Tier-3 sidebar composer: interactive preview zone jumper, built-in
 * and user-saved preset gallery, and categorized building-block controls.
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
    useState<PreviewBlockCategory>("all");

  return (
    <div className="space-y-6">
      <SidebarRowPreview
        preferences={preferences}
        sidebarMode={sidebarMode}
        activeCategory={activeCategory}
        onSelectCategory={setActiveCategory}
      />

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
      />

      <SidebarBlockSections
        values={values}
        preferences={preferences}
        sidebarMode={sidebarMode}
        hostCount={hostCount}
        activeCategory={activeCategory}
        onCategoryChange={setActiveCategory}
        setSidebarMode={setSidebarMode}
        setAppearance={setAppearance}
      />
    </div>
  );
}
