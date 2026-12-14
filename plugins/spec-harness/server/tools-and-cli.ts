import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  MODEL_STAGES,
  type ModelStage,
  type RunRecord,
  type Track,
  clarificationOptionSchema,
  modelStageSchema,
  trackSchema,
} from "../lib/schemas.ts";
import {
  findingClosureSchema,
  incomingFindingSchema,
  listBlockingFindings,
} from "./findings.ts";
import { moveCandidate } from "./model-router.ts";
import type { SpecHarnessRuntime } from "./runtime.ts";
import { plannedWaveInputSchema } from "./wave-dag.ts";

export const SPEC_HARNESS_TOOL_NAMES = [
  "spec_harness_status",
  "spec_harness_record_preflight",
  "spec_harness_submit_plan",
  "spec_harness_ask_clarification",
  "spec_harness_submit_wave",
  "spec_harness_submit_review",
  "spec_harness_propose_amendment",
] as const;

export const OPERATOR_TOOL_NAMES = [
  "spec_harness_status",
  "spec_harness_start_run",
  "spec_harness_control",
  "spec_harness_configure",
] as const;

function textResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

function assertOperatorChatCaller(runtime: SpecHarnessRuntime, threadId: string): void {
  const tid = threadId?.trim();
  if (
    !tid ||
    runtime.store.isManagedThread(tid) ||
    runtime.store.findRunByCurrentActiveThread(tid) ||
    runtime.store.findRunningWaveByThread(tid)
  ) {
    throw new Error(
      "Permission denied: Spec Harness managed execution threads cannot invoke operator control tools.",
    );
  }
}

function resolveRunIdForTool(
  runtime: SpecHarnessRuntime,
  explicitRunId: string | undefined,
  threadId: string,
  requireCurrentActive: boolean,
): string {
  if (explicitRunId?.trim()) return explicitRunId.trim();
  const byThread = requireCurrentActive
    ? runtime.store.findRunByCurrentActiveThread(threadId)
    : runtime.store.findRunByActiveThread(threadId);
  if (byThread) return byThread.id;
  throw new Error(
    `No active Spec Harness run is bound to thread ${threadId}. Pass runId explicitly or start a run first.`,
  );
}

function resolveOperatorTargetRunId(
  runtime: SpecHarnessRuntime,
  explicitRunId: string | undefined,
  projectId: string | undefined,
): string {
  if (explicitRunId?.trim()) return explicitRunId.trim();
  const all = runtime.store.listRuns(30);
  const scoped = projectId ? all.filter((r) => r.bbProjectId === projectId) : all;
  const active = scoped.filter((r) => r.status !== "completed");
  if (active.length === 1 && active[0]) {
    return active[0].id;
  }
  if (active.length > 1) {
    const list = active
      .slice(0, 6)
      .map((r) => `${r.id} (${r.changeId}, ${r.stage}/${r.status})`)
      .join("; ");
    throw new Error(
      `Multiple active Spec Harness runs exist in this project. Pass runId explicitly: ${list}`,
    );
  }
  if (scoped.length === 1 && scoped[0]) {
    return scoped[0].id;
  }
  throw new Error(
    "No active Spec Harness run found for this project. Start one with spec_harness_start_run or pass runId explicitly.",
  );
}

async function resolveCallerEnvironmentId(
  bb: BbPluginApi,
  threadId: string,
): Promise<string | null> {
  try {
    const thread = await bb.sdk.threads.get({ threadId });
    const raw = thread as { environment?: { id?: string | null } | null };
    return raw.environment?.id ?? null;
  } catch {
    return null;
  }
}

function summarizeRunDetail(detail: Awaited<ReturnType<SpecHarnessRuntime["getRunDetail"]>>) {
  const blocking = listBlockingFindings(detail.findings);
  return {
    runId: detail.run.id,
    projectName: detail.run.projectName,
    bbProjectId: detail.run.bbProjectId,
    changeId: detail.run.changeId,
    track: detail.run.track,
    stage: detail.run.stage,
    status: detail.run.status,
    planStatus: detail.run.planStatus,
    planSummary: detail.run.planSummary,
    reviewRound: detail.run.reviewRound,
    activeThreadId: detail.run.activeThreadId,
    activeModel: detail.run.activeModel
      ? `${detail.run.activeProviderId}/${detail.run.activeModel}`
      : null,
    effectiveConcurrency: detail.run.effectiveConcurrency,
    maxWaveConcurrency: detail.run.maxWaveConcurrency,
    blockedReason: detail.run.blockedReason,
    activeWave: detail.waves[detail.run.currentWaveIndex] ?? null,
    waves: detail.waves.map((w) => ({
      id: w.id,
      seq: w.seq,
      waveKey: w.waveKey,
      title: w.title,
      executionMode: w.executionMode,
      dependsOn: w.dependsOn,
      allowedScope: w.allowedScope,
      status: w.status,
      mergeStatus: w.mergeStatus,
      threadId: w.threadId,
      model: w.activeModel ? `${w.activeProviderId}/${w.activeModel}` : null,
      worktreePath: w.worktreePath,
      stalledAt: w.stalledAt,
    })),
    openBlockingFindings: blocking,
    pendingAmendments: detail.amendments.filter((a) => a.status === "pending"),
    pendingClarifications: detail.clarifications.filter((c) => c.status === "pending"),
    settledDecisions: detail.settledDecisions,
    reviewVotes: detail.reviewVotes.map((v) => ({
      id: v.id,
      round: v.reviewRound,
      slotIndex: v.slotIndex,
      model: `${v.providerId}/${v.model}`,
      vendorFamily: v.vendorFamily,
      lens: v.lens,
      status: v.status,
      verdict: v.verdict,
      findingsCount: v.findingsCount,
      threadId: v.threadId,
    })),
    checkpoints: detail.checkpoints.slice(0, 5).map((cp) => ({
      id: cp.id,
      waveId: cp.waveId,
      headSha: cp.headSha,
      restoredAt: cp.restoredAt,
    })),
    holdoutGate: detail.run.holdoutGate,
    milestoneGate: detail.run.milestoneGate,
    commitSha: detail.run.commitSha,
  };
}

export function registerSpecHarnessToolsAndCli(
  bb: BbPluginApi,
  runtime: SpecHarnessRuntime,
): void {
  // ─── Shared Read Tool (Managed Stage Threads + User Chat Threads) ─────────
  bb.agents.registerTool({
    name: "spec_harness_status",
    experimental_alwaysListed: true,
    description:
      "Inspect a Spec Harness delivery run (stage, track, Wave DAG, open P0/P1/P2 findings, pending clarifications/amendments, gates). When called without runId from a regular user chat thread, returns the current project's overview: active runs, attention inbox, available OpenSpec changes, and model cascade readiness.",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to inspect the bound run or current project overview."),
    }),
    async execute(params, ctx) {
      try {
        if (params.runId?.trim()) {
          const detail = await runtime.getRunDetail(params.runId.trim());
          return textResult(summarizeRunDetail(detail));
        }

        const boundRun = runtime.store.findRunByActiveThread(ctx.threadId);
        if (boundRun) {
          const detail = await runtime.getRunDetail(boundRun.id);
          return textResult(summarizeRunDetail(detail));
        }

        // Regular user chat overview for the current project
        const dash = await runtime.getDashboard();
        const projectRuns = ctx.projectId
          ? dash.runs.filter((s) => s.run.bbProjectId === ctx.projectId)
          : dash.runs;
        const activeRuns = projectRuns.filter((s) => s.run.status !== "completed");

        let availableChanges: Array<{
          readonly id: string;
          readonly title: string;
          readonly tasksCompleted: number;
          readonly tasksTotal: number;
        }> = [];
        let openspecDetected = false;
        if (ctx.projectId) {
          try {
            const listed = await runtime.listProjectChanges({
              bbProjectId: ctx.projectId,
            });
            openspecDetected = listed.openspecDetected;
            availableChanges = listed.changes.map((c) => ({
              id: c.id,
              title: c.title,
              tasksCompleted: c.tasksCompleted,
              tasksTotal: c.tasksTotal,
            }));
          } catch {
            // Keep empty list when project host is offline
          }
        }

        const configuredStageCounts = Object.fromEntries(
          MODEL_STAGES.map((st) => [
            st,
            dash.settings.cascades[st].filter((c) => c.enabled).length,
          ]),
        );

        return textResult({
          mode: "project_overview",
          bbProjectId: ctx.projectId || null,
          defaultTrack: dash.settings.defaultTrack,
          autoApprovePlan: dash.settings.autoApprovePlan,
          enableParallelWorktrees: dash.settings.failover.enableParallelWorktrees,
          maxWaveConcurrency: dash.settings.failover.maxWaveConcurrency,
          configuredStageCounts,
          openspecDetected,
          availableOpenSpecChanges: availableChanges,
          activeRuns: activeRuns.map((s) => ({
            runId: s.run.id,
            changeId: s.run.changeId,
            title: s.run.title,
            track: s.run.track,
            stage: s.run.stage,
            status: s.run.status,
            activeThreadId: s.run.activeThreadId,
            openBlockingFindings: s.openBlockingFindings,
            pendingAmendments: s.pendingAmendments,
            pendingClarifications: s.pendingClarifications,
            awaitingPlanApproval: s.awaitingPlanApproval,
            blockedReason: s.run.blockedReason,
          })),
          recentCompletedCount: projectRuns.length - activeRuns.length,
          totalNeedsAttentionGlobal: dash.totalNeedsAttention,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  // ─── User Chat Operator Tools (Physically blocked on managed threads) ─────
  bb.agents.registerTool({
    name: "spec_harness_start_run",
    description:
      "Start a new deterministic Spec Harness delivery run for an OpenSpec change in the current project (or specified bbProjectId). Only callable from regular user chat threads.",
    parameters: z.object({
      changeId: z
        .string()
        .min(1)
        .describe("OpenSpec change ID under openspec/changes/<changeId>/."),
      track: trackSchema
        .optional()
        .describe("Delivery track: lite (fast single-slice), standard (Wave DAG + parallel review), or strict (full spec_review + holdout + simplify)."),
      autoApprovePlan: z
        .boolean()
        .optional()
        .describe("If true, automatically approves the generated Wave DAG plan instead of pausing for review."),
      title: z.string().min(1).optional().describe("Optional display title for this delivery run."),
      bbProjectId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional BB project ID; defaults to the current chat thread's project."),
      environmentId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional BB environment/worktree ID; defaults to the current chat thread's environment."),
    }),
    async execute(params, ctx) {
      try {
        assertOperatorChatCaller(runtime, ctx.threadId);
        const bbProjectId = params.bbProjectId?.trim() || ctx.projectId;
        if (!bbProjectId) {
          throw new Error(
            "Cannot determine BB project ID. Pass bbProjectId explicitly or run from inside a project thread.",
          );
        }
        const envId =
          params.environmentId?.trim() ||
          (await resolveCallerEnvironmentId(bb, ctx.threadId));
        const detail = await runtime.startRun({
          bbProjectId,
          environmentId: envId,
          changeId: params.changeId.trim(),
          ...(params.title ? { title: params.title } : {}),
          ...(params.track ? { track: params.track } : {}),
          ...(params.autoApprovePlan !== undefined
            ? { autoApprovePlan: params.autoApprovePlan }
            : {}),
        });
        return textResult({
          ok: true,
          ...summarizeRunDetail(detail),
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_control",
    description:
      "Control an active Spec Harness run directly from user chat: approve/reject Wave DAG plans, answer/dismiss clarifications, approve/reject spec amendments, pin settled decisions, pause/resume/advance, switch to next model, retry failed worktree slices, probe liveness, run host gates, roll back checkpoints, or clean up worktrees.",
    parameters: z.object({
      action: z.enum([
        "approve_plan",
        "reject_plan",
        "answer_clarification",
        "dismiss_clarification",
        "approve_amendment",
        "reject_amendment",
        "add_settled_decision",
        "advance",
        "pause",
        "resume",
        "switch_next_model",
        "retry_wave",
        "probe_liveness",
        "run_gates",
        "rollback",
        "cleanup_worktree",
      ]),
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omits automatically if the current project has exactly one active run."),
      note: z.string().optional().describe("Approval note, pause reason, or switch reason."),
      feedback: z.string().optional().describe("Revision feedback when rejecting a Wave DAG plan."),
      clarificationId: z
        .string()
        .optional()
        .describe("Clarification ID (auto-selected when exactly one pending clarification exists)."),
      answer: z.string().optional().describe("Operator answer text for answer_clarification."),
      amendmentId: z
        .string()
        .optional()
        .describe("Amendment ID (auto-selected when exactly one pending amendment exists)."),
      topic: z.string().optional().describe("Topic for add_settled_decision."),
      decision: z.string().optional().describe("Locked decision text for add_settled_decision."),
      rationale: z.string().optional().describe("Optional context for add_settled_decision."),
      waveId: z
        .string()
        .optional()
        .describe("Wave ID for retry_wave or cleanup_worktree (auto-selected when a single failed wave exists)."),
      gateKind: z
        .enum(["fast", "milestone", "holdout"])
        .optional()
        .describe("Gate type for run_gates (defaults to fast)."),
      checkpointId: z.string().optional().describe("Checkpoint ID for rollback."),
      force: z
        .boolean()
        .optional()
        .describe("Force cleanup of an unmerged/dirty worktree (only when explicitly confirmed by user)."),
    }),
    async execute(params, ctx) {
      try {
        assertOperatorChatCaller(runtime, ctx.threadId);
        const runId = resolveOperatorTargetRunId(runtime, params.runId, ctx.projectId);

        if (params.action === "approve_plan") {
          const detail = await runtime.approvePlan({ runId, note: params.note });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "reject_plan") {
          const feedback = params.feedback?.trim() || params.note?.trim();
          if (!feedback) throw new Error("reject_plan requires non-empty `feedback`.");
          const detail = await runtime.rejectPlan({ runId, feedback });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "answer_clarification") {
          const answer = params.answer?.trim();
          if (!answer) throw new Error("answer_clarification requires non-empty `answer`.");
          const current = await runtime.getRunDetail(runId);
          const pending = current.clarifications.filter((c) => c.status === "pending");
          const targetId =
            params.clarificationId?.trim() ||
            (pending.length === 1 ? pending[0]?.id : undefined);
          if (!targetId) {
            throw new Error(
              `Specify clarificationId explicitly (${pending.length} pending clarification(s) found).`,
            );
          }
          const detail = await runtime.answerClarification({
            runId,
            clarificationId: targetId,
            answer,
          });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "dismiss_clarification") {
          const current = await runtime.getRunDetail(runId);
          const pending = current.clarifications.filter((c) => c.status === "pending");
          const targetId =
            params.clarificationId?.trim() ||
            (pending.length === 1 ? pending[0]?.id : undefined);
          if (!targetId) {
            throw new Error(
              `Specify clarificationId explicitly (${pending.length} pending clarification(s) found).`,
            );
          }
          const detail = await runtime.dismissClarification({
            runId,
            clarificationId: targetId,
            note: params.note,
          });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (
          params.action === "approve_amendment" ||
          params.action === "reject_amendment"
        ) {
          const current = await runtime.getRunDetail(runId);
          const pending = current.amendments.filter((a) => a.status === "pending");
          const targetId =
            params.amendmentId?.trim() ||
            (pending.length === 1 ? pending[0]?.id : undefined);
          if (!targetId) {
            throw new Error(
              `Specify amendmentId explicitly (${pending.length} pending amendment(s) found).`,
            );
          }
          const detail = await runtime.decideAmendment({
            runId,
            amendmentId: targetId,
            status: params.action === "approve_amendment" ? "approved" : "rejected",
            note: params.note,
          });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "add_settled_decision") {
          if (!params.topic?.trim() || !params.decision?.trim()) {
            throw new Error("add_settled_decision requires `topic` and `decision`.");
          }
          const detail = await runtime.addSettledDecision({
            runId,
            topic: params.topic,
            decision: params.decision,
            rationale: params.rationale,
          });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "advance") {
          const detail = await runtime.advanceRun(runId, true);
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "pause") {
          const detail = await runtime.pauseRun(runId, params.note);
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "resume") {
          const detail = await runtime.resumeRun(runId, true);
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "switch_next_model") {
          const detail = await runtime.switchNextModel({ runId, reason: params.note });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "retry_wave") {
          const current = await runtime.getRunDetail(runId);
          const failed = current.waves.filter(
            (w) => w.status === "failed" || w.status === "rolled_back",
          );
          const targetWaveId =
            params.waveId?.trim() || (failed.length === 1 ? failed[0]?.id : undefined);
          if (!targetWaveId) {
            throw new Error(
              `Specify waveId explicitly (${failed.length} failed/rolled_back wave(s) found).`,
            );
          }
          const detail = await runtime.retryFailedWave({ runId, waveId: targetWaveId });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "probe_liveness") {
          const res = await runtime.probeWaveLiveness(runId);
          return textResult({
            ok: true,
            action: params.action,
            checked: res.checked,
            stalledWaveIds: res.stalledWaveIds,
            ...summarizeRunDetail(res.detail),
          });
        }
        if (params.action === "run_gates") {
          const kind = params.gateKind ?? "fast";
          const res = await runtime.runGatesNow({ runId, kind });
          return textResult({
            ok: res.summary.passed && !res.summary.treeTampered,
            action: params.action,
            kind,
            summary: res.summary,
          });
        }
        if (params.action === "rollback") {
          if (!params.checkpointId?.trim()) {
            throw new Error("rollback requires `checkpointId`.");
          }
          const detail = await runtime.rollbackWave({
            runId,
            checkpointId: params.checkpointId.trim(),
          });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "cleanup_worktree") {
          if (!params.waveId?.trim()) {
            throw new Error("cleanup_worktree requires `waveId`.");
          }
          const res = await runtime.cleanupWaveWorktree({
            runId,
            waveId: params.waveId.trim(),
            force: Boolean(params.force),
          });
          return textResult({
            ok: res.removed,
            action: params.action,
            removed: res.removed,
            retainedReason: res.retainedReason,
          });
        }
        throw new Error(`Unsupported action: ${String(params.action)}`);
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_configure",
    description:
      "Configure Spec Harness global or project settings directly from user chat: seed recommended model cascades, reorder/toggle candidates, reset model cooldowns, mount optional per-stage skills, or adjust default track / plan auto-approve / worktree concurrency.",
    parameters: z.object({
      action: z.enum([
        "seed_cascades",
        "move_candidate",
        "toggle_candidate",
        "reset_cooldown",
        "set_stage_skills",
        "set_defaults",
      ]),
      stage: modelStageSchema.optional(),
      candidateId: z.string().optional(),
      to: z.union([z.enum(["up", "down", "top"]), z.number().int().min(0)]).optional(),
      enabled: z.boolean().optional(),
      cooldownKey: z.string().optional(),
      skills: z.array(z.string().min(1)).optional(),
      projectKey: z.string().optional(),
      overwrite: z.boolean().optional(),
      defaultTrack: trackSchema.optional(),
      autoApprovePlan: z.boolean().optional(),
      enableParallelWorktrees: z.boolean().optional(),
      maxWaveConcurrency: z.number().int().min(1).max(4).optional(),
      parallelReviewers: z.number().int().min(1).max(3).optional(),
    }),
    async execute(params, ctx) {
      try {
        assertOperatorChatCaller(runtime, ctx.threadId);
        if (params.action === "seed_cascades") {
          const res = await runtime.seedRecommendedCascades({
            overwrite: Boolean(params.overwrite),
            projectKey: params.projectKey ?? null,
          });
          return textResult({
            ok: true,
            action: params.action,
            seededCount: res.seededCount,
            summary: res.summary,
          });
        }
        if (params.action === "move_candidate") {
          if (!params.stage || !params.candidateId || params.to === undefined) {
            throw new Error("move_candidate requires `stage`, `candidateId`, and `to`.");
          }
          const settings = runtime.store.getSettings();
          const project = params.projectKey
            ? runtime.store.getProject(params.projectKey)
            : null;
          if (params.projectKey && !project) {
            throw new Error(`Project not found: ${params.projectKey}`);
          }
          const current =
            project?.cascadeOverrides[params.stage] ?? settings.cascades[params.stage];
          let next = current;
          if (typeof params.to === "string") {
            next = moveCandidate(current, params.candidateId, params.to);
          } else {
            const idx = Math.max(0, Math.min(current.length - 1, params.to));
            const copy = [...current];
            const curIdx = copy.findIndex((c) => c.id === params.candidateId);
            if (curIdx >= 0) {
              const [picked] = copy.splice(curIdx, 1);
              if (picked) copy.splice(idx, 0, picked);
              next = copy;
            }
          }
          await runtime.reorderModelCascade({
            stage: params.stage,
            orderedIds: next.map((c) => c.id),
            projectKey: params.projectKey ?? null,
          });
          return textResult({
            ok: true,
            action: params.action,
            stage: params.stage,
            order: next.map((c) => `${c.providerId}/${c.model} (${c.id})`),
          });
        }
        if (params.action === "toggle_candidate") {
          if (!params.stage || !params.candidateId || params.enabled === undefined) {
            throw new Error("toggle_candidate requires `stage`, `candidateId`, and `enabled`.");
          }
          await runtime.toggleModelCandidate({
            stage: params.stage,
            candidateId: params.candidateId,
            enabled: params.enabled,
            projectKey: params.projectKey ?? null,
          });
          return textResult({
            ok: true,
            action: params.action,
            stage: params.stage,
            candidateId: params.candidateId,
            enabled: params.enabled,
          });
        }
        if (params.action === "reset_cooldown") {
          const cleared = runtime.resetModelCooldown(params.cooldownKey ?? null);
          return textResult({ ok: true, action: params.action, cleared });
        }
        if (params.action === "set_stage_skills") {
          if (!params.stage || !params.skills) {
            throw new Error("set_stage_skills requires `stage` and `skills`.");
          }
          if (params.projectKey) {
            const project = runtime.store.getProject(params.projectKey);
            if (!project) throw new Error(`Project not found: ${params.projectKey}`);
            runtime.updateProjectConfig({
              projectKey: params.projectKey,
              stageSkillsOverrides: {
                ...project.stageSkillsOverrides,
                [params.stage]: params.skills,
              },
            });
          } else {
            const current = runtime.store.getSettings();
            runtime.updateSettings({
              ...current,
              stageSkills: {
                ...current.stageSkills,
                [params.stage]: params.skills,
              },
            });
          }
          return textResult({
            ok: true,
            action: params.action,
            stage: params.stage,
            skills: params.skills,
          });
        }
        if (params.action === "set_defaults") {
          const current = runtime.store.getSettings();
          const updated = runtime.updateSettings({
            ...current,
            ...(params.defaultTrack !== undefined
              ? { defaultTrack: params.defaultTrack }
              : {}),
            ...(params.autoApprovePlan !== undefined
              ? { autoApprovePlan: params.autoApprovePlan }
              : {}),
            failover: {
              ...current.failover,
              ...(params.enableParallelWorktrees !== undefined
                ? { enableParallelWorktrees: params.enableParallelWorktrees }
                : {}),
              ...(params.maxWaveConcurrency !== undefined
                ? { maxWaveConcurrency: params.maxWaveConcurrency }
                : {}),
              ...(params.parallelReviewers !== undefined
                ? { parallelReviewers: params.parallelReviewers }
                : {}),
            },
          });
          return textResult({
            ok: true,
            action: params.action,
            defaultTrack: updated.defaultTrack,
            autoApprovePlan: updated.autoApprovePlan,
            enableParallelWorktrees: updated.failover.enableParallelWorktrees,
            maxWaveConcurrency: updated.failover.maxWaveConcurrency,
            parallelReviewers: updated.failover.parallelReviewers,
          });
        }
        throw new Error(`Unsupported configure action: ${String(params.action)}`);
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  // ─── Managed Stage Execution Tools (Stage-Scoped Only) ────────────────────
  bb.agents.registerTool({
    name: "spec_harness_record_preflight",
    description:
      "Record read-only preflight exploration findings (exemplars, callers, risks, negative test cases) so the state machine can advance to planning/waves.",
    parameters: z.object({
      runId: z.string().optional(),
      summary: z.string().min(10),
      exemplars: z.array(z.string()).default([]),
      callers: z.array(z.string()).default([]),
      risks: z.array(z.string()).default([]),
      negativeCases: z.array(z.string()).default([]),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const detail = await runtime.recordPreflight({
          runId,
          callerThreadId: ctx.threadId,
          report: {
            summary: params.summary,
            exemplars: params.exemplars,
            callers: params.callers,
            risks: params.risks,
            negativeCases: params.negativeCases,
          },
        });
        return textResult({
          ok: true,
          runId: detail.run.id,
          stage: detail.run.stage,
          status: detail.run.status,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_wave",
    description:
      "Submit completion of the current implementation wave, remediation pass, or simplify pass. Host will independently run Fast Gates and Anti-Goodhart Diff Guard.",
    parameters: z.object({
      runId: z.string().optional(),
      summary: z.string().min(5).describe("Factual summary of changes implemented and local checks verified."),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const detail = await runtime.submitWave({
          runId,
          callerThreadId: ctx.threadId,
          summary: params.summary,
        });
        return textResult({
          ok: true,
          runId: detail.run.id,
          stage: detail.run.stage,
          status: detail.run.status,
          blockedReason: detail.run.blockedReason,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_review",
    description:
      "Submit a structured Fail-Closed review verdict (for spec_review or review). Silence never closes open findings; every closure requires findingId + proof.",
    parameters: z.object({
      runId: z.string().optional(),
      verdict: z.enum(["pass", "fail"]),
      summary: z.string().default(""),
      findings: z.array(incomingFindingSchema).default([]),
      closures: z.array(findingClosureSchema).default([]),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const detail = await runtime.submitReview({
          runId,
          callerThreadId: ctx.threadId,
          verdict: {
            verdict: params.verdict,
            summary: params.summary,
            findings: params.findings,
            closures: params.closures,
          },
        });
        return textResult({
          ok: true,
          runId: detail.run.id,
          stage: detail.run.stage,
          status: detail.run.status,
          openBlockingFindings: listBlockingFindings(detail.findings).length,
          blockedReason: detail.run.blockedReason,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_propose_amendment",
    description:
      "Propose a controlled bidirectional amendment to the active OpenSpec change when implementation uncovers a spec gap or conflict. Pauses progression for operator approval.",
    parameters: z.object({
      runId: z.string().optional(),
      targetFile: z.string().min(1).describe("Relative OpenSpec file path, e.g. openspec/changes/<id>/design.md"),
      reason: z.string().min(5),
      proposedChange: z.string().min(5),
      impact: z.string().default(""),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const amendment = await runtime.proposeAmendment({
          runId,
          callerThreadId: ctx.threadId,
          targetFile: params.targetFile,
          reason: params.reason,
          proposedChange: params.proposedChange,
          impact: params.impact,
        });
        return textResult({
          ok: true,
          amendment,
          note: "Run paused in waiting_approval until operator approves or rejects this amendment.",
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_plan",
    description:
      "Submit a validated Wave DAG execution plan during the read-only plan stage. Rejects cyclic dependencies or overlapping allowedScope across concurrent parallel_slices waves.",
    parameters: z.object({
      runId: z.string().optional(),
      summary: z.string().min(5).describe("Concise overview of wave decomposition and concurrency strategy."),
      waves: z.array(plannedWaveInputSchema).min(1).max(12),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const detail = await runtime.submitPlan({
          runId,
          callerThreadId: ctx.threadId,
          plan: {
            summary: params.summary,
            waves: params.waves,
          },
        });
        return textResult({
          ok: true,
          runId: detail.run.id,
          stage: detail.run.stage,
          status: detail.run.status,
          planStatus: detail.run.planStatus,
          waveCount: detail.waves.length,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_ask_clarification",
    description:
      "Pause the run in waiting_approval to ask the operator ONE focused question when spec_review, preflight, or plan encounters a genuine material ambiguity that CANNOT be resolved by inspecting the codebase.",
    parameters: z.object({
      runId: z.string().optional(),
      question: z.string().min(5).describe("Focused decision question for the operator."),
      context: z
        .string()
        .default("")
        .describe("What you already verified in code/OpenSpec and why this decision blocks planning."),
      options: z.array(clarificationOptionSchema).max(6).default([]),
      recommendedOption: z.string().optional(),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const clarification = await runtime.askClarification({
          runId,
          callerThreadId: ctx.threadId,
          question: params.question,
          context: params.context,
          options: params.options,
          recommendedOption: params.recommendedOption,
        });
        return textResult({
          ok: true,
          clarification,
          note: "Run paused in waiting_approval until operator answers. Stop now and wait for the resumed turn with the settled decision.",
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  // ─── Full CLI Parity (`bb spec-harness ...`) ──────────────────────────────
  bb.cli.register({
    name: "spec-harness",
    summary: "Control deterministic OpenSpec delivery runs, model cascades, host gates, and checkpoints",
    commands: [
      {
        name: "status",
        summary: "Show active runs, findings summary, and model cooldown health",
        usage: "bb spec-harness status [runId] [--json]",
      },
      {
        name: "changes",
        summary: "List discovered OpenSpec changes for the current or target project",
        usage: "bb spec-harness changes [--project <bbProjectId>] [--json]",
      },
      {
        name: "start",
        summary: "Start a new Spec Harness run for an OpenSpec change",
        usage: "bb spec-harness start <changeId> [--project <bbProjectId>] [--track lite|standard|strict] [--auto-approve-plan] [--json]",
      },
      {
        name: "plan",
        summary: "Approve or reject a draft Wave DAG plan",
        usage: "bb spec-harness plan <approve|reject> <runId> [--note <text> | --feedback <text>]",
      },
      {
        name: "clarify",
        summary: "Answer or dismiss a pending clarification question",
        usage: "bb spec-harness clarify <answer|dismiss> <runId> [--id <clarificationId>] --answer <text>",
      },
      {
        name: "amendment",
        summary: "Approve or reject a pending spec amendment proposal",
        usage: "bb spec-harness amendment <approve|reject> <runId> [--id <amendmentId>] [--note <text>]",
      },
      {
        name: "wave",
        summary: "Retry a failed slice, probe liveness, or clean up a slice worktree",
        usage: "bb spec-harness wave <retry|probe|cleanup> <runId> [--wave <waveId>] [--force]",
      },
      {
        name: "switch",
        summary: "Manually switch the active stage thread to the next healthy model candidate",
        usage: "bb spec-harness switch <runId> [--reason <text>]",
      },
      {
        name: "advance",
        summary: "Advance or dispatch the active stage of a run",
        usage: "bb spec-harness advance <runId> [--json]",
      },
      {
        name: "pause",
        summary: "Pause a run safely (stops active threads, preserves worktrees)",
        usage: "bb spec-harness pause <runId> [reason]",
      },
      {
        name: "resume",
        summary: "Resume a paused or blocked run",
        usage: "bb spec-harness resume <runId>",
      },
      {
        name: "rollback",
        summary: "Roll back workspace to a captured pre-wave Git checkpoint",
        usage: "bb spec-harness rollback <runId> <checkpointId>",
      },
      {
        name: "gates",
        summary: "Run host Fast, Milestone, or Holdout gates on demand",
        usage: "bb spec-harness gates run <runId> [--kind fast|milestone|holdout] [--json]",
      },
      {
        name: "cascade",
        summary: "Inspect, reorder, toggle, or reset cooldowns for per-stage model cascades",
        usage: "bb spec-harness cascade <list|move|toggle|reset> ...",
      },
      {
        name: "doctor",
        summary: "Check live BB providers, host daemon connectivity, and cascade readiness",
        usage: "bb spec-harness doctor [--json]",
      },
    ],
    async run(argv, ctx) {
      const sub = argv[0] ?? "status";
      const asJson = argv.includes("--json");
      const clean = argv.slice(1).filter((a) => a !== "--json");

      const takeFlag = (args: string[], flag: string): string | undefined => {
        const idx = args.indexOf(flag);
        if (idx >= 0 && args[idx + 1]) {
          const val = args[idx + 1];
          args.splice(idx, 2);
          return val;
        }
        return undefined;
      };
      const takeBoolFlag = (args: string[], flag: string): boolean => {
        const idx = args.indexOf(flag);
        if (idx >= 0) {
          args.splice(idx, 1);
          return true;
        }
        return false;
      };

      try {
        if (sub === "status") {
          const args = [...clean];
          const runId = takeFlag(args, "--run") ?? args[0];
          if (runId) {
            const detail = await runtime.getRunDetail(runId);
            return {
              exitCode: 0,
              stdout: asJson
                ? JSON.stringify(detail, null, 2)
                : `Run ${detail.run.id} [${detail.run.changeId}] | track=${detail.run.track} | stage=${detail.run.stage} | status=${detail.run.status} | openBlocking=${listBlockingFindings(detail.findings).length} | pendingAmendments=${detail.amendments.filter((a) => a.status === "pending").length} | pendingClarifications=${detail.clarifications.filter((c) => c.status === "pending").length}`,
              stderr: "",
            };
          }
          const dash = await runtime.getDashboard();
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(dash, null, 2)
              : [
                  `Spec Harness: ${dash.runs.length} run(s), ${dash.projects.length} project(s), ${dash.totalNeedsAttention} attention item(s)`,
                  ...dash.runs.slice(0, 10).map(
                    (s) =>
                      `- ${s.run.id} [${s.run.projectName}/${s.run.changeId}] ${s.run.track} · ${s.run.stage} (${s.run.status}) · P0/P1=${s.openBlockingFindings}`,
                  ),
                ].join("\n"),
            stderr: "",
          };
        }

        if (sub === "changes") {
          const args = [...clean];
          const projectId = takeFlag(args, "--project") ?? ctx.projectId;
          if (!projectId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "Usage: bb spec-harness changes --project <bbProjectId> [--json]",
            };
          }
          const listed = await runtime.listProjectChanges({ bbProjectId: projectId });
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(listed, null, 2)
              : listed.changes.length === 0
                ? "No active OpenSpec changes found."
                : listed.changes
                    .map(
                      (c) =>
                        `- ${c.id}: ${c.title} (${c.tasksCompleted}/${c.tasksTotal} tasks)`,
                    )
                    .join("\n"),
            stderr: "",
          };
        }

        if (sub === "start") {
          const args = [...clean];
          const projectId = takeFlag(args, "--project") ?? ctx.projectId;
          const trackRaw = takeFlag(args, "--track");
          const autoApprovePlan = takeBoolFlag(args, "--auto-approve-plan");
          const changeId = takeFlag(args, "--change") ?? args[0];
          if (!changeId || !projectId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness start --change <changeId> --project <bbProjectId> [--track lite|standard|strict] [--auto-approve-plan]",
            };
          }
          let track: Track | undefined;
          if (trackRaw) {
            const parsed = trackSchema.safeParse(trackRaw);
            if (!parsed.success) {
              return { exitCode: 1, stdout: "", stderr: `Invalid track: ${trackRaw}` };
            }
            track = parsed.data;
          }
          const detail = await runtime.startRun({
            bbProjectId: projectId,
            changeId,
            ...(track ? { track } : {}),
            ...(autoApprovePlan ? { autoApprovePlan: true } : {}),
          });
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Started run ${detail.run.id} (${detail.run.track}) at stage=${detail.run.stage} status=${detail.run.status}.`,
            stderr: "",
          };
        }

        if (sub === "plan") {
          const action = clean[0];
          const args = clean.slice(1);
          const runId = takeFlag(args, "--run") ?? args[0];
          const note = takeFlag(args, "--note");
          const feedback = takeFlag(args, "--feedback") ?? note;
          if (!runId || (action !== "approve" && action !== "reject")) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness plan <approve|reject> <runId> [--note <text> | --feedback <text>]",
            };
          }
          if (action === "approve") {
            const detail = await runtime.approvePlan({ runId, note });
            return {
              exitCode: 0,
              stdout: asJson
                ? JSON.stringify(detail, null, 2)
                : `Approved plan for ${detail.run.id}; stage=${detail.run.stage} status=${detail.run.status}.`,
              stderr: "",
            };
          }
          if (!feedback) {
            return { exitCode: 1, stdout: "", stderr: "plan reject requires --feedback <text>" };
          }
          const detail = await runtime.rejectPlan({ runId, feedback });
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Requested plan revision for ${detail.run.id}.`,
            stderr: "",
          };
        }

        if (sub === "clarify") {
          const action = clean[0];
          const args = clean.slice(1);
          const runId = takeFlag(args, "--run") ?? args[0];
          const clarId = takeFlag(args, "--id");
          const answer = takeFlag(args, "--answer") ?? takeFlag(args, "--note");
          if (!runId || (action !== "answer" && action !== "dismiss")) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness clarify <answer|dismiss> <runId> [--id <clarificationId>] --answer <text>",
            };
          }
          const cur = await runtime.getRunDetail(runId);
          const pending = cur.clarifications.filter((c) => c.status === "pending");
          const targetId = clarId ?? (pending.length === 1 ? pending[0]?.id : undefined);
          if (!targetId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: `Specify --id <clarificationId> (${pending.length} pending).`,
            };
          }
          if (action === "answer") {
            if (!answer) {
              return { exitCode: 1, stdout: "", stderr: "clarify answer requires --answer <text>" };
            }
            const detail = await runtime.answerClarification({
              runId,
              clarificationId: targetId,
              answer,
            });
            return {
              exitCode: 0,
              stdout: asJson
                ? JSON.stringify(detail, null, 2)
                : `Answered clarification ${targetId}; status=${detail.run.status}.`,
              stderr: "",
            };
          }
          const detail = await runtime.dismissClarification({
            runId,
            clarificationId: targetId,
            note: answer,
          });
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Dismissed clarification ${targetId}; status=${detail.run.status}.`,
            stderr: "",
          };
        }

        if (sub === "amendment") {
          const action = clean[0];
          const args = clean.slice(1);
          const runId = takeFlag(args, "--run") ?? args[0];
          const amdId = takeFlag(args, "--id");
          const note = takeFlag(args, "--note");
          if (!runId || (action !== "approve" && action !== "reject")) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness amendment <approve|reject> <runId> [--id <amendmentId>] [--note <text>]",
            };
          }
          const cur = await runtime.getRunDetail(runId);
          const pending = cur.amendments.filter((a) => a.status === "pending");
          const targetId = amdId ?? (pending.length === 1 ? pending[0]?.id : undefined);
          if (!targetId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: `Specify --id <amendmentId> (${pending.length} pending).`,
            };
          }
          const detail = await runtime.decideAmendment({
            runId,
            amendmentId: targetId,
            status: action === "approve" ? "approved" : "rejected",
            note,
          });
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `${action === "approve" ? "Approved" : "Rejected"} amendment ${targetId}; status=${detail.run.status}.`,
            stderr: "",
          };
        }

        if (sub === "wave") {
          const action = clean[0];
          const args = clean.slice(1);
          const runId = takeFlag(args, "--run") ?? args[0];
          const waveId = takeFlag(args, "--wave");
          const force = takeBoolFlag(args, "--force");
          if (!runId || (action !== "retry" && action !== "probe" && action !== "cleanup")) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness wave <retry|probe|cleanup> <runId> [--wave <waveId>] [--force]",
            };
          }
          if (action === "probe") {
            const res = await runtime.probeWaveLiveness(runId);
            return {
              exitCode: 0,
              stdout: asJson
                ? JSON.stringify(res, null, 2)
                : `Probed ${res.checked} running wave(s); stalled=${res.stalledWaveIds.length}.`,
              stderr: "",
            };
          }
          if (action === "retry") {
            const cur = await runtime.getRunDetail(runId);
            const failed = cur.waves.filter(
              (w) => w.status === "failed" || w.status === "rolled_back",
            );
            const targetWaveId = waveId ?? (failed.length === 1 ? failed[0]?.id : undefined);
            if (!targetWaveId) {
              return {
                exitCode: 1,
                stdout: "",
                stderr: `Specify --wave <waveId> (${failed.length} failed wave(s)).`,
              };
            }
            const detail = await runtime.retryFailedWave({ runId, waveId: targetWaveId });
            return {
              exitCode: 0,
              stdout: asJson
                ? JSON.stringify(detail, null, 2)
                : `Retried wave ${targetWaveId}; status=${detail.run.status}.`,
              stderr: "",
            };
          }
          if (!waveId) {
            return { exitCode: 1, stdout: "", stderr: "wave cleanup requires --wave <waveId>" };
          }
          const res = await runtime.cleanupWaveWorktree({ runId, waveId, force });
          return {
            exitCode: res.removed ? 0 : 1,
            stdout: asJson
              ? JSON.stringify(res, null, 2)
              : res.removed
                ? `Cleaned worktree for wave ${waveId}.`
                : `Retained worktree: ${res.retainedReason ?? "safety check"}.`,
            stderr: "",
          };
        }

        if (sub === "switch") {
          const args = [...clean];
          const runId = takeFlag(args, "--run") ?? args[0];
          const reason = takeFlag(args, "--reason");
          if (!runId) {
            return { exitCode: 1, stdout: "", stderr: "Usage: bb spec-harness switch <runId> [--reason <text>]" };
          }
          const detail = await runtime.switchNextModel({ runId, reason });
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Switched ${detail.run.id} to ${detail.run.activeProviderId}/${detail.run.activeModel}.`,
            stderr: "",
          };
        }

        if (sub === "advance") {
          const args = [...clean];
          const runId = takeFlag(args, "--run") ?? args[0];
          if (!runId) return { exitCode: 1, stdout: "", stderr: "Usage: bb spec-harness advance [--run] <runId>" };
          const detail = await runtime.advanceRun(runId, true);
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Run ${detail.run.id}: stage=${detail.run.stage} status=${detail.run.status}`,
            stderr: "",
          };
        }

        if (sub === "pause") {
          const args = [...clean];
          const runId = takeFlag(args, "--run") ?? args.shift();
          if (!runId) return { exitCode: 1, stdout: "", stderr: "Usage: bb spec-harness pause [--run] <runId> [reason]" };
          const detail = await runtime.pauseRun(runId, args.join(" ") || undefined);
          return {
            exitCode: 0,
            stdout: asJson ? JSON.stringify(detail, null, 2) : `Paused run ${detail.run.id}.`,
            stderr: "",
          };
        }

        if (sub === "resume") {
          const args = [...clean];
          const runId = takeFlag(args, "--run") ?? args[0];
          if (!runId) return { exitCode: 1, stdout: "", stderr: "Usage: bb spec-harness resume [--run] <runId>" };
          const detail = await runtime.resumeRun(runId, true);
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Resumed run ${detail.run.id}: stage=${detail.run.stage} status=${detail.run.status}`,
            stderr: "",
          };
        }

        if (sub === "rollback") {
          const args = [...clean];
          const runFlag = takeFlag(args, "--run");
          const cpFlag = takeFlag(args, "--checkpoint");
          const runId = runFlag ?? args[0];
          const checkpointId = cpFlag ?? (runFlag ? args[0] : args[1]);
          if (!runId || !checkpointId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "Usage: bb spec-harness rollback --run <runId> --checkpoint <checkpointId>",
            };
          }
          const detail = await runtime.rollbackWave({ runId, checkpointId });
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Rolled back run ${runId} to checkpoint ${checkpointId}.`,
            stderr: "",
          };
        }

        if (sub === "gates") {
          const action = clean[0];
          const args = clean.slice(1);
          const kindRaw = takeFlag(args, "--kind") ?? "fast";
          const runId = takeFlag(args, "--run") ?? args[0];
          if (action !== "run" || !runId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "Usage: bb spec-harness gates run --run <runId> --kind fast|milestone|holdout",
            };
          }
          if (kindRaw !== "fast" && kindRaw !== "milestone" && kindRaw !== "holdout") {
            return {
              exitCode: 1,
              stdout: "",
              stderr: `Invalid gate kind "${kindRaw}". Expected fast, milestone, or holdout.`,
            };
          }
          const res = await runtime.runGatesNow({ runId, kind: kindRaw });
          return {
            exitCode: res.summary.passed && !res.summary.treeTampered ? 0 : 1,
            stdout: asJson
              ? JSON.stringify(res.summary, null, 2)
              : `${kindRaw} gate: ${res.summary.passed && !res.summary.treeTampered ? "PASSED" : "FAILED"} (${res.summary.results.length} check(s))`,
            stderr: "",
          };
        }

        if (sub === "cascade") {
          const action = clean[0] ?? "list";
          const args = clean.slice(1);
          if (action === "list") {
            const stageFilter = takeFlag(args, "--stage") as ModelStage | undefined;
            if (stageFilter && !MODEL_STAGES.includes(stageFilter)) {
              return {
                exitCode: 1,
                stdout: "",
                stderr: `Invalid stage: ${stageFilter}`,
              };
            }
            const settings = runtime.store.getSettings();
            const stagesToShow = stageFilter ? [stageFilter] : [...MODEL_STAGES];
            return {
              exitCode: 0,
              stdout: asJson
                ? JSON.stringify(
                    stageFilter ? { [stageFilter]: settings.cascades[stageFilter] } : settings.cascades,
                    null,
                    2,
                  )
                : stagesToShow
                    .map((stage) => {
                      const items = settings.cascades[stage];
                      return `${stage}: ${items.length ? items.map((c, i) => `${i + 1}.[${c.enabled ? "on" : "off"}] ${c.providerId}/${c.model} (${c.id})`).join(" -> ") : "(empty)"}`;
                    })
                    .join("\n"),
              stderr: "",
            };
          }
          if (action === "move") {
            const stageFlag = takeFlag(args, "--stage");
            const idFlag = takeFlag(args, "--id");
            const toFlag = takeFlag(args, "--to");
            let pos = 0;
            const nextPos = () => args[pos++];
            const stage = (stageFlag ?? nextPos()) as ModelStage | undefined;
            const candidateId = idFlag ?? nextPos();
            const target = toFlag ?? nextPos();
            if (!stage || !MODEL_STAGES.includes(stage) || !candidateId || !target) {
              return {
                exitCode: 1,
                stdout: "",
                stderr:
                  "Usage: bb spec-harness cascade move --stage <stage> --id <candidateId> --to <up|down|top|index>",
              };
            }
            const current = runtime.store.getSettings().cascades[stage];
            let next = current;
            if (target === "up" || target === "down" || target === "top") {
              next = moveCandidate(current, candidateId, target);
            } else if (/^\d+$/.test(target)) {
              const targetIdx = Math.max(
                0,
                Math.min(current.length - 1, Number.parseInt(target, 10)),
              );
              const list = [...current];
              const curIdx = list.findIndex((c) => c.id === candidateId);
              if (curIdx >= 0) {
                const [picked] = list.splice(curIdx, 1);
                if (picked) list.splice(targetIdx, 0, picked);
                next = list;
              }
            } else {
              return {
                exitCode: 1,
                stdout: "",
                stderr: `Invalid --to value "${target}". Expected up, down, top, or non-negative index.`,
              };
            }
            await runtime.reorderModelCascade({
              stage,
              orderedIds: next.map((c) => c.id),
            });
            return {
              exitCode: 0,
              stdout: `Reordered ${stage}: ${next.map((c) => `${c.providerId}/${c.model}`).join(" -> ")}`,
              stderr: "",
            };
          }
          if (action === "toggle") {
            const stageFlag = takeFlag(args, "--stage");
            const idFlag = takeFlag(args, "--id");
            let pos = 0;
            const nextPos = () => args[pos++];
            const stage = (stageFlag ?? nextPos()) as ModelStage | undefined;
            const candidateId = idFlag ?? nextPos();
            const state = nextPos();
            if (!stage || !MODEL_STAGES.includes(stage) || !candidateId || (state !== "on" && state !== "off")) {
              return {
                exitCode: 1,
                stdout: "",
                stderr: "Usage: bb spec-harness cascade toggle --stage <stage> --id <candidateId> <on|off>",
              };
            }
            await runtime.toggleModelCandidate({
              stage,
              candidateId,
              enabled: state === "on",
            });
            return {
              exitCode: 0,
              stdout: `Set ${stage}/${candidateId} -> ${state}.`,
              stderr: "",
            };
          }
          if (action === "reset") {
            const key = takeFlag(args, "--key") ?? args[0] ?? null;
            const cleared = runtime.resetModelCooldown(key);
            return {
              exitCode: 0,
              stdout: `Cleared cooldown state for ${cleared} model health record(s).`,
              stderr: "",
            };
          }
        }

        if (sub === "doctor") {
          const catalog = await runtime.listProviderCatalog();
          const settings = runtime.store.getSettings();
          const health = runtime.store.listModelHealth();
          const report = {
            hostId: catalog.hostId,
            providers: catalog.providers.map((p) => ({
              providerId: p.providerId,
              available: p.available,
              permissionModes: p.permissionModes,
              modelCount: p.models.length,
              error: p.error,
            })),
            configuredStageCounts: Object.fromEntries(
              MODEL_STAGES.map((s) => [s, settings.cascades[s].filter((c) => c.enabled).length]),
            ),
            activeCooldowns: health.filter((h) => h.cooldownUntil && h.cooldownUntil > Date.now()).length,
          };
          return {
            exitCode: 0,
            stdout: JSON.stringify(report, null, 2),
            stderr: "",
          };
        }

        return {
          exitCode: 1,
          stdout: "",
          stderr: `Unknown spec-harness subcommand: ${sub}`,
        };
      } catch (err) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: err instanceof Error ? err.message : String(err),
        };
      }
    },
  });
}

export type { RunRecord };
