import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";

import type {
  FeatureGitSummary,
  FeatureHealthReport,
  DiffFileEntry,
} from "@/lib/domain/feature-git";
import type { FeaturePreset } from "@/lib/domain/feature-presets";
import type { harborRpcContract } from "@/server/contract";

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

export function useFeatureGitStatus(
  featureId: string | null,
  options?: { readonly baseBranch?: string | null; readonly enabled?: boolean },
) {
  const rpc = useRpc<typeof harborRpcContract>();
  const enabled = Boolean(featureId) && (options?.enabled ?? true);
  const baseBranch = options?.baseBranch ?? null;
  return useRpcRead(
    enabled,
    `${featureId ?? ""}\0${baseBranch ?? ""}`,
    () =>
      rpc.call("featureGit", {
        action: "status",
        featureId: featureId ?? "__none__",
        baseBranch,
      }) as Promise<FeatureGitSummary>,
  );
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

export function useFeatureCockpitMutations() {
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
  const activateOrphan = useRpcAction(
    (input: {
      hostId: string;
      projectId: string;
      path: string;
      branch?: string | null;
      prompt?: string;
      title?: string;
    }) =>
      rpc.call("worktreeAction", { action: "activateOrphan", ...input }) as Promise<{
        environmentId: string | null;
        threadId: string | null;
      }>,
  );
  const batchSettle = useRpcAction(
    (input: { threadIds: string[] }) =>
      rpc.call("mutateThreadLifecycle", { action: "batchSettleIdle", ...input }) as Promise<{
        settled: string[];
        failed: { threadId: string; message: string }[];
      }>,
  );

  return useMemo(
    () => ({
      pushRepo,
      savePreset,
      deletePreset,
      importWorkspace,
      activateOrphan,
      batchSettle,
    }),
    [pushRepo, savePreset, deletePreset, importWorkspace, activateOrphan, batchSettle],
  );
}
