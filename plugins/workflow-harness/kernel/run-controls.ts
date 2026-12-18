import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import type { RunStatus } from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import { validateGraphAgainstPolicy } from "../lib/policy.ts";
import { loadCooldowns, loadProfile, recordProviderFailureCooldown, registeredProfileIds, selectModel } from "./broker.ts";
import { EngineError } from "./execution.ts";
import { fanoutPayloadOf } from "./fanout-join.ts";
import { finalizeExecution, resolveExecNode } from "./finalize.ts";
import { resolveNodeSkills } from "./executors/agent.ts";
import { failure, pass, type ExecutorOutcome } from "./executors/types.ts";
import { compilePrompt } from "./prompt-compiler.ts";
import { acquireCheckoutLock, releaseCheckoutLock, verifyMutation } from "./mutation-gate.ts";
import type {
  KernelPorts, WorkflowNodeExecutionRecord, WorkflowRunRecord,
} from "./ports.ts";
import { guardArtifactWaive, isBlockingFinding, parseFindingState } from "./reducers/finding-reducer.ts";
import { activeDurationMs, bumpRetryAllowance, findExecution, isOpen, type RunState } from "./state.ts";
export type RejectionCode =
  | "unknown_execution" | "stale_fence" | "stale_nonce" | "not_running"
  | "node_not_submittable" | "not_a_gate" | "no_pending_gate"
  | "ui_only_requires_client" | "unknown_artifact" | "not_a_finding" | "pending_p0_waiver";
export interface SubmitResult {
  readonly accepted: boolean; readonly code: RejectionCode | "accepted";
  readonly nodeExecId: string; readonly status: string | null; readonly error?: string;
}
export function rejectSubmit(code: RejectionCode, nodeExecId: string, status: string | null, error?: string): SubmitResult {
  return error ? { accepted: false, code, nodeExecId, status, error } : { accepted: false, code, nodeExecId, status };
}
export interface RunControlDeps {
  readonly ports: KernelPorts;
  readonly withRunLock: <T>(runId: string, task: () => Promise<T>) => Promise<T>;
  readonly loadState: (runId: string) => Promise<RunState>;
  readonly finishRun: (state: RunState, status: RunStatus) => Promise<WorkflowRunRecord>;
  readonly emit: (runId: string, eventKey: string, eventType: string, payload?: unknown, nodeExecId?: string | null) => Promise<unknown>;
  readonly submitExecution: (runId: string, execId: string, output: unknown) => Promise<SubmitResult>;
  readonly stepRunLocked: (runId: string) => Promise<{ readonly status: RunStatus }>;
}
export async function approveGraphControl(deps: RunControlDeps, input: {
  readonly runId: string; readonly graphHash: string;
  readonly editedGraph?: WorkflowGraph | undefined; readonly callerVerifiedUi: boolean;
}): Promise<{ readonly status: RunStatus }> {
  return deps.withRunLock(input.runId, async () => {
    if (!input.callerVerifiedUi) throw new EngineError("ui_only_requires_client");
    const state = await deps.loadState(input.runId);
    let graph = state.run.graph;
    let graphHash = input.graphHash;
    let graphVersion = state.run.graphVersion;
    if (input.editedGraph !== undefined) {
      const validation = validateGraphAgainstPolicy(input.editedGraph, state.run.policy);
      if (!validation.ok) throw new EngineError("graph_policy_violation", undefined, validation.violations);
      graph = input.editedGraph;
      graphHash = deps.ports.hash.sha256Hex(canonicalJsonStringify(graph));
      graphVersion = state.run.graphVersion + 1;
      if (input.graphHash !== state.run.graphHash && input.graphHash !== graphHash) {
        throw new EngineError("graph_hash_mismatch", "approve the exact frozen graph hash");
      }
    } else if (state.run.graphHash !== input.graphHash) {
      throw new EngineError("graph_hash_mismatch", "approve the exact frozen graph hash");
    }
    const now = deps.ports.clock.nowMs();
    const next: WorkflowRunRecord = {
      ...state.run, status: "queued", graph, graphHash, graphVersion,
      approvedGraphHash: graphHash, updatedAt: now };
    await deps.ports.store.putRun(next);
    await deps.emit(input.runId, `run:${input.runId}:approved:${graphHash.slice(0, 12)}`, "graph_approved",
      { graphHash, graphVersion, edited: input.editedGraph !== undefined });
    return { status: next.status };
  });
}
export async function resolveGateControl(deps: RunControlDeps, input: {
  readonly runId: string; readonly nodeId: string; readonly visitIndex?: number;
  readonly decision: "approve" | "reject" | "answer";
  readonly answers?: Readonly<Record<string, unknown>>; readonly note?: string; readonly callerVerifiedUi: boolean;
}): Promise<SubmitResult> {
  return deps.withRunLock(input.runId, async () => {
    const state = await deps.loadState(input.runId);
    if (state.run.status !== "running" && state.run.status !== "awaiting_human") {
      return rejectSubmit("not_running", "", state.run.status);
    }
    const node = state.index.nodeMap.get(input.nodeId);
    if (!node || (node.kind !== "human_gate" && node.kind !== "router")) return rejectSubmit("not_a_gate", "", null);
    const pending = state.executions
      .filter((record) => record.nodeId === node.id && record.status === "awaiting_human" &&
        (input.visitIndex === undefined || record.visitIndex === input.visitIndex))
      .sort((left, right) => right.fence - left.fence)[0];
    if (!pending) return rejectSubmit("no_pending_gate", "", null);
    if (node.kind === "human_gate" && state.run.policy.uiOnlyGateKinds.includes(node.gateKind) &&
      node.policy === "ui_only" && !input.callerVerifiedUi) {
      await deps.emit(input.runId, `gate:${pending.id}:rejected_not_client`, "gate_rejected_not_client",
        { gateKind: node.gateKind }, pending.id);
      return rejectSubmit("ui_only_requires_client", pending.id, pending.status);
    }
    let outcome: ExecutorOutcome = input.decision === "reject"
      ? failure("gate_rejected")
      : pass({ decision: input.decision, answers: input.answers ?? {}, note: input.note ?? null });
    if (node.kind === "router") {
      const exit = node.routes.find((route) => route.isLoopBack !== true);
      const routeTo = exit?.to ?? node.defaultTo;
      outcome = input.decision === "reject"
        ? failure("router_escalation_rejected")
        : pass({ escalated: true, route: routeTo }, { routeTo });
    }
    const row = await finalizeExecution(deps.ports, state, pending, outcome);
    const after = await deps.loadState(input.runId);
    if (after.run.status === "awaiting_human" &&
      !after.executions.some((record) => record.status === "awaiting_human" && record.parentExecId === null)) {
      const now = deps.ports.clock.nowMs();
      await deps.ports.store.putRun({ ...after.run, status: "running", activeSince: now, updatedAt: now });
    }
    return { accepted: row.status === "passed", code: "accepted", nodeExecId: row.id, status: row.status, ...(row.error ? { error: row.error } : {}) };
  });
}
export async function waiveArtifactControl(deps: RunControlDeps, input: {
  readonly runId: string; readonly artifactId: string;
  readonly callerVerifiedUi: boolean; readonly reason: string;
}): Promise<SubmitResult> {
  return deps.withRunLock(input.runId, async () => {
    const state = await deps.loadState(input.runId);
    const artifact = state.artifacts.find((record) => record.id === input.artifactId);
    if (!artifact) return rejectSubmit("unknown_artifact", "", null);
    const finding = parseFindingState(artifact.payload);
    const decision = guardArtifactWaive({ finding, policy: state.run.policy, callerVerifiedUi: input.callerVerifiedUi });
    if (!decision.allowed) {
      await deps.emit(input.runId, `artifact:${artifact.id}:${decision.code}`, decision.code,
        { reason: input.reason, message: decision.message }, artifact.nodeExecId);
      return rejectSubmit(decision.code === "not_a_finding" ? "not_a_finding" : "pending_p0_waiver",
        artifact.nodeExecId ?? "", artifact.status);
    }
    const now = deps.ports.clock.nowMs();
    const updatedFinding = finding ? { ...finding, status: "waived" as const, updatedAt: now } : null;
    await deps.ports.store.putArtifact({
      ...artifact, status: "waived", payload: updatedFinding ?? artifact.payload, updatedAt: now,
    });
    const remaining = state.artifacts.filter((entry) => entry.kind === "finding")
      .map((entry) => entry.id === artifact.id ? updatedFinding : parseFindingState(entry.payload))
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    if (state.run.status === "blocked" && !remaining.some(isBlockingFinding)) {
      await deps.ports.store.putRun({ ...state.run, status: "running", activeSince: now, updatedAt: now });
      await deps.emit(input.runId, `run:${input.runId}:resumed:waive:${now}`, "run_resumed",
        { reason: "last_blocking_finding_waived" });
    }
    await deps.emit(input.runId, `artifact:${artifact.id}:waived`, "artifact_waived",
      { reason: input.reason, severity: finding?.severity ?? null }, artifact.nodeExecId);
    return { accepted: true, code: "accepted", nodeExecId: artifact.nodeExecId ?? "", status: "waived" };
  });
}
export async function pauseRunControl(deps: RunControlDeps, input: {
  readonly runId: string; readonly reason?: string;
}): Promise<{ readonly status: RunStatus }> {
  return deps.withRunLock(input.runId, async () => {
    const state = await deps.loadState(input.runId);
    if (state.run.status !== "running") return { status: state.run.status };
    const now = deps.ports.clock.nowMs();
    const next: WorkflowRunRecord = {
      ...state.run, status: "paused", activeSince: null,
      activeDurationMs: activeDurationMs(state.run, now), updatedAt: now };
    await deps.ports.store.putRun(next);
    await deps.emit(input.runId, `run:${input.runId}:paused:${state.run.activeDurationMs}`,
      "run_paused", { reason: input.reason ?? null });
    return { status: next.status };
  });
}
export async function resumeRunControl(deps: RunControlDeps, runId: string): Promise<{ readonly status: RunStatus }> {
  return deps.withRunLock(runId, async () => {
    const state = await deps.loadState(runId);
    if (state.run.status !== "paused" && state.run.status !== "blocked") return { status: state.run.status };
    const now = deps.ports.clock.nowMs();
    await deps.ports.store.putRun({ ...state.run, status: "running", activeSince: now, updatedAt: now });
    await deps.emit(runId, `run:${runId}:resumed:${now}`, "run_resumed", {});
    return { status: (await deps.stepRunLocked(runId)).status };
  });
}
export async function cancelRunControl(deps: RunControlDeps, input: {
  readonly runId: string; readonly reason?: string;
}): Promise<{ readonly status: RunStatus }> {
  return deps.withRunLock(input.runId, async () => {
    const state = await deps.loadState(input.runId);
    const now = deps.ports.clock.nowMs();
    for (const record of state.executions) {
      if (!isOpen(record)) continue;
      if (record.threadId) await deps.ports.threads.stop(record.threadId);
      await deps.ports.store.putNodeExecution({ ...record, status: "cancelled", finishedAt: now });
    }
    await releaseCheckoutLock(deps.ports, state.run);
    const next = await deps.finishRun(state, "cancelled");
    await deps.emit(input.runId, `run:${input.runId}:cancel_reason`, "run_cancel_reason",
      { reason: input.reason ?? null });
    return { status: next.status };
  });
}
export async function retryNodeControl(deps: RunControlDeps, input: {
  readonly runId: string; readonly nodeId: string; readonly visitIndex?: number; readonly reason?: string;
}): Promise<{ readonly accepted: boolean; readonly nodeExecId: string | null }> {
  return deps.withRunLock(input.runId, async () => {
    const state = await deps.loadState(input.runId);
    const failed = state.executions
      .filter((record) => record.nodeId === input.nodeId && record.status === "failed" &&
        record.parentExecId === null &&
        (input.visitIndex === undefined || record.visitIndex === input.visitIndex))
      .sort((left, right) => right.visitIndex - left.visitIndex || right.attempt - left.attempt)[0];
    if (!failed) return { accepted: false, nodeExecId: null };
    await bumpRetryAllowance(deps.ports, input.runId, input.nodeId, failed.visitIndex);
    if (state.run.status === "blocked" || state.run.status === "failed") {
      const now = deps.ports.clock.nowMs();
      await deps.ports.store.putRun({ ...state.run, status: "running", activeSince: now, updatedAt: now });
    }
    await deps.emit(input.runId, `retry:${failed.id}:${failed.visitIndex}:${failed.attempt}`,
      "node_retry_requested", { reason: input.reason ?? null }, failed.id);
    return { accepted: true, nodeExecId: failed.id };
  });
}
export async function rollbackRunControl(deps: RunControlDeps, input: {
  readonly runId: string; readonly targetSha?: string;
}): Promise<{ readonly status: RunStatus; readonly headSha: string | null }> {
  return deps.withRunLock(input.runId, async () => {
    const state = await deps.loadState(input.runId);
    const target = input.targetSha ?? state.run.activeCheckpointSha ?? state.run.baseSha;
    if (!target) throw new EngineError("no_checkpoint", "run has no checkpoint to roll back to");
    const token = deps.ports.hash.randomNonce();
    if (!(await acquireCheckoutLock(deps.ports, state.run, token))) throw new EngineError("checkout_locked");
    try {
      const decision = await verifyMutation(deps.ports, {
        run: state.run, graph: state.graph, kind: "rollback", nodeId: state.graph.entryNodeId,
        allowedScope: [], justifications: [], base: "run_base", checkoutLockToken: token,
      });
      if (!decision.allowed) throw new EngineError(`mutation_blocked: ${decision.code}`, decision.message);
      const rolled = await deps.ports.host.rollbackCheckpoint({
        repoPath: state.run.environmentPath, sha: target,
      });
      const now = deps.ports.clock.nowMs();
      for (const record of state.executions) {
        if (!isOpen(record)) continue;
        if (record.threadId) await deps.ports.threads.stop(record.threadId).catch(() => undefined);
        await deps.ports.store.putNodeExecution({ ...record, status: "cancelled", finishedAt: now });
      }
      await releaseCheckoutLock(deps.ports, state.run);
      const next = await deps.finishRun(state, "rolled_back");
      return { status: next.status, headSha: rolled.headSha };
    } catch (error) {
      await releaseCheckoutLock(deps.ports, state.run);
      throw error;
    }
  });
}
export async function onThreadSettledControl(deps: RunControlDeps, input: {
  readonly threadId: string; readonly output: unknown; readonly nonce?: string;
}): Promise<SubmitResult | null> {
  const runs = await deps.ports.store.listRuns();
  let located: { runId: string; execId: string } | null = null;
  for (const run of runs) {
    if (!["running", "awaiting_human", "paused"].includes(run.status)) continue;
    const records = await deps.ports.store.listNodeExecutions(run.id);
    const match = records.find((record) => record.threadId === input.threadId && record.status === "running");
    if (match) { located = { runId: run.id, execId: match.id }; break; }
  }
  if (!located) return null;
  const target = located;
  return deps.withRunLock(target.runId, async () => {
    const state = await deps.loadState(target.runId);
    const fresh = findExecution(state, target.execId);
    const resolved = fresh ? resolveExecNode(state, fresh) : null;
    if (!fresh || !resolved || fresh.status !== "running") {
      return rejectSubmit("not_running", target.execId, fresh?.status ?? null);
    }
    if (resolved.node.kind === "human_gate") {
      if (resolved.node.policy === "ui_only") return rejectSubmit("ui_only_requires_client", fresh.id, fresh.status);
      const row = await finalizeExecution(deps.ports, state, fresh, pass({ via: "thread", answers: input.output }));
      return { accepted: true, code: "accepted", nodeExecId: row.id, status: row.status };
    }
    if (resolved.node.kind !== "agent" && !(resolved.node.kind === "fanout" && fresh.parentExecId !== null)) {
      return rejectSubmit("node_not_submittable", fresh.id, fresh.status);
    }
    if (fresh.spawnNonce !== null && input.nonce !== fresh.spawnNonce) {
      await deps.emit(target.runId, `submit:${fresh.id}:${String(input.nonce)}:stale_nonce`,
        "stale_submission", { reason: "nonce_mismatch" }, fresh.id);
      return rejectSubmit("stale_nonce", fresh.id, fresh.status);
    }
    return deps.submitExecution(target.runId, fresh.id, input.output);
  });
}
/**
 * Step one failed thread down the profile cascade (#P0-3).
 *
 * A single agent gets an automatic retry allowance so `driveRun` re-dispatches
 * the next healthy model; a fan-out seat gets a replacement child row while the
 * failed row stays behind as `stale` audit history, so the join still sees one
 * live seat per item. Returns true when a fallback was staged.
 */
async function cascadeThreadFailure(
  deps: RunControlDeps, state: RunState, failed: WorkflowNodeExecutionRecord, error: string,
): Promise<boolean> {
  const parent = failed.parentExecId === null ? null
    : state.executions.find((record) => record.id === failed.parentExecId) ?? null;
  const node = state.index.nodeMap.get(parent?.nodeId ?? failed.nodeId);
  const agentSeat = failed.parentExecId === null && node?.kind === "agent";
  const seatProfile = agentSeat && node.kind === "agent" ? node.profile
    : node?.kind === "fanout" && failed.parentExecId !== null ? node.child.profile : null;
  if (!node || seatProfile === null) return false;
  const profile = await loadProfile(deps.ports, seatProfile);
  if (!profile) return false;
  const siblings = state.executions.filter((record) => agentSeat
    ? record.parentExecId === null && record.nodeId === failed.nodeId &&
      record.visitIndex === failed.visitIndex && record.status === "failed"
    : record.parentExecId === failed.parentExecId && record.itemKey === failed.itemKey && record.id !== failed.id);
  if (siblings.length >= profile.modelCascade.length - 1) return false;
  const from = `${failed.providerId ?? "?"}/${failed.model ?? "?"}`;
  const eventKey = `cascade:${failed.id}:${failed.attempt}`;
  const pickNext = async () => {
    for (let step = 0; step < profile.modelCascade.length; step += 1) {
      const next = selectModel({ profile, usedVendors: [], usedQuotaPools: [], excludedVendors: [],
        cooldowns: await loadCooldowns(deps.ports), nowMs: deps.ports.clock.nowMs() });
      if (!next.ok) return null;
      const resolved = deps.ports.threads.resolveCandidate === undefined ? next.candidate
        : await deps.ports.threads.resolveCandidate(next.candidate, state.run.hostId);
      if (resolved !== null) return { next, resolved };
      await recordProviderFailureCooldown(deps.ports,
        { providerId: next.candidate.providerId, model: next.candidate.model, quotaPoolKey: next.quotaPoolKey },
        `model_unavailable_on_host: ${next.candidate.providerId}/${next.candidate.model}`);
    }
    return null;
  };
  if (agentSeat) {
    const picked = await pickNext();
    if (!picked) return false;
    await bumpRetryAllowance(deps.ports, state.run.id, failed.nodeId, failed.visitIndex);
    await deps.emit(state.run.id, eventKey, "node_cascade_fallback",
      { nodeId: failed.nodeId, visitIndex: failed.visitIndex, from, to: `${picked.resolved.providerId}/${picked.resolved.model}`, error }, failed.id);
    return true;
  }
  if (node.kind !== "fanout" || parent === null) return false;
  const plan = fanoutPayloadOf(state, parent.id)?.plans.find((entry) => entry.itemKey === failed.itemKey);
  const skills = await resolveNodeSkills(deps.ports, state, node.child.skills);
  if (!plan || skills.length !== node.child.skills.length) return false;
  const workspacePath = failed.workspacePath ?? state.run.environmentPath;
  const replacementId = `${failed.parentExecId}:${failed.itemKey}:fb${siblings.length + 1}`;
  const prompt = await compilePrompt({
    ports: deps.ports, state, label: `${node.child.label} · ${failed.itemKey}`,
    instructions: `${node.child.instructions}\n\n# Item\n${JSON.stringify(plan.entry)}`,
    inputs: node.child.inputs, skills,
    workspace: { mode: node.workspaceMode, path: workspacePath, allowedScope: [...failed.allowedScope], branch: null },
    nodeExecId: replacementId, visitIndex: failed.visitIndex, attempt: failed.attempt,
    fence: failed.fence, itemKey: failed.itemKey,
    commitReducer: node.commitReducer, outputSchema: node.child.outputSchema,
    availableProfiles: await registeredProfileIds(deps.ports) });
  for (let step = 0; step < profile.modelCascade.length; step += 1) {
    const picked = await pickNext();
    if (!picked) return false;
    const { next, resolved } = picked;
    const nonce = deps.ports.hash.randomNonce();
    try {
      const handle = await deps.ports.threads.spawn({
        runId: state.run.id, nodeExecId: replacementId,
        title: `${state.run.title} · ${node.label} · ${failed.itemKey}`,
        prompt: prompt.prompt, providerId: resolved.providerId, model: resolved.model,
        reasoningLevel: resolved.reasoningLevel, skills, nonce,
        parentThreadId: state.run.originThreadId, projectId: state.run.projectId,
        environmentId: state.run.environmentId, hostId: state.run.hostId,
        workspaceMode: node.workspaceMode, workspacePath,
        visitIndex: failed.visitIndex, attempt: failed.attempt });
      const now = deps.ports.clock.nowMs();
      // Stale first: the live-seat uniqueness only counts non-stale rows, so the
      // replacement can take the seat. The failed row keeps its error for audit.
      await deps.ports.store.putNodeExecution({ ...failed, status: "stale" });
      await deps.ports.store.insertNodeExecution({
        ...failed, id: replacementId, status: "running", threadId: handle.threadId, spawnNonce: nonce,
        providerId: resolved.providerId, model: resolved.model, vendorFamily: next.vendorFamily,
        quotaPoolKey: next.quotaPoolKey, output: null, error: null, startedAt: now, finishedAt: null });
      await deps.emit(state.run.id, eventKey, "fanout_seat_cascade_fallback",
        { nodeId: node.id, itemKey: failed.itemKey, replacementId, from, to: `${resolved.providerId}/${resolved.model}`, error }, failed.id);
      return true;
    } catch (spawnError) {
      await recordProviderFailureCooldown(deps.ports,
        { providerId: resolved.providerId, model: resolved.model, quotaPoolKey: next.quotaPoolKey },
        `thread_spawn_failed: ${String(spawnError)}`);
    }
  }
  return false;
}
export async function failExecutionByThreadControl(deps: RunControlDeps, input: {
  readonly threadId: string; readonly error?: string; readonly runId?: string;
}): Promise<{ readonly runId: string; readonly nodeExecId: string; readonly accepted: boolean } | null> {
  const runs = await deps.ports.store.listRuns();
  let located: { runId: string; execId: string } | null = null;
  for (const run of runs) {
    if (input.runId !== undefined && run.id !== input.runId) continue;
    if (!["running", "awaiting_human", "paused", "blocked"].includes(run.status)) continue;
    const records = await deps.ports.store.listNodeExecutions(run.id);
    const match = records.find((record) => record.threadId === input.threadId && record.status === "running");
    if (match) { located = { runId: run.id, execId: match.id }; break; }
  }
  if (!located) return null;
  const target = located;
  return deps.withRunLock(target.runId, async () => {
    const state = await deps.loadState(target.runId);
    const fresh = findExecution(state, target.execId);
    if (fresh?.status !== "running") return null;
    const now = deps.ports.clock.nowMs();
    const error = input.error ?? "thread_failed";
    const settled = { ...fresh, status: "failed" as const, error, finishedAt: now };
    await deps.ports.store.putNodeExecution(settled);
    await recordProviderFailureCooldown(deps.ports, settled, error);
    await deps.emit(target.runId, `thread_failed:${fresh.id}:${now}`, "thread_failed",
      { threadId: input.threadId, error }, fresh.id);
    await cascadeThreadFailure(deps, state, settled, error);
    return { runId: target.runId, nodeExecId: fresh.id, accepted: true };
  });
}
