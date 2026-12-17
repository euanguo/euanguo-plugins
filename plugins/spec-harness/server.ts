import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { specHarnessRpcContract } from "./lib/contract.ts";
import {
  DEFAULT_ANTI_GOODHART_CONFIG,
  type ReviewLens,
  type RunStage,
  reviewLensSchema,
} from "./lib/schemas.ts";
import {
  SPEC_HARNESS_MIGRATIONS,
  createSpecHarnessStore,
} from "./server/db.ts";
import { resolveWaveModelStage } from "./server/ephemeral-workflow.ts";
import { listBlockingFindings } from "./server/findings.ts";
import { registerSpecHarnessMentionProvider } from "./server/mention-provider.ts";
import { resolveEffectiveStageSkills } from "./server/model-router.ts";
import { buildManagedThreadInstructions } from "./server/prompts.ts";
import { createSpecHarnessRuntime } from "./server/runtime.ts";
import { getBuiltInStagePlaybook } from "./server/stage-playbooks.ts";
import { stageToModelStage } from "./server/state-machine.ts";
import {
  OPERATOR_TOOL_NAMES,
  registerSpecHarnessToolsAndCli,
} from "./server/tools-and-cli.ts";

function toolsForStage(stage: RunStage): string[] {
  switch (stage) {
    case "spec_review":
      return [
        "spec_harness_status",
        "spec_harness_submit_review",
        "spec_harness_ask_clarification",
      ];
    case "preflight":
      return [
        "spec_harness_status",
        "spec_harness_record_preflight",
        "spec_harness_ask_clarification",
      ];
    case "plan":
      return [
        "spec_harness_status",
        "spec_harness_submit_plan",
        "spec_harness_ask_clarification",
      ];
    case "review":
      return ["spec_harness_status", "spec_harness_submit_review"];
    case "waves":
    case "simplify":
      return [
        "spec_harness_status",
        "spec_harness_submit_wave",
        "spec_harness_propose_amendment",
      ];
    case "remediation":
      return [
        "spec_harness_status",
        "spec_harness_submit_wave",
        "spec_harness_propose_amendment",
        "spec_harness_dispute_finding",
      ];
    default:
      return ["spec_harness_status"];
  }
}

export default function register(bb: BbPluginApi): void {
  const db = bb.storage.database();
  bb.storage.migrate(db, [...SPEC_HARNESS_MIGRATIONS]);

  const store = createSpecHarnessStore(db);
  const runtime = createSpecHarnessRuntime({
    bb,
    store,
    startupReconcileDelayMs: 3_000,
  });

  registerSpecHarnessToolsAndCli(bb, runtime);
  registerSpecHarnessMentionProvider(bb, runtime);

  // Bounded set tracking threads spawned beneath managed execution threads so grandchildren
  // are synchronously locked down to read-only status inside bb.agents.configure as well.
  const managedDescendantThreads = new Set<string>();
  const MAX_TRACKED_DESCENDANTS = 2_000;
  const markManagedDescendant = (threadId: string) => {
    if (managedDescendantThreads.has(threadId)) managedDescendantThreads.delete(threadId);
    managedDescendantThreads.add(threadId);
    while (managedDescendantThreads.size > MAX_TRACKED_DESCENDANTS) {
      const oldest = managedDescendantThreads.values().next().value;
      if (oldest !== undefined) managedDescendantThreads.delete(oldest);
      else break;
    }
  };
  const isManagedOrDescendant = (id: string | null | undefined): boolean => {
    if (!id) return false;
    return (
      managedDescendantThreads.has(id) ||
      store.isManagedThread(id) ||
      Boolean(store.findRunByCurrentActiveThread(id)) ||
      Boolean(store.findRunningWaveByThread(id)) ||
      Boolean(store.findRunningScopeJudgeWaveByThread(id))
    );
  };

  // Contextual agent injection with strict privilege separation:
  // - Side-chat forks (ctx.origin.kind === "fork") always get read-only status only.
  // - Active managed execution threads get ONLY their stage-scoped submission tools.
  // - Historical non-active managed threads AND any threads spawned beneath managed threads
  //   (parentThreadId / sourceThreadId descendants) get read-only status only.
  // - Regular user chat threads get Operator Control Tools so users can start & control runs
  //   directly in conversation via @Spec Harness, #, /spec-harness, or plain natural language.
  bb.agents.configure((ctx) => {
    if (ctx.origin.kind === "fork") {
      return {
        tools: ["spec_harness_status"],
        skills: [],
      };
    }

    const metaManaged = ctx.pluginMetadata.managed === true;
    const metaRunId =
      typeof ctx.pluginMetadata.runId === "string"
        ? ctx.pluginMetadata.runId
        : null;
    const metaStage =
      typeof ctx.pluginMetadata.stage === "string"
        ? (ctx.pluginMetadata.stage as RunStage)
        : null;
    const metaNonce =
      typeof ctx.pluginMetadata.spawnNonce === "string"
        ? ctx.pluginMetadata.spawnNonce
        : null;
    const metaWaveId =
      typeof ctx.pluginMetadata.waveId === "string"
        ? ctx.pluginMetadata.waveId
        : null;
    const metaRole =
      typeof ctx.pluginMetadata.role === "string"
        ? ctx.pluginMetadata.role
        : null;

    const activeRun = store.findRunByCurrentActiveThread(ctx.thread.id);
    const metaRun =
      !activeRun &&
      metaManaged &&
      metaRunId &&
      metaStage &&
      metaNonce &&
      runtime.verifyPendingSpawnNonce(metaNonce, metaRunId, metaStage, metaWaveId)
        ? store.getRun(metaRunId)
        : null;

    const run = activeRun ?? metaRun;

    if (!run) {
      // Historical managed thread (persisted in sh_managed_threads even after deleteRun,
      // or pre-upgrade thread still carrying pluginMetadata.managed === true)
      // OR any child/descendant spawned under a managed thread: persist tombstone & lock read-only.
      if (
        metaManaged ||
        isManagedOrDescendant(ctx.thread.id) ||
        isManagedOrDescendant(ctx.thread.parentThreadId) ||
        isManagedOrDescendant(ctx.thread.sourceThreadId)
      ) {
        markManagedDescendant(ctx.thread.id);
        store.recordManagedThreadTombstone(
          ctx.thread.id,
          metaRunId,
          metaManaged ? "legacy_managed" : "descendant",
        );
        return {
          tools: ["spec_harness_status"],
          skills: [],
        };
      }
      // Regular user chat thread (Scheme A): expose ONLY the single non-alwaysListed
      // universal tool (`spec_harness_call`) + `spec-harness` skill (CLI-first workflow).
      return {
        tools: [...OPERATOR_TOOL_NAMES],
        skills: ["spec-harness"],
      };
    }

    const waves = store.listWaves(run.id);
    const scopeJudgeWave = store.findRunningScopeJudgeWaveByThread(ctx.thread.id);
    const isScopeJudge =
      Boolean(scopeJudgeWave) ||
      (Boolean(metaRun) && metaRole === "scope_judge" && run.stage === "waves");
    const threadWave = scopeJudgeWave ?? store.findRunningWaveByThread(ctx.thread.id);
    const metaWave =
      !threadWave && metaRun && metaWaveId
        ? (waves.find((w) => w.id === metaWaveId) ?? null)
        : null;
    const activeWave = threadWave ?? metaWave ?? waves[run.currentWaveIndex] ?? waves[0] ?? null;
    const openBlockingCount = listBlockingFindings(store.listFindings(run.id)).length;
    const pendingAmendmentsCount = store
      .listAmendments(run.id)
      .filter((a) => a.status === "pending").length;
    const pendingClarificationsCount = store
      .listClarifications(run.id)
      .filter((c) => c.status === "pending").length;
    const modelStage = isScopeJudge
      ? "diff_review"
      : run.stage === "waves"
        ? resolveWaveModelStage(activeWave)
        : stageToModelStage(run.stage);
    const settings = store.getSettings();
    const project = store.getProject(run.projectKey);
    const effectiveSkills = resolveEffectiveStageSkills(settings.stageSkills, project);
    const mountedSkillNames = modelStage
      ? (effectiveSkills[modelStage] ?? []).length > 0
        ? (effectiveSkills[modelStage] ?? [])
        : modelStage === "worker_strong"
          ? (effectiveSkills.worker ?? [])
          : []
      : [];
    const effectiveAntiGoodhart =
      project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
    const scopeEnforcementMode = effectiveAntiGoodhart.scopeEnforcementMode ?? "flexible";
    const parsedMetaLens =
      typeof ctx.pluginMetadata.reviewLens === "string"
        ? reviewLensSchema.safeParse(ctx.pluginMetadata.reviewLens)
        : null;
    let reviewLens: ReviewLens | undefined =
      run.stage === "review"
        ? store
            .listReviewVotes(run.id)
            .find((vote) => vote.threadId === ctx.thread.id)?.lens
        : undefined;
    if (!reviewLens && parsedMetaLens?.success) {
      reviewLens = parsedMetaLens.data;
    }
    const builtInPlaybook = getBuiltInStagePlaybook(
      isScopeJudge ? "review" : run.stage,
      settings.enableBuiltInStagePlaybooks,
      reviewLens ? { reviewLens } : undefined,
    );

    // NOTE: bb.agents.configure({ skills }) ONLY accepts this plugin's own manifest skills;
    // external stage skills are injected via dynamic prompt/instructions, and built-in stage
    // playbooks ride strictly on managed thread instructions so user `/` menus stay clean.
    return {
      tools: isScopeJudge
        ? ["spec_harness_status", "spec_harness_submit_review"]
        : toolsForStage(run.stage),
      skills: [],
      instructions: buildManagedThreadInstructions({
        run,
        wave: activeWave,
        openBlockingCount,
        pendingAmendmentsCount,
        pendingClarificationsCount,
        mountedSkillNames,
        builtInPlaybook,
        scopeEnforcementMode,
        ...(isScopeJudge ? { role: "scope_judge" as const } : {}),
      }),
    };
  });

  // Observe BB thread lifecycle events for deterministic failover & idle progression.
  bb.events.on("turn.failed", (event) => {
    void runtime
      .handleTurnFailed({
        sourceEvent: "turn.failed",
        threadId: event.threadId,
        requestId: event.requestId,
        attemptNumber: event.attemptNumber,
        inputAccepted: event.inputAccepted,
        errorCategory: event.errorInfo?.category ?? null,
        httpStatusCode: event.errorInfo?.httpStatusCode ?? null,
        errorMessage: event.errorInfo?.providerCode ?? event.errorInfo?.category ?? null,
        rateLimitResetAtMs: runtime.extractRateLimitResetMs(event.rateLimits),
      })
      .catch(() => {});
  });

  bb.events.on("thread.failed", (event) => {
    void runtime
      .handleTurnFailed({
        sourceEvent: "thread.failed",
        threadId: event.thread.id,
        attemptNumber: 1,
        inputAccepted: true,
        errorCategory: "unknown",
        errorMessage: event.error,
      })
      .catch(() => {});
  });

  bb.events.on("thread.idle", (event) => {
    void runtime
      .handleThreadIdle({
        threadId: event.thread.id,
        lastAssistantText: event.lastAssistantText,
        threadUpdatedAt:
          typeof event.thread.updatedAt === "number" ? event.thread.updatedAt : null,
      })
      .catch(() => {});
  });

  // Register App <-> Server RPC endpoints.
  bb.rpc.register(specHarnessRpcContract, {
    async getDashboard() {
      return runtime.getDashboard();
    },
    async getRunDetail(input) {
      return runtime.getRunDetail(input.runId);
    },
    async getThreadSnapshot(input) {
      return runtime.getThreadSnapshot(input);
    },
    async listProjectChanges(input) {
      return runtime.listProjectChanges(input);
    },
    async createOpenSpecChange(input) {
      return runtime.createOpenSpecChange(input);
    },
    async readOpenSpecChange(input) {
      return runtime.readOpenSpecChange(input);
    },
    async updateOpenSpecFile(input) {
      return runtime.updateOpenSpecFile(input);
    },
    async validateOpenSpecChange(input) {
      return runtime.validateOpenSpecChange(input);
    },
    async archiveOpenSpecChange(input) {
      return runtime.archiveOpenSpecChange(input);
    },
    async listProviderCatalog(input) {
      return runtime.listProviderCatalog(input.hostId);
    },
    async startRun(input) {
      return runtime.startRun(input);
    },
    async advanceRun(input) {
      return runtime.advanceRun(input.runId, input.forceDispatch ?? true);
    },
    async pauseRun(input) {
      return runtime.pauseRun(input.runId, input.reason);
    },
    async resumeRun(input) {
      return runtime.resumeRun(input.runId, input.resetPremiseStrikes ?? true);
    },
    async rollbackWave(input) {
      return runtime.rollbackWave(input);
    },
    async approveAmendment(input) {
      return runtime.decideAmendment({
        runId: input.runId,
        amendmentId: input.amendmentId,
        status: "approved",
        note: input.note,
        applyScopeAdditions: input.applyScopeAdditions,
        targetWaveKey: input.targetWaveKey,
      });
    },
    async rejectAmendment(input) {
      return runtime.decideAmendment({
        runId: input.runId,
        amendmentId: input.amendmentId,
        status: "rejected",
        note: input.note,
      });
    },
    async approvePlan(input) {
      return runtime.approvePlan({
        ...input,
        callerSource: "human_ui",
      });
    },
    async updatePlanDraft(input) {
      return runtime.updatePlanDraft({
        ...input,
        callerSource: "human_ui",
      });
    },
    async rejectPlan(input) {
      return runtime.rejectPlan(input);
    },
    async answerClarification(input) {
      return runtime.answerClarification(input);
    },
    async dismissClarification(input) {
      return runtime.dismissClarification(input);
    },
    async addSettledDecision(input) {
      return runtime.addSettledDecision(input);
    },
    async listAvailableSkills(input) {
      return { skills: await runtime.listAvailableSkills(input) };
    },
    async waiveFinding(input) {
      return runtime.waiveFinding({
        ...input,
        callerSource: "human_ui",
      });
    },
    async upholdFinding(input) {
      return runtime.upholdFinding({
        ...input,
        callerSource: "human_ui",
      });
    },
    async approveP0Waiver(input) {
      return runtime.approveP0Waiver({
        ...input,
        callerSource: "human_ui",
      });
    },
    async rejectP0Waiver(input) {
      return runtime.rejectP0Waiver({
        ...input,
        callerSource: "human_ui",
      });
    },
    async reopenFinding(input) {
      return runtime.reopenFinding(input);
    },
    async addParentReviewFocus(input) {
      return runtime.addParentReviewFocus({
        ...input,
        callerSource: "human_ui",
      });
    },
    async approveParentMilestone(input) {
      return runtime.approveParentMilestone({
        ...input,
        callerSource: "human_ui",
      });
    },
    async approveParentDelivery(input) {
      return runtime.approveParentDelivery({
        ...input,
        callerSource: "human_ui",
      });
    },
    async requestParentRemediation(input) {
      return runtime.requestParentRemediation({
        ...input,
        callerSource: "human_ui",
      });
    },
    async runGatesNow(input) {
      return runtime.runGatesNow(input);
    },
    async updateSettings(input) {
      return { settings: runtime.updateSettings(input.settings) };
    },
    async updateProjectConfig(input) {
      return { project: runtime.updateProjectConfig(input) };
    },
    async reorderModelCascade(input) {
      return runtime.reorderModelCascade(input);
    },
    async upsertModelCandidate(input) {
      return runtime.upsertModelCandidate(input);
    },
    async toggleModelCandidate(input) {
      return runtime.toggleModelCandidate(input);
    },
    async removeModelCandidate(input) {
      return runtime.removeModelCandidate(input);
    },
    async resetModelCooldown(input) {
      return { cleared: runtime.resetModelCooldown(input.key) };
    },
    async saveHoldout(input) {
      return { slot: await runtime.saveHoldout(input) };
    },
    async deleteHoldout(input) {
      return { ok: await runtime.deleteHoldout(input) };
    },
    async deleteRun(input) {
      return { ok: await runtime.deleteRun(input.runId) };
    },
    async switchNextModel(input) {
      return runtime.switchNextModel(input);
    },
    async copyModelCascade(input) {
      return runtime.copyModelCascade(input);
    },
    async resetProjectCascadeOverride(input) {
      return runtime.resetProjectCascadeOverride(input);
    },
    async seedRecommendedCascades(input) {
      return runtime.seedRecommendedCascades(input);
    },
    async getProjectWorkspaceInfo(input) {
      return runtime.getProjectWorkspaceInfo(input);
    },
    async getRunWorkspacePreview(input) {
      return runtime.getRunWorkspacePreview(input.runId);
    },
    async probeWaveLiveness(input) {
      return runtime.probeWaveLiveness(input.runId);
    },
    async cleanupWaveWorktree(input) {
      return runtime.cleanupWaveWorktree(input);
    },
    async retryFailedWave(input) {
      return runtime.retryFailedWave(input);
    },
    async replanWaveSlice(input) {
      return runtime.replanWaveSlice(input);
    },
    async expandWaveScope(input) {
      return runtime.expandWaveScope(input);
    },
    async updateRunOptions(input) {
      return runtime.updateRunOptions({
        ...input,
        callerSource: "human_ui",
      });
    },
  });

  bb.onDispose(() => {
    runtime.dispose();
  });
}
