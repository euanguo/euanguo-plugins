/**
 * Universal Harbor `experimental_threadAction` data hook and lightweight
 * builder re-exports.
 *
 * Keeps `app.tsx` free of heavy UI panels/dialogs (`RenameDialog`,
 * `FeatureHubPanel`, `CaptainPanel`) and runtime `zod` imports while keeping
 * cold-start RPCs strictly at 2 (`getSidebarBootstrap` + `getWorkspaceState`).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import * as pluginSdkApp from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { openTabWithRetry } from "@/components/captain/captain-thread-action-builders";
import { FEATURE_HUB_TAB_REF } from "@/components/feature-hub/hub-tab-ref";
import {
  FEATURE_HUB_PENDING_OPEN_TTL_MS,
  buildHarborCopyIdThreadAction,
  buildHarborFeatureHubThreadAction,
  buildHarborFeatureLinkThreadAction,
  buildHarborSettleThreadAction,
  buildHarborSnoozeThreadAction,
  buildHarborWakeThreadAction,
  buildThreadActionLookupMaps,
  resolvePendingFeatureHubOpen,
  type HarborThreadActionData,
  type HarborThreadWorkspaceSubject,
  type OpenFeatureHubTabFn,
  type PendingFeatureHubOpen,
} from "@/components/inbox/harbor-thread-action-builders";
import {
  useEffectiveWorkspaceOwnership,
  useSettledThreads,
} from "@/hooks/use-harbor-state";
import { useHarborStore } from "@/hooks/use-harbor-store";
import { useMinuteClock } from "@/hooks/use-minute-clock";
import { useWorkspaceIndex } from "@/hooks/use-workspace-index";
import { nextWakeDelayMs } from "@/lib/domain/lifecycle";
import { errorMessage } from "@/lib/domain/rpc-error";
import { mergeSettledThreads } from "@/lib/domain/settled-threads";
import { virtualWorkspaceKeyOfThread } from "@/lib/domain/workspace-family-view";
import { NO_WORKSPACE_KEY } from "@/lib/domain/workspace-index";
import { ownerProjectIdForThread } from "@/lib/domain/workspace-ownership";
import { announceToSidebar, copyWithAnnouncement } from "@/lib/ui/clipboard";
import { getHarborStore } from "@/lib/ui/harbor-store";
import {
  getWorkspaceSettlePolicy,
  useWorkspaceSettlePolicy,
} from "@/lib/ui/workspace-settle-handoff";
import type { harborRpcContract } from "@/server/contract";

export {
  buildHarborCopyIdThreadAction,
  buildHarborFeatureHubThreadAction,
  buildHarborFeatureLinkThreadAction,
  buildHarborSettleThreadAction,
  buildHarborSnoozeThreadAction,
  buildHarborWakeThreadAction,
  type HarborThreadActionData,
};

const EMPTY_BB_CONTEXT = { threadId: null as string | null };
const EMPTY_THREADS: readonly pluginSdkApp.PluginSidebarThread[] = [];
const HAS_BB_CONTEXT = typeof pluginSdkApp.useBbContext === "function";

const useSafeBbContext: () => { readonly threadId: string | null } =
  HAS_BB_CONTEXT ? pluginSdkApp.useBbContext : () => EMPTY_BB_CONTEXT;

const useSafeAppPanel: () => pluginSdkApp.ExperimentalPanelController | null =
  typeof pluginSdkApp.experimental_useAppPanel === "function"
    ? pluginSdkApp.experimental_useAppPanel
    : () => null;

export function useHarborThreadActionData(
  _input?: pluginSdkApp.PluginThreadActionDataInput,
): HarborThreadActionData {
  const { threads: hostThreads } = pluginSdkApp.experimental_useSidebarThreads();
  const minuteNow = useMinuteClock();
  const [wakeTick, setWakeTick] = useState(() => Date.now());
  const lifecycleRows = useHarborStore((s) => s.lifecycleRows);
  const features = useHarborStore((s) => s.features);
  const workspacePaths = useHarborStore((s) => s.workspacePaths);
  const ownership = useEffectiveWorkspaceOwnership();
  const workspaceIndex = useWorkspaceIndex();
  const settlePolicy = useWorkspaceSettlePolicy();
  const rpc = pluginSdkApp.useRpc<typeof harborRpcContract>();
  const navigate = pluginSdkApp.useBbNavigate();
  const appPanel = useSafeAppPanel();
  const bbContext = useSafeBbContext();
  const focusedThreadId = bbContext?.threadId ?? null;
  const [pendingFeatureHubOpen, setPendingFeatureHubOpen] =
    useState<PendingFeatureHubOpen | null>(null);

  useEffect(() => {
    const armedAt = Date.now();
    const snoozedUntilValues: number[] = [];
    for (const row of lifecycleRows.values()) {
      if (row.snoozedUntil !== null) snoozedUntilValues.push(row.snoozedUntil);
    }
    const delay = nextWakeDelayMs(snoozedUntilValues, armedAt);
    if (delay === null) return;
    const timer = setTimeout(() => setWakeTick(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [lifecycleRows, wakeTick]);

  const now = Math.max(minuteNow, wakeTick);
  const { threads: rawSettledThreads } = useSettledThreads(now);
  const settledThreads =
    rawSettledThreads.length === 0 ? EMPTY_THREADS : rawSettledThreads;

  useEffect(() => {
    const decision = resolvePendingFeatureHubOpen(
      pendingFeatureHubOpen,
      focusedThreadId,
      Date.now(),
    );
    if (decision === "idle") return;
    if (decision === "expired") {
      setPendingFeatureHubOpen(null);
      return;
    }
    if (decision === "wait") {
      const remainingMs = Math.max(
        0,
        (pendingFeatureHubOpen?.expiresAt ?? 0) - Date.now(),
      );
      const timer = setTimeout(() => {
        setPendingFeatureHubOpen((current) =>
          current === pendingFeatureHubOpen ? null : current,
        );
      }, remainingMs + 1);
      return () => clearTimeout(timer);
    }

    const fallbackOpenTab = pendingFeatureHubOpen?.fallbackOpenTab;
    setPendingFeatureHubOpen(null);
    const openTab =
      appPanel?.openTab !== undefined
        ? () =>
            appPanel.openTab({
              tab: FEATURE_HUB_TAB_REF,
              target: { section: "threads", directory: null },
            })
        : fallbackOpenTab;
    if (openTab !== undefined) {
      openTabWithRetry(openTab);
    }
    return undefined;
  }, [appPanel, focusedThreadId, pendingFeatureHubOpen]);

  const mergedThreads = useMemo(
    () => mergeSettledThreads(hostThreads, settledThreads),
    [hostThreads, settledThreads],
  );

  const { threadById, allChildrenByParent } = useMemo(
    () => buildThreadActionLookupMaps(mergedThreads, lifecycleRows),
    [lifecycleRows, mergedThreads],
  );

  const environmentPathById = useMemo(() => {
    const map = new Map<string, string>();
    for (const [envId, descriptor] of Object.entries(
      workspacePaths.environments,
    )) {
      if (descriptor.path !== null && descriptor.path.length > 0) {
        map.set(envId, descriptor.path);
      }
    }
    return map;
  }, [workspacePaths.environments]);

  const workspaceKeyOfThread = useCallback(
    (thread: HarborThreadWorkspaceSubject): string => {
      const snapshot = threadById.get(thread.id);
      if (snapshot !== undefined) {
        const physical = workspaceIndex.workspaceOfThread(snapshot)?.key;
        if (physical !== undefined) return physical;
        return virtualWorkspaceKeyOfThread(snapshot);
      }
      const envId = thread.environment?.id ?? null;
      if (envId !== null) {
        const mapped = workspaceIndex.byEnvironmentId.get(envId);
        if (mapped !== undefined && mapped !== NO_WORKSPACE_KEY) return mapped;
      }
      return virtualWorkspaceKeyOfThread({
        providerId: thread.providerId ?? "",
        projectId: thread.projectId,
      });
    },
    [threadById, workspaceIndex],
  );

  const ownerProjectIdOfThread = useCallback(
    (thread: HarborThreadWorkspaceSubject): string => {
      const snapshot = threadById.get(thread.id);
      return ownerProjectIdForThread(snapshot ?? thread, ownership);
    },
    [ownership, threadById],
  );

  const refreshLifecycle = useCallback(() => {
    void getHarborStore()
      .refreshBootstrap(rpc, ["lifecycle", "settledThreads"])
      .catch(() => {});
  }, [rpc]);

  const copyThreadId = useCallback((threadId: string) => {
    void copyWithAnnouncement(threadId, "Thread ID");
  }, []);

  const navigateToThread = useCallback(
    (threadId: string) => {
      navigate.toThread(threadId);
    },
    [navigate],
  );

  const onScheduleFeatureHubOpen = useCallback(
    (threadId: string, fallbackOpenTab?: OpenFeatureHubTabFn) => {
      setPendingFeatureHubOpen({
        threadId,
        expiresAt: Date.now() + FEATURE_HUB_PENDING_OPEN_TTL_MS,
        ...(fallbackOpenTab === undefined ? {} : { fallbackOpenTab }),
      });
    },
    [],
  );

  const onLinkThreadToFeature = useCallback(
    (threadId: string, featureId: string) => {
      const store = getHarborStore();
      const targetFeature = store
        .getState()
        .features.features.find((candidate) => candidate.id === featureId);
      void rpc
        .call("featureThreads", { action: "link", featureId, threadId })
        .then((result) => {
          const ok = "ok" in result && result.ok === true;
          if (ok) {
            void store.refreshBootstrap(rpc, ["features"]).catch(() => {});
            toast.success(
              targetFeature !== undefined
                ? `Linked thread to ${targetFeature.name}.`
                : "Linked thread to feature.",
            );
          } else {
            toast.error("Could not link thread.");
          }
        })
        .catch((error: unknown) => {
          toast.error(errorMessage(error, "Could not link thread."));
        });
    },
    [rpc],
  );

  const onUnlinkThreadFromFeature = useCallback(
    (threadId: string) => {
      const store = getHarborStore();
      void rpc
        .call("featureThreads", { action: "unlink", threadId })
        .then((result) => {
          const ok = "ok" in result && result.ok === true;
          if (ok) {
            void store.refreshBootstrap(rpc, ["features"]).catch(() => {});
            toast.success("Unlinked thread from feature.");
          } else {
            toast.error("Could not unlink thread.");
          }
        })
        .catch((error: unknown) => {
          toast.error(errorMessage(error, "Could not unlink thread."));
        });
    },
    [rpc],
  );

  const runLifecycleAction = useCallback(
    (fallbackAnnouncement: string, exec: () => Promise<string | null>) => {
      void exec()
        .then((warning) => {
          if (warning !== null) {
            announceToSidebar(warning);
            toast.error(warning);
          }
          refreshLifecycle();
        })
        .catch(() => {
          announceToSidebar(fallbackAnnouncement);
          toast.error(fallbackAnnouncement);
        });
    },
    [refreshLifecycle],
  );

  const onSnoozeThread = useCallback(
    (threadId: string, snoozedUntil: number) => {
      runLifecycleAction("Could not snooze this thread.", async () => {
        const result = await rpc.call("mutateThreadLifecycle", {
          action: "snooze",
          threadId,
          snoozedUntil,
        });
        return result.ok
          ? null
          : `Could not snooze this thread: ${result.message ?? "the archive could not be taken back"}.`;
      });
    },
    [rpc, runLifecycleAction],
  );

  const onSettleThread = useCallback(
    (threadId: string) => {
      if (getWorkspaceSettlePolicy().settleThread(threadId)) return;
      runLifecycleAction("Could not settle this thread.", async () => {
        const result = await rpc.call("mutateThreadLifecycle", {
          action: "settle",
          threadId,
        });
        return result.archived
          ? null
          : "Settled, but bb could not archive this thread. It stays on the shelf here.";
      });
    },
    [rpc, runLifecycleAction],
  );

  const onUnsnoozeThread = useCallback(
    (threadId: string) => {
      runLifecycleAction("Could not wake this thread.", async () => {
        const result = await rpc.call("mutateThreadLifecycle", {
          action: "unsnooze",
          threadId,
        });
        return result.ok
          ? null
          : `Could not wake this thread: ${result.message ?? "the archive could not be taken back"}.`;
      });
    },
    [rpc, runLifecycleAction],
  );

  const onUnsettleThread = useCallback(
    (threadId: string) => {
      runLifecycleAction("Could not restore this thread.", async () => {
        const result = await rpc.call("mutateThreadLifecycle", {
          action: "unsettle",
          threadId,
        });
        return result.message
          ? `Could not unarchive this thread: ${result.message}. It is still in bb's archived view.`
          : null;
      });
    },
    [rpc, runLifecycleAction],
  );

  return useMemo<HarborThreadActionData>(
    () => ({
      hasBbContext: HAS_BB_CONTEXT,
      focusedThreadId,
      now,
      threadById,
      allChildrenByParent,
      lifecycleRows,
      features: features.features,
      members: features.members,
      adoptions: features.adoptions,
      threadLinks: features.threadLinks,
      environmentPathById,
      workspaceKeyOfThread,
      ownerProjectIdOfThread,
      getWorkspaceTabGuard: settlePolicy.getTabGuard,
      copyThreadId,
      navigateToThread,
      onScheduleFeatureHubOpen,
      onLinkThreadToFeature,
      onUnlinkThreadFromFeature,
      onSnoozeThread,
      onSettleThread,
      onUnsnoozeThread,
      onUnsettleThread,
    }),
    [
      allChildrenByParent,
      copyThreadId,
      environmentPathById,
      features.adoptions,
      features.features,
      features.members,
      features.threadLinks,
      focusedThreadId,
      lifecycleRows,
      navigateToThread,
      now,
      onLinkThreadToFeature,
      onScheduleFeatureHubOpen,
      onSettleThread,
      onSnoozeThread,
      onUnlinkThreadFromFeature,
      onUnsettleThread,
      onUnsnoozeThread,
      ownerProjectIdOfThread,
      settlePolicy.getTabGuard,
      threadById,
      workspaceKeyOfThread,
    ],
  );
}
