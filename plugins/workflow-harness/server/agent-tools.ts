import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { WORKFLOW_ACTION_NAMES, workflowHarnessRpcContract, type WorkflowActionName } from "../lib/contracts.ts";
import {
  BlockingSeveritySchema, FindingSeveritySchema, GateTierSchema, PhaseStatusSchema,
  ReasoningLevelSchema, ReviewVerdictOutputSchema, SessionStatusSchema, TierScopeSchema,
} from "../lib/domain-types.ts";
import { GateCommandsSchema } from "../lib/policy-schema.ts";
import { agentCallerContext, executeAction, rpcCallerContext, type WorkflowActionRuntime } from "./action-router.ts";
import {
  formatCatalog, formatFindings, formatGateLedger, formatReviewRound,
  formatSessionDetail, formatSessionList, spillPayload,
  type CatalogSection, type OutputFormat,
} from "./agent-format.ts";
import { formatResourceCatalog, resolveImplicitTarget, toolErrorText } from "./tool-target.ts";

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
                ...(!input.sessionId && (input.repoPath ?? target.repoPath) ? { repoPath: input.repoPath ?? target.repoPath } : {}),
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
              }, caller) as {
                session: { sessionId: string; status: string }; audit: { auditStatus: string };
                cancelledReviewRoundIds?: string[]; warnings?: string[];
              };
              return [
                `session: ${res.session.sessionId} [${res.session.status}] audit=${res.audit.auditStatus}`,
                ...(res.cancelledReviewRoundIds?.length ? [`cancelled_reviews: ${res.cancelledReviewRoundIds.join(", ")}`] : []),
                ...(res.warnings?.length ? res.warnings.map((w) => `warn: ${w}`) : []),
              ].join("\n");
            }
            case "playbooks":
            case "packs":
              return await formatResourceCatalog(runtime, input.action, target, input.query, format, caller, dataDir());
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
                ...(input.query ? { query: input.query } : {}),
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
              const res = await executeAction(runtime, "gate.detect", {
                repoPath: target.repoPath,
                ...(target.projectId ? { projectId: target.projectId } : {}),
              }, caller) as {
                fast: string[]; milestone: string[]; holdout: string[]; detectedFrom: string[];
                configured?: { fast: string[]; milestone: string[]; holdout: string[] };
              };
              const cfg = res.configured;
              return [
                ...(cfg ? [`configured: fast=${cfg.fast.join(" && ") || "-"} | milestone=${cfg.milestone.join(" && ") || "-"} | holdout=${cfg.holdout.join(" && ") || "-"}`] : []),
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
              return `session: ${res.sessionId} waited=${res.waited}\n${formatGateLedger(res.ledger, format, dataDir())}${!res.waited ? "\nhint: background gate running; end turn and wait for [wh_gate] wakeup (no need to poll)" : ""}`;
            }
            case "status": {
              if (!input.sessionId && !input.ledgerId) return "Error (MISSING_ARGS): pass sessionId or ledgerId.";
              const res = await executeAction(runtime, "gate.status", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.ledgerId ? { ledgerId: input.ledgerId } : {}),
                ...(input.tier ? { tier: input.tier } : {}),
              }, caller) as { latest: Parameters<typeof formatGateLedger>[0] | null; ledgers: unknown[] };
              if (!res.latest) return `gates(0): none recorded for ${input.sessionId ?? input.ledgerId}`;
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
        action: z.enum(["start", "status", "cancel", "findings", "dispute"]),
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
        softTimeoutMin: z.number().int().min(1).max(240).optional(),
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
                ...(input.softTimeoutMin !== undefined ? { softTimeoutMin: input.softTimeoutMin } : {}),
                ...target,
              }, caller) as { sessionId: string; round: Parameters<typeof formatReviewRound>[0] };
              return `session: ${res.sessionId}\n${formatReviewRound(res.round, format, dataDir())}`;
            }
            case "status": {
              if (!input.sessionId && !input.roundId) return "Error (MISSING_ARGS): pass sessionId or roundId.";
              const res = await executeAction(runtime, "review.status", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.roundId ? { roundId: input.roundId } : {}),
              }, caller) as { latest: Parameters<typeof formatReviewRound>[0] | null };
              if (!res.latest) return `reviews(0): none started for ${input.sessionId ?? input.roundId}`;
              return formatReviewRound(res.latest, format, dataDir());
            }
            case "cancel": {
              if (!input.roundId) return "Error (MISSING_ROUND): cancel requires roundId.";
              const res = await executeAction(runtime, "review.cancel", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                roundId: input.roundId,
                ...(input.reason ? { reason: input.reason } : {}),
              }, caller) as { round: Parameters<typeof formatReviewRound>[0] };
              return formatReviewRound(res.round, format, dataDir());
            }
            case "findings": {
              if (!input.sessionId) return "Error (MISSING_SESSION): pass sessionId.";
              const res = await executeAction(runtime, "review.findings", {
                sessionId: input.sessionId,
                ...(input.findingKey ? { findingKey: input.findingKey } : {}),
                ...(input.statusFilter ? { status: input.statusFilter } : {}),
                ...(input.severity ? { severity: input.severity } : {}),
                ...(input.limit ? { limit: input.limit } : {}),
                ...(input.offset ? { offset: input.offset } : {}),
              }, caller) as {
                findings: Parameters<typeof formatFindings>[0]; total: number;
                openP0: number; openP1: number; openP2: number; openP3: number;
              };
              return formatFindings(res.findings, { ...res, total: res.total }, format, dataDir(), { findingKey: input.findingKey });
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
        action: z.enum(["checkpoint", "rollback", "worktree_create", "worktree_list", "worktree_merge", "worktree_cleanup", "commit"]),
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
        format: FormatSchema,
        ...TargetFields,
      }),
      execute: async (input, ctx) => {
        try {
          const caller = agentCallerContext({ threadId: ctx.threadId, projectId: ctx.projectId });
          const target = await resolveImplicitTarget(bb, runtime, ctx, input);
          const format: OutputFormat = input.format ?? "concise";
          const out = (text: string, data: unknown) => format === "detailed" ? `${text}\n${spillPayload(data, dataDir(), `workspace-${input.action}`)}` : text;
          switch (input.action) {
            case "checkpoint": {
              const res = await executeAction(runtime, "workspace.checkpoint", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.label ? { label: input.label } : {}),
                ...target,
              }, caller) as { sessionId: string; sha: string };
              return out(`checkpoint: session=${res.sessionId} sha=${res.sha.slice(0, 8)}`, res);
            }
            case "rollback": {
              if (!input.sessionId) return "Error (MISSING_SESSION): rollback requires sessionId.";
              const res = await executeAction(runtime, "workspace.rollback", {
                sessionId: input.sessionId,
                ...(input.targetSha ? { targetSha: input.targetSha } : {}),
              }, caller) as { headSha: string };
              return out(`rollback: head=${res.headSha.slice(0, 8)}`, res);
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
              return out(`worktree: ${res.worktree.id} session=${res.sessionId} branch=${res.worktree.branch}\npath: ${res.worktree.path}\nhint: snapshot sandbox outside BB environments (prefer BB --new-environment worktree for parallel lanes); run wh_workspace(action="worktree_cleanup") after merge`, res);
            }
            case "worktree_list": {
              const res = await executeAction(runtime, "workspace.worktree_list", {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...target,
              }, caller) as { sessionId: string; worktrees: { id: string; label: string; state: string; branch: string; path: string }[] };
              return out([
                `worktrees[${res.worktrees.length}]{id,label,state,branch,path}:`,
                ...res.worktrees.map((w) => `  ${w.id} | ${w.label} | ${w.state} | ${w.branch} | ${w.path}`),
              ].join("\n"), res);
            }
            case "worktree_merge": {
              if (!input.sessionId || !input.worktreeId) return "Error (MISSING_ARGS): worktree_merge requires sessionId and worktreeId.";
              const res = await executeAction(runtime, "workspace.worktree_merge", {
                sessionId: input.sessionId,
                worktreeId: input.worktreeId,
                ...(input.message ? { message: input.message } : {}),
                ...(input.strategy ? { strategy: input.strategy } : {}),
              }, caller) as { merged: boolean; headSha: string | null; conflicts: string[] };
              return out(`merge: merged=${res.merged} head=${res.headSha?.slice(0, 8) ?? "-"}${res.conflicts.length ? ` conflicts=${res.conflicts.join(",")}` : ""}`, res);
            }
            case "worktree_cleanup": {
              if (!input.sessionId || !input.worktreeId) return "Error (MISSING_ARGS): worktree_cleanup requires sessionId and worktreeId.";
              const res = await executeAction(runtime, "workspace.worktree_cleanup", {
                sessionId: input.sessionId, worktreeId: input.worktreeId,
                ...(input.deleteBranch !== undefined ? { deleteBranch: input.deleteBranch } : {}),
              }, caller) as { cleaned: boolean; branchDeleted: boolean };
              return out(`cleanup: cleaned=${res.cleaned} branchDeleted=${res.branchDeleted}`, res);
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
              return out(`commit: sha=${res.sha.slice(0, 8)} gate=${res.gateLedgerId} audit=${res.auditStatus}${res.paths.length ? ` paths=${res.paths.join(",")}` : ""}`, res);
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
        output: z.union([ReviewVerdictOutputSchema, z.looseObject({}), z.string().min(2)]),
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
