/**
 * Unified Harbor client store (`useSyncExternalStore` + warm-start snapshots).
 *
 * Replaces 15+ independent cold-start RPC hooks and 11 realtime subscriptions
 * with:
 * - Cold start: at most 2 RPC calls (`getSidebarBootstrap({})` + `getWorkspaceState({})`)
 *   shared across every mounted slot (`ThreadInbox`, `WorkspaceBreadcrumb`,
 *   `WorkspaceTabs`, `TitleAttention`, `HarborSettingsSection`, `FeatureHubPanel`).
 * - Realtime updates: 3 coarse channels (`SIDEBAR_CHANNEL`, `CONFIG_CHANNEL`,
 *   `FEATURES_CHANNEL`) triggering scoped delta reads (`getSidebarBootstrap({ scopes })`)
 *   while preserving strict `Object.is` referential stability on unchanged slices.
 */
import { APPEARANCE_DEFAULTS, resolveAppearance, type AppearanceValues } from "@/lib/domain/appearance";
import { DEFAULT_AGENT_ACCESS_TIER, type AgentAccessTier } from "@/lib/domain/agent-access";
import {
  DEFAULT_CAPTAIN_SETTINGS,
  type CaptainMemberRecord,
  type CaptainRecord,
  type CaptainSettings,
  type CaptainWakeLogRecord,
} from "@/lib/domain/captain";
import type { Feature, FeatureAssignment, FeatureMember, FeatureRefLink } from "@/lib/domain/features";
import type { FeatureDispatchPolicy, FeatureMetaSummary } from "@/lib/domain/feature-meta";
import type { GroupAssignment, ProjectGroup } from "@/lib/domain/groups";
import { rowsMatch, type ThreadLifecycleRow } from "@/lib/domain/lifecycle";
import type { ManualOrderMap } from "@/lib/domain/manual-order";
import { DEFAULT_ORGANIZATION_MODE, DEFAULT_SIDEBAR_MODE, type SidebarMode } from "@/lib/domain/organization";
import { DEFAULT_SCOPE_STRIP_MODE } from "@/lib/domain/scope-strip";
import type { ProjectIcon } from "@/lib/domain/project-icons";
import { NO_REPO_FACTS, type RepoFacts } from "@/lib/domain/repo-identity";
import type { SettledThreadRow } from "@/lib/domain/settled-threads";
import { DEFAULT_PROJECT_SORT, DEFAULT_THREAD_SORT, DEFAULT_WORKTREE_SORT } from "@/lib/domain/sort-modes";
import type { WorkspacePaths } from "@/lib/domain/workspace";
import type { NestMigrationPreview } from "@/lib/schemas/settings";
import type { UserSidebarPreset } from "@/lib/schemas/sidebar-preset";
import { defineStoreSnapshot } from "@/lib/persistence/snapshot";
import {
  GROUPS_SNAPSHOT_CODEC,
  ORDER_SNAPSHOT_CODEC,
  VIEW_PREFERENCES_SNAPSHOT_CODEC,
  WORKSPACE_PATHS_SNAPSHOT_CODEC,
  type ViewPreferencesSnapshot,
} from "@/lib/persistence/store-persistence";
import { readWarmStartRows, writeWarmStartRows } from "@/lib/persistence/warm-start";
import { coalesceDecision, REALTIME_COALESCE_MS } from "@/lib/ui/realtime-coalesce";

export interface HarborRpc {
  call(
    method: "getSidebarBootstrap",
    input: { readonly scopes?: readonly BootstrapScope[] },
  ): Promise<unknown>;
  call(
    method: "getWorkspaceState",
    input: { readonly refreshFacts?: boolean },
  ): Promise<{
    readonly paths: WorkspacePaths;
    readonly repoFacts: RepoFacts;
  }>;
}
export type BootstrapScope =
  | "appearance"
  | "viewPreferences"
  | "groups"
  | "order"
  | "pinned"
  | "lifecycle"
  | "settledThreads"
  | "colors"
  | "icons"
  | "presets"
  | "features"
  | "nestMigration"
  | "agentAccess"
  | "captain";

export interface CaptainStateSlice {
  readonly settings: CaptainSettings;
  readonly captains: readonly CaptainRecord[];
  readonly members: readonly CaptainMemberRecord[];
  readonly pendingCounts: Readonly<Record<string, number>>;
  readonly recentWakeLogs: readonly CaptainWakeLogRecord[];
  readonly ready: boolean;
}

export interface FeatureStateSlice {
  readonly features: readonly Feature[];
  readonly members: readonly FeatureMember[];
  readonly refLinks: readonly FeatureRefLink[];
  readonly adoptions: FeatureAssignment;
  readonly threadLinks: Readonly<Record<string, string>>;
  readonly dispatchPolicies: Readonly<Record<string, FeatureDispatchPolicy>>;
  readonly homeProjects: Readonly<Record<string, string>>;
  readonly featureProjectIds: readonly string[];
  readonly meta: Readonly<Record<string, FeatureMetaSummary>>;
  readonly ready: boolean;
}

export interface HarborClientState {
  readonly appearance: AppearanceValues;
  readonly appearanceReady: boolean;
  readonly appearanceError: string | null;
  readonly viewPreferences: ViewPreferencesSnapshot;
  readonly viewPreferencesReady: boolean;
  readonly groups: readonly ProjectGroup[];
  readonly groupAssignment: GroupAssignment;
  readonly groupsReady: boolean;
  readonly order: {
    readonly projects: ManualOrderMap;
    readonly families: ManualOrderMap;
    readonly workspaces: ManualOrderMap;
    readonly revision: number;
    readonly ready: boolean;
    readonly changedElsewhere: boolean;
  };
  readonly pinnedOrder: readonly string[];
  readonly lifecycleRows: ReadonlyMap<string, ThreadLifecycleRow>;
  readonly lifecycleReady: boolean;
  readonly lifecycleServerLoaded: boolean;
  readonly settledRows: readonly SettledThreadRow[];
  readonly settledRowsPending: boolean;
  readonly projectColors: ReadonlyMap<string, string>;
  readonly projectColorsLoading: boolean;
  readonly projectIcons: ReadonlyMap<string, ProjectIcon>;
  readonly projectIconsLoading: boolean;
  readonly sidebarPresets: readonly UserSidebarPreset[];
  readonly sidebarPresetsReady: boolean;
  readonly features: FeatureStateSlice;
  readonly nestMigration: NestMigrationPreview | null;
  readonly nestMigrationLoading: boolean;
  readonly agentAccess: AgentAccessTier;
  readonly captain: CaptainStateSlice;
  readonly workspacePaths: WorkspacePaths;
  readonly repoFacts: RepoFacts;
  readonly workspaceReady: boolean;
  readonly bootstrapLoaded: boolean;
}

const appearanceSnapshot = defineStoreSnapshot<AppearanceValues>("appearance:v2", {
  persist: {
    encode: (v) => JSON.stringify(v),
    decode: (s) => {
      try {
        return resolveAppearance(JSON.parse(s));
      } catch {
        return null;
      }
    },
  },
});
const groupsSnapshot = defineStoreSnapshot("groups", { persist: GROUPS_SNAPSHOT_CODEC });
const orderSnapshot = defineStoreSnapshot("manual-order", { persist: ORDER_SNAPSHOT_CODEC });
const viewPreferencesSnapshot = defineStoreSnapshot("view-preferences", {
  persist: VIEW_PREFERENCES_SNAPSHOT_CODEC,
});
const workspacePathsSnapshot = defineStoreSnapshot("workspace-paths", {
  persist: WORKSPACE_PATHS_SNAPSHOT_CODEC,
});
const repoFactsSnapshot = defineStoreSnapshot<RepoFacts>("repo-facts");
const colorsSnapshot = defineStoreSnapshot<ReadonlyMap<string, string>>("project-colors");
const iconsSnapshot = defineStoreSnapshot<{ icons: ReadonlyMap<string, ProjectIcon> }>("project-icons");
const settledSnapshot = defineStoreSnapshot<readonly SettledThreadRow[]>("settled-threads");
const presetsSnapshot = defineStoreSnapshot<readonly UserSidebarPreset[]>("sidebarPresets:v1");

const DEFAULT_VIEW_PREFERENCES: ViewPreferencesSnapshot = {
  projectSort: DEFAULT_PROJECT_SORT,
  threadSort: DEFAULT_THREAD_SORT,
  worktreeSort: DEFAULT_WORKTREE_SORT,
  organizationMode: DEFAULT_ORGANIZATION_MODE,
  sidebarMode: DEFAULT_SIDEBAR_MODE,
  scopeStrip: DEFAULT_SCOPE_STRIP_MODE,
};

const EMPTY_PATHS: WorkspacePaths = { environments: {}, projects: {} };

const EMPTY_FEATURES: FeatureStateSlice = {
  features: [],
  members: [],
  refLinks: [],
  adoptions: {},
  threadLinks: {},
  dispatchPolicies: {},
  homeProjects: {},
  featureProjectIds: [],
  meta: {},
  ready: false,
};

const EMPTY_CAPTAIN: CaptainStateSlice = {
  settings: DEFAULT_CAPTAIN_SETTINGS,
  captains: [],
  members: [],
  pendingCounts: {},
  recentWakeLogs: [],
  ready: false,
};

function createInitialState(): HarborClientState {
  const appSeed = appearanceSnapshot.read();
  const viewSeed = viewPreferencesSnapshot.read();
  const groupSeed = groupsSnapshot.read();
  const orderSeed = orderSnapshot.read();
  const lifecycleSeed = readWarmStartRows();
  const colorsSeed = colorsSnapshot.read();
  const iconsSeed = iconsSnapshot.read();
  const settledSeed = settledSnapshot.read();
  const presetsSeed = presetsSnapshot.read();
  const pathsSeed = workspacePathsSnapshot.read();
  const factsSeed = repoFactsSnapshot.read();

  return {
    appearance: appSeed ?? { ...APPEARANCE_DEFAULTS },
    appearanceReady: appSeed !== undefined,
    appearanceError: null,
    viewPreferences: viewSeed ?? DEFAULT_VIEW_PREFERENCES,
    viewPreferencesReady: viewSeed !== undefined,
    groups: groupSeed?.groups ?? [],
    groupAssignment: groupSeed?.assignment ?? {},
    groupsReady: groupSeed !== undefined,
    order: {
      projects: orderSeed?.projects ?? {},
      families: orderSeed?.families ?? {},
      workspaces: orderSeed?.workspaces ?? {},
      revision: 0,
      ready: orderSeed !== undefined,
      changedElsewhere: false,
    },
    pinnedOrder: [],
    lifecycleRows: new Map((lifecycleSeed ?? []).map((r) => [r.threadId, r])),
    lifecycleReady: lifecycleSeed !== null,
    lifecycleServerLoaded: false,
    settledRows: settledSeed ?? [],
    settledRowsPending: settledSeed === undefined,
    projectColors: colorsSeed ?? new Map(),
    projectColorsLoading: colorsSeed === undefined,
    projectIcons: iconsSeed?.icons ?? new Map(),
    projectIconsLoading: iconsSeed === undefined,
    sidebarPresets: presetsSeed ?? [],
    sidebarPresetsReady: presetsSeed !== undefined,
    features: EMPTY_FEATURES,
    nestMigration: null,
    nestMigrationLoading: true,
    agentAccess: DEFAULT_AGENT_ACCESS_TIER,
    captain: EMPTY_CAPTAIN,
    workspacePaths: pathsSeed ?? EMPTY_PATHS,
    repoFacts: factsSeed ?? NO_REPO_FACTS,
    workspaceReady: pathsSeed !== undefined && factsSeed !== undefined,
    bootstrapLoaded: false,
  };
}

export function readStoredSidebarMode(): SidebarMode | null {
  return viewPreferencesSnapshot.read()?.sidebarMode ?? null;
}

export interface HarborStoreInstance {
  getState: () => HarborClientState;
  subscribe: (listener: () => void) => () => void;
  setState: (updater: (prev: HarborClientState) => HarborClientState) => void;
  ensureInitialized: (rpc: HarborRpc) => void;
  refreshBootstrap: (rpc: HarborRpc, scopes?: readonly BootstrapScope[]) => Promise<void>;
  refreshWorkspace: (rpc: HarborRpc, refreshFacts?: boolean) => Promise<void>;
  enqueueRealtimeScopes: (rpc: HarborRpc, scopes: readonly BootstrapScope[]) => void;
  syncWorkspaceSignature: (rpc: HarborRpc, signature: string) => void;
  getActiveRpc: () => HarborRpc | null;
}

const ALL_SCOPES: readonly BootstrapScope[] = [
  "appearance",
  "viewPreferences",
  "groups",
  "order",
  "pinned",
  "lifecycle",
  "settledThreads",
  "colors",
  "icons",
  "presets",
  "features",
  "nestMigration",
  "agentAccess",
  "captain",
];

function createHarborStore(): HarborStoreInstance {
  let state = createInitialState();
  const listeners = new Set<() => void>();
  let activeRpc: HarborRpc | null = null;
  let bootPromise: Promise<void> | null = null;
  let workspacePromise: Promise<void> | null = null;
  let lastWorkspaceSignature = "";
  let bootstrapSeq = 0;
  let workspaceSeq = 0;
  let lastRealtimeAt = 0;
  const pendingScopes = new Set<BootstrapScope>();
  let scopeFlushTimer: ReturnType<typeof setTimeout> | null = null;

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const setState = (updater: (prev: HarborClientState) => HarborClientState) => {
    const next = updater(state);
    if (Object.is(next, state)) return;
    state = next;
    emit();
  };

  const applyBootstrap = (data: Record<string, unknown>) => {
    setState((prev) => {
      let next = prev;
      if (data.appearance !== undefined) {
        const resolved = resolveAppearance(data.appearance);
        appearanceSnapshot.write(resolved);
        next = {
          ...next,
          appearance: resolved,
          appearanceReady: true,
          appearanceError: null,
        };
      }
      if (data.viewPreferences !== undefined) {
        const vp = data.viewPreferences as ViewPreferencesSnapshot;
        viewPreferencesSnapshot.write(vp);
        next = { ...next, viewPreferences: vp, viewPreferencesReady: true };
      }
      if (data.groups !== undefined) {
        const g = data.groups as { groups: readonly ProjectGroup[]; assignment: GroupAssignment };
        groupsSnapshot.write({ groups: g.groups, assignment: g.assignment });
        next = { ...next, groups: g.groups, groupAssignment: g.assignment, groupsReady: true };
      }
      if (data.order !== undefined) {
        const o = data.order as {
          projects: ManualOrderMap;
          families: ManualOrderMap;
          workspaces: ManualOrderMap;
          revision: number;
        };
        orderSnapshot.write({ projects: o.projects, families: o.families, workspaces: o.workspaces });
        next = {
          ...next,
          order: {
            ...next.order,
            projects: o.projects,
            families: o.families,
            workspaces: o.workspaces,
            revision: o.revision,
            ready: true,
          },
        };
      }
      if (data.pinned !== undefined) {
        const p = data.pinned as { threadIds: readonly string[] };
        const unchanged =
          next.pinnedOrder.length === p.threadIds.length &&
          next.pinnedOrder.every((id, index) => id === p.threadIds[index]);
        if (!unchanged) {
          next = { ...next, pinnedOrder: p.threadIds };
        }
      }
      if (data.lifecycle !== undefined) {
        const l = data.lifecycle as { rows: readonly ThreadLifecycleRow[] };
        writeWarmStartRows(l.rows);
        const unchanged = rowsMatch(prev.lifecycleRows, l.rows);
        const updatedRows = unchanged
          ? prev.lifecycleRows
          : new Map(l.rows.map((r) => [r.threadId, r]));
        if (!unchanged || !next.lifecycleReady || !next.lifecycleServerLoaded) {
          next = {
            ...next,
            lifecycleRows: updatedRows,
            lifecycleReady: true,
            lifecycleServerLoaded: true,
          };
        }
      }
      if (data.settledThreads !== undefined) {
        const s = data.settledThreads as { threads: readonly SettledThreadRow[] };
        settledSnapshot.write(s.threads);
        next = { ...next, settledRows: s.threads, settledRowsPending: false };
      }
      if (data.colors !== undefined) {
        const c = data.colors as { colors: readonly { projectId: string; color: string }[] };
        const map = new Map(c.colors.map(({ projectId, color }) => [projectId, color]));
        colorsSnapshot.write(map);
        next = { ...next, projectColors: map, projectColorsLoading: false };
      }
      if (data.icons !== undefined) {
        const ic = data.icons as { icons: readonly { projectId: string; icon: ProjectIcon | null }[] };
        const map = new Map<string, ProjectIcon>();
        for (const row of ic.icons) {
          if (row.icon !== null) map.set(row.projectId, row.icon);
        }
        iconsSnapshot.write({ icons: map });
        next = { ...next, projectIcons: map, projectIconsLoading: false };
      }
      if (data.presets !== undefined) {
        const pr = data.presets as { presets: readonly UserSidebarPreset[] };
        presetsSnapshot.write(pr.presets);
        next = { ...next, sidebarPresets: pr.presets, sidebarPresetsReady: true };
      }
      if (data.features !== undefined) {
        const f = data.features as Partial<Omit<FeatureStateSlice, "ready">> &
          Pick<
            FeatureStateSlice,
            "features" | "members" | "refLinks" | "adoptions" | "homeProjects" | "featureProjectIds" | "meta"
          >;
        next = {
          ...next,
          features: {
            ...f,
            threadLinks: f.threadLinks ?? {},
            dispatchPolicies: f.dispatchPolicies ?? {},
            ready: true,
          },
        };
      }
      if (data.nestMigration !== undefined) {
        next = {
          ...next,
          nestMigration: data.nestMigration as NestMigrationPreview,
          nestMigrationLoading: false,
        };
      }
      if (data.agentAccess !== undefined) {
        const aa = data.agentAccess as { tier: AgentAccessTier };
        if (aa.tier !== next.agentAccess) {
          next = { ...next, agentAccess: aa.tier };
        }
      }
      if (data.captain !== undefined) {
        const c = data.captain as {
          settings: CaptainSettings;
          captains: readonly CaptainRecord[];
          members: readonly CaptainMemberRecord[];
          pendingCounts: Readonly<Record<string, number>>;
          recentWakeLogs?: readonly CaptainWakeLogRecord[];
        };
        next = {
          ...next,
          captain: {
            settings: c.settings,
            captains: c.captains,
            members: c.members,
            pendingCounts: c.pendingCounts,
            recentWakeLogs: c.recentWakeLogs ?? [],
            ready: true,
          },
        };
      }
      if (!next.bootstrapLoaded) next = { ...next, bootstrapLoaded: true };
      return next;
    });
  };

  const refreshBootstrap = async (
    rpc: HarborRpc,
    scopes?: readonly BootstrapScope[],
  ): Promise<void> => {
    activeRpc = rpc;
    const seq = ++bootstrapSeq;
    const input = scopes && scopes.length > 0 ? { scopes: [...scopes] } : {};
    const data = await rpc.call("getSidebarBootstrap", input);
    if (seq < bootstrapSeq && scopes === undefined) return;
    applyBootstrap(data as unknown as Parameters<typeof applyBootstrap>[0]);
  };

  const refreshWorkspace = async (
    rpc: HarborRpc,
    refreshFacts = false,
  ): Promise<void> => {
    activeRpc = rpc;
    const seq = ++workspaceSeq;
    const result = await rpc.call(
      "getWorkspaceState",
      refreshFacts ? { refreshFacts: true } : {},
    );
    if (seq !== workspaceSeq) return;
    workspacePathsSnapshot.write(result.paths);
    repoFactsSnapshot.write(result.repoFacts);
    setState((prev) => ({
      ...prev,
      workspacePaths: result.paths,
      repoFacts: result.repoFacts,
      workspaceReady: true,
    }));
  };

  const ensureInitialized = (rpc: HarborRpc) => {
    activeRpc = rpc;
    if (bootPromise === null) {
      bootPromise = refreshBootstrap(rpc).catch(() => {
        setState((prev) => ({
          ...prev,
          appearanceReady: true,
          viewPreferencesReady: true,
          groupsReady: true,
          order: { ...prev.order, ready: true },
          lifecycleReady: true,
          settledRowsPending: false,
          projectColorsLoading: false,
          projectIconsLoading: false,
          sidebarPresetsReady: true,
          features: { ...prev.features, ready: true },
          captain: { ...prev.captain, ready: true },
          nestMigrationLoading: false,
          bootstrapLoaded: true,
        }));
      });
    }
    if (workspacePromise === null) {
      workspacePromise = refreshWorkspace(rpc).catch(() => {
        setState((prev) => ({ ...prev, workspaceReady: true }));
      });
    }
  };

  const flushScopes = () => {
    scopeFlushTimer = null;
    lastRealtimeAt = Date.now();
    if (activeRpc === null || pendingScopes.size === 0) return;
    const scopes = [...pendingScopes];
    pendingScopes.clear();
    void refreshBootstrap(
      activeRpc,
      scopes.length >= ALL_SCOPES.length ? undefined : scopes,
    ).catch(() => {});
  };

  const enqueueRealtimeScopes = (
    rpc: HarborRpc,
    scopes: readonly BootstrapScope[],
  ) => {
    activeRpc = rpc;
    for (const s of scopes) pendingScopes.add(s);
    const decision = coalesceDecision({
      now: Date.now(),
      lastRunAt: lastRealtimeAt,
      windowMs: REALTIME_COALESCE_MS,
      trailingScheduled: scopeFlushTimer !== null,
    });
    if (decision.kind === "run-now") {
      flushScopes();
    } else if (decision.kind === "schedule") {
      scopeFlushTimer = setTimeout(flushScopes, decision.delayMs);
    }
  };

  const syncWorkspaceSignature = (rpc: HarborRpc, signature: string) => {
    activeRpc = rpc;
    if (lastWorkspaceSignature === "") {
      lastWorkspaceSignature = signature;
      return;
    }
    if (lastWorkspaceSignature !== signature) {
      lastWorkspaceSignature = signature;
      void refreshWorkspace(rpc).catch(() => {});
    }
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setState,
    ensureInitialized,
    refreshBootstrap,
    refreshWorkspace,
    enqueueRealtimeScopes,
    syncWorkspaceSignature,
    getActiveRpc: () => activeRpc,
  };
}

const singletonStore = createHarborStore();

export function getHarborStore(): HarborStoreInstance {
  return singletonStore;
}

export function createIsolatedHarborStoreForTests(): HarborStoreInstance {
  return createHarborStore();
}

export function publishAppearanceSnapshot(values: AppearanceValues): void {
  appearanceSnapshot.write(values);
  singletonStore.setState((prev) => ({
    ...prev,
    appearance: values,
    appearanceReady: true,
    appearanceError: null,
  }));
}

export function publishViewPreferencesSnapshot(vp: ViewPreferencesSnapshot): void {
  viewPreferencesSnapshot.write(vp);
  singletonStore.setState((prev) => ({
    ...prev,
    viewPreferences: vp,
    viewPreferencesReady: true,
  }));
}

export function updateLastAppliedPresetStorage(presetId: string | null): void {
  try {
    if (presetId === null) window.localStorage.removeItem("harbor:last-preset-id:v1");
    else window.localStorage.setItem("harbor:last-preset-id:v1", presetId);
  } catch {
    // Ignore storage unavailability.
  }
}

export function readLastAppliedPresetStorage(): string | null {
  try {
    return typeof window === "undefined"
      ? null
      : window.localStorage.getItem("harbor:last-preset-id:v1");
  } catch {
    return null;
  }
}
