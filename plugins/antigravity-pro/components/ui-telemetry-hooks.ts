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
const MAX_TELEMETRY_POLL_BACKOFF_MS = 30_000;

interface ActivePollListener {
  tick: () => Promise<unknown>;
  isFetching: () => boolean;
  hasError: () => boolean;
}

interface ActivePollState {
  listeners: Set<ActivePollListener>;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  failures: number;
}

const ACTIVE_POLL_STATES = new Map<string, ActivePollState>();
let visibilityListenerAttached = false;

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden === true;
}

function nextTelemetryPollDelay(failures: number): number {
  if (failures <= 0) return ACTIVE_TELEMETRY_POLL_MS;
  return Math.min(
    MAX_TELEMETRY_POLL_BACKOFF_MS,
    ACTIVE_TELEMETRY_POLL_MS * Math.pow(2, Math.min(failures, 6)),
  );
}

function clearPollTimer(state: ActivePollState): void {
  if (state.timer !== null) {
    clearTimeout(state.timer);
    state.timer = null;
  }
}

function scheduleActivePoll(threadId: string, state: ActivePollState, delayMs: number): void {
  clearPollTimer(state);
  state.timer = setTimeout(() => {
    state.timer = null;
    if (ACTIVE_POLL_STATES.get(threadId) !== state || state.listeners.size === 0) return;
    if (isDocumentHidden()) {
      scheduleActivePoll(threadId, state, ACTIVE_TELEMETRY_POLL_MS);
      return;
    }
    const listeners = [...state.listeners];
    if (state.inFlight || listeners.some((listener) => listener.isFetching())) {
      scheduleActivePoll(threadId, state, nextTelemetryPollDelay(state.failures));
      return;
    }
    const first = listeners[0];
    if (!first) return;
    state.inFlight = true;
    let failed = false;
    let resolvedIsError: boolean | undefined;
    void Promise.resolve()
      .then(() => first.tick())
      .then((result) => {
        if (result && typeof result === "object" && "isError" in result) {
          resolvedIsError = Boolean((result as { isError?: unknown }).isError);
        }
      })
      .catch(() => {
        failed = true;
      })
      .finally(() => {
        state.inFlight = false;
        if (ACTIVE_POLL_STATES.get(threadId) !== state || state.listeners.size === 0) return;
        const isErr = resolvedIsError !== undefined ? resolvedIsError : failed || first.hasError();
        state.failures = isErr ? state.failures + 1 : 0;
        scheduleActivePoll(threadId, state, nextTelemetryPollDelay(state.failures));
      });
  }, delayMs);
}

function handleGlobalVisibilityChange(): void {
  if (isDocumentHidden()) return;
  for (const [threadId, state] of ACTIVE_POLL_STATES.entries()) {
    if (state.listeners.size === 0) continue;
    state.failures = 0;
    if (!state.inFlight) {
      scheduleActivePoll(threadId, state, 0);
    }
  }
}

function ensureVisibilityListener(): void {
  if (visibilityListenerAttached || typeof document === "undefined") return;
  document.addEventListener("visibilitychange", handleGlobalVisibilityChange);
  visibilityListenerAttached = true;
}

function maybeDetachVisibilityListener(): void {
  if (
    !visibilityListenerAttached ||
    ACTIVE_POLL_STATES.size > 0 ||
    typeof document === "undefined"
  ) {
    return;
  }
  document.removeEventListener("visibilitychange", handleGlobalVisibilityChange);
  visibilityListenerAttached = false;
}

function subscribeActivePoll(threadId: string, listener: ActivePollListener): () => void {
  let state = ACTIVE_POLL_STATES.get(threadId);
  if (!state) {
    state = {
      listeners: new Set(),
      timer: null,
      inFlight: false,
      failures: 0,
    };
    ACTIVE_POLL_STATES.set(threadId, state);
    ensureVisibilityListener();
    scheduleActivePoll(threadId, state, ACTIVE_TELEMETRY_POLL_MS);
  }
  state.listeners.add(listener);

  return () => {
    const current = ACTIVE_POLL_STATES.get(threadId);
    if (!current) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      clearPollTimer(current);
      ACTIVE_POLL_STATES.delete(threadId);
      maybeDetachVisibilityListener();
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

  const refetchRef = useRef(query.refetch);
  refetchRef.current = query.refetch;
  const isFetchingRef = useRef(query.isFetching);
  isFetchingRef.current = query.isFetching;
  const hasErrorRef = useRef(Boolean(query.error));
  hasErrorRef.current = Boolean(query.error);

  useEffect(() => {
    if (!queryEnabled || !isActive || !threadId) return;
    return subscribeActivePoll(threadId, {
      tick: () => refetchRef.current(),
      isFetching: () => isFetchingRef.current,
      hasError: () => hasErrorRef.current,
    });
  }, [queryEnabled, isActive, threadId]);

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
