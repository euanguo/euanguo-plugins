import type { AgentNodeSpec, HeterogeneityPolicy } from "../../lib/graph-ir.ts";
import {
  ReviewVerdictOutputSchema, SliceReplanSchema, WavePlanSchema, diffTreeFingerprints,
  type ModelCandidate, type TreeFingerprint,
} from "../../lib/domain-types.ts";
import { inferVendorFamily, loadCooldowns, loadProfile, recordProviderFailureCooldown, registeredProfileIds, selectModel, type ModelSelectionSuccess } from "../broker.ts";
import { compilePrompt } from "../prompt-compiler.ts";
import {
  parseFindingState, reduceReviewVerdict, type FindingState,
} from "../reducers/finding-reducer.ts";
import {
  compileSliceReplanPatch, compileWavePlanPatch, GraphPatchError, type GraphPatch,
} from "../reducers/wave-plan-compiler.ts";
import type {
  KernelPorts, ThreadHandle, WorkflowArtifactRecord, WorkflowNodeExecutionRecord, WorkflowWorktreeRecord,
} from "../ports.ts";
import { latestExecution, type RunState } from "../state.ts";
import { artifactFor, failure, parseJsonOutput, pass, type ExecutorContext, type ExecutorOutcome } from "./types.ts";
/**
 * The agent executor: one model worker inside a host-verified workspace.
 *
 * The kernel never believes a worker's claim about its own workspace. It
 * fingerprints a read-only tree before and after, freezes per-file hashes for
 * `scoped_inplace`, and applies the commit reducer in host code. Thread reuse
 * is guarded four ways and falls back to a cold spawn rather than reusing a
 * thread that drifted.
 */
export type SeatSelectionResult =
  | { readonly ok: true; readonly value: ModelSelectionSuccess }
  | { readonly ok: false; readonly error: string };
function vendorOfSeat(state: RunState, nodeId: string): string | null {
  return latestExecution(state, nodeId)?.vendorFamily ?? null;
}
/** Shared with the fan-out executor so seats and single agents agree. */
export async function selectSeat(input: {
  readonly ports: KernelPorts; readonly state: RunState; readonly profileId: string;
  readonly heterogeneity?: HeterogeneityPolicy | undefined;
  readonly usedVendors: readonly string[]; readonly usedQuotaPools: readonly string[];
  readonly excludeVendorOf: readonly string[];
}): Promise<SeatSelectionResult> {
  const profile = await loadProfile(input.ports, input.profileId);
  if (!profile) return { ok: false, error: `profile_missing: ${input.profileId}` };
  const excludedVendors = input.excludeVendorOf
    .map((nodeId) => vendorOfSeat(input.state, nodeId))
    .filter((vendor): vendor is string => vendor !== null);
  const selection = selectModel({
    profile, heterogeneity: input.heterogeneity, usedVendors: input.usedVendors,
    usedQuotaPools: input.usedQuotaPools, excludedVendors,
    cooldowns: await loadCooldowns(input.ports), nowMs: input.ports.clock.nowMs(),
  });
  if (!selection.ok) {
    return { ok: false, error: `heterogeneity_exhausted: ${selection.reasons.join("; ")}` };
  }
  return { ok: true, value: selection };
}
export type SpawnAttempt =
  | { readonly ok: true; readonly value: ModelSelectionSuccess; readonly candidate: ModelCandidate }
  | { readonly ok: false; readonly error: string };
/**
 * Select → resolve on the live host → spawn, stepping down the profile cascade.
 *
 * A stale builtin model id, an unavailable provider, or a spawn that throws in
 * `thread.start` must try the next healthy candidate instead of failing the
 * node (#P0-3). Shared by the single-agent and fan-out executors so both seats
 * obey one rule; `first` seeds the candidate the caller already picked for
 * heterogeneity.
 */
export async function spawnWithCascade(input: {
  readonly ports: KernelPorts; readonly profileId: string;
  /** The host the run targets; resolution is per host, not global. */
  readonly hostId?: string | undefined;
  readonly first?: SeatSelectionResult | undefined;
  readonly select: () => Promise<SeatSelectionResult>;
  readonly spawn: (seat: ModelSelectionSuccess, candidate: ModelCandidate) => Promise<ThreadHandle>;
}): Promise<SpawnAttempt> {
  const profile = await loadProfile(input.ports, input.profileId);
  const attempts = Math.max(1, profile?.modelCascade.length ?? 1);
  let pending = input.first;
  let last = "no_healthy_candidate";
  for (let index = 0; index < attempts; index += 1) {
    const selected = pending ?? (await input.select());
    pending = undefined;
    if (!selected.ok) return { ok: false, error: selected.error };
    const seat = selected.value;
    const resolved = input.ports.threads.resolveCandidate === undefined
      ? seat.candidate
      : await input.ports.threads.resolveCandidate(seat.candidate, input.hostId);
    if (resolved === null) {
      last = `model_unavailable_on_host: ${seat.candidate.providerId}/${seat.candidate.model}`;
      await recordProviderFailureCooldown(input.ports,
        { providerId: seat.candidate.providerId, model: seat.candidate.model, quotaPoolKey: seat.quotaPoolKey }, last);
      continue;
    }
    const value = resolved === seat.candidate ? seat : { ...seat, candidate: resolved };
    try {
      await input.spawn(value, resolved);
      return { ok: true, value, candidate: resolved };
    } catch (error) {
      last = `thread_spawn_failed: ${error instanceof Error ? error.message : String(error)}`;
      await recordProviderFailureCooldown(input.ports,
        { providerId: resolved.providerId, model: resolved.model, quotaPoolKey: seat.quotaPoolKey }, last);
    }
  }
  return { ok: false, error: last };
}
/**
 * Reuse the last passing visit's thread when model, count, delta, and liveness
 * all agree; otherwise the caller cold-spawns. Shared by the agent and fan-out
 * executors so the four guards can never diverge.
 */
export async function reuseLastThread(input: {
  readonly ports: KernelPorts; readonly previous: WorkflowNodeExecutionRecord | undefined;
  readonly reuse: { readonly mode: string; readonly maxReuses: number; readonly maxDeltaBytes?: number | undefined } | undefined;
  readonly candidate: ModelCandidate; readonly prompt: string;
}): Promise<{ readonly threadId: string; readonly reuseCount: number } | null> {
  const { previous, reuse, candidate } = input;
  if (reuse?.mode !== "reuse_last_visit" || !previous?.threadId) return null;
  if (previous.model !== candidate.model || previous.providerId !== candidate.providerId) return null;
  if (previous.reuseCount >= reuse.maxReuses) return null;
  if (reuse.maxDeltaBytes !== undefined && input.prompt.length > reuse.maxDeltaBytes) return null;
  if ((await input.ports.threads.get(previous.threadId)).status === "missing") return null;
  await input.ports.threads.send(previous.threadId, input.prompt);
  return { threadId: previous.threadId, reuseCount: previous.reuseCount + 1 };
}
export interface CreatedWorktree {
  readonly record: WorkflowWorktreeRecord; readonly path: string;
  readonly headSha: string; readonly branch: string;
}
/**
 * Register the worktree *before* asking git to create it.
 *
 * A crash between these two calls leaves a `creating` row that
 * `reconcileOnStartup()` can clean up; the reverse order would leak an untracked
 * worktree and its branch forever.
 */
export async function createRegisteredWorktree(input: {
  readonly ports: KernelPorts; readonly state: RunState; readonly execId: string;
  readonly nodeId: string; readonly itemKey: string | null;
  readonly branchItemKey?: string;
  readonly branch: string; readonly seedMode: "head" | "working_tree_snapshot";
}): Promise<CreatedWorktree> {
  const run = input.state.run;
  const now = input.ports.clock.nowMs();
  const record: WorkflowWorktreeRecord = {
    id: `wt_${input.execId}`, runId: run.id, nodeExecId: input.execId, itemKey: input.itemKey,
    path: `${run.environmentPath}/.bb/worktrees/${input.branch}`, branch: input.branch,
    state: "creating", headSha: null, createdAt: now, updatedAt: now };
  await input.ports.store.putWorktree(record);
  const created = await input.ports.host.createWorktree({
    repoPath: run.environmentPath, runId: run.id, nodeExecId: input.execId,
    itemKey: input.branchItemKey ?? input.itemKey ?? input.nodeId, branch: input.branch,
    baseRef: run.activeCheckpointSha ?? run.baseBranch, seedMode: input.seedMode,
  });
  const active: WorkflowWorktreeRecord = {
    ...record, path: created.worktreePath, branch: created.branch, state: "active",
    headSha: created.headSha, updatedAt: input.ports.clock.nowMs() };
  await input.ports.store.putWorktree(active);
  return { record: active, path: created.worktreePath, headSha: created.headSha, branch: created.branch };
}
function sanitizeWorktreeSegment(raw: string, hash: KernelPorts["hash"]): string {
  const trimmed = raw.trim();
  if (trimmed.length > 0 && trimmed.length <= 64 && /^[A-Za-z0-9._-]+$/u.test(trimmed) &&
    trimmed !== "." && trimmed !== ".." && !trimmed.endsWith(".lock")) {
    return trimmed;
  }
  const cleaned = trimmed.replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/-+/gu, "-")
    .replace(/^[.-]+|[.-]+$/gu, "").slice(0, 40);
  const base = cleaned.length > 0 ? cleaned : "item";
  return `${base}-${hash.sha256Hex(trimmed).slice(0, 8)}`;
}
export function worktreeBranchItemKey(itemKey: string, visitIndex: number): string {
  return `${itemKey}-v${visitIndex}`;
}
export function worktreeBranchName(
  runId: string, itemKey: string, hash: KernelPorts["hash"], visitIndex = 0,
): string {
  return `wh/${sanitizeWorktreeSegment(runId, hash)}/${sanitizeWorktreeSegment(worktreeBranchItemKey(itemKey, visitIndex), hash)}`;
}
export async function resolveNodeSkills(ports: KernelPorts, state: RunState, names: readonly string[]) {
  if (names.length === 0) return [];
  return ports.skills.resolveSkills({
    projectId: state.run.projectId, environmentId: state.run.environmentId, names,
  });
}
export async function executeAgent(ctx: ExecutorContext): Promise<ExecutorOutcome> {
  const node = ctx.node as AgentNodeSpec;
  const run = ctx.state.run;
  const seat = await selectSeat({
    ports: ctx.ports, state: ctx.state, profileId: node.profile,
    heterogeneity: node.heterogeneity, usedVendors: [], usedQuotaPools: [],
    excludeVendorOf: node.heterogeneity?.excludeVendorOf ?? [],
  });
  if (!seat.ok) return failure(seat.error);
  if (seat.value.degraded) {
    await ctx.emit(`agent:${ctx.exec.id}:non_heterogeneous_degraded`, "non_heterogeneous_degraded", {
      nodeId: node.id, providerId: seat.value.candidate.providerId, model: seat.value.candidate.model,
    });
  }
  const skills = await resolveNodeSkills(ctx.ports, ctx.state, node.skills);
  if (skills.length !== node.skills.length) {
    return failure(`skill_unresolved: wanted ${node.skills.join(", ")} but resolved ${skills.map((skill) => skill.name).join(", ") || "none"}`);
  }
  let workspacePath = run.environmentPath;
  let branch: string | null = null;
  let beforeFingerprint: TreeFingerprint | null = null;
  if (node.workspaceMode === "repo_tree_readonly") {
    beforeFingerprint = await ctx.ports.host.captureWorkspaceFingerprint({
      repoPath: run.environmentPath, workspaceMode: node.workspaceMode, scopes: node.allowedScope ?? [],
    });
  } else if (node.workspaceMode === "worktree") {
    const itemKey = ctx.exec.itemKey ?? node.id;
    const branchItemKey = worktreeBranchItemKey(itemKey, ctx.visitIndex);
    const created = await createRegisteredWorktree({
      ports: ctx.ports, state: ctx.state, execId: ctx.exec.id, nodeId: node.id,
      itemKey: ctx.exec.itemKey, branchItemKey,
      branch: worktreeBranchName(run.id, itemKey, ctx.ports.hash, ctx.visitIndex),
      seedMode: "head",
    });
    workspacePath = created.path;
    branch = created.branch;
  }
  const prompt = await compilePrompt({
    ports: ctx.ports, state: ctx.state, label: node.label, instructions: node.instructions,
    inputs: node.inputs, skills,
    workspace: { mode: node.workspaceMode, path: workspacePath, allowedScope: node.allowedScope ?? [], branch },
    nodeExecId: ctx.exec.id, visitIndex: ctx.visitIndex, attempt: ctx.exec.attempt,
    fence: ctx.fence, itemKey: ctx.exec.itemKey,
    commitReducer: node.commitReducer, outputSchema: node.outputSchema,
    availableProfiles: await registeredProfileIds(ctx.ports),
  });
  const reuse = node.threadReuse;
  const previous = ctx.state.executions
    .filter((record) => record.nodeId === node.id && record.status === "passed")
    .sort((left, right) => right.visitIndex - left.visitIndex)[0];
  let threadId: string | null = null;
  let reuseCount = 0;
  const nonce = ctx.ports.hash.randomNonce();
  const spawned = await spawnWithCascade({
    ports: ctx.ports, profileId: node.profile, first: seat, hostId: run.hostId,
    select: () => selectSeat({
      ports: ctx.ports, state: ctx.state, profileId: node.profile,
      heterogeneity: node.heterogeneity, usedVendors: [], usedQuotaPools: [],
      excludeVendorOf: node.heterogeneity?.excludeVendorOf ?? [],
    }),
    spawn: async (selected, candidate) => {
      const reused = await reuseLastThread({
        ports: ctx.ports, previous, reuse, candidate, prompt: prompt.prompt });
      if (reused !== null) {
        threadId = reused.threadId;
        reuseCount = reused.reuseCount;
        return { threadId: reused.threadId, providerId: selected.candidate.providerId, model: selected.candidate.model };
      }
      const handle = await ctx.ports.threads.spawn({
        runId: run.id, nodeExecId: ctx.exec.id, title: `${run.title} · ${node.label}`,
        prompt: prompt.prompt, providerId: candidate.providerId, model: candidate.model,
        reasoningLevel: candidate.reasoningLevel, skills, nonce, parentThreadId: run.originThreadId,
        projectId: run.projectId, environmentId: run.environmentId, hostId: run.hostId,
        workspaceMode: node.workspaceMode, workspacePath, visitIndex: ctx.visitIndex, attempt: ctx.exec.attempt,
      });
      threadId = handle.threadId;
      return handle;
    },
  });
  if (!spawned.ok) return failure(spawned.error);
  const { candidate, vendorFamily, quotaPoolKey } = spawned.value;
  await ctx.ports.store.putNodeExecution({
    ...ctx.exec, threadId, spawnNonce: nonce, providerId: candidate.providerId,
    model: candidate.model, vendorFamily: vendorFamily || inferVendorFamily(candidate.providerId, candidate.model),
    quotaPoolKey, workspacePath, beforeFingerprint, reuseCount });
  return { status: "deferred", output: { threadId, visitIndex: ctx.visitIndex, attempt: ctx.exec.attempt } };
}
/** Pixel-free patch for the attempt row; readonly fields stay immutable. */
export interface NodeRecordPatch {
  afterFingerprint?: TreeFingerprint | null;
  postSubmitHashes?: Readonly<Record<string, string>> | null;
  snapshotSha?: string | null;
}
export interface AgentSubmission {
  readonly outcome: ExecutorOutcome; readonly artifacts: readonly WorkflowArtifactRecord[];
  readonly patch?: GraphPatch; readonly recordPatch: NodeRecordPatch;
}
function findingLedger(state: RunState): FindingState[] {
  return state.artifacts
    .filter((artifact) => artifact.kind === "finding")
    .map((artifact) => parseFindingState(artifact.payload))
    .filter((finding): finding is FindingState => finding !== null);
}
function reviewVerdictSubmission(input: {
  ports: KernelPorts; state: RunState; node: AgentNodeSpec; exec: WorkflowNodeExecutionRecord;
  output: unknown; recordPatch: NodeRecordPatch;
}): AgentSubmission {
  const { ports, state, node, exec } = input;
  const parsed = ReviewVerdictOutputSchema.safeParse(input.output);
  if (!parsed.success) {
    return { outcome: failure("invalid_review_verdict"), artifacts: [], recordPatch: input.recordPatch };
  }
  const nowMs = ports.clock.nowMs();
  const reduced = reduceReviewVerdict({
    existing: findingLedger(state),
    verdicts: [{ seatKey: `${node.id}:${exec.id}`, verdict: parsed.data }],
    now: nowMs,
  });
  const artifacts: WorkflowArtifactRecord[] = reduced.upserts.map((finding) =>
    artifactFor({
      runId: state.run.id, nodeExecId: exec.id, kind: "finding", artifactKey: finding.findingKey,
      status: finding.status, payload: finding, nowMs }));
  artifacts.push(artifactFor({
    runId: state.run.id, nodeExecId: exec.id, kind: "review_verdict",
    artifactKey: `${node.id}:${exec.visitIndex}:${exec.attempt}`, status: "closed",
    payload: {
      verdict: parsed.data.verdict, summary: parsed.data.summary,
      effectivePassed: reduced.effectivePassed, openBlocking: reduced.openBlocking,
      rejectedClosures: reduced.rejectedClosures, revokedWaivers: reduced.revokedWaivers },
    nowMs }));
  return {
    outcome: pass({ verdict: parsed.data.verdict, effectivePassed: reduced.effectivePassed, openBlocking: reduced.openBlocking, findings: reduced.upserts }, { artifacts }),
    artifacts,
    recordPatch: input.recordPatch };
}
/**
 * Apply a worker's submission in host code.
 *
 * Workspace proof first (a read-only tree that moved, or a missing scope hash,
 * fails the attempt), then the commit reducer. A reducer failure is a failed
 * attempt, never a partially applied graph patch.
 */
export async function applyAgentSubmission(input: {
  readonly ports: KernelPorts; readonly state: RunState; readonly node: AgentNodeSpec;
  readonly exec: WorkflowNodeExecutionRecord; readonly rawOutput: unknown;
}): Promise<AgentSubmission> {
  const { ports, state, node, exec } = input;
  const output = parseJsonOutput(input.rawOutput);
  const recordPatch: NodeRecordPatch = {};
  if (node.workspaceMode === "repo_tree_readonly") {
    const before = exec.beforeFingerprint;
    if (!before) return { outcome: failure("readonly_tree_unverified"), artifacts: [], recordPatch };
    const after = await ports.host.captureWorkspaceFingerprint({
      repoPath: state.run.environmentPath, workspaceMode: node.workspaceMode, scopes: node.allowedScope ?? [],
    });
    recordPatch.afterFingerprint = after;
    const drift = diffTreeFingerprints(before, after);
    if (drift.length > 0) {
      return {
        outcome: failure(`readonly_tree_drift (${drift.join(", ")})`, { driftFields: drift }),
        artifacts: [], recordPatch };
    }
  }
  if (node.workspaceMode === "scoped_inplace") {
    const scopes = node.allowedScope ?? [];
    if (scopes.length === 0) {
      return { outcome: failure("scoped_inplace_requires_allowed_scope"), artifacts: [], recordPatch };
    }
    const hashes = await ports.host.captureScopedFileHashes({
      repoPath: state.run.environmentPath, scopes, includeUntracked: true,
    });
    const frozen: Record<string, string> = {};
    for (const file of hashes.files) frozen[file.path] = file.sha256;
    recordPatch.postSubmitHashes = frozen;
  }
  const worktree = state.worktrees.find(
    (row) => row.nodeExecId === exec.id && row.state === "active",
  );
  recordPatch.snapshotSha = worktree?.headSha ?? state.run.activeCheckpointSha ?? null;
  const reducer = node.commitReducer;
  if (reducer === "review_verdict") {
    return reviewVerdictSubmission({ ports, state, node, exec, output, recordPatch });
  }
  const nowMs = ports.clock.nowMs();
  if (reducer === "record_decisions") {
    const artifacts = [artifactFor({
      runId: state.run.id, nodeExecId: exec.id, kind: "decisions",
      artifactKey: `${node.id}:${exec.visitIndex}`, status: "closed", payload: output, nowMs })];
    return { outcome: pass(output, { artifacts }), artifacts, recordPatch };
  }
  if (reducer === "expand_wave_plan") {
    const parsed = WavePlanSchema.safeParse(output);
    if (!parsed.success) return { outcome: failure("invalid_wave_plan"), artifacts: [], recordPatch };
    try {
      const patch = compileWavePlanPatch({
        graph: state.graph, anchorNodeId: node.id, plan: parsed.data,
        policy: state.run.policy,
        ...(node.waveSliceDefaults === undefined ? {} : { sliceDefaults: node.waveSliceDefaults }),
      });
      const artifacts = [artifactFor({
        runId: state.run.id, nodeExecId: exec.id, kind: "wave_plan",
        artifactKey: parsed.data.planKey, status: "closed", payload: parsed.data, nowMs })];
      return {
        outcome: pass({ patchKey: patch.patchKey, addedNodeIds: patch.addedNodeIds }, { artifacts, patch }),
        artifacts, patch, recordPatch };
    } catch (error) {
      if (error instanceof GraphPatchError) {
        return { outcome: failure(`graph_patch_rejected: ${error.code}`, { violations: error.violations }), artifacts: [], recordPatch };
      }
      throw error;
    }
  }
  if (reducer === "replan_slice") {
    const parsed = SliceReplanSchema.safeParse(output);
    if (!parsed.success) return { outcome: failure("invalid_slice_replan"), artifacts: [], recordPatch };
    try {
      const patch = compileSliceReplanPatch({
        graph: state.graph, failedNodeId: parsed.data.sliceKey,
        replan: parsed.data, policy: state.run.policy,
      });
      const artifacts = [artifactFor({
        runId: state.run.id, nodeExecId: exec.id, kind: "slice_replan",
        artifactKey: `${parsed.data.sliceKey}:${parsed.data.replacements.length}`,
        status: "closed", payload: parsed.data, nowMs })];
      return {
        outcome: pass({ patchKey: patch.patchKey, addedNodeIds: patch.addedNodeIds }, { artifacts, patch }),
        artifacts, patch, recordPatch };
    } catch (error) {
      if (error instanceof GraphPatchError) {
        return { outcome: failure(`graph_patch_rejected: ${error.code}`, { violations: error.violations }), artifacts: [], recordPatch };
      }
      throw error;
    }
  }
  return { outcome: pass(output), artifacts: [], recordPatch };
}
