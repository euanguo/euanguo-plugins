import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import type { FeatureHubSection } from "@/components/feature-hub/hub-tab-ref";
import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import type { LifecycleApi } from "@/hooks/use-harbor-state";
import type { AppearanceKey } from "@/lib/domain/appearance";
import type {
  CaptainMemberOrigin,
  CaptainScopeKind,
  CaptainState,
} from "@/lib/domain/captain";
import type { HostSummary } from "@/lib/domain/host-identity";
import type { SidebarMode } from "@/lib/domain/organization";
import type { ProjectIcon } from "@/lib/domain/project-icons";
import type { WorkspacePaths } from "@/lib/domain/workspace";
import type {
  FeatureRowIcon,
  HarborPreferences,
} from "@/lib/domain/preferences";
import type { RootSelectionIntent } from "@/lib/domain/thread-management";
import type { WorkspaceNode } from "@/lib/domain/tree";
import type { WorkspaceChangeCount } from "@/lib/ui/workspace-change-counts";
import type { WorkspacePullRequest } from "@/lib/domain/pull-request";

export interface FamilyReorderInput {
  readonly sourceProjectId: string;
  readonly sourceRootId: string;
  readonly targetProjectId: string;
  readonly targetRootId: string;
  readonly position: "before" | "after";
}

export interface WorkspaceLaunch {
  readonly node: WorkspaceNode;
  readonly projectId: string;
  readonly projectName: string;
}

export interface ProjectRowIdentity {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly icon?: ProjectIcon;
}

export interface CaptainMenuTarget {
  readonly threadId: string;
  readonly title: string;
  readonly scopeKind: CaptainScopeKind;
  readonly featureId: string | null;
  readonly state: CaptainState;
  readonly memberCount: number;
  readonly pendingCount: number;
  readonly statusText: string | null;
}

export interface CaptainMemberLinkInfo {
  readonly captainThreadId: string;
  readonly captainTitle: string;
  readonly origin: CaptainMemberOrigin;
}

export interface CaptainTreeActions {
  readonly enabled: boolean;
  readonly activeCaptains: readonly CaptainMenuTarget[];
  readonly captainOfThread: (threadId: string) => CaptainMenuTarget | undefined;
  readonly memberOfThread: (threadId: string) => CaptainMemberLinkInfo | undefined;
  readonly onPromoteCaptain: (input: {
    readonly threadId: string;
    readonly scopeKind: CaptainScopeKind;
    readonly featureId?: string | null;
  }) => Promise<boolean>;
  readonly onDemoteCaptain: (threadId: string) => void;
  readonly onAdoptToCaptain: (
    captainThreadId: string,
    crewThreadIds: readonly string[],
  ) => void;
  readonly onReleaseFromCaptain: (
    captainThreadId: string,
    crewThreadId: string,
  ) => void;
}

/** Stable callbacks and presentation metadata for the inbox tree. */
export interface TreeActions {
  /**
   * Primary layout lens (`threads` Project Tree, `workspaces` card list,
   * or `focus` cross-project status lanes).
   */
  readonly firstLevel: SidebarMode;
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  /** Human-readable host name keyed by host ID, when known. */
  readonly hostNameById?: ReadonlyMap<string, string>;
  /** Optional detailed host descriptors keyed by host ID. */
  readonly hostsById?: Readonly<Record<string, HostSummary>>;
  /** Resolved primary/local host ID for `"remote-only"` badge filtering. */
  readonly primaryHostId?: string | null;
  /** Number of distinct known hosts. */
  readonly distinctHostCount?: number;
  /** Project presentation metadata keyed by project ID (for cross-project lists). */
  readonly projectById?: ReadonlyMap<string, ProjectRowIdentity>;
  /** Physical repository metadata keyed by project ID. */
  readonly repoByProject?: ReadonlyMap<
    string,
    { readonly repoKey: string; readonly remoteUrl: string | null }
  >;
  readonly preferences: HarborPreferences;
  readonly onNavigate: () => void;
  readonly selectionHintId: string;
  readonly onToggleRoot: (
    threadId: string,
    intent: RootSelectionIntent,
  ) => void;
  readonly onNewThreadInWorkspace: (launch: WorkspaceLaunch) => void;
  readonly reorderEnabled: boolean;
  readonly reorderDisabledReason: string | null;
  readonly workspaceReorderEnabled: boolean;
  readonly workspaceReorderDisabledReason: string | null;
  readonly onWorkspaceReorder: (input: {
    sourceProjectId: string;
    sourceKey: string;
    targetProjectId: string;
    targetKey: string;
    position: "before" | "after";
  }) => void;
  readonly onWorkspaceKeyboardMove: (
    projectId: string,
    workspaceKey: string,
    direction: -1 | 1,
  ) => void;
  readonly onReorder: (input: FamilyReorderInput) => void;
  readonly onKeyboardMove: (
    projectId: string,
    rootId: string,
    direction: -1 | 1,
  ) => void;
  readonly pinnedReorderEnabled: boolean;
  readonly pinnedReorderDisabledReason: string | null;
  readonly onPinnedKeyboardMove: (
    rootId: string,
    direction: -1 | 1,
  ) => void;
  readonly onUnarchiveArchived: (threadId: string) => void;
  readonly onGroupMove?: (groupId: string, delta: -1 | 1) => void;
  readonly onRenameGroup: (groupId: string, name: string) => void;
  readonly onRemoveGroup: (groupId: string) => void;
  readonly onRenameWorktree: (environmentId: string, name: string) => void;
  readonly featureOfWorkspace?: (ref: WorkspaceNode["ref"]) => {
    readonly id: string;
    readonly name: string;
    /** True when the path puts it there; false when it was adopted from outside. */
    readonly byPath: boolean;
  } | null;
  /** Open a feature in the Features section and scroll to it. */
  readonly onRevealFeature?: (featureId: string) => void;
  readonly onAdoptWorkspace?: (environmentId: string, featureId: string | null) => void;
  readonly adoptableFeatures?: readonly { readonly id: string; readonly name: string }[];
  /** Resolves whether a thread belongs to an active/parked feature physically or via explicit link. */
  readonly threadFeatureLink?: (thread: PluginSidebarThread) => {
    readonly kind: "owned" | "linked";
    readonly id: string;
    readonly name: string;
  } | null;
  readonly onLinkThreadToFeature?: (threadId: string, featureId: string | null) => void;
  readonly onOpenFeatureHub?: (featureId: string, section?: FeatureHubSection) => void;
  readonly onPromoteWorkspace?: (input: {
    readonly environmentId: string;
    readonly workspaceLabel: string;
    readonly branch: string | null;
    readonly projectId: string;
  }) => void;
  readonly onActivateOrphanWorktree?: (input: {
    readonly hostId: string;
    readonly projectId: string;
    readonly path: string;
    readonly branch: string | null;
  }) => void;
  readonly onSetFeatureRowIcon?: (
    icon: FeatureRowIcon,
    visible: boolean,
  ) => void;
  readonly onResetFeatureRowIcons?: () => void;
  readonly onPatchAppearance?: (
    patch: Partial<Record<AppearanceKey, unknown>>,
  ) => void;
  /** Pure Captain state and callbacks injected by the inbox without leaking store hooks into menu modules. */
  readonly captain?: CaptainTreeActions;
}

/** Frequently-changing live state read by rows across the inbox tree. */
export interface TreeLiveState {
  readonly activeThreadId: string | null;
  readonly activeWorkspaceKey: string | null;
  readonly activeFeatureId: string | null;
  readonly searching: boolean;
  readonly forceExpanded: boolean;
  readonly now: number;
  readonly lifecycle: LifecycleApi;
  readonly paths: WorkspacePaths;
  readonly pullRequests: ReadonlyMap<string, WorkspacePullRequest>;
  readonly workspaceChanges: ReadonlyMap<string, WorkspaceChangeCount>;
  readonly activeConflictEnvIds: ReadonlySet<string>;
  readonly selectionMode: boolean;
  readonly selectedRootIds: ReadonlySet<string>;
  readonly archivedByProject: ReadonlyMap<
    string,
    readonly PluginSidebarThread[]
  >;
}
