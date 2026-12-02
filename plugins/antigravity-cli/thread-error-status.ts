import type { PluginComposerThreadRowStatus } from "@get-bb/plugin-sdk/app";

/**
 * Persistent sidebar error indicator for `antigravity-cli` threads.
 *
 * BB clears its built-in `"unread-error"` sidebar glyph as soon as a failed
 * thread is read. Setting `rowStatus` keeps a quiet `"CircleX"` error glyph on
 * visible failed `antigravity-cli` threads until the thread becomes active or
 * idle again, while BB's own `"runtime"`, `"unread-error"`, and
 * `"waiting-for-input"` indicators automatically take precedence.
 */

export const ANTIGRAVITY_PROVIDER_ID = "antigravity-cli";

export const ANTIGRAVITY_THREAD_ERROR_STATUS: PluginComposerThreadRowStatus = {
  icon: "CircleX",
  label: "Thread failed",
  tone: "error",
};

export interface ThreadErrorCandidate {
  id: string;
  providerId: string;
  status: string;
  isHidden?: boolean;
  isArchived?: boolean;
}

export type ThreadRowStatusSetter = (
  threadId: string,
  status: PluginComposerThreadRowStatus | null,
) => void;

export function isFailedProviderThread(
  thread: ThreadErrorCandidate,
  providerId: string = ANTIGRAVITY_PROVIDER_ID,
): boolean {
  return (
    thread.providerId === providerId &&
    thread.status === "error" &&
    thread.isHidden !== true &&
    thread.isArchived !== true
  );
}

export function createThreadErrorRowStatusController(
  providerId: string = ANTIGRAVITY_PROVIDER_ID,
) {
  let setter: ThreadRowStatusSetter | null = null;
  let desiredIds = new Set<string>();
  const appliedIds = new Set<string>();

  function safeSet(target: ThreadRowStatusSetter, threadId: string, status: PluginComposerThreadRowStatus | null): void {
    try {
      target(threadId, status);
    } catch {
      // Ignore host-side rejection during teardown or stale thread transitions.
    }
  }

  function reconcile(): void {
    if (!setter) return;
    for (const id of [...appliedIds]) {
      if (!desiredIds.has(id)) {
        appliedIds.delete(id);
        safeSet(setter, id, null);
      }
    }
    for (const id of desiredIds) {
      if (!appliedIds.has(id)) {
        appliedIds.add(id);
        safeSet(setter, id, ANTIGRAVITY_THREAD_ERROR_STATUS);
      }
    }
  }

  function clearApplied(target: ThreadRowStatusSetter | null): void {
    if (!target) {
      appliedIds.clear();
      return;
    }
    for (const id of [...appliedIds]) {
      appliedIds.delete(id);
      safeSet(target, id, null);
    }
  }

  return {
    attachSetter(nextSetter: ThreadRowStatusSetter): () => void {
      if (setter && setter !== nextSetter) {
        clearApplied(setter);
      }
      setter = nextSetter;
      reconcile();
      let detached = false;
      return () => {
        if (detached) return;
        detached = true;
        if (setter !== nextSetter) return;
        clearApplied(nextSetter);
        setter = null;
      };
    },
    syncThreads(threads: readonly ThreadErrorCandidate[]): void {
      const next = new Set<string>();
      for (const thread of threads) {
        if (isFailedProviderThread(thread, providerId)) {
          next.add(thread.id);
        }
      }
      desiredIds = next;
      reconcile();
    },
    clear(): void {
      desiredIds = new Set<string>();
      reconcile();
    },
  };
}
