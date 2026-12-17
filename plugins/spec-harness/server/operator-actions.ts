import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  EFFICIENCY_PRESETS,
  MODEL_STAGES,
  type ProjectConfig,
  antiGoodhartConfigSchema,
  antiGoodhartCustomRuleSchema,
  antiGoodhartEnforcementModeSchema,
  antiGoodhartRuleIdSchema,
  scopeEnforcementModeSchema,
  efficiencyPatchSchema,
  efficiencyPresetIdSchema,
  entryModeSchema,
  ephemeralRunProfileInputSchema,
  findingDimensionSchema,
  gateCommandSchema,
  holdoutSlotSchema,
  modelCandidateSchema,
  modelStageSchema,
  p0WaiverPolicySchema,
  parallelIsolationModeSchema,
  parentLeadAutonomyModeSchema,
  parentNotificationModeSchema,
  runOptionsOverrideSchema,
  settledDecisionInputSchema,
  specStorageModeSchema,
  stripUndefinedFields,
  trackSchema,
  waveWorkerTierSchema,
} from "../lib/schemas.ts";

// Default-free partial patch schemas for `settings.update` so omitted nested keys
// are NEVER silently overwritten with Zod `.default(...)` values.
const budgetPatchSchema = z.object({
  maxTokens: z.number().int().min(10_000).max(100_000_000).optional(),
  maxDurationMin: z.number().int().min(5).max(1_440).optional(),
  maxReviewRounds: z.number().int().min(1).max(20).optional(),
  maxPremiseStrikes: z.number().int().min(1).max(10).optional(),
});

const failoverPatchSchema = z.object({
  defaultMaxRetries: z.number().int().min(0).max(5).optional(),
  defaultCooldownMs: z.number().int().min(5_000).max(86_400_000).optional(),
  compactOnSameProviderSwitch: z.boolean().optional(),
  pauseOnMidTurnDirtyFailover: z.boolean().optional(),
  heterogeneousReview: z.boolean().optional(),
  parallelReviewers: z.number().int().min(1).max(3).optional(),
  enableParallelWorktrees: z.boolean().optional(),
  parallelIsolation: parallelIsolationModeSchema.optional(),
  maxWaveConcurrency: z.number().int().min(1).max(4).optional(),
  waveStuckTimeoutSec: z.number().int().min(60).max(3600).optional(),
  handoffTranscriptMaxChars: z.number().int().min(1_000).max(24_000).optional(),
});

const antiGoodhartPatchSchema = z.object({
  enabled: z.boolean().optional(),
  enforcementMode: antiGoodhartEnforcementModeSchema.optional(),
  scopeEnforcementMode: scopeEnforcementModeSchema.optional(),
  disabledBuiltins: z.array(antiGoodhartRuleIdSchema).optional(),
  protectedGlobs: z.array(z.string()).optional(),
  maxDisableCommentDelta: z.number().int().min(0).max(50).optional(),
  customRules: z.array(antiGoodhartCustomRuleSchema).optional(),
});

const stageSkillsPatchSchema = z.object({
  plan: z.array(z.string().min(1)).optional(),
  spec_review: z.array(z.string().min(1)).optional(),
  preflight: z.array(z.string().min(1)).optional(),
  worker: z.array(z.string().min(1)).optional(),
  worker_strong: z.array(z.string().min(1)).optional(),
  diff_review: z.array(z.string().min(1)).optional(),
  simplify: z.array(z.string().min(1)).optional(),
  remediation: z.array(z.string().min(1)).optional(),
});
import { HANDOFF_CLIFF_WARNING_THRESHOLD } from "./ephemeral-workflow.ts";
import { listBlockingFindings } from "./findings.ts";
import { moveCandidate, resolveEffectiveCascades } from "./model-router.ts";
import type { SpecHarnessRuntime } from "./runtime.ts";
import { BUILT_IN_STAGE_PLAYBOOKS } from "./stage-playbooks.ts";
import {
  computeActiveDurationMs,
  detectHitBudgetCeilings,
  resolveEffectiveBudget,
} from "./state-machine.ts";
import {
  type StructuredToolErrorIssue,
  type ToolDetailMode,
  classifyStructuredToolError,
  deriveRunNextHint,
  formatGateSummaryForAgent,
  sliceUtf16Safe,
  summarizeFindingForAgent,
  toolDetailModeSchema,
} from "./tool-io.ts";
import { planPreflightInputSchema, plannedWaveInputSchema } from "./wave-dag.ts";

const SAFE_CHANGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function validateChangeId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("..") || !SAFE_CHANGE_ID_RE.test(trimmed)) {
    throw new Error(
      `Invalid changeId "${raw}". Use 1–128 alphanumeric, '.', '_', or '-' characters (no spaces, slashes, or '..').`,
    );
  }
  return trimmed;
}

export function isDirectManagedThread(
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

export async function inspectCallerThreadPrivilege(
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
        "Permission denied: Spec Harness managed execution threads cannot invoke operator control operations.",
      boundManagedRunId: bound?.id ?? null,
    };
  }

  try {
    // Direct plugin metadata check catches pre-upgrade managed threads even before `configure` runs.
    const checkLegacyManagedMeta = async (targetTid: string): Promise<string | null> => {
      if (typeof bb.sdk.threads.getPluginMetadata !== "function") return null;
      const meta = await bb.sdk.threads.getPluginMetadata({ threadId: targetTid });
      if (meta && meta.managed === true) {
        const metaRunId = typeof meta.runId === "string" ? meta.runId : null;
        runtime.store.recordManagedThreadTombstone(targetTid, metaRunId, "legacy_managed");
        return metaRunId;
      }
      return null;
    };

    const selfLegacyRunId = await checkLegacyManagedMeta(tid);
    if (selfLegacyRunId !== null || runtime.store.isManagedThread(tid)) {
      return {
        restricted: true,
        reason:
          "Permission denied: Spec Harness managed execution threads cannot invoke operator control operations.",
        boundManagedRunId:
          selfLegacyRunId ?? runtime.store.findRunByActiveThread(tid)?.id ?? null,
      };
    }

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
          "Permission denied: child threads spawned beneath Spec Harness managed threads cannot invoke operator control operations.",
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
      const ancestorLegacyRun = await checkLegacyManagedMeta(ancestorId);
      if (isDirectManagedThread(runtime, ancestorId) || ancestorLegacyRun !== null) {
        runtime.store.recordManagedThreadTombstone(tid, null, "descendant");
        return {
          restricted: true,
          reason:
            "Permission denied: descendants of Spec Harness managed execution threads cannot invoke operator control operations.",
          boundManagedRunId:
            ancestorLegacyRun ?? runtime.store.findRunByActiveThread(ancestorId)?.id ?? null,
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

export function isManagedWorktreeCwd(cwd: string | undefined): boolean {
  if (!cwd) return false;
  const normalized = cwd.replace(/\\/g, "/");
  return /(?:^|\/)(?:spec-harness-worktrees|spec-harness\/worktrees)(?:\/|$)/.test(normalized);
}

export async function assertOperatorChatCaller(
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

export async function resolveCallerEnvironmentId(
  bb: BbPluginApi,
  threadId: string | null | undefined,
  targetBbProjectId: string,
): Promise<string | null> {
  const tid = threadId?.trim();
  if (!tid) return null;
  try {
    const thread = await bb.sdk.threads.get({ threadId: tid });
    if (thread.projectId && thread.projectId !== targetBbProjectId) {
      return null;
    }
    return thread.environmentId ?? null;
  } catch {
    return null;
  }
}

export function resolveOperatorTargetRunId(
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
    "No active Spec Harness run found for this project. Start one with run.start (`bb spec-harness start`) or pass runId explicitly.",
  );
}

export function summarizeRunDetail(
  detail: Awaited<ReturnType<SpecHarnessRuntime["getRunDetail"]>>,
  mode: ToolDetailMode = "concise",
) {
  const blocking = listBlockingFindings(detail.findings);
  const pendingAmendments = detail.amendments.filter((a) => a.status === "pending");
  const pendingClarifications = detail.clarifications.filter((c) => c.status === "pending");
  const pendingArbitrations = detail.findings.filter(
    (f) => f.status === "open" && f.disputeStatus === "disputed",
  );
  const pendingP0Waivers = detail.findings.filter(
    (f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver",
  );
  const activeWaveRecord = detail.waves[detail.run.currentWaveIndex] ?? null;
  const activeWaveKey = activeWaveRecord
    ? activeWaveRecord.waveKey || `w${activeWaveRecord.seq}`
    : null;
  const nextHint = deriveRunNextHint({
    run: detail.run,
    waves: detail.waves,
    openBlockingCount: blocking.length,
    pendingAmendmentsCount: pendingAmendments.length,
    pendingClarificationsCount: pendingClarifications.length,
    pendingArbitrationsCount: pendingArbitrations.length,
    pendingP0WaiversCount: pendingP0Waivers.length,
  });

  const wavesSummary = detail.waves.map((w) => {
    const isCurrentWave = activeWaveRecord?.id === w.id;
    const expandForWavesStage =
      mode === "concise" && detail.run.stage === "waves" && isCurrentWave;
    return {
      id: w.id,
      seq: w.seq,
      waveKey: w.waveKey,
      title: w.title,
      executionMode: w.executionMode,
      ...(w.isolationHint ? { isolationHint: w.isolationHint } : {}),
      ...(w.isolationMode ? { isolationMode: w.isolationMode } : {}),
      ...(w.workerTier && (w.workerTier === "strong" || mode === "detailed")
        ? { workerTier: w.workerTier }
        : {}),
      ...(w.shapeReason ? { shapeReason: w.shapeReason } : {}),
      ...(w.replanCount && w.replanCount > 0 ? { replanCount: w.replanCount } : {}),
      dependsOn: w.dependsOn,
      allowedScope: w.allowedScope,
      status: w.status,
      mergeStatus: w.mergeStatus,
      threadId: w.threadId,
      model: w.activeModel ? `${w.activeProviderId}/${w.activeModel}` : null,
      worktreePath: w.worktreePath,
      stalledAt: w.stalledAt,
      ...(w.outOfScopeJustifications && w.outOfScopeJustifications.length > 0
        ? { outOfScopeJustifications: w.outOfScopeJustifications }
        : {}),
      ...(w.scopeJudgeStatus && w.scopeJudgeStatus !== "none"
        ? {
            scopeJudgeStatus: w.scopeJudgeStatus,
            ...(w.scopeJudgeThreadId ? { scopeJudgeThreadId: w.scopeJudgeThreadId } : {}),
            ...(w.scopeJudgeSummary ? { scopeJudgeSummary: w.scopeJudgeSummary } : {}),
          }
        : {}),
      ...(w.checkpointId ? { checkpointId: w.checkpointId } : {}),
      ...(w.summary ? { summary: w.summary } : {}),
      ...(expandForWavesStage
        ? {
            taskItems: w.taskItems,
            verifyCommands: w.verifyCommands,
            fastGate: formatGateSummaryForAgent(w.fastGate, "concise"),
            diffGuard: w.diffGuard
              ? {
                  passed: w.diffGuard.passed,
                  scannedFiles: w.diffGuard.scannedFiles,
                  violations: w.diffGuard.violations,
                }
              : null,
          }
        : {}),
    };
  });

  return {
    runId: detail.run.id,
    projectKey: detail.run.projectKey,
    projectName: detail.run.projectName,
    bbProjectId: detail.run.bbProjectId,
    changeId: detail.run.changeId,
    openspecRoot: detail.run.openspecRoot ?? null,
    specLocation: detail.run.specLocation ?? null,
    track: detail.run.track,
    ...(detail.run.entryMode === "auto" || mode === "detailed"
      ? { entryMode: detail.run.entryMode ?? "explicit" }
      : {}),
    ...(detail.run.ephemeralProfile
      ? {
          ephemeralProfile:
            mode === "detailed"
              ? detail.run.ephemeralProfile
              : {
                  source: detail.run.ephemeralProfile.source,
                  difficultyTier: detail.run.ephemeralProfile.difficultyTier,
                  rationale: detail.run.ephemeralProfile.rationale,
                  difficultySignals: detail.run.ephemeralProfile.difficultySignals,
                  recommendedDirectEdit: detail.run.ephemeralProfile.recommendedDirectEdit,
                  floorClamps: detail.run.ephemeralProfile.floorClamps,
                  ratchets: detail.run.ephemeralProfile.ratchets.map((r) => ({
                    trigger: r.trigger,
                    appliedChanges: r.appliedChanges,
                    reason: r.reason,
                  })),
                },
        }
      : {}),
    ...(detail.run.handoffCount && detail.run.handoffCount > 0
      ? {
          handoffCount: detail.run.handoffCount,
          ...(detail.run.handoffCount >= HANDOFF_CLIFF_WARNING_THRESHOLD
            ? { handoffCliffWarning: true }
            : {}),
        }
      : {}),
    stage: detail.run.stage,
    status: detail.run.status,
    planStatus: detail.run.planStatus,
    planSummary: detail.run.planSummary,
    reviewRound: detail.run.reviewRound,
    activeThreadId: detail.run.activeThreadId,
    originThreadId: detail.run.originThreadId ?? null,
    ...(detail.run.parentOversightStatus && detail.run.parentOversightStatus !== "none"
      ? { parentOversightStatus: detail.run.parentOversightStatus }
      : {}),
    ...(detail.run.parentReviewFocus && detail.run.parentReviewFocus.length > 0
      ? { parentReviewFocus: detail.run.parentReviewFocus }
      : {}),
    ...(detail.run.parentOversightNote
      ? { parentOversightNote: detail.run.parentOversightNote }
      : {}),
    activeModel: detail.run.activeModel
      ? `${detail.run.activeProviderId}/${detail.run.activeModel}`
      : null,
    effectiveConcurrency: detail.run.effectiveConcurrency,
    maxWaveConcurrency: detail.run.maxWaveConcurrency,
    activeDurationMs: computeActiveDurationMs(detail.run, Date.now()),
    ...(detail.run.optionsOverride && Object.keys(detail.run.optionsOverride).length > 0
      ? { optionsOverride: detail.run.optionsOverride }
      : {}),
    ...(detail.run.wipCommitCount ? { wipCommitCount: detail.run.wipCommitCount } : {}),
    blockedReason: detail.run.blockedReason,
    activeWaveKey,
    ...(mode === "detailed" ? { activeWave: activeWaveRecord } : {}),
    waves: wavesSummary,
    openBlockingFindings: blocking.map((f) => summarizeFindingForAgent(f, mode)),
    pendingArbitrations: pendingArbitrations.map((f) => summarizeFindingForAgent(f, mode)),
    pendingP0Waivers: pendingP0Waivers.map((f) => summarizeFindingForAgent(f, mode)),
    p0WaiverPolicy: detail.p0WaiverPolicy,
    pendingAmendments,
    pendingClarifications,
    settledDecisions:
      mode === "detailed"
        ? detail.settledDecisions
        : detail.settledDecisions.map((d) => ({
            id: d.id,
            topic: d.topic,
            decision: d.decision,
            decisionClass: d.decisionClass,
          })),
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
    checkpoints: detail.checkpoints.slice(0, mode === "detailed" ? 5 : 3).map((cp) => ({
      id: cp.id,
      waveId: cp.waveId,
      headSha: cp.headSha,
      restoredAt: cp.restoredAt,
    })),
    holdoutGate: formatGateSummaryForAgent(detail.run.holdoutGate, mode),
    milestoneGate: formatGateSummaryForAgent(detail.run.milestoneGate, mode),
    commitSha: detail.run.commitSha,
    ...(mode === "detailed"
      ? {
          recentEvents: detail.events.slice(0, 25).map((e) => ({
            id: e.id,
            kind: e.kind,
            stage: e.stage,
            message: e.message,
            createdAt: e.createdAt,
          })),
        }
      : {}),
    nextHint,
  };
}

export type OperatorCallerSource = "human_ui" | "agent_tool" | "cli" | "internal";

export interface OperatorCallContext {
  readonly bb: BbPluginApi;
  readonly runtime: SpecHarnessRuntime;
  readonly threadId?: string | null;
  readonly projectId?: string | null;
  readonly cwd?: string;
  readonly allowNoThread?: boolean;
  readonly callerSource?: OperatorCallerSource;
}

export type OperatorActionCategory = "inspect" | "spec" | "run" | "cascade" | "config";

interface OperatorActionSpec<TInput extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly name: string;
  readonly category: OperatorActionCategory;
  readonly mutating: boolean;
  readonly summary: string;
  readonly cliHint: string;
  readonly schema: TInput;
  readonly paramsDoc: Readonly<Record<string, string>>;
  readonly example: Readonly<Record<string, unknown>>;
  readonly run: (input: z.infer<TInput>, ctx: OperatorCallContext) => Promise<unknown> | unknown;
}

function defineAction<TInput extends z.ZodTypeAny>(
  spec: OperatorActionSpec<TInput>,
): OperatorActionSpec<TInput> {
  return spec;
}

function resolveProjectTargetSync(
  runtime: SpecHarnessRuntime,
  input: { readonly projectKey?: string; readonly bbProjectId?: string },
  fallbackBbProjectId?: string | null,
): { readonly projectKey: string | null; readonly project: ProjectConfig | null } {
  if (input.projectKey !== undefined) {
    const trimmed = input.projectKey.trim();
    if (!trimmed) throw new Error("projectKey must be a non-empty string when provided.");
    const project = runtime.store.getProject(trimmed);
    if (!project) throw new Error(`Project not found for projectKey "${trimmed}".`);
    return { projectKey: project.projectKey, project };
  }
  const bbId = input.bbProjectId?.trim() || fallbackBbProjectId?.trim() || "";
  if (input.bbProjectId !== undefined && !input.bbProjectId.trim()) {
    throw new Error("bbProjectId must be a non-empty string when provided.");
  }
  if (bbId) {
    const project = runtime.store.findProjectByBbProjectId(bbId);
    if (project) return { projectKey: project.projectKey, project };
    if (input.bbProjectId !== undefined) {
      throw new Error(
        `No Spec Harness project record found for bbProjectId "${bbId}". Run status or project.info first.`,
      );
    }
  }
  return { projectKey: null, project: null };
}

async function resolveProjectKeyEnsuringInit(
  runtime: SpecHarnessRuntime,
  input: { readonly projectKey?: string; readonly bbProjectId?: string },
  fallbackBbProjectId?: string | null,
): Promise<ProjectConfig> {
  if (input.projectKey?.trim()) {
    const project = runtime.store.getProject(input.projectKey.trim());
    if (!project) throw new Error(`Project not found for projectKey "${input.projectKey}".`);
    return project;
  }
  const bbProjectId = input.bbProjectId?.trim() || fallbackBbProjectId?.trim();
  if (!bbProjectId) {
    throw new Error(
      "Cannot determine project. Pass projectKey or bbProjectId explicitly, or invoke from a project thread.",
    );
  }
  const info = await runtime.getProjectWorkspaceInfo({ bbProjectId });
  return info.project;
}

function requireBbProjectId(
  explicit: string | undefined,
  ctx: OperatorCallContext,
): string {
  const id = explicit?.trim() || ctx.projectId?.trim();
  if (!id) {
    throw new Error(
      "Cannot determine BB project ID. Pass bbProjectId explicitly or run from inside a project thread.",
    );
  }
  return id;
}

export async function runStatusInspection(
  input: {
    readonly runId?: string;
    readonly bbProjectId?: string;
    readonly detail?: ToolDetailMode;
  },
  ctx: OperatorCallContext,
): Promise<unknown> {
  const { bb, runtime } = ctx;
  const detailMode: ToolDetailMode = input.detail ?? "concise";
  const callerPriv = await inspectCallerThreadPrivilege(bb, runtime, ctx.threadId);
  const explicitRunId = input.runId?.trim();

  if (callerPriv.restricted) {
    if (explicitRunId) {
      if (!callerPriv.boundManagedRunId || explicitRunId !== callerPriv.boundManagedRunId) {
        throw new Error(
          "Permission denied: managed execution threads and forks may only inspect their own bound Spec Harness run.",
        );
      }
      const detail = await runtime.getRunDetail(explicitRunId, { callerThreadId: ctx.threadId });
      return summarizeRunDetail(detail, detailMode);
    }
    if (callerPriv.boundManagedRunId) {
      const detail = await runtime.getRunDetail(callerPriv.boundManagedRunId, {
        callerThreadId: ctx.threadId,
      });
      return summarizeRunDetail(detail, detailMode);
    }
    throw new Error("No Spec Harness run is bound to this restricted thread.");
  }

  if (explicitRunId) {
    const detail = await runtime.getRunDetail(explicitRunId, { callerThreadId: ctx.threadId });
    const allowedProject = input.bbProjectId?.trim() || ctx.projectId || undefined;
    if (allowedProject && detail.run.bbProjectId !== allowedProject) {
      throw new Error(
        `Run ${explicitRunId} belongs to project "${detail.run.bbProjectId}", not "${allowedProject}". Pass bbProjectId: "${detail.run.bbProjectId}" explicitly to inspect across projects.`,
      );
    }
    return summarizeRunDetail(detail, detailMode);
  }

  if (ctx.threadId) {
    const boundRun = runtime.store.findRunByActiveThread(ctx.threadId);
    if (boundRun) {
      const detail = await runtime.getRunDetail(boundRun.id, { callerThreadId: ctx.threadId });
      return summarizeRunDetail(detail, detailMode);
    }
  }

  const targetProjectId = input.bbProjectId?.trim() || ctx.projectId?.trim() || null;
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
    readonly path?: string;
    readonly tasksCompleted: number;
    readonly tasksTotal: number;
  }> = [];
  let openspecDetected = false;
  let resolvedOpenspecRoot: string | null = project?.openspecRoot ?? null;
  let specLocation: string | null = null;
  let isExternalSpec = settings.specStorageMode === "external";
  let resolvedProjectKey = project?.projectKey ?? null;
  if (targetProjectId) {
    try {
      const envId = await resolveCallerEnvironmentId(bb, ctx.threadId, targetProjectId);
      const listed = await runtime.listProjectChanges({
        bbProjectId: targetProjectId,
        environmentId: envId,
      });
      resolvedProjectKey = listed.projectKey;
      openspecDetected = listed.openspecDetected;
      resolvedOpenspecRoot = listed.openspecRoot;
      specLocation = listed.specLocation;
      isExternalSpec = listed.isExternalSpec;
      availableChanges = listed.changes.map((c) => ({
        id: c.id,
        title: c.title,
        ...(detailMode === "detailed" ? { path: c.path } : {}),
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
  const effectiveCascadeSummary =
    detailMode === "detailed"
      ? Object.fromEntries(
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
        )
      : Object.fromEntries(
          MODEL_STAGES.filter((st) => effectiveCascades[st].some((c) => c.enabled)).map((st) => [
            st,
            effectiveCascades[st]
              .filter((c) => c.enabled)
              .map(
                (c) =>
                  `${c.providerId}/${c.model}${c.reasoningLevel ? ` (${c.reasoningLevel})` : ""}`,
              ),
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
      openspecRoot: run.openspecRoot ?? null,
      specLocation: run.specLocation ?? null,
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

  return {
    mode: "project_overview",
    bbProjectId: targetProjectId,
    projectKey: resolvedProjectKey,
    defaultEntryMode: project?.defaultEntryMode ?? settings.defaultEntryMode ?? "auto",
    defaultTrack: effectiveTrack,
    specStorageMode: settings.specStorageMode,
    openspecRoot: resolvedOpenspecRoot,
    specLocation,
    isExternalSpec,
    autoApprovePlan: settings.autoApprovePlan,
    enableBuiltInStagePlaybooks: settings.enableBuiltInStagePlaybooks,
    bindOriginParentThread: settings.bindOriginParentThread,
    parentMilestoneNotifications: settings.parentMilestoneNotifications,
    parentLeadAutonomy: settings.parentLeadAutonomy,
    parentProgressHeartbeatMin: settings.parentProgressHeartbeatMin,
    enableParallelWorktrees: settings.failover.enableParallelWorktrees,
    parallelIsolation: project?.parallelIsolationOverride ?? settings.failover.parallelIsolation,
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
  };
}

export const OPERATOR_ACTIONS: readonly OperatorActionSpec[] = [
  // ─── 1. Inspect & Discovery ────────────────────────────────────────────────
  defineAction({
    name: "status",
    category: "inspect",
    mutating: false,
    summary:
      "Inspect a specific run (with runId) or current project overview (runs, attention queue, external/in-repo OpenSpec root & changes, cascades, cooldowns).",
    cliHint: "bb spec-harness status [runId] [--project <bbProjectId>] [--detailed] --json",
    schema: z.object({
      runId: z.string().optional(),
      bbProjectId: z.string().optional(),
      detail: toolDetailModeSchema.optional(),
    }),
    paramsDoc: {
      runId: "string? — Specific run ID; omit for bound run or project overview.",
      bbProjectId: "string? — Optional BB project ID (defaults to current thread project).",
      detail: "'concise' (default) | 'detailed' — Verbosity mode.",
    },
    example: { runId: "run_abc123", detail: "concise" },
    run: (input, ctx) => runStatusInspection(input, ctx),
  }),

  defineAction({
    name: "dashboard",
    category: "inspect",
    mutating: false,
    summary:
      "Fetch Spec Harness dashboard (concise summary by default; pass detail='detailed' or filters for full records).",
    cliHint:
      "bb spec-harness dashboard [--project <bbProjectId>] [--active-only] [--limit 15] [--detailed] --json",
    schema: z.object({
      detail: toolDetailModeSchema.optional(),
      bbProjectId: z.string().optional(),
      activeOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    paramsDoc: {
      detail: "'concise' (default, compact summary) | 'detailed' (full settings/projects/health).",
      bbProjectId: "string? — Filter runs & currentProject to one BB project ID.",
      activeOnly: "boolean? — Return only non-completed/non-failed runs.",
      limit: "number? — Max runs to return (1-50, default 15).",
    },
    example: { activeOnly: true, limit: 10 },
    run: async (input, ctx) => {
      const dash = await ctx.runtime.getDashboard();
      const mode: ToolDetailMode = input.detail ?? "concise";
      const limit = input.limit ?? 15;
      const targetProject = input.bbProjectId?.trim() || null;
      const filteredRuns = dash.runs.filter((s) => {
        if (targetProject && s.run.bbProjectId !== targetProject) return false;
        if (input.activeOnly && (s.run.status === "completed" || s.run.status === "failed")) {
          return false;
        }
        return true;
      });
      const slicedRuns = filteredRuns.slice(0, limit);
      if (mode === "detailed") {
        return {
          ...dash,
          runs: slicedRuns,
          totalRuns: dash.runs.length,
          matchedRuns: filteredRuns.length,
          runsTruncated: filteredRuns.length > slicedRuns.length,
        };
      }
      const activeRunsCount = dash.runs.filter(
        (s) => s.run.status !== "completed" && s.run.status !== "failed",
      ).length;
      const now = Date.now();
      const activeCooldowns = dash.modelHealth.filter(
        (h) => h.cooldownUntil !== null && h.cooldownUntil > now,
      ).length;
      const lookupProjectId = targetProject ?? ctx.projectId ?? null;
      const matchedProject = lookupProjectId
        ? (dash.projects.find((p) => p.bbProjectId === lookupProjectId) ?? null)
        : null;
      return {
        detail: "concise",
        totalNeedsAttention: dash.totalNeedsAttention,
        totalRuns: dash.runs.length,
        matchedRuns: filteredRuns.length,
        activeRunsCount,
        runsTruncated: filteredRuns.length > slicedRuns.length,
        runs: slicedRuns.map((s) => ({
          runId: s.run.id,
          bbProjectId: s.run.bbProjectId,
          projectName: s.run.projectName,
          changeId: s.run.changeId,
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
        ...(matchedProject
          ? {
              currentProject: {
                projectKey: matchedProject.projectKey,
                displayName: matchedProject.displayName,
                bbProjectId: matchedProject.bbProjectId,
                defaultEntryMode: matchedProject.defaultEntryMode ?? null,
                defaultTrack: matchedProject.defaultTrack,
                openspecRoot: matchedProject.openspecRoot,
                fastGatesCount: matchedProject.fastGates.length,
                milestoneGatesCount: matchedProject.milestoneGates.length,
              },
            }
          : {}),
        configuredProjectsCount: dash.projects.length,
        bbProjectsCount: dash.bbProjects.length,
        settingsSummary: {
          defaultEntryMode: dash.settings.defaultEntryMode ?? "auto",
          defaultTrack: dash.settings.defaultTrack,
          specStorageMode: dash.settings.specStorageMode,
          externalSpecsBaseDir: dash.settings.externalSpecsBaseDir,
          autoApprovePlan: dash.settings.autoApprovePlan,
          autoDispatch: dash.settings.autoDispatch,
          enableBuiltInStagePlaybooks: dash.settings.enableBuiltInStagePlaybooks,
          bindOriginParentThread: dash.settings.bindOriginParentThread,
          parentMilestoneNotifications: dash.settings.parentMilestoneNotifications,
          parentLeadAutonomy: dash.settings.parentLeadAutonomy,
          parentProgressHeartbeatMin: dash.settings.parentProgressHeartbeatMin,
          parallelIsolation: dash.settings.failover.parallelIsolation,
          configuredStageCounts: Object.fromEntries(
            MODEL_STAGES.map((st) => [
              st,
              dash.settings.cascades[st].filter((c) => c.enabled).length,
            ]),
          ),
        },
        activeCooldowns,
      };
    },
  }),

  defineAction({
    name: "doctor",
    category: "inspect",
    mutating: false,
    summary: "Diagnose live providers, model counts, stage cascade readiness, cooldowns, and external spec mode.",
    cliHint: "bb spec-harness doctor --json",
    schema: z.object({
      hostId: z.string().optional(),
    }),
    paramsDoc: {
      hostId: "string? — Optional host ID to query provider catalog.",
    },
    example: {},
    run: async (input, ctx) => {
      const catalog = await ctx.runtime.listProviderCatalog(input.hostId ?? null);
      const settings = ctx.runtime.store.getSettings();
      const health = ctx.runtime.store.listModelHealth();
      const projects = ctx.runtime.store.listProjects();
      const unconfigured = projects.filter(
        (p) => p.fastGates.length === 0 && p.milestoneGates.length === 0,
      );
      return {
        hostId: catalog.hostId,
        specStorageMode: settings.specStorageMode,
        externalSpecsBaseDir: settings.externalSpecsBaseDir,
        builtInStagePlaybooks: {
          enabled: settings.enableBuiltInStagePlaybooks,
          stages: Object.keys(BUILT_IN_STAGE_PLAYBOOKS),
        },
        originParentBinding: {
          enabled: settings.bindOriginParentThread,
          notifications: settings.parentMilestoneNotifications,
          leadAutonomy: settings.parentLeadAutonomy,
          progressHeartbeatMin: settings.parentProgressHeartbeatMin,
        },
        parallelIsolation: settings.failover.parallelIsolation,
        maxReviewRounds: settings.budget.maxReviewRounds,
        efficiency: settings.efficiency,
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
        activeCooldowns: health.filter(
          (h) => h.cooldownUntil !== null && h.cooldownUntil > Date.now(),
        ).length,
        unconfiguredGateProjects: {
          count: unconfigured.length,
          totalProjects: projects.length,
          projects: unconfigured.map((p) => ({
            projectKey: p.projectKey,
            displayName: p.displayName,
          })),
          hint:
            unconfigured.length > 0
              ? "Run `bb spec-harness project detect-gates` to configure real fast/milestone gates."
              : null,
        },
      };
    },
  }),

  defineAction({
    name: "providers.list",
    category: "inspect",
    mutating: false,
    summary:
      "List live BB providers and models with optional providerId/query filtering and per-provider model limit.",
    cliHint:
      "bb spec-harness providers [--host <hostId>] [--provider <id>] [--query <text>] [--limit 20] [--detailed] --json",
    schema: z.object({
      hostId: z.string().optional(),
      providerId: z.string().optional(),
      query: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      detail: toolDetailModeSchema.optional(),
    }),
    paramsDoc: {
      hostId: "string? — Optional BB host ID.",
      providerId: "string? — Filter to a specific providerId (e.g. 'pi', 'codex', 'antigravity-pro').",
      query: "string? — Case-insensitive substring filter on model ID or displayName.",
      limit: "number? — Max models per provider (1-100, default 20 in concise / 100 in detailed).",
      detail: "'concise' (default, strips verbose descriptions) | 'detailed'.",
    },
    example: { providerId: "pi", query: "deepseek", limit: 10 },
    run: async (input, ctx) => {
      const catalog = await ctx.runtime.listProviderCatalog(input.hostId ?? null);
      const mode: ToolDetailMode = input.detail ?? "concise";
      const providerFilter = input.providerId?.trim().toLowerCase() || "";
      const queryFilter = input.query?.trim().toLowerCase() || "";
      const perProviderLimit = input.limit ?? (mode === "detailed" ? 100 : 20);
      const providers = catalog.providers
        .filter((p) => !providerFilter || p.providerId.toLowerCase() === providerFilter)
        .map((p) => {
          const matched = queryFilter
            ? p.models.filter(
                (m) =>
                  m.model.toLowerCase().includes(queryFilter) ||
                  m.displayName.toLowerCase().includes(queryFilter),
              )
            : p.models;
          const sliced = matched.slice(0, perProviderLimit);
          return {
            providerId: p.providerId,
            name: p.name,
            available: p.available,
            permissionModes: p.permissionModes,
            totalModels: matched.length,
            returnedModels: sliced.length,
            ...(matched.length > sliced.length ? { truncated: true } : {}),
            ...(p.error ? { error: p.error } : {}),
            models:
              mode === "detailed"
                ? sliced
                : sliced.map((m) => ({
                    model: m.model,
                    displayName: m.displayName,
                    ...(m.isDefault ? { isDefault: true } : {}),
                    reasoningLevels: m.reasoningLevels,
                    ...(m.defaultReasoningLevel
                      ? { defaultReasoningLevel: m.defaultReasoningLevel }
                      : {}),
                    ...(m.serviceTiers.length > 0 ? { serviceTiers: m.serviceTiers } : {}),
                  })),
          };
        });
      return {
        hostId: catalog.hostId,
        detail: mode,
        providers,
      };
    },
  }),

  defineAction({
    name: "skills.list",
    category: "inspect",
    mutating: false,
    summary: "List locally available Agent Skills that can be mounted into Spec Harness stages.",
    cliHint: "bb spec-harness skills list [--project <bbProjectId>] --json",
    schema: z.object({
      bbProjectId: z.string().optional(),
      environmentId: z.string().optional(),
    }),
    paramsDoc: {
      bbProjectId: "string? — Optional BB project ID.",
      environmentId: "string? — Optional environment/worktree ID.",
    },
    example: {},
    run: async (input, ctx) => {
      const bbProjectId = input.bbProjectId?.trim() || ctx.projectId || null;
      const envId =
        input.environmentId?.trim() ||
        (bbProjectId
          ? await resolveCallerEnvironmentId(ctx.bb, ctx.threadId, bbProjectId)
          : null);
      const skills = await ctx.runtime.listAvailableSkills({
        bbProjectId,
        environmentId: envId,
      });
      return { skills };
    },
  }),

  defineAction({
    name: "run.preview",
    category: "inspect",
    mutating: false,
    summary: "Inspect a run's live workspace git diff stat, changed files, and OpenSpec task progress.",
    cliHint: "bb spec-harness run preview [runId] --json",
    schema: z.object({
      runId: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID (auto-selected when strictly one active run exists in project).",
    },
    example: { runId: "run_abc123" },
    run: (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      return ctx.runtime.getRunWorkspacePreview(runId);
    },
  }),

  defineAction({
    name: "project.info",
    category: "inspect",
    mutating: false,
    summary:
      "Inspect a project's effective config, resolved external/in-repo OpenSpec root, gates, holdouts, cascades, and changes.",
    cliHint: "bb spec-harness project info [--project <bbProjectId> | --project-key <key>] --json",
    schema: z.object({
      bbProjectId: z.string().optional(),
      projectKey: z.string().optional(),
    }),
    paramsDoc: {
      bbProjectId: "string? — BB project ID (defaults to current thread project).",
      projectKey: "string? — Spec Harness projectKey.",
    },
    example: {},
    run: (input, ctx) =>
      ctx.runtime.getProjectWorkspaceInfo({
        bbProjectId: input.bbProjectId?.trim() || ctx.projectId || null,
        projectKey: input.projectKey?.trim() || null,
      }),
  }),

  // ─── 2. External-First OpenSpec Management ─────────────────────────────────
  defineAction({
    name: "spec.list",
    category: "spec",
    mutating: false,
    summary: "List active OpenSpec changes and show the resolved external/in-repo OpenSpec directory.",
    cliHint: "bb spec-harness spec list [--project <bbProjectId>] --json",
    schema: z.object({
      bbProjectId: z.string().optional(),
      environmentId: z.string().optional(),
    }),
    paramsDoc: {
      bbProjectId: "string? — BB project ID (defaults to current thread project).",
      environmentId: "string? — Optional environment/worktree ID.",
    },
    example: {},
    run: async (input, ctx) => {
      const bbProjectId = requireBbProjectId(input.bbProjectId, ctx);
      const envId =
        input.environmentId?.trim() ||
        (await resolveCallerEnvironmentId(ctx.bb, ctx.threadId, bbProjectId));
      return ctx.runtime.listProjectChanges({ bbProjectId, environmentId: envId });
    },
  }),

  defineAction({
    name: "spec.create",
    category: "spec",
    mutating: true,
    summary:
      "Create an OpenSpec change in the resolved external directory (zero intrusion into target repo, or in-repo if repo already uses openspec/).",
    cliHint: "bb spec-harness spec create <changeId> [--title <text>] [--json]",
    schema: z.object({
      changeId: z.string().min(1),
      title: z.string().optional(),
      proposal: z.string().optional(),
      design: z.string().optional(),
      tasks: z.string().optional(),
      specFiles: z.record(z.string(), z.string()).optional(),
      overwrite: z.boolean().optional(),
      bbProjectId: z.string().optional(),
      environmentId: z.string().optional(),
    }),
    paramsDoc: {
      changeId: "string (required) — Safe kebab-case ID, e.g. 'add-payment-retry'.",
      title: "string? — Human-readable title.",
      proposal: "string? — Full proposal.md markdown content.",
      design: "string? — Optional design.md markdown content.",
      tasks: "string? — Full tasks.md markdown checklist content.",
      specFiles: "Record<string,string>? — Map of capability/path -> spec.md markdown.",
      overwrite: "boolean? — Allow overwriting an existing change folder (default false).",
      bbProjectId: "string? — Target BB project ID.",
      environmentId: "string? — Target environment/worktree ID.",
    },
    example: {
      changeId: "add-payment-retry",
      title: "Payment Retry Policy",
      proposal: "# Payment Retry Policy\n\n## Why\nRetry transient 5xx failures.\n",
      tasks: "- [ ] 1. Implement exponential backoff\n- [ ] 2. Add boundary tests\n",
    },
    run: async (input, ctx) => {
      const changeId = validateChangeId(input.changeId);
      const bbProjectId = requireBbProjectId(input.bbProjectId, ctx);
      const envId =
        input.environmentId?.trim() ||
        (await resolveCallerEnvironmentId(ctx.bb, ctx.threadId, bbProjectId));
      return ctx.runtime.createOpenSpecChange({
        bbProjectId,
        environmentId: envId,
        changeId,
        title: input.title,
        proposal: input.proposal,
        design: input.design,
        tasks: input.tasks,
        specFiles: input.specFiles,
        overwrite: input.overwrite,
      });
    },
  }),

  defineAction({
    name: "spec.read",
    category: "spec",
    mutating: false,
    summary:
      "Read proposal.md, design.md, tasks.md, and specs/** of an OpenSpec change with optional selective files[] filter and maxChars budget.",
    cliHint:
      "bb spec-harness spec read <changeId> [--files proposal,tasks] [--max-chars 12000] --json",
    schema: z.object({
      changeId: z.string().min(1),
      bbProjectId: z.string().optional(),
      environmentId: z.string().optional(),
      files: z.array(z.enum(["proposal", "design", "tasks", "specs"])).optional(),
      maxChars: z.number().int().min(1_000).max(64_000).optional(),
      detail: toolDetailModeSchema.optional(),
    }),
    paramsDoc: {
      changeId: "string (required) — OpenSpec change ID.",
      bbProjectId: "string? — Target BB project ID.",
      environmentId: "string? — Target environment/worktree ID.",
      files: "('proposal' | 'design' | 'tasks' | 'specs')[]? — Read only selected sections to save tokens.",
      maxChars: "number? — Total character budget across returned content (default 12000 concise / 64000 detailed).",
      detail: "'concise' (default) | 'detailed'.",
    },
    example: { changeId: "add-payment-retry", files: ["proposal", "tasks"] },
    run: async (input, ctx) => {
      const changeId = validateChangeId(input.changeId);
      const bbProjectId = requireBbProjectId(input.bbProjectId, ctx);
      const envId =
        input.environmentId?.trim() ||
        (await resolveCallerEnvironmentId(ctx.bb, ctx.threadId, bbProjectId));
      const full = await ctx.runtime.readOpenSpecChange({
        bbProjectId,
        environmentId: envId,
        changeId,
      });
      const order: ReadonlyArray<"proposal" | "design" | "tasks" | "specs"> =
        input.files && input.files.length > 0
          ? Array.from(new Set(input.files))
          : ["proposal", "design", "tasks", "specs"];
      const budget = input.maxChars ?? ((input.detail ?? "concise") === "detailed" ? 64_000 : 12_000);
      let remaining = budget;
      let truncated = full.truncated;
      const truncatedFiles: string[] = [];
      const TRUNC_MARKER = "\n... [truncated]";
      const SHORT_MARKER = "... [truncated]";
      const jsonContentLen = (s: string): number => JSON.stringify(s).length - 2;
      const truncMarkerJsonLen = jsonContentLen(TRUNC_MARKER);
      const shortMarkerJsonLen = jsonContentLen(SHORT_MARKER);
      const takeText = (label: string, text: string | null): string | null => {
        if (text === null) return null;
        const encodedLen = jsonContentLen(text);
        if (encodedLen <= remaining) {
          remaining -= encodedLen;
          return text;
        }
        truncated = true;
        truncatedFiles.push(label);
        if (remaining >= truncMarkerJsonLen + 1) {
          const maxSliceJsonLen = remaining - truncMarkerJsonLen;
          let lo = 0;
          let hi = Math.min(text.length, maxSliceJsonLen);
          let bestCut = "";
          while (lo <= hi) {
            const mid = Math.floor((lo + hi) / 2);
            const candidate = sliceUtf16Safe(text, mid);
            if (jsonContentLen(candidate) <= maxSliceJsonLen) {
              bestCut = candidate;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          const result = `${bestCut}${TRUNC_MARKER}`;
          remaining = Math.max(0, remaining - jsonContentLen(result));
          return result;
        }
        if (remaining >= shortMarkerJsonLen) {
          remaining -= shortMarkerJsonLen;
          return SHORT_MARKER;
        }
        remaining = 0;
        return "";
      };

      let proposal: string | null = null;
      let design: string | null = null;
      let tasks: string | null = null;
      const filteredSpecs: Record<string, string> = {};

      // Allocate budget in priority order (proposal -> design -> tasks -> specs,
      // or the caller's explicit files[] order) so large delta specs never starve core docs.
      for (const section of order) {
        if (section === "proposal") {
          proposal = takeText("proposal.md", full.files.proposal);
        } else if (section === "design") {
          design = takeText("design.md", full.files.design);
        } else if (section === "tasks") {
          tasks = takeText("tasks.md", full.files.tasks);
        } else if (section === "specs") {
          for (const specPath of Object.keys(full.files.specs).sort()) {
            const specContent = full.files.specs[specPath] ?? null;
            if (specContent === null) continue;
            const keyOverhead = jsonContentLen(specPath) + 4;
            if (remaining <= keyOverhead) {
              truncated = true;
              truncatedFiles.push(specPath);
              continue;
            }
            remaining -= keyOverhead;
            const taken = takeText(specPath, specContent);
            if (taken !== null && taken.length > 0) {
              filteredSpecs[specPath] = taken;
            }
          }
        }
      }

      const boundedTruncatedFiles =
        truncatedFiles.length > 0
          ? truncatedFiles.slice(0, 20).map((f) => (f.length > 200 ? `${f.slice(0, 197)}...` : f))
          : [];

      return {
        ...full,
        truncated,
        ...(boundedTruncatedFiles.length > 0
          ? {
              truncatedFiles: boundedTruncatedFiles,
              ...(truncatedFiles.length > boundedTruncatedFiles.length
                ? { truncatedFilesCount: truncatedFiles.length }
                : {}),
            }
          : {}),
        files: {
          proposal,
          design,
          tasks,
          specs: filteredSpecs,
        },
      };
    },
  }),

  defineAction({
    name: "spec.update",
    category: "spec",
    mutating: true,
    summary: "Update a single markdown file (proposal.md, design.md, tasks.md, or specs/<cap>/spec.md) inside an existing OpenSpec change.",
    cliHint: "bb spec-harness spec update <changeId> <relativePath> --content <text>",
    schema: z.object({
      changeId: z.string().min(1),
      relativePath: z.string().min(1),
      content: z.string(),
      bbProjectId: z.string().optional(),
      environmentId: z.string().optional(),
    }),
    paramsDoc: {
      changeId: "string (required) — Existing OpenSpec change ID.",
      relativePath: "string (required) — proposal.md | design.md | tasks.md | specs/<cap>/spec.md.",
      content: "string (required) — Full file markdown content.",
      bbProjectId: "string? — Target BB project ID.",
    },
    example: {
      changeId: "add-payment-retry",
      relativePath: "tasks.md",
      content: "- [ ] 1. Add retry helper\n- [ ] 2. Add unit tests\n",
    },
    run: async (input, ctx) => {
      const changeId = validateChangeId(input.changeId);
      const bbProjectId = requireBbProjectId(input.bbProjectId, ctx);
      const envId =
        input.environmentId?.trim() ||
        (await resolveCallerEnvironmentId(ctx.bb, ctx.threadId, bbProjectId));
      return ctx.runtime.updateOpenSpecFile({
        bbProjectId,
        environmentId: envId,
        changeId,
        relativePath: input.relativePath,
        content: input.content,
      });
    },
  }),

  defineAction({
    name: "spec.validate",
    category: "spec",
    mutating: false,
    summary: "Validate an OpenSpec change in its resolved external or in-repo directory.",
    cliHint: "bb spec-harness spec validate <changeId> --json",
    schema: z.object({
      changeId: z.string().min(1),
      bbProjectId: z.string().optional(),
      environmentId: z.string().optional(),
    }),
    paramsDoc: {
      changeId: "string (required) — OpenSpec change ID.",
      bbProjectId: "string? — Target BB project ID.",
    },
    example: { changeId: "add-payment-retry" },
    run: async (input, ctx) => {
      const changeId = validateChangeId(input.changeId);
      const bbProjectId = requireBbProjectId(input.bbProjectId, ctx);
      const envId =
        input.environmentId?.trim() ||
        (await resolveCallerEnvironmentId(ctx.bb, ctx.threadId, bbProjectId));
      return ctx.runtime.validateOpenSpecChange({
        bbProjectId,
        environmentId: envId,
        changeId,
      });
    },
  }),

  defineAction({
    name: "spec.archive",
    category: "spec",
    mutating: true,
    summary: "Archive a completed OpenSpec change inside its resolved external or in-repo directory.",
    cliHint: "bb spec-harness spec archive <changeId> --json",
    schema: z.object({
      changeId: z.string().min(1),
      bbProjectId: z.string().optional(),
      environmentId: z.string().optional(),
    }),
    paramsDoc: {
      changeId: "string (required) — OpenSpec change ID.",
      bbProjectId: "string? — Target BB project ID.",
    },
    example: { changeId: "add-payment-retry" },
    run: async (input, ctx) => {
      const changeId = validateChangeId(input.changeId);
      const bbProjectId = requireBbProjectId(input.bbProjectId, ctx);
      const envId =
        input.environmentId?.trim() ||
        (await resolveCallerEnvironmentId(ctx.bb, ctx.threadId, bbProjectId));
      return ctx.runtime.archiveOpenSpecChange({
        bbProjectId,
        environmentId: envId,
        changeId,
      });
    },
  }),

  // ─── 3. Run Lifecycle, Approvals & Wave Control ────────────────────────────
  defineAction({
    name: "run.start",
    category: "run",
    mutating: true,
    summary:
      "Start a deterministic Spec Harness delivery run for an OpenSpec change (supports unified dynamic entryMode='auto' with bounded ephemeralProfile, parent-authored initialPlanDraft, Express Handoff via skipPlan + pre-validated waves[], initial settledDecisions[], and explicit tracks).",
    cliHint:
      "bb spec-harness start <changeId> [--entry-mode auto|explicit] [--track lite|standard|strict] [--profile-stdin] [--parallel-isolation auto|in_place|worktree] [--options <json>] [--auto-approve-plan] [--initial-plan-draft --waves-stdin | --skip-plan --waves-stdin] [--preflight-stdin] [--settled-decisions-stdin] [--parent-thread <id> | --no-bind-parent] --json",
    schema: z.object({
      changeId: z.string().min(1),
      track: trackSchema.optional(),
      entryMode: entryModeSchema.optional(),
      ephemeralProfile: ephemeralRunProfileInputSchema.optional(),
      autoApprovePlan: z.boolean().optional(),
      skipPlan: z.boolean().optional(),
      initialPlanDraft: z.boolean().optional(),
      planSummary: z.string().trim().max(2000).optional(),
      settledDecisions: z.array(settledDecisionInputSchema).max(30).optional(),
      originThreadId: z.string().min(1).optional(),
      bindParentThread: z.boolean().optional(),
      autoDispatch: z.boolean().optional(),
      title: z.string().min(1).optional(),
      preflight: planPreflightInputSchema.optional(),
      waves: z.array(plannedWaveInputSchema).optional(),
      optionsOverride: runOptionsOverrideSchema.optional(),
      bbProjectId: z.string().min(1).optional(),
      environmentId: z.string().min(1).optional(),
    }),
    paramsDoc: {
      changeId: "string (required) — OpenSpec change ID.",
      entryMode:
        'auto | explicit (optional) — Use "auto" for the unified dynamic entrypoint where the strong lead synthesizes a bounded ephemeralProfile; Host enforces valid numeric bounds, explicit-strict anti-downgrade, and 5 objective physical redlines, while E3 runtime risk signals are advisory only.',
      track:
        "lite | standard | strict (optional; omit with entryMode='auto' to let dynamic planning choose; explicit strict cannot be downgraded).",
      ephemeralProfile:
        'object? — Optional bounded ephemeral workflow profile { difficultyTier: "trivial_direct"|"focused"|"multi_module"|"high_risk_arch", difficultySignals: string[], rationale: string, recommendedDirectEdit?: boolean, profileOverrides?: { track?, parallelReviewers?, parallelIsolation?, maxWaveConcurrency?, maxReviewRounds?, efficiency? } }.',
      autoApprovePlan: "boolean? — Skip DAG approval pause after plan finishes when true.",
      skipPlan:
        "boolean? — Express Handoff: skip the `plan` LLM stage and jump straight to `waves` using pre-validated `waves[]` once the user has already approved the blueprint in chat (supported on `auto` including `high_risk_arch`, and `standard`; forbidden on explicit `strict`).",
      initialPlanDraft:
        "boolean? — Parent-authored draft mode: validate `waves[]` + `ephemeralProfile` on Host and pause cleanly at `stage: 'plan', planStatus: 'draft', status: 'waiting_approval'` for Touchpoint 2 user approval WITHOUT spawning a redundant `plan` child thread (and with No Self-Echo suppression when called from the parent thread). Supported on `auto` (all tiers) and `standard`; cannot combine with `skipPlan` or `autoApprovePlan: true`.",
      planSummary: "string? — Concise blueprint summary stored on the run when passing `initialPlanDraft` or `skipPlan`.",
      settledDecisions:
        'Array<{ topic, decision, rationale?, decisionClass? }>? — Key Touchpoint 1 decisions locked into Settled Decisions from second 0 so workers and blind reviewers share all agreed boundaries immediately.',
      originThreadId:
        "string? — Explicit origin parent thread ID (defaults automatically to caller chat thread when bindOriginParentThread is enabled).",
      bindParentThread:
        "boolean? — Override global bindOriginParentThread for this run (pass false to spawn top-level threads).",
      preflight:
        "object? — Optional pre-run grounding { summary?, exemplars?, callers?, risks?, negativeCases? } passed from parent chat to workers.",
      title: "string? — Display title.",
      waves:
        'PlannedWaveInput[]? — Pre-defined waves (REQUIRED when skipPlan=true or initialPlanDraft=true): [{ waveKey, title, executionMode: "serial"|"parallel_slices"|"exclusive_singleton", isolationHint?: "auto"|"in_place"|"worktree", workerTier?: "standard"|"strong", shapeReason?: string, dependsOn?: string[], allowedScope?: string[], taskItems: string[], verifyCommands?: string[], maxConcurrency?: number }].',
      optionsOverride:
        'object? — Per-run budget/concurrency/efficiency overrides without mutating global settings: { maxTokens?, maxDurationMin?, maxReviewRounds?, maxPremiseStrikes?, parallelReviewers?, enableParallelWorktrees?, parallelIsolation?: "auto"|"in_place"|"worktree", maxWaveConcurrency?, efficiency?: EfficiencyPatch }.',
      bbProjectId: "string? — Defaults to current thread project.",
      environmentId: "string? — Defaults to current thread environment/worktree.",
    },
    example: { changeId: "add-payment-retry", entryMode: "auto", autoApprovePlan: false },
    run: async (input, ctx) => {
      const changeId = validateChangeId(input.changeId);
      const bbProjectId = requireBbProjectId(input.bbProjectId, ctx);
      const envId =
        input.environmentId?.trim() ||
        (await resolveCallerEnvironmentId(ctx.bb, ctx.threadId, bbProjectId));
      const explicitOriginThreadId = input.originThreadId?.trim() || null;
      const effectiveOriginThreadId = explicitOriginThreadId || ctx.threadId?.trim() || null;
      const effectiveBindParentThread =
        input.bindParentThread !== undefined
          ? input.bindParentThread
          : explicitOriginThreadId
            ? true
            : undefined;
      const detail = await ctx.runtime.startRun({
        bbProjectId,
        environmentId: envId,
        changeId,
        ...(input.title?.trim() ? { title: input.title.trim() } : {}),
        ...(input.track ? { track: input.track } : {}),
        ...(input.entryMode ? { entryMode: input.entryMode } : {}),
        ...(input.ephemeralProfile ? { ephemeralProfile: input.ephemeralProfile } : {}),
        ...(input.autoApprovePlan !== undefined
          ? { autoApprovePlan: input.autoApprovePlan }
          : {}),
        ...(input.skipPlan !== undefined ? { skipPlan: input.skipPlan } : {}),
        ...(input.initialPlanDraft !== undefined
          ? { initialPlanDraft: input.initialPlanDraft }
          : {}),
        ...(input.planSummary?.trim() ? { planSummary: input.planSummary.trim() } : {}),
        ...(input.settledDecisions ? { settledDecisions: input.settledDecisions } : {}),
        ...(effectiveOriginThreadId ? { originThreadId: effectiveOriginThreadId } : {}),
        ...(ctx.threadId ? { callerThreadId: ctx.threadId } : {}),
        ...(effectiveBindParentThread !== undefined
          ? { bindParentThread: effectiveBindParentThread }
          : {}),
        ...(input.preflight ? { preflight: input.preflight } : {}),
        ...(input.autoDispatch !== undefined ? { autoDispatch: input.autoDispatch } : {}),
        ...(input.waves ? { waves: input.waves } : {}),
        ...(input.optionsOverride ? { optionsOverride: input.optionsOverride } : {}),
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "plan.update_draft",
    category: "run",
    mutating: true,
    summary:
      "Update a waiting Wave DAG plan draft in-place (waves, ephemeralProfile, summary, or preflight) WITHOUT spawning a planner child thread; preserves Touchpoint 2 waiting_approval state with No Self-Echo.",
    cliHint:
      "bb spec-harness plan update-draft [runId] [--summary <text>] [--waves-stdin] [--profile-stdin] [--preflight-stdin] --json",
    schema: z.object({
      runId: z.string().optional(),
      summary: z.string().trim().min(1).max(2000).optional(),
      waves: z.array(plannedWaveInputSchema).min(1).optional(),
      ephemeralProfile: ephemeralRunProfileInputSchema.optional(),
      preflight: planPreflightInputSchema.optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID (auto-selected if strictly one active run in project).",
      summary: "string? — Updated concise Wave DAG summary.",
      waves: "PlannedWaveInput[]? — Updated Wave DAG replacing the current draft (validated by Host).",
      ephemeralProfile:
        "EphemeralRunProfileInput? — Updated ephemeral workflow profile (Host enforces valid numeric bounds and explicit-strict anti-downgrade).",
      preflight: "object? — Updated preflight grounding { summary?, exemplars?, callers?, risks?, negativeCases? }.",
    },
    example: {
      runId: "run_abc123",
      summary: "Merged w2a/w2b into one cohesive slice per user Touchpoint 2 feedback.",
    },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.updatePlanDraft({
        runId,
        ...(input.summary ? { summary: input.summary } : {}),
        ...(input.waves ? { waves: input.waves } : {}),
        ...(input.ephemeralProfile ? { ephemeralProfile: input.ephemeralProfile } : {}),
        ...(input.preflight ? { preflight: input.preflight } : {}),
        callerSource: ctx.threadId ? "agent_tool" : "cli",
        ...(ctx.threadId ? { callerThreadId: ctx.threadId } : {}),
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "plan.approve",
    category: "run",
    mutating: true,
    summary:
      "Approve a pending Wave DAG plan (and its proposed Ephemeral Workflow Profile, optionally overriding waves or ephemeralProfile) and launch execution.",
    cliHint: "bb spec-harness plan approve [runId] [--note <text>] [--profile-stdin] --json",
    schema: z.object({
      runId: z.string().optional(),
      note: z.string().optional(),
      waves: z.array(plannedWaveInputSchema).optional(),
      ephemeralProfile: ephemeralRunProfileInputSchema.optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID (auto-selected if strictly one active run in project).",
      note: "string? — Optional approval note.",
      waves:
        'PlannedWaveInput[]? — Optional edited Wave DAG replacing the draft: [{ waveKey, title, executionMode: "serial"|"parallel_slices"|"exclusive_singleton", workerTier?: "standard"|"strong", dependsOn?: string[], allowedScope?: string[], taskItems: string[], verifyCommands?: string[], maxConcurrency?: number }].',
      ephemeralProfile:
        "EphemeralRunProfileInput? — Optional operator override of the ephemeral workflow profile applied alongside plan approval.",
    },
    example: { runId: "run_abc123", note: "DAG scope and ephemeral profile look clean" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.approvePlan({
        runId,
        note: input.note?.trim() || undefined,
        callerSource: ctx.threadId ? "agent_tool" : "cli",
        ...(input.waves ? { waves: input.waves } : {}),
        ...(input.ephemeralProfile ? { ephemeralProfile: input.ephemeralProfile } : {}),
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "plan.reject",
    category: "run",
    mutating: true,
    summary: "Reject a draft Wave DAG plan with concrete revision feedback.",
    cliHint: "bb spec-harness plan reject [runId] --feedback <text> --json",
    schema: z.object({
      runId: z.string().optional(),
      feedback: z.string().min(2),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      feedback: "string (required) — Revision feedback for the planner.",
    },
    example: { runId: "run_abc123", feedback: "Split DB migration into serial w1 first." },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const feedback = input.feedback.trim();
      if (feedback.length < 2) throw new Error("plan.reject requires non-empty `feedback`.");
      const detail = await ctx.runtime.rejectPlan({ runId, feedback });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "clarify.answer",
    category: "run",
    mutating: true,
    summary: "Answer a pending clarification question and optionally lock it as a Settled Decision.",
    cliHint: "bb spec-harness clarify answer [runId] [--id <clarId>] --answer <text> --json",
    schema: z.object({
      runId: z.string().optional(),
      clarificationId: z.string().optional(),
      answer: z.string().min(1),
      lockAsSettledDecision: z.boolean().optional(),
      topic: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      clarificationId: "string? — Auto-selected when strictly one pending clarification exists.",
      answer: "string (required) — Operator answer.",
      lockAsSettledDecision: "boolean? — Default true; locks decision for all downstream stages.",
      topic: "string? — Optional short topic label for the settled decision.",
    },
    example: { answer: "Keep backwards-compatible v1 endpoint", lockAsSettledDecision: true },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      let targetId = input.clarificationId?.trim();
      if (!targetId) {
        const pending = ctx.runtime.store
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
      const answer = input.answer.trim();
      if (!answer) throw new Error("clarify.answer requires non-empty `answer`.");
      const detail = await ctx.runtime.answerClarification({
        runId,
        clarificationId: targetId,
        answer,
        lockAsSettledDecision: input.lockAsSettledDecision,
        topic: input.topic?.trim() || undefined,
      });
      return { ok: true, clarificationId: targetId, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "clarify.dismiss",
    category: "run",
    mutating: true,
    summary: "Dismiss a pending clarification question and wake the stage agent.",
    cliHint: "bb spec-harness clarify dismiss [runId] [--id <clarId>] [--note <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      clarificationId: z.string().optional(),
      note: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      clarificationId: "string? — Auto-selected if strictly one pending.",
      note: "string? — Optional dismissal note.",
    },
    example: { note: "Proceed with sensible default" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      let targetId = input.clarificationId?.trim();
      if (!targetId) {
        const pending = ctx.runtime.store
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
      const detail = await ctx.runtime.dismissClarification({
        runId,
        clarificationId: targetId,
        note: input.note?.trim() || undefined,
      });
      return { ok: true, clarificationId: targetId, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "decision.add",
    category: "run",
    mutating: true,
    summary: "Pin an immutable Settled Decision on a run so downstream agents never re-ask or override it.",
    cliHint: "bb spec-harness decision add [runId] --topic <topic> --decision <text> --json",
    schema: z.object({
      runId: z.string().optional(),
      topic: z.string().min(1),
      decision: z.string().min(1),
      rationale: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      topic: "string (required) — Short decision topic.",
      decision: "string (required) — Locked behavior/architecture rule.",
      rationale: "string? — Optional context.",
    },
    example: { topic: "Retry policy", decision: "Max 3 retries with jittered backoff" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const topic = input.topic.trim();
      const decision = input.decision.trim();
      if (!topic || !decision) {
        throw new Error("decision.add requires non-empty `topic` and `decision`.");
      }
      const detail = await ctx.runtime.addSettledDecision({
        runId,
        topic,
        decision,
        rationale: input.rationale?.trim() || undefined,
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "amendment.approve",
    category: "run",
    mutating: true,
    summary:
      "Approve a pending spec amendment, atomically applying any proposed/operator wave allowedScope additions, and resume the waiting worker.",
    cliHint:
      "bb spec-harness amendment approve [runId] [--id <amdId>] [--add-scope path1,path2] [--wave <waveKey>] [--note <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      amendmentId: z.string().optional(),
      note: z.string().optional(),
      applyScopeAdditions: z.array(z.string().min(1)).optional(),
      targetWaveKey: z.string().min(1).optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      amendmentId: "string? — Auto-selected if strictly one pending amendment exists.",
      note: "string? — Optional approval note.",
      applyScopeAdditions:
        "string[]? — Optional extra repo-relative paths/globs to atomically merge into the wave's allowedScope (combined with the amendment's own scopeAdditions).",
      targetWaveKey:
        "string? — Optional waveKey override when applying scope additions (defaults to the proposing wave).",
    },
    example: {
      note: "Approved updated API contract and stale test file update",
      applyScopeAdditions: ["src/editor/protocol.test.ts"],
    },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      let targetId = input.amendmentId?.trim();
      if (!targetId) {
        const pending = ctx.runtime.store
          .listAmendments(runId)
          .filter((a) => a.status === "pending");
        if (pending.length === 1 && pending[0]) targetId = pending[0].id;
        else {
          const ids = pending.map((a) => a.id).join(", ");
          throw new Error(
            `Specify amendmentId explicitly (${pending.length} pending${ids ? `: ${ids}` : ""}).`,
          );
        }
      }
      const detail = await ctx.runtime.decideAmendment({
        runId,
        amendmentId: targetId,
        status: "approved",
        note: input.note?.trim() || undefined,
        ...(input.applyScopeAdditions && input.applyScopeAdditions.length > 0
          ? { applyScopeAdditions: input.applyScopeAdditions }
          : {}),
        ...(input.targetWaveKey?.trim() ? { targetWaveKey: input.targetWaveKey.trim() } : {}),
      });
      return { ok: true, amendmentId: targetId, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "amendment.reject",
    category: "run",
    mutating: true,
    summary: "Reject a pending spec amendment and resume the worker with your note.",
    cliHint: "bb spec-harness amendment reject [runId] [--id <amdId>] [--note <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      amendmentId: z.string().optional(),
      note: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      amendmentId: "string? — Auto-selected if strictly one pending amendment exists.",
      note: "string? — Optional rejection reason.",
    },
    example: { note: "Stick to original schema" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      let targetId = input.amendmentId?.trim();
      if (!targetId) {
        const pending = ctx.runtime.store
          .listAmendments(runId)
          .filter((a) => a.status === "pending");
        if (pending.length === 1 && pending[0]) targetId = pending[0].id;
        else {
          const ids = pending.map((a) => a.id).join(", ");
          throw new Error(
            `Specify amendmentId explicitly (${pending.length} pending${ids ? `: ${ids}` : ""}).`,
          );
        }
      }
      const detail = await ctx.runtime.decideAmendment({
        runId,
        amendmentId: targetId,
        status: "rejected",
        note: input.note?.trim() || undefined,
      });
      return { ok: true, amendmentId: targetId, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "finding.waive",
    category: "run",
    mutating: true,
    summary:
      "Waive a review finding with an evidence-backed rationale (automatically records a Settled Decision to prevent re-raising; P0 findings are intercepted for human confirmation under p0WaiverPolicy=human_ui_only).",
    cliHint:
      "bb spec-harness finding waive [runId] --id <findingId> --reason <text> [--human-confirmed] --json",
    schema: z.object({
      runId: z.string().optional(),
      findingId: z.string().min(1),
      reason: z.string().min(1),
      humanConfirmed: z.boolean().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      findingId: "string (required) — Finding ID.",
      reason: "string (required) — Non-empty waiver rationale.",
      humanConfirmed:
        "boolean? — Explicit user confirmation flag (only takes effect when p0WaiverPolicy='ui_or_explicit_chat'; ignored under 'human_ui_only').",
    },
    example: { findingId: "fnd_abc123", reason: "False positive: covered by integration guard" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const reason = input.reason.trim();
      if (!reason) throw new Error("finding.waive requires non-empty `reason`.");
      const callerSource = ctx.threadId ? "agent_tool" : "cli";
      const detail = await ctx.runtime.waiveFinding({
        runId,
        findingId: input.findingId.trim(),
        reason,
        callerSource,
        callerThreadId: ctx.threadId ?? null,
        humanConfirmed: input.humanConfirmed === true,
      });
      const targetFinding = detail.findings.find((f) => f.id === input.findingId.trim());
      const pendingHumanApproval = targetFinding?.disputeStatus === "pending_p0_waiver";
      return {
        ok: true,
        findingId: input.findingId.trim(),
        pendingHumanApproval,
        ...(pendingHumanApproval
          ? {
              message:
                "P0 waiver guardrail intercepted direct waiver: recorded as pending_p0_waiver. The human user must approve or reject it in the Spec Harness Workbench or Thread Sidebar.",
            }
          : {}),
        ...summarizeRunDetail(detail),
      };
    },
  }),

  defineAction({
    name: "finding.uphold",
    category: "run",
    mutating: true,
    summary:
      "Reject a finding dispute (or split-panel objection), uphold the reviewer's finding, lock out further disputes on it, and resume remediation with fix guidance.",
    cliHint:
      "bb spec-harness finding uphold [runId] --id <findingId> [--guidance <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      findingId: z.string().min(1),
      guidance: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      findingId: "string (required) — Disputed or open finding ID.",
      guidance: "string? — Concrete fix instruction passed back to remediation.",
    },
    example: {
      findingId: "fnd_abc123",
      guidance: "Guard null input before normalizing and add a regression unit test.",
    },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.upholdFinding({
        runId,
        findingId: input.findingId.trim(),
        guidance: input.guidance?.trim() || undefined,
        callerSource: ctx.threadId ? "agent_tool" : "cli",
      });
      return { ok: true, findingId: input.findingId.trim(), ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "finding.approve_p0_waiver",
    category: "run",
    mutating: true,
    summary:
      "Approve a pending P0 waiver request (blocked for all AI tools & CLI under p0WaiverPolicy=human_ui_only; requires direct confirmation in the Spec Harness UI unless policy is relaxed in Settings UI).",
    cliHint:
      "bb spec-harness finding approve-p0 [runId] --id <findingId> [--note <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      findingId: z.string().min(1),
      note: z.string().optional(),
      humanConfirmed: z.boolean().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      findingId: "string (required) — Finding ID in pending_p0_waiver state.",
      note: "string? — Optional human confirmation note.",
      humanConfirmed: "boolean? — Required for chat approval only when p0WaiverPolicy='ui_or_explicit_chat'.",
    },
    example: { findingId: "fnd_abc123", note: "Verified safe by manual security review" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.approveP0Waiver({
        runId,
        findingId: input.findingId.trim(),
        note: input.note?.trim() || undefined,
        callerSource: ctx.threadId ? "agent_tool" : "cli",
        callerThreadId: ctx.threadId ?? null,
        humanConfirmed: input.humanConfirmed === true,
      });
      return { ok: true, findingId: input.findingId.trim(), ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "finding.reject_p0_waiver",
    category: "run",
    mutating: true,
    summary:
      "Reject a pending P0 waiver request and require remediation to fix the defect.",
    cliHint:
      "bb spec-harness finding reject-p0 [runId] --id <findingId> [--guidance <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      findingId: z.string().min(1),
      guidance: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      findingId: "string (required) — Finding ID in pending_p0_waiver state.",
      guidance: "string? — Optional mandatory fix guidance.",
    },
    example: { findingId: "fnd_abc123", guidance: "Fix the auth boundary directly; do not waive P0." },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.rejectP0Waiver({
        runId,
        findingId: input.findingId.trim(),
        guidance: input.guidance?.trim() || undefined,
        callerSource: ctx.threadId ? "agent_tool" : "cli",
      });
      return { ok: true, findingId: input.findingId.trim(), ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "finding.reopen",
    category: "run",
    mutating: true,
    summary: "Reopen a previously fixed or waived finding.",
    cliHint: "bb spec-harness finding reopen [runId] --id <findingId> [--note <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      findingId: z.string().min(1),
      note: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      findingId: "string (required) — Finding ID.",
      note: "string? — Optional reopen note.",
    },
    example: { findingId: "fnd_abc123", note: "Edge case still reproduces" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.reopenFinding({
        runId,
        findingId: input.findingId.trim(),
        note: input.note?.trim() || undefined,
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "oversight.add_focus",
    category: "run",
    mutating: true,
    summary:
      "Pin 1..N architectural audit focus checkpoints onto an active run so Blind Review Panel and Remediation explicitly verify them.",
    cliHint: "bb spec-harness oversight focus [runId] --item <text> [--note <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      items: z
        .array(z.string().trim().min(4))
        .min(1)
        .max(20)
        .describe("Concrete architectural checkpoints to audit (e.g. file/layer invariants)."),
      note: z.string().optional().describe("Optional parent oversight note."),
    }),
    paramsDoc: {
      runId: "string? — Run ID (optional when a single active run exists).",
      items: "string[] (required) — 1..20 concise architectural checkpoints (>=4 chars each).",
      note: "string? — Optional note.",
    },
    example: {
      items: [
        "Verify scripts/check-artifacts.ts remains strictly read-only with zero auto-rebuild side effects.",
      ],
    },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.addParentReviewFocus({
        runId,
        items: input.items,
        note: input.note?.trim() || undefined,
        callerSource: ctx.threadId ? "agent_tool" : "cli",
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "oversight.approve_milestone",
    category: "run",
    mutating: true,
    summary:
      "Approve a pending parent architectural milestone check-in (optionally pinning reviewFocus items) and advance into Blind Review.",
    cliHint:
      "bb spec-harness oversight approve-milestone [runId] [--note <text>] [--focus <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      note: z.string().optional().describe("Concise architectural approval note."),
      reviewFocus: z
        .array(z.string().trim().min(4))
        .max(20)
        .optional()
        .describe("Optional high-priority audit items to inject into Blind Review."),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      note: "string? — Optional approval note.",
      reviewFocus: "string[]? — Optional architectural checkpoints pinned into Blind Review.",
    },
    example: {
      note: "Cross-layer DB seam looks clean; proceed to Blind Review.",
      reviewFocus: ["Double-check ISO timestamp validation in packages/db repository method."],
    },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.approveParentMilestone({
        runId,
        note: input.note?.trim() || undefined,
        reviewFocus: input.reviewFocus,
        callerSource: ctx.threadId ? "agent_tool" : "cli",
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "oversight.approve_delivery",
    category: "run",
    mutating: true,
    summary:
      "Sign off final delivery intent & architectural quality after Blind Review/gates pass, unblocking OpenSpec archive & local commit. Optional P2 triage-lite dispositions waive/defer residual P2 findings explicitly.",
    cliHint:
      "bb spec-harness oversight approve-delivery [runId] [--note <text>] [--defer-open-p2 <reason>] --json",
    schema: z.object({
      runId: z.string().optional(),
      note: z.string().optional().describe("Concise final delivery sign-off note."),
      p2Dispositions: z
        .array(
          z.object({
            findingId: z
              .string()
              .trim()
              .min(1)
              .describe("Open P2 finding ID (must belong to this run and have severity P2)."),
            action: z
              .enum(["waive", "defer"])
              .describe("Triage action for this open P2: waive or defer."),
            reason: z
              .string()
              .trim()
              .min(3)
              .describe("Concrete triage rationale (>= 3 chars)."),
          }),
        )
        .max(50)
        .optional()
        .describe("Optional per-finding P2 triage dispositions (waive/defer + reason)."),
      deferAllOpenP2Reason: z
        .string()
        .trim()
        .min(3)
        .optional()
        .describe("Optional reason to defer all remaining open P2 findings in bulk."),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      note: "string? — Optional final sign-off note.",
      p2Dispositions: "Array<{ findingId, action: 'waive'|'defer', reason }>? — Explicit P2 triage dispositions.",
      deferAllOpenP2Reason: "string? (min 3) — Defer all remaining open P2 findings with this reason.",
    },
    example: {
      note: "All original requirements and P0/P1 items verified cleanly.",
      deferAllOpenP2Reason: "Residual non-blocking P2 items deferred to follow-up cleanup.",
    },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.approveParentDelivery({
        runId,
        note: input.note?.trim() || undefined,
        ...(input.p2Dispositions ? { p2Dispositions: input.p2Dispositions } : {}),
        ...(input.deferAllOpenP2Reason
          ? { deferAllOpenP2Reason: input.deferAllOpenP2Reason }
          : {}),
        callerSource: ctx.threadId ? "agent_tool" : "cli",
        ...(ctx.threadId ? { callerThreadId: ctx.threadId } : {}),
      });
      return {
        ok: true,
        ...summarizeRunDetail(detail),
        p2Triage: detail.p2Triage,
      };
    },
  }),

  defineAction({
    name: "oversight.request_remediation",
    category: "run",
    mutating: true,
    summary:
      "File 1..N blocking P0/P1 architectural findings from parent oversight and route the run directly to targeted remediation (or pin them if waves are still running).",
    cliHint:
      "bb spec-harness oversight request-remediation [runId] --severity P1 --title <text> --detail <text> [--file <path>] [--fix <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      findings: z
        .array(
          z.object({
            severity: z.enum(["P0", "P1"]).describe("Blocking severity: P0 or P1."),
            dimension: findingDimensionSchema.optional().describe("Audit dimension (default convergence)."),
            file: z.string().nullable().optional().describe("Repo-relative file path."),
            line: z.number().int().positive().nullable().optional().describe("1-based line number."),
            title: z.string().trim().min(1).describe("Concrete defect title."),
            detail: z.string().trim().min(1).describe("Root cause and architectural violation detail."),
            fix: z.string().optional().describe("Required architectural fix guidance."),
          }),
        )
        .min(1)
        .max(20),
      summary: z.string().optional().describe("Optional summary of why remediation is requested."),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      findings: "Array<{ severity: 'P0'|'P1', dimension?, file?, line?, title, detail, fix? }> (required).",
      summary: "string? — Optional overall remediation note.",
    },
    example: {
      summary: "Remove auto-rebuild from read-only verification gate.",
      findings: [
        {
          severity: "P0",
          dimension: "goodhart",
          file: "scripts/check-artifacts.ts",
          title: "Read-only artifact gate mutates build outputs",
          detail: "Auto-rebuilding stale artifacts inside a read-only check masks drift.",
          fix: "Remove rebuild calls and fail cleanly when artifacts drift.",
        },
      ],
    },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.requestParentRemediation({
        runId,
        findings: input.findings,
        summary: input.summary?.trim() || undefined,
        callerSource: ctx.threadId ? "agent_tool" : "cli",
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "run.advance",
    category: "run",
    mutating: true,
    summary: "Force-advance or dispatch the next stage on an active run.",
    cliHint: "bb spec-harness advance [runId] --json",
    schema: z.object({
      runId: z.string().optional(),
      forceDispatch: z.boolean().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      forceDispatch: "boolean? — Default true.",
    },
    example: {},
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.advanceRun(runId, input.forceDispatch ?? true);
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "run.pause",
    category: "run",
    mutating: true,
    summary: "Pause an active run and stop its running child threads.",
    cliHint: "bb spec-harness pause [runId] [--reason <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      reason: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      reason: "string? — Optional pause reason.",
    },
    example: { reason: "Waiting on upstream schema" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.pauseRun(runId, input.reason?.trim() || undefined);
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "run.resume",
    category: "run",
    mutating: true,
    summary: "Resume a paused or blocked run.",
    cliHint: "bb spec-harness resume [runId] --json",
    schema: z.object({
      runId: z.string().optional(),
      resetPremiseStrikes: z.boolean().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      resetPremiseStrikes: "boolean? — Default true.",
    },
    example: {},
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.resumeRun(runId, input.resetPremiseStrikes ?? true);
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "run.delete",
    category: "run",
    mutating: true,
    summary: "Stop active threads, clean safe worktrees, and delete a Spec Harness run record (requires explicit runId).",
    cliHint: "bb spec-harness run delete <runId> --json",
    schema: z.object({
      runId: z.string().min(1),
    }),
    paramsDoc: {
      runId: "string (required) — Explicit run ID to delete.",
    },
    example: { runId: "run_abc123" },
    run: async (input, ctx) => {
      const ok = await ctx.runtime.deleteRun(input.runId.trim());
      return { ok, deletedRunId: input.runId.trim() };
    },
  }),

  defineAction({
    name: "run.switch_model",
    category: "run",
    mutating: true,
    summary: "Manually fail over the active stage to the next healthy model candidate in its cascade.",
    cliHint: "bb spec-harness switch [runId] [--reason <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      reason: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      reason: "string? — Optional switch rationale.",
    },
    example: { reason: "Rate limited on current provider" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.switchNextModel({
        runId,
        reason: input.reason?.trim() || undefined,
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "run.run_gates",
    category: "run",
    mutating: true,
    summary: "Run Host fast, milestone, or external holdout gates immediately on a run.",
    cliHint: "bb spec-harness gates [runId] [--kind fast|milestone|holdout] --json",
    schema: z.object({
      runId: z.string().optional(),
      kind: z.enum(["fast", "milestone", "holdout"]).default("fast"),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      kind: "fast | milestone | holdout (default fast).",
    },
    example: { kind: "fast" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const res = await ctx.runtime.runGatesNow({ runId, kind: input.kind });
      return {
        ok: res.summary.passed && !res.summary.treeTampered,
        runId,
        kind: input.kind,
        summary: res.summary,
      };
    },
  }),

  defineAction({
    name: "run.probe_liveness",
    category: "run",
    mutating: true,
    summary: "Probe parallel wave worktree side-effect liveness and detect stalled slices.",
    cliHint: "bb spec-harness probe [runId] --json",
    schema: z.object({
      runId: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
    },
    example: {},
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const res = await ctx.runtime.probeWaveLiveness(runId);
      return {
        ok: true,
        checked: res.checked,
        stalledWaveIds: res.stalledWaveIds,
        ...summarizeRunDetail(res.detail),
      };
    },
  }),

  defineAction({
    name: "run.rollback",
    category: "run",
    mutating: true,
    summary: "Roll back a run's integration checkout to a wave checkpoint (destructive — confirm with user first).",
    cliHint: "bb spec-harness rollback [runId] --checkpoint <checkpointId> --json",
    schema: z.object({
      runId: z.string().optional(),
      checkpointId: z.string().min(1),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      checkpointId: "string (required) — Checkpoint ID from status.",
    },
    example: { checkpointId: "cp_abc123" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const checkpointId = input.checkpointId.trim();
      if (!checkpointId) throw new Error("run.rollback requires non-empty `checkpointId`.");
      const detail = await ctx.runtime.rollbackWave({ runId, checkpointId });
      return { ok: true, checkpointId, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "wave.retry",
    category: "run",
    mutating: true,
    summary: "Retry a failed or rolled-back worktree wave slice.",
    cliHint: "bb spec-harness wave retry [runId] [--wave <waveId>] --json",
    schema: z.object({
      runId: z.string().optional(),
      waveId: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      waveId: "string? — Auto-selected if strictly one failed/rolled_back wave exists.",
    },
    example: {},
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      let targetWaveId = input.waveId?.trim();
      if (!targetWaveId) {
        const failed = ctx.runtime.store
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
      const detail = await ctx.runtime.retryFailedWave({ runId, waveId: targetWaveId });
      return { ok: true, waveId: targetWaveId, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "wave.cleanup",
    category: "run",
    mutating: true,
    summary: "Clean up an isolated slice worktree (pass force=true only after explicit user confirmation).",
    cliHint: "bb spec-harness wave cleanup [runId] --wave <waveId> [--force] --json",
    schema: z.object({
      runId: z.string().optional(),
      waveId: z.string().min(1),
      force: z.boolean().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID.",
      waveId: "string (required) — Explicit wave ID.",
      force: "boolean? — Force cleanup even if dirty/unmerged (default false).",
    },
    example: { waveId: "wave_abc123", force: false },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const waveId = input.waveId.trim();
      const res = await ctx.runtime.cleanupWaveWorktree({
        runId,
        waveId,
        force: Boolean(input.force),
      });
      return {
        ok: res.removed,
        runId,
        waveId,
        removed: res.removed,
        retainedReason: res.retainedReason,
      };
    },
  }),

  defineAction({
    name: "wave.expand_scope",
    category: "run",
    mutating: true,
    summary:
      "Atomically expand a wave's allowedScope (validating path safety, protected globs, and zero overlap with concurrent running waves) without restarting the run.",
    cliHint:
      "bb spec-harness wave expand-scope [runId] --wave <waveKey|waveId> --paths path1,path2 [--reason <text>] --json",
    schema: z.object({
      runId: z.string().optional(),
      waveId: z.string().min(1).optional(),
      waveKey: z.string().min(1).optional(),
      paths: z.array(z.string().min(1)).min(1).max(20),
      reason: z.string().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID (auto-selected if strictly one active run in project).",
      waveId: "string? — Target wave ID.",
      waveKey: "string? — Target waveKey (e.g. 'w1'); omit both waveId and waveKey to target the current active wave.",
      paths: "string[] (required) — Repo-relative file paths or globs to append to allowedScope.",
      reason: "string? — Optional audit rationale.",
    },
    example: { waveKey: "w1", paths: ["src/editor/protocol.test.ts"], reason: "Stale type assertion in consumer test" },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.expandWaveScope({
        runId,
        waveId: input.waveId?.trim() || undefined,
        waveKey: input.waveKey?.trim() || undefined,
        paths: input.paths,
        reason: input.reason?.trim() || undefined,
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "wave.replan_slice",
    category: "run",
    mutating: true,
    summary:
      "2-Strike Diagnostic Slice Replan: after diagnosing a failed/rolled_back/pending slice, revise its brief/scope/workerTier in-place OR split it into 2-3 smaller replacement waves with automatic downstream dependsOn rewiring.",
    cliHint:
      "bb spec-harness wave replan [runId] [--wave <waveKey|waveId>] --diagnosis <text> [--worker-tier standard|strong] [--title <text>] [--split-stdin] --json",
    schema: z.object({
      runId: z.string().optional(),
      waveId: z.string().min(1).optional(),
      waveKey: z.string().min(1).optional(),
      diagnosis: z.string().trim().min(10).max(2000),
      title: z.string().trim().min(2).max(160).optional(),
      taskItems: z.array(z.string().trim().min(1)).optional(),
      allowedScope: z.array(z.string().trim().min(1)).optional(),
      exemplars: z.array(z.string().trim().min(1)).optional(),
      negativeCases: z.array(z.string().trim().min(1)).optional(),
      verifyCommands: z.array(z.string().trim().min(1)).optional(),
      workerTier: waveWorkerTierSchema.optional(),
      shapeReason: z.string().trim().max(240).nullable().optional(),
      isolationHint: parallelIsolationModeSchema.optional(),
      splitIntoWaves: z.array(plannedWaveInputSchema).min(2).max(3).optional(),
      autoDispatch: z.boolean().optional(),
    }),
    paramsDoc: {
      runId: "string? — Run ID (auto-selected if strictly one active run in project).",
      waveId: "string? — Target failed/rolled_back/pending wave ID.",
      waveKey: "string? — Target waveKey (e.g. 'w2'); defaults to first failed/rolled_back wave.",
      diagnosis:
        "string (required, >=10 chars) — Concrete root-cause diagnosis explaining why the slice failed and what the rewritten brief / stronger tier / smaller split fixes (persisted as a Settled Decision).",
      title: "string? — Revised wave title (in-place revision).",
      taskItems: "string[]? — Revised concrete task instructions (in-place revision).",
      allowedScope: "string[]? — Revised repo-relative allowedScope paths (validated against protectedGlobs & sibling overlap).",
      exemplars: "string[]? — Updated exemplar paths.",
      negativeCases: "string[]? — Updated boundary/negative test requirements.",
      verifyCommands: "string[]? — Updated local verification commands.",
      workerTier: "'standard' | 'strong'? — Escalate to 'strong' only when task shape requires cross-module reasoning/concurrency invariants (de-escalates automatically on next slice).",
      shapeReason: "string | null? — Short rationale for workerTier.",
      isolationHint: "'auto' | 'in_place' | 'worktree'? — Optional isolation preference.",
      splitIntoWaves:
        "PlannedWaveInput[]? — Optional 2-3 smaller replacement waves replacing the target wave; Host validates the entire rewritten DAG and rewires downstream dependsOn edges automatically.",
      autoDispatch: "boolean? — Set false to update the DAG without immediately dispatching.",
    },
    example: {
      waveKey: "w2",
      diagnosis:
        "Original w2 bundled lock-state migration with UI wiring causing race failures; escalate core state slice to strong and split UI into w2b.",
      workerTier: "strong",
      shapeReason: "Async lock state machine with concurrent wakeup race",
    },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const detail = await ctx.runtime.replanWaveSlice({
        runId,
        waveId: input.waveId?.trim() || undefined,
        waveKey: input.waveKey?.trim() || undefined,
        diagnosis: input.diagnosis,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.taskItems !== undefined ? { taskItems: input.taskItems } : {}),
        ...(input.allowedScope !== undefined ? { allowedScope: input.allowedScope } : {}),
        ...(input.exemplars !== undefined ? { exemplars: input.exemplars } : {}),
        ...(input.negativeCases !== undefined ? { negativeCases: input.negativeCases } : {}),
        ...(input.verifyCommands !== undefined ? { verifyCommands: input.verifyCommands } : {}),
        ...(input.workerTier !== undefined ? { workerTier: input.workerTier } : {}),
        ...(input.shapeReason !== undefined ? { shapeReason: input.shapeReason } : {}),
        ...(input.isolationHint !== undefined ? { isolationHint: input.isolationHint } : {}),
        ...(input.splitIntoWaves !== undefined ? { splitIntoWaves: input.splitIntoWaves } : {}),
        ...(input.autoDispatch !== undefined ? { autoDispatch: input.autoDispatch } : {}),
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  defineAction({
    name: "run.update_options",
    category: "run",
    mutating: true,
    summary:
      "Update per-run budget, review panel size, parallel isolation, or context efficiency overrides on a single run without mutating global settings.",
    cliHint:
      "bb spec-harness run options [runId] [--max-duration-min 180] [--parallel-reviewers 1] [--parallel-isolation in_place] [--efficiency-preset balanced|fast|strict_audit] --json",
    schema: z.object({
      runId: z.string().optional(),
      efficiencyPreset: efficiencyPresetIdSchema.optional(),
      humanConfirmed: z.boolean().optional(),
      options: runOptionsOverrideSchema.default({}),
    }),
    paramsDoc: {
      runId: "string? — Run ID (auto-selected if strictly one active run in project).",
      efficiencyPreset:
        "balanced | fast | strict_audit? — Apply a named efficiency preset to this run (overridden by explicit options.efficiency fields).",
      humanConfirmed:
        "boolean? — Explicit confirmation after user approval when raising budget/round ceilings already hit by an active run.",
      options:
        'object? — Partial run-scoped overrides: { maxTokens?, maxDurationMin?, maxReviewRounds?, maxPremiseStrikes?, parallelReviewers?, enableParallelWorktrees?, parallelIsolation?: "auto"|"in_place"|"worktree", maxWaveConcurrency?, efficiency?: EfficiencyPatch }.',
    },
    example: { options: { maxDurationMin: 180, parallelIsolation: "in_place", efficiency: { reviewDiffMode: "index_only" } } },
    run: async (input, ctx) => {
      const runId = resolveOperatorTargetRunId(ctx.runtime, input.runId, ctx.projectId ?? undefined);
      const nextEfficiency =
        input.efficiencyPreset || input.options.efficiency
          ? {
              ...(input.efficiencyPreset ? EFFICIENCY_PRESETS[input.efficiencyPreset] : {}),
              ...(input.options.efficiency ? stripUndefinedFields(input.options.efficiency) : {}),
            }
          : undefined;
      const callerSource = ctx.callerSource ?? (ctx.threadId ? "agent_tool" : "cli");
      const detail = await ctx.runtime.updateRunOptions({
        runId,
        callerThreadId: ctx.threadId ?? null,
        callerSource,
        humanConfirmed: input.humanConfirmed === true,
        options: {
          ...input.options,
          ...(nextEfficiency ? { efficiency: nextEfficiency } : {}),
        },
      });
      return { ok: true, ...summarizeRunDetail(detail) };
    },
  }),

  // ─── 4. Model Cascades & Cooldowns ─────────────────────────────────────────
  defineAction({
    name: "cascade.list",
    category: "cascade",
    mutating: false,
    summary: "List effective global or project-overridden model cascades per stage.",
    cliHint: "bb spec-harness cascade list [--stage <stage>] [--project <bbProjectId>] --json",
    schema: z.object({
      stage: modelStageSchema.optional(),
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
    }),
    paramsDoc: {
      stage: "ModelStage? — Filter to one stage (plan|spec_review|preflight|worker|diff_review|simplify|remediation).",
      projectKey: "string? — Inspect a project's effective cascades.",
      bbProjectId: "string? — Inspect a BB project's effective cascades.",
    },
    example: { stage: "worker" },
    run: (input, ctx) => {
      const settings = ctx.runtime.store.getSettings();
      const { project } = resolveProjectTargetSync(ctx.runtime, input);
      const effective = resolveEffectiveCascades(settings.cascades, project);
      return {
        scope: project ? `project:${project.projectKey}` : "global",
        cascades: input.stage ? { [input.stage]: effective[input.stage] } : effective,
      };
    },
  }),

  defineAction({
    name: "cascade.seed",
    category: "cascade",
    mutating: true,
    summary: "Auto-seed recommended worker & heterogeneous review model cascades from live providers.",
    cliHint: "bb spec-harness cascade seed [--overwrite] [--project <bbProjectId>] --json",
    schema: z.object({
      overwrite: z.boolean().optional(),
      hostId: z.string().optional(),
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
    }),
    paramsDoc: {
      overwrite: "boolean? — Overwrite non-empty cascades (default false).",
      hostId: "string? — Optional host ID.",
      projectKey: "string? — Seed into a project override instead of global.",
      bbProjectId: "string? — Seed into a BB project override.",
    },
    example: { overwrite: false },
    run: async (input, ctx) => {
      const { projectKey } = resolveProjectTargetSync(ctx.runtime, input);
      const res = await ctx.runtime.seedRecommendedCascades({
        hostId: input.hostId ?? null,
        projectKey,
        overwrite: Boolean(input.overwrite),
      });
      return { ok: true, seededCount: res.seededCount, summary: res.summary };
    },
  }),

  defineAction({
    name: "cascade.upsert",
    category: "cascade",
    mutating: true,
    summary: "Add or update a model candidate inside a stage cascade (global or project override).",
    cliHint: "bb spec-harness cascade upsert --stage <stage> --provider <p> --model <m> [--id <id>] --json",
    schema: z.object({
      stage: modelStageSchema,
      candidate: modelCandidateSchema,
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
    }),
    paramsDoc: {
      stage: "ModelStage (required).",
      candidate: "ModelCandidate (required) — { id, providerId, model, reasoningLevel?, permissionMode?, enabled?, label?, quotaPoolKey? }.",
      projectKey: "string? — Target project override.",
      bbProjectId: "string? — Target BB project override.",
    },
    example: {
      stage: "worker",
      candidate: {
        id: "cand_worker_1",
        providerId: "pi",
        model: "deepseek-v4.1-flash-free",
        reasoningLevel: "max",
        enabled: true,
      },
    },
    run: async (input, ctx) => {
      const { projectKey } = resolveProjectTargetSync(ctx.runtime, input);
      const res = await ctx.runtime.upsertModelCandidate({
        stage: input.stage,
        candidate: input.candidate,
        projectKey,
      });
      const updated = projectKey
        ? (res.project?.cascadeOverrides[input.stage] ?? [])
        : res.settings.cascades[input.stage];
      return { ok: true, stage: input.stage, projectKey, cascade: updated };
    },
  }),

  defineAction({
    name: "cascade.move",
    category: "cascade",
    mutating: true,
    summary: "Reorder model candidates in a stage cascade by direction (up/down/top/bottom) or explicit orderedIds.",
    cliHint: "bb spec-harness cascade move --stage <stage> --id <candidateId> --direction up|down|top|bottom --json",
    schema: z.object({
      stage: modelStageSchema,
      candidateId: z.string().min(1).optional(),
      direction: z.enum(["up", "down", "top", "bottom"]).optional(),
      orderedIds: z.array(z.string().min(1)).optional(),
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
    }),
    paramsDoc: {
      stage: "ModelStage (required).",
      candidateId: "string? — Candidate ID when using `direction`.",
      direction: "up | down | top | bottom (optional; pair with candidateId).",
      orderedIds: "string[]? — Full ordered candidate ID list (alternative to candidateId + direction).",
      projectKey: "string? — Optional project override.",
      bbProjectId: "string? — Optional BB project override.",
    },
    example: { stage: "worker", candidateId: "cand_2", direction: "top" },
    run: async (input, ctx) => {
      const { projectKey, project } = resolveProjectTargetSync(ctx.runtime, input);
      let nextOrder: string[];
      if (input.orderedIds && input.orderedIds.length > 0) {
        nextOrder = [...input.orderedIds];
      } else {
        if (!input.candidateId || !input.direction) {
          throw new Error("cascade.move requires either `orderedIds` or both `candidateId` and `direction`.");
        }
        const settings = ctx.runtime.store.getSettings();
        const effective = resolveEffectiveCascades(settings.cascades, project);
        const list = effective[input.stage] ?? [];
        if (!list.some((c) => c.id === input.candidateId)) {
          throw new Error(
            `Candidate "${input.candidateId}" not found in stage "${input.stage}". Available: ${list.map((c) => c.id).join(", ") || "(empty)"}.`,
          );
        }
        if (input.direction === "bottom") {
          nextOrder = [
            ...list.filter((c) => c.id !== input.candidateId).map((c) => c.id),
            input.candidateId,
          ];
        } else {
          nextOrder = moveCandidate(list, input.candidateId, input.direction).map((c) => c.id);
        }
      }
      const res = await ctx.runtime.reorderModelCascade({
        stage: input.stage,
        orderedIds: nextOrder,
        projectKey,
      });
      const updated = projectKey
        ? (res.project?.cascadeOverrides[input.stage] ?? [])
        : res.settings.cascades[input.stage];
      return { ok: true, stage: input.stage, projectKey, cascade: updated };
    },
  }),

  defineAction({
    name: "cascade.toggle",
    category: "cascade",
    mutating: true,
    summary: "Enable or disable a model candidate in a stage cascade.",
    cliHint: "bb spec-harness cascade toggle --stage <stage> --id <candidateId> --enabled true|false --json",
    schema: z.object({
      stage: modelStageSchema,
      candidateId: z.string().min(1),
      enabled: z.boolean(),
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
    }),
    paramsDoc: {
      stage: "ModelStage (required).",
      candidateId: "string (required).",
      enabled: "boolean (required).",
      projectKey: "string? — Optional project override.",
      bbProjectId: "string? — Optional BB project override.",
    },
    example: { stage: "diff_review", candidateId: "cand_rev_1", enabled: false },
    run: async (input, ctx) => {
      const { projectKey, project } = resolveProjectTargetSync(ctx.runtime, input);
      const settings = ctx.runtime.store.getSettings();
      const effective = resolveEffectiveCascades(settings.cascades, project);
      const list = effective[input.stage] ?? [];
      if (!list.some((c) => c.id === input.candidateId)) {
        throw new Error(
          `Candidate "${input.candidateId}" not found in stage "${input.stage}". Available: ${list.map((c) => c.id).join(", ") || "(empty)"}.`,
        );
      }
      const res = await ctx.runtime.toggleModelCandidate({
        stage: input.stage,
        candidateId: input.candidateId,
        enabled: input.enabled,
        projectKey,
      });
      const updated = projectKey
        ? (res.project?.cascadeOverrides[input.stage] ?? [])
        : res.settings.cascades[input.stage];
      return { ok: true, stage: input.stage, projectKey, cascade: updated };
    },
  }),

  defineAction({
    name: "cascade.remove",
    category: "cascade",
    mutating: true,
    summary: "Remove a model candidate from a stage cascade.",
    cliHint: "bb spec-harness cascade remove --stage <stage> --id <candidateId> --json",
    schema: z.object({
      stage: modelStageSchema,
      candidateId: z.string().min(1),
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
    }),
    paramsDoc: {
      stage: "ModelStage (required).",
      candidateId: "string (required).",
      projectKey: "string? — Optional project override.",
      bbProjectId: "string? — Optional BB project override.",
    },
    example: { stage: "worker", candidateId: "cand_old" },
    run: async (input, ctx) => {
      const { projectKey } = resolveProjectTargetSync(ctx.runtime, input);
      const res = await ctx.runtime.removeModelCandidate({
        stage: input.stage,
        candidateId: input.candidateId,
        projectKey,
      });
      const updated = projectKey
        ? (res.project?.cascadeOverrides[input.stage] ?? [])
        : res.settings.cascades[input.stage];
      return { ok: true, stage: input.stage, projectKey, cascade: updated };
    },
  }),

  defineAction({
    name: "cascade.copy",
    category: "cascade",
    mutating: true,
    summary: "Copy a model cascade from one stage to another.",
    cliHint: "bb spec-harness cascade copy --from <stage> --to <stage> --json",
    schema: z.object({
      fromStage: modelStageSchema,
      toStage: modelStageSchema,
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
    }),
    paramsDoc: {
      fromStage: "ModelStage (required).",
      toStage: "ModelStage (required).",
      projectKey: "string? — Optional project override.",
      bbProjectId: "string? — Optional BB project override.",
    },
    example: { fromStage: "worker", toStage: "remediation" },
    run: async (input, ctx) => {
      const { projectKey } = resolveProjectTargetSync(ctx.runtime, input);
      const res = await ctx.runtime.copyModelCascade({
        fromStage: input.fromStage,
        toStage: input.toStage,
        projectKey,
      });
      const updated = projectKey
        ? (res.project?.cascadeOverrides[input.toStage] ?? [])
        : res.settings.cascades[input.toStage];
      return { ok: true, fromStage: input.fromStage, toStage: input.toStage, cascade: updated };
    },
  }),

  defineAction({
    name: "cascade.reset_override",
    category: "cascade",
    mutating: true,
    summary: "Clear project-level model cascade overrides so the project inherits global cascades.",
    cliHint: "bb spec-harness cascade reset-override --project <bbProjectId> [--stage <stage>] --json",
    schema: z.object({
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
      stage: modelStageSchema.optional(),
    }),
    paramsDoc: {
      projectKey: "string? — Spec Harness projectKey.",
      bbProjectId: "string? — BB project ID.",
      stage: "ModelStage? — Omit to reset all stages.",
    },
    example: { stage: "worker" },
    run: async (input, ctx) => {
      const project = await resolveProjectKeyEnsuringInit(ctx.runtime, input, ctx.projectId);
      const res = ctx.runtime.resetProjectCascadeOverride({
        projectKey: project.projectKey,
        stage: input.stage ?? null,
      });
      return { ok: true, projectKey: res.project.projectKey, cascadeOverrides: res.project.cascadeOverrides };
    },
  }),

  defineAction({
    name: "cascade.reset_cooldown",
    category: "cascade",
    mutating: true,
    summary: "Clear model failover cooldowns (pass key for a single entry, omit key to clear all).",
    cliHint: "bb spec-harness cascade reset-cooldown [--key <healthKey>] --json",
    schema: z.object({
      key: z.string().optional(),
    }),
    paramsDoc: {
      key: "string? — Specific modelHealth key from status.activeCooldowns; omit to clear all.",
    },
    example: {},
    run: (input, ctx) => {
      if (input.key !== undefined && !input.key.trim()) {
        throw new Error("key must be non-empty when provided (omit it to clear all cooldowns).");
      }
      const cleared = ctx.runtime.resetModelCooldown(input.key?.trim() || null);
      return { ok: true, cleared };
    },
  }),

  // ─── 5. Settings, Project Config, Skills & Holdouts ────────────────────────
  defineAction({
    name: "settings.get",
    category: "config",
    mutating: false,
    summary: "Read global Spec Harness settings (track, external spec storage, failover, budget, Anti-Goodhart, stage skills).",
    cliHint: "bb spec-harness settings get --json",
    schema: z.object({}),
    paramsDoc: {},
    example: {},
    run: (_input, ctx) => ctx.runtime.store.getSettings(),
  }),

  defineAction({
    name: "settings.update",
    category: "config",
    mutating: true,
    summary:
      "Update global Spec Harness settings (defaultEntryMode, defaultTrack, specStorageMode, externalSpecsBaseDir, autoApprovePlan, failover, budget, efficiency/efficiencyPreset, antiGoodhart, stageSkills).",
    cliHint:
      "bb spec-harness settings set [--default-entry-mode auto|explicit] [--spec-storage-mode external|repo] [--max-review-rounds 3] [--efficiency-preset balanced|fast|strict_audit] --json",
    schema: z.object({
      defaultEntryMode: entryModeSchema.optional(),
      defaultTrack: trackSchema.optional(),
      autoDispatch: z.boolean().optional(),
      autoAdvanceOnIdle: z.boolean().optional(),
      autoCommitOnArchive: z.boolean().optional(),
      autoApprovePlan: z.boolean().optional(),
      enableBuiltInStagePlaybooks: z.boolean().optional(),
      bindOriginParentThread: z.boolean().optional(),
      parentMilestoneNotifications: parentNotificationModeSchema.optional(),
      parentLeadAutonomy: parentLeadAutonomyModeSchema.optional(),
      parentProgressHeartbeatMin: z.number().int().min(0).max(240).optional(),
      specStorageMode: specStorageModeSchema.optional(),
      externalSpecsBaseDir: z.string().nullable().optional(),
      p0WaiverPolicy: p0WaiverPolicySchema.optional(),
      humanConfirmed: z.boolean().optional(),
      budget: budgetPatchSchema.optional(),
      failover: failoverPatchSchema.optional(),
      efficiencyPreset: efficiencyPresetIdSchema.optional(),
      efficiency: efficiencyPatchSchema.optional(),
      antiGoodhart: antiGoodhartPatchSchema.optional(),
      stageSkills: stageSkillsPatchSchema.optional(),
    }),
    paramsDoc: {
      defaultEntryMode: "auto (default dynamic workflow) | explicit (fixed defaultTrack)?",
      defaultTrack: "lite | standard | strict? (baseline track when entryMode='explicit')",
      specStorageMode: "external | repo? — Default external (zero target repo intrusion).",
      externalSpecsBaseDir: "string | null? — Custom external base dir (null uses BB hostDataDir).",
      p0WaiverPolicy:
        "'human_ui_only' (default tamper-proof guardrail: non-UI callers cannot waive P0 directly) | 'ui_or_explicit_chat' (relaxing from human_ui_only is restricted strictly to BB Settings UI RPC; blocked across agent tools and CLI).",
      humanConfirmed:
        "boolean? — Explicit confirmation after user approval when raising global budget limits while an active/blocked run has already hit its ceiling.",
      autoApprovePlan: "boolean?",
      enableBuiltInStagePlaybooks:
        "boolean? — Inject built-in Spec Harness stage playbooks (spec_review/preflight/plan/waves/review/remediation/simplify) into managed threads (default true).",
      bindOriginParentThread:
        "boolean? — Bind spawned stage child threads under the originating main discussion thread (default true).",
      parentMilestoneNotifications:
        "'milestones' (default curated notices on waiting_approval/blocked/completed) | 'off' (tree hierarchy only) | 'raw_auto' (BB native auto parent notifications).",
      parentLeadAutonomy:
        "'autonomous' (default Tech Lead mode: resolves already-settled clarifications, mechanical/scope-alignment amendments, P1 arbitrations, and safe first-line blocked recovery autonomously; escalates only P0 waivers, material requirement/contract amendments, genuine new business decisions, or repeated/budget/destructive blockers) | 'conservative' (resolves settled clarifications and P1 arbitrations, but on any blocker reports root cause/options and waits for the user's decision without mutating recovery; ALWAYS escalates ALL Spec Amendments to the user).",
      parentProgressHeartbeatMin:
        "number? — Optional 1-line progress heartbeat interval in minutes during long silent runs (default 0 disabled for ultra-quiet chats, max 240).",
      autoDispatch: "boolean?",
      autoAdvanceOnIdle: "boolean?",
      autoCommitOnArchive: "boolean?",
      budget: "Partial<BudgetConfig>?",
      failover: "Partial<FailoverPolicy>?",
      efficiencyPreset: "balanced | fast | strict_audit? — Apply a named context & efficiency preset (overridden by any explicit efficiency fields).",
      efficiency: "Partial<EfficiencyConfig>? — Fine-grained context & efficiency knobs (reviewReuseMode, reviewReverifyPanelMode, warmWorkerFixMode, reviewDiffMode, strictSeparatePreflight, simplifyPolicy, thresholds).",
      antiGoodhart: "Partial<AntiGoodhartConfig>?",
      stageSkills: "Partial<StageSkillsConfig>?",
    },
    example: {
      specStorageMode: "external",
      defaultTrack: "standard",
      budget: { maxReviewRounds: 3 },
      efficiencyPreset: "balanced",
    },
    run: (input, ctx) => {
      const current = ctx.runtime.store.getSettings();
      // P1-1 Fail-Closed: Never infer human identity from missing BB_THREAD_ID on CLI/tools.
      // Weakening p0WaiverPolicy from human_ui_only -> ui_or_explicit_chat is ONLY permitted
      // through the BB App Settings UI RPC (server.ts updateSettings).
      if (
        input.p0WaiverPolicy === "ui_or_explicit_chat" &&
        (current.p0WaiverPolicy ?? "human_ui_only") === "human_ui_only"
      ) {
        throw new OperatorActionError(
          "Cannot weaken p0WaiverPolicy from human_ui_only to ui_or_explicit_chat via agent tool or CLI. Change it directly in the Spec Harness Settings UI.",
          "permission_denied",
          "Open Spec Harness Settings UI in BB to relax P0 waiver policy.",
        );
      }
      const callerSource = ctx.callerSource ?? (ctx.threadId ? "agent_tool" : "cli");
      if (callerSource !== "human_ui" && input.humanConfirmed !== true && input.budget) {
        const raisingReviewRounds =
          input.budget.maxReviewRounds !== undefined &&
          input.budget.maxReviewRounds > current.budget.maxReviewRounds;
        const raisingDurationMin =
          input.budget.maxDurationMin !== undefined &&
          input.budget.maxDurationMin > current.budget.maxDurationMin;
        const raisingTokens =
          input.budget.maxTokens !== undefined &&
          input.budget.maxTokens > current.budget.maxTokens;
        const raisingStrikes =
          input.budget.maxPremiseStrikes !== undefined &&
          input.budget.maxPremiseStrikes > current.budget.maxPremiseStrikes;
        if (raisingReviewRounds || raisingDurationMin || raisingTokens || raisingStrikes) {
          const guardNow = Date.now();
          for (const activeRun of ctx.runtime.store.listActiveRuns(200)) {
            const effBudget = resolveEffectiveBudget(current.budget, activeRun.optionsOverride);
            const caps = detectHitBudgetCeilings(activeRun, effBudget, guardNow);
            const constrainedReview =
              raisingReviewRounds && activeRun.optionsOverride?.maxReviewRounds === undefined;
            const constrainedDuration =
              raisingDurationMin && activeRun.optionsOverride?.maxDurationMin === undefined;
            const constrainedTokens =
              raisingTokens && activeRun.optionsOverride?.maxTokens === undefined;
            const constrainedStrikes =
              raisingStrikes && activeRun.optionsOverride?.maxPremiseStrikes === undefined;
            if (
              (constrainedReview && (caps.exceeded || caps.reviewCap)) ||
              (constrainedDuration && (caps.exceeded || caps.durationCap)) ||
              (constrainedTokens && (caps.exceeded || caps.tokensCap)) ||
              (constrainedStrikes && (caps.exceeded || caps.strikesCap))
            ) {
              throw new OperatorActionError(
                `Fail-Closed: Active/blocked run ${activeRun.id} has hit a budget/round ceiling (${caps.reason ?? activeRun.blockedReason ?? "limit reached"}) governed by global settings.budget. Caller (${callerSource}) cannot raise global budget limits via settings.update without human_ui or humanConfirmed: true.`,
                "permission_denied",
                "Ask the user to confirm in UI or pass humanConfirmed: true after explicit user approval.",
              );
            }
          }
        }
      }
      const nextEfficiency =
        input.efficiencyPreset || input.efficiency
          ? {
              ...current.efficiency,
              ...(input.efficiencyPreset ? EFFICIENCY_PRESETS[input.efficiencyPreset] : {}),
              ...(input.efficiency ? stripUndefinedFields(input.efficiency) : {}),
            }
          : undefined;
      const saved = ctx.runtime.updateSettings({
        ...current,
        ...(input.defaultEntryMode !== undefined
          ? { defaultEntryMode: input.defaultEntryMode }
          : {}),
        ...(input.defaultTrack !== undefined ? { defaultTrack: input.defaultTrack } : {}),
        ...(input.autoDispatch !== undefined ? { autoDispatch: input.autoDispatch } : {}),
        ...(input.autoAdvanceOnIdle !== undefined
          ? { autoAdvanceOnIdle: input.autoAdvanceOnIdle }
          : {}),
        ...(input.autoCommitOnArchive !== undefined
          ? { autoCommitOnArchive: input.autoCommitOnArchive }
          : {}),
        ...(input.autoApprovePlan !== undefined
          ? { autoApprovePlan: input.autoApprovePlan }
          : {}),
        ...(input.enableBuiltInStagePlaybooks !== undefined
          ? { enableBuiltInStagePlaybooks: input.enableBuiltInStagePlaybooks }
          : {}),
        ...(input.bindOriginParentThread !== undefined
          ? { bindOriginParentThread: input.bindOriginParentThread }
          : {}),
        ...(input.parentMilestoneNotifications !== undefined
          ? { parentMilestoneNotifications: input.parentMilestoneNotifications }
          : {}),
        ...(input.parentLeadAutonomy !== undefined
          ? { parentLeadAutonomy: input.parentLeadAutonomy }
          : {}),
        ...(input.parentProgressHeartbeatMin !== undefined
          ? { parentProgressHeartbeatMin: input.parentProgressHeartbeatMin }
          : {}),
        ...(input.specStorageMode !== undefined
          ? { specStorageMode: input.specStorageMode }
          : {}),
        ...(input.externalSpecsBaseDir !== undefined
          ? { externalSpecsBaseDir: input.externalSpecsBaseDir }
          : {}),
        ...(input.p0WaiverPolicy !== undefined
          ? { p0WaiverPolicy: input.p0WaiverPolicy }
          : {}),
        ...(input.budget
          ? { budget: { ...current.budget, ...stripUndefinedFields(input.budget) } }
          : {}),
        ...(input.failover
          ? { failover: { ...current.failover, ...stripUndefinedFields(input.failover) } }
          : {}),
        ...(nextEfficiency ? { efficiency: nextEfficiency } : {}),
        ...(input.antiGoodhart
          ? {
              antiGoodhart: {
                ...current.antiGoodhart,
                ...stripUndefinedFields(input.antiGoodhart),
              },
            }
          : {}),
        ...(input.stageSkills
          ? {
              stageSkills: {
                ...current.stageSkills,
                ...stripUndefinedFields(input.stageSkills),
              },
            }
          : {}),
      });
      return { ok: true, settings: saved };
    },
  }),

  defineAction({
    name: "project.update",
    category: "config",
    mutating: true,
    summary:
      "Update per-project config: defaultEntryMode, defaultTrack, openspecRoot override (external path / 'external' / 'repo' / null), parallelIsolationOverride, efficiencyOverride/efficiencyPreset, fastGates, milestoneGates, antiGoodhartOverride, stageSkillsOverrides.",
    cliHint:
      "bb spec-harness project update [--project <bbProjectId>] [--default-entry-mode auto|explicit|inherit] [--openspec-root <path>] [--efficiency-preset balanced|fast|strict_audit|inherit] --json",
    schema: z.object({
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
      defaultEntryMode: entryModeSchema.nullable().optional(),
      defaultTrack: trackSchema.nullable().optional(),
      openspecRoot: z.string().nullable().optional(),
      parallelIsolationOverride: parallelIsolationModeSchema.nullable().optional(),
      efficiencyPreset: z.union([efficiencyPresetIdSchema, z.literal("inherit")]).optional(),
      efficiencyOverride: efficiencyPatchSchema.nullable().optional(),
      fastGates: z.array(gateCommandSchema).optional(),
      milestoneGates: z.array(gateCommandSchema).optional(),
      antiGoodhartOverride: antiGoodhartConfigSchema.nullable().optional(),
      stageSkillsOverrides: z
        .partialRecord(modelStageSchema, z.array(z.string().min(1)))
        .optional(),
    }),
    paramsDoc: {
      projectKey: "string? — Spec Harness projectKey.",
      bbProjectId: "string? — BB project ID (defaults to current thread project).",
      defaultEntryMode: "auto | explicit | null? — Project-level default entry mode override (null inherits global).",
      defaultTrack: "lite | standard | strict | null?",
      openspecRoot: "string | null? — Absolute external path, 'external', 'repo', or null (auto).",
      parallelIsolationOverride:
        "auto | in_place | worktree | null? — Project-level override for parallel wave isolation mode (null inherits global).",
      efficiencyPreset:
        "balanced | fast | strict_audit | inherit? — Apply a named efficiency preset to this project, or 'inherit' to clear project override.",
      efficiencyOverride:
        "Partial<EfficiencyConfig> | null? — Partial project-level efficiency overrides (merged with existing override; pass null to inherit global).",
      fastGates: "GateCommand[]? — Replace project fast gates.",
      milestoneGates: "GateCommand[]? — Replace project milestone gates.",
      antiGoodhartOverride: "AntiGoodhartConfig | null?",
      stageSkillsOverrides: "Partial<Record<ModelStage, string[]>>?",
    },
    example: {
      openspecRoot: "/work/my-specs/acme-app/openspec",
      efficiencyOverride: { reviewDiffMode: "index_only" },
      fastGates: [{ id: "gate_test", name: "Unit tests", command: "npm test", timeoutSec: 180, required: true, enabled: true }],
    },
    run: async (input, ctx) => {
      const project = await resolveProjectKeyEnsuringInit(ctx.runtime, input, ctx.projectId);
      let nextEfficiencyOverride: ProjectConfig["efficiencyOverride"] | undefined;
      const hasExplicitEffOverride =
        input.efficiencyOverride != null &&
        Object.keys(stripUndefinedFields(input.efficiencyOverride)).length > 0;
      if (input.efficiencyPreset === "inherit" && hasExplicitEffOverride) {
        throw new Error(
          'Cannot combine efficiencyPreset="inherit" with explicit efficiencyOverride fields. Omit efficiencyPreset="inherit" to override individual fields, or omit override flags to inherit global settings.',
        );
      }
      if (input.efficiencyPreset === "inherit" || input.efficiencyOverride === null) {
        nextEfficiencyOverride = null;
      } else if (input.efficiencyPreset || input.efficiencyOverride) {
        nextEfficiencyOverride = {
          ...(input.efficiencyPreset
            ? EFFICIENCY_PRESETS[input.efficiencyPreset]
            : (project.efficiencyOverride ?? {})),
          ...(input.efficiencyOverride ? stripUndefinedFields(input.efficiencyOverride) : {}),
        };
      }
      const updated = ctx.runtime.updateProjectConfig({
        projectKey: project.projectKey,
        defaultEntryMode: input.defaultEntryMode,
        defaultTrack: input.defaultTrack,
        openspecRoot: input.openspecRoot,
        parallelIsolationOverride: input.parallelIsolationOverride,
        ...(nextEfficiencyOverride !== undefined
          ? { efficiencyOverride: nextEfficiencyOverride }
          : {}),
        fastGates: input.fastGates,
        milestoneGates: input.milestoneGates,
        antiGoodhartOverride: input.antiGoodhartOverride,
        stageSkillsOverrides: input.stageSkillsOverrides,
      });
      return { ok: true, project: updated };
    },
  }),

  defineAction({
    name: "project.detect_gates",
    category: "config",
    mutating: false,
    summary: "Auto-detect recommended Fast and Milestone gate commands from package.json / repo tooling.",
    cliHint: "bb spec-harness project detect-gates [--project <bbProjectId>] --json",
    schema: z.object({
      bbProjectId: z.string().optional(),
      environmentId: z.string().optional(),
    }),
    paramsDoc: {
      bbProjectId: "string? — Target BB project ID.",
      environmentId: "string? — Target worktree/environment ID.",
    },
    example: {},
    run: async (input, ctx) => {
      const bbProjectId = requireBbProjectId(input.bbProjectId, ctx);
      const envId =
        input.environmentId?.trim() ||
        (await resolveCallerEnvironmentId(ctx.bb, ctx.threadId, bbProjectId));
      return ctx.runtime.detectProjectGatesForProject({ bbProjectId, environmentId: envId });
    },
  }),

  defineAction({
    name: "skills.set",
    category: "config",
    mutating: true,
    summary: "Set mounted stage skills globally or for a specific project.",
    cliHint: "bb spec-harness skills set --stage <stage> --skills a,b [--project <bbProjectId>] --json",
    schema: z.object({
      stage: modelStageSchema,
      skills: z.array(z.string()),
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
    }),
    paramsDoc: {
      stage: "ModelStage (required).",
      skills: "string[] (required) — Skill names to mount (empty array clears).",
      projectKey: "string? — Optional project override.",
      bbProjectId: "string? — Optional BB project override.",
    },
    example: { stage: "diff_review", skills: ["ce-code-review"] },
    run: (input, ctx) => {
      const invalidSkills = input.skills.filter(
        (s) => !s.trim() || s.trim() === "spec-harness",
      );
      if (invalidSkills.length > 0) {
        throw new Error(
          `Invalid stage skill name(s): ${invalidSkills.map((s) => JSON.stringify(s)).join(", ")}. Skills must be non-empty and cannot be "spec-harness".`,
        );
      }
      const cleanSkills = Array.from(new Set(input.skills.map((s) => s.trim())));
      const { projectKey, project } = resolveProjectTargetSync(ctx.runtime, input);
      if (projectKey && project) {
        const updated = ctx.runtime.updateProjectConfig({
          projectKey,
          stageSkillsOverrides: {
            ...project.stageSkillsOverrides,
            [input.stage]: cleanSkills,
          },
        });
        return {
          ok: true,
          stage: input.stage,
          projectKey,
          skills: updated.stageSkillsOverrides[input.stage] ?? [],
        };
      }
      const settings = ctx.runtime.store.getSettings();
      const saved = ctx.runtime.updateSettings({
        ...settings,
        stageSkills: {
          ...settings.stageSkills,
          [input.stage]: cleanSkills,
        },
      });
      return { ok: true, stage: input.stage, projectKey: null, skills: saved.stageSkills[input.stage] };
    },
  }),

  defineAction({
    name: "holdout.list",
    category: "config",
    mutating: false,
    summary: "List external Holdout verification scenario slots for a project.",
    cliHint: "bb spec-harness holdout list [--project <bbProjectId>] --json",
    schema: z.object({
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
    }),
    paramsDoc: {
      projectKey: "string? — Spec Harness projectKey.",
      bbProjectId: "string? — BB project ID (defaults to current thread project).",
    },
    example: {},
    run: async (input, ctx) => {
      const project = await resolveProjectKeyEnsuringInit(ctx.runtime, input, ctx.projectId);
      const slots = await ctx.runtime.listHoldoutsForProject(project.projectKey);
      return { projectKey: project.projectKey, slots };
    },
  }),

  defineAction({
    name: "holdout.save",
    category: "config",
    mutating: true,
    summary: "Create or update an external Holdout scenario slot & private script outside the target repo.",
    cliHint: "bb spec-harness holdout save --id <id> --name <name> [--command <cmd>] [--script <text>] --json",
    schema: z.object({
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
      slot: holdoutSlotSchema.omit({ updatedAt: true }),
    }),
    paramsDoc: {
      projectKey: "string? — Spec Harness projectKey.",
      bbProjectId: "string? — BB project ID (defaults to current thread project).",
      slot: "{ id, name, description?, command, scriptContent?, timeoutSec?, enabled? }.",
    },
    example: {
      slot: {
        id: "ho_smoke",
        name: "Smoke E2E",
        description: "Verify critical checkout flow",
        command: 'sh "$HOLDOUT_SCRIPT"',
        scriptContent: "#!/usr/bin/env sh\nset -e\nnpm test\n",
        timeoutSec: 180,
        enabled: true,
      },
    },
    run: async (input, ctx) => {
      const project = await resolveProjectKeyEnsuringInit(ctx.runtime, input, ctx.projectId);
      const slot = await ctx.runtime.saveHoldout({
        projectKey: project.projectKey,
        slot: input.slot,
      });
      return { ok: true, projectKey: project.projectKey, slot };
    },
  }),

  defineAction({
    name: "holdout.delete",
    category: "config",
    mutating: true,
    summary: "Delete an external Holdout scenario slot and its private script.",
    cliHint: "bb spec-harness holdout delete --id <holdoutId> [--project <bbProjectId>] --json",
    schema: z.object({
      projectKey: z.string().optional(),
      bbProjectId: z.string().optional(),
      holdoutId: z.string().min(1),
    }),
    paramsDoc: {
      projectKey: "string? — Spec Harness projectKey.",
      bbProjectId: "string? — BB project ID.",
      holdoutId: "string (required) — Holdout slot ID.",
    },
    example: { holdoutId: "ho_smoke" },
    run: async (input, ctx) => {
      const project = await resolveProjectKeyEnsuringInit(ctx.runtime, input, ctx.projectId);
      const ok = await ctx.runtime.deleteHoldout({
        projectKey: project.projectKey,
        holdoutId: input.holdoutId.trim(),
      });
      return { ok, projectKey: project.projectKey, holdoutId: input.holdoutId.trim() };
    },
  }),
];

const ACTION_BY_NAME = new Map<string, OperatorActionSpec>(
  OPERATOR_ACTIONS.map((a) => [a.name, a]),
);

function suggestSimilarActions(raw: string): string[] {
  const q = raw.trim().toLowerCase();
  if (!q) return [];
  const scored = OPERATOR_ACTIONS.map((a) => {
    const name = a.name.toLowerCase();
    let score = 0;
    if (name.includes(q) || q.includes(name)) score += 3;
    const qParts = q.split(/[._-]+/).filter(Boolean);
    for (const part of qParts) {
      if (name.includes(part)) score += 1;
    }
    return { name: a.name, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((x) => x.name);
  return scored;
}

export class OperatorActionError extends Error {
  readonly code: string;
  readonly hint?: string;
  readonly issues?: readonly StructuredToolErrorIssue[];

  constructor(
    message: string,
    code: string,
    hint?: string,
    issues?: readonly StructuredToolErrorIssue[],
  ) {
    super(message);
    this.name = "OperatorActionError";
    this.code = code;
    this.hint = hint;
    this.issues = issues;
  }
}

export async function executeOperatorAction(args: {
  readonly action: string;
  readonly params?: Record<string, unknown> | null;
  readonly detail?: ToolDetailMode;
  readonly ctx: OperatorCallContext;
}): Promise<unknown> {
  const actionName = args.action.trim();
  const baseParams =
    args.params && typeof args.params === "object" && !Array.isArray(args.params)
      ? args.params
      : {};
  const rawParams: Record<string, unknown> = args.detail
    ? { ...baseParams, detail: args.detail }
    : baseParams;

  // Built-in self-discovery: `help` and `schema` (read-only metadata)
  if (actionName === "help") {
    const categoryFilter =
      typeof rawParams.category === "string" ? rawParams.category.trim().toLowerCase() : "";
    const queryFilter =
      typeof rawParams.query === "string" ? rawParams.query.trim().toLowerCase() : "";
    const filtered = OPERATOR_ACTIONS.filter((a) => {
      if (categoryFilter && a.category !== categoryFilter) return false;
      if (queryFilter) {
        const hay = `${a.name} ${a.category} ${a.summary} ${a.cliHint}`.toLowerCase();
        return hay.includes(queryFilter);
      }
      return true;
    });
    return {
      totalActions: OPERATOR_ACTIONS.length,
      matched: filtered.length,
      usage:
        'Call action="schema" with { "action": "<name>" } to inspect exact parameters & example, or invoke any action directly.',
      actions: filtered.map((a) => ({
        action: a.name,
        category: a.category,
        mutating: a.mutating,
        summary: a.summary,
        cli: a.cliHint,
      })),
    };
  }

  if (actionName === "schema") {
    const targetName =
      typeof rawParams.action === "string" ? rawParams.action.trim() : "";
    if (!targetName) {
      throw new OperatorActionError(
        'action="schema" requires params.action (e.g. { "action": "spec.create" }).',
        "missing_required",
        'Call action="help" to list all available actions.',
      );
    }
    const target = ACTION_BY_NAME.get(targetName);
    if (!target) {
      const suggestions = suggestSimilarActions(targetName);
      throw new OperatorActionError(
        `Unknown Spec Harness action "${targetName}".`,
        "unknown_action",
        suggestions.length > 0
          ? `Did you mean: ${suggestions.join(", ")}?`
          : 'Call action="help" to list all available actions.',
      );
    }
    return {
      action: target.name,
      category: target.category,
      mutating: target.mutating,
      summary: target.summary,
      cli: target.cliHint,
      params: target.paramsDoc,
      example: target.example,
    };
  }

  const spec = ACTION_BY_NAME.get(actionName);
  if (!spec) {
    const suggestions = suggestSimilarActions(actionName);
    throw new OperatorActionError(
      `Unknown Spec Harness action "${actionName}".`,
      "unknown_action",
      suggestions.length > 0
        ? `Did you mean: ${suggestions.join(", ")}? Call action="help" to list all actions.`
        : 'Call action="help" to list all available actions.',
    );
  }

  // Strict Zero-Trust enforcement:
  // - Every mutating action requires verified non-managed operator caller (and rejects managed worktree cwd).
  // - Non-status inspect actions also reject restricted managed threads, forks, and managed worktree cwds
  //   so Workers/Reviewers can never inspect holdouts, other runs, or global settings.
  if (spec.mutating) {
    try {
      await assertOperatorChatCaller(args.ctx.bb, args.ctx.runtime, args.ctx.threadId, {
        allowNoThread: args.ctx.allowNoThread,
        cwd: args.ctx.cwd,
      });
    } catch (err) {
      throw new OperatorActionError(
        err instanceof Error ? err.message : String(err),
        "permission_denied",
      );
    }
  } else if (spec.name !== "status") {
    if (isManagedWorktreeCwd(args.ctx.cwd)) {
      throw new OperatorActionError(
        "Permission denied: Spec Harness operator inspection commands cannot run from inside a managed slice worktree.",
        "permission_denied",
      );
    }
    if (!args.ctx.allowNoThread && !args.ctx.threadId?.trim()) {
      throw new OperatorActionError(
        "Permission denied: caller threadId is required for Spec Harness operator tools.",
        "permission_denied",
      );
    }
    const priv = await inspectCallerThreadPrivilege(
      args.ctx.bb,
      args.ctx.runtime,
      args.ctx.threadId,
    );
    if (priv.restricted) {
      throw new OperatorActionError(
        priv.reason ??
          "Permission denied: restricted threads may only inspect their own bound run via `status`.",
        "permission_denied",
      );
    }
  }

  const parsed = spec.schema.safeParse(rawParams);
  if (!parsed.success) {
    const structuredIssues: StructuredToolErrorIssue[] = parsed.error.issues
      .slice(0, 8)
      .map((i) => ({
        path: i.path.join(".") || "(root)",
        message: i.message,
      }));
    const issues = structuredIssues.map((i) => `${i.path}: ${i.message}`).join("; ");
    throw new OperatorActionError(
      `Invalid parameters for "${spec.name}": ${issues}`,
      "invalid_value",
      `Fix the listed params and retry, or call action="schema" with {"action":"${spec.name}"}. Example: ${JSON.stringify(spec.example)}`,
      structuredIssues,
    );
  }

  try {
    return await spec.run(parsed.data, args.ctx);
  } catch (err) {
    if (err instanceof OperatorActionError) throw err;
    const classified = classifyStructuredToolError(err, { action: spec.name });
    const code = classified.code === "tool_failed" ? "command_failed" : classified.code;
    throw new OperatorActionError(
      classified.message,
      code,
      classified.recoveryHint,
      classified.issues,
    );
  }
}

export function getOperatorActionNames(): string[] {
  return OPERATOR_ACTIONS.map((a) => a.name);
}

export const OPERATOR_CALL_ACTION_NAMES: readonly [string, ...string[]] = [
  "help",
  "schema",
  ...OPERATOR_ACTIONS.map((a) => a.name),
];
