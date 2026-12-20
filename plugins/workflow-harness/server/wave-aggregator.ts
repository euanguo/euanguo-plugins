import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { AuditStatus, SessionSummary, WaveLaneSummary } from "../lib/domain-types.ts";
import { WorkflowActionError } from "./action-errors.ts";
import type { ClockPort, HashPort } from "./ports.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";

/** Lightweight read-only wave lineage aggregation and safe `session.rebind`. */

interface ThreadsSdk {
  readonly experimental_listAncestors?: (args: { readonly threadIds: readonly string[] }) => Promise<{
    readonly threads: readonly { readonly threadId: string; readonly ancestorIds: readonly string[] }[];
  }>;
  readonly experimental_listDescendants?: (args: {
    readonly threadIds: readonly string[]; readonly includeArchived?: boolean; readonly includeHidden?: boolean;
  }) => Promise<{
    readonly threads: readonly { readonly threadId: string; readonly descendantIds: readonly string[] }[];
  }>;
  readonly list?: (args: {
    readonly threadIds?: readonly string[]; readonly includeArchived?: boolean; readonly limit: number;
  }) => Promise<readonly { readonly id: string; readonly archivedAt?: number | null }[]>;
  readonly get?: (args: { readonly threadId: string }) => Promise<{
    readonly projectId?: string; readonly deletedAt?: number | null; readonly archivedAt?: number | null;
  } | null | undefined>;
}

function threadsSdk(bb: BbPluginApi): ThreadsSdk {
  try {
    return (bb as unknown as { readonly sdk?: { readonly threads?: ThreadsSdk } }).sdk?.threads ?? {};
  } catch {
    return {};
  }
}

export async function resolveAutoParentSessionId(
  bb: BbPluginApi,
  store: WorkflowSqliteStore,
  threadId: string,
): Promise<string | null> {
  const listAncestors = threadsSdk(bb).experimental_listAncestors;
  if (typeof listAncestors !== "function") return null;
  try {
    const result = await listAncestors({ threadIds: [threadId] });
    const row = result.threads.find((entry) => entry.threadId === threadId);
    for (const ancestorId of row?.ancestorIds ?? []) {
      const active = store.listActiveSessionsByThread(ancestorId);
      if (active.length > 0) return active[0]!.sessionId;
    }
  } catch {
    // Best-effort: absent or failing ancestry lookups simply skip auto-linking.
  }
  return null;
}

function buildLane(store: WorkflowSqliteStore, session: SessionRecord): WaveLaneSummary {
  const findings = store.listFindings(session.sessionId);
  const openBlockingCount = findings.filter((finding) =>
    finding.status === "open" && (finding.severity === "P0" || finding.severity === "P1")).length;
  const ledgers = store.listGateLedgers(session.sessionId);
  const commits = store.listCommits(session.sessionId);
  const rounds = store.listReviewRounds(session.sessionId);
  const worktrees = store.listWorktrees(session.sessionId);
  const latestLedger = ledgers[0];
  const green = ledgers.find((ledger) => ledger.status === "passed");
  const head = commits[0]?.sha ?? session.baseSha;
  let auditStatus: AuditStatus = "verified";
  if (openBlockingCount > 0) auditStatus = "open_blocking_findings";
  else if (latestLedger?.status === "failed") auditStatus = "gate_failed";
  else if (!green) auditStatus = "stale_gate";
  else {
    const verifiedHead = commits.some((commit) => commit.sha === head && commit.gateLedgerId !== null)
      || (green.headSha !== null && green.headSha === head);
    if (session.baseSha && head && head !== session.baseSha && !verifiedHead) auditStatus = "unverified_commit";
  }
  return {
    sessionId: session.sessionId, title: session.title, originThreadId: session.originThreadId,
    repoPath: session.repoPath, waveLabel: session.waveLabel ?? null, status: session.status,
    auditStatus, openBlockingCount,
    runningGates: ledgers.filter((ledger) => ledger.status === "running").length,
    runningReviews: rounds.filter((round) => round.status === "running").length,
    uncleanedWorktrees: worktrees.filter((worktree) => worktree.state !== "cleaned").length,
    updatedAt: session.updatedAt,
  };
}

export async function collectWaveLanes(
  bb: BbPluginApi,
  store: WorkflowSqliteStore,
  session: SessionRecord,
  limit = 24,
): Promise<WaveLaneSummary[]> {
  const candidates = new Map<string, SessionRecord>();
  const addAll = (records: readonly SessionRecord[]): void => {
    for (const record of records) {
      if (record.sessionId !== session.sessionId) candidates.set(record.sessionId, record);
    }
  };
  addAll(store.listChildSessionsByParent(session.sessionId));
  const sdk = threadsSdk(bb);
  if (session.originThreadId && typeof sdk.experimental_listDescendants === "function") {
    try {
      const result = await sdk.experimental_listDescendants({
        threadIds: [session.originThreadId], includeArchived: true, includeHidden: false,
      });
      const row = result.threads.find((entry) => entry.threadId === session.originThreadId);
      if (row && row.descendantIds.length > 0) {
        addAll(store.listSessionsByOriginThreads(row.descendantIds));
      }
    } catch {
      // Best-effort: DB lineage links still populate the wave.
    }
  }
  if (candidates.size === 0) return [];
  let lanes = [...candidates.values()].map((record) => buildLane(store, record));
  const threadIds = [...new Set(lanes.map((lane) => lane.originThreadId)
    .filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (threadIds.length > 0 && typeof sdk.list === "function") {
    try {
      const rows = await sdk.list({ threadIds, includeArchived: true, limit: 200 });
      const archivedIds = new Set<string>();
      for (const row of rows ?? []) {
        if (row.archivedAt !== null && row.archivedAt !== undefined) archivedIds.add(row.id);
      }
      lanes = lanes.filter((lane) => {
        if (!lane.originThreadId || !archivedIds.has(lane.originThreadId)) return true;
        return lane.status === "active" || lane.status === "awaiting_signoff" ||
          lane.openBlockingCount > 0 || lane.uncleanedWorktrees > 0;
      });
    } catch {
      // Best-effort: without thread list status, include every matched session.
    }
  }
  return lanes.sort((left, right) => right.updatedAt - left.updatedAt).slice(0, Math.max(1, limit));
}

export interface WaveRebindDeps {
  readonly bb: BbPluginApi;
  readonly store: WorkflowSqliteStore;
  readonly clock: ClockPort;
  readonly hash: HashPort;
}

export interface WaveRebindInput {
  readonly sessionId: string;
  readonly targetThreadId?: string | undefined;
}

export async function rebindSession(
  deps: WaveRebindDeps,
  input: WaveRebindInput,
  callerThreadId: string | null,
): Promise<{ readonly session: SessionSummary; readonly previousOriginThreadId: string | null; readonly handoffSummary: string }> {
  const session = deps.store.getSession(input.sessionId);
  if (!session) throw new WorkflowActionError("SESSION_NOT_FOUND", `session "${input.sessionId}" does not exist`);
  const resolvedTarget = input.targetThreadId?.trim() || callerThreadId?.trim() || "";
  if (resolvedTarget.length === 0) {
    throw new WorkflowActionError("MISSING_TARGET_THREAD", "pass targetThreadId or call from a bound thread");
  }
  if (deps.store.findAnySeatByThread(resolvedTarget) !== null) {
    throw new WorkflowActionError("REBIND_FORBIDDEN_SEAT", "cannot rebind a session to a managed blind-review seat thread");
  }
  const sdk = threadsSdk(deps.bb);
  if (typeof sdk.get === "function") {
    let thread: { readonly projectId?: string; readonly deletedAt?: number | null; readonly archivedAt?: number | null } | null | undefined;
    try {
      thread = await sdk.get({ threadId: resolvedTarget });
    } catch {
      throw new WorkflowActionError("TARGET_THREAD_INVALID", `thread "${resolvedTarget}" does not exist or cannot be read`);
    }
    if (!thread || typeof thread.projectId !== "string" || thread.projectId.length === 0) {
      throw new WorkflowActionError("TARGET_THREAD_INVALID", `thread "${resolvedTarget}" does not exist`);
    }
    if (thread.deletedAt !== null && thread.deletedAt !== undefined) {
      throw new WorkflowActionError("TARGET_THREAD_INVALID", `thread "${resolvedTarget}" is deleted`);
    }
    if (thread.archivedAt !== null && thread.archivedAt !== undefined) {
      throw new WorkflowActionError("TARGET_THREAD_INVALID", `thread "${resolvedTarget}" is archived`);
    }
    if (thread.projectId !== session.projectId) {
      throw new WorkflowActionError("CROSS_PROJECT_REBIND_FORBIDDEN", `thread "${resolvedTarget}" belongs to a different project`);
    }
  }
  const now = deps.clock.nowMs();
  const previousOriginThreadId = session.originThreadId;
  deps.store.rebindSessionOriginThread(session.sessionId, resolvedTarget, now);
  deps.store.appendEvent({
    sessionId: session.sessionId, eventKey: `session_rebound:${now}:${deps.hash.randomNonce().slice(0, 8)}`,
    eventType: "session_rebound", actor: "agent",
    payload: { previousOriginThreadId, targetThreadId: resolvedTarget }, createdAt: now,
  });
  const updated = deps.store.getSession(session.sessionId) ?? { ...session, originThreadId: resolvedTarget, updatedAt: now };
  const lane = buildLane(deps.store, updated);
  const lanes = await collectWaveLanes(deps.bb, deps.store, updated);
  const uncleaned = deps.store.listWorktrees(updated.sessionId).filter((worktree) => worktree.state !== "cleaned").length;
  const decisions = updated.decisions.slice(-2).map((decision) => `${decision.key}=${decision.value}`).join(" | ");
  const handoffSummary = [
    `rebound ${previousOriginThreadId ?? "-"} -> ${resolvedTarget}`,
    `audit=${lane.auditStatus} open_blocking=${lane.openBlockingCount} uncleaned_worktrees=${uncleaned} wave_lanes=${lanes.length}`,
    ...(decisions ? [`decisions: ${decisions}`] : []),
  ].join("\n");
  const { checkpointSha: _checkpointSha, ...summary } = updated;
  return { session: summary, previousOriginThreadId, handoffSummary };
}
