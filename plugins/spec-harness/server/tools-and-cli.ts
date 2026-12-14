import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  MODEL_STAGES,
  type ModelStage,
  type ProjectConfig,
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
import { moveCandidate, resolveEffectiveCascades } from "./model-router.ts";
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

const SAFE_CHANGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function validateChangeId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("..") || !SAFE_CHANGE_ID_RE.test(trimmed)) {
    throw new Error(
      `Invalid changeId "${raw}". Use 1–128 alphanumeric, '.', '_', or '-' characters (no spaces, slashes, or '..').`,
    );
  }
  return trimmed;
}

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

function isDirectManagedThread(
  runtime: SpecHarnessRuntime,
  threadId: string | null | undefined,
): boolean {
  const tid = threadId?.trim();
  if (!tid) return false;
  return (
    runtime.store.isManagedThread(tid) ||
    Boolean(runtime.store.findRunByCurrentActiveThread(tid)) ||
    Boolean(runtime.store.findRunningWaveByThread(tid))
  );
}

async function inspectCallerThreadPrivilege(
  bb: BbPluginApi,
  runtime: SpecHarnessRuntime,
  threadId: string | null | undefined,
): Promise<{
  readonly restricted: boolean;
  readonly reason: string | null;
  readonly boundManagedRunId: string | null;
}> {
  const tid = threadId?.trim();
  if (!tid) {
    return { restricted: false, reason: null, boundManagedRunId: null };
  }

  if (isDirectManagedThread(runtime, tid)) {
    const bound =
      runtime.store.findRunByCurrentActiveThread(tid) ??
      runtime.store.findRunByActiveThread(tid);
    return {
      restricted: true,
      reason:
        "Permission denied: Spec Harness managed execution threads cannot invoke operator control tools.",
      boundManagedRunId: bound?.id ?? null,
    };
  }

  // Verify thread originKind, parent/source links, and full ancestor chain via BB SDK.
  // Fail-Closed if ancestry verification cannot complete.
  try {
    const thread = await bb.sdk.threads.get({ threadId: tid });
    if (thread.originKind === "fork") {
      return {
        restricted: true,
        reason: "Permission denied: side-chat forks have read-only Spec Harness access.",
        boundManagedRunId:
          (thread.sourceThreadId
            ? runtime.store.findRunByActiveThread(thread.sourceThreadId)?.id
            : null) ?? null,
      };
    }
    if (
      isDirectManagedThread(runtime, thread.parentThreadId) ||
      isDirectManagedThread(runtime, thread.sourceThreadId)
    ) {
      const ancestorId = isDirectManagedThread(runtime, thread.parentThreadId)
        ? thread.parentThreadId
        : thread.sourceThreadId;
      runtime.store.recordManagedThreadTombstone(tid, null, "descendant");
      return {
        restricted: true,
        reason:
          "Permission denied: child threads spawned beneath Spec Harness managed threads cannot invoke operator control tools.",
        boundManagedRunId: ancestorId
          ? (runtime.store.findRunByActiveThread(ancestorId)?.id ?? null)
          : null,
      };
    }

    if (typeof bb.sdk.threads.experimental_listAncestors !== "function") {
      return {
        restricted: true,
        reason:
          "Permission denied: unable to verify complete caller thread ancestry (experimental_listAncestors unavailable, Fail-Closed).",
        boundManagedRunId: null,
      };
    }
    const ancestorsRes = await bb.sdk.threads.experimental_listAncestors({
      threadIds: [tid],
    });
    const entry = ancestorsRes.threads.find((row) => row.threadId === tid);
    if (!entry) {
      return {
        restricted: true,
        reason:
          "Permission denied: caller thread ancestry record missing (Fail-Closed).",
        boundManagedRunId: null,
      };
    }
    for (const ancestorId of entry.ancestorIds) {
      if (isDirectManagedThread(runtime, ancestorId)) {
        runtime.store.recordManagedThreadTombstone(tid, null, "descendant");
        return {
          restricted: true,
          reason:
            "Permission denied: descendants of Spec Harness managed execution threads cannot invoke operator control tools.",
          boundManagedRunId:
            runtime.store.findRunByActiveThread(ancestorId)?.id ?? null,
        };
      }
    }
  } catch {
    return {
      restricted: true,
      reason:
        "Permission denied: unable to verify caller thread ancestry for operator control operation (Fail-Closed).",
      boundManagedRunId: null,
    };
  }

  return { restricted: false, reason: null, boundManagedRunId: null };
}

function isManagedWorktreeCwd(cwd: string | undefined): boolean {
  if (!cwd) return false;
  const normalized = cwd.replace(/\\/g, "/");
  return /(?:^|\/)spec-harness\/worktrees(?:\/|$)/.test(normalized);
}

async function assertOperatorChatCaller(
  bb: BbPluginApi,
  runtime: SpecHarnessRuntime,
  threadId: string | null | undefined,
  options?: { readonly allowNoThread?: boolean; readonly cwd?: string },
): Promise<void> {
  if (isManagedWorktreeCwd(options?.cwd)) {
    throw new Error(
      "Permission denied: Spec Harness operator write commands cannot run from inside a managed slice worktree.",
    );
  }
  const tid = threadId?.trim();
  if (!tid) {
    if (options?.allowNoThread) return;
    throw new Error(
      "Permission denied: caller threadId is required for Spec Harness operator tools.",
    );
  }
  const check = await inspectCallerThreadPrivilege(bb, runtime, tid);
  if (check.restricted) {
    throw new Error(
      check.reason ??
        "Permission denied: caller thread is not authorized for operator control operations.",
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
  const active = projectId
    ? runtime.store.listRunsByBbProject(projectId, { activeOnly: true, limit: 10 })
    : runtime.store.listActiveRuns(10);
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
  throw new Error(
    "No active Spec Harness run found for this project. Start one with spec_harness_start_run or pass runId explicitly.",
  );
}

async function resolveCallerEnvironmentId(
  bb: BbPluginApi,
  threadId: string | null | undefined,
  targetBbProjectId: string,
): Promise<string | null> {
  const tid = threadId?.trim();
  if (!tid) return null;
  try {
    const thread = await bb.sdk.threads.get({ threadId: tid });
    // Only inherit caller thread's worktree/environment when targeting the same project.
    if (thread.projectId && thread.projectId !== targetBbProjectId) {
      return null;
    }
    return thread.environmentId ?? null;
  } catch {
    return null;
  }
}

function resolveConfigureProjectKey(
  runtime: SpecHarnessRuntime,
  input: {
    readonly projectKey?: string;
    readonly bbProjectId?: string;
  },
): { readonly projectKey: string | null; readonly project: ProjectConfig | null } {
  if (input.projectKey !== undefined) {
    const trimmed = input.projectKey.trim();
    if (!trimmed) {
      throw new Error("projectKey must be a non-empty string when provided.");
    }
    const project = runtime.store.getProject(trimmed);
    if (!project) {
      throw new Error(`Project not found for projectKey "${trimmed}".`);
    }
    return { projectKey: project.projectKey, project };
  }
  if (input.bbProjectId !== undefined) {
    const trimmed = input.bbProjectId.trim();
    if (!trimmed) {
      throw new Error("bbProjectId must be a non-empty string when provided.");
    }
    const project = runtime.store.findProjectByBbProjectId(trimmed);
    if (!project) {
      throw new Error(
        `No Spec Harness project record found for bbProjectId "${trimmed}". Run spec_harness_status or open Project Config first.`,
      );
    }
    return { projectKey: project.projectKey, project };
  }
  return { projectKey: null, project: null };
}

function summarizeRunDetail(
  detail: Awaited<ReturnType<SpecHarnessRuntime["getRunDetail"]>>,
) {
  const blocking = listBlockingFindings(detail.findings);
  return {
    runId: detail.run.id,
    projectKey: detail.run.projectKey,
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

// ─── Deterministic Two-Pass CLI Argument Parser ──────────────────────────────
interface ParsedCliArgs {
  readonly flags: ReadonlyMap<string, string>;
  readonly bools: ReadonlySet<string>;
  readonly positionals: readonly string[];
}

function parseCliArgs(
  rawArgs: readonly string[],
  spec: {
    readonly valueFlags?: readonly string[];
    readonly boolFlags?: readonly string[];
  } = {},
): ParsedCliArgs {
  const valueSet = new Set(spec.valueFlags ?? []);
  const boolSet = new Set([...(spec.boolFlags ?? []), "--json"]);
  const flags = new Map<string, string>();
  const bools = new Set<string>();
  const positionals: string[] = [];

  for (let i = 0; i < rawArgs.length; i += 1) {
    const token = rawArgs[i] ?? "";
    if (token === "--") {
      positionals.push(...rawArgs.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx > 2) {
        const flagName = token.slice(0, eqIdx);
        const flagVal = token.slice(eqIdx + 1);
        if (!valueSet.has(flagName)) {
          throw new Error(`Unknown option: ${flagName}`);
        }
        flags.set(flagName, flagVal);
        continue;
      }
      if (boolSet.has(token)) {
        bools.add(token);
        continue;
      }
      if (valueSet.has(token)) {
        const next = rawArgs[i + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new Error(`Option ${token} requires a value.`);
        }
        flags.set(token, next);
        i += 1;
        continue;
      }
      throw new Error(`Unknown option: ${token}`);
    }
    positionals.push(token);
  }

  return { flags, bools, positionals };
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
      "Inspect a Spec Harness delivery run (stage, track, Wave DAG, open P0/P1/P2 findings, pending clarifications/amendments, gates). When called without runId from a regular user chat thread, returns the current project's overview: projectKey, active runs, attention inbox, available OpenSpec changes, effective model cascades (with candidate IDs), and active cooldown keys.",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to inspect the bound run or current project overview."),
      bbProjectId: z
        .string()
        .optional()
        .describe(
          "Optional BB project ID when intentionally inspecting a run outside the current chat thread's project.",
        ),
    }),
    async execute(params, ctx) {
      try {
        const callerPriv = await inspectCallerThreadPrivilege(bb, runtime, ctx.threadId);
        const explicitRunId = params.runId?.trim();

        // Managed threads and their descendants are strictly bound to their own run.
        if (callerPriv.restricted) {
          if (explicitRunId) {
            if (
              !callerPriv.boundManagedRunId ||
              explicitRunId !== callerPriv.boundManagedRunId
            ) {
              throw new Error(
                "Permission denied: managed execution threads and forks may only inspect their own bound Spec Harness run.",
              );
            }
            const detail = await runtime.getRunDetail(explicitRunId);
            return textResult(summarizeRunDetail(detail));
          }
          if (callerPriv.boundManagedRunId) {
            const detail = await runtime.getRunDetail(callerPriv.boundManagedRunId);
            return textResult(summarizeRunDetail(detail));
          }
          throw new Error(
            "No Spec Harness run is bound to this restricted thread.",
          );
        }

        if (explicitRunId) {
          const detail = await runtime.getRunDetail(explicitRunId);
          const allowedProject = params.bbProjectId?.trim() || ctx.projectId;
          if (allowedProject && detail.run.bbProjectId !== allowedProject) {
            throw new Error(
              `Run ${explicitRunId} belongs to project "${detail.run.bbProjectId}", not "${allowedProject}". Pass bbProjectId: "${detail.run.bbProjectId}" explicitly to inspect across projects.`,
            );
          }
          return textResult(summarizeRunDetail(detail));
        }

        const boundRun = runtime.store.findRunByActiveThread(ctx.threadId);
        if (boundRun) {
          const detail = await runtime.getRunDetail(boundRun.id);
          return textResult(summarizeRunDetail(detail));
        }

        // Regular user chat overview for the current (or requested) project
        const targetProjectId = params.bbProjectId?.trim() || ctx.projectId || null;
        const settings = runtime.store.getSettings();
        const project = targetProjectId
          ? runtime.store.findProjectByBbProjectId(targetProjectId)
          : null;
        const effectiveCascades = resolveEffectiveCascades(settings.cascades, project);
        const effectiveTrack = project?.defaultTrack ?? settings.defaultTrack;

        const ACTIVE_LIMIT = 50;
        const activeRunRows = targetProjectId
          ? runtime.store.listRunsByBbProject(targetProjectId, {
              activeOnly: true,
              limit: ACTIVE_LIMIT,
            })
          : runtime.store.listActiveRuns(ACTIVE_LIMIT);
        const totalActiveRuns = targetProjectId
          ? runtime.store.countRunsByBbProject(targetProjectId, true)
          : activeRunRows.length;
        const totalProjectRuns = targetProjectId
          ? runtime.store.countRunsByBbProject(targetProjectId, false)
          : totalActiveRuns;

        let availableChanges: Array<{
          readonly id: string;
          readonly title: string;
          readonly tasksCompleted: number;
          readonly tasksTotal: number;
        }> = [];
        let openspecDetected = false;
        let resolvedProjectKey = project?.projectKey ?? null;
        if (targetProjectId) {
          try {
            const envId = await resolveCallerEnvironmentId(
              bb,
              ctx.threadId,
              targetProjectId,
            );
            const listed = await runtime.listProjectChanges({
              bbProjectId: targetProjectId,
              environmentId: envId,
            });
            resolvedProjectKey = listed.projectKey;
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

        const now = Date.now();
        const activeCooldowns = runtime.store
          .listModelHealth()
          .filter((h) => h.cooldownUntil !== null && h.cooldownUntil > now)
          .map((h) => ({
            key: h.key,
            providerId: h.providerId,
            model: h.model,
            quotaPoolKey: h.quotaPoolKey,
            cooldownUntil: h.cooldownUntil,
            lastError: h.lastError,
          }));

        const configuredStageCounts = Object.fromEntries(
          MODEL_STAGES.map((st) => [
            st,
            effectiveCascades[st].filter((c) => c.enabled).length,
          ]),
        );
        const effectiveCascadeSummary = Object.fromEntries(
          MODEL_STAGES.map((st) => [
            st,
            effectiveCascades[st].map((c) => ({
              id: c.id,
              providerId: c.providerId,
              model: c.model,
              reasoningLevel: c.reasoningLevel ?? null,
              enabled: c.enabled,
            })),
          ]),
        );

        const activeRuns = activeRunRows.map((run) => {
          const findings = runtime.store.listFindings(run.id);
          const pendingAmendments = runtime.store
            .listAmendments(run.id)
            .filter((a) => a.status === "pending").length;
          const pendingClarifications = runtime.store
            .listClarifications(run.id)
            .filter((c) => c.status === "pending").length;
          return {
            runId: run.id,
            changeId: run.changeId,
            title: run.title,
            track: run.track,
            stage: run.stage,
            status: run.status,
            activeThreadId: run.activeThreadId,
            openBlockingFindings: listBlockingFindings(findings).length,
            pendingAmendments,
            pendingClarifications,
            awaitingPlanApproval:
              run.stage === "plan" &&
              run.planStatus === "draft" &&
              run.status === "waiting_approval",
            blockedReason: run.blockedReason,
          };
        });

        return textResult({
          mode: "project_overview",
          bbProjectId: targetProjectId,
          projectKey: resolvedProjectKey,
          defaultTrack: effectiveTrack,
          autoApprovePlan: settings.autoApprovePlan,
          enableParallelWorktrees: settings.failover.enableParallelWorktrees,
          maxWaveConcurrency: settings.failover.maxWaveConcurrency,
          configuredStageCounts,
          effectiveCascades: effectiveCascadeSummary,
          activeCooldowns,
          openspecDetected,
          availableOpenSpecChanges: availableChanges,
          activeRuns,
          totalActiveRuns,
          activeRunsTruncated: totalActiveRuns > activeRuns.length,
          completedCount: Math.max(0, totalProjectRuns - totalActiveRuns),
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  // ─── User Chat Operator Tools (Physically blocked on managed threads/descendants) ───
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
        .describe(
          "Delivery track: lite (fast single-slice), standard (Wave DAG + parallel review), or strict (full spec_review + holdout + simplify).",
        ),
      autoApprovePlan: z
        .boolean()
        .optional()
        .describe(
          "If true, automatically approves the generated Wave DAG plan instead of pausing for review.",
        ),
      title: z
        .string()
        .min(1)
        .optional()
        .describe("Optional display title for this delivery run."),
      bbProjectId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional BB project ID; defaults to the current chat thread's project."),
      environmentId: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Optional BB environment/worktree ID; defaults to the current chat thread's environment when targeting the same project.",
        ),
    }),
    async execute(params, ctx) {
      try {
        await assertOperatorChatCaller(bb, runtime, ctx.threadId);
        const changeId = validateChangeId(params.changeId);
        const bbProjectId = params.bbProjectId?.trim() || ctx.projectId;
        if (!bbProjectId) {
          throw new Error(
            "Cannot determine BB project ID. Pass bbProjectId explicitly or run from inside a project thread.",
          );
        }
        const envId =
          params.environmentId?.trim() ||
          (await resolveCallerEnvironmentId(bb, ctx.threadId, bbProjectId));
        const cleanTitle = params.title?.trim();
        const detail = await runtime.startRun({
          bbProjectId,
          environmentId: envId,
          changeId,
          ...(cleanTitle ? { title: cleanTitle } : {}),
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
        .describe(
          "Optional run ID; auto-selected ONLY when the current project has strictly one active (non-completed) run.",
        ),
      note: z.string().optional().describe("Approval note, pause reason, or switch reason."),
      feedback: z
        .string()
        .optional()
        .describe("Revision feedback when rejecting a Wave DAG plan."),
      clarificationId: z
        .string()
        .optional()
        .describe(
          "Clarification ID (auto-selected when strictly one pending clarification exists).",
        ),
      answer: z.string().optional().describe("Operator answer text for answer_clarification."),
      amendmentId: z
        .string()
        .optional()
        .describe("Amendment ID (auto-selected when strictly one pending amendment exists)."),
      topic: z.string().optional().describe("Topic for add_settled_decision."),
      decision: z.string().optional().describe("Locked decision text for add_settled_decision."),
      rationale: z.string().optional().describe("Optional context for add_settled_decision."),
      waveId: z
        .string()
        .optional()
        .describe(
          "Wave ID: auto-selected for retry_wave when strictly one failed/rolled_back wave exists; required explicitly for cleanup_worktree.",
        ),
      gateKind: z
        .enum(["fast", "milestone", "holdout"])
        .optional()
        .describe("Gate type for run_gates (defaults to fast)."),
      checkpointId: z.string().optional().describe("Checkpoint ID for rollback."),
      force: z
        .boolean()
        .optional()
        .describe(
          "Force cleanup of an unmerged/dirty worktree (only when explicitly confirmed by user).",
        ),
    }),
    async execute(params, ctx) {
      try {
        await assertOperatorChatCaller(bb, runtime, ctx.threadId);
        const runId = resolveOperatorTargetRunId(runtime, params.runId, ctx.projectId);
        const note = params.note?.trim() || undefined;

        if (params.action === "approve_plan") {
          const detail = await runtime.approvePlan({ runId, note });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "reject_plan") {
          const feedback = params.feedback?.trim() || note;
          if (!feedback) throw new Error("reject_plan requires non-empty `feedback`.");
          const detail = await runtime.rejectPlan({ runId, feedback });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (
          params.action === "answer_clarification" ||
          params.action === "dismiss_clarification"
        ) {
          let targetId = params.clarificationId?.trim();
          if (!targetId) {
            const pending = runtime.store
              .listClarifications(runId)
              .filter((c) => c.status === "pending");
            if (pending.length === 1 && pending[0]) {
              targetId = pending[0].id;
            } else {
              const ids = pending.map((c) => c.id).join(", ");
              throw new Error(
                `Specify clarificationId explicitly (${pending.length} pending${ids ? `: ${ids}` : ""}).`,
              );
            }
          }
          if (params.action === "answer_clarification") {
            const answer = params.answer?.trim();
            if (!answer) {
              throw new Error("answer_clarification requires non-empty `answer`.");
            }
            const detail = await runtime.answerClarification({
              runId,
              clarificationId: targetId,
              answer,
            });
            return textResult({
              ok: true,
              action: params.action,
              clarificationId: targetId,
              ...summarizeRunDetail(detail),
            });
          }
          const detail = await runtime.dismissClarification({
            runId,
            clarificationId: targetId,
            note,
          });
          return textResult({
            ok: true,
            action: params.action,
            clarificationId: targetId,
            ...summarizeRunDetail(detail),
          });
        }
        if (
          params.action === "approve_amendment" ||
          params.action === "reject_amendment"
        ) {
          let targetId = params.amendmentId?.trim();
          if (!targetId) {
            const pending = runtime.store
              .listAmendments(runId)
              .filter((a) => a.status === "pending");
            if (pending.length === 1 && pending[0]) {
              targetId = pending[0].id;
            } else {
              const ids = pending.map((a) => a.id).join(", ");
              throw new Error(
                `Specify amendmentId explicitly (${pending.length} pending${ids ? `: ${ids}` : ""}).`,
              );
            }
          }
          const detail = await runtime.decideAmendment({
            runId,
            amendmentId: targetId,
            status: params.action === "approve_amendment" ? "approved" : "rejected",
            note,
          });
          return textResult({
            ok: true,
            action: params.action,
            amendmentId: targetId,
            ...summarizeRunDetail(detail),
          });
        }
        if (params.action === "add_settled_decision") {
          const topic = params.topic?.trim();
          const decision = params.decision?.trim();
          if (!topic || !decision) {
            throw new Error("add_settled_decision requires non-empty `topic` and `decision`.");
          }
          const detail = await runtime.addSettledDecision({
            runId,
            topic,
            decision,
            rationale: params.rationale?.trim() || undefined,
          });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "advance") {
          const detail = await runtime.advanceRun(runId, true);
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "pause") {
          const detail = await runtime.pauseRun(runId, note);
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "resume") {
          const detail = await runtime.resumeRun(runId, true);
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "switch_next_model") {
          const detail = await runtime.switchNextModel({ runId, reason: note });
          return textResult({ ok: true, action: params.action, ...summarizeRunDetail(detail) });
        }
        if (params.action === "retry_wave") {
          let targetWaveId = params.waveId?.trim();
          if (!targetWaveId) {
            const failed = runtime.store
              .listWaves(runId)
              .filter((w) => w.status === "failed" || w.status === "rolled_back");
            if (failed.length === 1 && failed[0]) {
              targetWaveId = failed[0].id;
            } else {
              const ids = failed.map((w) => `${w.id} (${w.waveKey || `w${w.seq}`})`).join(", ");
              throw new Error(
                `Specify waveId explicitly (${failed.length} failed/rolled_back wave(s)${ids ? `: ${ids}` : ""}).`,
              );
            }
          }
          const detail = await runtime.retryFailedWave({ runId, waveId: targetWaveId });
          return textResult({
            ok: true,
            action: params.action,
            waveId: targetWaveId,
            ...summarizeRunDetail(detail),
          });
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
            runId,
            kind,
            summary: res.summary,
          });
        }
        if (params.action === "rollback") {
          const checkpointId = params.checkpointId?.trim();
          if (!checkpointId) {
            throw new Error("rollback requires non-empty `checkpointId`.");
          }
          const detail = await runtime.rollbackWave({ runId, checkpointId });
          return textResult({
            ok: true,
            action: params.action,
            checkpointId,
            ...summarizeRunDetail(detail),
          });
        }
        if (params.action === "cleanup_worktree") {
          const waveId = params.waveId?.trim();
          if (!waveId) {
            throw new Error("cleanup_worktree requires explicit `waveId`.");
          }
          const res = await runtime.cleanupWaveWorktree({
            runId,
            waveId,
            force: Boolean(params.force),
          });
          return textResult({
            ok: res.removed,
            action: params.action,
            runId,
            waveId,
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
      "Configure Spec Harness global or project settings directly from user chat: seed recommended model cascades, reorder/toggle candidates, reset model cooldowns, mount optional per-stage skills, or adjust global defaults (defaultTrack, autoApprovePlan, worktree concurrency, parallelReviewers).",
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
      cooldownKey: z
        .string()
        .optional()
        .describe("Specific model health key to clear; omit to clear all active cooldowns."),
      skills: z.array(z.string().min(1)).optional(),
      projectKey: z
        .string()
        .optional()
        .describe("Optional Spec Harness projectKey for project-scoped cascade/skill actions."),
      bbProjectId: z
        .string()
        .optional()
        .describe("Optional BB project ID (auto-resolves projectKey) for project-scoped actions."),
      overwrite: z.boolean().optional(),
      defaultTrack: trackSchema.optional(),
      autoApprovePlan: z.boolean().optional(),
      enableParallelWorktrees: z.boolean().optional(),
      maxWaveConcurrency: z.number().int().min(1).max(4).optional(),
      parallelReviewers: z.number().int().min(1).max(3).optional(),
    }),
    async execute(params, ctx) {
      try {
        await assertOperatorChatCaller(bb, runtime, ctx.threadId);
        const hasProjectScope =
          params.projectKey !== undefined || params.bbProjectId !== undefined;

        if (params.action === "reset_cooldown") {
          if (hasProjectScope) {
            throw new Error(
              "reset_cooldown applies to global model health cooldowns and does not accept projectKey/bbProjectId.",
            );
          }
          if (params.cooldownKey !== undefined && !params.cooldownKey.trim()) {
            throw new Error(
              "cooldownKey cannot be empty. Omit cooldownKey to clear all cooldowns, or pass a valid key from spec_harness_status.",
            );
          }
          const cleared = runtime.resetModelCooldown(params.cooldownKey?.trim() ?? null);
          return textResult({
            ok: true,
            action: params.action,
            cooldownKey: params.cooldownKey?.trim() ?? null,
            cleared,
          });
        }

        if (params.action === "set_defaults") {
          if (hasProjectScope) {
            throw new Error(
              "set_defaults updates global Spec Harness defaults and does not accept projectKey/bbProjectId.",
            );
          }
          const current = runtime.store.getSettings();
          const updated = runtime.updateSettings({
            ...current,
            ...(params.defaultTrack !== undefined ? { defaultTrack: params.defaultTrack } : {}),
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

        const { projectKey, project } = resolveConfigureProjectKey(runtime, {
          projectKey: params.projectKey,
          bbProjectId: params.bbProjectId,
        });

        if (params.action === "seed_cascades") {
          const res = await runtime.seedRecommendedCascades({
            overwrite: Boolean(params.overwrite),
            projectKey,
          });
          return textResult({
            ok: true,
            action: params.action,
            projectKey,
            seededCount: res.seededCount,
            summary: res.summary,
          });
        }

        if (params.action === "move_candidate") {
          const candidateId = params.candidateId?.trim();
          if (!params.stage || !candidateId || params.to === undefined) {
            throw new Error("move_candidate requires `stage`, `candidateId`, and `to`.");
          }
          const settings = runtime.store.getSettings();
          const current =
            project?.cascadeOverrides[params.stage] ?? settings.cascades[params.stage];
          if (!current.some((c) => c.id === candidateId)) {
            const validIds = current.map((c) => `${c.id} (${c.providerId}/${c.model})`).join(", ");
            throw new Error(
              `Candidate "${candidateId}" not found in stage "${params.stage}". Available: ${validIds || "(none)"}.`,
            );
          }
          let next = current;
          if (typeof params.to === "string") {
            next = moveCandidate(current, candidateId, params.to);
          } else {
            const idx = Math.max(0, Math.min(current.length - 1, params.to));
            const copy = [...current];
            const curIdx = copy.findIndex((c) => c.id === candidateId);
            if (curIdx >= 0) {
              const [picked] = copy.splice(curIdx, 1);
              if (picked) copy.splice(idx, 0, picked);
              next = copy;
            }
          }
          await runtime.reorderModelCascade({
            stage: params.stage,
            orderedIds: next.map((c) => c.id),
            projectKey,
          });
          return textResult({
            ok: true,
            action: params.action,
            projectKey,
            stage: params.stage,
            order: next.map((c) => `${c.providerId}/${c.model} (${c.id})`),
          });
        }

        if (params.action === "toggle_candidate") {
          const candidateId = params.candidateId?.trim();
          if (!params.stage || !candidateId || params.enabled === undefined) {
            throw new Error("toggle_candidate requires `stage`, `candidateId`, and `enabled`.");
          }
          const settings = runtime.store.getSettings();
          const current =
            project?.cascadeOverrides[params.stage] ?? settings.cascades[params.stage];
          if (!current.some((c) => c.id === candidateId)) {
            const validIds = current.map((c) => `${c.id} (${c.providerId}/${c.model})`).join(", ");
            throw new Error(
              `Candidate "${candidateId}" not found in stage "${params.stage}". Available: ${validIds || "(none)"}.`,
            );
          }
          await runtime.toggleModelCandidate({
            stage: params.stage,
            candidateId,
            enabled: params.enabled,
            projectKey,
          });
          return textResult({
            ok: true,
            action: params.action,
            projectKey,
            stage: params.stage,
            candidateId,
            enabled: params.enabled,
          });
        }

        if (params.action === "set_stage_skills") {
          if (!params.stage || !params.skills) {
            throw new Error("set_stage_skills requires `stage` and `skills`.");
          }
          const normalizedSkills: string[] = [];
          const seen = new Set<string>();
          for (const rawSkill of params.skills) {
            const clean = rawSkill.trim();
            if (!clean) {
              throw new Error("Stage skill names cannot be blank.");
            }
            if (clean === "spec-harness") {
              throw new Error(
                'Cannot mount "spec-harness" in stageSkills — it is already always mounted by the plugin.',
              );
            }
            if (/[\r\n`]/.test(clean)) {
              throw new Error(`Invalid characters in skill name: "${clean}".`);
            }
            if (!seen.has(clean)) {
              seen.add(clean);
              normalizedSkills.push(clean);
            }
          }
          if (projectKey && project) {
            runtime.updateProjectConfig({
              projectKey,
              stageSkillsOverrides: {
                ...project.stageSkillsOverrides,
                [params.stage]: normalizedSkills,
              },
            });
          } else {
            const current = runtime.store.getSettings();
            runtime.updateSettings({
              ...current,
              stageSkills: {
                ...current.stageSkills,
                [params.stage]: normalizedSkills,
              },
            });
          }
          return textResult({
            ok: true,
            action: params.action,
            projectKey,
            stage: params.stage,
            skills: normalizedSkills,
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
      summary: z
        .string()
        .min(5)
        .describe("Factual summary of changes implemented and local checks verified."),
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
      targetFile: z
        .string()
        .min(1)
        .describe("Relative OpenSpec file path, e.g. openspec/changes/<id>/design.md"),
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
      summary: z
        .string()
        .min(5)
        .describe("Concise overview of wave decomposition and concurrency strategy."),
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
        .describe(
          "What you already verified in code/OpenSpec and why this decision blocks planning.",
        ),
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
    summary:
      "Control deterministic OpenSpec delivery runs, model cascades, host gates, and checkpoints",
    commands: [
      {
        name: "status",
        summary: "Show active runs, findings summary, and model cooldown health",
        usage: "bb spec-harness status [runId] [--run <runId>] [--json]",
      },
      {
        name: "changes",
        summary: "List discovered OpenSpec changes for the current or target project",
        usage:
          "bb spec-harness changes [--project <bbProjectId>] [--environment <envId>] [--json]",
      },
      {
        name: "start",
        summary: "Start a new Spec Harness run for an OpenSpec change",
        usage:
          "bb spec-harness start <changeId> [--project <bbProjectId>] [--environment <envId>] [--track lite|standard|strict] [--auto-approve-plan] [--json]",
      },
      {
        name: "plan",
        summary: "Approve or reject a draft Wave DAG plan",
        usage:
          "bb spec-harness plan <approve|reject> <runId> [--note <text> | --feedback <text>] [--json]",
      },
      {
        name: "clarify",
        summary: "Answer or dismiss a pending clarification question",
        usage:
          "bb spec-harness clarify <answer|dismiss> <runId> [--id <clarificationId>] [--answer <text> | --note <text>] [--json]",
      },
      {
        name: "amendment",
        summary: "Approve or reject a pending Spec amendment proposal",
        usage:
          "bb spec-harness amendment <approve|reject> <runId> [--id <amendmentId>] [--note <text>] [--json]",
      },
      {
        name: "wave",
        summary: "Retry a failed wave slice, probe liveness, or clean up an isolated worktree",
        usage:
          "bb spec-harness wave <retry|probe|cleanup> <runId> [--wave <waveId>] [--force] [--json]",
      },
      {
        name: "switch",
        summary: "Switch the current stage to the next ordered model candidate",
        usage: "bb spec-harness switch <runId> [--reason <text>] [--json]",
      },
      {
        name: "advance",
        summary: "Advance or dispatch the current stage for a run",
        usage: "bb spec-harness advance <runId> [--json]",
      },
      {
        name: "pause",
        summary: "Pause a run safely (stops active threads while preserving worktrees)",
        usage: "bb spec-harness pause <runId> [--reason <text>] [reason...]",
      },
      {
        name: "resume",
        summary: "Resume a paused or blocked run",
        usage: "bb spec-harness resume <runId> [--json]",
      },
      {
        name: "rollback",
        summary: "Roll back workspace to a pre-wave Git checkpoint",
        usage: "bb spec-harness rollback --run <runId> --checkpoint <checkpointId>",
      },
      {
        name: "gates",
        summary: "Run project Host gates on demand (fast / milestone / holdout)",
        usage: "bb spec-harness gates run --run <runId> --kind fast|milestone|holdout",
      },
      {
        name: "cascade",
        summary: "Inspect or reorder per-stage model cascades",
        usage:
          "bb spec-harness cascade <list|move|toggle|reset> [--stage <stage>] [--id <candidateId>] [--to up|down|top|index]",
      },
      {
        name: "doctor",
        summary: "Check live BB providers, OpenSpec availability, and model cooldowns",
        usage: "bb spec-harness doctor",
      },
    ],
    async run(argv, ctx) {
      const sub = argv[0] ?? "status";
      const rest = argv.slice(1);

      try {
        // ── Read-Only CLI Subcommands ───────────────────────────────────────
        if (sub === "status") {
          const parsed = parseCliArgs(rest, { valueFlags: ["--run"] });
          const asJson = parsed.bools.has("--json");
          const runId = (parsed.flags.get("--run") ?? parsed.positionals[0])?.trim();

          if (ctx.threadId) {
            const callerPriv = await inspectCallerThreadPrivilege(
              bb,
              runtime,
              ctx.threadId,
            );
            if (callerPriv.restricted) {
              if (
                runId &&
                (!callerPriv.boundManagedRunId || runId !== callerPriv.boundManagedRunId)
              ) {
                throw new Error(
                  "Permission denied: managed execution threads may only inspect their own bound run.",
                );
              }
              if (!callerPriv.boundManagedRunId) {
                throw new Error("No Spec Harness run is bound to this restricted thread.");
              }
              const detail = await runtime.getRunDetail(callerPriv.boundManagedRunId);
              return {
                exitCode: 0,
                stdout: asJson
                  ? JSON.stringify(detail, null, 2)
                  : `Run ${detail.run.id} [${detail.run.changeId}] | track=${detail.run.track} | stage=${detail.run.stage} | status=${detail.run.status}`,
                stderr: "",
              };
            }
          }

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
          const parsed = parseCliArgs(rest, {
            valueFlags: ["--project", "--environment"],
          });
          const asJson = parsed.bools.has("--json");
          const projectId = (parsed.flags.get("--project") ?? ctx.projectId)?.trim();
          if (!projectId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness changes --project <bbProjectId> [--environment <envId>] [--json]",
            };
          }
          const envId =
            parsed.flags.get("--environment")?.trim() ||
            (await resolveCallerEnvironmentId(bb, ctx.threadId, projectId));
          const listed = await runtime.listProjectChanges({
            bbProjectId: projectId,
            environmentId: envId,
          });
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
              MODEL_STAGES.map((s) => [
                s,
                settings.cascades[s].filter((c) => c.enabled).length,
              ]),
            ),
            activeCooldowns: health.filter(
              (h) => h.cooldownUntil && h.cooldownUntil > Date.now(),
            ).length,
          };
          return {
            exitCode: 0,
            stdout: JSON.stringify(report, null, 2),
            stderr: "",
          };
        }

        if (sub === "cascade" && (rest[0] === undefined || rest[0] === "list")) {
          const parsed = parseCliArgs(rest[0] === "list" ? rest.slice(1) : rest, {
            valueFlags: ["--stage"],
          });
          const asJson = parsed.bools.has("--json");
          const stageFilter = parsed.flags.get("--stage") as ModelStage | undefined;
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
                  stageFilter
                    ? { [stageFilter]: settings.cascades[stageFilter] }
                    : settings.cascades,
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

        // ── Operator Write CLI Subcommands (Zero-Trust Guard when ctx.threadId or managed worktree cwd present) ──
        await assertOperatorChatCaller(bb, runtime, ctx.threadId, {
          allowNoThread: true,
          cwd: ctx.cwd,
        });

        if (sub === "start") {
          const parsed = parseCliArgs(rest, {
            valueFlags: ["--project", "--environment", "--track", "--change", "--title"],
            boolFlags: ["--auto-approve-plan"],
          });
          const asJson = parsed.bools.has("--json");
          const projectId = (parsed.flags.get("--project") ?? ctx.projectId)?.trim();
          const trackRaw = parsed.flags.get("--track");
          const autoApprovePlan = parsed.bools.has("--auto-approve-plan");
          const rawChangeId = parsed.flags.get("--change") ?? parsed.positionals[0];
          const cleanTitle = parsed.flags.get("--title")?.trim();
          if (!rawChangeId || !projectId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness start <changeId> --project <bbProjectId> [--environment <envId>] [--track lite|standard|strict] [--auto-approve-plan]",
            };
          }
          const changeId = validateChangeId(rawChangeId);
          let track: Track | undefined;
          if (trackRaw) {
            const parsedTrack = trackSchema.safeParse(trackRaw);
            if (!parsedTrack.success) {
              return { exitCode: 1, stdout: "", stderr: `Invalid track: ${trackRaw}` };
            }
            track = parsedTrack.data;
          }
          const envId =
            parsed.flags.get("--environment")?.trim() ||
            (await resolveCallerEnvironmentId(bb, ctx.threadId, projectId));
          const detail = await runtime.startRun({
            bbProjectId: projectId,
            environmentId: envId,
            changeId,
            ...(cleanTitle ? { title: cleanTitle } : {}),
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
          const action = rest[0];
          const parsed = parseCliArgs(rest.slice(1), {
            valueFlags: ["--run", "--note", "--feedback"],
          });
          const asJson = parsed.bools.has("--json");
          const runId = (parsed.flags.get("--run") ?? parsed.positionals[0])?.trim();
          const note = parsed.flags.get("--note")?.trim() || undefined;
          const feedback = parsed.flags.get("--feedback")?.trim() || note;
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
            return {
              exitCode: 1,
              stdout: "",
              stderr: "plan reject requires non-empty --feedback <text>",
            };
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
          const action = rest[0];
          const parsed = parseCliArgs(rest.slice(1), {
            valueFlags: ["--run", "--id", "--answer", "--note"],
          });
          const asJson = parsed.bools.has("--json");
          const runId = (parsed.flags.get("--run") ?? parsed.positionals[0])?.trim();
          const clarId = parsed.flags.get("--id")?.trim();
          const answer = (
            parsed.flags.get("--answer") ?? parsed.flags.get("--note")
          )?.trim();
          if (!runId || (action !== "answer" && action !== "dismiss")) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness clarify <answer|dismiss> <runId> [--id <clarificationId>] --answer <text>",
            };
          }
          let targetId = clarId;
          if (!targetId) {
            const pending = runtime.store
              .listClarifications(runId)
              .filter((c) => c.status === "pending");
            if (pending.length === 1 && pending[0]) {
              targetId = pending[0].id;
            } else {
              const ids = pending.map((c) => c.id).join(", ");
              return {
                exitCode: 1,
                stdout: "",
                stderr: `Specify --id <clarificationId> (${pending.length} pending${ids ? `: ${ids}` : ""}).`,
              };
            }
          }
          if (action === "answer") {
            if (!answer) {
              return {
                exitCode: 1,
                stdout: "",
                stderr: "clarify answer requires non-empty --answer <text>",
              };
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
            note: answer || undefined,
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
          const action = rest[0];
          const parsed = parseCliArgs(rest.slice(1), {
            valueFlags: ["--run", "--id", "--note"],
          });
          const asJson = parsed.bools.has("--json");
          const runId = (parsed.flags.get("--run") ?? parsed.positionals[0])?.trim();
          const amdId = parsed.flags.get("--id")?.trim();
          const note = parsed.flags.get("--note")?.trim() || undefined;
          if (!runId || (action !== "approve" && action !== "reject")) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness amendment <approve|reject> <runId> [--id <amendmentId>] [--note <text>]",
            };
          }
          let targetId = amdId;
          if (!targetId) {
            const pending = runtime.store
              .listAmendments(runId)
              .filter((a) => a.status === "pending");
            if (pending.length === 1 && pending[0]) {
              targetId = pending[0].id;
            } else {
              const ids = pending.map((a) => a.id).join(", ");
              return {
                exitCode: 1,
                stdout: "",
                stderr: `Specify --id <amendmentId> (${pending.length} pending${ids ? `: ${ids}` : ""}).`,
              };
            }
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
          const action = rest[0];
          const parsed = parseCliArgs(rest.slice(1), {
            valueFlags: ["--run", "--wave"],
            boolFlags: ["--force"],
          });
          const asJson = parsed.bools.has("--json");
          const runId = (parsed.flags.get("--run") ?? parsed.positionals[0])?.trim();
          const waveId = parsed.flags.get("--wave")?.trim();
          const force = parsed.bools.has("--force");
          if (
            !runId ||
            (action !== "retry" && action !== "probe" && action !== "cleanup")
          ) {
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
            let targetWaveId = waveId;
            if (!targetWaveId) {
              const failed = runtime.store
                .listWaves(runId)
                .filter((w) => w.status === "failed" || w.status === "rolled_back");
              if (failed.length === 1 && failed[0]) {
                targetWaveId = failed[0].id;
              } else {
                const ids = failed.map((w) => w.id).join(", ");
                return {
                  exitCode: 1,
                  stdout: "",
                  stderr: `Specify --wave <waveId> (${failed.length} failed wave(s)${ids ? `: ${ids}` : ""}).`,
                };
              }
            }
            const detail = await runtime.retryFailedWave({
              runId,
              waveId: targetWaveId,
            });
            return {
              exitCode: 0,
              stdout: asJson
                ? JSON.stringify(detail, null, 2)
                : `Retried wave ${targetWaveId}; status=${detail.run.status}.`,
              stderr: "",
            };
          }
          if (!waveId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "wave cleanup requires --wave <waveId>",
            };
          }
          const res = await runtime.cleanupWaveWorktree({ runId, waveId, force });
          return {
            exitCode: res.removed ? 0 : 1,
            stdout: asJson
              ? JSON.stringify({ runId, waveId, ...res }, null, 2)
              : res.removed
                ? `Cleaned worktree for wave ${waveId}.`
                : `Retained worktree: ${res.retainedReason ?? "safety check"}.`,
            stderr: "",
          };
        }

        if (sub === "switch") {
          const parsed = parseCliArgs(rest, { valueFlags: ["--run", "--reason"] });
          const asJson = parsed.bools.has("--json");
          const runId = (parsed.flags.get("--run") ?? parsed.positionals[0])?.trim();
          const reason = parsed.flags.get("--reason")?.trim() || undefined;
          if (!runId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "Usage: bb spec-harness switch <runId> [--reason <text>]",
            };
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
          const parsed = parseCliArgs(rest, { valueFlags: ["--run"] });
          const asJson = parsed.bools.has("--json");
          const runId = (parsed.flags.get("--run") ?? parsed.positionals[0])?.trim();
          if (!runId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "Usage: bb spec-harness advance [--run] <runId>",
            };
          }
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
          const parsed = parseCliArgs(rest, { valueFlags: ["--run", "--reason"] });
          const asJson = parsed.bools.has("--json");
          const runFlag = parsed.flags.get("--run")?.trim();
          const runId = runFlag ?? parsed.positionals[0]?.trim();
          const reasonPos = runFlag ? parsed.positionals : parsed.positionals.slice(1);
          const reason =
            parsed.flags.get("--reason")?.trim() || reasonPos.join(" ").trim() || undefined;
          if (!runId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "Usage: bb spec-harness pause [--run] <runId> [--reason <text>]",
            };
          }
          const detail = await runtime.pauseRun(runId, reason);
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Paused run ${detail.run.id}.`,
            stderr: "",
          };
        }

        if (sub === "resume") {
          const parsed = parseCliArgs(rest, { valueFlags: ["--run"] });
          const asJson = parsed.bools.has("--json");
          const runId = (parsed.flags.get("--run") ?? parsed.positionals[0])?.trim();
          if (!runId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "Usage: bb spec-harness resume [--run] <runId>",
            };
          }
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
          const parsed = parseCliArgs(rest, { valueFlags: ["--run", "--checkpoint"] });
          const asJson = parsed.bools.has("--json");
          const runFlag = parsed.flags.get("--run")?.trim();
          const cpFlag = parsed.flags.get("--checkpoint")?.trim();
          const runId = runFlag ?? parsed.positionals[0]?.trim();
          const checkpointId =
            cpFlag ?? (runFlag ? parsed.positionals[0] : parsed.positionals[1])?.trim();
          if (!runId || !checkpointId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness rollback --run <runId> --checkpoint <checkpointId>",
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
          const action = rest[0];
          const parsed = parseCliArgs(rest.slice(1), {
            valueFlags: ["--run", "--kind"],
          });
          const asJson = parsed.bools.has("--json");
          const kindRaw = parsed.flags.get("--kind") ?? "fast";
          const runId = (parsed.flags.get("--run") ?? parsed.positionals[0])?.trim();
          if (action !== "run" || !runId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness gates run --run <runId> --kind fast|milestone|holdout",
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
              ? JSON.stringify({ runId, kind: kindRaw, summary: res.summary }, null, 2)
              : `${kindRaw} gate: ${res.summary.passed && !res.summary.treeTampered ? "PASSED" : "FAILED"} (${res.summary.results.length} check(s))`,
            stderr: "",
          };
        }

        if (sub === "cascade") {
          const action = rest[0];
          const subArgs = rest.slice(1);
          if (action === "move") {
            const parsed = parseCliArgs(subArgs, {
              valueFlags: ["--stage", "--id", "--to"],
            });
            let pos = 0;
            const nextPos = () => parsed.positionals[pos++];
            const stage = (parsed.flags.get("--stage") ?? nextPos()) as
              | ModelStage
              | undefined;
            const candidateId = (parsed.flags.get("--id") ?? nextPos())?.trim();
            const target = (parsed.flags.get("--to") ?? nextPos())?.trim();
            if (!stage || !MODEL_STAGES.includes(stage) || !candidateId || !target) {
              return {
                exitCode: 1,
                stdout: "",
                stderr:
                  "Usage: bb spec-harness cascade move --stage <stage> --id <candidateId> --to <up|down|top|index>",
              };
            }
            const current = runtime.store.getSettings().cascades[stage];
            if (!current.some((c) => c.id === candidateId)) {
              return {
                exitCode: 1,
                stdout: "",
                stderr: `Candidate "${candidateId}" not found in stage "${stage}".`,
              };
            }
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
            const parsed = parseCliArgs(subArgs, { valueFlags: ["--stage", "--id"] });
            let pos = 0;
            const nextPos = () => parsed.positionals[pos++];
            const stage = (parsed.flags.get("--stage") ?? nextPos()) as
              | ModelStage
              | undefined;
            const candidateId = (parsed.flags.get("--id") ?? nextPos())?.trim();
            const state = nextPos();
            if (
              !stage ||
              !MODEL_STAGES.includes(stage) ||
              !candidateId ||
              (state !== "on" && state !== "off")
            ) {
              return {
                exitCode: 1,
                stdout: "",
                stderr:
                  "Usage: bb spec-harness cascade toggle --stage <stage> --id <candidateId> <on|off>",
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
            const parsed = parseCliArgs(subArgs, { valueFlags: ["--key"] });
            const keyFlag = parsed.flags.get("--key");
            if (keyFlag !== undefined && !keyFlag.trim()) {
              return {
                exitCode: 1,
                stdout: "",
                stderr: "--key cannot be empty.",
              };
            }
            const key = keyFlag?.trim() ?? parsed.positionals[0]?.trim() ?? null;
            const cleared = runtime.resetModelCooldown(key);
            return {
              exitCode: 0,
              stdout: `Cleared cooldown state for ${cleared} model health record(s).`,
              stderr: "",
            };
          }
          return {
            exitCode: 1,
            stdout: "",
            stderr: `Unknown cascade action "${action ?? ""}". Expected list, move, toggle, or reset.`,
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
