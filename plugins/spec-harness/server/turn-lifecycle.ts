import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  type EfficiencyConfig,
  type FailoverPolicy,
  type GlobalSettings,
  type ModelCandidate,
  type ModelStage,
  type OutOfScopeJustification,
  type PermissionMode,
  type PreflightReport,
  type ProjectConfig,
  type ProviderCatalogEntry,
  type RunOptionsOverride,
  type RunRecord,
  type StageModelCascades,
  resolveEffectiveEfficiency,
} from "../lib/schemas.ts";
import type { SpecHarnessStore } from "./db.ts";
import { resolveWaveModelStage } from "./ephemeral-workflow.ts";
import {
  type TurnFailureSignal,
  buildHandoffCapsule,
  classifyTurnFailure,
  planFailover,
} from "./failover.ts";
import {
  type StructuredReviewVerdict,
  parseReviewVerdictText,
} from "./findings.ts";
import type { SpecHarnessHostClient } from "./host-stage-executor.ts";
import {
  inferVendorFamily,
  makeModelHealthKey,
  makeModelSignature,
  resolveEffectiveCascades,
  selectModelCandidate,
} from "./model-router.ts";
import {
  type MountedSkillDirective,
  buildDiffReviewPrompt,
  collectDiffGuardAuditSignals,
} from "./prompts.ts";
import type { TransitionEvent } from "./state-machine.ts";
import {
  type StructuredPlanSubmission,
  parsePlanSubmissionText,
  stepDownConcurrencyOn429,
} from "./wave-dag.ts";

export function extractRateLimitResetMs(rateLimits: unknown): number | null {
  if (!rateLimits || typeof rateLimits !== "object") return null;
  const obj = rateLimits as Record<string, unknown>;
  const windows = Array.isArray(obj.windows) ? obj.windows : [];
  let latest: number | null = null;
  for (const win of windows) {
    if (!win || typeof win !== "object") continue;
    const resetAt = (win as Record<string, unknown>).resetsAt;
    if (typeof resetAt === "number" && Number.isFinite(resetAt)) {
      const ms = resetAt < 10_000_000_000 ? resetAt * 1000 : resetAt;
      if (latest === null || ms > latest) latest = ms;
    } else if (typeof resetAt === "string") {
      const parsed = Date.parse(resetAt);
      if (Number.isFinite(parsed) && (latest === null || parsed > latest)) {
        latest = parsed;
      }
    }
  }
  return latest;
}

export interface TurnLifecycleDeps {
  readonly bb: BbPluginApi;
  readonly hostClient: SpecHarnessHostClient;
  readonly store: SpecHarnessStore;
  readonly withRunLock: <T>(runId: string, fn: () => Promise<T>) => Promise<T>;
  readonly publishRunUpdate: (runId: string, reason: string) => void;
  readonly fetchLiveCatalog: (hostId: string) => Promise<{
    readonly ok: boolean;
    readonly providers: ProviderCatalogEntry[];
    readonly error: string | null;
  }>;
  readonly restoreInPlaceWaveFilesLocked: (
    run: RunRecord,
    wave: import("../lib/schemas.ts").WaveRecord,
    contextLabel: string,
  ) => Promise<{ readonly ok: boolean; readonly skipped?: boolean; readonly error: string | null }>;
  readonly sendSameProviderSwitch: (params: {
    readonly threadId: string;
    readonly candidate: ModelCandidate;
    readonly permissionMode: PermissionMode | undefined;
    readonly compactFirst: boolean;
    readonly prompt: string;
  }) => Promise<void>;
  readonly spawnStageThread: (params: {
    readonly run: RunRecord;
    readonly candidate: ModelCandidate;
    readonly permissionMode: PermissionMode | undefined;
    readonly prompt: string;
    readonly title: string;
    readonly worktreePath?: string | null;
    readonly waveId?: string | null;
    readonly reviewRound?: number | null;
    readonly role?: "scope_judge";
  }) => Promise<string>;
  readonly resolveMountedSkillsForStage: (
    run: RunRecord,
    modelStage: ModelStage,
    settings: GlobalSettings,
    project: ProjectConfig | null,
  ) => Promise<MountedSkillDirective[]>;
  readonly resolveEffectiveFailover: (
    globalFailover: FailoverPolicy,
    project: ProjectConfig | null | undefined,
    override: RunOptionsOverride | null | undefined,
  ) => FailoverPolicy;
  readonly resolveCandidateLookupPool: (
    cascades: StageModelCascades,
    stage: ModelStage,
  ) => readonly ModelCandidate[];
  readonly selectReviewDiffRenderMode: (
    eff: EfficiencyConfig,
    diff: { readonly unifiedDiff: string; readonly truncated: boolean },
  ) => "inline" | "indexed";
  readonly stageToModelStage: (stage: RunRecord["stage"]) => ModelStage | null;
  readonly hasPendingFindingApproval: (runId: string) => boolean;
  readonly finalizeScopeJudgeLocked: (params: {
    readonly runId: string;
    readonly waveId: string;
    readonly verdict: StructuredReviewVerdict | null;
    readonly parseError?: string | null;
  }) => Promise<void>;
  readonly finalizeReviewPanelLocked: (runId: string) => Promise<void>;
  readonly submitReview: (input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly verdict: StructuredReviewVerdict;
  }) => Promise<unknown>;
  readonly submitPlan: (input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly plan: StructuredPlanSubmission;
  }) => Promise<unknown>;
  readonly submitWave: (input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly summary: string;
    readonly outOfScopeJustifications?: readonly OutOfScopeJustification[];
  }) => Promise<unknown>;
  readonly recordPreflight: (input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly report: Omit<PreflightReport, "recordedAt">;
  }) => Promise<unknown>;
  readonly applyTransitionLocked: (
    runId: string,
    event: TransitionEvent,
    options?: { readonly autoDrive?: boolean },
  ) => Promise<RunRecord>;
}

export function createTurnLifecycle(deps: TurnLifecycleDeps) {
  const {
    bb,
    hostClient,
    store,
    withRunLock,
    publishRunUpdate,
    fetchLiveCatalog,
    restoreInPlaceWaveFilesLocked,
    sendSameProviderSwitch,
    spawnStageThread,
    resolveMountedSkillsForStage,
    resolveEffectiveFailover,
    resolveCandidateLookupPool,
    selectReviewDiffRenderMode,
    stageToModelStage,
    hasPendingFindingApproval,
    finalizeScopeJudgeLocked,
    finalizeReviewPanelLocked,
    submitReview,
    submitPlan,
    submitWave,
    recordPreflight,
    applyTransitionLocked,
  } = deps;

  // Deduplicate rapid turn.failed + thread.failed pairs emitted for the exact same failure.
  const recentFailureHandledAt = new Map<
    string,
    { readonly at: number; readonly requestId: string | null }
  >();

  function syncActiveReviewVoteOnSwitch(params: {
    readonly run: RunRecord;
    readonly previousThreadId: string | null;
    readonly nextThreadId: string;
    readonly nextCandidate: ModelCandidate;
  }): void {
    if (params.run.stage !== "review" || !params.previousThreadId) return;
    const vote = store.findRunningReviewVoteByThread(params.previousThreadId);
    if (!vote || vote.runId !== params.run.id) return;
    store.upsertReviewVote({
      ...vote,
      threadId: params.nextThreadId,
      candidateId: params.nextCandidate.id,
      providerId: params.nextCandidate.providerId,
      model: params.nextCandidate.model,
      vendorFamily: inferVendorFamily(
        params.nextCandidate.providerId,
        params.nextCandidate.model,
      ),
      status: "running",
      reusedFromThreadId: null,
      reuseCount: 0,
      incrementalDelta: false,
      preSendUpdatedAt: null,
      priorOutputHash: null,
      error: null,
    });
  }

  async function handleTurnFailed(
    signal: TurnFailureSignal & { readonly sourceEvent?: "turn.failed" | "thread.failed" },
  ): Promise<void> {
    const runningVote = store.findRunningReviewVoteByThread(signal.threadId);
    const runningWave = store.findRunningWaveByThread(signal.threadId);
    const runningScopeJudgeWave = store.findRunningScopeJudgeWaveByThread(signal.threadId);
    const existingRun =
      store.findRunByCurrentActiveThread(signal.threadId) ??
      (runningVote ? store.getRun(runningVote.runId) : null) ??
      (runningWave ? store.getRun(runningWave.runId) : null) ??
      (runningScopeJudgeWave ? store.getRun(runningScopeJudgeWave.runId) : null);
    if (!existingRun) return;
    if (runningScopeJudgeWave && existingRun.stage === "waves") {
      await withRunLock(existingRun.id, async () => {
        const latestJudgeWave = store.findRunningScopeJudgeWaveByThread(signal.threadId);
        if (!latestJudgeWave || latestJudgeWave.runId !== existingRun.id) return;
        await finalizeScopeJudgeLocked({
          runId: existingRun.id,
          waveId: latestJudgeWave.id,
          verdict: null,
          parseError: `Scope Judge thread failed (${signal.errorMessage ?? signal.errorCategory ?? "provider error"}).`,
        });
      });
      return;
    }
    const isParallelReviewSlot =
      Boolean(runningVote) &&
      existingRun.stage === "review" &&
      store.listReviewVotesForRound(existingRun.id, existingRun.reviewRound + 1).length > 1;
    const isParallelWaveThread =
      Boolean(runningWave) && existingRun.stage === "waves";
    if (
      existingRun.activeThreadId !== signal.threadId &&
      !isParallelReviewSlot &&
      !isParallelWaveThread
    ) {
      return;
    }

    await withRunLock(existingRun.id, async () => {
      const initialRun = store.getRun(existingRun.id);
      if (!initialRun) return;
      let run: RunRecord = initialRun;
      const activeVote = store.findRunningReviewVoteByThread(signal.threadId);
      const roundVotes =
        run.stage === "review"
          ? store.listReviewVotesForRound(run.id, run.reviewRound + 1)
          : [];
      const isParallelSlot = Boolean(activeVote) && roundVotes.length > 1;
      const activeWave =
        run.stage === "waves" ? store.findRunningWaveByThread(signal.threadId) : null;
      const isParallelSlice = Boolean(
        activeWave && (activeWave.worktreePath || activeWave.isolationMode === "in_place"),
      );
      if (
        run.activeThreadId !== signal.threadId &&
        !isParallelSlot &&
        !activeWave
      ) {
        return;
      }
      if (
        run.status === "paused" ||
        run.status === "completed" ||
        run.status === "waiting_approval" ||
        hasPendingFindingApproval(run.id)
      ) {
        return;
      }

      const now = Date.now();
      const prevHandled = recentFailureHandledAt.get(signal.threadId);
      if (prevHandled) {
        if (signal.requestId && prevHandled.requestId === signal.requestId) {
          return;
        }
        // BB emits thread.failed immediately after turn.failed for the same error.
        // Avoid double-failing or cooling down a freshly switched same-provider model.
        if (signal.sourceEvent === "thread.failed" && now - prevHandled.at < 4_000) {
          return;
        }
      }
      recentFailureHandledAt.set(signal.threadId, {
        at: now,
        requestId: signal.requestId ?? null,
      });

      // Dynamic 429 concurrency backoff during waves stage: 4 -> 2 -> 1
      if (
        run.stage === "waves" &&
        classifyTurnFailure(signal) === "rate_limit" &&
        run.effectiveConcurrency > 1
      ) {
        const prevConcurrency = run.effectiveConcurrency;
        const nextConcurrency = stepDownConcurrencyOn429(prevConcurrency);
        if (nextConcurrency !== prevConcurrency) {
          run = {
            ...run,
            effectiveConcurrency: nextConcurrency,
            updatedAt: now,
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "concurrency.backoff",
            stage: "waves",
            message: `429 rate-limit detected on thread ${signal.threadId}; stepped down effective wave concurrency ${prevConcurrency} -> ${nextConcurrency}.`,
            payload: {
              threadId: signal.threadId,
              previousConcurrency: prevConcurrency,
              effectiveConcurrency: nextConcurrency,
            },
          });
        }
      }

      // Parallel slice failover (both worktree and in_place): isolate failure from healthy siblings.
      if (isParallelSlice && activeWave) {
        const sliceWorktreePath = activeWave.worktreePath ?? null;
        const sliceCwd = sliceWorktreePath ?? run.environmentPath;
        const waveKey = activeWave.waveKey || `w${activeWave.seq}`;
        const settings = store.getSettings();
        const project = store.getProject(run.projectKey);
        const effFailover = resolveEffectiveFailover(
          settings.failover,
          project,
          run.optionsOverride,
        );
        const cascades = resolveEffectiveCascades(settings.cascades, project);
        const sliceStage = resolveWaveModelStage(activeWave);
        const workerPool = resolveCandidateLookupPool(cascades, sliceStage);
        const currentCandidate =
          workerPool.find((c) => c.id === activeWave.activeCandidateId) ??
          workerPool.find(
            (c) =>
              c.providerId === activeWave.activeProviderId &&
              c.model === activeWave.activeModel,
          ) ??
          null;

        const catalogResult = await fetchLiveCatalog(run.hostId);
        if (!catalogResult.ok) {
          store.appendEvent({
            runId: run.id,
            kind: "catalog.unavailable",
            stage: "waves",
            message: `[Slice ${waveKey}] Live provider catalog unavailable during failover (${catalogResult.error ?? "unknown error"}).`,
            payload: { waveId: activeWave.id, reason: "catalog_unavailable" },
          });
        }

        const attempted = new Set<string>(activeWave.attemptedCandidateIds ?? []);
        if (activeWave.activeCandidateId) attempted.add(activeWave.activeCandidateId);
        const alreadyCompactedThread = (run.compactedThreadIds ?? []).includes(signal.threadId);
        const sliceRunView: RunRecord = {
          ...run,
          activeThreadId: signal.threadId,
          activeModelStage: sliceStage,
          activeCandidateId: activeWave.activeCandidateId ?? run.activeCandidateId,
          activeProviderId: activeWave.activeProviderId ?? run.activeProviderId,
          activeModel: activeWave.activeModel ?? run.activeModel,
        };
        const slicePlan = planFailover({
          run: sliceRunView,
          stage: sliceStage,
          currentCandidate,
          signal,
          cascades,
          healthRecords: store.listModelHealth(),
          catalog: catalogResult.providers,
          catalogUnavailable: !catalogResult.ok,
          policy: effFailover,
          attemptedCandidateIds: attempted,
          alreadyCompactedThread,
          now,
        });

        if ("cooldownCandidate" in slicePlan && slicePlan.cooldownCandidate) {
          store.upsertModelHealth(slicePlan.cooldownCandidate);
        }

        const markSliceExhausted = async (reason: string): Promise<void> => {
          const ts = Date.now();
          const isInPlaceSlice = !sliceWorktreePath;
          let restoreRes: {
            readonly ok: boolean;
            readonly skipped?: boolean;
            readonly error: string | null;
          } = { ok: true, skipped: true, error: null };
          if (isInPlaceSlice) {
            restoreRes = await restoreInPlaceWaveFilesLocked(
              run,
              activeWave,
              `in-place slice ${waveKey} failover exhaustion`,
            );
          }
          store.upsertWave({
            ...activeWave,
            status: "failed",
            stalledAt: null,
            updatedAt: ts,
          });
          const recoveryDetail = !isInPlaceSlice
            ? `Worktree preserved at ${sliceWorktreePath}.`
            : restoreRes.ok
              ? restoreRes.skipped
                ? "No scoped in-place files required restoration."
                : "Scoped edits inside allowedScope restored cleanly."
              : `WARNING: scoped restore FAILED (${restoreRes.error ?? "unknown error"}); clean shared workspace manually before retrying.`;
          store.appendEvent({
            runId: run.id,
            kind: "wave.slice_failed",
            stage: "waves",
            message: `Slice ${waveKey} failover halted (${reason}). ${recoveryDetail}`,
            payload: {
              waveId: activeWave.id,
              waveKey,
              worktreePath: sliceWorktreePath,
              isolationMode: activeWave.isolationMode ?? (isInPlaceSlice ? "in_place" : "worktree"),
              scopeRestored: restoreRes.ok,
              restoreError: restoreRes.error,
            },
          });
          const remainingRunning = store
            .listWaves(run.id)
            .filter((w) => w.status === "running");
          if (remainingRunning.length > 0) {
            const nextPrimary = remainingRunning[0];
            if (nextPrimary && run.activeThreadId === signal.threadId) {
              run = {
                ...run,
                activeThreadId: nextPrimary.threadId ?? run.activeThreadId,
                activeCandidateId: nextPrimary.activeCandidateId ?? run.activeCandidateId,
                activeProviderId: nextPrimary.activeProviderId ?? run.activeProviderId,
                activeModel: nextPrimary.activeModel ?? run.activeModel,
                updatedAt: ts,
              };
              store.updateRun(run);
            }
          } else {
            run = {
              ...run,
              status: "blocked",
              activeThreadId: null,
              blockedReason: `Slice ${waveKey} failed (${reason}). ${recoveryDetail}`,
              updatedAt: ts,
            };
            store.updateRun(run);
          }
          publishRunUpdate(run.id, "wave.slice_failed");
        };

        try {
          if (slicePlan.action === "retry_in_place") {
            store.appendEvent({
              runId: run.id,
              kind: "failover.retry",
              stage: "waves",
              message: `[Slice ${waveKey}] ${slicePlan.reason}`,
            });
            await bb.sdk.threads.retry({
              threadId: slicePlan.threadId,
              ...(slicePlan.turnRequestId ? { turnRequestId: slicePlan.turnRequestId } : {}),
              sendAt: now + slicePlan.delayMs,
            });
            publishRunUpdate(run.id, "failover.retry");
            return;
          }

          if (slicePlan.action === "compact_and_retry_same_thread") {
            const nextCompacted = Array.from(
              new Set([...(run.compactedThreadIds ?? []), slicePlan.threadId]),
            );
            run = { ...run, compactedThreadIds: nextCompacted, updatedAt: Date.now() };
            store.updateRun(run);
            store.appendEvent({
              runId: run.id,
              kind: "failover.compact",
              stage: "waves",
              message: `[Slice ${waveKey}] ${slicePlan.reason}`,
            });
            await sendSameProviderSwitch({
              threadId: slicePlan.threadId,
              candidate: slicePlan.candidate,
              permissionMode: slicePlan.resolvedPermissionMode,
              compactFirst: true,
              prompt:
                "Context window was compacted automatically by Spec Harness. Continue working in your slice worktree and call spec_harness_submit_wave when finished.",
            });
            publishRunUpdate(run.id, "failover.compact");
            return;
          }

          if (slicePlan.action === "switch_same_provider_same_thread") {
            attempted.add(slicePlan.toCandidate.id);
            await sendSameProviderSwitch({
              threadId: slicePlan.threadId,
              candidate: slicePlan.toCandidate,
              permissionMode: slicePlan.resolvedPermissionMode,
              compactFirst: slicePlan.compactFirst,
              prompt: sliceWorktreePath
                ? `[Spec Harness — Slice ${waveKey} Same-Provider Model Fallback]\nPrevious model (${activeWave.activeModel ?? "unknown"}) encountered an error (${signal.errorMessage ?? signal.errorCategory ?? "failure"}). Continue seamlessly inside your isolated worktree (\`${sliceWorktreePath}\`) on \`${slicePlan.toCandidate.model}\` and call \`spec_harness_submit_wave\` when finished.`
                : `[Spec Harness — In-Place Slice ${waveKey} Same-Provider Model Fallback]\nPrevious model (${activeWave.activeModel ?? "unknown"}) encountered an error (${signal.errorMessage ?? signal.errorCategory ?? "failure"}). Continue seamlessly on \`${slicePlan.toCandidate.model}\` strictly inside your allowedScope (${activeWave.allowedScope.join(", ")}) without git write commands, and call \`spec_harness_submit_wave\` when finished.`,
            });
            const ts = Date.now();
            store.upsertWave({
              ...activeWave,
              activeCandidateId: slicePlan.toCandidate.id,
              activeProviderId: slicePlan.toCandidate.providerId,
              activeModel: slicePlan.toCandidate.model,
              attemptedCandidateIds: Array.from(attempted),
              lastActivityAt: ts,
              stalledAt: null,
              updatedAt: ts,
            });
            if (run.activeThreadId === signal.threadId) {
              run = {
                ...run,
                activeCandidateId: slicePlan.toCandidate.id,
                activeProviderId: slicePlan.toCandidate.providerId,
                activeModel: slicePlan.toCandidate.model,
                lastWorkerProviderId: slicePlan.toCandidate.providerId,
                lastWorkerModel: slicePlan.toCandidate.model,
                updatedAt: ts,
              };
              store.updateRun(run);
            }
            store.appendEvent({
              runId: run.id,
              kind: "failover.same_provider",
              stage: "waves",
              message: `[Slice ${waveKey}] ${slicePlan.reason}`,
              payload: {
                waveId: activeWave.id,
                waveKey,
                threadId: slicePlan.threadId,
                toModel: slicePlan.toCandidate.model,
              },
            });
            publishRunUpdate(run.id, "failover.same_provider");
            return;
          }

          if (slicePlan.action === "handoff_cross_provider_new_thread") {
            attempted.add(slicePlan.toCandidate.id);
            let transcriptDigest = "";
            try {
              const out = await bb.sdk.threads.output({ threadId: slicePlan.previousThreadId });
              transcriptDigest = typeof out.output === "string" ? out.output : "";
            } catch {
              transcriptDigest = "";
            }
            let gitStatusShort: string | null = null;
            let gitDiffStat: string | null = null;
            if (slicePlan.includeLiveGitSnapshot) {
              try {
                const diff = await hostClient.call(
                  "readDiff",
                  {
                    cwd: sliceCwd,
                    baseSha: activeWave.baseSha,
                    maxBytes: 16_000,
                  },
                  { hostId: run.hostId, timeoutMs: 30_000 },
                );
                gitStatusShort = diff.statusShort;
                gitDiffStat = diff.stat;
              } catch {
                gitStatusShort = null;
              }
            }
            const capsule = buildHandoffCapsule({
              run,
              wave: activeWave,
              previousThreadId: slicePlan.previousThreadId,
              previousProviderId: activeWave.activeProviderId,
              previousModel: activeWave.activeModel,
              failureReason: signal.errorMessage ?? signal.errorCategory ?? "provider failure",
              inputAccepted: signal.inputAccepted,
              transcriptDigest,
              gitStatusShort,
              gitDiffStat,
              maxTranscriptChars: settings.failover.handoffTranscriptMaxChars,
            });
            const newThreadId = await spawnStageThread({
              run,
              candidate: slicePlan.toCandidate,
              permissionMode: slicePlan.resolvedPermissionMode,
              prompt: capsule,
              title: `[SH:${run.changeId}] Slice ${waveKey} Handoff -> ${slicePlan.toCandidate.providerId}/${slicePlan.toCandidate.model}`,
              ...(sliceWorktreePath ? { worktreePath: sliceWorktreePath } : {}),
              waveId: activeWave.id,
            });
            run = store.getRun(run.id) ?? run;
            const ts = Date.now();
            store.upsertWave({
              ...activeWave,
              threadId: newThreadId,
              activeCandidateId: slicePlan.toCandidate.id,
              activeProviderId: slicePlan.toCandidate.providerId,
              activeModel: slicePlan.toCandidate.model,
              attemptedCandidateIds: Array.from(attempted),
              lastActivityAt: ts,
              stalledAt: null,
              updatedAt: ts,
            });
            if (run.activeThreadId === signal.threadId) {
              run = {
                ...run,
                activeThreadId: newThreadId,
                activeCandidateId: slicePlan.toCandidate.id,
                activeProviderId: slicePlan.toCandidate.providerId,
                activeModel: slicePlan.toCandidate.model,
                lastWorkerProviderId: slicePlan.toCandidate.providerId,
                lastWorkerModel: slicePlan.toCandidate.model,
                updatedAt: ts,
              };
              store.updateRun(run);
            }
            store.appendEvent({
              runId: run.id,
              kind: "failover.cross_provider",
              stage: "waves",
              message: `[Slice ${waveKey}] ${slicePlan.reason} (same worktree: ${sliceWorktreePath}, new thread: ${newThreadId})`,
              payload: {
                waveId: activeWave.id,
                waveKey,
                worktreePath: sliceWorktreePath,
                previousThreadId: slicePlan.previousThreadId,
                newThreadId,
              },
            });
            publishRunUpdate(run.id, "failover.cross_provider");
            return;
          }
        } catch (err) {
          await markSliceExhausted(err instanceof Error ? err.message : String(err));
          return;
        }

        await markSliceExhausted(slicePlan.reason);
        return;
      }

      // Parallel blind review slot failover: replace this slot independently or record GAP.
      if (isParallelSlot && activeVote) {
        const settings = store.getSettings();
        const project = store.getProject(run.projectKey);
        const cascades = resolveEffectiveCascades(settings.cascades, project);
        const healthKey = makeModelHealthKey(
          run.hostId,
          activeVote.providerId,
          activeVote.model,
        );
        const prevHealth = store.getModelHealth(healthKey);
        const cooldownMs = settings.failover.defaultCooldownMs;
        store.upsertModelHealth({
          key: healthKey,
          hostId: run.hostId,
          providerId: activeVote.providerId,
          model: activeVote.model,
          quotaPoolKey: prevHealth?.quotaPoolKey ?? null,
          consecutiveFailures: (prevHealth?.consecutiveFailures ?? 0) + 1,
          cooldownUntil: signal.rateLimitResetAtMs ?? now + cooldownMs,
          lastError: signal.errorMessage ?? signal.errorCategory ?? "review slot failure",
          updatedAt: now,
        });

        const catalogResult = await fetchLiveCatalog(run.hostId);
        if (!catalogResult.ok) {
          store.appendEvent({
            runId: run.id,
            kind: "catalog.unavailable",
            stage: "review",
            message: `Review slot #${activeVote.slotIndex + 1} failover blocked: provider catalog unavailable (${catalogResult.error ?? "unknown error"}).`,
            payload: { voteId: activeVote.id, reason: "catalog_unavailable" },
          });
        }

        const usedCandidateIds = new Set<string>([
          ...(run.attemptedCandidateIds ?? []),
          ...roundVotes.map((v) => v.vote.candidateId),
        ]);
        const lastWorkerSignature =
          run.lastWorkerProviderId && run.lastWorkerModel
            ? makeModelSignature(run.lastWorkerProviderId, run.lastWorkerModel)
            : null;

        const replacement = selectModelCandidate({
          stage: "diff_review",
          hostId: run.hostId,
          cascades,
          healthRecords: store.listModelHealth(),
          catalog: catalogResult.providers,
          catalogUnavailable: !catalogResult.ok,
          excludeCandidateIds: usedCandidateIds,
          lastWorkerSignature,
          heterogeneousReview: settings.failover.heterogeneousReview,
          now,
        });

        if (replacement.candidate) {
          try {
            const diff = await hostClient.call(
              "readDiff",
              {
                cwd: run.environmentPath,
                baseSha: run.baseSha,
                maxBytes: 120_000,
              },
              { hostId: run.hostId, timeoutMs: 30_000 },
            );
            const mountedSkills = await resolveMountedSkillsForStage(
              run,
              "diff_review",
              settings,
              project,
            );
            const effFailoverReview = resolveEffectiveEfficiency(
              settings.efficiency,
              project?.efficiencyOverride,
              run.optionsOverride?.efficiency,
            );
            const wavesForPrompt = store.listWaves(run.id);
            const prompt = buildDiffReviewPrompt({
              run,
              findings: store.listFindings(run.id),
              settledDecisions: store.listSettledDecisions(run.id),
              auditSignals: collectDiffGuardAuditSignals(wavesForPrompt),
              diffStat: diff.stat,
              unifiedDiff: diff.unifiedDiff,
              diffTruncated: diff.truncated,
              diffRenderMode: selectReviewDiffRenderMode(effFailoverReview, diff),
              changedFiles: diff.changedFiles,
              deletedFiles: diff.deletedFiles,
              untrackedFiles: diff.untrackedFiles,
              waves: wavesForPrompt,
              baseSha: diff.baseSha ?? run.baseSha,
              lens: activeVote.lens,
              slotIndex: activeVote.slotIndex,
              panelSize: roundVotes.length,
              mountedSkills,
              builtInPlaybookEnabled: settings.enableBuiltInStagePlaybooks,
            });
            const newThreadId = await spawnStageThread({
              run,
              candidate: replacement.candidate,
              permissionMode: replacement.resolvedPermissionMode,
              prompt,
              title: `[SH:${run.changeId}] Review #${activeVote.reviewRound} [${activeVote.slotIndex + 1}/${roundVotes.length} ${activeVote.lens} failover]`,
            });
            run = store.getRun(run.id) ?? run;
            store.upsertReviewVote({
              ...activeVote,
              threadId: newThreadId,
              candidateId: replacement.candidate.id,
              providerId: replacement.candidate.providerId,
              model: replacement.candidate.model,
              vendorFamily: inferVendorFamily(
                replacement.candidate.providerId,
                replacement.candidate.model,
              ),
              status: "running",
              reusedFromThreadId: null,
              reuseCount: 0,
              incrementalDelta: false,
              preSendUpdatedAt: null,
              priorOutputHash: null,
              error: null,
            });
            const nextAttempted = Array.from(
              new Set([...(run.attemptedCandidateIds ?? []), replacement.candidate.id]),
            );
            store.updateRun({
              ...run,
              ...(run.activeThreadId === signal.threadId
                ? {
                    activeThreadId: newThreadId,
                    activeCandidateId: replacement.candidate.id,
                    activeProviderId: replacement.candidate.providerId,
                    activeModel: replacement.candidate.model,
                  }
                : {}),
              attemptedCandidateIds: nextAttempted,
              updatedAt: Date.now(),
            });
            store.appendEvent({
              runId: run.id,
              kind: "failover.review_slot",
              stage: "review",
              message: `Parallel review slot #${activeVote.slotIndex + 1} failed over to ${replacement.candidate.providerId}/${replacement.candidate.model} (thread ${newThreadId}).`,
              payload: {
                voteId: activeVote.id,
                previousThreadId: signal.threadId,
                newThreadId,
              },
            });
            publishRunUpdate(run.id, "failover.review_slot");
            return;
          } catch (err) {
            // Fall through to mark slot as failed (GAP)
            store.appendEvent({
              runId: run.id,
              kind: "failover.error",
              stage: "review",
              message: `Review slot #${activeVote.slotIndex + 1} failover dispatch error: ${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }

        const failNow = Date.now();
        store.upsertReviewVote(
          {
            ...activeVote,
            status: "failed",
            error:
              signal.errorMessage ??
              signal.errorCategory ??
              "Parallel reviewer failed with no healthy replacement candidate",
            completedAt: failNow,
          },
          null,
        );
        // P1-5: Stop failed slot thread and advance activeThreadId to the next healthy running slot
        // (or null if none remain) so a failed slot can never masquerade as the active review caller.
        await bb.sdk.threads.stop({ threadId: signal.threadId }).catch(() => {});
        const stillRunningVotes = store
          .listReviewVotesForRound(run.id, activeVote.reviewRound)
          .filter((entry) => entry.vote.status === "running");
        if (run.activeThreadId === signal.threadId) {
          const nextRunning = stillRunningVotes[0]?.vote ?? null;
          run = {
            ...run,
            activeThreadId: nextRunning?.threadId ?? null,
            activeCandidateId: nextRunning?.candidateId ?? run.activeCandidateId,
            activeProviderId: nextRunning?.providerId ?? run.activeProviderId,
            activeModel: nextRunning?.model ?? run.activeModel,
            updatedAt: failNow,
          };
          store.updateRun(run);
        }
        store.appendEvent({
          runId: run.id,
          kind: "review.vote_failed",
          stage: "review",
          message: `Parallel review slot #${activeVote.slotIndex + 1} (${activeVote.providerId}/${activeVote.model}) failed (GAP recorded).`,
        });
        publishRunUpdate(run.id, "review.vote_failed");
        await finalizeReviewPanelLocked(run.id);
        return;
      }

      const modelStage = run.activeModelStage ?? stageToModelStage(run.stage);
      if (!modelStage) return;

      const settings = store.getSettings();
      const project = store.getProject(run.projectKey);
      const cascades = resolveEffectiveCascades(settings.cascades, project);
      const stagePool = resolveCandidateLookupPool(cascades, modelStage);
      const currentCandidate =
        stagePool.find((c) => c.id === run?.activeCandidateId) ??
        stagePool.find(
          (c) => c.providerId === run?.activeProviderId && c.model === run?.activeModel,
        ) ??
        null;

      const catalogResult = await fetchLiveCatalog(run.hostId);
      if (!catalogResult.ok) {
        store.appendEvent({
          runId: run.id,
          kind: "catalog.unavailable",
          stage: run.stage,
          message: `Failover blocked: live provider catalog unavailable (${catalogResult.error ?? "unknown error"}).`,
          payload: { modelStage, reason: "catalog_unavailable" },
        });
      }

      const attempted = new Set<string>(run.attemptedCandidateIds ?? []);
      if (run.activeCandidateId) attempted.add(run.activeCandidateId);
      const alreadyCompactedThread = (run.compactedThreadIds ?? []).includes(signal.threadId);
      const effectiveFailoverPolicy = resolveEffectiveFailover(
        settings.failover,
        project,
        run.optionsOverride,
      );
      const plan = planFailover({
        run,
        stage: modelStage,
        currentCandidate,
        signal,
        cascades,
        healthRecords: store.listModelHealth(),
        catalog: catalogResult.providers,
        catalogUnavailable: !catalogResult.ok,
        policy: effectiveFailoverPolicy,
        attemptedCandidateIds: attempted,
        alreadyCompactedThread,
        now,
      });

      if ("cooldownCandidate" in plan && plan.cooldownCandidate) {
        store.upsertModelHealth(plan.cooldownCandidate);
      }

      try {
        if (plan.action === "retry_in_place") {
          store.appendEvent({
            runId: run.id,
            kind: "failover.retry",
            stage: run.stage,
            message: plan.reason,
          });
          await bb.sdk.threads.retry({
            threadId: plan.threadId,
            ...(plan.turnRequestId ? { turnRequestId: plan.turnRequestId } : {}),
            sendAt: now + plan.delayMs,
          });
          publishRunUpdate(run.id, "failover.retry");
          return;
        }

        if (plan.action === "compact_and_retry_same_thread") {
          const nextCompacted = Array.from(
            new Set([...(run.compactedThreadIds ?? []), plan.threadId]),
          );
          run = {
            ...run,
            compactedThreadIds: nextCompacted,
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "failover.compact",
            stage: run.stage,
            message: plan.reason,
          });
          await sendSameProviderSwitch({
            threadId: plan.threadId,
            candidate: plan.candidate,
            permissionMode: plan.resolvedPermissionMode,
            compactFirst: true,
            prompt:
              "Context window was compacted automatically by Spec Harness. Continue from your exact current state and submit via the stage tool when finished.",
          });
          publishRunUpdate(run.id, "failover.compact");
          return;
        }

        if (plan.action === "switch_same_provider_same_thread") {
          attempted.add(plan.toCandidate.id);
          await sendSameProviderSwitch({
            threadId: plan.threadId,
            candidate: plan.toCandidate,
            permissionMode: plan.resolvedPermissionMode,
            compactFirst: plan.compactFirst,
            prompt: `[Spec Harness — Seamless Same-Provider Model Fallback]\nPrevious model (${run.activeModel ?? "unknown"}) encountered an error (${signal.errorMessage ?? signal.errorCategory ?? "failure"}). You are continuing inside the exact same thread and conversation context on model \`${plan.toCandidate.model}\`. Pick up seamlessly from the prior state and call the required \`spec_harness_*\` tool when finished.`,
          });

          const isWorkerStage = run.stage === "waves" || run.stage === "remediation";
          run = {
            ...run,
            status: "waiting_agent",
            activeCandidateId: plan.toCandidate.id,
            activeProviderId: plan.toCandidate.providerId,
            activeModel: plan.toCandidate.model,
            attemptedCandidateIds: Array.from(attempted),
            lastWorkerProviderId: isWorkerStage
              ? plan.toCandidate.providerId
              : run.lastWorkerProviderId,
            lastWorkerModel: isWorkerStage ? plan.toCandidate.model : run.lastWorkerModel,
            blockedReason: null,
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          syncActiveReviewVoteOnSwitch({
            run,
            previousThreadId: plan.threadId,
            nextThreadId: plan.threadId,
            nextCandidate: plan.toCandidate,
          });
          store.appendEvent({
            runId: run.id,
            kind: "failover.same_provider",
            stage: run.stage,
            message: plan.reason,
            payload: {
              threadId: plan.threadId,
              toModel: plan.toCandidate.model,
              compactFirst: plan.compactFirst,
            },
          });
          publishRunUpdate(run.id, "failover.same_provider");
          return;
        }

        if (plan.action === "handoff_cross_provider_new_thread") {
          attempted.add(plan.toCandidate.id);

          let transcriptDigest = "";
          try {
            const out = await bb.sdk.threads.output({ threadId: plan.previousThreadId });
            transcriptDigest = typeof out.output === "string" ? out.output : "";
          } catch {
            transcriptDigest = "";
          }

          let gitStatusShort: string | null = null;
          let gitDiffStat: string | null = null;
          if (plan.includeLiveGitSnapshot) {
            try {
              const diff = await hostClient.call(
                "readDiff",
                {
                  cwd: run.environmentPath,
                  baseSha: run.baseSha,
                  maxBytes: 16_000,
                },
                { hostId: run.hostId, timeoutMs: 30_000 },
              );
              gitStatusShort = diff.statusShort;
              gitDiffStat = diff.stat;
            } catch {
              gitStatusShort = null;
            }
          }

          const waves = store.listWaves(run.id);
          const activeWave = waves[run.currentWaveIndex] ?? waves[0] ?? null;
          const capsule = buildHandoffCapsule({
            run,
            wave: activeWave,
            previousThreadId: plan.previousThreadId,
            previousProviderId: run.activeProviderId,
            previousModel: run.activeModel,
            failureReason:
              signal.errorMessage ?? signal.errorCategory ?? "provider failure",
            inputAccepted: signal.inputAccepted,
            transcriptDigest,
            gitStatusShort,
            gitDiffStat,
            maxTranscriptChars: settings.failover.handoffTranscriptMaxChars,
          });

          const newThreadId = await spawnStageThread({
            run,
            candidate: plan.toCandidate,
            permissionMode: plan.resolvedPermissionMode,
            prompt: capsule,
            title: `[SH:${run.changeId}] Handoff -> ${plan.toCandidate.providerId}/${plan.toCandidate.model}`,
          });
          run = store.getRun(run.id) ?? run;

          const isWorkerStage = run.stage === "waves" || run.stage === "remediation";
          run = {
            ...run,
            status: "waiting_agent",
            activeThreadId: newThreadId,
            activeCandidateId: plan.toCandidate.id,
            activeProviderId: plan.toCandidate.providerId,
            activeModel: plan.toCandidate.model,
            attemptedCandidateIds: Array.from(attempted),
            lastWorkerProviderId: isWorkerStage
              ? plan.toCandidate.providerId
              : run.lastWorkerProviderId,
            lastWorkerModel: isWorkerStage ? plan.toCandidate.model : run.lastWorkerModel,
            blockedReason: null,
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          syncActiveReviewVoteOnSwitch({
            run,
            previousThreadId: plan.previousThreadId,
            nextThreadId: newThreadId,
            nextCandidate: plan.toCandidate,
          });
          if (run.stage === "waves" && activeWave) {
            store.upsertWave({
              ...activeWave,
              threadId: newThreadId,
              activeCandidateId: plan.toCandidate.id,
              activeProviderId: plan.toCandidate.providerId,
              activeModel: plan.toCandidate.model,
              attemptedCandidateIds: Array.from(attempted),
              lastActivityAt: Date.now(),
              stalledAt: null,
              updatedAt: Date.now(),
            });
          }
          store.appendEvent({
            runId: run.id,
            kind: "failover.cross_provider",
            stage: run.stage,
            message: `${plan.reason} (new thread: ${newThreadId})`,
            payload: {
              previousThreadId: plan.previousThreadId,
              newThreadId,
              toProviderId: plan.toCandidate.providerId,
              toModel: plan.toCandidate.model,
              inputAccepted: signal.inputAccepted,
            },
          });
          publishRunUpdate(run.id, "failover.cross_provider");
          return;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        run = {
          ...run,
          status: "blocked",
          blockedReason: `Failover dispatch error (${plan.action}): ${msg}`,
          updatedAt: Date.now(),
        };
        store.updateRun(run);
        store.appendEvent({
          runId: run.id,
          kind: "failover.error",
          stage: run.stage,
          message: `Failover action "${plan.action}" failed: ${msg}`,
        });
        publishRunUpdate(run.id, "failover.error");
        return;
      }

      // pause_for_human
      run = {
        ...run,
        status: "blocked",
        blockedReason: plan.reason,
        updatedAt: Date.now(),
      };
      store.updateRun(run);
      store.appendEvent({
        runId: run.id,
        kind: "failover.exhausted",
        stage: run.stage,
        message: plan.reason,
      });
      publishRunUpdate(run.id, "failover.exhausted");
    });
  }

  async function handleThreadIdle(params: {
    readonly threadId: string;
    readonly lastAssistantText: string | null;
    readonly threadUpdatedAt?: number | null;
    readonly fromReconcile?: boolean;
  }): Promise<void> {
    const existingRun = store.findRunByCurrentActiveThread(params.threadId);
    if (!existingRun) return;
    const settings = store.getSettings();
    if (!settings.autoAdvanceOnIdle) return;

    // Fetch live contextWindowUsage before acquiring lock, then persist atomically inside lock.
    let reportedTokens = 0;
    try {
      const head = await bb.sdk.threads.experimental_headState({
        threadId: params.threadId,
      });
      const used = head.contextWindowUsage?.usedTokens ?? 0;
      if (Number.isFinite(used) && used > 0) {
        reportedTokens = Math.round(used);
      }
    } catch {
      // Ignore if headState is unavailable
    }

    if (reportedTokens > 0) {
      await withRunLock(existingRun.id, async () => {
        const latest = store.getRun(existingRun.id);
        const matchesActive =
          latest &&
          (latest.activeThreadId === params.threadId ||
            store.findRunningReviewVoteByThread(params.threadId)?.runId === latest.id ||
            store.findRunningWaveByThread(params.threadId)?.runId === latest.id ||
            store.findRunningScopeJudgeWaveByThread(params.threadId)?.runId === latest.id);
        if (!latest || !matchesActive) return;
        const nextTokens = Math.max(latest.tokensUsed, reportedTokens);
        if (nextTokens > latest.tokensUsed) {
          store.updateRun({
            ...latest,
            tokensUsed: nextTokens,
            updatedAt: Date.now(),
          });
        }
      });
    }

    const currentRun = store.getRun(existingRun.id);
    const activeReviewVote = store.findRunningReviewVoteByThread(params.threadId);
    const activeWaveThread = store.findRunningWaveByThread(params.threadId);
    const activeScopeJudgeWave = store.findRunningScopeJudgeWaveByThread(params.threadId);
    const isActiveMatch =
      currentRun &&
      currentRun.status === "waiting_agent" &&
      !hasPendingFindingApproval(currentRun.id) &&
      (currentRun.activeThreadId === params.threadId ||
        activeReviewVote?.runId === currentRun.id ||
        activeWaveThread?.runId === currentRun.id ||
        activeScopeJudgeWave?.runId === currentRun.id);
    if (!currentRun || !isActiveMatch) {
      return;
    }

    if (currentRun.stage === "waves" && activeScopeJudgeWave?.runId === currentRun.id) {
      const parsedJudge = parseReviewVerdictText(params.lastAssistantText);
      await withRunLock(currentRun.id, async () => {
        const latestJudgeWave = store.findRunningScopeJudgeWaveByThread(params.threadId);
        if (!latestJudgeWave || latestJudgeWave.runId !== currentRun.id) return;
        await finalizeScopeJudgeLocked({
          runId: currentRun.id,
          waveId: latestJudgeWave.id,
          verdict: parsedJudge,
          parseError: parsedJudge
            ? null
            : "Scope Judge thread became idle without calling spec_harness_submit_review or returning a valid JSON verdict.",
        });
      });
      return;
    }

    if (currentRun.stage === "review" || currentRun.stage === "spec_review") {
      // P0-1 Root Fix: For panel review rounds (sh_review_votes rows exist), check the thread's
      // exact vote status FIRST. If this reviewer already called spec_harness_submit_review (status
      // "submitted") or failed earlier, its subsequent turn-end idle event MUST be an idempotent no-op
      // and NEVER fall through to fail the whole review round while sibling reviewers are still active!
      if (currentRun.stage === "review") {
        const roundVotes = store.listReviewVotesForRound(
          currentRun.id,
          currentRun.reviewRound + 1,
        );
        if (roundVotes.length > 0) {
          const matchedVote =
            roundVotes.find((entry) => entry.vote.threadId === params.threadId)?.vote ?? null;
          if (matchedVote?.status !== "running") {
            return;
          }
          // P2-2 & P2-N1: For reused incremental review threads, trust threadUpdatedAt when both
          // timestamps exist (so a legitimately completed new turn whose output happens to match
          // prior text is NEVER misclassified as GAP on restart); fall back to priorOutputHash
          // only when timestamps are unavailable.
          if (matchedVote.incrementalDelta) {
            const threadUpdatedAt = params.threadUpdatedAt;
            const preSendUpdatedAt = matchedVote.preSendUpdatedAt;
            const currentOutputHash =
              params.lastAssistantText && params.lastAssistantText.length > 0
                ? createHash("sha256").update(params.lastAssistantText).digest("hex")
                : null;
            const sameAsPriorOutput = Boolean(
              matchedVote.priorOutputHash &&
                currentOutputHash &&
                currentOutputHash === matchedVote.priorOutputHash,
            );
            const isStaleReuse =
              threadUpdatedAt != null && preSendUpdatedAt != null
                ? threadUpdatedAt <= preSendUpdatedAt
                : sameAsPriorOutput;
            if (!params.fromReconcile && isStaleReuse) {
              return;
            }
            if (params.fromReconcile && isStaleReuse) {
              await withRunLock(currentRun.id, async () => {
                const latest = store.getRun(currentRun.id);
                if (latest?.stage !== "review" || latest.status !== "waiting_agent") return;
                const latestVote =
                  store
                    .listReviewVotesForRound(latest.id, latest.reviewRound + 1)
                    .find((entry) => entry.vote.threadId === params.threadId)?.vote ?? null;
                if (latestVote?.status !== "running") return;
                store.upsertReviewVote(
                  {
                    ...latestVote,
                    status: "failed",
                    error:
                      "Fail-Closed (reconcile): reused review thread still held prior-round output without completing the new incremental turn (GAP).",
                    completedAt: Date.now(),
                  },
                  null,
                );
                const stillRunning = store
                  .listReviewVotesForRound(latest.id, latest.reviewRound + 1)
                  .find((entry) => entry.vote.status === "running")?.vote;
                if (stillRunning && latest.activeThreadId === params.threadId) {
                  store.updateRun({
                    ...latest,
                    activeThreadId: stillRunning.threadId,
                    activeCandidateId: stillRunning.candidateId,
                    activeProviderId: stillRunning.providerId,
                    activeModel: stillRunning.model,
                    updatedAt: Date.now(),
                  });
                }
                store.appendEvent({
                  runId: latest.id,
                  kind: "review.vote_failed",
                  stage: "review",
                  message: `Reviewer #${latestVote.slotIndex + 1} (${latestVote.providerId}/${latestVote.model}) reused thread had no new turn output on startup reconcile (GAP).`,
                });
                publishRunUpdate(latest.id, "review.vote_failed");
                await finalizeReviewPanelLocked(latest.id);
              });
              return;
            }
          }
        }
      }

      const parsed = parseReviewVerdictText(params.lastAssistantText);
      if (parsed) {
        await submitReview({
          runId: currentRun.id,
          callerThreadId: params.threadId,
          verdict: parsed,
        });
      } else {
        // Fail-Closed: reviewer went idle without calling submit tool OR outputting strict JSON.
        await withRunLock(currentRun.id, async () => {
          const latest = store.getRun(currentRun.id);
          if (latest?.status !== "waiting_agent") return;
          if (latest.stage === "spec_review") {
            if (latest.activeThreadId !== params.threadId) return;
            await applyTransitionLocked(latest.id, {
              type: "spec_review_failed",
              reason:
                "Spec reviewer thread became idle without calling spec_harness_submit_review or returning a valid JSON verdict.",
            });
            return;
          }
          const latestRoundVotes = store.listReviewVotesForRound(
            latest.id,
            latest.reviewRound + 1,
          );
          if (latestRoundVotes.length > 0) {
            const matched =
              latestRoundVotes.find((entry) => entry.vote.threadId === params.threadId)?.vote ??
              null;
            if (matched?.status !== "running") {
              return;
            }
            store.upsertReviewVote(
              {
                ...matched,
                status: "failed",
                error:
                  "Reviewer thread became idle without calling spec_harness_submit_review or returning a valid JSON verdict.",
                completedAt: Date.now(),
              },
              null,
            );
            const stillRunning = store
              .listReviewVotesForRound(latest.id, latest.reviewRound + 1)
              .find((entry) => entry.vote.status === "running")?.vote;
            if (stillRunning && latest.activeThreadId === params.threadId) {
              store.updateRun({
                ...latest,
                activeThreadId: stillRunning.threadId,
                activeCandidateId: stillRunning.candidateId,
                activeProviderId: stillRunning.providerId,
                activeModel: stillRunning.model,
                updatedAt: Date.now(),
              });
            }
            store.appendEvent({
              runId: latest.id,
              kind: "review.vote_failed",
              stage: "review",
              message: `Reviewer #${matched.slotIndex + 1} (${matched.providerId}/${matched.model}) ended idle without a structured verdict (GAP).`,
            });
            publishRunUpdate(latest.id, "review.vote_failed");
            await finalizeReviewPanelLocked(latest.id);
            return;
          }
          if (latest.activeThreadId !== params.threadId) return;
          await applyTransitionLocked(latest.id, {
            type: "review_finished",
            passed: false,
            treeTampered: false,
            parseError:
              "Reviewer thread became idle without calling spec_harness_submit_review or returning a valid JSON verdict.",
          });
        });
      }
      return;
    }

    if (currentRun.stage === "plan") {
      const parsedPlan = parsePlanSubmissionText(params.lastAssistantText);
      if (parsedPlan) {
        try {
          await submitPlan({
            runId: currentRun.id,
            callerThreadId: params.threadId,
            plan: parsedPlan,
          });
          return;
        } catch (err) {
          await withRunLock(currentRun.id, async () => {
            const latest = store.getRun(currentRun.id);
            if (!latest || latest.activeThreadId !== params.threadId || latest.status !== "waiting_agent") {
              return;
            }
            await applyTransitionLocked(latest.id, {
              type: "plan_failed",
              reason: err instanceof Error ? err.message : String(err),
            });
          });
          return;
        }
      }
      await withRunLock(currentRun.id, async () => {
        const latest = store.getRun(currentRun.id);
        if (!latest || latest.activeThreadId !== params.threadId || latest.status !== "waiting_agent") {
          return;
        }
        await applyTransitionLocked(latest.id, {
          type: "plan_failed",
          reason:
            "Planner thread became idle without calling spec_harness_submit_plan or returning a valid JSON DAG plan.",
        });
      });
      return;
    }

    if (
      currentRun.stage === "waves" ||
      currentRun.stage === "remediation" ||
      currentRun.stage === "simplify"
    ) {
      // Idempotency guard for parallel waves (worktree or in_place): if this wave thread already
      // submitted and transitioned out of "running", or is already awaiting a running Scope Judge,
      // its turn-end idle event MUST NOT double-submit or spawn a duplicate Scope Judge.
      if (currentRun.stage === "waves") {
        const waveForThread = store
          .listWaves(currentRun.id)
          .find((w) => w.threadId === params.threadId);
        if (
          waveForThread &&
          (waveForThread.status !== "running" ||
            waveForThread.scopeJudgeStatus === "running" ||
            waveForThread.mergeStatus === "pending_scope_review")
        ) {
          return;
        }
      }
      const summary =
        params.lastAssistantText?.trim().slice(0, 600) ||
        `Thread ${params.threadId} reached idle.`;
      await submitWave({
        runId: currentRun.id,
        callerThreadId: params.threadId,
        summary,
      });
      return;
    }

    if (currentRun.stage === "preflight") {
      await recordPreflight({
        runId: currentRun.id,
        callerThreadId: params.threadId,
        report: {
          summary:
            params.lastAssistantText?.trim().slice(0, 800) ||
            "Preflight completed (captured from thread output).",
          exemplars: [],
          callers: [],
          risks: [],
          negativeCases: [],
        },
      });
    }
  }

  function dispose(): void {
    recentFailureHandledAt.clear();
  }

  return {
    syncActiveReviewVoteOnSwitch,
    handleTurnFailed,
    handleThreadIdle,
    dispose,
  };
}
