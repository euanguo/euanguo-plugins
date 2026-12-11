import { useMemo } from "react";
import {
  experimental_useProviders as useProviders,
  useRpc,
  type PluginSidebarProject,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import type { harborRpcContract } from "@/server/contract";
import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import type { HarborViewStateApi } from "@/components/inbox/view-state-context";
import {
  useAppearance,
  useGroups,
  useLifecycle,
  useProjectColors,
  useProjectIcons,
  useRepoFacts,
  useSettledThreads,
  useSidebarPresets,
  useViewPreferences,
  useWorkspacePaths,
  type LifecycleApi,
  type SidebarPresetsApi,
  type ViewPreferencesApi,
} from "@/hooks/use-harbor-state";
import {
  useFeatures,
  useHarborOrder,
  type FeaturesApi,
  type HarborOrderApi,
} from "@/hooks/use-harbor-mutations";
import { useInboxViewState } from "@/hooks/use-inbox-view-state";
import { useNewThread, type NewThreadApi } from "@/hooks/use-new-thread";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { useThreadView } from "@/hooks/use-thread-view";
import { useWorkingSince } from "@/hooks/use-working-since";
import { useWorkspacePullRequests } from "@/lib/ui/workspace-pull-requests";
import { mergeSettledThreads } from "@/lib/domain/settled-threads";
import { threadViewNotice } from "@/lib/domain/thread-snapshot";
import type { HarborViewState } from "@/lib/ui/view-state";
import type { UnseenOwnedWorkspace, WorkspaceOwnershipMap } from "@/lib/domain/workspace-ownership";
import type { ProjectIcon } from "@/lib/domain/project-icons";
import type { WorkingSince } from "@/lib/ui/working-since";

export interface InboxSources {
  readonly view: ReturnType<typeof useThreadView>["view"];
  readonly status: ReturnType<typeof useThreadView>["status"];
  readonly recovering: boolean;
  readonly recoveryError: string | null;
  readonly page: ReturnType<typeof useThreadView>["page"];
  readonly recover: () => void;
  readonly viewNotice: string | null;
  readonly pullRequests: ReturnType<typeof useWorkspacePullRequests>;
  readonly hostThreads: readonly PluginSidebarThread[];
  readonly projects: readonly PluginSidebarProject[];
  readonly providers: ReturnType<typeof useProviders>["providers"];
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  readonly rpc: ReturnType<typeof useRpc<typeof harborRpcContract>>;
  readonly preferences: ReturnType<typeof useAppearance>["preferences"];
  readonly setAppearance: ReturnType<typeof useAppearance>["set"];
  readonly projectColorOverrides: ReadonlyMap<string, string>;
  readonly projectIcons: ReadonlyMap<string, ProjectIcon>;
  readonly groupsApi: ReturnType<typeof useGroups>;
  readonly featuresApi: FeaturesApi;
  readonly paths: ReturnType<typeof useWorkspacePaths>;
  readonly repoFacts: ReturnType<typeof useRepoFacts>;
  readonly workspaceOwnership: WorkspaceOwnershipMap | undefined;
  readonly unseenWorkspaces: Readonly<Record<string, readonly UnseenOwnedWorkspace[]>> | undefined;
  readonly viewStateStore: ReturnType<typeof useInboxViewState>;
  readonly viewState: HarborViewState;
  readonly viewStateApi: HarborViewStateApi;
  readonly sidebarActions: ReturnType<typeof useThreadActions>;
  readonly settledRowsPending: boolean;
  readonly threads: readonly PluginSidebarThread[];
  readonly workingSince: WorkingSince;
  readonly newThread: NewThreadApi;
  readonly lifecycle: LifecycleApi;
  readonly order: HarborOrderApi;
  readonly viewPreferences: ViewPreferencesApi;
  readonly sidebarPresets: SidebarPresetsApi;
}

export function useInboxSources(input: {
  readonly now: number;
  readonly onNavigate: () => void;
}): InboxSources {
  const { view, status, recovering, recoveryError, page, recover } = useThreadView();
  const hostThreads = view.threads;
  const projects = view.projects;
  const { providers } = useProviders();
  const rpc = useRpc<typeof harborRpcContract>();
  const { preferences, set: setAppearance } = useAppearance();
  const { overrides: projectColorOverrides } = useProjectColors();
  const projectIds = useMemo(() => projects.map((project) => project.id), [projects]);
  const { icons: projectIcons } = useProjectIcons({
    projectIds,
    enabled: preferences.autoProjectIcons,
  });
  const groupsApi = useGroups();
  const featuresApi = useFeatures();
  const paths = useWorkspacePaths();
  const repoFacts = useRepoFacts();
  const workspaceOwnership =
    preferences.workspaceOwnership === "filesystem" ? repoFacts.workspaceOwnership : undefined;
  const unseenWorkspaces =
    workspaceOwnership === undefined || !preferences.showUnregisteredWorktrees
      ? undefined
      : repoFacts.unseenWorkspaces;
  const environmentIds = useMemo(
    () => [
      ...new Set(
        hostThreads.flatMap((thread) =>
          thread.environment?.id === undefined || thread.environment?.id === null
            ? []
            : [thread.environment.id],
        ),
      ),
    ],
    [hostThreads],
  );
  const pullRequests = useWorkspacePullRequests(environmentIds);
  const viewStateStore = useInboxViewState();
  const sidebarActions = useThreadActions();
  const { threads: settledThreads, rowsPending: settledRowsPending } = useSettledThreads(input.now);
  const threads = useMemo(
    () => mergeSettledThreads(hostThreads, settledThreads),
    [hostThreads, settledThreads],
  );
  const workingSince = useWorkingSince(threads);
  const newThread = useNewThread({
    paths,
    hostThreads,
    openThread: sidebarActions.open,
    onNavigate: input.onNavigate,
  });
  const lifecycle = useLifecycle(threads);
  const order = useHarborOrder();
  const viewPreferences = useViewPreferences();
  const sidebarPresets = useSidebarPresets();
  const providerInfoById = useMemo<ReadonlyMap<string, ProviderGlyphInfo>>(
    () =>
      new Map(
        providers.map((provider) => [
          provider.id,
          {
            displayName: provider.displayName,
            logoUrl: provider.logoUrl,
          },
        ]),
      ),
    [providers],
  );

  return useMemo(
    () => ({
      view,
      status,
      recovering,
      recoveryError,
      page,
      recover,
      viewNotice: threadViewNotice(view.source),
      pullRequests,
      hostThreads,
      projects,
      providers,
      providerInfoById,
      rpc,
      preferences,
      setAppearance,
      projectColorOverrides,
      projectIcons,
      groupsApi,
      featuresApi,
      paths,
      repoFacts,
      workspaceOwnership,
      unseenWorkspaces,
      viewStateStore,
      viewState: viewStateStore.state,
      viewStateApi: viewStateStore.api,
      sidebarActions,
      settledRowsPending,
      threads,
      workingSince,
      newThread,
      lifecycle,
      order,
      viewPreferences,
      sidebarPresets,
    }),
    [
      view,
      status,
      recovering,
      recoveryError,
      page,
      recover,
      pullRequests,
      hostThreads,
      projects,
      providers,
      providerInfoById,
      rpc,
      preferences,
      setAppearance,
      projectColorOverrides,
      projectIcons,
      groupsApi,
      featuresApi,
      paths,
      repoFacts,
      workspaceOwnership,
      unseenWorkspaces,
      viewStateStore,
      sidebarActions,
      settledRowsPending,
      threads,
      workingSince,
      newThread,
      lifecycle,
      order,
      viewPreferences,
      sidebarPresets,
    ],
  );
}
