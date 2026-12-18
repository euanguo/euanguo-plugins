import { readConditionPath, type FanoutNodeSpec } from "../../lib/graph-ir.ts";
import type { TreeFingerprint } from "../../lib/domain-types.ts";
import { registeredProfileIds, type ModelSelectionSuccess } from "../broker.ts";
import type { FanoutPlanPayload, FanoutSeatPlan } from "../fanout-join.ts";
import { finalizeFanoutChild } from "../fanout-join.ts";
import type { WorkflowNodeExecutionRecord } from "../ports.ts";
import type { RunState } from "../state.ts";
import { compilePrompt } from "../prompt-compiler.ts";
import { nodeOutputAt } from "../state.ts";
import {
  createRegisteredWorktree, resolveNodeSkills, reuseLastThread, selectSeat, spawnWithCascade,
  worktreeBranchItemKey, worktreeBranchName, type SeatSelectionResult,
} from "./agent.ts";
import { artifactFor, failure, type ExecutorContext, type ExecutorOutcome } from "./types.ts";
function resolveItems(
  state: RunState, node: FanoutNodeSpec,
): readonly Readonly<Record<string, unknown>>[] | null {
  if (node.items.kind === "static") return node.items.entries;
  const picked = readConditionPath(nodeOutputAt(state, node.items.nodeId, "latest"), node.items.path);
  if (!Array.isArray(picked)) return null;
  return picked.map((entry) =>
    typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : { value: entry });
}
function seatScopes(
  node: FanoutNodeSpec, item: Readonly<Record<string, unknown>>, index: number,
): readonly string[] | null {
  const binding = node.childScopeBinding;
  if (!binding) return [];
  if (binding.kind === "static_per_item") return binding.scopes[index] ?? null;
  const picked = readConditionPath(item, binding.field);
  if (!Array.isArray(picked) || picked.length === 0) return null;
  return picked.map((value) => String(value));
}
function itemKeyOf(entry: Readonly<Record<string, unknown>>, index: number): string {
  for (const key of ["seat", "itemKey", "key", "id"]) {
    const value = entry[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return `item-${index}`;
}
function childRow(input: {
  readonly ctx: ExecutorContext; readonly plan: FanoutSeatPlan; readonly seatExecId: string;
  readonly status: WorkflowNodeExecutionRecord["status"];
  readonly selection?: ModelSelectionSuccess;
  readonly error?: string; readonly finishedAt?: number | null;
}): WorkflowNodeExecutionRecord {
  const { ctx, plan, selection } = input;
  const now = ctx.ports.clock.nowMs();
  return {
    id: input.seatExecId, runId: ctx.state.run.id, nodeId: ctx.exec.nodeId,
    parentExecId: ctx.exec.id, itemKey: plan.itemKey, visitIndex: ctx.visitIndex,
    attempt: ctx.exec.attempt, fence: ctx.fence, status: input.status, routeTo: null,
    threadId: null, spawnNonce: null,
    providerId: selection?.candidate.providerId ?? null,
    model: selection?.candidate.model ?? null,
    vendorFamily: selection?.vendorFamily ?? null,
    quotaPoolKey: selection?.quotaPoolKey ?? null,
    workspaceMode: ctx.node.kind === "fanout" ? ctx.node.workspaceMode : null,
    workspacePath: ctx.state.run.environmentPath, allowedScope: [...plan.scope],
    beforeFingerprint: null, afterFingerprint: null, postSubmitHashes: null,
    snapshotSha: null, reuseCount: 0, output: null,
    error: input.error ?? null, startedAt: now,
    finishedAt: input.finishedAt === undefined ? (input.status === "running" ? null : now) : input.finishedAt };
}
async function failChild(
  ctx: ExecutorContext, row: WorkflowNodeExecutionRecord, error: string,
): Promise<void> {
  await ctx.ports.store.putNodeExecution({
    ...row, status: "failed", error, finishedAt: ctx.ports.clock.nowMs(),
  });
}
export async function executeFanout(ctx: ExecutorContext): Promise<ExecutorOutcome> {
  const node = ctx.node as FanoutNodeSpec;
  const run = ctx.state.run;
  const entries = resolveItems(ctx.state, node);
  if (!entries) return failure("fanout_items_unresolved");
  const plans: FanoutSeatPlan[] = [];
  for (const [index, entry] of entries.entries()) {
    const scope = seatScopes(node, entry, index);
    if (scope === null) return failure(`fanout_scope_missing: ${index}`);
    plans.push({ itemKey: itemKeyOf(entry, index), entry, index, scope });
  }
  if (plans.length === 0) return failure("fanout_items_unresolved");
  const usedVendors: string[] = [];
  const usedQuotaPools: string[] = [];
  const selections: SeatSelectionResult[] = [];
  for (let index = 0; index < plans.length; index += 1) {
    const seat = await selectSeat({
      ports: ctx.ports, state: ctx.state, profileId: node.child.profile,
      heterogeneity: node.child.heterogeneity, usedVendors: [...usedVendors],
      usedQuotaPools: [...usedQuotaPools],
      excludeVendorOf: node.child.heterogeneity?.excludeVendorOf ?? [],
    });
    selections.push(seat);
    if (seat.ok) {
      if (!usedVendors.includes(seat.value.vendorFamily)) usedVendors.push(seat.value.vendorFamily);
      if (seat.value.quotaPoolKey && !usedQuotaPools.includes(seat.value.quotaPoolKey)) {
        usedQuotaPools.push(seat.value.quotaPoolKey);
      }
    }
  }
  const payload: FanoutPlanPayload = { nodeId: node.id, visitIndex: ctx.visitIndex, attempt: ctx.exec.attempt, parentExecId: ctx.exec.id, plans };
  const planArtifact = artifactFor({
    runId: run.id, nodeExecId: ctx.exec.id, kind: "fanout_plan",
    artifactKey: `${node.id}:${ctx.visitIndex}:${ctx.exec.attempt}`, status: "closed",
    payload, nowMs: ctx.ports.clock.nowMs() });
  for (const plan of plans) {
    const seatExecId = `${ctx.exec.id}:${plan.itemKey}`;
    const selection = selections[plan.index] ?? { ok: false as const, error: "seat_unselected" };
    if (!selection.ok) {
      await ctx.ports.store.insertNodeExecution(childRow({
        ctx, plan, seatExecId, status: "failed", error: selection.error }));
      await ctx.emit(`fanout:${ctx.exec.id}:${plan.index}:failed`, "fanout_seat_failed", {
        nodeId: node.id, itemKey: plan.itemKey, error: selection.error,
      });
      continue;
    }
    const { candidate, vendorFamily, quotaPoolKey, degraded } = selection.value;
    let row = childRow({ ctx, plan, seatExecId, status: "running", selection: selection.value });
    await ctx.ports.store.insertNodeExecution(row);
    await ctx.emit(`fanout:${ctx.exec.id}:${plan.index}:seat`, "fanout_seat_selected", {
      nodeId: node.id, itemKey: plan.itemKey, providerId: candidate.providerId,
      model: candidate.model, vendorFamily, quotaPoolKey, degraded,
    });
    if (degraded) {
      await ctx.emit(`fanout:${ctx.exec.id}:${plan.index}:degraded`, "non_heterogeneous_degraded", {
        nodeId: node.id, itemKey: plan.itemKey,
      });
    }
    let workspacePath = run.environmentPath;
    let branch: string | null = null;
    if (node.workspaceMode === "worktree") {
      const branchItemKey = worktreeBranchItemKey(plan.itemKey, ctx.visitIndex);
      try {
        const created = await createRegisteredWorktree({
          ports: ctx.ports, state: ctx.state, execId: seatExecId, nodeId: node.id,
          itemKey: plan.itemKey, branchItemKey,
          branch: worktreeBranchName(run.id, plan.itemKey, ctx.ports.hash, ctx.visitIndex),
        seedMode: node.worktreeSeedMode ?? "head",
      });
        workspacePath = created.path;
        branch = created.branch;
      } catch (error) {
        await failChild(ctx, row, `worktree_create_failed: ${error instanceof Error ? error.message : String(error)}`);
        await ctx.emit(`fanout:${ctx.exec.id}:${plan.index}:worktree_failed`, "fanout_seat_failed", {
        nodeId: node.id, itemKey: plan.itemKey, error: String(error),
      });
        continue;
      }
    }
    const skills = await resolveNodeSkills(ctx.ports, ctx.state, node.child.skills);
    if (skills.length !== node.child.skills.length) {
      await failChild(ctx, row, "skill_unresolved");
      continue;
    }
    const prompt = await compilePrompt({
      ports: ctx.ports, state: ctx.state, label: `${node.child.label} · ${plan.itemKey}`,
      instructions: `${node.child.instructions}\n\n# Item\n${JSON.stringify(plan.entry)}`,
      inputs: node.child.inputs, skills,
      workspace: { mode: node.workspaceMode, path: workspacePath, allowedScope: plan.scope, branch },
      nodeExecId: seatExecId, visitIndex: ctx.visitIndex, attempt: ctx.exec.attempt,
      fence: ctx.fence, itemKey: plan.itemKey,
      commitReducer: node.commitReducer, outputSchema: node.child.outputSchema,
      availableProfiles: await registeredProfileIds(ctx.ports),
    });
    let beforeFingerprint: TreeFingerprint | null = null;
    if (node.workspaceMode === "repo_tree_readonly") {
      beforeFingerprint = await ctx.ports.host.captureWorkspaceFingerprint({
        repoPath: run.environmentPath, workspaceMode: node.workspaceMode, scopes: [...plan.scope],
      });
    }
    const reuse = node.child.threadReuse;
    const previous = ctx.state.executions
      .filter((record) =>
        record.parentExecId !== null && record.nodeId === node.id &&
        record.itemKey === plan.itemKey && record.status === "passed")
      .sort((left, right) => right.visitIndex - left.visitIndex)[0];
    let threadId: string | null = null;
    let reuseCount = 0;
    let inlineOutput: string | undefined;
    const nonce = ctx.ports.hash.randomNonce();
    const spawned = await spawnWithCascade({
      ports: ctx.ports, profileId: node.child.profile, first: selection, hostId: run.hostId,
      select: async () => {
        const next = await selectSeat({
          ports: ctx.ports, state: ctx.state, profileId: node.child.profile,
          heterogeneity: node.child.heterogeneity, usedVendors: [...usedVendors],
          usedQuotaPools: [...usedQuotaPools],
          excludeVendorOf: node.child.heterogeneity?.excludeVendorOf ?? [],
        });
        if (next.ok) {
          if (!usedVendors.includes(next.value.vendorFamily)) usedVendors.push(next.value.vendorFamily);
          if (next.value.quotaPoolKey && !usedQuotaPools.includes(next.value.quotaPoolKey)) {
            usedQuotaPools.push(next.value.quotaPoolKey);
          }
        }
        return next;
      },
      spawn: async (selected, resolved) => {
        const reused = await reuseLastThread({
          ports: ctx.ports, previous, reuse, candidate: resolved, prompt: prompt.prompt });
        if (reused !== null) {
          threadId = reused.threadId;
          reuseCount = reused.reuseCount;
          return { threadId: reused.threadId, providerId: selected.candidate.providerId, model: selected.candidate.model };
        }
        const handle = await ctx.ports.threads.spawn({
          runId: run.id, nodeExecId: seatExecId,
          title: `${run.title} · ${node.label} · ${plan.itemKey}`,
          prompt: prompt.prompt, providerId: resolved.providerId, model: resolved.model,
          reasoningLevel: resolved.reasoningLevel, skills, nonce,
          parentThreadId: run.originThreadId,
          projectId: run.projectId, environmentId: run.environmentId, hostId: run.hostId,
          workspaceMode: node.workspaceMode, workspacePath, visitIndex: ctx.visitIndex,
          attempt: ctx.exec.attempt,
        });
        threadId = handle.threadId;
        inlineOutput = handle.output;
        return handle;
      },
    });
    if (!spawned.ok) {
      await failChild(ctx, row, spawned.error);
      continue;
    }
    row = {
      ...row, threadId, spawnNonce: nonce, workspacePath, beforeFingerprint, reuseCount,
      providerId: spawned.candidate.providerId, model: spawned.candidate.model,
      vendorFamily: spawned.value.vendorFamily, quotaPoolKey: spawned.value.quotaPoolKey };
    await ctx.ports.store.putNodeExecution(row);
    if (inlineOutput !== undefined) {
      await finalizeFanoutChild(ctx.ports, ctx.state, node, row, inlineOutput);
    }
  }
  return { status: "deferred", output: { fanout: true, pendingSeats: plans.map((plan) => plan.itemKey) }, artifacts: [planArtifact] };
}
