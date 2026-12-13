import { useEffect, useMemo, useRef } from "react";
import {
  experimental_useRpcKeyedQuery,
  experimental_useRpcQuery,
  experimental_useThread,
  useRealtimeConnectionState,
  type ExperimentalFixedTabTargetContract,
  type ExperimentalPanelController,
  type ExperimentalTabReference,
  type ExperimentalThreadTabProps,
  type JsonValue,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import type { ThreadTelemetrySnapshot } from "../lib/telemetry-contract.ts";
import { telemetryClientRpcContract } from "./ui-rpc-contracts.ts";
import { ANTIGRAVITY_PROVIDER_ID } from "../lib/thread-error-status.ts";

export type ArtifactsTabSection = "artifacts" | "metrics" | "coop";

export interface ArtifactsTabTarget {
  [key: string]: JsonValue;
  section: ArtifactsTabSection;
  selectArtifact: string | null;
}

const VALID_SECTIONS = new Set<string>(["artifacts", "metrics", "coop"]);

export const ARTIFACTS_TAB_REF: ExperimentalTabReference & {
  availability: "fixed";
  experimental_target: ExperimentalFixedTabTargetContract<ArtifactsTabTarget>;
} = {
  id: "artifacts",
  context: { kind: "thread" },
  availability: "fixed",
  experimental_target: {
    validate(value: JsonValue): value is ArtifactsTabTarget {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const record = value as Record<string, JsonValue>;
      if (typeof record.section !== "string" || !VALID_SECTIONS.has(record.section)) {
        return false;
      }
      return (
        record.selectArtifact === undefined ||
        record.selectArtifact === null ||
        typeof record.selectArtifact === "string"
      );
    },
  },
};

export function openArtifactsTab(
  panel: ExperimentalPanelController,
  section: ArtifactsTabSection = "artifacts",
  selectArtifact: string | null = null,
): boolean {
  return panel.openTab({
    tab: ARTIFACTS_TAB_REF,
    target: { section, selectArtifact },
  });
}

export function isActiveThreadStatus(status: string | null | undefined): boolean {
  return status === "active" || status === "starting" || status === "stopping" || status === "pending";
}

export function useAntigravityThreadState(threadId: string | null) {
  const normalizedId = threadId?.trim() ?? "";
  const threadState = experimental_useThread(normalizedId);
  const thread = threadState.status === "ready" ? threadState.thread : null;
  const isAntigravity = thread?.providerId === ANTIGRAVITY_PROVIDER_ID;
  const threadStatus = thread?.status ?? null;
  return {
    stateStatus: threadState.status,
    thread,
    isAntigravity,
    threadStatus,
    isActive: isAntigravity && isActiveThreadStatus(threadStatus),
  };
}

const ACTIVE_TELEMETRY_POLL_MS = 3000;
const ACTIVE_POLL_LISTENERS = new Map<string, Set<() => void>>();
const ACTIVE_POLL_TIMERS = new Map<string, ReturnType<typeof setInterval>>();

function subscribeActivePoll(threadId: string, onTick: () => void): () => void {
  let listeners = ACTIVE_POLL_LISTENERS.get(threadId);
  if (!listeners) {
    listeners = new Set();
    ACTIVE_POLL_LISTENERS.set(threadId, listeners);
  }
  listeners.add(onTick);

  if (!ACTIVE_POLL_TIMERS.has(threadId)) {
    const timer = setInterval(() => {
      const current = ACTIVE_POLL_LISTENERS.get(threadId);
      const first = current?.values().next().value;
      if (first) first();
    }, ACTIVE_TELEMETRY_POLL_MS);
    ACTIVE_POLL_TIMERS.set(threadId, timer);
  }

  return () => {
    const current = ACTIVE_POLL_LISTENERS.get(threadId);
    if (!current) return;
    current.delete(onTick);
    if (current.size === 0) {
      ACTIVE_POLL_LISTENERS.delete(threadId);
      const timer = ACTIVE_POLL_TIMERS.get(threadId);
      if (timer) {
        clearInterval(timer);
        ACTIVE_POLL_TIMERS.delete(threadId);
      }
    }
  };
}

export function useAntigravityThreadTelemetry(
  threadId: string | null,
  enabled = true,
): {
  data: ThreadTelemetrySnapshot | null;
  isLoading: boolean;
  isFetching: boolean;
  error: Error | null;
  refetch: () => Promise<void>;
  isAntigravity: boolean;
  isActive: boolean;
  threadStatus: string | null;
} {
  const { isAntigravity, isActive, threadStatus } = useAntigravityThreadState(threadId);
  const queryEnabled = Boolean(threadId) && isAntigravity && enabled;

  const query = experimental_useRpcQuery({
    contract: telemetryClientRpcContract,
    method: "getThreadTelemetry",
    input: { threadId: threadId && threadId.length > 0 ? threadId : "_none_" },
    enabled: queryEnabled,
  });

  useEffect(() => {
    if (!queryEnabled || !isActive || !threadId) return;
    return subscribeActivePoll(threadId, () => {
      void query.refetch();
    });
  }, [queryEnabled, isActive, threadId, query.refetch]);

  const realtimeState = useRealtimeConnectionState();
  const prevRealtimeRef = useRef<string | null>(null);

  useEffect(() => {
    const prev = prevRealtimeRef.current;
    prevRealtimeRef.current = realtimeState;
    if (!queryEnabled) return;
    if (prev !== null && prev !== "connected" && realtimeState === "connected") {
      void query.refetch();
    }
  }, [realtimeState, queryEnabled, query.refetch]);

  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error ?? null,
    refetch: query.refetch,
    isAntigravity,
    isActive,
    threadStatus,
  };
}

export function useAntigravityBadgeBatch(
  threads: readonly PluginSidebarThread[],
  enabled: boolean,
) {
  const keys = useMemo(
    () =>
      enabled
        ? threads
            .filter((thread) => thread.providerId === ANTIGRAVITY_PROVIDER_ID)
            .map((thread) => thread.id)
        : [],
    [threads, enabled],
  );

  return experimental_useRpcKeyedQuery({
    contract: telemetryClientRpcContract,
    method: "listThreadsBadgeTelemetry",
    keys,
    enabled: enabled && keys.length > 0,
  });
}

export type TelemetryTone = "neutral" | "active" | "good" | "warn" | "error";

export function useArtifactsTabVisible({ threadId }: ExperimentalThreadTabProps): boolean {
  const { isAntigravity } = useAntigravityThreadState(threadId);
  return isAntigravity;
}
