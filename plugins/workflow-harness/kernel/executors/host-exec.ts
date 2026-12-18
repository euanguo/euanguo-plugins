import { readConditionPath, type HostExecNodeSpec } from "../../lib/graph-ir.ts";
import type { z } from "zod";
import type * as HostSchemas from "../../lib/host-schemas.ts";
type ProbeRequest = z.infer<typeof HostSchemas.readOnlyProbeSchema>;
import { verifyMutation, verifyPostMerge, verifyWorktreeCandidate } from "../mutation-gate.ts";
import type { WorkflowArtifactRecord } from "../ports.ts";
import { nodeOutputAt } from "../state.ts";
import {
  failure, pass, type ExecutorContext, type ExecutorOutcome,
} from "./types.ts";
function artifact(
  ctx: ExecutorContext,
  kind: string,
  artifactKey: string,
  payload: unknown,
): WorkflowArtifactRecord {
  return {
    id: `${ctx.state.run.id}:${kind}:${artifactKey}`,
    runId: ctx.state.run.id,
    nodeExecId: ctx.exec.id,
    kind,
    artifactKey,
    status: "closed",
    payload,
    createdAt: ctx.ports.clock.nowMs(),
    updatedAt: ctx.ports.clock.nowMs() };
}
function gateProofOutput(
  ledger: unknown,
  commands: readonly string[],
): Record<string, unknown> {
  return { ledger, commands: [...commands], executedCount: commands.length };
}
interface ProbeGroup {
  readonly itemKey: string | null;
  readonly worktreePath: string | null;
  readonly probes: readonly ProbeRequest[];
}
function normalizeProbeGroups(picked: unknown): readonly ProbeGroup[] | null {
  if (!Array.isArray(picked)) return null;
  const groups: ProbeGroup[] = [];
  for (const entry of picked) {
    if (typeof entry !== "object" || entry === null) {
      return null;
    }
    const record = entry as Record<string, unknown>;
    const rawKey = record["itemKey"] ?? record["seat"] ?? record["key"] ?? record["id"];
    const itemKey = typeof rawKey === "string" && rawKey.trim().length > 0 ? rawKey.trim() : null;
    if (Array.isArray(record["probes"])) {
      const probes = (record["probes"] as unknown[]).map((probe) =>
        typeof probe === "string"
          ? { probeKey: probe.slice(0, 40), command: probe }
          : (probe as ProbeRequest),
      );
      const worktreePath = record["worktreePath"];
      groups.push({
        itemKey,
        worktreePath: typeof worktreePath === "string" ? worktreePath : null,
        probes });
      continue;
    }
    const worktreePath = record["worktreePath"];
    groups.push({
      itemKey,
      worktreePath: typeof worktreePath === "string" ? worktreePath : null,
      probes: [entry as ProbeRequest],
    });
  }
  return groups;
}
function asStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => String(entry));
}
export async function executeHostExec(
  ctx: ExecutorContext,
): Promise<ExecutorOutcome> {
  const node = ctx.node as HostExecNodeSpec;
  const run = ctx.state.run;
  const repoPath = run.environmentPath;
  const operation = node.operation;
  switch (operation.kind) {
    case "project_gates": {
      const commands = run.policy.gates[operation.tier] ?? [];
      if (commands.length === 0) {
        return failure(`blocked_unconfigured: gate tier "${operation.tier}" has no commands`);
      }
      const timeoutSec = node.timeoutSec ?? 900;
      if (node.executionMode === "async_host_job") {
        const job = await ctx.ports.host.hostJobStart({
          repoPath, runId: run.id, nodeExecId: ctx.exec.id,
        kind: "project_gates", payload: { commands: [...commands], timeoutSec },
      });
        let status = await ctx.ports.host.hostJobPoll({ jobId: job.jobId });
        for (let poll = 0; status.status === "running" && poll < 240; poll += 1) {
        await ctx.ports.clock.sleep(500);
        status = await ctx.ports.host.hostJobPoll({ jobId: job.jobId });
        }
        if (status.status === "running" || status.status === "cancelled") {
        await ctx.ports.host.hostJobCancel({ jobId: job.jobId });
        return failure(`host_job_${status.status}`, { jobId: job.jobId, outputTail: status.outputTail });
        }
        if (status.status === "failed") {
          return failure(`gate_failed: host_job_failed`, {
        jobId: job.jobId, outputTail: status.outputTail,
      });
        }
      }
      const executed = await ctx.ports.host.executeProjectGates({
        repoPath,
        runId: run.id,
        nodeExecId: ctx.exec.id,
        tier: operation.tier,
        commands,
        timeoutSec,
      });
      const proof = gateProofOutput(executed.ledger, commands);
      return {
        status: executed.ledger.exitCode === 0 && !executed.ledger.timedOut ? "passed" : "failed",
        output: proof,
        ...(executed.ledger.exitCode === 0 && !executed.ledger.timedOut
          ? {}
          : { error: `gate_failed: exit ${executed.ledger.exitCode}` }),
        executedCount: commands.length,
        artifacts: [artifact(ctx, "gate_ledger", `${node.id}:${ctx.visitIndex}`, proof)],
      };
    }
    case "read_only_probes": {
      const source = nodeOutputAt(ctx.state, operation.probesFrom.nodeId, "latest");
      const picked = readConditionPath(source, operation.probesFrom.path);
      const groups = normalizeProbeGroups(picked);
      if (!groups || groups.length === 0) return failure("probes_unresolved");
      if (groups.some((group) => group.worktreePath === null)) {
        return failure("probe_worktree_required");
      }
      const results: Record<string, unknown>[] = [];
      for (const group of groups) {
        const response = await ctx.ports.host.executeReadOnlyProbes({
          repoPath,
          worktreePath: group.worktreePath as string,
        probes: [...group.probes],
      });
        for (const probe of response.probes) {
          results.push({
        ...probe, itemKey: group.itemKey, worktreePath: group.worktreePath,
      });
        }
      }
      const failedCount = results.filter((probe) =>
        Number(probe["exitCode"]) !== 0 || probe["timedOut"] === true ||
        typeof probe["error"] === "string").length;
      const passedCount = results.length - failedCount;
      return pass({
        results, passedCount, failedCount, groups: groups.length, probes: results });
    }
    case "git_checkpoint": {
      const checkpoint = await ctx.ports.host.createCheckpoint({
        repoPath,
        runId: run.id,
        label: `${node.id}:${ctx.visitIndex}`,
      });
      return pass({ sha: checkpoint.sha }, { checkpointSha: checkpoint.sha });
    }
    case "git_local_commit": {
      const allowedScope = ctx.exec.allowedScope;
      const decision = await verifyMutation(ctx.ports, {
        run,
        graph: ctx.state.graph,
        kind: "git_local_commit",
        nodeId: node.id,
        allowedScope,
        justifications: [`commit via ${node.id}`],
        base: "run_base",
        checkoutLockToken: ctx.checkoutLockToken,
      });
      if (!decision.allowed) {
        return failure(`mutation_blocked: ${decision.code}`, {
          message: decision.message,
        files: decision.files,
      });
      }
      const committed = await ctx.ports.host.localCommitOnly({
        repoPath,
        runId: run.id,
        message: operation.messageTemplate,
        ...(allowedScope.length > 0 ? { allowPaths: [...allowedScope] } : {}),
      });
      return pass({ sha: committed.sha, gate: decision.code });
    }
    case "merge_selected_worktree": {
      const source = nodeOutputAt(ctx.state, operation.selectionFrom.nodeId, "latest");
      const picked = readConditionPath(source, operation.selectionFrom.path);
      const selectionKey =
        typeof picked === "string"
          ? picked
          : typeof picked === "object" && picked !== null
            ? String(
                (picked as Record<string, unknown>)["itemKey"] ??
                  (picked as Record<string, unknown>)["winner"] ??
                  "",
        )
        : "";
      if (selectionKey.length === 0) {
        return failure("selection_unresolved");
      }
      const worktrees = await ctx.ports.store.listWorktrees(run.id);
      const selected = worktrees.find(
        (record) =>
          record.itemKey === selectionKey &&
          (record.state === "kept" || record.state === "active"),
      );
      if (!selected) return failure("selected_worktree_missing");
      const justifications = [`selected merge ${selectionKey}`];
      const decision = await verifyMutation(ctx.ports, {
        run,
        graph: ctx.state.graph,
        kind: "merge_selected_worktree",
        nodeId: node.id,
        allowedScope: ctx.exec.allowedScope,
        justifications,
        base: "run_base",
        checkoutLockToken: ctx.checkoutLockToken,
        worktreePath: selected.path,
      });
      if (!decision.allowed) {
        return failure(`mutation_blocked: ${decision.code}`, {
        message: decision.message, files: decision.files,
      });
      }
      const merged = await ctx.ports.host.mergeWorktree({
        repoPath,
        worktreePath: selected.path,
        selectionKey,
        strategy: "reverse_merge_self_heal",
        message: `${node.label}: ${selectionKey}`,
      });
      if (!merged.merged) {
        return failure("merge_conflict", { conflicts: merged.conflicts });
      }
      await ctx.ports.store.putWorktree({
        ...selected,
        state: "merged",
        headSha: merged.headSha ?? selected.headSha,
        updatedAt: ctx.ports.clock.nowMs(),
      });
      const post = await verifyPostMerge(ctx.ports, {
        run, allowedScope: ctx.exec.allowedScope, justifications });
      if (post) {
        return failure(`mutation_blocked: ${post.code}`, {
        message: post.message, files: post.files,
      });
      }
      return pass({ merged: true, selectionKey, headSha: merged.headSha });
    }
    case "merge_worktree": {
      const worktrees = await ctx.ports.store.listWorktrees(run.id);
      const mergedNodes: string[] = [];
      let lastHeadSha: string | null = null;
      for (const sourceNodeId of operation.fromNodeIds) {
        const sourceNode = ctx.state.index.nodeMap.get(sourceNodeId);
        const allowedScope = sourceNode?.kind === "agent" ? (sourceNode.allowedScope ?? []) : [];
        const latestExec = [...ctx.state.executions]
          .filter((record) => record.nodeId === sourceNodeId && record.parentExecId === null && record.status === "passed")
          .sort((left, right) => right.visitIndex - left.visitIndex || right.attempt - left.attempt)[0];
        const candidate = worktrees.find((record) =>
          (latestExec ? record.nodeExecId === latestExec.id : record.itemKey === sourceNodeId) &&
          (record.state === "active" || record.state === "kept"),
        );
        if (!candidate) return failure("candidate_worktree_missing", { nodeId: sourceNodeId });
        const justifications = [`wave merge ${sourceNodeId}`];
        const guard = await verifyWorktreeCandidate(ctx.ports, {
          run, worktreePath: candidate.path, allowedScope, justifications,
          checkoutLockToken: ctx.checkoutLockToken,
        });
        if (!guard.allowed) {
          return failure(`mutation_blocked: ${guard.code}`, { nodeId: sourceNodeId, message: guard.message, files: guard.files });
        }
        const merged = await ctx.ports.host.mergeWorktree({
          repoPath, worktreePath: candidate.path, selectionKey: sourceNodeId,
          strategy: "reverse_merge_self_heal", message: `${node.label}: ${sourceNodeId}`,
        });
        if (!merged.merged) return failure("merge_conflict", { nodeId: sourceNodeId, conflicts: merged.conflicts });
        await ctx.ports.host.cleanupWorktree({ repoPath, worktreePath: candidate.path, deleteBranch: false });
        await ctx.ports.store.putWorktree({
          ...candidate, state: "cleaned", headSha: merged.headSha ?? candidate.headSha,
          updatedAt: ctx.ports.clock.nowMs(),
        });
        const post = await verifyPostMerge(ctx.ports, { run, allowedScope, justifications });
        if (post) {
          return failure(`mutation_blocked: ${post.code}`, { nodeId: sourceNodeId, message: post.message, files: post.files });
        }
        mergedNodes.push(sourceNodeId);
        lastHeadSha = merged.headSha;
      }
      return pass({ merged: true, mergedNodes, headSha: lastHeadSha });
    }
    case "cleanup_worktrees": {
      const executions = ctx.state.executions.filter(
        (record) => record.nodeId === operation.fromNodeId,
      );
      const worktrees = await ctx.ports.store.listWorktrees(run.id);
      let cleaned = 0;
      for (const record of worktrees) {
        if (record.state === "cleaned") continue;
        const owned = executions.some(
          (execution) =>
            record.nodeExecId === execution.id ||
            (record.nodeExecId?.startsWith(`${execution.id}:`) ?? false),
        );
        if (!owned) continue;
        const response = await ctx.ports.host.cleanupWorktree({
          repoPath,
          worktreePath: record.path,
        deleteBranch: record.state !== "merged",
      });
        if (response.cleaned) cleaned += 1;
        await ctx.ports.store.putWorktree({
          ...record,
          state: "cleaned",
        updatedAt: ctx.ports.clock.nowMs(),
      });
      }
      return pass({ cleaned });
    }
    case "anti_goodhart_guard": {
      let scope: readonly string[] = ctx.exec.allowedScope;
      if (operation.scopeFrom) {
        const resolved = readConditionPath(ctx.state.values, operation.scopeFrom);
        if (!Array.isArray(resolved)) return failure("anti_goodhart_scope_missing");
        scope = asStringArray(resolved).filter((value) => value.trim().length > 0);
        if (scope.length === 0) return failure("anti_goodhart_scope_missing");
      }
      const justifications = operation.justificationsFrom
        ? asStringArray(readConditionPath(ctx.state.values, operation.justificationsFrom))
        : [];
      const baseSha = operation.base === "run_base" ? run.baseSha : run.activeCheckpointSha;
      if (!baseSha) return failure("anti_goodhart_anchor_missing");
      const guard = await ctx.ports.host.evaluateAntiGoodhart({
        repoPath,
        base: operation.base,
        baseSha,
        scopeGlobs: [...scope],
        justifications: [...justifications],
        protectedGlobs: [...run.policy.protectedGlobs],
      });
      return guard.ok
        ? pass({ scannedFiles: guard.scannedFiles, violations: [] })
        : failure("anti_goodhart_violation", guard.violations);
    }
    case "openspec_op": {
      const changeId = readConditionPath(
        ctx.state.values,
        operation.changeIdFrom,
      );
      if (changeId === undefined || changeId === null || String(changeId) === "") {
        return failure("openspec_change_missing");
      }
      if (node.executionMode === "async_host_job") {
        const job = await ctx.ports.host.hostJobStart({
          repoPath,
          runId: run.id,
          nodeExecId: ctx.exec.id,
          kind: "openspec",
        payload: { op: operation.op, changeId: String(changeId) },
      });
        let status = await ctx.ports.host.hostJobPoll({ jobId: job.jobId });
        for (let poll = 0; status.status === "running" && poll < 240; poll += 1) {
        await ctx.ports.clock.sleep(500);
        status = await ctx.ports.host.hostJobPoll({ jobId: job.jobId });
        }
        if (status.status === "running" || status.status === "cancelled") {
        await ctx.ports.host.hostJobCancel({ jobId: job.jobId });
        return failure(`host_job_${status.status}`, { jobId: job.jobId });
        }
        return status.exitCode === 0
          ? pass({ jobId: job.jobId, status: status.status })
          : failure(`host_job_${status.status}`, {
              jobId: job.jobId,
        outputTail: status.outputTail,
      });
      }
      const response = await ctx.ports.host.openspecOp({
        repoPath,
        op: operation.op,
        changeId: String(changeId),
      });
      return response.ok
        ? pass({ archivedPath: response.archivedPath, op: operation.op })
        : failure(`openspec_${operation.op}_failed`);
    }
    default:
      return failure("unsupported_host_operation");
  }
}
