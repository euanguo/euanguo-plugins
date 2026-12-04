import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { useConciergeLocale } from "../components/ui/locale-context.tsx";
import type { ConciergeRpcContract } from "../server/contract.ts";
import { useAsyncAction, useKeyedAsyncAction } from "./use-async-action.ts";

/**
 * Shared assistant host pinning + context rollover mutation hook.
 */
export function useSwitchAgentHost(
  agentId: string | null,
  onUpdated?: () => void,
) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { busy: switchingHost, run } = useAsyncAction();
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  const switchHost = useCallback(
    async (
      hostId: string | null,
      options?: {
        readonly carrySummary?: boolean;
        readonly fallbackMessage?: string;
        readonly onSuccess?: () => void;
      },
    ): Promise<boolean> => {
      if (!agentId) return false;
      const res = await run(
        () =>
          rpc.call("switchAgentHost", {
            agentId,
            hostId,
            carrySummary: options?.carrySummary ?? true,
          }),
        {
          fallbackMessage:
            options?.fallbackMessage ?? "Failed to switch assistant machine",
          onSuccess: () => {
            onUpdatedRef.current?.();
            options?.onSuccess?.();
          },
        },
      );
      return res !== undefined;
    },
    [agentId, rpc, run],
  );

  return {
    switchingHost,
    switchHost,
  } as const;
}

/**
 * Shared background memory reflection trigger + localized status notice hook.
 */
export function useMemoryReview(
  agentId: string | null,
  onUpdated?: () => void,
) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { busy: reviewing, run } = useAsyncAction();
  const { t } = useConciergeLocale();
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  useEffect(() => {
    void agentId;
    setReviewNotice(null);
  }, [agentId]);

  const clearReviewNotice = useCallback(() => {
    setReviewNotice(null);
  }, []);

  const triggerReview = useCallback(async () => {
    if (!agentId) return undefined;
    setReviewNotice(null);
    return run(() => rpc.call("triggerMemoryReview", { agentId }), {
      fallbackMessage: "Failed to run memory review",
      onSuccess: (res) => {
        setReviewNotice(
          res.createdCount > 0
            ? `${t("memoryReviewDone")} (+${res.createdCount})`
            : t("memoryReviewDone"),
        );
        onUpdatedRef.current?.();
      },
    });
  }, [agentId, rpc, run, t]);

  return {
    reviewing,
    reviewNotice,
    clearReviewNotice,
    triggerReview,
  } as const;
}

/**
 * Shared row-level governance & worker actions across Today, Tasks, Live Desk,
 * and inline chat attention drawers.
 */
export function useGovernanceActions(onUpdated?: () => void) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { busyKey, isBusy, run } = useKeyedAsyncAction<string>();
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  const decideApproval = useCallback(
    (
      approvalId: string,
      expectedRevision: number,
      choice: "approved" | "denied",
      note?: string | null,
    ) =>
      run(
        approvalId,
        () =>
          rpc.call("decideApproval", {
            approvalId,
            expectedRevision,
            choice,
            note: note ?? null,
          }),
        {
          fallbackMessage: "Failed to resolve approval",
          onSuccess: () => {
            onUpdatedRef.current?.();
          },
        },
      ),
    [rpc, run],
  );

  const resolveHumanTask = useCallback(
    (
      taskId: string,
      expectedRevision: number,
      status: "done" | "snoozed" | "delegated_to_agent",
      snoozedUntil?: number | null,
    ) =>
      run(
        taskId,
        () =>
          rpc.call("resolveHumanTask", {
            taskId,
            expectedRevision,
            status,
            snoozedUntil: snoozedUntil ?? null,
          }),
        {
          fallbackMessage: "Failed to update task",
          onSuccess: () => {
            onUpdatedRef.current?.();
          },
        },
      ),
    [rpc, run],
  );

  const stopWorker = useCallback(
    (taskId: string) =>
      run(taskId, () => rpc.call("stopWorkerTask", { taskId }), {
        fallbackMessage: "Failed to stop worker",
        onSuccess: () => {
          onUpdatedRef.current?.();
        },
      }),
    [rpc, run],
  );

  return {
    busyId: busyKey,
    isBusy,
    runKeyed: run,
    decideApproval,
    resolveHumanTask,
    stopWorker,
  } as const;
}
