import type { FanoutNodeSpec } from "../lib/graph-ir.ts";
import { ReviewVerdictOutputSchema, type ReviewVerdictOutput } from "../lib/domain-types.ts";
import { firstScopeOverlap } from "../lib/scope-glob.ts";
import { acquireCheckoutLock, releaseCheckoutLock, verifyMutation, verifyPostMerge } from "./mutation-gate.ts";
import { finalizeExecution } from "./finalize.ts";
import { parseFindingState, reduceReviewVerdict, type FindingState } from "./reducers/finding-reducer.ts";
import type {
  KernelPorts, WorkflowArtifactRecord, WorkflowNodeExecutionRecord, WorkflowWorktreeRecord,
} from "./ports.ts";
import { isOpen, type RunState } from "./state.ts";
import { artifactFor, failure, parseJsonOutput, pass, type ExecutorOutcome } from "./executors/types.ts";
export interface FanoutSeatPlan {
  readonly itemKey: string;
  readonly entry: Readonly<Record<string, unknown>>;
  readonly index: number;
  readonly scope: readonly string[];
}
export interface FanoutPlanPayload {
  readonly nodeId: string;
  readonly visitIndex: number;
  readonly attempt: number;
  readonly parentExecId: string;
  readonly plans: readonly FanoutSeatPlan[];
}
export interface SeatResult {
  readonly itemKey: string;
  readonly status: "passed" | "failed";
  readonly output: unknown;
  readonly error?: string;
  readonly vendorFamily: string | null;
  readonly quotaPoolKey: string | null;
  readonly worktreePath: string | null;
  readonly hashes: Readonly<Record<string, string>> | null;
}
function fingerprintDrifted(
  before: NonNullable<WorkflowNodeExecutionRecord["beforeFingerprint"]>,
  after: NonNullable<WorkflowNodeExecutionRecord["afterFingerprint"]>,
): boolean {
  return before.statusDigest !== after.statusDigest || before.ignoredDigest !== after.ignoredDigest ||
    before.untrackedDigest !== after.untrackedDigest || before.gitMetaDigest !== after.gitMetaDigest ||
    before.externalSpecDigest !== after.externalSpecDigest || before.entryCount !== after.entryCount;
}
export async function finalizeFanoutChild(
  ports: KernelPorts,
  state: RunState,
  node: FanoutNodeSpec,
  child: WorkflowNodeExecutionRecord,
  rawOutput: unknown,
): Promise<WorkflowNodeExecutionRecord> {
  const parsed = parseJsonOutput(rawOutput);
  let next: WorkflowNodeExecutionRecord = { ...child };
  if (node.workspaceMode === "repo_tree_readonly") {
    const before = child.beforeFingerprint;
    if (before) {
      const after = await ports.host.captureWorkspaceFingerprint({
        repoPath: state.run.environmentPath, workspaceMode: node.workspaceMode, scopes: [...child.allowedScope],
      });
      next = { ...next, afterFingerprint: after };
      if (fingerprintDrifted(before, after)) {
        return finalizeExecution(ports, state, next, failure("readonly_tree_drift"));
      }
    }
  }
  if (node.workspaceMode === "scoped_inplace") {
    const scopes = child.allowedScope.length > 0 ? child.allowedScope : [];
    if (scopes.length === 0) {
      return finalizeExecution(ports, state, next, failure("scoped_inplace_requires_allowed_scope"));
    }
    const hashes = await ports.host.captureScopedFileHashes({
      repoPath: state.run.environmentPath, scopes: [...scopes], includeUntracked: true,
    });
    const frozen: Record<string, string> = {};
    for (const file of hashes.files) frozen[file.path] = file.sha256;
    next = { ...next, postSubmitHashes: frozen };
  }
  return finalizeExecution(ports, state, next, pass(parsed));
}
export function parseSeatVerdict(raw: unknown): ReviewVerdictOutput | null {
  const value = typeof raw === "string" ? parseJsonOutput(raw) : raw;
  const parsed = ReviewVerdictOutputSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
function findingLedger(state: RunState): FindingState[] {
  return state.artifacts
    .filter((artifact) => artifact.kind === "finding")
    .map((artifact) => parseFindingState(artifact.payload))
    .filter((finding): finding is FindingState => finding !== null);
}
function seatItem(result: SeatResult): Record<string, unknown> {
  const parsed = result.output;
  const base: Record<string, unknown> = {
    itemKey: result.itemKey, status: result.status,
    worktreePath: result.worktreePath, output: parsed,
    ...(result.error === undefined ? {} : { error: result.error }),
  };
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? { ...base, ...(parsed as Record<string, unknown>) }
    : base;
}
function reduceSeatVerdicts(
  ports: KernelPorts, state: RunState, node: FanoutNodeSpec, results: readonly SeatResult[],
): { output: unknown; artifacts: readonly WorkflowArtifactRecord[] } | null {
  if (node.commitReducer !== "review_verdict") return null;
  const seats: { readonly seatKey: string; readonly verdict: ReviewVerdictOutput }[] = [];
  for (const result of results) {
    if (result.status !== "passed") continue;
    const verdict = parseSeatVerdict(result.output);
    if (verdict) seats.push({ seatKey: result.itemKey, verdict });
  }
  if (seats.length === 0) return null;
  const reduced = reduceReviewVerdict({
    existing: findingLedger(state), verdicts: seats, now: ports.clock.nowMs(),
  });
  const nowMs = ports.clock.nowMs();
  const artifacts = reduced.upserts.map((finding) =>
    artifactFor({
      runId: state.run.id, nodeExecId: null, kind: "finding",
      artifactKey: finding.findingKey, status: finding.status, payload: finding, nowMs,
    }));
  return {
    output: {
      seatCount: seats.length, effectivePassed: reduced.effectivePassed,
      openBlocking: reduced.openBlocking, findings: reduced.upserts,
      rejectedClosures: reduced.rejectedClosures,
    },
    artifacts,
  };
}
async function verifyFrontier(
  ports: KernelPorts, state: RunState, node: FanoutNodeSpec,
  plans: readonly FanoutSeatPlan[], results: readonly SeatResult[],
): Promise<string | null> {
  if (node.workspaceMode !== "scoped_inplace") return null;
  for (const [index, left] of plans.entries()) {
    for (const [otherIndex, right] of plans.entries()) {
      if (index === otherIndex) continue;
      const overlap = firstScopeOverlap(left.scope, right.scope);
      if (overlap) return `frontier_scope_overlap: ${overlap.left} / ${overlap.right}`;
    }
  }
  const barrier = await ports.host.captureScopedFileHashes({
    repoPath: state.run.environmentPath, scopes: plans.flatMap((plan) => plan.scope),
    includeUntracked: true,
  });
  const current = new Map(barrier.files.map((file) => [file.path, file.sha256]));
  for (const result of results) {
    if (result.status !== "passed") continue;
    if (!result.hashes) return `frontier_missing_snapshot: ${result.itemKey}`;
    for (const [path, sha] of Object.entries(result.hashes)) {
      const now = current.get(path);
      if (now === undefined) return `frontier_missing_file: ${path}`;
      if (now !== sha) return `frontier_tamper: ${path}`;
    }
  }
  return null;
}
async function markWorktrees(
  ports: KernelPorts, state: RunState, childExecIds: readonly string[],
  worktreeState: WorkflowWorktreeRecord["state"], headSha: string | null,
): Promise<void> {
  for (const record of state.worktrees) {
    if (record.state === "cleaned") continue;
    const owner = record.nodeExecId;
    if (!owner || !childExecIds.some((id) => owner === id || owner.startsWith(`${id}:`))) continue;
    await ports.store.putWorktree({
      ...record, state: worktreeState, headSha: headSha ?? record.headSha,
      updatedAt: ports.clock.nowMs(),
    });
  }
}
async function mergeSeats(
  ports: KernelPorts, state: RunState, node: FanoutNodeSpec,
  plans: readonly FanoutSeatPlan[], results: readonly SeatResult[],
  checkoutLockToken: string,
): Promise<ExecutorOutcome | null> {
  if (node.joinPolicy !== "merge_worktrees") return null;
  const run = state.run;
  const allowedScope = plans.flatMap((plan) => plan.scope);
  if (!(await acquireCheckoutLock(ports, run, checkoutLockToken))) {
    return failure("checkout_locked_by_other_run");
  }
  try {
    for (const result of results) {
      if (result.status !== "passed" || !result.worktreePath) continue;
      const justifications = [`fanout ${node.id} item ${result.itemKey}`];
      const decision = await verifyMutation(ports, {
        run, graph: state.graph, kind: "merge_worktrees", nodeId: node.id, allowedScope,
        justifications, base: "run_base", checkoutLockToken,
        worktreePath: result.worktreePath,
      });
      if (!decision.allowed) {
        return failure(`mutation_blocked: ${decision.code}`, {
          message: decision.message, files: decision.files,
        });
      }
      const strategy = node.mergeConflictStrategy ?? "fail_fast";
      const request = {
        repoPath: run.environmentPath, worktreePath: result.worktreePath,
        selectionKey: result.itemKey, strategy, message: `${node.label}: ${result.itemKey}`,
      };
      let merged = await ports.host.mergeWorktree(request);
      if (!merged.merged && strategy === "reverse_merge_self_heal") {
        await ports.host.prepareAndReverseMerge({
          repoPath: run.environmentPath, worktreePath: result.worktreePath,
          targetBranch: run.baseBranch,
        });
        merged = await ports.host.mergeWorktree({
          ...request, message: `${request.message} (self-healed)`,
        });
      }
      if (!merged.merged) return failure("merge_conflict", { conflicts: merged.conflicts });
      const child = state.executions.find((record) =>
        record.parentExecId !== null && record.itemKey === result.itemKey &&
        record.status === "passed" && record.workspacePath === result.worktreePath);
      await markWorktrees(ports, state, child ? [child.id] : [], "merged", merged.headSha);
      const post = await verifyPostMerge(ports, { run, allowedScope, justifications });
      if (post) {
        return failure(`mutation_blocked: ${post.code}`, {
          message: post.message, files: post.files,
        });
      }
    }
    return null;
  } finally {
    await releaseCheckoutLock(ports, run);
  }
}
export async function convergeReadyFanouts(
  ports: KernelPorts, state: RunState, checkoutLockToken: string,
): Promise<readonly WorkflowNodeExecutionRecord[]> {
  const finalized: WorkflowNodeExecutionRecord[] = [];
  const parents = state.executions.filter((record) =>
    record.parentExecId === null && record.status === "running");
  for (const parent of parents) {
    const node = state.index.nodeMap.get(parent.nodeId);
    if (node?.kind !== "fanout") continue;
    const children = state.executions.filter((record) => record.parentExecId === parent.id);
    if (children.length === 0) continue;
    const passed = children.filter((record) => record.status === "passed");
    const required = node.joinPolicy === "quorum"
      ? (node.quorumCount ?? children.length)
      : children.length;
    const allTerminal = children.every((record) => !isOpen(record));
    if (!allTerminal && !(node.joinPolicy === "quorum" && passed.length >= required)) continue;
    const now = ports.clock.nowMs();
    if (!allTerminal) {
      for (const child of children) {
        if (!isOpen(child)) continue;
        if (child.threadId) await ports.threads.stop(child.threadId).catch(() => undefined);
        await ports.store.putNodeExecution({
          ...child, status: "cancelled", error: "quorum_reached", finishedAt: now,
        });
      }
    }
    const artifact = state.artifacts.find((entry) =>
      entry.kind === "fanout_plan" &&
      (entry.payload as { parentExecId?: string } | null)?.parentExecId === parent.id);
    const payload = artifact?.payload as FanoutPlanPayload | undefined;
    if (!payload || !Array.isArray(payload.plans)) {
      finalized.push(await finalizeExecution(ports, state, parent, failure("fanout_plan_missing")));
      continue;
    }
    const results: SeatResult[] = payload.plans.map((plan) => {
      const child = children.find((record) => record.itemKey === plan.itemKey);
      if (!child) {
        return {
          itemKey: plan.itemKey, status: "failed", output: null, error: "seat_missing",
          vendorFamily: null, quotaPoolKey: null, worktreePath: null, hashes: null,
        };
      }
      return {
        itemKey: plan.itemKey,
        status: child.status === "passed" ? "passed" : "failed",
        output: child.output,
        ...(child.error ? { error: child.error } : {}),
        vendorFamily: child.vendorFamily,
        quotaPoolKey: child.quotaPoolKey,
        worktreePath: node.workspaceMode === "worktree" ? child.workspacePath : null,
        hashes: child.postSubmitHashes,
      };
    });
    const passedCount = results.filter((result) => result.status === "passed").length;
    if (passedCount < required) {
      finalized.push(await finalizeExecution(ports, state, parent,
        failure("fanout_join_failed", { passedCount, required, items: results.map(seatItem) })));
      continue;
    }
    const frontier = await verifyFrontier(ports, state, node, payload.plans, results);
    if (frontier) {
      finalized.push(await finalizeExecution(ports, state, parent, failure(frontier)));
      continue;
    }
    const mergeOutcome = await mergeSeats(ports, state, node, payload.plans, results, checkoutLockToken);
    if (mergeOutcome) {
      finalized.push(await finalizeExecution(ports, state, parent, mergeOutcome));
      continue;
    }
    if (node.joinPolicy === "keep_worktrees") {
      await markWorktrees(ports, state, children.map((child) => child.id), "kept", null);
    }
    const reduced = reduceSeatVerdicts(ports, state, node, results);
    const outcome = reduced
      ? pass(reduced.output, { artifacts: reduced.artifacts })
      : pass({
          items: results.map(seatItem),
          itemCount: results.length, passedCount,
        });
    finalized.push(await finalizeExecution(ports, state, parent, outcome));
  }
  return finalized;
}
