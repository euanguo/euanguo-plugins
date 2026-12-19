import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import type { z } from "zod";
import { toRpcMethodName, type WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import type { GlobalPolicy, ProjectPolicy } from "../lib/policy-schema.ts";

/** Single RPC hook surface for v2 Cockpit, Studio, Composer, and Settings UI. */

export const WORKFLOW_REALTIME_CHANNEL = "workflow-harness";

type ActionName = keyof typeof WORKFLOW_ACTIONS;
type ActionContract<A extends ActionName> = (typeof WORKFLOW_ACTIONS)[A];

export type ActionInput<A extends ActionName> = z.infer<ActionContract<A>["input"]>;
export type ActionOutput<A extends ActionName> = z.infer<ActionContract<A>["output"]>;

export type SessionSummaryView = ActionOutput<"session.list">["sessions"][number];
export type SessionDetailView = ActionOutput<"session.status">;
export type SessionStatusValue = SessionSummaryView["status"];
export type PlaybookSummaryView = ActionOutput<"playbook.list">["playbooks"][number];
export type PlaybookDetailView = ActionOutput<"playbook.get">["playbook"];
export type SkillPackSummaryView = ActionOutput<"skill_pack.list">["packs"][number];
export type SkillPackDetailView = ActionOutput<"skill_pack.get">["pack"];
export type ProfileRecord = ActionOutput<"profile.list">["profiles"][number];
export type PolicyBundle = ActionOutput<"policy.get">;
export type CatalogView = ActionOutput<"catalog.list">;
export type CatalogProjectView = CatalogView["projects"][number];
export type CatalogProviderView = CatalogView["providers"][number];
export type CatalogModelView = CatalogProviderView["models"][number];
export type CatalogSkillView = CatalogView["skills"][number];
export type DetectedGates = ActionOutput<"gate.detect">;
export type GlobalPolicyView = GlobalPolicy;
export type ProjectPolicyView = ProjectPolicy;

const invalidationListeners = new Set<() => void>();

export function notifyWorkflowChanged(): void {
  for (const listener of invalidationListeners) listener();
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return typeof error === "string" && error.trim() ? error : "调用失败";
}

async function callAction<A extends ActionName>(
  rpc: ReturnType<typeof useRpc>,
  action: A,
  input: ActionInput<A>,
): Promise<ActionOutput<A>> {
  return (await rpc.call(toRpcMethodName(action), input as never)) as ActionOutput<A>;
}

export interface WorkflowQuery<T> {
  readonly data: T | undefined;
  readonly error: string | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly refresh: () => void;
}

interface QueryState<T> {
  readonly key: string;
  readonly data: T | undefined;
  readonly error: string | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
}

function useWorkflowQuery<A extends ActionName>(
  action: A,
  input: ActionInput<A>,
  options?: { readonly enabled?: boolean; readonly sessionIdFilter?: string | null; readonly realtime?: boolean },
): WorkflowQuery<ActionOutput<A>> {
  const rpc = useRpc();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const inputKey = JSON.stringify(input);
  const latestKey = useRef(inputKey);
  latestKey.current = inputKey;
  const inputRef = useRef(input);
  inputRef.current = input;
  const enabled = options?.enabled ?? true;
  const sessionIdFilter = options?.sessionIdFilter ?? null;
  const realtime = options?.realtime ?? true;

  const [state, setState] = useState<QueryState<ActionOutput<A>>>({
    key: inputKey, data: undefined, error: null, loading: enabled, refreshing: false,
  });
  const requestRef = useRef(0);

  const load = useCallback(async (mode: "initial" | "refresh") => {
    const requestKey = inputKey;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setState((prev) => prev.key === requestKey
      ? { ...prev, loading: mode === "initial" && prev.data === undefined, refreshing: mode === "refresh" }
      : { key: requestKey, data: undefined, error: null, loading: true, refreshing: mode === "refresh" });
    try {
      const data = await callAction(rpcRef.current, action, inputRef.current);
      if (requestId !== requestRef.current || requestKey !== latestKey.current) return;
      setState({ key: requestKey, data, error: null, loading: false, refreshing: false });
    } catch (error) {
      if (requestId !== requestRef.current || requestKey !== latestKey.current) return;
      setState((prev) => ({ ...prev, loading: false, refreshing: false, error: messageOf(error) }));
    }
  }, [action, inputKey]);

  useEffect(() => { if (enabled) void load("initial"); }, [enabled, load]);
  const refresh = useCallback(() => { if (enabled) void load("refresh"); }, [enabled, load]);
  useEffect(() => {
    invalidationListeners.add(refresh);
    return () => { invalidationListeners.delete(refresh); };
  }, [refresh]);

  const onRealtime = useCallback((payload: unknown) => {
    if (!enabled || !realtime) return;
    const sid = typeof payload === "object" && payload !== null ? (payload as { sessionId?: unknown }).sessionId : undefined;
    if (sessionIdFilter !== null && typeof sid === "string" && sid !== sessionIdFilter) return;
    void load("refresh");
  }, [enabled, load, realtime, sessionIdFilter]);
  useRealtime(WORKFLOW_REALTIME_CHANNEL, onRealtime);

  const connection = useRealtimeConnectionState();
  const prevConn = useRef(connection);
  useEffect(() => {
    const before = prevConn.current;
    prevConn.current = connection;
    if (before !== "connected" && connection === "connected" && enabled) void load("refresh");
  }, [connection, enabled, load]);

  const current = state.key === inputKey ? state : null;
  return {
    data: current?.data,
    error: current?.error ?? null,
    loading: current === null ? false : current.loading && current.data === undefined,
    refreshing: current?.refreshing ?? false,
    refresh,
  };
}

export interface LocationScope {
  readonly projectKey?: string | null | undefined;
  readonly repoPath?: string | null | undefined;
}

function locationParams(location?: LocationScope): Record<string, string> {
  return {
    ...(location?.projectKey ? { projectKey: location.projectKey } : {}),
    ...(location?.repoPath ? { repoPath: location.repoPath } : {}),
  };
}

export function useWorkflowSessions(filter?: {
  readonly projectId?: string | undefined;
  readonly status?: SessionStatusValue | undefined;
  readonly limit?: number | undefined;
}): WorkflowQuery<ActionOutput<"session.list">> {
  return useWorkflowQuery("session.list", {
    ...(filter?.projectId ? { projectId: filter.projectId } : {}),
    ...(filter?.status ? { status: filter.status } : {}),
    limit: filter?.limit ?? 50,
  });
}

export function useWorkflowSessionDetail(sessionId: string | null): WorkflowQuery<SessionDetailView> {
  return useWorkflowQuery(
    "session.status",
    (sessionId === null ? {} : { sessionId }) as ActionInput<"session.status">,
    { enabled: sessionId !== null, sessionIdFilter: sessionId },
  );
}

export function useWorkflowPlaybooks(location?: LocationScope): WorkflowQuery<ActionOutput<"playbook.list">> {
  return useWorkflowQuery("playbook.list", locationParams(location) as ActionInput<"playbook.list">);
}

export function useWorkflowSkillPacks(location?: LocationScope): WorkflowQuery<ActionOutput<"skill_pack.list">> {
  return useWorkflowQuery("skill_pack.list", locationParams(location) as ActionInput<"skill_pack.list">);
}

export function useWorkflowCatalog(
  input: ActionInput<"catalog.list"> = {},
  options?: { readonly enabled?: boolean },
): WorkflowQuery<CatalogView> {
  return useWorkflowQuery("catalog.list", input, { enabled: options?.enabled ?? true, realtime: false });
}

export function useWorkflowProfiles(): WorkflowQuery<ActionOutput<"profile.list">> {
  return useWorkflowQuery("profile.list", {});
}

export function useWorkflowPolicy(projectId?: string | null): WorkflowQuery<PolicyBundle> {
  return useWorkflowQuery("policy.get", { ...(projectId ? { projectId } : {}) });
}

export interface WorkflowActionState {
  readonly pending: ActionName | null;
  readonly error: string | null;
  readonly reset: () => void;
  readonly call: <A extends ActionName>(action: A, input: ActionInput<A>) => Promise<ActionOutput<A> | null>;
  readonly read: <A extends ActionName>(action: A, input: ActionInput<A>) => Promise<ActionOutput<A> | null>;
  readonly detectGates: (repoPath: string, hostId?: string | null) => Promise<DetectedGates | null>;
  readonly waiveFinding: (sessionId: string, findingKey: string, reason: string) => Promise<ActionOutput<"review.waive"> | null>;
  readonly approveSignoff: (sessionId: string, note?: string) => Promise<ActionOutput<"session.approve_signoff"> | null>;
  readonly upsertProfile: (profile: ProfileRecord) => Promise<ActionOutput<"profile.upsert"> | null>;
  readonly resetCooldown: (profileId: string, poolKey?: string) => Promise<boolean>;
  readonly updatePolicy: (projectId: string, project: ProjectPolicyView) => Promise<ActionOutput<"policy.update"> | null>;
  readonly updateGlobalPolicy: (global: GlobalPolicyView) => Promise<ActionOutput<"policy.update"> | null>;
}

export function useWorkflowActions(): WorkflowActionState {
  const rpc = useRpc();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const [pending, setPending] = useState<ActionName | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(async <A extends ActionName>(action: A, input: ActionInput<A>): Promise<ActionOutput<A> | null> => {
    setPending(action);
    setError(null);
    try {
      const result = await callAction(rpcRef.current, action, input);
      notifyWorkflowChanged();
      return result;
    } catch (caught) {
      setError(messageOf(caught));
      return null;
    } finally {
      setPending(null);
    }
  }, []);

  const read = useCallback(async <A extends ActionName>(action: A, input: ActionInput<A>): Promise<ActionOutput<A> | null> => {
    try {
      return await callAction(rpcRef.current, action, input);
    } catch (caught) {
      setError(messageOf(caught));
      return null;
    }
  }, []);

  const reset = useCallback(() => setError(null), []);

  return {
    pending, error, reset, call, read,
    detectGates: (repoPath, hostId) => read("gate.detect", { repoPath, ...(hostId ? { hostId } : {}) }),
    waiveFinding: (sessionId, findingKey, reason) => call("review.waive", { sessionId, findingKey, reason }),
    approveSignoff: (sessionId, note) => call("session.approve_signoff", { sessionId, ...(note ? { note } : {}) }),
    upsertProfile: (profile) => call("profile.upsert", { profile }),
    resetCooldown: async (profileId, poolKey) => {
      const result = await call("profile.reset_cooldown", { profileId, ...(poolKey ? { poolKey } : {}) });
      return result?.cleared ?? false;
    },
    updatePolicy: (projectId, project) => call("policy.update", { scope: "project", projectId, project }),
    updateGlobalPolicy: (global) => call("policy.update", { scope: "global", global }),
  };
}
