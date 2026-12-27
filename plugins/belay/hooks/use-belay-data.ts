import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import type { z } from "zod";
import { toBelayRpcMethodName, type BELAY_ACTIONS } from "../lib/rpc-contracts.ts";
import type { BelayGlobalPolicy, BelayProjectPolicy, SeatProfile } from "../lib/bb-policy.ts";
import type { BelayAttentionTone } from "./cockpit-logic.ts";

/** Single RPC hook surface for Belay Cockpit, Skills Audit, Composer, and Settings UI. */

export const BELAY_REALTIME_CHANNEL = "belay";

type ActionName = keyof typeof BELAY_ACTIONS;
type ActionContract<A extends ActionName> = (typeof BELAY_ACTIONS)[A];

export type BelayActionInput<A extends ActionName> = z.infer<ActionContract<A>["input"]>;
export type BelayActionOutput<A extends ActionName> = z.infer<ActionContract<A>["output"]>;

export type BelaySessionSummary = BelayActionOutput<"session.list">["sessions"][number];
export type BelaySessionDetailView = BelayActionOutput<"session.status">;
export type BelayRecipeListOutput = BelayActionOutput<"recipes.list">;
export type BelaySkillsListOutput = BelayActionOutput<"skills.list">;
export type BelayPolicyBundleView = BelayActionOutput<"policy.get">;
export type BelayCatalogView = BelayActionOutput<"catalog.list">;
export type BelayDetectedGatesView = BelayActionOutput<"gate.detect">;

const invalidationListeners = new Set<() => void>();

// Module-level read cache & in-flight deduplication so concurrent mounts
// (sidebar badge, thread tab, cockpit, settings) never fan out duplicate
// `session.status` / `policy.get` / `session.list` RPC bursts on route switches.
const READ_DEDUP_ACTIONS = new Set<ActionName>([
  "session.list",
  "session.status",
  "attention.summary",
  "policy.get",
  "recipes.list",
  "catalog.list",
  "profile.list",
]);
const READ_CACHE_TTL_MS = 10_000;
const ATTENTION_DEBOUNCE_MS = 450;
const ATTENTION_CACHE_TTL_MS = 10_000;
const readInFlight = new Map<string, Promise<unknown>>();
const readCache = new Map<string, { data: unknown; expiresAt: number }>();
let lastAttentionComputeKey = "";
let lastAttentionComputedAt = 0;
let lastAttentionSummary: BelayAttentionSummary = { count: 0, tone: null };
let attentionInFlight: Promise<BelayAttentionSummary> | null = null;
let attentionInFlightKey = "";
const attentionSubscribers = new Set<(next: BelayAttentionSummary) => void>();

function clearBelayReadCaches(): void {
  readCache.clear();
  lastAttentionComputedAt = 0;
}

export function notifyBelayChanged(): void {
  clearBelayReadCaches();
  for (const listener of invalidationListeners) listener();
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return typeof error === "string" && error.trim() ? error : "调用失败";
}

async function callBelayAction<A extends ActionName>(
  rpc: ReturnType<typeof useRpc>,
  action: A,
  input: BelayActionInput<A>,
  options?: { readonly force?: boolean },
): Promise<BelayActionOutput<A>> {
  const isDedupRead = READ_DEDUP_ACTIONS.has(action);
  if (!isDedupRead) {
    return (await rpc.call(toBelayRpcMethodName(action), input as never)) as BelayActionOutput<A>;
  }
  const cacheKey = `${action}:${JSON.stringify(input)}`;
  if (!options?.force) {
    const cached = readCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data as BelayActionOutput<A>;
    }
  }
  const existing = readInFlight.get(cacheKey);
  if (existing) {
    return (await existing) as BelayActionOutput<A>;
  }
  const pending = rpc
    .call(toBelayRpcMethodName(action), input as never)
    .then((data) => {
      readCache.set(cacheKey, { data, expiresAt: Date.now() + READ_CACHE_TTL_MS });
      return data;
    })
    .finally(() => {
      if (readInFlight.get(cacheKey) === pending) {
        readInFlight.delete(cacheKey);
      }
    });
  readInFlight.set(cacheKey, pending);
  return (await pending) as BelayActionOutput<A>;
}

export interface BelayQuery<T> {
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

function useBelayQuery<A extends ActionName>(
  action: A,
  input: BelayActionInput<A>,
  options?: { readonly enabled?: boolean; readonly sessionIdFilter?: string | null; readonly realtime?: boolean },
): BelayQuery<BelayActionOutput<A>> {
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

  const [state, setState] = useState<QueryState<BelayActionOutput<A>>>({
    key: inputKey,
    data: undefined,
    error: null,
    loading: enabled,
    refreshing: false,
  });
  const requestRef = useRef(0);

  const load = useCallback(
    async (mode: "initial" | "refresh") => {
      const requestKey = inputKey;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      setState((prev) =>
        prev.key === requestKey
          ? { ...prev, loading: mode === "initial" && prev.data === undefined, refreshing: mode === "refresh" }
          : { key: requestKey, data: undefined, error: null, loading: true, refreshing: mode === "refresh" },
      );
      try {
        const data = await callBelayAction(rpcRef.current, action, inputRef.current, {
          force: mode === "refresh",
        });
        if (requestId !== requestRef.current || requestKey !== latestKey.current) return;
        setState({ key: requestKey, data, error: null, loading: false, refreshing: false });
      } catch (error) {
        if (requestId !== requestRef.current || requestKey !== latestKey.current) return;
        setState((prev) => ({ ...prev, loading: false, refreshing: false, error: messageOf(error) }));
      }
    },
    [action, inputKey],
  );

  useEffect(() => {
    if (enabled) void load("initial");
  }, [enabled, load]);

  const refresh = useCallback(() => {
    if (enabled) void load("refresh");
  }, [enabled, load]);

  useEffect(() => {
    invalidationListeners.add(refresh);
    return () => {
      invalidationListeners.delete(refresh);
    };
  }, [refresh]);

  const onRealtime = useCallback(
    (payload: unknown) => {
      if (!enabled || !realtime) return;
      const sid =
        typeof payload === "object" && payload !== null
          ? (payload as { sessionId?: unknown }).sessionId
          : undefined;
      if (sessionIdFilter !== null && typeof sid === "string" && sid !== sessionIdFilter) return;
      void load("refresh");
    },
    [enabled, load, realtime, sessionIdFilter],
  );
  useRealtime(BELAY_REALTIME_CHANNEL, onRealtime);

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

export function useBelaySessions(filter?: {
  readonly repoPath?: string | undefined;
  readonly limit?: number | undefined;
}): BelayQuery<BelayActionOutput<"session.list">> {
  return useBelayQuery("session.list", {
    ...(filter?.repoPath ? { repoPath: filter.repoPath } : {}),
    limit: filter?.limit ?? 100,
  });
}

export function useBelaySessionDetail(sessionId: string | null): BelayQuery<BelaySessionDetailView> {
  return useBelayQuery(
    "session.status",
    (sessionId === null ? {} : { sessionId }) as BelayActionInput<"session.status">,
    { enabled: sessionId !== null, sessionIdFilter: sessionId },
  );
}

export function useBelayRecipes(): BelayQuery<BelayRecipeListOutput> {
  return useBelayQuery("recipes.list", {}, { realtime: false });
}

export function useBelaySkills(
  input: { readonly repoPath?: string | null; readonly hostId?: string | null; readonly includeGlobal?: boolean },
  options?: { readonly enabled?: boolean },
): BelayQuery<BelaySkillsListOutput> {
  const hasRepo = Boolean(input.repoPath);
  return useBelayQuery(
    "skills.list",
    {
      ...(input.repoPath ? { repoPath: input.repoPath } : {}),
      ...(input.hostId ? { hostId: input.hostId } : {}),
      includeGlobal: input.includeGlobal ?? true,
    },
    { enabled: (options?.enabled ?? true) && hasRepo, realtime: false },
  );
}

export function useBelayCatalog(
  input: BelayActionInput<"catalog.list"> = {},
  options?: { readonly enabled?: boolean },
): BelayQuery<BelayCatalogView> {
  return useBelayQuery("catalog.list", input, { enabled: options?.enabled ?? true, realtime: false });
}

export function useBelayProfiles(): BelayQuery<BelayActionOutput<"profile.list">> {
  return useBelayQuery("profile.list", {});
}

export function useBelayPolicy(projectId?: string | null): BelayQuery<BelayPolicyBundleView> {
  return useBelayQuery("policy.get", { ...(projectId ? { projectId } : {}) });
}

export interface BelayAttentionSummary {
  readonly count: number;
  readonly tone: BelayAttentionTone;
}

export function useBelayAttentionSummary(): BelayAttentionSummary {
  const rpc = useRpc();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const [summary, setSummary] = useState<BelayAttentionSummary>(lastAttentionSummary);
  const requestIdRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    attentionSubscribers.add(setSummary);
    return () => {
      attentionSubscribers.delete(setSummary);
    };
  }, []);

  const publishSummary = (next: BelayAttentionSummary) => {
    lastAttentionSummary = next;
    for (const notify of attentionSubscribers) notify(next);
  };

  const recompute = useCallback(async (force = false) => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    const now = Date.now();
    if (!force && lastAttentionComputeKey === "server" && now - lastAttentionComputedAt < ATTENTION_CACHE_TTL_MS) {
      if (requestId === requestIdRef.current) setSummary(lastAttentionSummary);
      return;
    }
    if (attentionInFlight && attentionInFlightKey === "server") {
      const next = await attentionInFlight.catch(() => lastAttentionSummary);
      if (requestId === requestIdRef.current) setSummary(next);
      return;
    }

    // Single server-side aggregate RPC replaces 1 + N + M policy/session.status fan-outs.
    const run = (async (): Promise<BelayAttentionSummary> => {
      const next = await callBelayAction(
        rpcRef.current,
        "attention.summary",
        { limit: 50 },
        { force },
      );
      lastAttentionComputeKey = "server";
      lastAttentionComputedAt = Date.now();
      publishSummary(next);
      return next;
    })();

    attentionInFlight = run;
    attentionInFlightKey = "server";
    try {
      await run;
    } catch {
      /* keep prior badge value on transient RPC errors */
    } finally {
      if (attentionInFlight === run) {
        attentionInFlight = null;
        attentionInFlightKey = "";
      }
    }
  }, []);

  useEffect(() => {
    void recompute(false);
    return () => {
      requestIdRef.current += 1;
    };
  }, [recompute]);

  const scheduleRefresh = useCallback(() => {
    clearBelayReadCaches();
    if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void recompute(true);
    }, ATTENTION_DEBOUNCE_MS);
  }, [recompute]);

  useEffect(() => {
    invalidationListeners.add(scheduleRefresh);
    return () => {
      invalidationListeners.delete(scheduleRefresh);
      if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    };
  }, [scheduleRefresh]);

  useRealtime(BELAY_REALTIME_CHANNEL, scheduleRefresh);

  return summary;
}

export function useBelayAttentionCount(): number {
  return useBelayAttentionSummary().count;
}

export interface BelayActionState {
  readonly pending: ActionName | null;
  readonly error: string | null;
  readonly reset: () => void;
  readonly call: <A extends ActionName>(action: A, input: BelayActionInput<A>) => Promise<BelayActionOutput<A> | null>;
  readonly read: <A extends ActionName>(action: A, input: BelayActionInput<A>) => Promise<BelayActionOutput<A> | null>;
  readonly addScenario: (input: BelayActionInput<"scenario.add">) => Promise<BelayActionOutput<"scenario.add"> | null>;
  readonly runAccept: (input: BelayActionInput<"accept.run">) => Promise<BelayActionOutput<"accept.run"> | null>;
  readonly waiveFinding: (sessionId: string, findingKey: string, reason: string) => Promise<BelayActionOutput<"review.waive"> | null>;
  readonly waiveDebt: (sessionId: string, debtId: string, reason: string) => Promise<BelayActionOutput<"debt.waive"> | null>;
  readonly approveSignoff: (sessionId: string, note?: string) => Promise<BelayActionOutput<"session.approve_signoff"> | null>;
  readonly resetBreaker: (sessionId: string) => Promise<BelayActionOutput<"loop.reset_breaker"> | null>;
  readonly upsertProfile: (profile: SeatProfile) => Promise<BelayActionOutput<"profile.upsert"> | null>;
  readonly updatePolicy: (projectId: string, project: BelayProjectPolicy) => Promise<BelayActionOutput<"policy.update"> | null>;
  readonly updateGlobalPolicy: (global: BelayGlobalPolicy) => Promise<BelayActionOutput<"policy.update"> | null>;
  readonly detectGates: (repoPath: string, hostId?: string | null) => Promise<BelayDetectedGatesView | null>;
}

export function useBelayActions(): BelayActionState {
  const rpc = useRpc();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const [pending, setPending] = useState<ActionName | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    async <A extends ActionName>(action: A, input: BelayActionInput<A>): Promise<BelayActionOutput<A> | null> => {
      setPending(action);
      setError(null);
      try {
        const result = await callBelayAction(rpcRef.current, action, input);
        notifyBelayChanged();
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

  const read = useCallback(
    async <A extends ActionName>(action: A, input: BelayActionInput<A>): Promise<BelayActionOutput<A> | null> => {
      try {
        return await callBelayAction(rpcRef.current, action, input);
      } catch (caught) {
        setError(messageOf(caught));
        return null;
      }
    },
    [],
  );

  const reset = useCallback(() => setError(null), []);

  return {
    pending,
    error,
    reset,
    call,
    read,
    addScenario: (input) => call("scenario.add", input),
    runAccept: (input) => call("accept.run", input),
    waiveFinding: (sessionId, findingKey, reason) => call("review.waive", { sessionId, findingKey, reason }),
    waiveDebt: (sessionId, debtId, reason) => call("debt.waive", { sessionId, debtId, reason }),
    approveSignoff: (sessionId, note) => call("session.approve_signoff", { sessionId, ...(note ? { note } : {}) }),
    resetBreaker: (sessionId) => call("loop.reset_breaker", { sessionId }),
    upsertProfile: (profile) => call("profile.upsert", { profile }),
    updatePolicy: (projectId, project) => call("policy.update", { scope: "project", projectId, project }),
    updateGlobalPolicy: (global) => call("policy.update", { scope: "global", global }),
    detectGates: (repoPath, hostId) => read("gate.detect", { repoPath, ...(hostId ? { hostId } : {}) }),
  };
}
