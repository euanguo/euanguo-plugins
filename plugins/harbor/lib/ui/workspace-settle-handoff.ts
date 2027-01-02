/** Active-header settle policy & handoff registry for mounted `WorkspaceTabs`. */
import { useSyncExternalStore } from "react";

export interface WorkspaceSettleTabGuard {
  readonly isPinned: boolean;
  readonly isSoleTab: boolean;
}

export interface WorkspaceSettleInterceptor {
  readonly getTabGuard: (threadId: string) => WorkspaceSettleTabGuard | null;
  readonly settleThread: (threadId: string) => boolean;
}

export interface WorkspaceSettlePolicy {
  readonly getTabGuard: (threadId: string) => WorkspaceSettleTabGuard;
  readonly settleThread: (threadId: string) => boolean;
}

const UNGUARDED: WorkspaceSettleTabGuard = { isPinned: false, isSoleTab: false };
const EMPTY_POLICY: WorkspaceSettlePolicy = {
  getTabGuard: () => UNGUARDED,
  settleThread: () => false,
};

const interceptors = new Set<WorkspaceSettleInterceptor>();
const listeners = new Set<() => void>();
let snapshot: WorkspaceSettlePolicy = EMPTY_POLICY;

function rebuildSnapshot(): void {
  if (interceptors.size === 0) {
    snapshot = EMPTY_POLICY;
  } else {
    const active = [...interceptors];
    snapshot = {
      getTabGuard(threadId) {
        let isPinned = false;
        let isSoleTab = false;
        for (const entry of active) {
          const guard = entry.getTabGuard(threadId);
          if (guard === null) continue;
          if (guard.isPinned) isPinned = true;
          if (guard.isSoleTab) isSoleTab = true;
        }
        return isPinned || isSoleTab ? { isPinned, isSoleTab } : UNGUARDED;
      },
      settleThread(threadId) {
        return active.some((entry) => entry.settleThread(threadId));
      },
    };
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getWorkspaceSettlePolicy(): WorkspaceSettlePolicy {
  return snapshot;
}

export function registerWorkspaceSettleInterceptor(
  interceptor: WorkspaceSettleInterceptor,
): () => void {
  if (!interceptors.has(interceptor)) {
    interceptors.add(interceptor);
    rebuildSnapshot();
  }
  return () => {
    if (interceptors.delete(interceptor)) rebuildSnapshot();
  };
}

export function useWorkspaceSettlePolicy(): WorkspaceSettlePolicy {
  return useSyncExternalStore(subscribe, getWorkspaceSettlePolicy, getWorkspaceSettlePolicy);
}
