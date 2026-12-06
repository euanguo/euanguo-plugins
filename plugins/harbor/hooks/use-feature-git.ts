import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";

import type {
  FeatureGitSummary,
  FeatureHealthReport,
  DiffFileEntry,
} from "@/lib/domain/feature-git";
import type { FeaturePreset } from "@/lib/domain/feature-presets";
import type { harborRpcContract } from "@/server/contract";

interface CachedGitEntry {
  data?: FeatureGitSummary;
  error?: unknown;
  inFlight?: Promise<FeatureGitSummary>;
  updatedAt: number;
}

const GIT_STATUS_TTL_MS = 10_000;
const gitStatusCache = new Map<string, CachedGitEntry>();
const gitStatusListeners = new Map<string, Set<() => void>>();

function notifyGitStatus(key: string): void {
  const listeners = gitStatusListeners.get(key);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

export function invalidateFeatureGitStatus(featureId?: string | null): void {
  for (const key of [...gitStatusCache.keys()]) {
    if (!featureId || key.startsWith(`${featureId}\0`)) {
      gitStatusCache.delete(key);
      notifyGitStatus(key);
    }
  }
}

function useRpcRead<T>(
  enabled: boolean,
  key: string,
  run: () => Promise<T>,
): {
  readonly data: T | undefined;
  readonly isLoading: boolean;
  readonly error: unknown;
  readonly refetch: () => void;
} {
  const [data, setData] = useState<T | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(enabled);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);
  const runRef = useRef(run);
  runRef.current = run;
  const refetch = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) {
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    void runRef
      .current()
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setIsLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err);
          setIsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, key, nonce]);

  return { data, isLoading, error, refetch };
}

function useRpcAction<I, O>(run: (input: I) => Promise<O>) {
  const [isPending, setIsPending] = useState(false);
  const runRef = useRef(run);
  runRef.current = run;
  const mutate = useCallback(async (input: I): Promise<O> => {
    setIsPending(true);
    try {
      return await runRef.current(input);
    } finally {
      setIsPending(false);
    }
  }, []);
  return useMemo(() => ({ mutate, mutateAsync: mutate, isPending }), [mutate, isPending]);
}

/**
 * Shared, deduplicated feature git-status query so Feature Hub and thread
 * summary rows mounted at the same time share one RPC call.
 */
export function useFeatureGitStatus(
  featureId: string | null,
  options?: { readonly baseBranch?: string | null; readonly enabled?: boolean },
): {
  readonly data: FeatureGitSummary | undefined;
  readonly isLoading: boolean;
  readonly error: unknown;
  readonly refetch: () => void;
} {
  const rpc = useRpc<typeof harborRpcContract>();
  const enabled = Boolean(featureId) && (options?.enabled ?? true);
  const baseBranch = options?.baseBranch ?? null;
  const key = `${featureId ?? ""}\0${baseBranch ?? ""}`;

  const [, setTick] = useState(0);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;

  const startFetch = useCallback(
    (force: boolean) => {
      if (!enabled || !featureId) return;
      const existing = gitStatusCache.get(key);
      if (!force && existing?.inFlight) return;
      if (
        !force &&
        existing?.data !== undefined &&
        Date.now() - existing.updatedAt < GIT_STATUS_TTL_MS
      ) {
        return;
      }
      const nextEntry: CachedGitEntry = {
        data: existing?.data,
        updatedAt: existing?.updatedAt ?? 0,
      };
      const promise = (
        rpcRef.current.call("featureGit", {
          action: "status",
          featureId,
          baseBranch,
        }) as Promise<FeatureGitSummary>
      )
        .then((res) => {
          gitStatusCache.set(key, {
            data: res,
            error: null,
            updatedAt: Date.now(),
          });
          notifyGitStatus(key);
          return res;
        })
        .catch((err: unknown) => {
          gitStatusCache.set(key, {
            data: nextEntry.data,
            error: err,
            updatedAt: Date.now(),
          });
          notifyGitStatus(key);
          throw err;
        });
      nextEntry.inFlight = promise;
      gitStatusCache.set(key, nextEntry);
      notifyGitStatus(key);
      void promise.catch(() => undefined);
    },
    [baseBranch, enabled, featureId, key],
  );

  useEffect(() => {
    if (!enabled) return;
    let listeners = gitStatusListeners.get(key);
    if (!listeners) {
      listeners = new Set();
      gitStatusListeners.set(key, listeners);
    }
    const bump = () => setTick((t) => t + 1);
    listeners.add(bump);
    startFetch(false);
    return () => {
      listeners?.delete(bump);
      if (listeners && listeners.size === 0) {
        gitStatusListeners.delete(key);
      }
    };
  }, [enabled, key, startFetch]);

  const refetch = useCallback(() => {
    startFetch(true);
  }, [startFetch]);

  const cached = enabled ? gitStatusCache.get(key) : undefined;
  return {
    data: cached?.data,
    isLoading: enabled && (cached === undefined || Boolean(cached.inFlight && !cached.data)),
    error: cached?.error ?? null,
    refetch,
  };
}

export function useFeatureRepoDiff(
  featureId: string | null,
  directory: string | null,
  options?: {
    readonly filePath?: string | null;
    readonly includeUntracked?: boolean;
    readonly enabled?: boolean;
  },
) {
  const rpc = useRpc<typeof harborRpcContract>();
  const enabled = Boolean(featureId) && Boolean(directory) && (options?.enabled ?? true);
  const filePath = options?.filePath ?? null;
  const includeUntracked = options?.includeUntracked ?? true;
  return useRpcRead(
    enabled,
    `${featureId ?? ""}\0${directory ?? ""}\0${filePath ?? ""}\0${includeUntracked}`,
    () =>
      rpc.call("featureGit", {
        action: "diff",
        featureId: featureId ?? "__none__",
        directory: directory ?? "__none__",
        filePath,
        includeUntracked,
      }) as Promise<{
        directory: string;
        repository: string;
        branch: string | null;
        files: readonly DiffFileEntry[];
      }>,
  );
}

export function useFeaturePresets(enabled = true) {
  const rpc = useRpc<typeof harborRpcContract>();
  return useRpcRead(
    enabled,
    "presets",
    () =>
      rpc.call("featurePresets", { action: "list" }) as Promise<{
        presets: readonly FeaturePreset[];
      }>,
  );
}

export function useFeatureHealth(
  featureId: string | null,
  deletesBranches: boolean,
  enabled = true,
) {
  const rpc = useRpc<typeof harborRpcContract>();
  return useRpcRead(
    Boolean(featureId) && enabled,
    `${featureId ?? ""}\0${deletesBranches}`,
    () =>
      rpc.call("featureGit", {
        action: "health",
        featureId: featureId ?? "__none__",
        deletesBranches,
      }) as Promise<FeatureHealthReport>,
  );
}

export function useFeatureGitMutations() {
  const rpc = useRpc<typeof harborRpcContract>();
  const pushRepo = useRpcAction(
    (input: { featureId: string; directory: string }) =>
      rpc.call("featureGit", { action: "push", ...input }) as Promise<{
        status: "pushed";
        branch: string | null;
      }>,
  );
  const savePreset = useRpcAction(
    (input: {
      id?: string | null;
      name: string;
      baseBranch?: string | null;
      repos: { projectId: string; role: "worktree" | "ref"; branchTemplate: string | null }[];
    }) =>
      rpc.call("featurePresets", { action: "save", ...input }) as Promise<{
        preset: FeaturePreset;
      }>,
  );
  const deletePreset = useRpcAction(
    (input: { id: string }) =>
      rpc.call("featurePresets", { action: "delete", ...input }) as Promise<{
        removed: boolean;
      }>,
  );
  const importWorkspace = useRpcAction(
    (input: { hostId: string; filePath: string }) =>
      rpc.call("featurePresets", { action: "importCodeWorkspace", ...input }) as Promise<{
        name: string;
        matched: readonly {
          projectId: string;
          projectName: string;
          path: string;
          name: string | null;
        }[];
        unmatchedPaths: readonly string[];
      }>,
  );

  return useMemo(
    () => ({
      pushRepo,
      savePreset,
      deletePreset,
      importWorkspace,
    }),
    [pushRepo, savePreset, deletePreset, importWorkspace],
  );
}
