import { readConditionPath, type HostExecNodeSpec } from "../../lib/graph-ir.ts";
import type { z } from "zod";
import type * as HostSchemas from "../../lib/host-schemas.ts";

type ProbeRequest = z.infer<typeof HostSchemas.readOnlyProbeSchema>;
import { verifyMutation } from "../mutation-gate.ts";
import type { WorkflowArtifactRecord } from "../ports.ts";
import { nodeOutputAt } from "../state.ts";
import {
  failure,
  pass,
  type ExecutorContext,
  type ExecutorOutcome,
} from "./types.ts";

/**
 * Host-executed work: gates, probes, git, worktrees, anti-goodhart, OpenSpec.
 *
 * This executor is where "the model said it passed" becomes a host-owned
 * ledger. `project_gates` records the exact command set, the executed count, and
 * the tree fingerprint; the MutationGate re-reads all three before any HEAD
 * write. Long OpenSpec work goes through `hostJobStart/Poll/Cancel` so a slow
 * archive never pins a 30-minute RPC open.
 */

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
    updatedAt: ctx.ports.clock.nowMs(),
  };
}

function gateProofOutput(
  ledger: unknown,
  commands: readonly string[],
): Record<string, unknown> {
  return { ledger, commands: [...commands], executedCount: commands.length };
}

interface ProbeGroup {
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
    if (Array.isArray((entry as { probes?: unknown }).probes)) {
      const probes = (entry as { probes: unknown[] }).probes.map((probe) =>
        typeof probe === "string"
          ? { probeKey: probe.slice(0, 40), command: probe }
          : (probe as ProbeRequest),
      );
      const worktreePath = (entry as { worktreePath?: unknown }).worktreePath;
      groups.push({
        worktreePath: typeof worktreePath === "string" ? worktreePath : null,
        probes,
      });
      continue;
    }
    groups.push({ worktreePath: null, probes: [entry as ProbeRequest] });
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
      // The ledger is host-owned and returned synchronously on purpose: an
      // async job cannot hand back a verifiable ledger, and a gate proof is
      // exactly the thing that must not be reconstructed from a log tail.
      const executed = await ctx.ports.host.executeProjectGates({
        repoPath,
        runId: run.id,
        nodeExecId: ctx.exec.id,
        tier: operation.tier,
        commands,
        timeoutSec: node.timeoutSec ?? 900,
      });
      const proof = gateProofOutput(executed.ledger, commands);
      return {
        status: executed.ledger.exitCode === 0 && !executed.ledger.timedOut ? "passed" : "failed",
        output: proof,
        ...(executed.ledger.exitCode === 0 && !executed.ledger.timedOut
          ? {}
          : { error: `gate_failed: exit ${executed.ledger.exitCode}` }),
        executedCount: commands.length,
        artifacts: [
          artifact(ctx, "gate_ledger", `${node.id}:${ctx.visitIndex}`, proof),
        ],
      };
    }

    case "read_only_probes": {
      const source = nodeOutputAt(ctx.state, operation.probesFrom.nodeId, "latest");
      const picked = readConditionPath(source, operation.probesFrom.path);
      const groups = normalizeProbeGroups(picked);
      if (!groups || groups.length === 0) {
        return failure("probes_unresolved");
      }
      const results = [];
      for (const group of groups) {
        const response = await ctx.ports.host.executeReadOnlyProbes({
          repoPath,
          ...(group.worktreePath ? { worktreePath: group.worktreePath } : {}),
          probes: [...group.probes],
        });
        for (const probe of response.probes) {
          results.push({ ...probe, worktreePath: group.worktreePath });
          if (probe.exitCode !== 0 || probe.timedOut) {
            return failure(`probe_failed: ${probe.probeKey}`, { results });
          }
        }
      }
      return pass({ probes: results, groups: groups.length });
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
        allowPaths: [...allowedScope],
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

      const decision = await verifyMutation(ctx.ports, {
        run,
        graph: ctx.state.graph,
        kind: "merge_selected_worktree",
        nodeId: node.id,
        allowedScope: ctx.exec.allowedScope,
        justifications: [`selected merge ${selectionKey}`],
        base: "run_base",
        checkoutLockToken: ctx.checkoutLockToken,
      });
      if (!decision.allowed) {
        return failure(`mutation_blocked: ${decision.code}`, {
          message: decision.message,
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
      return pass({ merged: true, selectionKey, headSha: merged.headSha });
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
      const scope = operation.scopeFrom
        ? asStringArray(
            readConditionPath(
              nodeOutputAt(ctx.state, node.id, "latest"),
              operation.scopeFrom,
            ),
          )
        : ctx.exec.allowedScope;
      const justifications = operation.justificationsFrom
        ? asStringArray(
            readConditionPath(
              nodeOutputAt(ctx.state, node.id, "latest"),
              operation.justificationsFrom,
            ),
          )
        : [];
      const guard = await ctx.ports.host.evaluateAntiGoodhart({
        repoPath,
        base: operation.base,
        scopeGlobs: [...scope],
        justifications: [...justifications],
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

