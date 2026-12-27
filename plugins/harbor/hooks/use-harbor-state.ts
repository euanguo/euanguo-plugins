import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { useHarborStore } from "@/hooks/use-harbor-store";
import {
  type AppearanceKey,
  type AppearanceValues,
  resolveAppearance,
} from "@/lib/domain/appearance";
import type { GroupAssignment, ProjectGroup } from "@/lib/domain/groups";
import { threadIsWorking } from "@/lib/domain/inbox";
import {
  canPark,
  hasExpiredSnoozeSince,
  nextWakeDelayMs,
  resolveShelf,
  type ThreadActivitySignals,
  type ThreadLifecycleRow,
  type ThreadShelf,
  wokenSettledThreadIds,
} from "@/lib/domain/lifecycle";
import type { OrganizationMode, SidebarMode } from "@/lib/domain/organization";
import { type HarborPreferences, resolveHarborPreferences } from "@/lib/domain/preferences";
import type { ProjectIcon } from "@/lib/domain/project-icons";
import type { RepoFacts } from "@/lib/domain/repo-identity";
import { errorMessage } from "@/lib/domain/rpc-error";
import type { ScopeStripMode } from "@/lib/domain/scope-strip";
import { isWithinSettledWindow, toSidebarThread } from "@/lib/domain/settled-threads";
import type { ProjectSortMode, ThreadSortMode, WorktreeSortMode } from "@/lib/domain/sort-modes";
import type { WorkspacePaths } from "@/lib/domain/workspace";
import type { WorkspaceOwnershipMap } from "@/lib/domain/workspace-ownership";
import type {
  RenameSidebarPresetInput,
  SaveSidebarPresetInput,
  UserSidebarPreset,
} from "@/lib/schemas/sidebar-preset";
import { announceToSidebar } from "@/lib/ui/clipboard";
import {
  getHarborStore,
  publishAppearanceSnapshot,
  publishViewPreferencesSnapshot,
  readLastAppliedPresetStorage,
  readStoredSidebarMode,
  updateLastAppliedPresetStorage,
} from "@/lib/ui/harbor-store";
import type { harborRpcContract } from "@/server/contract";

export { readStoredSidebarMode };

export interface AppearanceApi {
  readonly values: AppearanceValues;
  readonly preferences: HarborPreferences;
  readonly ready: boolean;
  readonly error: string | null;
  clearError: () => void;
  set: (patch: Partial<Record<AppearanceKey, unknown>>) => Promise<AppearanceValues | null>;
}

export function useAppearance(): AppearanceApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const values = useHarborStore((s) => s.appearance);
  const ready = useHarborStore((s) => s.appearanceReady);
  const error = useHarborStore((s) => s.appearanceError);
  const writeSeqRef = useRef(0);

  const clearError = useCallback(
    () => store.setState((prev) => ({ ...prev, appearanceError: null })),
    [store],
  );

  const set = useCallback(
    async (patch: Partial<Record<AppearanceKey, unknown>>): Promise<AppearanceValues | null> => {
      const seq = ++writeSeqRef.current;
      store.setState((prev) => ({
        ...prev,
        appearanceError: null,
        appearance: resolveAppearance({ ...prev.appearance, ...patch }),
      }));
      try {
        const result = await rpc.call("setAppearance", patch as never);
        const resolved = resolveAppearance(result);
        if (seq === writeSeqRef.current) {
          publishAppearanceSnapshot(resolved);
        }
        return resolved;
      } catch (caught) {
        const msg = errorMessage(caught, "Could not save appearance settings.");
        store.setState((prev) => ({ ...prev, appearanceError: msg }));
        void store.refreshBootstrap(rpc, ["appearance"]).catch(() => {});
        return null;
      }
    },
    [rpc, store],
  );

  const preferences = useMemo(() => resolveHarborPreferences(values), [values]);

  return useMemo(
    () => ({ values, preferences, ready, error, clearError, set }),
    [values, preferences, ready, error, clearError, set],
  );
}

export interface GroupsApi {
  readonly groups: readonly ProjectGroup[];
  readonly assignment: GroupAssignment;
  readonly ready: boolean;
  refresh: () => void;
}

export function useGroups(): GroupsApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const groups = useHarborStore((s) => s.groups);
  const assignment = useHarborStore((s) => s.groupAssignment);
  const ready = useHarborStore((s) => s.groupsReady);

  const refresh = useCallback(() => {
    void store.refreshBootstrap(rpc, ["groups"]).catch(() => {});
  }, [rpc, store]);

  return useMemo(
    () => ({ groups, assignment, ready, refresh }),
    [groups, assignment, ready, refresh],
  );
}

export interface ViewPreferencesApi {
  readonly projectSort: ProjectSortMode;
  readonly threadSort: ThreadSortMode;
  readonly worktreeSort: WorktreeSortMode;
  readonly organizationMode: OrganizationMode;
  readonly sidebarMode: SidebarMode;
  readonly scopeStrip: ScopeStripMode;
  readonly ready: boolean;
  setProjectSort: (mode: ProjectSortMode) => void;
  setThreadSort: (mode: ThreadSortMode) => void;
  setWorktreeSort: (mode: WorktreeSortMode) => void;
  setOrganizationMode: (mode: OrganizationMode) => void;
  setSidebarMode: (mode: SidebarMode) => void;
  setScopeStrip: (mode: ScopeStripMode) => void;
}

export function useViewPreferences(): ViewPreferencesApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const prefs = useHarborStore((s) => s.viewPreferences);
  const ready = useHarborStore((s) => s.viewPreferencesReady);

  const setField = useCallback(
    <K extends keyof Omit<ViewPreferencesApi, "ready" | `set${string}`>>(
      key: K,
      value: ViewPreferencesApi[K],
    ) => {
      const next = { ...store.getState().viewPreferences, [key]: value };
      publishViewPreferencesSnapshot(next);
      void rpc.call("setViewPreferences", { [key]: value }).catch(() => {
        void store.refreshBootstrap(rpc, ["viewPreferences"]).catch(() => {});
      });
    },
    [rpc, store],
  );

  return useMemo(
    () => ({
      ...prefs,
      ready,
      setProjectSort: (mode) => setField("projectSort", mode),
      setThreadSort: (mode) => setField("threadSort", mode),
      setWorktreeSort: (mode) => setField("worktreeSort", mode),
      setOrganizationMode: (mode) => setField("organizationMode", mode),
      setSidebarMode: (mode) => setField("sidebarMode", mode),
      setScopeStrip: (mode) => setField("scopeStrip", mode),
    }),
    [prefs, ready, setField],
  );
}

const LAST_PRESET_EVENT = "harbor:last-preset-changed";

export function publishLastAppliedPresetId(presetId: string | null): void {
  updateLastAppliedPresetStorage(presetId);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(LAST_PRESET_EVENT, { detail: presetId }));
  }
}

export interface SidebarPresetsApi {
  readonly presets: readonly UserSidebarPreset[];
  readonly ready: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly lastAppliedPresetId: string | null;
  clearError: () => void;
  setLastAppliedPresetId: (id: string | null) => void;
  savePreset: (input: SaveSidebarPresetInput) => Promise<UserSidebarPreset | null>;
  renamePreset: (input: RenameSidebarPresetInput) => Promise<UserSidebarPreset | null>;
  deletePreset: (id: string) => Promise<boolean>;
}

export function useSidebarPresets(): SidebarPresetsApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const presets = useHarborStore((s) => s.sidebarPresets);
  const ready = useHarborStore((s) => s.sidebarPresetsReady);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastAppliedPresetId, setLastAppliedState] = useState<string | null>(
    readLastAppliedPresetStorage,
  );
  const lastAppliedRef = useRef(lastAppliedPresetId);
  lastAppliedRef.current = lastAppliedPresetId;

  useEffect(() => {
    const onHint = (event: Event) => {
      if (event instanceof CustomEvent) {
        setLastAppliedState(typeof event.detail === "string" ? event.detail : null);
      }
    };
    window.addEventListener(LAST_PRESET_EVENT, onHint);
    return () => window.removeEventListener(LAST_PRESET_EVENT, onHint);
  }, []);

  const clearError = useCallback(() => setError(null), []);
  const setLastAppliedPresetId = useCallback((id: string | null) => {
    setLastAppliedState(id);
    publishLastAppliedPresetId(id);
  }, []);

  const runPresetMutation = useCallback(
    async <T>(
      fallbackMsg: string,
      fallbackReturn: T,
      exec: () => Promise<{
        result: { presets: readonly UserSidebarPreset[] };
        value: T;
      }>,
    ): Promise<T> => {
      setBusy(true);
      try {
        const { result, value } = await exec();
        store.setState((prev) => ({
          ...prev,
          sidebarPresets: result.presets,
          sidebarPresetsReady: true,
        }));
        setError(null);
        return value;
      } catch (caught) {
        setError(errorMessage(caught, fallbackMsg));
        return fallbackReturn;
      } finally {
        setBusy(false);
      }
    },
    [store],
  );

  const savePreset = useCallback(
    (input: SaveSidebarPresetInput) =>
      runPresetMutation("Could not save sidebar preset.", null, async () => {
        const result = await rpc.call("mutateSidebarPreset", { action: "save", ...input });
        if (result.preset !== undefined) setLastAppliedPresetId(result.preset.id);
        return { result, value: result.preset ?? null };
      }),
    [rpc, runPresetMutation, setLastAppliedPresetId],
  );

  const renamePreset = useCallback(
    (input: RenameSidebarPresetInput) =>
      runPresetMutation("Could not rename sidebar preset.", null, async () => {
        const result = await rpc.call("mutateSidebarPreset", { action: "rename", ...input });
        return { result, value: result.preset ?? null };
      }),
    [rpc, runPresetMutation],
  );

  const deletePreset = useCallback(
    (id: string) =>
      runPresetMutation("Could not delete sidebar preset.", false, async () => {
        const result = await rpc.call("mutateSidebarPreset", { action: "delete", id });
        if (lastAppliedRef.current === id) setLastAppliedPresetId(null);
        return { result, value: result.deleted === true };
      }),
    [rpc, runPresetMutation, setLastAppliedPresetId],
  );

  return useMemo(
    () => ({
      presets,
      ready,
      busy,
      error,
      lastAppliedPresetId,
      clearError,
      setLastAppliedPresetId,
      savePreset,
      renamePreset,
      deletePreset,
    }),
    [
      presets,
      ready,
      busy,
      error,
      lastAppliedPresetId,
      clearError,
      setLastAppliedPresetId,
      savePreset,
      renamePreset,
      deletePreset,
    ],
  );
}

export interface ProjectColorsApi {
  overrides: ReadonlyMap<string, string>;
  isLoading: boolean;
  reload(): void;
  setProjectColor(projectId: string, color: string): Promise<string>;
  resetProjectColor(projectId: string): Promise<void>;
}

export function useProjectColors(): ProjectColorsApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const overrides = useHarborStore((s) => s.projectColors);
  const isLoading = useHarborStore((s) => s.projectColorsLoading);

  const reload = useCallback(() => {
    void store.refreshBootstrap(rpc, ["colors"]).catch(() => {});
  }, [rpc, store]);

  const setProjectColor = useCallback(
    async (projectId: string, color: string) => {
      const res = await rpc.call("mutateProjectBadge", { action: "setColor", projectId, color });
      const stored = res.color ?? { projectId, color };
      store.setState((prev) => {
        const next = new Map(prev.projectColors);
        next.set(stored.projectId, stored.color);
        return { ...prev, projectColors: next };
      });
      return stored.color;
    },
    [rpc, store],
  );

  const resetProjectColor = useCallback(
    async (projectId: string) => {
      await rpc.call("mutateProjectBadge", { action: "resetColor", projectId });
      store.setState((prev) => {
        if (!prev.projectColors.has(projectId)) return prev;
        const next = new Map(prev.projectColors);
        next.delete(projectId);
        return { ...prev, projectColors: next };
      });
    },
    [rpc, store],
  );

  return useMemo(
    () => ({ overrides, isLoading, reload, resetProjectColor, setProjectColor }),
    [isLoading, overrides, reload, resetProjectColor, setProjectColor],
  );
}

export interface ProjectIconsApi {
  icons: ReadonlyMap<string, ProjectIcon>;
  isLoading: boolean;
}

const PROJECT_ICON_RETRY_COOLDOWN_MS = 10_000;
const MAX_PROJECT_ICON_CACHE_KEYS = 500;
const askedProjectIcons = new Set<string>();
const inFlightProjectIcons = new Set<string>();
const projectIconRetryAfter = new Map<string, number>();

function markAskedProjectIcon(projectId: string): void {
  if (askedProjectIcons.has(projectId)) askedProjectIcons.delete(projectId);
  while (askedProjectIcons.size >= MAX_PROJECT_ICON_CACHE_KEYS) {
    const oldest = askedProjectIcons.values().next().value;
    if (oldest === undefined) break;
    askedProjectIcons.delete(oldest);
  }
  askedProjectIcons.add(projectId);
}

function setProjectIconRetryAfter(projectId: string, retryAt: number): void {
  if (projectIconRetryAfter.has(projectId)) {
    projectIconRetryAfter.delete(projectId);
  }
  while (projectIconRetryAfter.size >= MAX_PROJECT_ICON_CACHE_KEYS) {
    const oldest = projectIconRetryAfter.keys().next().value;
    if (oldest === undefined) break;
    projectIconRetryAfter.delete(oldest);
  }
  projectIconRetryAfter.set(projectId, retryAt);
}

export function useProjectIcons({
  projectIds,
  enabled,
}: {
  projectIds: readonly string[];
  enabled: boolean;
}): ProjectIconsApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const icons = useHarborStore((s) => s.projectIcons);
  const isLoading = useHarborStore((s) => s.projectIconsLoading);
  const projectKey = useMemo(() => projectIds.join("\u0000"), [projectIds]);
  const idsRef = useRef(projectIds);
  idsRef.current = projectIds;

  useEffect(() => {
    if (!enabled) return;
    const now = Date.now();
    const pending = [...new Set(idsRef.current)].filter(
      (id) =>
        !askedProjectIcons.has(id) &&
        !inFlightProjectIcons.has(id) &&
        (projectIconRetryAfter.get(id) ?? 0) <= now,
    );
    if (pending.length === 0) return;

    // Batch all pending projects into a single RPC (max 200 per contract)
    // instead of firing N sequential detectIcon requests across the network.
    const batch = pending.slice(0, 200);
    for (const projectId of batch) {
      inFlightProjectIcons.add(projectId);
    }

    let cancelled = false;
    void (async () => {
      try {
        const res = await rpc.call("mutateProjectBadge", {
          action: "detectIcons",
          projectIds: batch,
        });
        const entries = res.iconEntries ?? [];
        const updates: Array<[string, ProjectIcon]> = [];
        for (const entry of entries) {
          if (entry.icon !== null) {
            updates.push([entry.projectId, entry.icon]);
          }
          markAskedProjectIcon(entry.projectId);
          projectIconRetryAfter.delete(entry.projectId);
        }
        // Any id omitted by the server is marked asked so we never spin.
        const seen = new Set(entries.map((entry) => entry.projectId));
        for (const projectId of batch) {
          if (!seen.has(projectId)) {
            markAskedProjectIcon(projectId);
            projectIconRetryAfter.delete(projectId);
          }
        }
        if (updates.length > 0) {
          // Write into the singleton store before/regardless of unmount so an
          // in-flight response never drops resolved icons.
          store.setState((prev) => {
            const next = new Map(prev.projectIcons);
            for (const [projectId, icon] of updates) {
              next.set(projectId, icon);
            }
            return { ...prev, projectIcons: next };
          });
        }
        if (cancelled) return;
      } catch {
        const retryAt = Date.now() + PROJECT_ICON_RETRY_COOLDOWN_MS;
        for (const projectId of batch) {
          setProjectIconRetryAfter(projectId, retryAt);
        }
      } finally {
        for (const projectId of batch) {
          inFlightProjectIcons.delete(projectId);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, projectKey, rpc, store]);

  return useMemo(() => ({ icons, isLoading }), [icons, isLoading]);
}

function forceWorkspaceRefresh(): void {
  const store = getHarborStore();
  const rpc = store.getActiveRpc();
  if (rpc !== null) void store.refreshWorkspace(rpc, true).catch(() => {});
}

export const triggerRepoFactsRefresh = forceWorkspaceRefresh;
export const triggerWorkspacePathsRefresh = forceWorkspaceRefresh;

export function useWorkspacePaths(): WorkspacePaths {
  return useHarborStore((s) => s.workspacePaths);
}

export function useRepoFacts(): RepoFacts {
  return useHarborStore((s) => s.repoFacts);
}

/**
 * Effective ownership map gated by the user's `workspaceOwnership` preference:
 * `"filesystem"` returns derived ownership; `"claimed"` returns `undefined` so
 * sidebar, header tabs, breadcrumbs, NewChat, and title attention never diverge.
 */
export function useEffectiveWorkspaceOwnership(): WorkspaceOwnershipMap | undefined {
  const { preferences } = useAppearance();
  const repoFacts = useRepoFacts();
  return preferences.workspaceOwnership === "filesystem"
    ? repoFacts.workspaceOwnership
    : undefined;
}

export interface SettledThreadsApi {
  threads: readonly PluginSidebarThread[];
  rowsPending: boolean;
}

export function useSettledThreads(now: number): SettledThreadsApi {
  const rows = useHarborStore((s) => s.settledRows);
  const rowsPending = useHarborStore((s) => s.settledRowsPending);
  const threads = useMemo(
    () => rows.filter((row) => isWithinSettledWindow(row.settledAt, now)).map(toSidebarThread),
    [now, rows],
  );
  return useMemo(() => ({ threads, rowsPending }), [rowsPending, threads]);
}

function signalsFor(thread: PluginSidebarThread): ThreadActivitySignals {
  return {
    hasPendingInteraction: thread.hasPendingInteraction,
    isWorking: threadIsWorking(thread),
    isUnread: thread.isUnread,
    latestAttentionAt: thread.latestAttentionAt,
  };
}

export interface ThreadShelvesApi {
  shelfFor(thread: PluginSidebarThread): ThreadShelf;
  parkedThreadIds: ReadonlySet<string>;
  canPark(thread: PluginSidebarThread): boolean;
  shelvesReady: boolean;
}

export interface LifecycleApi {
  shelfFor(thread: PluginSidebarThread): ThreadShelf;
  parkedThreadIds: ReadonlySet<string>;
  parkedRows: ReadonlyMap<string, ThreadLifecycleRow>;
  shelvesReady: boolean;
  canPark(thread: PluginSidebarThread): boolean;
  wakeAtFor(thread: PluginSidebarThread): number | null;
  settle(threadId: string): void;
  unsettle(threadId: string): void;
  snooze(threadId: string, snoozedUntil: number): void;
  unsnooze(threadId: string): void;
}

const SHELF_GATE_MS = 250;

function useLifecycleSnapshot() {
  const rows = useHarborStore((s) => s.lifecycleRows);
  const ready = useHarborStore((s) => s.lifecycleReady);
  const serverRowsLoaded = useHarborStore((s) => s.lifecycleServerLoaded);
  const [gateTimedOut, setGateTimedOut] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const shelvesReady = ready || gateTimedOut;

  useEffect(() => {
    if (shelvesReady) return;
    const timer = setTimeout(() => setGateTimedOut(true), SHELF_GATE_MS);
    return () => clearTimeout(timer);
  }, [shelvesReady]);

  useEffect(() => {
    const armedAt = Date.now();
    const snoozedUntilValues = [...rows.values()].flatMap((row) =>
      row.snoozedUntil === null ? [] : [row.snoozedUntil],
    );
    if (hasExpiredSnoozeSince(snoozedUntilValues, now, armedAt)) {
      setNow(armedAt);
      return;
    }
    const delay = nextWakeDelayMs(snoozedUntilValues, armedAt);
    if (delay === null) return;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [now, rows]);

  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const wakeIfElapsed = () => {
      if (document.visibilityState === "hidden") return;
      const current = Date.now();
      const snoozedUntilValues = [...rows.values()].flatMap((row) =>
        row.snoozedUntil === null ? [] : [row.snoozedUntil],
      );
      if (hasExpiredSnoozeSince(snoozedUntilValues, now, current)) setNow(current);
    };
    document.addEventListener("visibilitychange", wakeIfElapsed);
    window.addEventListener("focus", wakeIfElapsed);
    return () => {
      document.removeEventListener("visibilitychange", wakeIfElapsed);
      window.removeEventListener("focus", wakeIfElapsed);
    };
  }, [now, rows]);

  const parkedThreadIds = useMemo(() => new Set(rows.keys()), [rows]);
  return { rows, now, shelvesReady, serverRowsLoaded, parkedThreadIds };
}

export function useThreadShelves(): ThreadShelvesApi {
  const { rows, now, shelvesReady, parkedThreadIds } = useLifecycleSnapshot();
  return useMemo(
    () => ({
      shelfFor: (thread) => resolveShelf(rows.get(thread.id), signalsFor(thread), now),
      parkedThreadIds,
      canPark: (thread) => canPark(signalsFor(thread)),
      shelvesReady,
    }),
    [now, parkedThreadIds, rows, shelvesReady],
  );
}

export function useLifecycle(threads: readonly PluginSidebarThread[]): LifecycleApi {
  const { rows, now, shelvesReady, serverRowsLoaded, parkedThreadIds } = useLifecycleSnapshot();
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const wakingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!serverRowsLoaded) return;
    const threadById = new Map(threads.map((thread) => [thread.id, thread]));
    const woken = wokenSettledThreadIds(
      rows.values(),
      (threadId) => {
        const thread = threadById.get(threadId);
        return thread === undefined ? undefined : signalsFor(thread);
      },
      now,
    );
    for (const threadId of woken) {
      if (wakingRef.current.has(threadId)) continue;
      wakingRef.current.add(threadId);
      void rpc
        .call("mutateThreadLifecycle", { action: "unsettle", threadId })
        .catch(() => {})
        .finally(() => wakingRef.current.delete(threadId));
    }
  }, [now, rows, rpc, serverRowsLoaded, threads]);

  const refreshLifecycle = useCallback(() => {
    void store.refreshBootstrap(rpc, ["lifecycle", "settledThreads"]).catch(() => {});
  }, [rpc, store]);

  return useMemo<LifecycleApi>(() => {
    const runAction = async (fallbackAnnouncement: string, exec: () => Promise<string | null>) => {
      try {
        const warning = await exec();
        if (warning !== null) announceToSidebar(warning);
        refreshLifecycle();
      } catch {
        announceToSidebar(fallbackAnnouncement);
      }
    };

    return {
      shelfFor: (thread) => resolveShelf(rows.get(thread.id), signalsFor(thread), now),
      parkedThreadIds,
      parkedRows: rows,
      shelvesReady,
      canPark: (thread) => canPark(signalsFor(thread)),
      wakeAtFor: (thread) => rows.get(thread.id)?.snoozedUntil ?? null,
      settle: (threadId) =>
        void runAction("Could not settle this thread.", async () => {
          const r = await rpc.call("mutateThreadLifecycle", { action: "settle", threadId });
          return r.archived
            ? null
            : "Settled, but bb could not archive this thread. It stays on the shelf here.";
        }),
      unsettle: (threadId) =>
        void runAction("Could not restore this thread.", async () => {
          const r = await rpc.call("mutateThreadLifecycle", { action: "unsettle", threadId });
          return r.message
            ? `Could not unarchive this thread: ${r.message}. It is still in bb's archived view.`
            : null;
        }),
      unsnooze: (threadId) =>
        void runAction("Could not wake this thread.", async () => {
          const r = await rpc.call("mutateThreadLifecycle", { action: "unsnooze", threadId });
          return r.ok
            ? null
            : `Could not wake this thread: ${r.message ?? "the archive could not be taken back"}.`;
        }),
      snooze: (threadId, snoozedUntil) =>
        void runAction("Could not snooze this thread.", async () => {
          const r = await rpc.call("mutateThreadLifecycle", {
            action: "snooze",
            threadId,
            snoozedUntil,
          });
          return r.ok
            ? null
            : `Could not snooze this thread: ${r.message ?? "the archive could not be taken back"}.`;
        }),
    };
  }, [now, parkedThreadIds, refreshLifecycle, rows, rpc, shelvesReady]);
}
