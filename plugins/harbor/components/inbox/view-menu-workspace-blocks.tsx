import { QuickSegmentedRow, QuickToggleChip } from "@/components/inbox/view-menu-primitives";
import type { AppearanceKey } from "@/lib/domain/appearance";
import {
  DIFF_DISPLAY_MODES,
  HOST_BADGE_SCOPES,
  HOST_BADGE_STYLES,
  WORKSPACE_ACTIONS_VISIBILITIES,
  WORKSPACE_GLYPH_MODES,
  WORKSPACE_META_ALIGN_OPTIONS,
  WORKSPACE_ROW_LAYOUT_OPTIONS,
  type WorkspaceActionsVisibility,
  type WorkspaceGlyphMode,
  type WorkspaceRowBadge,
  type WorkspaceRowLayoutMode,
} from "@/lib/domain/constants";
import { WORKSPACE_ROW_BADGE_ITEMS, type HarborPreferences } from "@/lib/domain/preferences";
import type { SidebarElementCapabilities } from "@/lib/domain/sidebar-presets";
import {
  QUICK_DIFF_DISPLAY_LABELS,
  QUICK_HOST_SCOPE_LABELS,
  QUICK_HOST_STYLE_LABELS,
  QUICK_WORKSPACE_META_ALIGN_LABELS,
} from "@/lib/ui/appearance-controls";

const WORKSPACE_LAYOUT_LABELS: Readonly<Record<WorkspaceRowLayoutMode, string>> = {
  "single-line": "1-line",
  "two-line": "2-line",
};

const WORKSPACE_GLYPH_LABELS: Readonly<Record<WorkspaceGlyphMode, string>> = {
  separate: "Separate",
  merged: "Merged",
};

const WORKSPACE_ACTIONS_LABELS: Readonly<Record<WorkspaceActionsVisibility, string>> = {
  always: "Always",
  hover: "Hover",
  off: "Off",
};

const WORKSPACE_BADGE_CHIP_LABELS: Readonly<Record<WorkspaceRowBadge, string>> = {
  branch: "Branch",
  threadCount: "Thread count",
  pullRequest: "PR badge",
  diff: "Diff counts",
  lastActive: "Last active",
  conflict: "Conflict",
};

/** Quick View controls scoped to Workspace cards (`sidebarMode === "workspaces"`). */
export function ViewMenuWorkspaceBlocks({
  preferences,
  capabilities,
  onPatchAppearance,
}: {
  readonly preferences: HarborPreferences;
  readonly capabilities: SidebarElementCapabilities;
  readonly onPatchAppearance: (patch: Partial<Record<AppearanceKey, unknown>>) => void;
}) {
  return (
    <>
      <QuickSegmentedRow
        label="Card layout"
        value={preferences.workspaceRowLayout}
        options={WORKSPACE_ROW_LAYOUT_OPTIONS}
        labels={WORKSPACE_LAYOUT_LABELS}
        onChange={(workspaceRowLayout) => onPatchAppearance({ workspaceRowLayout })}
      />
      <QuickSegmentedRow
        label="Second-line align"
        value={preferences.workspaceMetaAlign}
        options={WORKSPACE_META_ALIGN_OPTIONS}
        labels={QUICK_WORKSPACE_META_ALIGN_LABELS}
        disabled={!capabilities.workspaceMetaAlignApplicable}
        note={capabilities.workspaceMetaAlignNote}
        quickFixLabel="Use 2-line"
        onQuickFix={() => onPatchAppearance({ workspaceRowLayout: "two-line" })}
        onChange={(workspaceMetaAlign) => onPatchAppearance({ workspaceMetaAlign })}
      />
      <QuickSegmentedRow
        label="Leading icons"
        value={preferences.workspaceGlyphMode}
        options={WORKSPACE_GLYPH_MODES}
        labels={WORKSPACE_GLYPH_LABELS}
        onChange={(workspaceGlyphMode) => onPatchAppearance({ workspaceGlyphMode })}
      />
      <QuickSegmentedRow
        label="Quick actions"
        value={preferences.workspaceActionsVisibility}
        options={WORKSPACE_ACTIONS_VISIBILITIES}
        labels={WORKSPACE_ACTIONS_LABELS}
        onChange={(workspaceActionsVisibility) => onPatchAppearance({ workspaceActionsVisibility })}
      />
      <QuickSegmentedRow
        label="Machine scope"
        value={preferences.workspaceHostScope}
        options={HOST_BADGE_SCOPES}
        labels={QUICK_HOST_SCOPE_LABELS}
        note={capabilities.remoteHostNote}
        onChange={(workspaceHostScope) => onPatchAppearance({ workspaceHostScope })}
      />
      <QuickSegmentedRow
        label="Machine style"
        value={preferences.workspaceHostStyle}
        options={HOST_BADGE_STYLES}
        labels={QUICK_HOST_STYLE_LABELS}
        disabled={!capabilities.workspaceHostStyleApplicable}
        note={capabilities.workspaceHostStyleNote}
        quickFixLabel="Enable"
        onQuickFix={() => onPatchAppearance({ workspaceHostScope: "remote-only" })}
        onChange={(workspaceHostStyle) => onPatchAppearance({ workspaceHostStyle })}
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
          Workspace badges
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          {WORKSPACE_ROW_BADGE_ITEMS.map((badge) => (
            <QuickToggleChip
              key={badge.id}
              label={WORKSPACE_BADGE_CHIP_LABELS[badge.id]}
              checked={preferences[badge.appearanceKey]}
              disabled={badge.id === "branch" && !capabilities.workspaceBranchSubtitleApplicable}
              onToggle={() =>
                onPatchAppearance({ [badge.appearanceKey]: !preferences[badge.appearanceKey] })
              }
            />
          ))}
        </div>
        {!capabilities.workspaceBranchSubtitleApplicable &&
        capabilities.workspaceBranchSubtitleNote ? (
          <p className="text-2xs leading-snug text-muted-foreground">
            {capabilities.workspaceBranchSubtitleNote}
          </p>
        ) : null}
      </div>
    </>
  );
}
