import { useCallback } from "react";

import type { useRpc } from "@get-bb/plugin-sdk/app";

import type { harborRpcContract } from "@/server/contract";
import type { useAppearance } from "@/hooks/use-appearance";
import type { useGroups } from "@/hooks/use-groups";
import type { SidebarPresetsApi } from "@/hooks/use-sidebar-presets";
import type { useViewPreferences } from "@/hooks/use-view-preferences";
import { errorMessage } from "@/lib/domain/rpc-error";
import {
  ALL_FEATURE_ROW_ICONS_PATCH,
  featureRowIconPatch,
  type FeatureRowIcon,
  type HarborPreferences,
} from "@/lib/domain/preferences";
import type { ProjectThreadGroup } from "@/lib/domain/inbox";
import { DEFAULT_ORGANIZATION_MODE } from "@/lib/domain/organization";
import { DEFAULT_SCOPE_STRIP_MODE } from "@/lib/domain/scope-strip";
import {
  blocksToAppearancePatch,
  extractPresetSnapshot,
  getSidebarPreset,
} from "@/lib/domain/sidebar-presets";
import {
  featuresSurfaceModeFromLayout,
  resolveSidebarSectionLayout,
} from "@/lib/domain/sidebar-section-layout";
import {
  SIDEBAR_PRESET_IDS,
  type AppearanceKey,
  type SidebarPresetId,
} from "@/lib/schemas/settings";
import {
  UNGROUPED_SCOPE_KEY,
  type HarborViewState,
} from "@/lib/ui/view-state";

export interface InboxActions {
  assignGroup(projectId: string, groupId: string | null): void;
  renameGroup(groupId: string, name: string): void;
  removeGroup(groupId: string): void;
  moveGroup(groupId: string, delta: -1 | 1): void;
  renameWorktree(environmentId: string, name: string): void;
  setGroupByRepository(enabled: boolean): void;
  setShowUnregisteredWorktrees(enabled: boolean): void;
  setFeatureRowIcon(icon: FeatureRowIcon, visible: boolean): void;
  resetFeatureRowIcons(): void;
  patchAppearance(patch: Partial<Record<AppearanceKey, unknown>>): void;
  applySidebarPreset(presetId: string): void;
  saveSidebarPresetFromCurrent(input: {
    id?: string;
    name: string;
    description?: string;
    includeViewOrder?: boolean;
  }): Promise<boolean>;
  collapseAll(): void;
  resetView(): void;
}

export function useInboxActions(input: {
  readonly rpc: ReturnType<typeof useRpc<typeof harborRpcContract>>;
  readonly preferences: HarborPreferences;
  readonly setAppearance: ReturnType<typeof useAppearance>["set"];
  readonly groupsApi: ReturnType<typeof useGroups>;
  readonly viewPreferences: ReturnType<typeof useViewPreferences>;
  readonly sidebarPresets: SidebarPresetsApi;
  readonly unfilteredProjectGroups: readonly ProjectThreadGroup[];
  readonly machineSectionKeys: readonly string[];
  readonly featureIds: readonly string[];
  readonly patchViewState: (patch: Partial<HarborViewState>) => void;
  readonly announce: (message: string) => void;
}): InboxActions {
  const {
    rpc,
    preferences,
    setAppearance,
    groupsApi,
    viewPreferences,
    sidebarPresets,
    unfilteredProjectGroups,
    machineSectionKeys,
    featureIds,
    patchViewState,
    announce,
  } = input;
  const { call } = rpc;
  const { groups, refresh } = groupsApi;

  const report = useCallback(
    (fallback: string) => (error: unknown) =>
      announce(errorMessage(error, fallback)),
    [announce],
  );

  const assignGroup = useCallback(
    (projectId: string, groupId: string | null) => {
      void call("assignProjectToGroup", { projectId, groupId })
        .then(() => refresh())
        .catch(report("Could not file the project."));
    },
    [call, refresh, report],
  );

  const renameGroup = useCallback(
    (groupId: string, name: string) => {
      void call("renameGroup", { groupId, name })
        .then(() => refresh())
        .catch(report("Could not rename the group."));
    },
    [call, refresh, report],
  );

  const removeGroup = useCallback(
    (groupId: string) => {
      void call("deleteGroup", { groupId })
        .then(() => refresh())
        .catch(report("Could not delete the group."));
    },
    [call, refresh, report],
  );

  const moveGroup = useCallback(
    (groupId: string, delta: -1 | 1) => {
      const ids = groups.map((group) => group.id);
      const from = ids.indexOf(groupId);
      const to = from + delta;
      if (from < 0 || to < 0 || to >= ids.length) return;
      const next = [...ids];
      next.splice(from, 1);
      next.splice(to, 0, groupId);
      void call("reorderGroups", { groupIds: next })
        .then(() => refresh())
        .catch(report("Could not reorder groups."));
    },
    [call, groups, refresh, report],
  );

  const renameWorktree = useCallback(
    (environmentId: string, name: string) => {
      void call("renameEnvironment", { environmentId, name })
        .catch(report("Could not rename the workspace."));
    },
    [call, report],
  );

  const setGroupByRepository = useCallback(
    (groupByRepository: boolean) => {
      void call("setAppearance", { groupByRepository })
        .catch(report("Could not update repository grouping."));
    },
    [call, report],
  );

  const setShowUnregisteredWorktrees = useCallback(
    (showUnregisteredWorktrees: boolean) => {
      void call("setAppearance", { showUnregisteredWorktrees })
        .catch(report("Could not update untracked worktrees setting."));
    },
    [call, report],
  );

  const setFeatureRowIcon = useCallback(
    (icon: FeatureRowIcon, visible: boolean) => {
      void setAppearance(featureRowIconPatch(icon, visible));
    },
    [setAppearance],
  );

  const resetFeatureRowIcons = useCallback(() => {
    void setAppearance(ALL_FEATURE_ROW_ICONS_PATCH);
  }, [setAppearance]);

  const patchAppearance = useCallback(
    (patch: Partial<Record<AppearanceKey, unknown>>) => {
      void setAppearance(patch);
    },
    [setAppearance],
  );

  const applySidebarPreset = useCallback(
    (presetId: string) => {
      const userPreset = sidebarPresets.presets.find((item) => item.id === presetId);
      if (userPreset !== undefined) {
        void setAppearance(blocksToAppearancePatch(userPreset.snapshot.blocks));
        viewPreferences.setSidebarMode(userPreset.snapshot.sidebarMode);
        const order = userPreset.snapshot.viewOrder;
        if (order !== null && order !== undefined) {
          viewPreferences.setProjectSort(order.projectSort);
          viewPreferences.setThreadSort(order.threadSort);
          viewPreferences.setWorktreeSort(order.worktreeSort);
          viewPreferences.setOrganizationMode(order.organizationMode);
          viewPreferences.setScopeStrip(order.scopeStrip);
        }
        if (
          featuresSurfaceModeFromLayout(
            resolveSidebarSectionLayout(
              userPreset.snapshot.blocks.sidebarSectionLayout,
            ),
          ) === "off"
        ) {
          patchViewState({ surface: "projects" });
        }
        sidebarPresets.setLastAppliedPresetId(userPreset.id);
        announce(`Applied ${userPreset.name} preset.`);
        return;
      }
      if (!SIDEBAR_PRESET_IDS.includes(presetId as SidebarPresetId)) return;
      const preset = getSidebarPreset(presetId as SidebarPresetId);
      void setAppearance(blocksToAppearancePatch(preset.appearance));
      viewPreferences.setSidebarMode(preset.sidebarMode);
      if (
        featuresSurfaceModeFromLayout(
          resolveSidebarSectionLayout(preset.appearance.sidebarSectionLayout),
        ) === "off"
      ) {
        patchViewState({ surface: "projects" });
      }
      sidebarPresets.setLastAppliedPresetId(preset.id);
      announce(`Applied ${preset.label} preset.`);
    },
    [
      announce,
      patchViewState,
      setAppearance,
      sidebarPresets,
      viewPreferences,
    ],
  );

  const saveSidebarPresetFromCurrent = useCallback(
    async ({
      id,
      name,
      description,
      includeViewOrder = false,
    }: {
      id?: string;
      name: string;
      description?: string;
      includeViewOrder?: boolean;
    }) => {
      const snapshot = extractPresetSnapshot({
        preferences,
        sidebarMode: viewPreferences.sidebarMode,
        viewOrder: includeViewOrder
          ? {
              projectSort: viewPreferences.projectSort,
              threadSort: viewPreferences.threadSort,
              worktreeSort: viewPreferences.worktreeSort,
              organizationMode: viewPreferences.organizationMode,
              scopeStrip: viewPreferences.scopeStrip,
            }
          : null,
      });
      const saved = await sidebarPresets.savePreset({
        ...(id === undefined ? {} : { id }),
        name,
        ...(description === undefined ? {} : { description }),
        snapshot,
      });
      if (saved !== null) {
        announce(`Saved preset ${saved.name}.`);
        return true;
      }
      return false;
    },
    [announce, preferences, sidebarPresets, viewPreferences],
  );

  const collapseAll = useCallback(() => {
    patchViewState({
      collapsedGroups: [
        ...groups.map((group) => group.id),
        UNGROUPED_SCOPE_KEY,
        ...machineSectionKeys,
      ],
      collapsedProjects: [
        ...unfilteredProjectGroups.map((group) => group.project.id),
        ...featureIds,
      ],
      expandedWorkspaces: [],
      expandedFeatures: [],
      expandedPersonalProjects: [],
      expandedInactiveProjects: [],
    });
  }, [
    featureIds,
    groups,
    machineSectionKeys,
    patchViewState,
    unfilteredProjectGroups,
  ]);

  const resetView = useCallback(() => {
    patchViewState({ filter: "all" });
    viewPreferences.setProjectSort("manual");
    viewPreferences.setThreadSort("manual");
    viewPreferences.setWorktreeSort("manual");
    viewPreferences.setOrganizationMode(DEFAULT_ORGANIZATION_MODE);
    viewPreferences.setScopeStrip(DEFAULT_SCOPE_STRIP_MODE);
  }, [
    patchViewState,
    viewPreferences.setOrganizationMode,
    viewPreferences.setProjectSort,
    viewPreferences.setScopeStrip,
    viewPreferences.setThreadSort,
    viewPreferences.setWorktreeSort,
  ]);

  return {
    assignGroup,
    renameGroup,
    removeGroup,
    moveGroup,
    renameWorktree,
    setGroupByRepository,
    setShowUnregisteredWorktrees,
    setFeatureRowIcon,
    resetFeatureRowIcons,
    patchAppearance,
    applySidebarPreset,
    saveSidebarPresetFromCurrent,
    collapseAll,
    resetView,
  };
}
