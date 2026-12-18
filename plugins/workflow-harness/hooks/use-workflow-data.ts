import { useCallback, useEffect, useRef, useState } from "react";
import {
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { z } from "zod";
import type { GlobalPolicy, ProjectPolicy } from "../lib/policy.ts";
import { type WORKFLOW_ACTIONS, toRpcMethodName } from "../lib/contracts.ts";

/**
 * The one place the workbench talks to the plugin's RPC surface.
 *
 * Reads go through `useRpc` plus a small query wrapper: `workflow-harness`
 * `state_changed` notifications, a reconnected socket, a focused window, and
 * every mutation all re-read from the server, so the UI can never show a
 * frontier the host has already moved past.
 */

export const WORKFLOW_REALTIME_CHANNEL = "workflow-harness";

type ActionName = keyof typeof WORKFLOW_ACTIONS;
type ActionContract<A extends ActionName> = (typeof WORKFLOW_ACTIONS)[A];

/** Exact request type of one action, derived from the single-source registry. */
export type ActionInput<A extends ActionName> = z.infer<ActionContract<A>["input"]>;
/** Exact response type of one action, so the UI cannot invent a field. */
export type ActionOutput<A extends ActionName> = z.infer<ActionContract<A>["output"]>;

export type RunSummary = ActionOutput<"run.list">["runs"][number];
export type RunNodeSummary = ActionOutput<"run.status">["nodes"][number];
export type RunDetail = ActionOutput<"run.status">;
export type PresetSummary = ActionOutput<"preset.list">["presets"][number];
export type PresetDetail = ActionOutput<"preset.get">["preset"];
export type NodePackSummary = ActionOutput<"node_pack.list">["packs"][number];
export type NodePackDetail = ActionOutput<"node_pack.get">["pack"];
export type ArtifactSummary = ActionOutput<"artifact.list">["artifacts"][number];
export type ArtifactDetail = ActionOutput<"artifact.read">["artifact"];
export type ProfileRecord = ActionOutput<"profile.list">["profiles"][number];
export type PolicyBundle = ActionOutput<"policy.get">;
export type CatalogView = ActionOutput<"catalog.list">;
export type CatalogProjectView = CatalogView["projects"][number];
export type CatalogProviderView = CatalogView["providers"][number];
export type CatalogModelView = CatalogProviderView["models"][number];
export type CatalogSkillView = CatalogView["skills"][number];
export type DetectedGates = ActionOutput<"policy.detect_gates">;
export type GlobalPolicyView = GlobalPolicy;
export type ProjectPolicyView = ProjectPolicy;
export type PolicyViolationView = ActionOutput<"preset.validate">["violations"][number];
export type WorkflowGraphView = ActionOutput<"preset.get">["preset"]["graph"];
export type WorkflowNodeView = WorkflowGraphView["nodes"][number];
export type RunStatusValue = RunSummary["status"];
export type PresetScopeValue = PresetSummary["scope"];

const invalidationListeners = new Set<() => void>();

/** Mutation side of the cache: every mounted query re-reads from the server. */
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
  const result = await rpc.call(toRpcMethodName(action), input as never);
  return result as ActionOutput<A>;
}

export interface WorkflowQuery<T> {
  readonly data: T | undefined;
  readonly error: string | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly refresh: () => void;
}

type LoadMode = "initial" | "refresh";

interface QueryState<T> {
  /** The input key this state belongs to; a mismatch is "no data", never stale. */
  readonly key: string;
  readonly data: T | undefined;
  readonly error: string | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
}

function useWorkflowQuery<A extends ActionName>(
  action: A,
  input: ActionInput<A>,
  options?: { readonly enabled?: boolean; readonly runIdFilter?: string | null; readonly realtime?: boolean },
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
  const runIdFilter = options?.runIdFilter ?? null;
  // A catalog read is expensive on the host (model lists), so it never
  // subscribes to run ticks; the dialog refreshes it explicitly instead.
  const realtime = options?.realtime ?? true;

  const [state, setState] = useState<QueryState<ActionOutput<A>>>({
    key: inputKey,
    data: undefined,
    error: null,
    loading: enabled,
    refreshing: false,
  });
  const requestRef = useRef(0);

  const load = useCallback(
    async (mode: LoadMode) => {
      const requestKey = inputKey;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      setState((previous) =>
        previous.key === requestKey
          ? { ...previous, loading: mode === "initial" && previous.data === undefined, refreshing: mode === "refresh" }
          : { key: requestKey, data: undefined, error: null, loading: true, refreshing: mode === "refresh" },
      );
      try {
        const data = await callAction(rpcRef.current, action, inputRef.current);
        if (requestId !== requestRef.current || requestKey !== latestKey.current) return;
        setState({ key: requestKey, data, error: null, loading: false, refreshing: false });
      } catch (error) {
        if (requestId !== requestRef.current || requestKey !== latestKey.current) return;
        setState((previous) => ({
          ...previous,
          loading: false,
          refreshing: false,
          error: messageOf(error),
        }));
      }
    },
    [action, inputKey],
  );

  useEffect(() => {
    if (!enabled) return;
    void load("initial");
  }, [enabled, load]);

  const refresh = useCallback(() => {
    if (enabled) void load("refresh");
  }, [enabled, load]);

  useEffect(() => {
    const invalidate = () => refresh();
    invalidationListeners.add(invalidate);
    return () => {
      invalidationListeners.delete(invalidate);
    };
  }, [refresh]);

  const onRealtime = useCallback(
    (payload: unknown) => {
      if (!enabled || !realtime) return;
      const runId =
        typeof payload === "object" && payload !== null
          ? (payload as { readonly runId?: unknown }).runId
          : undefined;
      if (runIdFilter !== null && typeof runId === "string" && runId !== runIdFilter) return;
      void load("refresh");
    },
    [enabled, load, realtime, runIdFilter],
  );
  useRealtime(WORKFLOW_REALTIME_CHANNEL, onRealtime);

  const connection = useRealtimeConnectionState();
  const previousConnection = useRef(connection);
  useEffect(() => {
    const before = previousConnection.current;
    previousConnection.current = connection;
    if (before !== "connected" && connection === "connected" && enabled) {
      void load("refresh");
    }
  }, [connection, enabled, load]);

  const lastFocus = useRef(0);
  useEffect(() => {
    const onFocus = () => {
      if (!enabled) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastFocus.current < 8_000) return;
      lastFocus.current = now;
      void load("refresh");
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [enabled, load]);

  const current = state.key === inputKey ? state : null;
  return {
    data: current?.data,
    error: current?.error ?? null,
    loading: current === null ? false : current.loading && current.data === undefined,
    refreshing: current?.refreshing ?? false,
    refresh,
  };
}

export function useWorkflowRuns(filter?: {
  readonly projectId?: string | undefined;
  readonly status?: RunStatusValue | undefined;
  readonly limit?: number | undefined;
}): WorkflowQuery<ActionOutput<"run.list">> {
  return useWorkflowQuery("run.list", {
    ...(filter?.projectId === undefined ? {} : { projectId: filter.projectId }),
    ...(filter?.status === undefined ? {} : { status: filter.status }),
    limit: filter?.limit ?? 50,
  });
}

export function useWorkflowRunDetail(runId: string | null): WorkflowQuery<RunDetail> {
  return useWorkflowQuery(
    "run.status",
    (runId === null ? { runId: "" } : { runId }) as ActionInput<"run.status">,
    { enabled: runId !== null, runIdFilter: runId },
  );
}

export function useWorkflowArtifacts(
  runId: string | null,
  kind?: string | undefined,
): WorkflowQuery<ActionOutput<"artifact.list">> {
  const input = (runId === null ? { runId: "" } : { runId, ...(kind === undefined ? {} : { kind }) }) as ActionInput<"artifact.list">;
  return useWorkflowQuery("artifact.list", input, { enabled: runId !== null, runIdFilter: runId });
}

/** Project identity a preset read or write is scoped by. */
export interface PresetLocationScope {
  readonly projectKey?: string | null | undefined;
  readonly repoPath?: string | null | undefined;
}

function presetLocation(location?: PresetLocationScope): Record<string, string> {
  return {
    ...(location?.projectKey ? { projectKey: location.projectKey } : {}),
    ...(location?.repoPath ? { repoPath: location.repoPath } : {}),
  };
}

export function useWorkflowPresets(location?: PresetLocationScope): WorkflowQuery<ActionOutput<"preset.list">> {
  // Always enabled: `{}` still resolves the builtin + global tiers, which is
  // what global Settings and the standalone panel need before a project exists.
  return useWorkflowQuery("preset.list", presetLocation(location) as ActionInput<"preset.list">);
}

export function useWorkflowNodePacks(
  location?: PresetLocationScope,
): WorkflowQuery<ActionOutput<"node_pack.list">> {
  return useWorkflowQuery("node_pack.list", presetLocation(location) as ActionInput<"node_pack.list">);
}

export function useWorkflowNodePack(
  packId: string | null,
  location?: PresetLocationScope,
): WorkflowQuery<ActionOutput<"node_pack.get">> {
  const input = (packId === null
    ? { id: "" }
    : { id: packId, ...presetLocation(location) }) as ActionInput<"node_pack.get">;
  return useWorkflowQuery("node_pack.get", input, { enabled: packId !== null });
}

/** Live BB projects/environments/providers/skills for the pickers. */
export function useWorkflowCatalog(
  input: ActionInput<"catalog.list"> = {},
  options?: { readonly enabled?: boolean },
): WorkflowQuery<CatalogView> {
  return useWorkflowQuery("catalog.list", input, {
    enabled: options?.enabled ?? true,
    realtime: false,
  });
}

export function useWorkflowPreset(
  presetId: string | null,
  location?: PresetLocationScope,
): WorkflowQuery<ActionOutput<"preset.get">> {
  const input = (presetId === null
    ? { id: "" }
    : { id: presetId, ...presetLocation(location) }) as ActionInput<"preset.get">;
  return useWorkflowQuery("preset.get", input, { enabled: presetId !== null });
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
  readonly start: (runId: string) => Promise<ActionOutput<"run.start"> | null>;
  readonly createRun: (input: ActionInput<"run.create">) => Promise<ActionOutput<"run.create"> | null>;
  readonly approveGraph: (
    runId: string,
    graphHash: string,
    editedGraph?: WorkflowGraphView,
  ) => Promise<ActionOutput<"run.approve_graph"> | null>;
  readonly synthesize: (input: ActionInput<"run.synthesize">) => Promise<ActionOutput<"run.synthesize"> | null>;
  readonly pause: (runId: string, reason?: string) => Promise<ActionOutput<"run.pause"> | null>;
  readonly resume: (runId: string) => Promise<ActionOutput<"run.resume"> | null>;
  readonly cancel: (runId: string, reason?: string) => Promise<ActionOutput<"run.cancel"> | null>;
  readonly retryNode: (runId: string, nodeId: string, visitIndex?: number) => Promise<ActionOutput<"run.retry_node"> | null>;
  readonly rollback: (runId: string, targetSha?: string) => Promise<ActionOutput<"run.rollback"> | null>;
  readonly resolveGate: (input: {
    readonly runId: string;
    readonly nodeId: string;
    readonly visitIndex?: number | undefined;
    readonly decision: "approve" | "reject" | "answer";
    readonly answers?: Readonly<Record<string, unknown>>;
    readonly note?: string;
  }) => Promise<boolean>;
  readonly waiveArtifact: (runId: string, artifactId: string, reason: string) => Promise<ActionOutput<"artifact.waive"> | null>;
  readonly readArtifact: (runId: string, artifactId: string) => Promise<ArtifactDetail | null>;
  readonly getPreset: (
    id: string,
    scope?: PresetScopeValue | undefined,
    location?: PresetLocationScope,
  ) => Promise<PresetDetail | null>;
  readonly detectGates: (repoPath: string, hostId?: string | null) => Promise<DetectedGates | null>;
  readonly savePreset: (input: ActionInput<"preset.save">) => Promise<ActionOutput<"preset.save"> | null>;
  readonly deletePreset: (
    id: string,
    scope: ActionInput<"preset.delete">["scope"],
    location?: PresetLocationScope,
  ) => Promise<boolean>;
  readonly upsertProfile: (profile: ProfileRecord) => Promise<ActionOutput<"profile.upsert"> | null>;
  readonly resetCooldown: (profileId: string, poolKey?: string) => Promise<boolean>;
  readonly updatePolicy: (projectId: string, project: ProjectPolicyView) => Promise<ActionOutput<"policy.update"> | null>;
  readonly updateGlobalPolicy: (global: GlobalPolicyView) => Promise<ActionOutput<"policy.update"> | null>;
  readonly validateGraph: (graph: WorkflowGraphView, projectId?: string | null) => Promise<ActionOutput<"preset.validate"> | null>;
  /** A plain read that neither toggles `pending` nor notifies the cache. */
  readonly read: <A extends ActionName>(action: A, input: ActionInput<A>) => Promise<ActionOutput<A> | null>;
}

export function useWorkflowActions(): WorkflowActionState {
  const rpc = useRpc();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const [pending, setPending] = useState<ActionName | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    async <A extends ActionName>(
      action: A,
      input: ActionInput<A>,
    ): Promise<ActionOutput<A> | null> => {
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
    },
    [],
  );

  /**
   * Read-only calls stay off the mutation path: no `pending` toggle and no
   * cache invalidation, so clicking a node or expanding a preset cannot start
   * a refetch storm across every mounted query.
   */
  const read = useCallback(
    async <A extends ActionName>(action: A, input: ActionInput<A>): Promise<ActionOutput<A> | null> => {
      try {
        return await callAction(rpcRef.current, action, input);
      } catch (caught) {
        setError(messageOf(caught));
        return null;
      }
    },
    [],
  );

  const reset = useCallback(() => setError(null), []);

  return {
    read,
    pending,
    error,
    reset,
    call,
    start: (runId) => call("run.start", { runId }),
    createRun: (input) => call("run.create", input),
    approveGraph: (runId, graphHash, editedGraph) =>
      call("run.approve_graph", { runId, graphHash, ...(editedGraph === undefined ? {} : { editedGraph }) }),
    synthesize: (input) => call("run.synthesize", input),
    pause: (runId, reason) => call("run.pause", { runId, ...(reason ? { reason } : {}) }),
    resume: (runId) => call("run.resume", { runId }),
    cancel: (runId, reason) => call("run.cancel", { runId, ...(reason ? { reason } : {}) }),
    retryNode: (runId, nodeId, visitIndex) =>
      call("run.retry_node", {
        runId,
        nodeId,
        ...(visitIndex === undefined ? {} : { visitIndex }) }),
    rollback: (runId, targetSha) => call("run.rollback", { runId, ...(targetSha ? { targetSha } : {}) }),
    resolveGate: async (input) => {
      const base = {
        runId: input.runId,
        nodeId: input.nodeId,
        ...(input.visitIndex === undefined ? {} : { visitIndex: input.visitIndex }),
        ...(input.note ? { note: input.note } : {}),
      };
      const result = input.decision === "answer"
        ? await call("gate.answer", { ...base, answers: input.answers ?? {} })
        : await call(input.decision === "approve" ? "gate.approve" : "gate.reject", base);
      return result !== null;
    },
    waiveArtifact: (runId, artifactId, reason) =>
      call("artifact.waive", { runId, artifactId, reason }),
    readArtifact: async (runId, artifactId) => {
      const data = await read("artifact.read", { runId, artifactId });
      return data?.artifact ?? null;
    },
    getPreset: async (id, scope, location) =>
      (await read("preset.get", { id, ...(scope ? { scope } : {}), ...presetLocation(location) } as ActionInput<"preset.get">))?.preset ?? null,
    detectGates: (repoPath, hostId) =>
      read("policy.detect_gates", { repoPath, ...(hostId ? { hostId } : {}) }),
    savePreset: (input) => call("preset.save", input),
    deletePreset: async (id, scope, location) => {
      const result = await call("preset.delete", { id, scope, ...presetLocation(location) } as ActionInput<"preset.delete">);
      return result?.deleted ?? false;
    },
    upsertProfile: (profile) => call("profile.upsert", { profile }),
    resetCooldown: async (profileId, poolKey) => {
      const result = await call("profile.reset_cooldown", {
        profileId,
        ...(poolKey ? { poolKey } : {}),
      });
      return result?.cleared ?? false;
    },
    updatePolicy: (projectId, project) => call("policy.update", { scope: "project", projectId, project }),
    updateGlobalPolicy: (global) => call("policy.update", { scope: "global", global }),
    validateGraph: (graph, projectId) =>
      read("preset.validate", { graph, ...(projectId ? { projectId } : {}) }),
  };
}
