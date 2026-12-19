import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { WORKFLOW_ACTION_NAMES, workflowHarnessRpcContract, type WorkflowActionName } from "../lib/contracts.ts";
import {
  BlockingSeveritySchema, FindingSeveritySchema, GateTierSchema, PhaseStatusSchema,
  ReasoningLevelSchema, SessionStatusSchema, TierScopeSchema,
} from "../lib/domain-types.ts";
import { GateCommandsSchema } from "../lib/policy-schema.ts";
import { agentCallerContext, executeAction, rpcCallerContext, WorkflowActionError, type WorkflowActionRuntime } from "./action-router.ts";
import {
  formatCatalog, formatFindings, formatGateLedger, formatPlaybooks,
  formatReviewRound, formatSessionDetail, formatSessionList, formatSkillPacks,
  type CatalogSection, type OutputFormat,
} from "./agent-format.ts";
import { resolveRunTarget } from "./run-target.ts";

/**
 * 4+1 Agent-First Tools following `docs/AGENT_TOOL_DESIGN.md`:
 *   Normal threads: `wh_session`, `wh_gate`, `wh_review`, `wh_workspace`
 *   Blind review seats: ONLY `wh_submit_review`
 */

const FormatSchema = z.enum(["concise", "detailed"]).optional();
const TargetFields = {
  projectId: z.string().trim().min(1).max(160).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
};

function toolErrorText(error: unknown): string {
  if (error instanceof WorkflowActionError) return `Error (${error.code}): ${error.message}`;
  return `Error: ${error instanceof Error ? error.message : String(error)}`;
}

async function resolveImplicitTarget(bb: BbPluginApi, runtime: WorkflowActionRuntime, ctx: { readonly projectId?: string | null }, override: { readonly projectId?: string | undefined; readonly repoPath?: string | undefined; readonly sessionId?: string | undefined }) {
  const projectId = override.projectId ?? ctx.projectId ?? runtime.getDefaultProjectKey() ?? undefined;
  // A bound session already owns its repoPath. Never let another thread's last
  // repo silently override it unless the caller named one explicitly.
  if (override.sessionId && !override.repoPath) {
    return projectId ? { projectId, projectKey: projectId } : {};
  }
  let repoPath = override.repoPath ?? runtime.getDefaultRepoPath() ?? undefined;
  if (!repoPath && projectId) {
    try {
      const target = await resolveRunTarget(bb, { projectId }, async () => "host_unresolved");
      if (target.environmentPath) repoPath = target.environmentPath;
    } catch { /* let service return a clean hint */ }
  }
  return {
    ...(projectId ? { projectId, projectKey: projectId } : {}),
    ...(repoPath ? { repoPath } : {}),
  };
}

export function createWorkflowActionExecutor(runtime: WorkflowActionRuntime) {
  function registerRpc(bb: BbPluginApi): void {
    const handlers = Object.fromEntries(
      WORKFLOW_ACTION_NAMES.map((name: WorkflowActionName) => [
        `wh.${name}`,
        async (input: unknown, ctx: { readonly experimental_caller?: unknown }) =>
          executeAction(runtime, name, input, rpcCallerContext(ctx?.experimental_caller === "client")),
      ]),
    );
    bb.rpc.register(workflowHarnessRpcContract as never, handlers as never);
  }

  function registerTools(bb: BbPluginApi): void {
    const dataDir = () => runtime.getDataDir();

    // Tool 1: wh_session
    bb.agents.registerTool({
      name: "wh_session",
      description: "Manage workflow sessions, playbooks, skill packs, phases, decisions, and live BB catalog. Call status first after /compact or restart.",
      parameters: z.strictObject({
        action: z.enum(["start", "status", "list", "advance", "decision", "finish", "catalog", "playbooks", "packs"]),
        sessionId: z.string().trim().min(1).max(64).optional(),
        title: z.string().trim().min(1).max(200).optional(),
        task: z.string().trim().min(1).max(16_000).optional(),
        playbookId: z.string().trim().min(1).max(64).optional(),
        playbookScope: TierScopeSchema.optional(),
        phaseId: z.string().trim().min(1).max(48).optional(),
        phaseStatus: PhaseStatusSchema.optional(),
        note: z.string().trim().max(4000).optional(),
        decisionKey: z.string().trim().min(1).max(120).optional(),
        decisionValue: z.string().trim().max(4000).optional(),
        finishStatus: z.enum(["completed", "abandoned", "paused"]).optional(),
        sessionStatus: SessionStatusSchema.optional(),
        sections: z.array(z.enum(["projects", "providers", "skills", "openspec"])).max(4).optional(),
        query: z.string().trim().max(120).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        format: FormatSchema,
        ...TargetFields,
      }),
      execute: async (input, ctx) => {
        try {
          const caller = agentCallerContext({ threadId: ctx.threadId, projectId: ctx.projectId });
          const target = await resolveImplicitTarget(bb, runtime, ctx, input);
          const format: OutputFormat = input.format ?? "concise";
          switch (input.action) {
            case "start": {
              if (!input.task) return 'Error (MISSING_TASK): pass task="..." when action="start".';
              const res = await executeAction(runtime, "session.start", {
                task: input.task,
                ...(input.title ? { title: input.title } : {}),
                ...(input.playbookId ? { playbookId: input.playbookId } : {}),
                ...(input.playbookScope ? { playbookScope: input.playbookScope } : {}),
                ...(input.phaseId ? { phaseId: input.phaseId } : {}),
                ...target,
              }, caller) as { session: { sessionId: string; status: string; activePhaseId: string | null }; routingSkill: string | null; audit: { auditStatus: string } };
              return [
                `session: ${res.session.sessionId} [${res.session.status}] audit=${res.audit.auditStatus} phase=${res.session.activePhaseId ?? "-"}`,
                ...(res.routingSkill ? ["", res.routingSkill] : []),
              ].join("\n");
            }
            case "status": {
              const res = await executeAction(runtime, "session.status", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
              }, caller);
              return formatSessionDetail(res as never, format, dataDir());
            }
            case "list": {
              const res = await executeAction(runtime, "session.list", {
                ...(target.projectId ? { projectId: target.projectId } : {}),
                ...(input.sessionStatus ? { status: input.sessionStatus } : {}),
                ...(input.limit ? { limit: input.limit } : { limit: 20 }),
              }, caller);
              return formatSessionList(res as never);
            }
            case "advance": {
              if (!input.sessionId || !input.phaseId) return 'Error (MISSING_ARGS): advance requires sessionId and phaseId.';
              const res = await executeAction(runtime, "session.advance", {
                sessionId: input.sessionId,
                phaseId: input.phaseId,
                ...(input.phaseStatus ? { status: input.phaseStatus } : {}),
                ...(input.note ? { note: input.note } : {}),
              }, caller) as { session: { sessionId: string; activePhaseId: string | null }; activePhaseGuidance: string | null };
              return `session: ${res.session.sessionId} active_phase=${res.session.activePhaseId ?? "-"}${res.activePhaseGuidance ? `\nguidance: ${res.activePhaseGuidance}` : ""}`;
            }
            case "decision": {
              if (!input.sessionId || !input.decisionKey || !input.decisionValue) return 'Error (MISSING_ARGS): decision requires sessionId, decisionKey, and decisionValue.';
              await executeAction(runtime, "session.decision", {
                sessionId: input.sessionId, key: input.decisionKey, value: input.decisionValue,
                ...(input.note ? { reason: input.note } : {}),
              }, caller);
              return `decision saved: ${input.decisionKey}=${input.decisionValue}`;
            }
            case "finish": {
              if (!input.sessionId || !input.finishStatus) return 'Error (MISSING_ARGS): finish requires sessionId and finishStatus.';
              const res = await executeAction(runtime, "session.finish", {
                sessionId: input.sessionId, status: input.finishStatus,
                ...(input.note ? { summary: input.note } : {}),
              }, caller) as { session: { sessionId: string; status: string }; audit: { auditStatus: string } };
              return `session: ${res.session.sessionId} [${res.session.status}] audit=${res.audit.auditStatus}`;
            }
            case "playbooks": {
              const res = await executeAction(runtime, "playbook.list", {
                ...(target.projectKey ? { projectKey: target.projectKey } : {}),
                ...(target.repoPath ? { repoPath: target.repoPath } : {}),
              }, caller);
              return formatPlaybooks(res as never);
            }
            case "packs": {
              const res = await executeAction(runtime, "skill_pack.list", {
                ...(target.projectKey ? { projectKey: target.projectKey } : {}),
                ...(target.repoPath ? { repoPath: target.repoPath } : {}),
              }, caller);
              return formatSkillPacks(res as never);
            }
            case "catalog": {
              const res = await executeAction(runtime, "catalog.list", {
                ...(target.projectId ? { projectId: target.projectId } : {}),
                ...(target.repoPath ? { repoPath: target.repoPath } : {}),
                ...(input.sections ? { sections: input.sections } : {}),
                ...(input.query ? { skillQuery: input.query } : {}),
                compact: format === "concise",
              }, caller);
              return formatCatalog(res as never, {
                ...(input.sections ? { sections: input.sections as CatalogSection[] } : {}),
                format,
                ...(target.projectId ? { projectId: target.projectId } : {}),
                dataDir: dataDir(),
              });
            }
          }
        } catch (error) {
          return toolErrorText(error);
        }
      },
    });

    // Tool 2: wh_gate
    bb.agents.registerTool({
      name: "wh_gate",
      description: "Run host-verified project gate commands, inspect gate ledgers, detect repo scripts, or set project gate commands (never global floor).",
      parameters: z.strictObject({
        action: z.enum(["run", "status", "detect", "set_project_gates"]),
        sessionId: z.string().trim().min(1).max(64).optional(),
        ledgerId: z.string().trim().min(1).max(96).optional(),
        tier: GateTierSchema.optional(),
        waitSec: z.number().int().min(1).max(60).optional(),
        timeoutSec: z.number().int().min(10).max(21_600).optional(),
        gates: GateCommandsSchema.optional(),
        format: FormatSchema,
        ...TargetFields,
      }),
      execute: async (input, ctx) => {
        try {
          const caller = agentCallerContext({ threadId: ctx.threadId, projectId: ctx.projectId });
          const target = await resolveImplicitTarget(bb, runtime, ctx, input);
          const format: OutputFormat = input.format ?? "concise";
          switch (input.action) {
            case "detect": {
              if (!target.repoPath) return "Error (REPO_PATH_REQUIRED): run inside a project thread or pass repoPath.";
              const res = await executeAction(runtime, "gate.detect", { repoPath: target.repoPath }, caller) as {
                fast: string[]; milestone: string[]; holdout: string[]; detectedFrom: string[];
              };
              return [
                `detected(${res.detectedFrom.join(",") || "none"}):`,
                `fast: ${res.fast.join(" && ") || "-"}`,
                `milestone: ${res.milestone.join(" && ") || "-"}`,
                `holdout: ${res.holdout.join(" && ") || "-"}`,
              ].join("\n");
            }
            case "set_project_gates": {
              if (!target.projectId) return "Error (PROJECT_ID_REQUIRED): run inside a project thread or pass projectId.";
              if (!input.gates) return "Error (MISSING_GATES): pass gates={fast:[...],milestone:[...]}.";
              await executeAction(runtime, "policy.update", {
                scope: "project",
                projectId: target.projectId,
                project: { gates: input.gates },
              }, caller);
              return `project gates updated for ${target.projectId}`;
            }
            case "run": {
              if (!input.tier) return 'Error (MISSING_TIER): pass tier="fast"|"milestone"|"holdout".';
              const res = await executeAction(runtime, "gate.run", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                tier: input.tier,
                ...(input.waitSec ? { waitSec: input.waitSec } : {}),
                ...(input.timeoutSec ? { timeoutSec: input.timeoutSec } : {}),
                ...target,
              }, caller) as { sessionId: string; ledger: Parameters<typeof formatGateLedger>[0]; waited: boolean };
              return `session: ${res.sessionId} waited=${res.waited}\n${formatGateLedger(res.ledger, format, dataDir())}`;
            }
            case "status": {
              if (!input.sessionId) return "Error (MISSING_SESSION): pass sessionId.";
              const res = await executeAction(runtime, "gate.status", {
                sessionId: input.sessionId,
                ...(input.ledgerId ? { ledgerId: input.ledgerId } : {}),
                ...(input.tier ? { tier: input.tier } : {}),
              }, caller) as { latest: Parameters<typeof formatGateLedger>[0] | null; ledgers: unknown[] };
              if (!res.latest) return `gates(0): none recorded for ${input.sessionId}`;
              return formatGateLedger(res.latest, format, dataDir());
            }
          }
        } catch (error) {
          return toolErrorText(error);
        }
      },
    });

    // Tool 3: wh_review (P0 waive structurally omitted)
    bb.agents.registerTool({
      name: "wh_review",
      description: "Launch heterogeneous read-only blind reviews, inspect rounds/findings, or open one evidence-backed dispute. Waiving P0 is UI-only.",
      parameters: z.strictObject({
        action: z.enum(["start", "status", "findings", "dispute"]),
        sessionId: z.string().trim().min(1).max(64).optional(),
        roundId: z.string().trim().min(1).max(96).optional(),
        seats: z.array(z.string().trim().min(1).max(120)).min(1).max(6).optional(),
        profile: z.string().trim().min(1).max(48).optional(),
        model: z.string().trim().min(1).max(200).optional(),
        providerId: z.string().trim().min(1).max(120).optional(),
        reasoningLevel: ReasoningLevelSchema.optional(),
        diffBaseRef: z.string().trim().min(1).max(200).optional(),
        minBlockingSeverity: BlockingSeveritySchema.optional(),
        heterogeneity: z.enum(["prefer", "require", "none"]).optional(),
        skills: z.array(z.string().trim().min(1).max(200)).max(16).optional(),
        instructions: z.string().trim().max(4000).optional(),
        statusFilter: z.enum(["open", "waived", "closed", "all"]).optional(),
        severity: FindingSeveritySchema.optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).max(10_000).optional(),
        findingKey: z.string().trim().min(1).max(128).optional(),
        reason: z.string().trim().min(8).max(4000).optional(),
        format: FormatSchema,
        ...TargetFields,
      }),
      execute: async (input, ctx) => {
        try {
          const caller = agentCallerContext({ threadId: ctx.threadId, projectId: ctx.projectId });
          const target = await resolveImplicitTarget(bb, runtime, ctx, input);
          const format: OutputFormat = input.format ?? "concise";
          switch (input.action) {
            case "start": {
              const res = await executeAction(runtime, "review.start", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.seats ? { seats: input.seats } : {}),
                ...(input.profile ? { profile: input.profile } : {}),
                ...(input.model ? { model: input.model } : {}),
                ...(input.providerId ? { providerId: input.providerId } : {}),
                ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}),
                ...(input.diffBaseRef ? { diffBaseRef: input.diffBaseRef } : {}),
                ...(input.minBlockingSeverity ? { minBlockingSeverity: input.minBlockingSeverity } : {}),
                ...(input.heterogeneity ? { heterogeneity: input.heterogeneity } : {}),
                ...(input.skills ? { skills: input.skills } : {}),
                ...(input.instructions ? { instructions: input.instructions } : {}),
                ...target,
              }, caller) as { sessionId: string; round: Parameters<typeof formatReviewRound>[0] };
              return `session: ${res.sessionId}\n${formatReviewRound(res.round, format, dataDir())}`;
            }
            case "status": {
              if (!input.sessionId) return "Error (MISSING_SESSION): pass sessionId.";
              const res = await executeAction(runtime, "review.status", {
                sessionId: input.sessionId,
                ...(input.roundId ? { roundId: input.roundId } : {}),
              }, caller) as { latest: Parameters<typeof formatReviewRound>[0] | null };
              if (!res.latest) return `reviews(0): none started for ${input.sessionId}`;
              return formatReviewRound(res.latest, format, dataDir());
            }
            case "findings": {
              if (!input.sessionId) return "Error (MISSING_SESSION): pass sessionId.";
              const res = await executeAction(runtime, "review.findings", {
                sessionId: input.sessionId,
                ...(input.statusFilter ? { status: input.statusFilter } : {}),
                ...(input.severity ? { severity: input.severity } : {}),
                ...(input.limit ? { limit: input.limit } : {}),
                ...(input.offset ? { offset: input.offset } : {}),
              }, caller) as {
                findings: Parameters<typeof formatFindings>[0]; total: number;
                openP0: number; openP1: number; openP2: number; openP3: number;
              };
              return formatFindings(res.findings, { ...res, total: res.total }, format, dataDir());
            }
            case "dispute": {
              if (!input.sessionId || !input.findingKey || !input.reason) {
                return "Error (MISSING_ARGS): dispute requires sessionId, findingKey, and reason (>=8 chars).";
              }
              const res = await executeAction(runtime, "review.dispute", {
                sessionId: input.sessionId, findingKey: input.findingKey, reason: input.reason,
              }, caller) as { finding: { findingKey: string; disputeCount: number } };
              return `dispute recorded: ${res.finding.findingKey} (disputeCount=${res.finding.disputeCount})`;
            }
          }
        } catch (error) {
          return toolErrorText(error);
        }
      },
    });

    // Tool 4: wh_workspace (never pushes)
    bb.agents.registerTool({
      name: "wh_workspace",
      description: "Manage checkpoints, rollback, isolated worktrees, and guarded local-only commits (never git push).",
      parameters: z.strictObject({
        action: z.enum(["checkpoint", "rollback", "worktree_create", "worktree_merge", "worktree_cleanup", "commit"]),
        sessionId: z.string().trim().min(1).max(64).optional(),
        label: z.string().trim().min(1).max(120).optional(),
        targetSha: z.string().trim().min(7).max(64).optional(),
        worktreeId: z.string().trim().min(1).max(96).optional(),
        baseRef: z.string().trim().min(1).max(200).optional(),
        seedMode: z.enum(["head", "working_tree_snapshot"]).optional(),
        strategy: z.enum(["reverse_merge_self_heal", "fail_fast"]).optional(),
        deleteBranch: z.boolean().optional(),
        message: z.string().trim().min(1).max(4000).optional(),
        paths: z.array(z.string().trim().min(1).max(512)).max(256).optional(),
        requireGateTier: GateTierSchema.optional(),
        requireZeroBlockingFindings: z.boolean().optional(),
        ...TargetFields,
      }),
      execute: async (input, ctx) => {
        try {
          const caller = agentCallerContext({ threadId: ctx.threadId, projectId: ctx.projectId });
          const target = await resolveImplicitTarget(bb, runtime, ctx, input);
          switch (input.action) {
            case "checkpoint": {
              const res = await executeAction(runtime, "workspace.checkpoint", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.label ? { label: input.label } : {}),
                ...target,
              }, caller) as { sessionId: string; sha: string };
              return `checkpoint: session=${res.sessionId} sha=${res.sha.slice(0, 8)}`;
            }
            case "rollback": {
              if (!input.sessionId) return "Error (MISSING_SESSION): rollback requires sessionId.";
              const res = await executeAction(runtime, "workspace.rollback", {
                sessionId: input.sessionId,
                ...(input.targetSha ? { targetSha: input.targetSha } : {}),
              }, caller) as { headSha: string };
              return `rollback: head=${res.headSha.slice(0, 8)}`;
            }
            case "worktree_create": {
              if (!input.label) return "Error (MISSING_LABEL): worktree_create requires label.";
              const res = await executeAction(runtime, "workspace.worktree_create", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                label: input.label,
                ...(input.baseRef ? { baseRef: input.baseRef } : {}),
                ...(input.seedMode ? { seedMode: input.seedMode } : {}),
                ...target,
              }, caller) as { sessionId: string; worktree: { id: string; branch: string; path: string } };
              return `worktree: ${res.worktree.id} session=${res.sessionId} branch=${res.worktree.branch}\npath: ${res.worktree.path}\nhint: plugin-managed worktree lives outside BB environments; run commands with absolute paths`;
            }
            case "worktree_merge": {
              if (!input.sessionId || !input.worktreeId) return "Error (MISSING_ARGS): worktree_merge requires sessionId and worktreeId.";
              const res = await executeAction(runtime, "workspace.worktree_merge", {
                sessionId: input.sessionId,
                worktreeId: input.worktreeId,
                ...(input.message ? { message: input.message } : {}),
                ...(input.strategy ? { strategy: input.strategy } : {}),
              }, caller) as { merged: boolean; headSha: string | null; conflicts: string[] };
              return `merge: merged=${res.merged} head=${res.headSha?.slice(0, 8) ?? "-"}${res.conflicts.length ? ` conflicts=${res.conflicts.join(",")}` : ""}`;
            }
            case "worktree_cleanup": {
              if (!input.sessionId || !input.worktreeId) return "Error (MISSING_ARGS): worktree_cleanup requires sessionId and worktreeId.";
              const res = await executeAction(runtime, "workspace.worktree_cleanup", {
                sessionId: input.sessionId, worktreeId: input.worktreeId,
                ...(input.deleteBranch !== undefined ? { deleteBranch: input.deleteBranch } : {}),
              }, caller) as { cleaned: boolean; branchDeleted: boolean };
              return `cleanup: cleaned=${res.cleaned} branchDeleted=${res.branchDeleted}`;
            }
            case "commit": {
              if (!input.message) return "Error (MISSING_MESSAGE): commit requires message.";
              const res = await executeAction(runtime, "workspace.commit", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                message: input.message,
                ...(input.paths ? { paths: input.paths } : {}),
                ...(input.requireGateTier ? { requireGateTier: input.requireGateTier } : {}),
                ...(input.requireZeroBlockingFindings !== undefined ? { requireZeroBlockingFindings: input.requireZeroBlockingFindings } : {}),
                ...target,
              }, caller) as { sha: string; gateLedgerId: string; auditStatus: string; paths: string[] };
              return `commit: sha=${res.sha.slice(0, 8)} gate=${res.gateLedgerId} audit=${res.auditStatus}${res.paths.length ? ` paths=${res.paths.join(",")}` : ""}`;
            }
          }
        } catch (error) {
          return toolErrorText(error);
        }
      },
    });

    // Tool +1: wh_submit_review (mounted ONLY on managed blind-review child threads)
    bb.agents.registerTool({
      name: "wh_submit_review",
      description: "Submit a fenced blind-review verdict. Available exclusively to managed blind-review seat threads.",
      parameters: z.strictObject({
        roundId: z.string().trim().min(1).max(96),
        seatKey: z.string().trim().min(1).max(64),
        fence: z.number().int().min(1),
        output: z.unknown(),
      }),
      execute: async (input, ctx) => {
        const result = await runtime.reviews.submitReview({
          callerThreadId: ctx.threadId ?? "",
          roundId: input.roundId,
          seatKey: input.seatKey,
          fence: input.fence,
          output: input.output,
        });
        return JSON.stringify(result);
      },
    });
  }

  return {
    registerRpc,
    registerTools,
    executeAction: (actionName: string, input: unknown, caller: Parameters<typeof executeAction>[3]) =>
      executeAction(runtime, actionName, input, caller),
  };
}
