/** Active-header settle policy & handoff registry for mounted `WorkspaceTabs`. */
import { useSyncExternalStore } from "react";

export type WorkspaceSettleBlockDetail =
  | "Pinned conversations stay open"
  | "Keep at least one conversation open";

export interface WorkspaceSettleInterceptor {
  readonly settleBlockReason: (threadId: string) => WorkspaceSettleBlockDetail | string | null;
  readonly settleThread: (threadId: string) => boolean;
}

export interface WorkspaceSettlePolicy {
  readonly settleBlockReason: (threadId: string) => string | null;
  readonly settleThread: (threadId: string) => boolean;
}

const EMPTY_POLICY: WorkspaceSettlePolicy = {
  settleBlockReason: () => null,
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
      settleBlockReason(threadId) {
        for (const entry of active) {
          const reason = entry.settleBlockReason(threadId);
          if (reason !== null) return reason;
        }
        return null;
      },
      settleThread(threadId) {
        for (const entry of active) {
          if (entry.settleThread(threadId)) return true;
        }
        return false;
      },
    };
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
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
