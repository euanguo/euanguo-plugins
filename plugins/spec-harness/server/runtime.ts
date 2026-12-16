import { createHash, randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  specHarnessHostContract,
  specHarnessHostSignals,
} from "../lib/host-contract.ts";
import { computeProjectIdentity } from "../lib/project-identity.ts";
import {
  SPEC_HARNESS_GATE_PROGRESS_CHANNEL,
  SPEC_HARNESS_RUN_CHANNEL,
  SPEC_HARNESS_SETTINGS_CHANNEL,
} from "../lib/realtime-channels.ts";
import {
  matchesAnyGlob,
  normalizeRepoRelativePath,
} from "../host/anti-goodhart.ts";
import {
  type AmendmentRecord,
  type AntiGoodhartReport,
  type AvailableSkillItem,
  type BbProjectOption,
  type BudgetConfig,
  type CheckpointRecord,
  type ClarificationOption,
  type ClarificationRecord,
  type DashboardData,
  type DecisionClass,
  type DetectedGateSuggestion,
  type EfficiencyConfig,
  type EfficiencyPatch,
  type EntryMode,
  type EphemeralRatchetTrigger,
  type EphemeralRunProfile,
  type EphemeralRunProfileInput,
  type FailoverPolicy,
  type FindingDimension,
  type FindingDisputeCategory,
  type FindingRecord,
  type FindingSeverity,
  type GateCommand,
  type GateRunSummary,
  type GlobalSettings,
  type HoldoutSlot,
  MODEL_STAGES,
  type ModelCandidate,
  type ModelStage,
  type OpenSpecChangeInfo,
  type OutOfScopeJustification,
  type ParentLeadAutonomyMode,
  type ParentOversightStatus,
  type ParallelIsolationMode,
  type PermissionMode,
  type PreflightReport,
  type ProjectConfig,
  type ProviderCatalogEntry,
  type ReviewSnapshot,
  type ReviewVoteRecord,
  type RunDetail,
  type RunOptionsOverride,
  type RunRecord,
  type RunSummary,
  type RunWorkspacePreview,
  type ScopeJudgeStatus,
  type SettledDecisionInput,
  type SettledDecisionRecord,
  type SpecLocation,
  type StageModelCascades,
  type StageSkillsConfig,
  type ThreadHarnessSnapshot,
  type Track,
  type TreeFingerprint,
  type WaveExecutionMode,
  type WaveIsolationMode,
  type WaveRecord,
  type WaveWorkerTier,
  DEFAULT_ANTI_GOODHART_CONFIG,
  globalSettingsSchema,
  resolveEffectiveEfficiency,
  stripUndefinedFields,
} from "../lib/schemas.ts";
import type { SpecHarnessStore } from "./db.ts";
import {
  HANDOFF_CLIFF_WARNING_THRESHOLD,
  clampRunOptionsAgainstSafetyFloor,
  evaluateE3UpgradeRatchet,
  resolveWaveModelStage,
  sanitizeAndClampEphemeralProfile,
} from "./ephemeral-workflow.ts";
import {
  type TurnFailureSignal,
  buildHandoffCapsule,
  classifyTurnFailure,
  planFailover,
} from "./failover.ts";
import {
  type StructuredReviewVerdict,
  applyReviewVerdict,
  hasBlockingFindings,
  isBlockingSeverity,
  listBlockingFindings,
  normalizeChainKey,
  parseReviewVerdictText,
} from "./findings.ts";
import {
  inferVendorFamily,
  makeModelHealthKey,
  makeModelSignature,
  reorderCandidates,
  resolveEffectiveCascades,
  resolveEffectiveStageSkills,
  resolveStageCandidatePools,
  selectModelCandidate,
  selectParallelReviewPanel,
  selectParallelWaveCandidates,
} from "./model-router.ts";
import {
  type MountedSkillDirective,
  buildDiffReviewPrompt,
  buildIncrementalReverifyPrompt,
  buildPlanPrompt,
  buildPreflightPrompt,
  buildRemediationPrompt,
  buildScopeJudgePrompt,
  buildSimplifyPrompt,
  buildSpecReviewPrompt,
  buildWarmWorkerFixPrompt,
  buildWaveWorkerPrompt,
} from "./prompts.ts";
import {
  type ReviewVoteWithPayload,
  aggregateReviewPanel,
  assignReviewLenses,
} from "./review-panel.ts";
import {
  type DiffMetrics,
  type TransitionEvent,
  computeActiveDurationMs,
  computePremiseHash,
  evaluateBudget,
  evaluateTransition,
  getInitialStage,
  isHostStage,
  stageToModelStage,
  trackHasStage,
} from "./state-machine.ts";
import { deriveRunNextHint } from "./tool-io.ts";
import {
  type PlannedWaveInput,
  type StructuredPlanSubmission,
  buildReplannedWavePlan,
  computeReadyWaveFrontier,
  parsePlanSubmissionText,
  scopesPotentiallyOverlap,
  stepDownConcurrencyOn429,
  validateWaveDag,
} from "./wave-dag.ts";

export interface SpecHarnessRuntimeDeps {
  readonly bb: BbPluginApi;
  readonly store: SpecHarnessStore;
  /** Optional base delay (ms) for bounded transient parent-notification retries (defaults to 1500ms). */
  readonly parentNoticeRetryDelayMs?: number;
}

function asPermissionModes(modes: readonly string[] | undefined): PermissionMode[] {
  const valid: PermissionMode[] = [];
  for (const mode of modes ?? []) {
    if (mode === "accept-edits" || mode === "auto" || mode === "full") {
      valid.push(mode);
    }
  }
  return valid;
}

function extractRateLimitResetMs(rateLimits: unknown): number | null {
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

function defaultWaveM2Fields() {
  return {
    isolationMode: null as WaveIsolationMode | null,
    worktreePath: null as string | null,
    branchName: null as string | null,
    baseSha: null as string | null,
    mergedSha: null as string | null,
    mergeStatus: "none" as const,
    activeCandidateId: null as string | null,
    activeProviderId: null as string | null,
    activeModel: null as string | null,
    attemptedCandidateIds: [] as string[],
    lastActivityAt: null as number | null,
    lastSideEffectHash: null as string | null,
    stalledAt: null as number | null,
    outOfScopeJustifications: [] as OutOfScopeJustification[],
    scopeJudgeThreadId: null as string | null,
    scopeJudgeStatus: "none" as ScopeJudgeStatus,
    scopeJudgePreFingerprint: null as TreeFingerprint | null,
    scopeJudgeSummary: null as string | null,
  };
}

function normalizeShellCommand(cmd: string): string {
  return cmd.trim().replace(/\s+/g, " ");
}

function buildDeduplicatedVerifyGateCommands(
  verifyCommands: readonly string[] | undefined,
  existingFastGates: readonly GateCommand[],
): GateCommand[] {
  if (!verifyCommands || verifyCommands.length === 0) return [];
  const existingSet = new Set(
    existingFastGates.map((g) => normalizeShellCommand(g.command)).filter(Boolean),
  );
  const seen = new Set<string>();
  const out: GateCommand[] = [];
  for (let i = 0; i < verifyCommands.length; i += 1) {
    const raw = verifyCommands[i]?.trim() ?? "";
    const norm = normalizeShellCommand(raw);
    if (!norm || existingSet.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push({
      id: `wave_verify_${i + 1}`,
      name: `Wave Verify: ${raw.slice(0, 64)}`,
      command: raw,
      timeoutSec: 180,
      required: true,
      enabled: true,
    });
  }
  return out;
}

function normalizeOutOfScopeJustifications(
  raw: readonly OutOfScopeJustification[] | undefined,
): OutOfScopeJustification[] {
  if (!raw || raw.length === 0) return [];
  const byFile = new Map<string, OutOfScopeJustification>();
  for (const item of raw) {
    const file = normalizeRepoRelativePath(item.file);
    const reason = item.reason.trim();
    if (!file || file.includes("*") || file.includes("?") || reason.length < 8) continue;
    byFile.set(file, {
      file,
      reason,
      category: item.category ?? "cross_layer_fix",
    });
  }
  return Array.from(byFile.values());
}

function resolveEffectiveBudget(
  globalBudget: BudgetConfig,
  override: RunOptionsOverride | null | undefined,
): BudgetConfig {
  if (!override) return globalBudget;
  return {
    maxTokens: override.maxTokens ?? globalBudget.maxTokens,
    maxDurationMin: override.maxDurationMin ?? globalBudget.maxDurationMin,
    maxReviewRounds: override.maxReviewRounds ?? globalBudget.maxReviewRounds,
    maxPremiseStrikes: override.maxPremiseStrikes ?? globalBudget.maxPremiseStrikes,
  };
}

function resolveEffectiveFailover(
  globalFailover: FailoverPolicy,
  project: ProjectConfig | null | undefined,
  override: RunOptionsOverride | null | undefined,
): FailoverPolicy {
  return {
    ...globalFailover,
    parallelReviewers: override?.parallelReviewers ?? globalFailover.parallelReviewers,
    enableParallelWorktrees:
      override?.enableParallelWorktrees ?? globalFailover.enableParallelWorktrees,
    parallelIsolation:
      override?.parallelIsolation ??
      project?.parallelIsolationOverride ??
      globalFailover.parallelIsolation ??
      "auto",
    maxWaveConcurrency: override?.maxWaveConcurrency ?? globalFailover.maxWaveConcurrency,
  };
}

function resolveCandidateLookupPool(
  cascades: StageModelCascades,
  stage: ModelStage,
): readonly ModelCandidate[] {
  return resolveStageCandidatePools(cascades, stage).flatMap((entry) => entry.candidates);
}

function selectCandidatesForWaveBatch(params: {
  readonly waves: readonly WaveRecord[];
  readonly hostId: string;
  readonly cascades: StageModelCascades;
  readonly healthRecords: readonly import("../lib/schemas.ts").ModelHealthRecord[];
  readonly catalog: readonly ProviderCatalogEntry[];
  readonly now: number;
}): Map<
  string,
  {
    readonly candidate: ModelCandidate;
    readonly resolvedPermissionMode: PermissionMode | undefined;
    readonly modelStage: ModelStage;
  }
> {
  const { waves, hostId, cascades, healthRecords, catalog, now } = params;
  const result = new Map<
    string,
    {
      readonly candidate: ModelCandidate;
      readonly resolvedPermissionMode: PermissionMode | undefined;
      readonly modelStage: ModelStage;
    }
  >();
  const standardWaves = waves.filter((w) => resolveWaveModelStage(w) === "worker");
  const strongWaves = waves.filter((w) => resolveWaveModelStage(w) === "worker_strong");

  if (standardWaves.length > 0) {
    const standardPicks = selectParallelWaveCandidates({
      count: standardWaves.length,
      hostId,
      cascades,
      healthRecords,
      catalog,
      now,
    });
    if (standardPicks.length > 0) {
      standardWaves.forEach((wave, idx) => {
        const pick = standardPicks[idx % standardPicks.length];
        if (pick) {
          result.set(wave.id, {
            candidate: pick.candidate,
            resolvedPermissionMode: pick.resolvedPermissionMode,
            modelStage: "worker",
          });
        }
      });
    }
  }

  for (const wave of strongWaves) {
    const picked = selectModelCandidate({
      stage: "worker_strong",
      hostId,
      cascades,
      healthRecords,
      catalog,
      now,
    });
    if (picked.candidate) {
      result.set(wave.id, {
        candidate: picked.candidate,
        resolvedPermissionMode: picked.resolvedPermissionMode,
        modelStage: "worker_strong",
      });
    }
  }

  return result;
}

function selectReviewDiffRenderMode(
  eff: EfficiencyConfig,
  diff: { readonly unifiedDiff: string; readonly truncated: boolean },
): "inline" | "indexed" {
  if (eff.reviewDiffMode === "inline_full") return "inline";
  if (eff.reviewDiffMode === "index_only") return "indexed";
  if (diff.truncated) return "indexed";
  return Buffer.byteLength(diff.unifiedDiff, "utf8") <= eff.reviewDiffInlineMaxBytes
    ? "inline"
    : "indexed";
}

function selectReverifyPanelSlots<
  T extends { readonly candidate: ModelCandidate; readonly vendorFamily: string },
>(params: {
  readonly members: readonly T[];
  readonly lenses: readonly ReviewVoteRecord["lens"][];
  readonly targetRound: number;
  readonly prevRoundVotes: readonly ReviewVoteWithPayload[];
  readonly mode: EfficiencyConfig["reviewReverifyPanelMode"];
}): Array<{
  readonly origSlotIndex: number;
  readonly member: T;
  readonly lens: ReviewVoteRecord["lens"];
  readonly prevVote: ReviewVoteRecord | null;
}> {
  const { members, lenses, targetRound, prevRoundVotes, mode } = params;
  const matchPrevVote = (origIdx: number, member: T): ReviewVoteRecord | null => {
    const exactSlot = prevRoundVotes.find((e) => e.vote.slotIndex === origIdx)?.vote ?? null;
    if (
      exactSlot &&
      exactSlot.candidateId === member.candidate.id &&
      exactSlot.providerId === member.candidate.providerId &&
      exactSlot.model === member.candidate.model
    ) {
      return exactSlot;
    }
    return (
      prevRoundVotes.find(
        (e) =>
          e.vote.candidateId === member.candidate.id &&
          e.vote.providerId === member.candidate.providerId &&
          e.vote.model === member.candidate.model,
      )?.vote ?? null
    );
  };

  const fullSlots = members.map((member, origSlotIndex) => {
    const prevVote = matchPrevVote(origSlotIndex, member);
    return {
      origSlotIndex,
      member,
      lens: prevVote?.lens ?? lenses[origSlotIndex] ?? "general",
      prevVote,
    };
  });

  if (targetRound <= 1 || prevRoundVotes.length === 0 || members.length <= 1 || mode === "full_panel") {
    return fullSlots;
  }

  // Score each member's prior round blocking findings strictly by its exact matched
  // previous-round vote (NEVER fall back to slotIndex, which shifts after narrowed rounds).
  const scored = fullSlots.map((slot) => {
    const prevEntry = slot.prevVote
      ? prevRoundVotes.find((e) => e.vote.id === slot.prevVote?.id)
      : undefined;
    const findings = prevEntry?.payload?.findings ?? [];
    const blockingCount = findings.filter(
      (f) => f.severity === "P0" || f.severity === "P1",
    ).length;
    const failed = prevEntry?.vote.verdict === "fail" || blockingCount > 0;
    return { slot, blockingCount, failed };
  });

  const raising = scored
    .filter((s) => s.failed)
    .sort((a, b) => b.blockingCount - a.blockingCount || a.slot.origSlotIndex - b.slot.origSlotIndex);

  if (mode === "single_primary") {
    const picked = raising[0]?.slot ?? fullSlots[0];
    return picked ? [picked] : fullSlots;
  }

  // raising_plus_one
  if (raising.length === 0) {
    return fullSlots;
  }
  const chosen = raising.map((r) => r.slot);
  const primary = chosen[0];
  if (chosen.length === 1 && primary && fullSlots.length >= 2) {
    const heterogeneousPartner =
      fullSlots.find(
        (s) =>
          s.origSlotIndex !== primary.origSlotIndex &&
          s.member.vendorFamily !== primary.member.vendorFamily,
      ) ?? fullSlots.find((s) => s.origSlotIndex !== primary.origSlotIndex);
    if (heterogeneousPartner) {
      chosen.push(heterogeneousPartner);
    }
  }
  return chosen.sort((a, b) => a.origSlotIndex - b.origSlotIndex);
}

function sanitizeAndValidateScopeAdditions(params: {
  readonly run: RunRecord;
  readonly project: ProjectConfig | null;
  readonly settings: GlobalSettings;
  readonly waves: readonly WaveRecord[];
  readonly targetWave: WaveRecord;
  readonly rawPaths: readonly string[];
}): string[] {
  const { run, project, settings, waves, targetWave, rawPaths } = params;
  const antiGoodhart =
    project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
  const checkProtected =
    antiGoodhart.enabled &&
    !antiGoodhart.disabledBuiltins.includes("protected-path") &&
    antiGoodhart.protectedGlobs.length > 0;
  const isExternalSpec =
    run.specLocation === "external_managed" || run.specLocation === "external_custom";
  const otherConflictingWaves = waves.filter(
    (w) =>
      w.id !== targetWave.id &&
      w.allowedScope.length > 0 &&
      (w.status === "running" ||
        (w.status === "passed" &&
          targetWave.isolationMode === "in_place" &&
          w.isolationMode === "in_place" &&
          !w.worktreePath &&
          w.checkpointId === targetWave.checkpointId)),
  );

  const cleanPaths: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawPaths) {
    const normalized = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!normalized) continue;
    if (
      normalized.includes("\0") ||
      /[\r\n]/.test(normalized) ||
      normalized.startsWith("/") ||
      /^[A-Za-z]:\//.test(normalized) ||
      normalized.split("/").includes("..")
    ) {
      throw new Error(
        `Invalid scope path "${raw}": must be a clean repo-relative path without '..' or absolute prefix.`,
      );
    }
    if (normalized === "*" || normalized === "**" || normalized === "**/*") {
      throw new Error(
        `Refusing overly broad wildcard scope "${raw}": specify exact file paths or narrow directory globs.`,
      );
    }
    if (
      isExternalSpec &&
      (normalized === "openspec" || normalized.startsWith("openspec/"))
    ) {
      throw new Error(
        `Refusing to add "${normalized}" to wave scope while external OpenSpec storage (${run.specLocation}) is active.`,
      );
    }
    if (checkProtected && matchesAnyGlob(normalized, antiGoodhart.protectedGlobs)) {
      throw new Error(
        `Refusing to expand scope to protected path "${normalized}" (matches project protectedGlobs).`,
      );
    }
    for (const sibling of otherConflictingWaves) {
      for (const sibScope of sibling.allowedScope) {
        if (scopesPotentiallyOverlap(normalized, sibScope)) {
          const sibRole =
            sibling.status === "passed"
              ? "already-passed in-place frontier sibling"
              : "active concurrent wave";
          throw new Error(
            `Cannot expand wave "${targetWave.waveKey || `w${targetWave.seq}`}" scope with "${normalized}": overlaps ${sibRole} "${sibling.waveKey || `w${sibling.seq}`}" (${sibScope}).`,
          );
        }
      }
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      cleanPaths.push(normalized);
    }
  }
  return cleanPaths;
}

export function createSpecHarnessRuntime(deps: SpecHarnessRuntimeDeps) {
  const { bb, store } = deps;
  const hostClient = bb.hosts.experimental_client({
    contract: specHarnessHostContract,
    experimental_signals: specHarnessHostSignals,
  });

  // Per-run async mutex to prevent concurrent mutations from overlapping events/RPCs.
  const runLocks = new Map<string, Promise<void>>();
  // Deduplicate rapid turn.failed + thread.failed pairs emitted for the exact same failure.
  const recentFailureHandledAt = new Map<string, { readonly at: number; readonly requestId: string | null }>();
  // Short-lived nonces authenticating threads during synchronous bb.agents.configure inside threads.spawn.
  // Bound to the 4-tuple (nonce, runId, stage, waveId) so Turn-1 authorization cannot drift across waves.
  const pendingSpawnNonces = new Map<
    string,
    { readonly runId: string; readonly stage: string; readonly waveId: string | null }
  >();
  // In-flight deduplication and tracking for curated milestone notifications sent to origin parent threads.
  const inFlightParentNotices = new Set<string>();
  const sentAdvisoryNoticeKeys = new Set<string>();
  const suppressCompletedEchoRunIds = new Set<string>();
  const pendingParentNotifications = new Set<Promise<void>>();
  const activeRetryCancels = new Set<() => void>();
  const parentNoticeRetryBaseMs = Math.max(0, deps.parentNoticeRetryDelayMs ?? 1_500);
  let disposed = false;

  function sleepCancellable(ms: number): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        activeRetryCancels.delete(cancel);
        resolve(!disposed);
      }, ms);
      timer.unref?.();
      const cancel = () => {
        clearTimeout(timer);
        activeRetryCancels.delete(cancel);
        resolve(false);
      };
      activeRetryCancels.add(cancel);
    });
  }

  function verifyPendingSpawnNonce(
    nonce: string,
    runId: string,
    stage: string,
    waveId?: string | null,
  ): boolean {
    const entry = pendingSpawnNonces.get(nonce);
    if (!entry || entry.runId !== runId || entry.stage !== stage) {
      return false;
    }
    if (waveId !== undefined && entry.waveId !== waveId) {
      return false;
    }
    return true;
  }

  async function restoreInPlaceWaveFilesLocked(
    run: RunRecord,
    wave: WaveRecord,
    contextLabel: string,
  ): Promise<{ readonly ok: boolean; readonly skipped?: boolean; readonly error: string | null }> {
    if (wave.worktreePath || wave.allowedScope.length === 0) {
      return { ok: true, skipped: true, error: null };
    }
    const cp = wave.checkpointId ? store.getCheckpoint(wave.checkpointId) : null;
    const baseRef = cp?.stashTreeSha ?? cp?.headSha ?? wave.baseSha ?? run.baseSha ?? "HEAD";
    const preserveUntrackedFiles = cp?.untrackedFiles ?? [];
    try {
      const res = await hostClient.call(
        "restoreScopedFiles",
        {
          cwd: run.environmentPath,
          baseRef,
          allowedScope: wave.allowedScope,
          preserveUntrackedFiles,
        },
        { hostId: run.hostId, timeoutMs: 30_000 },
      );
      if (res.ok) {
        store.appendEvent({
          runId: run.id,
          kind: "wave.scope_restored",
          stage: run.stage,
          message: `Surgically restored in-place slice ${wave.waveKey || `w${wave.seq}`} files (${res.restoredFiles.length} tracked, ${res.removedUntrackedFiles.length} untracked) after ${contextLabel}.`,
          payload: {
            waveId: wave.id,
            waveKey: wave.waveKey,
            restoredFiles: res.restoredFiles,
            removedUntrackedFiles: res.removedUntrackedFiles,
          },
        });
        return { ok: true, error: null };
      }
      const errMsg = res.error ?? "unknown restore error";
      store.appendEvent({
        runId: run.id,
        kind: "wave.scope_restore_failed",
        stage: run.stage,
        message: `Scoped restore failed for slice ${wave.waveKey || `w${wave.seq}`} after ${contextLabel}: ${errMsg}`,
        payload: { waveId: wave.id, waveKey: wave.waveKey, error: errMsg },
      });
      return { ok: false, error: errMsg };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      store.appendEvent({
        runId: run.id,
        kind: "wave.scope_restore_failed",
        stage: run.stage,
        message: `Scoped restore error for slice ${wave.waveKey || `w${wave.seq}`} after ${contextLabel}: ${errMsg}`,
        payload: { waveId: wave.id, waveKey: wave.waveKey, error: errMsg },
      });
      return { ok: false, error: errMsg };
    }
  }

  async function stopActiveRunThreadsLocked(run: RunRecord): Promise<{
    readonly attemptedThreads: string[];
    readonly stoppedCount: number;
  }> {
    const threadsToStop = new Set<string>();
    if (run.activeThreadId) threadsToStop.add(run.activeThreadId);
    for (const w of store.listWaves(run.id)) {
      if (w.status === "running" && w.threadId) {
        threadsToStop.add(w.threadId);
      }
      if (w.status === "running" && w.scopeJudgeStatus === "running" && w.scopeJudgeThreadId) {
        threadsToStop.add(w.scopeJudgeThreadId);
      }
    }
    if (run.stage === "review") {
      for (const entry of store.listReviewVotesForRound(run.id, run.reviewRound + 1)) {
        if (entry.vote.status === "running" && entry.vote.threadId) {
          threadsToStop.add(entry.vote.threadId);
        }
      }
    }
    const attemptedThreads = Array.from(threadsToStop);
    let stoppedCount = 0;
    if (typeof bb.sdk.threads.stop === "function" && attemptedThreads.length > 0) {
      const results = await Promise.allSettled(
        attemptedThreads.map((threadId) => bb.sdk.threads.stop({ threadId })),
      );
      stoppedCount = results.filter((r) => r.status === "fulfilled").length;
    }
    return { attemptedThreads, stoppedCount };
  }

  async function fetchLiveCatalog(hostId: string): Promise<{
    readonly ok: boolean;
    readonly providers: ProviderCatalogEntry[];
    readonly error: string | null;
  }> {
    try {
      const res = await listProviderCatalog(hostId);
      return { ok: true, providers: res.providers, error: null };
    } catch (err) {
      return {
        ok: false,
        providers: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  function assertActiveCaller(
    run: RunRecord,
    callerThreadId: string | undefined,
    allowedStages: readonly RunRecord["stage"][],
  ): void {
    if (!allowedStages.includes(run.stage)) {
      throw new Error(
        `Action rejected: run ${run.id} is in stage "${run.stage}", expected one of [${allowedStages.join(", ")}].`,
      );
    }
    if (callerThreadId) {
      const isActiveReviewVote =
        run.stage === "review" &&
        store.findRunningReviewVoteByThread(callerThreadId)?.runId === run.id;
      const isActiveWaveThread =
        run.stage === "waves" &&
        store.findRunningWaveByThread(callerThreadId)?.runId === run.id;
      const isActiveScopeJudgeThread =
        run.stage === "waves" &&
        store.findRunningScopeJudgeWaveByThread(callerThreadId)?.runId === run.id;
      if (
        run.activeThreadId !== callerThreadId &&
        !isActiveReviewVote &&
        !isActiveWaveThread &&
        !isActiveScopeJudgeThread
      ) {
        throw new Error(
          `Unauthorized caller thread ${callerThreadId}: run ${run.id} active thread is ${run.activeThreadId ?? "none"}.`,
        );
      }
      if (run.status !== "waiting_agent") {
        throw new Error(
          `Action rejected: run ${run.id} is currently "${run.status}" (not waiting_agent).`,
        );
      }
    }
  }

  async function withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const prev = runLocks.get(runId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    runLocks.set(runId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (runLocks.get(runId) === chained) {
        runLocks.delete(runId);
      }
    }
  }

  function hasPendingParentOversight(
    run: Pick<RunRecord, "parentOversightStatus"> | null | undefined,
  ): boolean {
    return (
      run?.parentOversightStatus === "awaiting_milestone_review" ||
      run?.parentOversightStatus === "awaiting_delivery_signoff"
    );
  }

  function buildCompactArchitecturalDigestLines(params: {
    readonly run: RunRecord;
    readonly waves: readonly WaveRecord[];
    readonly findings: readonly FindingRecord[];
    readonly settledDecisions: readonly SettledDecisionRecord[];
    readonly includeDeliveryDetails?: boolean;
  }): string[] {
    const { run, waves, findings, settledDecisions, includeDeliveryDetails = false } = params;
    const passedWaves = waves.filter((w) => w.status === "passed");
    const lines: string[] = [
      `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Track: \`${run.track}\` | Stage: \`${run.stage}\``,
      `- Waves Passed: ${passedWaves.length}/${waves.length}${run.reviewRound > 0 ? ` | Review Rounds: ${run.reviewRound}` : ""}`,
    ];
    for (const w of waves.slice(0, 8)) {
      const key = w.waveKey || `w${w.seq}`;
      const oosCount = w.outOfScopeJustifications?.length ?? 0;
      const warnRules = Array.from(
        new Set(
          (w.diffGuard?.violations ?? [])
            .filter((v) => v.severity === "warn")
            .map((v) => v.ruleId),
        ),
      );
      const tags: string[] = [];
      if (oosCount > 0) tags.push(`oos=${oosCount}`);
      if (w.scopeJudgeStatus && w.scopeJudgeStatus !== "none") {
        tags.push(`judge=${w.scopeJudgeStatus}`);
      }
      if (warnRules.length > 0) tags.push(`warn=${warnRules.join(",")}`);
      const brief = w.summary ? ` — ${w.summary.replace(/\s+/g, " ").slice(0, 120)}` : "";
      lines.push(
        `  - \`${key}\` [${w.status}${tags.length ? ` | ${tags.join(" · ")}` : ""}]${brief}`,
      );
    }

    const declaredEdits = waves.flatMap((w) =>
      (w.outOfScopeJustifications ?? []).map((j) => ({
        waveKey: w.waveKey || `w${w.seq}`,
        ...j,
      })),
    );
    if (declaredEdits.length > 0) {
      lines.push(`- Declared Out-of-Scope Architectural Edits (${declaredEdits.length}):`);
      for (const item of declaredEdits.slice(0, 8)) {
        lines.push(
          `  - [${item.waveKey}/${item.category}] \`${item.file}\`: ${item.reason.slice(0, 140)}`,
        );
      }
      if (declaredEdits.length > 8) {
        lines.push(`  - ... (+${declaredEdits.length - 8} more)`);
      }
    }

    const typeEscapes = waves.flatMap((w) =>
      (w.diffGuard?.violations ?? [])
        .filter((v) => v.ruleId === "type-escape-added")
        .map((v) => `${v.file}${v.line ? `:${v.line}` : ""}`),
    );
    if (typeEscapes.length > 0) {
      lines.push(
        `- Type-Escape Signals (\`as unknown as\` / \`as any\`): ${Array.from(new Set(typeEscapes)).slice(0, 6).join(", ")}`,
      );
    }

    const focus = run.parentReviewFocus ?? [];
    if (focus.length > 0) {
      lines.push(`- Active Architectural Focus (${focus.length}): ${focus.slice(0, 4).join(" ; ").slice(0, 260)}`);
    }

    if (includeDeliveryDetails) {
      const openBlocking = listBlockingFindings(findings).length;
      const waivedCount = findings.filter((f) => f.status === "waived").length;
      const fixedCount = findings.filter((f) => f.status === "fixed").length;
      lines.push(
        `- Findings: open P0/P1=${openBlocking} | fixed=${fixedCount} | waived=${waivedCount} | Settled Decisions=${settledDecisions.length}`,
      );
      if (run.milestoneGate) {
        lines.push(
          `- Milestone Gate: ${run.milestoneGate.passed && !run.milestoneGate.treeTampered ? "PASSED" : "FAILED"} (${run.milestoneGate.results.length} check(s))`,
        );
      }
    }
    return lines;
  }

  function shouldPauseForMilestoneOversight(params: {
    readonly run: RunRecord;
    readonly waves: readonly WaveRecord[];
    readonly eff: EfficiencyConfig;
    readonly settings: GlobalSettings;
  }): boolean {
    const { run, waves, eff, settings } = params;
    if (!run.originThreadId) return false;
    if (settings.parentMilestoneNotifications === "off") return false;
    if (eff.parentMilestoneReviewMode !== "checkpoint") return false;
    if (run.track === "lite") return false;
    if (run.reviewRound > 0) return false;
    if (run.stage !== "review" && run.stage !== "holdout_gate") return false;
    if ((run.parentOversightStatus ?? "none") !== "none") return false;
    return waves.length > 0 && waves.every((w) => w.status === "passed");
  }

  function shouldPauseForDeliverySignOff(params: {
    readonly run: RunRecord;
    readonly findings: readonly FindingRecord[];
    readonly eff: EfficiencyConfig;
    readonly settings: GlobalSettings;
  }): boolean {
    const { run, findings, eff, settings } = params;
    if (!run.originThreadId) return false;
    if (settings.parentMilestoneNotifications === "off") return false;
    if (run.stage !== "archive_commit") return false;
    if (hasBlockingFindings(findings)) return false;
    if (run.parentOversightStatus === "delivery_approved") return false;
    if (eff.parentDeliverySignOff === "off") return false;
    if (eff.parentDeliverySignOff === "non_lite" && run.track === "lite") return false;
    return true;
  }

  function resolveNotificationSenderThreadId(
    run: RunRecord,
    waves: readonly WaveRecord[],
    preferredThreadId?: string | null,
  ): string | null {
    const candidates = [
      preferredThreadId,
      run.activeThreadId,
      waves.find((w) => w.status === "failed" && w.threadId)?.threadId,
      waves.find((w) => w.status === "running" && w.threadId)?.threadId,
      store.getLatestRunThread(run.id)?.threadId,
    ];
    for (const cand of candidates) {
      const clean = cand?.trim() || null;
      if (clean && clean !== run.originThreadId) {
        return clean;
      }
    }
    return null;
  }

  function computePlanDraftNoticeKey(
    run: RunRecord,
    waves: readonly WaveRecord[],
  ): string {
    const planContentSig = JSON.stringify({
      summary: run.planSummary ?? "",
      ephemeralProfile: run.ephemeralProfile
        ? {
            difficultyTier: run.ephemeralProfile.difficultyTier,
            rationale: run.ephemeralProfile.rationale,
            profileOverrides: run.ephemeralProfile.profileOverrides,
            floorClamps: run.ephemeralProfile.floorClamps,
          }
        : null,
      waves: waves.map((w) => ({
        waveKey: w.waveKey,
        title: w.title,
        executionMode: w.executionMode,
        isolationHint: w.isolationHint ?? "auto",
        workerTier: w.workerTier ?? "standard",
        shapeReason: w.shapeReason ?? null,
        maxConcurrency: w.maxConcurrency,
        dependsOn: w.dependsOn,
        allowedScope: w.allowedScope,
        taskItems: w.taskItems,
        exemplars: w.exemplars,
        negativeCases: w.negativeCases,
        verifyCommands: w.verifyCommands,
      })),
    });
    // True SHA-256 content hash (no premise digit/hex normalization) so numeric/path revisions never collide.
    const planHash = createHash("sha256")
      .update(planContentSig)
      .digest("hex")
      .slice(0, 16);
    return `approval:plan:${planHash}`;
  }

  function buildMilestoneParentNotice(run: RunRecord): {
    readonly noticeKey: string;
    readonly kind: "completed" | "waiting_approval" | "blocked";
    readonly visibleText: string;
    readonly agentInstruction: string;
    readonly senderThreadId: string | null;
  } | null {
    const settings = store.getSettings();
    const leadAutonomy: ParentLeadAutonomyMode = settings.parentLeadAutonomy ?? "autonomous";
    const waves = store.listWaves(run.id);
    const findings = store.listFindings(run.id);
    const openBlockingCount = listBlockingFindings(findings).length;
    const pendingClarifications = store
      .listClarifications(run.id)
      .filter((c) => c.status === "pending");
    const pendingAmendments = store
      .listAmendments(run.id)
      .filter((a) => a.status === "pending");
    const pendingP0Waivers = findings.filter(
      (f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver",
    );
    const pendingArbitrations = findings.filter(
      (f) => f.status === "open" && f.disputeStatus === "disputed",
    );

    if (run.status === "completed") {
      const noticeKey = `completed:${run.commitSha ?? run.completedAt ?? "done"}`;
      const visibleLines = [
        `[Spec Harness · 交付完成]`,
        `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Track: \`${run.track}\``,
        `- Passed Waves: ${waves.filter((w) => w.status === "passed").length}/${waves.length} | Review Rounds: ${run.reviewRound} | Open P0/P1: ${openBlockingCount}`,
        run.commitSha
          ? `- Local Commit: \`${run.commitSha.slice(0, 12)}\` (archived cleanly; never pushed remotely)`
          : "- Archive completed (local commit skipped or clean tree).",
      ];
      return {
        noticeKey,
        kind: "completed",
        visibleText: visibleLines.join("\n"),
        agentInstruction:
          "Spec Harness agent directive (Touchpoint 3 — Final User Effect Inspection Report): Delivery is complete and no further automated action is running. Present a clear, user-facing acceptance report covering: (1) plain-language summary of delivered capabilities/modules, (2) concrete hands-on ways for the user to inspect or verify the live effect (exact commands, routes, or UI interactions), (3) verification backing (passed waves, gates, heterogeneous blind-review convergence, and any remaining P2/caveats), and (4) the local commit SHA (explicitly noting it is local-only and never pushed) — then ask whether the result looks good or if they want to refine or push.",
        senderThreadId: resolveNotificationSenderThreadId(run, waves),
      };
    }

    if (run.status === "waiting_approval") {
      if (pendingP0Waivers.length > 0) {
        const ids = pendingP0Waivers
          .map((f) => f.id)
          .sort()
          .join(",");
        const sigHash = createHash("sha256")
          .update(
            pendingP0Waivers
              .map((f) => `${f.id}:${f.pendingWaiverReason ?? ""}:${f.pendingWaiverAt ?? 0}`)
              .join("|"),
          )
          .digest("hex")
          .slice(0, 12);
        const primary = pendingP0Waivers[0];
        const p0Policy = store.getSettings().p0WaiverPolicy ?? "human_ui_only";
        const visibleLines = [
          `[Spec Harness · P0 豁免待人类确认 (${pendingP0Waivers.length})]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          primary
            ? `- Finding \`${primary.id}\` (P0/${primary.dimension}${primary.file ? ` @ ${primary.file}${primary.line ? `:${primary.line}` : ""}` : ""}): ${primary.title}`
            : "",
          primary?.detail ? `- Reviewer Defect: ${primary.detail.slice(0, 500)}` : "",
          primary?.disputeEvidence
            ? `- Counter-Evidence: ${primary.disputeEvidence.slice(0, 400)}`
            : "",
          primary?.pendingWaiverReason
            ? `- Proposed Waiver Reason: ${primary.pendingWaiverReason}`
            : "",
        ].filter(Boolean);
        return {
          noticeKey: `approval:p0_waiver:${ids}:${sigHash}`,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction:
            p0Policy === "ui_or_explicit_chat"
              ? "Spec Harness agent directive: P0 waiver guardrail is active (`ui_or_explicit_chat`). Summarize the P0 defect, counter-evidence, and proposed rationale clearly for the user. Only AFTER the user explicitly approves waiving this P0 defect in chat, call `finding.approve_p0_waiver` with `humanConfirmed: true` (or have the user click Approve/Reject in Spec Harness Workbench / Thread Sidebar). If rejected, call `finding.reject_p0_waiver`."
              : "Spec Harness agent directive: P0 waiver guardrail is active (`human_ui_only`). Summarize the P0 defect, counter-evidence, and your recommendation clearly for the user, and direct them to click Approve or Reject in the Spec Harness Workbench or Thread Sidebar. Do NOT attempt to bypass or weaken p0WaiverPolicy.",
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      if (pendingArbitrations.length > 0) {
        const p0Policy = store.getSettings().p0WaiverPolicy ?? "human_ui_only";
        const ids = pendingArbitrations
          .map((f) => f.id)
          .sort()
          .join(",");
        const sigHash = createHash("sha256")
          .update(
            pendingArbitrations
              .map(
                (f) =>
                  `${f.id}:${f.disputeCategory ?? ""}:${f.disputedAt ?? 0}:${f.disputeEvidence ?? ""}`,
              )
              .join("|"),
          )
          .digest("hex")
          .slice(0, 12);
        const primary = pendingArbitrations[0];
        const isSplit = primary?.disputeCategory === "panel_split";
        const visibleLines = [
          isSplit
            ? `[Spec Harness · 异构双审分歧，待单轮仲裁 (${pendingArbitrations.length})]`
            : `[Spec Harness · Review 误报申诉，待单轮仲裁 (${pendingArbitrations.length})]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          primary
            ? `- Finding \`${primary.id}\` (${primary.severity}/${primary.dimension}${primary.file ? ` @ ${primary.file}${primary.line ? `:${primary.line}` : ""}` : ""}): ${primary.title}`
            : "",
          primary?.detail ? `- Reviewer Claim: ${primary.detail.slice(0, 500)}` : "",
          primary?.disputeCategory ? `- Dispute Category: \`${primary.disputeCategory}\`` : "",
          primary?.disputeRebuttal ? `- Rebuttal: ${primary.disputeRebuttal.slice(0, 400)}` : "",
          primary?.disputeEvidence ? `- Evidence: ${primary.disputeEvidence.slice(0, 600)}` : "",
        ].filter(Boolean);
        return {
          noticeKey: `approval:arbitration:${ids}:${sigHash}`,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction: `Spec Harness agent directive: Act as single-round arbitrator using original user intent, Settled Decisions, and real codebase evidence. For each disputed finding: call \`finding.uphold\` (with concrete fix guidance) if the reviewer is right, OR \`finding.waive\` (with evidence-backed rationale) if it is a confirmed false positive / settled design trade-off. Note: current p0WaiverPolicy is \`${p0Policy}\`${p0Policy === "human_ui_only" ? " (waiving P0 automatically creates a human UI confirmation gate rather than taking immediate effect)" : " (waiving P0 requires explicit user confirmation before setting humanConfirmed: true)"}. Do NOT edit repository code manually in this parent thread.`,
          senderThreadId: resolveNotificationSenderThreadId(
            run,
            waves,
            primary?.disputeByThreadId,
          ),
        };
      }

      if (pendingClarifications.length > 0) {
        const ids = pendingClarifications
          .map((c) => c.id)
          .sort()
          .join(",");
        const primary = pendingClarifications[0];
        const opts = primary
          ? primary.options
              .map(
                (o) =>
                  `  - ${o.label}${o.recommended ? " (Recommended)" : ""}${o.description ? `: ${o.description}` : ""}`,
              )
              .join("\n")
          : "";
        const visibleLines = [
          `[Spec Harness · 需确认需求歧义 (${pendingClarifications.length})]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          primary ? `- Clarification \`${primary.id}\`: ${primary.question}` : "",
          primary?.context ? `- Context: ${primary.context}` : "",
          opts ? `- Options:\n${opts}` : "",
        ].filter(Boolean);
        return {
          noticeKey: `approval:clarify:${ids}`,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction: `Spec Harness agent directive (Tech Lead Clarification Triage): First check this parent conversation's Touchpoint 1 discussion history and OpenSpec. (1) If the user ALREADY explicitly decided this question earlier in this thread, answer immediately via \`bb spec-harness clarify answer ${run.id} --id ${primary?.id ?? "<clarificationId>"} --answer "<settled choice>" --json\` or \`spec_harness_call({ action: "clarify.answer", params: { runId: "${run.id}", clarificationId: "${primary?.id ?? "<clarificationId>"}", answer: "<settled choice>", lockAsSettledDecision: true } })\` citing the prior user decision — do NOT re-ask the user. (2) ONLY if this is a genuinely NEW, unaddressed product, UX, external API, or compatibility ambiguity, present the options clearly to the user and submit \`clarify.answer\` after they decide. Do NOT implement repository code manually in this parent thread.`,
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      if (pendingAmendments.length > 0) {
        const ids = pendingAmendments
          .map((a) => a.id)
          .sort()
          .join(",");
        const primary = pendingAmendments[0];
        const proposingWave = primary?.waveId
          ? waves.find((w) => w.id === primary.waveId) ?? null
          : null;
        const scopeList = primary?.scopeAdditions?.length
          ? primary.scopeAdditions.join(", ")
          : null;
        const visibleLines = [
          `[Spec Harness · 申请修订 Spec (${pendingAmendments.length})]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          primary ? `- Amendment \`${primary.id}\` on \`${primary.targetFile}\`: ${primary.reason}` : "",
          scopeList
            ? `- Requested Scope Expansion (${primary?.targetWaveKey || proposingWave?.waveKey || "active wave"}): ${scopeList}`
            : "",
          primary?.proposedChange ? `- Proposed Change: ${primary.proposedChange}` : "",
        ].filter(Boolean);
        return {
          noticeKey: `approval:amendment:${ids}`,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction:
            leadAutonomy === "autonomous"
              ? "Spec Harness agent directive (Tech Lead Amendment Triage — parentLeadAutonomy=autonomous): Classify this proposed amendment against the user's settled requirements. (1) Mechanical / Scope-Alignment Amendment (100% consistent with approved requirements, no external behavior/contract change, no requirement cuts, and zero Tier-1 protectedGlobs edits — e.g., adding a missed consumer test file to allowedScope or correcting a stale symbol/path in tasks.md): audit briefly and autonomously call `amendment.approve` (passing `applyScopeAdditions` / `targetWaveKey` and an explicit audit `note`) or `amendment.reject` if invalid, without interrupting the user. (2) Material Requirement / Contract / Scope-Creep Amendment (alters user-visible behavior, compromises settled requirements, expands product scope, or touches protected gates): summarize the trade-off clearly for the user and await their explicit decision before calling `amendment.approve` or `amendment.reject`. Do NOT edit repository code manually in this parent thread."
              : "Spec Harness agent directive (parentLeadAutonomy=conservative): Summarize this proposed spec amendment (and any requested allowedScope expansion) for the user and await their explicit decision, then call `amendment.approve` (optionally passing `applyScopeAdditions` / `targetWaveKey` to atomically expand the wave's allowedScope) or `amendment.reject`. Do NOT edit repository code manually in this parent thread.",
          senderThreadId: resolveNotificationSenderThreadId(
            run,
            waves,
            proposingWave?.threadId,
          ),
        };
      }

      if (run.parentOversightStatus === "awaiting_delivery_signoff") {
        const settledDecisions = store.listSettledDecisions(run.id);
        const digestLines = buildCompactArchitecturalDigestLines({
          run,
          waves,
          findings,
          settledDecisions,
          includeDeliveryDetails: true,
        });
        const sigHash = createHash("sha256")
          .update(
            `${run.reviewRound}:${run.parentOversightUpdatedAt ?? run.updatedAt}:${findings.length}:${(run.parentReviewFocus ?? []).length}`,
          )
          .digest("hex")
          .slice(0, 12);
        return {
          noticeKey: `approval:delivery_signoff:${sigHash}`,
          kind: "waiting_approval",
          visibleText: [
            `[Spec Harness · 主线程最终交付终验待签收]`,
            ...digestLines,
          ].join("\n"),
          agentInstruction: `Spec Harness agent directive (Chief Architect Final Delivery Sign-Off): Blind Review and verification gates have passed. Perform a lightweight final check against the original user requirements and audit checklist (inspect targeted files read-only ONLY if any summary/out-of-scope/type-escape signal looks suspicious; do NOT edit repository files directly). If every requirement was resolved cleanly via proper architecture (no bypassed layers, no mutated read-only check scripts, no unaddressed P0/P1 items), call \`oversight.approve_delivery\` with a brief sign-off \`note\` so Spec Harness archives and creates the local commit. When \`oversight.approve_delivery\` returns \`status: "completed"\` (with \`commitSha\`), Host suppresses any duplicate completion echo — immediately deliver the final **Touchpoint 3 User Effect Inspection Report** in THIS SAME reply (plain-language summary of delivered capabilities, concrete commands/UI steps for the user to inspect the live effect, gate & blind-review summary + any residual P2 caveats, and the local \`commitSha\` noting it is local-only and never pushed; ask if they want to push or refine). If you find any genuine gap or dirty workaround instead, call \`oversight.request_remediation\` with concrete P0/P1 finding(s) to route back into remediation.`,
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      if (run.parentOversightStatus === "awaiting_milestone_review") {
        const settledDecisions = store.listSettledDecisions(run.id);
        const digestLines = buildCompactArchitecturalDigestLines({
          run,
          waves,
          findings,
          settledDecisions,
          includeDeliveryDetails: false,
        });
        const sigHash = createHash("sha256")
          .update(
            `${run.stage}:${run.parentOversightUpdatedAt ?? run.updatedAt}:${waves.map((w) => `${w.id}:${w.updatedAt}`).join("|")}`,
          )
          .digest("hex")
          .slice(0, 12);
        return {
          noticeKey: `approval:milestone_review:${sigHash}`,
          kind: "waiting_approval",
          visibleText: [
            `[Spec Harness · 主线程里程碑架构复核待放行]`,
            ...digestLines,
          ].join("\n"),
          agentInstruction: `Spec Harness agent directive (Chief Architect Milestone Review): All implementation waves are complete before Blind Review. Review this compact architectural digest (out-of-scope justifications, type-escape warnings, and wave summaries; inspect targeted files read-only only if something looks off — do NOT edit repository code directly). Call \`oversight.approve_milestone\` (optionally passing \`reviewFocus: string[]\` to pin mandatory checks straight into the Blind Review Panel) if architecture is sound, OR call \`oversight.request_remediation\` with concrete P0/P1 finding(s) if you spot a dirty workaround, layer bypass, or weakened read-only check script.`,
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      if (run.stage === "plan" && run.planStatus === "draft") {
        const planNoticeKey = computePlanDraftNoticeKey(run, waves);
        const priorRejections = store.countEventKind(run.id, "plan.rejected");
        const planRevisionRound = priorRejections + 1;
        const waveLines = waves
          .map(
            (w) =>
              `  - \`${w.waveKey || `w${w.seq}`}\` [${w.executionMode}${w.isolationHint && w.isolationHint !== "auto" ? `/${w.isolationHint}` : ""}${w.workerTier === "strong" ? "/strong" : ""}${w.dependsOn.length ? ` after ${w.dependsOn.join(",")}` : ""}]: ${w.title}${w.allowedScope.length ? ` (scope: ${w.allowedScope.join(", ")})` : ""}`,
          )
          .join("\n");
        const ep = run.ephemeralProfile ?? null;
        const epSummaryLine = ep
          ? `- Ephemeral Profile: tier=\`${ep.difficultyTier}\` (${ep.source}) — ${ep.rationale.slice(0, 220)}${ep.floorClamps.length ? ` [Safety Floor clamped: ${ep.floorClamps.join("; ")}]` : ""}`
          : "";
        const visibleLines = [
          `[Spec Harness · Wave DAG 待审批]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Track: \`${run.track}\`${run.entryMode === "auto" ? " (auto)" : ""} | Waves: ${waves.length}${priorRejections > 0 ? ` | Plan Revision: #${planRevisionRound}` : ""}`,
          epSummaryLine,
          run.planSummary ? `- Summary: ${run.planSummary}` : "",
          waveLines ? `- Planned DAG:\n${waveLines}` : "",
        ].filter(Boolean);
        return {
          noticeKey: planNoticeKey,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction: `Spec Harness agent directive (Two-Step Tech Lead Pre-Audit -> Touchpoint 2 User Blueprint Approval | Plan Revision #${planRevisionRound}): Step 1 (Critical Pre-Audit BEFORE bothering the user): Audit this Wave DAG, ephemeral workflow profile, and per-wave standard/strong tiering against Touchpoint 1 settled requirements (check 100% requirement coverage, test files & compile-time callers in allowedScope, safe serial/parallel/isolation split, accurate workerTier, and no missing constraints). ${planRevisionRound <= 2 ? "If you spot glaring omissions or structural flaws, autonomously call `plan.reject` with surgical revision feedback BEFORE troubling the user (auto-rejection cap: 2 rounds)." : "You have already reached 2+ planner revisions — do NOT loop further with `plan.reject`; instead craft the clean revised `waves[]` yourself (optionally saving via `plan.update_draft` or applying on `plan.approve`)."} Step 2 (Touchpoint 2 Approval): Once the blueprint passes your audit, present a concise, human-readable Execution Blueprint (what each wave does, parallelism/isolation, model tiering, ephemeral rigor & safety floor, verification gates) plus your audit verdict, and ask the user to approve starting execution. Once approved, call \`plan.approve\` (passing updated \`waves[]\` / \`ephemeralProfile\` directly if tweaked). For draft tweaks without spawning a planner thread, use \`plan.update_draft\` rather than \`plan.reject\`. Do NOT implement repository code manually in this parent thread.`,
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      const fallbackHash = computePremiseHash(run.stage, run.blockedReason ?? "waiting_approval");
      return {
        noticeKey: `approval:${run.stage}:${fallbackHash}`,
        kind: "waiting_approval",
        visibleText: [
          `[Spec Harness · 需要审批]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          run.blockedReason ? `- Reason: ${run.blockedReason}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        agentInstruction:
          'Spec Harness agent directive: Inspect via `bb spec-harness status` / `spec_harness_call({ action: "status" })` and ask the user how to proceed. Do NOT implement repository code manually in this parent thread.',
        senderThreadId: resolveNotificationSenderThreadId(run, waves),
      };
    }

    if (run.status === "blocked" || run.status === "failed") {
      const failedWaves = waves.filter((w) => w.status === "failed");
      const failedKeys = failedWaves.map((w) => w.waveKey || `w${w.seq}`).join(",");
      const reasonHash = computePremiseHash(
        run.stage,
        `${run.blockedReason ?? run.status}:${failedKeys}`,
      );
      const nextHint = deriveRunNextHint({
        run,
        waves,
        openBlockingCount,
        pendingAmendmentsCount: pendingAmendments.length,
        pendingClarificationsCount: pendingClarifications.length,
        pendingArbitrationsCount: pendingArbitrations.length,
        pendingP0WaiversCount: pendingP0Waivers.length,
      });
      const handoffWarnLine =
        (run.handoffCount ?? 0) >= HANDOFF_CLIFF_WARNING_THRESHOLD
          ? `- Handoff Cliff Warning: ${run.handoffCount} thread hand-offs reached (>= ${HANDOFF_CLIFF_WARNING_THRESHOLD}); prefer diagnosing & replanning (\`wave.replan_slice\`) over blind retries.`
          : "";
      const visibleLines = [
        `[Spec Harness · 运行阻塞 (${run.status})]`,
        `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
        run.blockedReason ? `- Reason: ${run.blockedReason}` : "",
        failedKeys ? `- Failed Wave(s): ${failedKeys}` : "",
        handoffWarnLine,
        run.activeThreadId ? `- Active Stage Thread: @thread:${run.activeThreadId}` : "",
        `- Suggested Next Action: ${nextHint}`,
      ].filter(Boolean);
      return {
        noticeKey: `${run.status}:${run.stage}:${reasonHash}`,
        kind: "blocked",
        visibleText: visibleLines.join("\n"),
        agentInstruction:
          "Spec Harness agent directive (Chief Architect First-Line Recovery vs Human Escalation): Diagnose WHY the wave or gate blocked before reacting. (1) Autonomous First-Line Technical Recovery (execute directly without waking the user when safe & non-destructive): if a slice brief was underspecified, mis-scoped, or hit 2-strike / complex-shape failure (and replanCount < 2), execute `wave.replan_slice` (concrete `diagnosis`, revised brief, `workerTier: 'strong'`, or `splitIntoWaves` into 2–3 slices); if a worker took an architectural shortcut or weakened gates, file concrete defects via `oversight.request_remediation` or pin checks via `oversight.add_focus`; if a model/provider is failing or rate-limited, call `run.switch_model`; if a wave merely missed a non-protected file, call `wave.expand_scope`; if a transient issue cleared, call `run.resume`. Prefer per-run `run.update_options` over mutating global settings. (2) Escalate to Human ONLY when: repeated autonomous recovery still fails, a hard budget cap is reached, destructive action is needed (`run.rollback`, `run.delete`, `wave.cleanup(force: true)`), dirty integration git state requires human choice (e.g., uncommitted tracked edits), or external credentials/host tooling are broken. Never bypass Spec Harness gates manually.",
        senderThreadId: resolveNotificationSenderThreadId(
          run,
          waves,
          failedWaves[0]?.threadId,
        ),
      };
    }

    return null;
  }

  function buildProgressHeartbeatNotice(
    run: RunRecord,
    settings: GlobalSettings,
    now: number,
  ): {
    readonly noticeKey: string;
    readonly kind: "progress";
    readonly visibleText: string;
    readonly agentInstruction: string;
    readonly senderThreadId: string | null;
  } | null {
    const intervalMin = settings.parentProgressHeartbeatMin ?? 0;
    if (intervalMin <= 0) return null;
    if (run.status !== "running" && run.status !== "waiting_agent") return null;
    const lastBeat = run.lastParentProgressAt ?? run.startedAt;
    if (now - lastBeat < intervalMin * 60_000) return null;

    const waves = store.listWaves(run.id);
    const passedCount = waves.filter((w) => w.status === "passed").length;
    const runningKeys = waves
      .filter((w) => w.status === "running")
      .map((w) => w.waveKey || `w${w.seq}`);
    const effBudget = resolveEffectiveBudget(settings.budget, run.optionsOverride);
    const activeMin = Math.floor(computeActiveDurationMs(run, now) / 60_000);
    const visibleText = [
      `[Spec Harness · 进度心跳]`,
      `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\` | Waves: ${passedCount}/${waves.length}${runningKeys.length ? ` (running: ${runningKeys.join(", ")})` : ""} | Active: ${activeMin}m/${effBudget.maxDurationMin}m`,
    ].join("\n");
    return {
      noticeKey: `progress:${run.stage}:${passedCount}:${Math.floor(now / 60_000)}`,
      kind: "progress",
      visibleText,
      agentInstruction:
        "Spec Harness agent directive (progress heartbeat only): Reply with at most ONE short progress line acknowledging the run is advancing normally, then stop and return to idle immediately. Do NOT call any tools or modify settings.",
      senderThreadId: resolveNotificationSenderThreadId(run, waves),
    };
  }

  function buildAdvisoryOversightNotice(
    run: RunRecord,
    reason: string,
    settings: GlobalSettings,
  ): {
    readonly noticeKey: string;
    readonly kind: "advisory";
    readonly visibleText: string;
    readonly agentInstruction: string;
    readonly senderThreadId: string | null;
  } | null {
    if (run.status !== "running" && run.status !== "waiting_agent") return null;
    const project = store.getProject(run.projectKey);
    const eff = resolveEffectiveEfficiency(
      settings.efficiency,
      project?.efficiencyOverride,
      run.optionsOverride?.efficiency,
    );
    if (eff.parentMilestoneReviewMode !== "advisory") return null;

    const waves = store.listWaves(run.id);
    if (waves.length === 0) return null;

    const hasWaveRiskSignal = (w: WaveRecord): boolean =>
      (w.outOfScopeJustifications?.length ?? 0) > 0 ||
      Boolean(
        w.diffGuard?.violations.some(
          (v) => v.severity === "warn" && v.ruleId !== "out-of-scope-justified",
        ),
      ) ||
      w.scopeJudgeStatus === "approved" ||
      w.scopeJudgeStatus === "rejected" ||
      (w.replanCount ?? 0) > 0;

    // Risk-Signal-Only Advisory: stay 100% silent on clean runs with zero risk signals;
    // only wake the parent thread for non-blocking architectural check-ins when a wave actually
    // exhibited declared out-of-scope edits, Diff Guard warnings, scope judge review, or replanning.
    const isPreReviewTransition =
      reason === "stage.transition" &&
      run.reviewRound === 0 &&
      (run.stage === "review" || run.stage === "holdout_gate") &&
      waves.every((w) => w.status === "passed") &&
      waves.some(hasWaveRiskSignal);

    const riskyMergedWaves =
      reason === "wave.merged"
        ? waves.filter((w) => w.status === "passed" && w.mergeStatus === "merged" && hasWaveRiskSignal(w))
        : [];

    if (!isPreReviewTransition && riskyMergedWaves.length === 0) return null;

    const sig = isPreReviewTransition
      ? `pre_review:${waves.map((w) => `${w.id}:${w.updatedAt}`).join(",")}`
      : `wave_risk:${riskyMergedWaves.map((w) => `${w.id}:${w.updatedAt}`).join(",")}`;
    const noticeKey = `advisory:${run.id}:${createHash("sha256").update(sig).digest("hex").slice(0, 12)}`;
    if (sentAdvisoryNoticeKeys.has(noticeKey)) return null;

    const findings = store.listFindings(run.id);
    const settledDecisions = store.listSettledDecisions(run.id);
    const digestLines = buildCompactArchitecturalDigestLines({
      run,
      waves: isPreReviewTransition ? waves : riskyMergedWaves,
      findings,
      settledDecisions,
      includeDeliveryDetails: false,
    });
    const title = isPreReviewTransition
      ? "[Spec Harness · 架构巡检简报（全波次已完工，正在进入盲审）]"
      : "[Spec Harness · 架构巡检简报（含越界申报或类型逃逸信号）]";

    return {
      noticeKey,
      kind: "advisory",
      visibleText: [title, ...digestLines].join("\n"),
      agentInstruction: `Spec Harness agent directive (Non-Blocking Architectural Check-in): The pipeline is NOT paused. Quickly sanity-check this compact architectural digest against original intent & layering standards. If everything looks clean, reply with at most ONE short line and return to idle immediately. ONLY if you spot an architectural shortcut (e.g., raw SQL bypassing DB repositories, mutated read-only check scripts, or unjustified type escapes), call \`oversight.add_focus\` to pin mandatory checks straight into the Blind Review Panel, or \`oversight.request_remediation\` to file blocking P0/P1 finding(s). Do NOT edit repository code directly in this parent thread.`,
      senderThreadId: resolveNotificationSenderThreadId(
        run,
        waves,
        riskyMergedWaves[0]?.threadId,
      ),
    };
  }

  function maybeNotifyOriginParent(runId: string, reason: string): void {
    if (
      reason === "run.deleted" ||
      reason === "parent.notified" ||
      reason === "parent.notify_failed" ||
      reason === "parent.notify_skipped"
    ) {
      return;
    }
    const run = store.getRun(runId);
    if (!run?.originThreadId) return;
    const settings = store.getSettings();
    const milestone = buildMilestoneParentNotice(run);
    // Leaving a milestone state (e.g. back to running/waiting_agent/paused after rejectPlan/resumeRun)
    // clears the dedup sentinel so a subsequent revised plan or repeat blocker notifies cleanly.
    if (!milestone && run.lastParentNoticeKey !== null) {
      store.setRunLastParentNoticeKey(run.id, null);
    }
    // Once a run persisted `originThreadId`, respect the run's binding decision even if global
    // `bindOriginParentThread` was later toggled off; only notification mode is read dynamically.
    if (settings.parentMilestoneNotifications !== "milestones") {
      return;
    }

    const isProgressTrigger =
      reason === "stage.transition" ||
      reason === "wave.merged" ||
      reason === "wave.in_place_submitted" ||
      reason === "review.vote_received" ||
      reason === "wave.liveness_progressed" ||
      reason === "heartbeat.tick";
    const advisory =
      !milestone && (reason === "wave.merged" || reason === "stage.transition")
        ? buildAdvisoryOversightNotice(run, reason, settings)
        : null;
    const built =
      milestone ??
      advisory ??
      (isProgressTrigger ? buildProgressHeartbeatNotice(run, settings, Date.now()) : null);
    if (!built) return;
    if (built.kind === "completed" && suppressCompletedEchoRunIds.has(runId)) {
      store.setRunLastParentNoticeKey(run.id, built.noticeKey);
      store.appendEvent({
        runId: run.id,
        kind: "parent.notify_skipped",
        stage: run.stage,
        message: `Suppressed self-echo completed notification for origin parent thread ${run.originThreadId} (already returned synchronously via oversight.approve_delivery).`,
        payload: { originThreadId: run.originThreadId, noticeKey: built.noticeKey, reason: "self_echo_suppressed" },
      });
      return;
    }
    if (built.kind !== "progress" && built.kind !== "advisory" && run.lastParentNoticeKey === built.noticeKey) {
      return;
    }
    if (built.kind === "advisory") {
      sentAdvisoryNoticeKeys.add(built.noticeKey);
    }

    const flightKey =
      built.kind === "progress" ? `${run.id}::progress` : `${run.id}::${built.noticeKey}`;
    if (inFlightParentNotices.has(flightKey)) return;
    inFlightParentNotices.add(flightKey);

    const originThreadId = run.originThreadId;
    const maxAttempts = built.kind === "progress" || built.kind === "advisory" ? 1 : 3;
    const task = (async () => {
      try {
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          if (attempt > 0) {
            const keepGoing = await sleepCancellable(parentNoticeRetryBaseMs * attempt);
            if (!keepGoing || disposed) return;
            const freshRun = store.getRun(run.id);
            if (!freshRun?.originThreadId || freshRun.originThreadId !== originThreadId) return;
            if (freshRun.lastParentNoticeKey === built.noticeKey) return;
            const freshSettings = store.getSettings();
            if (freshSettings.parentMilestoneNotifications !== "milestones") return;
            const freshBuilt = buildMilestoneParentNotice(freshRun);
            if (!freshBuilt || freshBuilt.noticeKey !== built.noticeKey) return;
          }

          let parentMode: "auto" | "queue-if-active" = "auto";
          try {
            const parentThread = await bb.sdk.threads.get({ threadId: originThreadId });
            if (parentThread.deletedAt != null || parentThread.archivedAt != null) {
              await withRunLock(run.id, async () => {
                const latestRun = store.getRun(run.id);
                if (!latestRun || latestRun.originThreadId !== originThreadId) return;
                const latestMilestone = buildMilestoneParentNotice(latestRun);
                if (
                  built.kind !== "progress" &&
                  built.kind !== "advisory" &&
                  latestMilestone?.noticeKey === built.noticeKey
                ) {
                  store.setRunLastParentNoticeKey(run.id, built.noticeKey);
                }
                const ts = Date.now();
                if (latestRun.status === "waiting_approval") {
                  const archivedHint =
                    "Origin parent thread was archived or deleted; review and approve directly in Spec Harness Workbench or CLI.";
                  const currentReason = latestRun.blockedReason?.trim() ?? "";
                  const nextBlockedReason = currentReason.includes(
                    "Origin parent thread was archived or deleted",
                  )
                    ? currentReason
                    : hasPendingParentOversight(latestRun) || !currentReason
                      ? archivedHint
                      : `${currentReason} (${archivedHint})`;
                  store.updateRun({
                    ...latestRun,
                    blockedReason: nextBlockedReason,
                    updatedAt: ts,
                  });
                  try {
                    bb.realtime.publish(SPEC_HARNESS_RUN_CHANNEL, {
                      runId: run.id,
                      reason: "parent.notify_skipped",
                      updatedAt: ts,
                    });
                  } catch {
                    // Ignore realtime errors during teardown
                  }
                }
                store.appendEvent({
                  runId: run.id,
                  kind: "parent.notify_skipped",
                  stage: latestRun.stage,
                  message: `Skipped parent milestone notification (${built.kind}): origin thread ${originThreadId} is deleted or archived.`,
                  payload: { originThreadId, noticeKey: built.noticeKey },
                });
              });
              return;
            }
            parentMode = parentThread.status === "active" ? "queue-if-active" : "auto";
          } catch {
            if (attempt + 1 < maxAttempts) {
              continue;
            }
            // Exhausted retries on transient lookup error: leave lastParentNoticeKey unset so later events can retry.
            store.appendEvent({
              runId: run.id,
              kind: "parent.notify_skipped",
              stage: run.stage,
              message: `Skipped parent milestone notification (${built.kind}): origin thread ${originThreadId} is temporarily unreachable after ${maxAttempts} attempt(s).`,
              payload: { originThreadId, noticeKey: built.noticeKey, attempts: maxAttempts },
            });
            return;
          }

          const inputParts: Array<{
            readonly type: "text";
            readonly text: string;
            readonly mentions: never[];
            readonly visibility?: "agent-only";
          }> = [{ type: "text", text: built.visibleText, mentions: [] }];
          if (built.agentInstruction) {
            inputParts.push({
              type: "text",
              text: built.agentInstruction,
              mentions: [],
              visibility: "agent-only",
            });
          }

          try {
            let actualSenderThreadId: string | null = built.senderThreadId;
            try {
              await bb.sdk.threads.send({
                threadId: originThreadId,
                mode: parentMode,
                originPluginId: "spec-harness",
                ...(actualSenderThreadId ? { senderThreadId: actualSenderThreadId } : {}),
                input: inputParts,
              });
            } catch (sendErr) {
              // P2-9: Whenever sending with senderThreadId fails (deleted/archived/invalid/unsupported
              // regardless of server error wording), fall back once without senderThreadId while
              // preserving originPluginId + visibility:"agent-only" split.
              if (actualSenderThreadId) {
                actualSenderThreadId = null;
                await bb.sdk.threads.send({
                  threadId: originThreadId,
                  mode: parentMode,
                  originPluginId: "spec-harness",
                  input: inputParts,
                });
              } else {
                throw sendErr;
              }
            }
            const sentAt = Date.now();
            if (built.kind !== "progress" && built.kind !== "advisory") {
              store.setRunLastParentNoticeKey(run.id, built.noticeKey);
            }
            store.setRunLastParentProgressAt(run.id, sentAt);
            store.appendEvent({
              runId: run.id,
              kind: "parent.notified",
              stage: run.stage,
              message: `Notified origin parent thread ${originThreadId} (${built.kind}${actualSenderThreadId ? ` via ${actualSenderThreadId}` : ""}).`,
              payload: {
                originThreadId,
                senderThreadId: actualSenderThreadId,
                kind: built.kind,
                noticeKey: built.noticeKey,
                ...(attempt > 0 ? { attempt: attempt + 1 } : {}),
              },
            });
            return;
          } catch (err) {
            if (attempt + 1 < maxAttempts) {
              continue;
            }
            // Exhausted retries on send error: leave lastParentNoticeKey unset so later events can retry.
            store.appendEvent({
              runId: run.id,
              kind: "parent.notify_failed",
              stage: run.stage,
              message: `Failed to notify origin parent thread ${originThreadId} after ${maxAttempts} attempt(s): ${err instanceof Error ? err.message : String(err)}`,
              payload: {
                originThreadId,
                kind: built.kind,
                noticeKey: built.noticeKey,
                attempts: maxAttempts,
              },
            });
            return;
          }
        }
      } finally {
        inFlightParentNotices.delete(flightKey);
      }
    })();

    pendingParentNotifications.add(task);
    void task.finally(() => {
      pendingParentNotifications.delete(task);
    });
  }

  function publishRunUpdate(runId: string, reason: string): void {
    try {
      bb.realtime.publish(SPEC_HARNESS_RUN_CHANNEL, {
        runId,
        reason,
        updatedAt: Date.now(),
      });
    } catch {
      // Ignore realtime errors during teardown
    }
    maybeNotifyOriginParent(runId, reason);
  }

  function publishSettingsUpdate(): void {
    try {
      bb.realtime.publish(SPEC_HARNESS_SETTINGS_CHANNEL, {
        updatedAt: Date.now(),
      });
    } catch {
      // Ignore realtime errors during teardown
    }
  }

  const unsubGateSignal = hostClient.experimental_onSignal("gateProgress", ({ payload }) => {
    try {
      bb.realtime.publish(SPEC_HARNESS_GATE_PROGRESS_CHANNEL, payload);
    } catch {
      // Ignore during teardown
    }
  });

  async function resolveDefaultHostId(): Promise<string> {
    const hosts = await bb.sdk.hosts.list();
    const active = hosts.find((h) => h.lifecycle.phase === "active") ?? hosts[0];
    if (!active) throw new Error("No BB host is currently connected.");
    return active.id;
  }

  async function listProviderCatalog(hostIdInput?: string | null): Promise<{
    readonly hostId: string | null;
    readonly providers: ProviderCatalogEntry[];
  }> {
    let hostId = hostIdInput ?? null;
    if (!hostId) {
      try {
        hostId = await resolveDefaultHostId();
      } catch {
        hostId = null;
      }
    }

    const providers = await bb.sdk.providers.list(hostId ? { hostId } : undefined);
    const entries: ProviderCatalogEntry[] = [];

    for (const provider of providers) {
      const permissionModes = asPermissionModes(provider.capabilities?.permissionModes);
      let models: ProviderCatalogEntry["models"] = [];
      let error: string | null = null;
      if (provider.available) {
        try {
          const opts = hostId
            ? await bb.sdk.providers.models({
                providerId: provider.id,
                hostId,
                preferCached: true,
              })
            : await bb.sdk.providers.models({
                providerId: provider.id,
                preferCached: true,
              });
          if (opts.modelLoadError) {
            error = opts.modelLoadError.detail ?? opts.modelLoadError.code;
          }
          models = (opts.models ?? []).map((m) => {
            const raw = m as Record<string, unknown>;
            const rawLevels = Array.isArray(raw.supportedReasoningEfforts)
              ? raw.supportedReasoningEfforts
              : [];
            const reasoningLevels = rawLevels
              .map((item) => {
                if (typeof item === "string") return item;
                if (item && typeof item === "object" && "reasoningEffort" in item) {
                  return String((item as { reasoningEffort: unknown }).reasoningEffort);
                }
                if (item && typeof item === "object" && "value" in item) {
                  return String((item as { value: unknown }).value);
                }
                return null;
              })
              .filter((v): v is string => Boolean(v));
            const rawTiers = Array.isArray(raw.supportedServiceTiers)
              ? raw.supportedServiceTiers
              : [];
            const serviceTiers = rawTiers
              .map((t) => (typeof t === "string" ? t : null))
              .filter((v): v is string => Boolean(v));
            return {
              model: m.model,
              displayName: m.displayName || m.model,
              description: m.description ?? "",
              isDefault: Boolean(m.isDefault),
              reasoningLevels,
              defaultReasoningLevel: m.defaultReasoningEffort || null,
              serviceTiers,
            };
          });
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }
      } else {
        error = "Provider unavailable on host";
      }

      entries.push({
        providerId: provider.id,
        name: provider.displayName || provider.id,
        available: Boolean(provider.available),
        permissionModes,
        models,
        error,
      });
    }

    return { hostId, providers: entries };
  }

  async function listAvailableSkills(input?: {
    readonly bbProjectId?: string | null;
    readonly environmentId?: string | null;
  }): Promise<AvailableSkillItem[]> {
    const skillsApi = (bb.sdk as { skills?: { list?: (args: { projectId: string; environmentId: string | null }) => Promise<{ skills: Array<{ id: string; name: string; description: string | null; filePath: string; scope: string; pluginId: string | null }> }> } }).skills;
    if (!skillsApi?.list) return [];

    let projectId = input?.bbProjectId?.trim() || null;
    if (!projectId) {
      try {
        const projects = await bb.sdk.projects.list();
        projectId = projects[0]?.id ?? null;
      } catch {
        projectId = null;
      }
    }
    if (!projectId) return [];

    try {
      const res = await skillsApi.list({
        projectId,
        environmentId: input?.environmentId ?? null,
      });
      const scopeRank = (scope: string): number => {
        if (scope.includes("project")) return 0;
        if (scope.includes("user")) return 1;
        if (scope === "plugin") return 2;
        return 3;
      };
      const byName = new Map<string, AvailableSkillItem>();
      for (const s of res.skills ?? []) {
        if (!s.name || s.name === "spec-harness") continue;
        const item: AvailableSkillItem = {
          id: s.id,
          name: s.name,
          description: s.description ?? null,
          filePath: s.filePath,
          scope: s.scope,
          pluginId: s.pluginId ?? null,
        };
        const prev = byName.get(s.name);
        if (!prev || scopeRank(item.scope) < scopeRank(prev.scope)) {
          byName.set(s.name, item);
        }
      }
      return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  }

  async function resolveMountedSkillsForStage(
    run: RunRecord,
    modelStage: ModelStage,
    settings: GlobalSettings,
    project: ProjectConfig | null,
  ): Promise<MountedSkillDirective[]> {
    const effective = resolveEffectiveStageSkills(settings.stageSkills, project);
    const configured =
      (effective[modelStage] ?? []).length > 0
        ? (effective[modelStage] ?? [])
        : modelStage === "worker_strong"
          ? (effective.worker ?? [])
          : [];
    if (configured.length === 0) return [];
    const available = await listAvailableSkills({
      bbProjectId: run.bbProjectId,
      environmentId: run.environmentId,
    });
    const byName = new Map(available.map((s) => [s.name, s]));
    const byId = new Map(available.map((s) => [s.id, s]));
    return configured.map((raw) => {
      const matched = byName.get(raw) ?? byId.get(raw) ?? null;
      return {
        name: matched?.name ?? raw,
        filePath: matched?.filePath ?? null,
        description: matched?.description ?? null,
      };
    });
  }

  async function resolveProjectContext(input: {
    readonly bbProjectId: string;
    readonly environmentId?: string | null;
  }): Promise<{
    readonly project: ProjectConfig;
    readonly environmentId: string | null;
    readonly environmentPath: string;
    readonly hostId: string;
    readonly openspecDetected: boolean;
    readonly openspecCliAvailable: boolean;
  }> {
    const bbProject = await bb.sdk.projects.get({ projectId: input.bbProjectId });
    const envs = await bb.sdk.environments.list({
      projectId: input.bbProjectId,
      limit: 100,
    });
    const chosenEnv =
      (input.environmentId ? envs.find((e) => e.id === input.environmentId) : null) ??
      envs.find((e) => e.path) ??
      envs[0] ??
      null;
    const defaultSource =
      bbProject.sources.find((s) => s.isDefault) ?? bbProject.sources[0] ?? null;

    const hostId =
      chosenEnv?.hostId ?? defaultSource?.hostId ?? (await resolveDefaultHostId());
    const environmentPath = chosenEnv?.path ?? defaultSource?.path ?? "";
    if (!environmentPath) {
      throw new Error(
        `Project "${bbProject.name}" has no resolvable filesystem checkout path.`,
      );
    }

    let gitCommonDir: string | null = null;
    let repositoryRoot: string | null = null;
    let remoteUrl: string | null = bbProject.gitRemoteUrl ?? null;
    let openspecDetected = false;
    let openspecCliAvailable = false;
    const settings = store.getSettings();

    try {
      const inspected = await hostClient.call(
        "inspectWorkspace",
        {
          cwd: environmentPath,
          specStorageMode: settings.specStorageMode,
          externalSpecsBaseDir: settings.externalSpecsBaseDir,
        },
        { hostId, timeoutMs: 15_000 },
      );
      gitCommonDir = inspected.commonDir;
      repositoryRoot = inspected.repositoryRoot;
      remoteUrl = inspected.remoteUrl ?? remoteUrl;
      openspecDetected = inspected.openspecDetected;
      openspecCliAvailable = inspected.openspecCliAvailable;
    } catch {
      // Fallback to BB metadata if host inspection fails transiently
    }

    const identity = computeProjectIdentity({
      bbProjectId: bbProject.id,
      bbProjectName: bbProject.name,
      bbProjectKind: bbProject.kind,
      gitRemoteUrl: remoteUrl,
      gitCommonDir,
      repositoryRoot,
      environmentPath,
    });

    const existing = store.getProject(identity.projectKey);
    const merged: ProjectConfig = {
      projectKey: identity.projectKey,
      displayName: existing?.displayName ?? identity.displayName,
      bbProjectId: bbProject.id,
      identitySource: identity.source,
      normalizedRemote: identity.normalizedRemote ?? existing?.normalizedRemote ?? null,
      commonDir: identity.commonDir ?? existing?.commonDir ?? null,
      workspacePath: identity.workspacePath ?? existing?.workspacePath ?? environmentPath,
      hostId,
      defaultEntryMode: existing?.defaultEntryMode ?? null,
      defaultTrack: existing?.defaultTrack ?? null,
      parallelIsolationOverride: existing?.parallelIsolationOverride ?? null,
      efficiencyOverride: existing?.efficiencyOverride ?? null,
      // Strictly preserve explicit user override; null follows external-first auto-resolution.
      openspecRoot: existing?.openspecRoot ?? null,
      fastGates: existing?.fastGates ?? [],
      milestoneGates: existing?.milestoneGates ?? [],
      antiGoodhartOverride: existing?.antiGoodhartOverride ?? null,
      cascadeOverrides: existing?.cascadeOverrides ?? {},
      stageSkillsOverrides: existing?.stageSkillsOverrides ?? {},
      updatedAt: Date.now(),
    };
    store.upsertProject(merged);

    return {
      project: merged,
      environmentId: chosenEnv?.id ?? null,
      environmentPath,
      hostId,
      openspecDetected,
      openspecCliAvailable,
    };
  }

  function buildOpenSpecHostInput(
    cwd: string,
    project: Pick<ProjectConfig, "projectKey" | "openspecRoot"> | null | undefined,
    override?: { readonly projectKey?: string; readonly openspecRoot?: string | null },
  ) {
    const settings = store.getSettings();
    return {
      cwd,
      projectKey: override?.projectKey ?? project?.projectKey ?? null,
      openspecRoot:
        override?.openspecRoot !== undefined
          ? override.openspecRoot
          : (project?.openspecRoot ?? null),
      specStorageMode: settings.specStorageMode,
      externalSpecsBaseDir: settings.externalSpecsBaseDir,
    };
  }

  async function listProjectChanges(input: {
    readonly bbProjectId: string;
    readonly environmentId?: string | null;
  }) {
    const resolved = await resolveProjectContext(input);
    const listed = await hostClient.call(
      "listOpenSpecChanges",
      buildOpenSpecHostInput(resolved.environmentPath, resolved.project),
      { hostId: resolved.hostId, timeoutMs: 15_000 },
    );
    const specLocation: SpecLocation = listed.specLocation ?? "external_managed";
    const isExternalSpec = listed.isExternalSpec ?? specLocation !== "in_repo";
    return {
      projectKey: resolved.project.projectKey,
      environmentId: resolved.environmentId,
      environmentPath: resolved.environmentPath,
      hostId: resolved.hostId,
      openspecDetected:
        Boolean(listed.openspecExists) || isExternalSpec || resolved.openspecDetected,
      openspecCliAvailable: resolved.openspecCliAvailable,
      openspecRoot: listed.openspecRoot ?? null,
      specLocation,
      isExternalSpec,
      changes: listed.changes,
    };
  }

  function buildRunSummary(run: RunRecord): RunSummary {
    const findings = store.listFindings(run.id);
    const openFindings = findings.filter((f) => f.status === "open");
    const openBlockingFindings = listBlockingFindings(findings).length;
    const pendingAmendments = store
      .listAmendments(run.id)
      .filter((a) => a.status === "pending").length;
    const pendingClarifications = store
      .listClarifications(run.id)
      .filter((c) => c.status === "pending").length;
    const pendingArbitrations = findings.filter(
      (f) => f.status === "open" && f.disputeStatus === "disputed",
    ).length;
    const pendingP0Waivers = findings.filter(
      (f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver",
    ).length;
    const awaitingParentOversight =
      run.status === "waiting_approval" && hasPendingParentOversight(run);
    const awaitingPlanApproval =
      run.stage === "plan" &&
      run.planStatus === "draft" &&
      run.status === "waiting_approval";
    const waves = store.listWaves(run.id);
    const wavesCompleted = waves.filter((w) => w.status === "passed").length;
    const now = Date.now();
    const isActive = run.status === "running" || run.status === "waiting_agent";
    // P2-R2-1: Materialize live activeDurationMs AND advance activeSince to `now` on the
    // read projection so any downstream computeActiveDurationMs(summary.run, t2) is strictly
    // idempotent (zero double-counting).
    const liveRun: RunRecord = {
      ...run,
      activeDurationMs: computeActiveDurationMs(run, now),
      activeSince: isActive ? now : null,
    };
    return {
      run: liveRun,
      openBlockingFindings,
      openTotalFindings: openFindings.length,
      pendingAmendments,
      pendingClarifications,
      pendingArbitrations,
      pendingP0Waivers,
      awaitingParentOversight,
      awaitingPlanApproval,
      wavesCompleted,
      wavesTotal: waves.length,
    };
  }

  async function getRunDetail(runId: string): Promise<RunDetail> {
    const rawRun = store.getRun(runId);
    if (!rawRun) throw new Error(`Spec Harness run not found: ${runId}`);
    const now = Date.now();
    const isActive = rawRun.status === "running" || rawRun.status === "waiting_agent";
    // P2-R2-1: Advance activeSince to `now` on the projected copy so subsequent
    // computeActiveDurationMs(detail.run, t2) calls add ONLY delta since `now`.
    const run: RunRecord = {
      ...rawRun,
      activeDurationMs: computeActiveDurationMs(rawRun, now),
      activeSince: isActive ? now : null,
    };
    const settings = store.getSettings();
    const project =
      store.getProject(run.projectKey) ?? {
        projectKey: run.projectKey,
        displayName: run.projectName,
        bbProjectId: run.bbProjectId,
        identitySource: "explicit-directory",
        normalizedRemote: null,
        commonDir: null,
        workspacePath: run.environmentPath,
        hostId: run.hostId,
        defaultTrack: null,
        openspecRoot: null,
        fastGates: [],
        milestoneGates: [],
        antiGoodhartOverride: null,
        cascadeOverrides: {},
        stageSkillsOverrides: {},
        updatedAt: run.updatedAt,
      };
    let holdouts: HoldoutSlot[] = [];
    try {
      const res = await hostClient.call(
        "listHoldouts",
        { projectKey: run.projectKey },
        { hostId: run.hostId, timeoutMs: 10_000 },
      );
      holdouts = res.slots;
    } catch {
      holdouts = [];
    }
    // P2-R1: Hydrate durable skippedStages from persistent column + indexed event fallback so
    // long runs (>100 events) never resurrect unrun spec_review / preflight / simplify in UI.
    const durableSkipped = new Set(run.skippedStages ?? []);
    if (store.hasEventKind(run.id, "spec_review.skipped")) {
      durableSkipped.add("spec_review");
    }
    if (store.hasEventKind(run.id, "simplify.skipped")) {
      durableSkipped.add("simplify");
    }
    const hydratedRun: RunRecord =
      durableSkipped.size !== (run.skippedStages?.length ?? 0)
        ? { ...run, skippedStages: Array.from(durableSkipped) }
        : run;
    return {
      run: hydratedRun,
      project,
      waves: store.listWaves(run.id),
      checkpoints: store.listCheckpoints(run.id),
      findings: store.listFindings(run.id),
      amendments: store.listAmendments(run.id),
      clarifications: store.listClarifications(run.id),
      settledDecisions: store.listSettledDecisions(run.id),
      reviewVotes: store.listReviewVotes(run.id),
      events: store.listEvents(run.id, 100),
      threads: store.listRunThreads(run.id),
      holdouts,
      modelHealth: store.listModelHealth(),
      effectiveCascades: resolveEffectiveCascades(settings.cascades, project),
      effectiveStageSkills: resolveEffectiveStageSkills(settings.stageSkills, project),
      budget: resolveEffectiveBudget(settings.budget, run.optionsOverride),
      effectiveEfficiency: resolveEffectiveEfficiency(
        settings.efficiency,
        project.efficiencyOverride,
        run.optionsOverride?.efficiency,
      ),
      p0WaiverPolicy: settings.p0WaiverPolicy ?? "human_ui_only",
    };
  }

  async function getDashboard(): Promise<DashboardData> {
    const settings = store.getSettings();
    const projects = store.listProjects();
    const runs = store.listRuns(50).map(buildRunSummary);
    const modelHealth = store.listModelHealth();
    const totalNeedsAttention = runs.reduce((acc, item) => {
      if (
        item.run.status === "blocked" ||
        item.run.status === "waiting_approval" ||
        item.run.status === "failed"
      ) {
        return acc + 1;
      }
      return (
        acc +
        item.pendingAmendments +
        item.pendingClarifications +
        (item.pendingArbitrations ?? 0) +
        (item.pendingP0Waivers ?? 0)
      );
    }, 0);

    const projectKeyByBbId = new Map<string, string>();
    for (const proj of projects) {
      if (proj.bbProjectId) {
        projectKeyByBbId.set(proj.bbProjectId, proj.projectKey);
      }
    }

    const bbProjects: BbProjectOption[] = [];
    const seenBbIds = new Set<string>();
    try {
      const sdkProjects = await bb.sdk.projects.list();
      for (const p of sdkProjects) {
        if (!p?.id || seenBbIds.has(p.id)) continue;
        seenBbIds.add(p.id);
        bbProjects.push({
          id: p.id,
          name: p.name || p.id,
          projectKey: projectKeyByBbId.get(p.id) ?? null,
        });
      }
    } catch {
      // Fallback gracefully when SDK projects list is unavailable in tests or cold start
    }
    for (const proj of projects) {
      if (proj.bbProjectId && !seenBbIds.has(proj.bbProjectId)) {
        seenBbIds.add(proj.bbProjectId);
        bbProjects.push({
          id: proj.bbProjectId,
          name: proj.displayName,
          projectKey: proj.projectKey,
        });
      }
    }

    return {
      settings,
      projects,
      bbProjects,
      runs,
      modelHealth,
      totalNeedsAttention,
    };
  }

  async function getThreadSnapshot(input: {
    readonly threadId: string;
    readonly projectId?: string | null;
  }): Promise<ThreadHarnessSnapshot> {
    const isManaged = store.isManagedThread(input.threadId);
    let run =
      store.findRunByActiveThread(input.threadId) ??
      store.findRunByOriginThread(input.threadId);
    let project = run ? store.getProject(run.projectKey) : null;
    let openspecChanges: OpenSpecChangeInfo[] = [];

    let resolvedBbProjectId = input.projectId ?? run?.bbProjectId ?? null;
    if (!resolvedBbProjectId) {
      try {
        const thread = await bb.sdk.threads.get({ threadId: input.threadId });
        resolvedBbProjectId = thread.projectId ?? null;
      } catch {
        resolvedBbProjectId = null;
      }
    }

    if (!project && resolvedBbProjectId) {
      project = store.findProjectByBbProjectId(resolvedBbProjectId);
    }

    if (!run && project) {
      const latest = store.listRunsByProject(project.projectKey, 1)[0] ?? null;
      if (latest) run = latest;
    }

    if (!project && resolvedBbProjectId) {
      try {
        const resolved = await resolveProjectContext({
          bbProjectId: resolvedBbProjectId,
        });
        project = resolved.project;
      } catch {
        project = null;
      }
    }

    if (project?.hostId && project.workspacePath) {
      try {
        const listed = await hostClient.call(
          "listOpenSpecChanges",
          buildOpenSpecHostInput(project.workspacePath, project),
          { hostId: project.hostId, timeoutMs: 10_000 },
        );
        openspecChanges = listed.changes;
      } catch {
        openspecChanges = [];
      }
    }

    const activeRun = run ? await getRunDetail(run.id) : null;
    return {
      threadId: input.threadId,
      projectKey: project?.projectKey ?? null,
      project,
      activeRun,
      isManagedThread: isManaged,
      openspecChanges,
    };
  }

  function buildExecutionSources(candidate: ModelCandidate, permissionMode: PermissionMode | undefined) {
    return {
      providerId: "explicit" as const,
      model: "explicit" as const,
      ...(candidate.reasoningLevel ? { reasoningLevel: "explicit" as const } : {}),
      ...(candidate.serviceTier ? { serviceTier: "explicit" as const } : {}),
      ...(permissionMode ? { permissionMode: "explicit" as const } : {}),
    };
  }

  async function resolveValidatedOriginThreadId(
    candidateThreadId: string | null | undefined,
    bbProjectId: string,
  ): Promise<string | null> {
    const tid = candidateThreadId?.trim();
    if (!tid) return null;
    const isDirectManaged = (targetTid: string | null | undefined): boolean => {
      const clean = targetTid?.trim();
      if (!clean) return false;
      return (
        store.isManagedThread(clean) ||
        store.findRunByCurrentActiveThread(clean) !== null ||
        store.findRunningWaveByThread(clean) !== null
      );
    };
    const isLegacyManagedMeta = async (targetTid: string): Promise<boolean> => {
      if (typeof bb.sdk.threads.getPluginMetadata !== "function") return false;
      const meta = await bb.sdk.threads.getPluginMetadata({ threadId: targetTid });
      if (meta && meta.managed === true) {
        const metaRunId = typeof meta.runId === "string" ? meta.runId : null;
        store.recordManagedThreadTombstone(targetTid, metaRunId, "legacy_managed");
        return true;
      }
      return false;
    };

    // Zero-Trust: never bind a Spec Harness managed stage thread, legacy managed thread, fork, or descendant.
    if (isDirectManaged(tid)) return null;
    try {
      if (await isLegacyManagedMeta(tid)) return null;
      const thread = await bb.sdk.threads.get({ threadId: tid });
      if (thread.originKind === "fork") return null;
      if (thread.deletedAt != null || thread.archivedAt != null) return null;
      if (thread.projectId && thread.projectId !== bbProjectId) return null;
      if (isDirectManaged(thread.parentThreadId) || isDirectManaged(thread.sourceThreadId)) {
        store.recordManagedThreadTombstone(tid, null, "descendant");
        return null;
      }
      if (thread.parentThreadId || thread.sourceThreadId) {
        if (typeof bb.sdk.threads.experimental_listAncestors !== "function") {
          return null;
        }
        const ancestorsRes = await bb.sdk.threads.experimental_listAncestors({
          threadIds: [tid],
        });
        const entry = ancestorsRes.threads.find((row) => row.threadId === tid);
        if (!entry) return null;
        for (const ancestorId of entry.ancestorIds) {
          if (isDirectManaged(ancestorId) || (await isLegacyManagedMeta(ancestorId))) {
            store.recordManagedThreadTombstone(tid, null, "descendant");
            return null;
          }
        }
      }
      return tid;
    } catch {
      return null;
    }
  }

  function applyE3RatchetLocked(params: {
    readonly runId: string;
    readonly trigger: EphemeralRatchetTrigger;
    readonly reason: string;
    readonly changedFilesCount?: number;
    readonly changedLinesCount?: number;
  }): { readonly triggered: boolean; readonly run: RunRecord | null } {
    const run = store.getRun(params.runId);
    if (!run || run.status === "completed" || run.stage === "completed") {
      return { triggered: false, run: run ?? null };
    }
    const isDynamicEphemeralRun =
      run.entryMode === "auto" || Boolean(run.ephemeralProfile);
    // P2-9: Durable once-per-run deduplication for handoff_cliff_warning via indexed DB query
    // (immune to the 100-event window limit on long runs, covering both dynamic and explicit runs).
    if (params.trigger === "handoff_cliff_warning") {
      if (store.hasEventKind(run.id, "handoff.cliff_warning")) {
        return { triggered: false, run };
      }
      if (!isDynamicEphemeralRun) {
        store.appendEvent({
          runId: run.id,
          kind: "handoff.cliff_warning",
          stage: run.stage,
          message: `Handoff cliff warning (${run.handoffCount ?? 0} spawns): ${params.reason}`,
          payload: {
            trigger: params.trigger,
            handoffCount: run.handoffCount ?? 0,
          },
        });
        return { triggered: true, run };
      }
    }
    if (!isDynamicEphemeralRun) {
      return { triggered: false, run };
    }
    const settings = store.getSettings();
    const project = store.getProject(run.projectKey);
    const effectiveFailover = resolveEffectiveFailover(
      settings.failover,
      project,
      run.optionsOverride,
    );
    const effectiveEfficiency = resolveEffectiveEfficiency(
      settings.efficiency,
      project?.efficiencyOverride,
      run.optionsOverride?.efficiency,
    );
    const now = Date.now();
    const res = evaluateE3UpgradeRatchet({
      trigger: params.trigger,
      reason: params.reason,
      currentTrack: run.track,
      existingProfile: run.ephemeralProfile,
      existingOptionsOverride: run.optionsOverride,
      effectiveFailover,
      effectiveEfficiency,
      changedFilesCount: params.changedFilesCount,
      changedLinesCount: params.changedLinesCount,
      now,
    });
    if (!res.triggered || !res.event) {
      return { triggered: false, run };
    }
    const nextMaxConc = res.nextOptionsOverride?.maxWaveConcurrency ?? run.maxWaveConcurrency;
    const nextRun: RunRecord = {
      ...run,
      ephemeralProfile: res.nextProfile,
      optionsOverride: res.nextOptionsOverride,
      maxWaveConcurrency: nextMaxConc,
      effectiveConcurrency: Math.min(run.effectiveConcurrency, nextMaxConc),
      updatedAt: now,
    };
    store.updateRun(nextRun);
    const eventKind =
      params.trigger === "handoff_cliff_warning"
        ? "handoff.cliff_warning"
        : "workflow.ratchet_upgraded";
    store.appendEvent({
      runId: run.id,
      kind: eventKind,
      stage: run.stage,
      message:
        params.trigger === "handoff_cliff_warning"
          ? `Handoff cliff warning (${run.handoffCount ?? 0} spawns): ${params.reason}`
          : `E3 runtime upgrade ratchet (${params.trigger}): ${res.appliedChanges.join(", ")} — ${params.reason}`,
      payload: {
        ratchetId: res.event.id,
        trigger: params.trigger,
        appliedChanges: res.appliedChanges,
        ...(params.changedFilesCount !== undefined
          ? { changedFilesCount: params.changedFilesCount }
          : {}),
        ...(params.changedLinesCount !== undefined
          ? { changedLinesCount: params.changedLinesCount }
          : {}),
      },
    });
    return { triggered: true, run: nextRun };
  }

  async function spawnStageThread(params: {
    readonly run: RunRecord;
    readonly candidate: ModelCandidate;
    readonly permissionMode: PermissionMode | undefined;
    readonly prompt: string;
    readonly title: string;
    readonly worktreePath?: string | null;
    readonly waveId?: string | null;
    readonly role?: "scope_judge";
  }): Promise<string> {
    const { run, candidate, permissionMode, prompt, title, worktreePath, waveId, role } = params;
    const settings = store.getSettings();
    const latestRun = store.getRun(run.id) ?? run;
    // Once a run persisted originThreadId (either via default or explicit per-run bindParentThread=true),
    // honor the run's persisted binding without letting global bindOriginParentThread override it.
    const bindParentId = latestRun.originThreadId ?? undefined;
    const parentNotifications = bindParentId
      ? settings.parentMilestoneNotifications === "raw_auto"
        ? ("auto" as const)
        : ("off" as const)
      : undefined;

    const environment = worktreePath
      ? ({
          type: "host",
          hostId: run.hostId,
          workspace: { type: "unmanaged", path: worktreePath },
        } as const)
      : run.environmentId
        ? ({ type: "reuse", environmentId: run.environmentId } as const)
        : ({ type: "project-default" } as const);

    const nonce = `spn_${randomUUID()}`;
    pendingSpawnNonces.set(nonce, {
      runId: run.id,
      stage: run.stage,
      waveId: waveId ?? null,
    });
    const buildSpawnPayload = (withParent: boolean) => ({
      projectId: run.bbProjectId,
      environment,
      title,
      ...(withParent && bindParentId
        ? {
            parentThreadId: bindParentId,
            ...(parentNotifications ? { parentNotifications } : {}),
          }
        : {}),
      providerId: candidate.providerId,
      model: candidate.model,
      ...(candidate.reasoningLevel ? { reasoningLevel: candidate.reasoningLevel } : {}),
      ...(candidate.serviceTier ? { serviceTier: candidate.serviceTier } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      executionInputSources: buildExecutionSources(candidate, permissionMode),
      pluginMetadata: {
        managed: true,
        runId: run.id,
        stage: run.stage,
        spawnNonce: nonce,
        ...(waveId ? { waveId } : {}),
        ...(role ? { role } : {}),
      },
      prompt,
    });

    let threadId: string;
    try {
      try {
        const spawned = await bb.sdk.threads.spawn(buildSpawnPayload(true));
        threadId = spawned.id;
      } catch (spawnErr) {
        if (!bindParentId) throw spawnErr;
        // Only fall back to top-level spawn if the bound parent thread itself became invalid/deleted/archived;
        // never swallow genuine provider/model errors (401/429/timeout).
        let parentDead = false;
        try {
          const parentInfo = await bb.sdk.threads.get({ threadId: bindParentId });
          parentDead =
            parentInfo.deletedAt != null ||
            parentInfo.archivedAt != null ||
            (Boolean(parentInfo.projectId) && parentInfo.projectId !== run.bbProjectId);
        } catch (lookupErr) {
          // Only treat explicit thread-level absence (thread_not_found / thread 404 / error naming the
          // thread itself) as a dead parent; generic "Host/Project/Model not found" or transient socket
          // errors MUST preserve parent binding and rethrow the original spawn error.
          const errObj = lookupErr as { status?: number; statusCode?: number; code?: string } | null;
          const msg = lookupErr instanceof Error ? lookupErr.message : String(lookupErr);
          const isUnrelatedResourceNotFound =
            /\b(?:host|project|environment|model|provider)\b[^\n]*(?:not found|does not exist|deleted)/i.test(
              msg,
            );
          const isHttp404 = errObj?.status === 404 || errObj?.statusCode === 404;
          const isExplicitThreadMissing =
            errObj?.code === "thread_not_found" ||
            (isHttp404 && !isUnrelatedResourceNotFound) ||
            /\bthread\b[^\n]*(?:not found|does not exist|deleted)|(?:no such|unknown|missing)\s+thread/i.test(
              msg,
            ) ||
            (msg.includes(bindParentId) && /(?:not found|does not exist|deleted)/i.test(msg));
          parentDead = isExplicitThreadMissing && !isUnrelatedResourceNotFound;
        }
        if (!parentDead) throw spawnErr;

        store.clearRunOriginThread(run.id);
        store.appendEvent({
          runId: run.id,
          kind: "parent.binding_fallback",
          stage: run.stage,
          message: `Origin parent thread ${bindParentId} is no longer valid; detached parent binding and spawning top-level stage thread.`,
          payload: { originThreadId: bindParentId },
        });
        const spawned = await bb.sdk.threads.spawn(buildSpawnPayload(false));
        threadId = spawned.id;
      }
    } finally {
      pendingSpawnNonces.delete(nonce);
    }
    store.recordRunThread({
      threadId,
      runId: run.id,
      stage: run.stage,
      providerId: candidate.providerId,
      model: candidate.model,
    });
    const freshAfterSpawn = store.getRun(run.id);
    if (freshAfterSpawn) {
      const nextHandoffCount = (freshAfterSpawn.handoffCount ?? 0) + 1;
      store.updateRun({
        ...freshAfterSpawn,
        handoffCount: nextHandoffCount,
        updatedAt: Date.now(),
      });
      if (nextHandoffCount >= HANDOFF_CLIFF_WARNING_THRESHOLD) {
        applyE3RatchetLocked({
          runId: run.id,
          trigger: "handoff_cliff_warning",
          reason: `Run reached ${nextHandoffCount} stage thread spawns (Quesma 6-handoff cliff threshold is ${HANDOFF_CLIFF_WARNING_THRESHOLD}); diagnose & consolidate or replan slices instead of blind retries.`,
        });
      }
    }
    return threadId;
  }

  async function sendSameProviderSwitch(params: {
    readonly threadId: string;
    readonly candidate: ModelCandidate;
    readonly permissionMode: PermissionMode | undefined;
    readonly compactFirst: boolean;
    readonly prompt: string;
  }): Promise<void> {
    const { threadId, candidate, permissionMode, compactFirst, prompt } = params;
    await bb.sdk.threads.send({
      threadId,
      mode: "auto",
      model: candidate.model,
      ...(candidate.reasoningLevel ? { reasoningLevel: candidate.reasoningLevel } : {}),
      ...(candidate.serviceTier ? { serviceTier: candidate.serviceTier } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(compactFirst ? { compactFirst: true as const } : {}),
      executionInputSources: {
        model: "explicit",
        ...(candidate.reasoningLevel ? { reasoningLevel: "explicit" as const } : {}),
        ...(candidate.serviceTier ? { serviceTier: "explicit" as const } : {}),
        ...(permissionMode ? { permissionMode: "explicit" as const } : {}),
      },
      input: [{ type: "text", text: prompt, mentions: [] }],
    });
  }

  async function dispatchAgentStageLocked(runId: string): Promise<RunRecord> {
    let run = store.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const modelStage = stageToModelStage(run.stage);
    if (!modelStage) return run;

    const settings = store.getSettings();
    const project = store.getProject(run.projectKey);
    const cascades = resolveEffectiveCascades(settings.cascades, project);
    const health = store.listModelHealth();
    const catalogResult = await fetchLiveCatalog(run.hostId);
    if (!catalogResult.ok) {
      run = {
        ...run,
        status: "blocked",
        blockedReason: `Fail-Closed (catalog_unavailable): live provider catalog failed to load (${catalogResult.error ?? "unknown error"}). Verify BB host connectivity before dispatching stage "${modelStage}".`,
        updatedAt: Date.now(),
      };
      store.updateRun(run);
      store.appendEvent({
        runId: run.id,
        kind: "catalog.unavailable",
        stage: run.stage,
        message: run.blockedReason ?? "Provider catalog unavailable",
        payload: {
          modelStage,
          reason: "catalog_unavailable",
          error: catalogResult.error,
        },
      });
      publishRunUpdate(run.id, "catalog.unavailable");
      return run;
    }
    const catalog = catalogResult.providers;

    const lastWorkerSignature =
      run.lastWorkerProviderId && run.lastWorkerModel
        ? makeModelSignature(run.lastWorkerProviderId, run.lastWorkerModel)
        : null;

    const settledDecisions = store.listSettledDecisions(run.id);
    const mountedSkills = await resolveMountedSkillsForStage(
      run,
      modelStage,
      settings,
      project,
    );

    let effectiveFailover = resolveEffectiveFailover(
      settings.failover,
      project,
      run.optionsOverride,
    );
    let effectiveEfficiency = resolveEffectiveEfficiency(
      settings.efficiency,
      project?.efficiencyOverride,
      run.optionsOverride?.efficiency,
    );

    // Parallel heterogeneous blind review panel for stage === "review"
    if (run.stage === "review") {
      let desiredPanelSize =
        run.optionsOverride?.parallelReviewers !== undefined
          ? run.optionsOverride.parallelReviewers
          : run.track === "lite"
            ? 1
            : effectiveFailover.parallelReviewers;
      let panel = selectParallelReviewPanel({
        panelSize: desiredPanelSize,
        hostId: run.hostId,
        cascades,
        healthRecords: health,
        catalog,
        lastWorkerSignature,
        heterogeneousReview: effectiveFailover.heterogeneousReview,
        now: Date.now(),
      });

      if (panel.members.length === 0) {
        run = {
          ...run,
          status: "blocked",
          blockedReason:
            'No healthy model candidate configured for stage "diff_review". Add or enable a model in Spec Harness Model Cascades, or reset cooldowns.',
          updatedAt: Date.now(),
        };
        store.updateRun(run);
        store.appendEvent({
          runId: run.id,
          kind: "model.unavailable",
          stage: run.stage,
          message: run.blockedReason ?? "No model candidate available",
          payload: { modelStage, skippedReasons: panel.skippedReasons },
        });
        publishRunUpdate(run.id, "model.unavailable");
        return run;
      }

      let reviewRun = run;
      const targetRound = reviewRun.reviewRound + 1;
      const now = Date.now();

      // Capture a lossless read-only tree snapshot BEFORE captureTreeFingerprint so future
      // Round N+1 incremental re-verification can compute an exact delta without touching git log.
      let currentReviewSnapshot: ReviewSnapshot | null = null;
      try {
        const snap = await hostClient.call(
          "createCheckpoint",
          { cwd: reviewRun.environmentPath },
          { hostId: reviewRun.hostId, timeoutMs: 25_000 },
        );
        if (snap.ok && (snap.stashTreeSha || snap.headSha)) {
          currentReviewSnapshot = {
            round: targetRound,
            baseSha: snap.stashTreeSha ?? snap.headSha,
            untrackedHashes: snap.untrackedHashes ?? {},
            capturedAt: now,
          };
        }
      } catch {
        currentReviewSnapshot = null;
      }

      let reviewPreFingerprint = reviewRun.reviewPreFingerprint;
      try {
        reviewPreFingerprint = await hostClient.call(
          "captureTreeFingerprint",
          { cwd: reviewRun.environmentPath },
          { hostId: reviewRun.hostId, timeoutMs: 20_000 },
        );
      } catch {
        reviewPreFingerprint = null;
      }

      const diff = await hostClient.call(
        "readDiff",
        {
          cwd: reviewRun.environmentPath,
          baseSha: reviewRun.baseSha,
          maxBytes: 120_000,
        },
        { hostId: reviewRun.hostId, timeoutMs: 30_000 },
      );

      // E3 Monotonic Runtime Upgrade Ratchet: if actual diff size exceeds optimistic starting
      // profile thresholds, monotonically upgrade reviewer count / delivery sign-off / simplify
      // BEFORE selecting the Round 1 blind-review panel so dual review takes effect immediately.
      if (!diff.baseRefInvalid && !diff.lineMetricsIncomplete) {
        const changedFilesCount = diff.changedFiles.length;
        const changedLinesCount = diff.addedLines + diff.deletedLines;
        const diffRatchet = applyE3RatchetLocked({
          runId: reviewRun.id,
          trigger: "diff_size_exceeded",
          reason: `Actual diff reached ${changedFilesCount} file(s) and ${changedLinesCount} changed line(s) prior to Review #${targetRound}.`,
          changedFilesCount,
          changedLinesCount,
        });
        if (diffRatchet.triggered && diffRatchet.run) {
          reviewRun = diffRatchet.run;
          run = diffRatchet.run;
          effectiveFailover = resolveEffectiveFailover(
            settings.failover,
            project,
            reviewRun.optionsOverride,
          );
          effectiveEfficiency = resolveEffectiveEfficiency(
            settings.efficiency,
            project?.efficiencyOverride,
            reviewRun.optionsOverride?.efficiency,
          );
          const upgradedPanelSize =
            reviewRun.optionsOverride?.parallelReviewers !== undefined
              ? reviewRun.optionsOverride.parallelReviewers
              : reviewRun.track === "lite"
                ? 1
                : effectiveFailover.parallelReviewers;
          if (upgradedPanelSize > desiredPanelSize) {
            desiredPanelSize = upgradedPanelSize;
            const upgradedPanel = selectParallelReviewPanel({
              panelSize: desiredPanelSize,
              hostId: reviewRun.hostId,
              cascades,
              healthRecords: health,
              catalog,
              lastWorkerSignature,
              heterogeneousReview: effectiveFailover.heterogeneousReview,
              now: Date.now(),
            });
            if (upgradedPanel.members.length > 0) {
              panel = upgradedPanel;
            }
          }
        }
      }
      const waves = store.listWaves(reviewRun.id);
      const findings = store.listFindings(reviewRun.id);
      const lenses = assignReviewLenses(panel.members.length);
      const prevRoundVotes =
        targetRound > 1
          ? store.listReviewVotesForRound(reviewRun.id, targetRound - 1)
          : [];
      const selectedSlots = selectReverifyPanelSlots({
        members: panel.members,
        lenses,
        targetRound,
        prevRoundVotes,
        mode: effectiveEfficiency.reviewReverifyPanelMode,
      });

      // Evaluate Opt 1 (incremental thread reuse) escape hatches once for the round.
      const prevSnap = reviewRun.lastReviewSnapshot ?? null;
      let deltaDiff: Awaited<ReturnType<typeof hostClient.call<"readDiff">>> | null = null;
      let deltaEligibleForReuse = false;
      if (
        targetRound > 1 &&
        effectiveEfficiency.reviewReuseMode === "incremental_reuse" &&
        effectiveEfficiency.reviewMaxReuseRounds > 0 &&
        prevSnap &&
        prevSnap.round === targetRound - 1
      ) {
        try {
          const deltaCap = effectiveEfficiency.reviewReuseMaxDeltaBytes;
          const deltaMaxBytes =
            deltaCap === 0 ? 512_000 : Math.min(512_000, Math.max(deltaCap + 1_024, 64_000));
          deltaDiff = await hostClient.call(
            "readDiff",
            {
              cwd: reviewRun.environmentPath,
              baseSha: prevSnap.baseSha,
              ignoreUntrackedHashes: prevSnap.untrackedHashes,
              maxBytes: deltaMaxBytes,
            },
            { hostId: reviewRun.hostId, timeoutMs: 30_000 },
          );
          const deltaBytes = Buffer.byteLength(deltaDiff.unifiedDiff, "utf8");
          // Fail-Closed (P2-4 & P2-5): invalid/pruned baseRef always disqualifies reuse;
          // when reviewReuseMaxDeltaBytes === 0 (unlimited), reuse remains eligible even for
          // large diffs (automatically rendered in indexed mode when truncated).
          deltaEligibleForReuse =
            !deltaDiff.baseRefInvalid &&
            (deltaCap === 0 || (!deltaDiff.truncated && deltaBytes <= deltaCap));
        } catch {
          deltaDiff = null;
          deltaEligibleForReuse = false;
        }
      }

      const fullDiffRenderMode = selectReviewDiffRenderMode(effectiveEfficiency, diff);
      const deltaDiffRenderMode = deltaDiff
        ? selectReviewDiffRenderMode(effectiveEfficiency, deltaDiff)
        : "inline";
      const titlePrefix = `[SH:${reviewRun.changeId}]`;

      // Pre-check per-slot thread liveness & reuse eligibility (4 escape hatches), and capture
      // preSendUpdatedAt + priorOutputHash so stale idle events or restarts never consume Round N-1 output.
      const claimedReuseThreads = new Set<string>();
      const slotPlans = await Promise.all(
        selectedSlots.map(async (slot, slotIndex) => {
          const voteId = `rv_${randomUUID().slice(0, 8)}`;
          const prevVote = slot.prevVote;
          let reuseThreadId: string | null = null;
          let nextReuseCount = 0;
          let preSendUpdatedAt: number | null = null;
          let priorOutputHash: string | null = null;
          if (
            deltaEligibleForReuse &&
            deltaDiff &&
            prevVote &&
            prevVote.status === "submitted" &&
            !claimedReuseThreads.has(prevVote.threadId) &&
            (prevVote.reuseCount ?? 0) + 1 <= effectiveEfficiency.reviewMaxReuseRounds &&
            prevVote.candidateId === slot.member.candidate.id &&
            prevVote.providerId === slot.member.candidate.providerId &&
            prevVote.model === slot.member.candidate.model
          ) {
            try {
              const info = await bb.sdk.threads.get({ threadId: prevVote.threadId });
              const wakeable =
                Boolean(info) &&
                info.archivedAt == null &&
                (info.status === "idle" || info.status === "active");
              if (wakeable) {
                reuseThreadId = prevVote.threadId;
                nextReuseCount = (prevVote.reuseCount ?? 0) + 1;
                preSendUpdatedAt =
                  typeof info.updatedAt === "number" ? info.updatedAt : null;
                claimedReuseThreads.add(prevVote.threadId);
                try {
                  const prevOut = await bb.sdk.threads.output({ threadId: prevVote.threadId });
                  if (typeof prevOut.output === "string" && prevOut.output.length > 0) {
                    priorOutputHash = createHash("sha256")
                      .update(prevOut.output)
                      .digest("hex");
                  }
                } catch {
                  priorOutputHash = null;
                }
              }
            } catch {
              reuseThreadId = null;
            }
          }
          return {
            voteId,
            slotIndex,
            member: slot.member,
            lens: slot.lens,
            reuseThreadId,
            nextReuseCount,
            preSendUpdatedAt,
            priorOutputHash,
          };
        }),
      );

      // Clear stale targetRound votes and pre-register any reused slots BEFORE calling
      // threads.send so synchronous bb.agents.configure / submitReview callbacks always
      // observe status="waiting_agent" and the active Round N running vote.
      store.deleteReviewVotesForRound(reviewRun.id, targetRound);
      const reusablePlans = slotPlans.filter(
        (p): p is typeof p & { readonly reuseThreadId: string } => p.reuseThreadId !== null,
      );
      const firstReusable = reusablePlans[0];
      if (firstReusable) {
        for (const p of reusablePlans) {
          store.upsertReviewVote(
            {
              id: p.voteId,
              runId: reviewRun.id,
              reviewRound: targetRound,
              slotIndex: p.slotIndex,
              threadId: p.reuseThreadId,
              candidateId: p.member.candidate.id,
              providerId: p.member.candidate.providerId,
              model: p.member.candidate.model,
              vendorFamily: p.member.vendorFamily,
              lens: p.lens,
              status: "running",
              verdict: null,
              summary: null,
              findingsCount: 0,
              reusedFromThreadId: p.reuseThreadId,
              reuseCount: p.nextReuseCount,
              incrementalDelta: true,
              preSendUpdatedAt: p.preSendUpdatedAt,
              priorOutputHash: p.priorOutputHash,
              error: null,
              createdAt: now,
              completedAt: null,
            },
            null,
          );
          store.recordRunThread({
            threadId: p.reuseThreadId,
            runId: reviewRun.id,
            stage: "review",
            providerId: p.member.candidate.providerId,
            model: p.member.candidate.model,
          });
        }
        store.updateRun({
          ...reviewRun,
          status: "waiting_agent",
          activeThreadId: firstReusable.reuseThreadId,
          activeModelStage: modelStage,
          activeCandidateId: firstReusable.member.candidate.id,
          activeProviderId: firstReusable.member.candidate.providerId,
          activeModel: firstReusable.member.candidate.model,
          reviewPreFingerprint,
          lastReviewSnapshot: currentReviewSnapshot,
          blockedReason: null,
          updatedAt: now,
        });
      }

      const spawnResults = await Promise.all(
        slotPlans.map(async (plan) => {
          const fullPrompt = buildDiffReviewPrompt({
            run: reviewRun,
            findings,
            settledDecisions,
            diffStat: diff.stat,
            unifiedDiff: diff.unifiedDiff,
            diffTruncated: diff.truncated,
            diffRenderMode: fullDiffRenderMode,
            changedFiles: diff.changedFiles,
            deletedFiles: diff.deletedFiles,
            untrackedFiles: diff.untrackedFiles,
            waves,
            baseSha: diff.baseSha ?? reviewRun.baseSha,
            lens: plan.lens,
            slotIndex: plan.slotIndex,
            panelSize: slotPlans.length,
            mountedSkills,
            builtInPlaybookEnabled: settings.enableBuiltInStagePlaybooks,
          });
          const threadTitle =
            slotPlans.length > 1
              ? `${titlePrefix} Review #${targetRound} [${plan.slotIndex + 1}/${slotPlans.length} ${plan.lens}]`
              : `${titlePrefix} Review #${targetRound}`;

          if (plan.reuseThreadId && deltaDiff) {
            const incPrompt = buildIncrementalReverifyPrompt({
              run: reviewRun,
              targetRound,
              reuseCount: plan.nextReuseCount,
              findings,
              deltaStat: deltaDiff.stat,
              deltaUnifiedDiff: deltaDiff.unifiedDiff,
              deltaTruncated: deltaDiff.truncated,
              diffRenderMode: deltaDiffRenderMode,
              deltaChangedFiles: deltaDiff.changedFiles,
              deltaDeletedFiles: deltaDiff.deletedFiles,
              deltaUntrackedFiles: deltaDiff.untrackedFiles,
              deltaBaseSha: deltaDiff.baseSha ?? prevSnap?.baseSha ?? reviewRun.baseSha,
              waves,
              lens: plan.lens,
              slotIndex: plan.slotIndex,
              panelSize: slotPlans.length,
              builtInPlaybookEnabled: settings.enableBuiltInStagePlaybooks,
            });
            try {
              await bb.sdk.threads.send({
                threadId: plan.reuseThreadId,
                mode: "auto",
                input: [{ type: "text", text: incPrompt, mentions: [] }],
              });
              return {
                ok: true as const,
                voteId: plan.voteId,
                slotIndex: plan.slotIndex,
                member: plan.member,
                lens: plan.lens,
                threadId: plan.reuseThreadId,
                reused: true as const,
                reuseCount: plan.nextReuseCount,
                preSendUpdatedAt: plan.preSendUpdatedAt,
                priorOutputHash: plan.priorOutputHash,
              };
            } catch {
              // Escape hatch: reused thread send failed -> transparently fall back to fresh spawn.
            }
          }

          try {
            const threadId = await spawnStageThread({
              run: reviewRun,
              candidate: plan.member.candidate,
              permissionMode: plan.member.resolvedPermissionMode,
              prompt: fullPrompt,
              title: threadTitle,
            });
            return {
              ok: true as const,
              voteId: plan.voteId,
              slotIndex: plan.slotIndex,
              member: plan.member,
              lens: plan.lens,
              threadId,
              reused: false as const,
              reuseCount: 0,
              preSendUpdatedAt: null,
              priorOutputHash: null,
            };
          } catch (err) {
            return {
              ok: false as const,
              voteId: plan.voteId,
              slotIndex: plan.slotIndex,
              member: plan.member,
              lens: plan.lens,
              reused: false as const,
              reuseCount: 0,
              preSendUpdatedAt: null,
              priorOutputHash: null,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        }),
      );

      const spawnedRunning = spawnResults.filter((r) => r.ok);
      if (spawnedRunning.length === 0) {
        store.deleteReviewVotesForRound(reviewRun.id, targetRound);
        const errMsg = spawnResults
          .map((r) => (!r.ok ? r.error : ""))
          .filter(Boolean)
          .join("; ");
        run = {
          ...reviewRun,
          status: "blocked",
          activeThreadId: null,
          blockedReason: `Failed to spawn review panel thread(s): ${errMsg || "unknown error"}`,
          updatedAt: Date.now(),
        };
        store.updateRun(run);
        store.appendEvent({
          runId: run.id,
          kind: "stage.dispatch_error",
          stage: run.stage,
          message: run.blockedReason ?? "Review spawn failed",
        });
        publishRunUpdate(run.id, "stage.dispatch_error");
        return run;
      }

      // Persist votes carefully without overwriting any slot that may have already submitted synchronously.
      const existingRoundMap = new Map(
        store.listReviewVotesForRound(reviewRun.id, targetRound).map((e) => [e.vote.id, e.vote]),
      );
      const votes: ReviewVoteRecord[] = [];
      for (const res of spawnResults) {
        const existingVote = existingRoundMap.get(res.voteId);
        if (res.ok && res.reused && existingVote && existingVote.status === "submitted") {
          votes.push(existingVote);
          continue;
        }
        const vote: ReviewVoteRecord = {
          id: res.voteId,
          runId: reviewRun.id,
          reviewRound: targetRound,
          slotIndex: res.slotIndex,
          threadId: res.ok ? res.threadId : `failed_spawn_${res.slotIndex}`,
          candidateId: res.member.candidate.id,
          providerId: res.member.candidate.providerId,
          model: res.member.candidate.model,
          vendorFamily: res.member.vendorFamily,
          lens: res.lens,
          status: res.ok ? "running" : "failed",
          verdict: null,
          summary: null,
          findingsCount: 0,
          reusedFromThreadId: res.ok && res.reused ? res.threadId : null,
          reuseCount: res.ok && res.reused ? res.reuseCount : 0,
          incrementalDelta: Boolean(res.ok && res.reused),
          preSendUpdatedAt: res.ok && res.reused ? res.preSendUpdatedAt : null,
          priorOutputHash: res.ok && res.reused ? res.priorOutputHash : null,
          error: res.ok ? null : `Spawn failed: ${res.error}`,
          createdAt: now,
          completedAt: res.ok ? null : now,
        };
        store.upsertReviewVote(vote, null);
        votes.push(vote);
      }

      const primary = spawnedRunning[0];
      if (!primary) return run;
      const latestRunAfterDispatch = store.getRun(reviewRun.id) ?? reviewRun;
      // Preserve stage progression if every vote already finalized synchronously during send/spawn.
      if (latestRunAfterDispatch.stage === "review" && latestRunAfterDispatch.reviewRound === reviewRun.reviewRound) {
        run = {
          ...latestRunAfterDispatch,
          status: "waiting_agent",
          activeThreadId: primary.threadId,
          activeModelStage: modelStage,
          activeCandidateId: primary.member.candidate.id,
          activeProviderId: primary.member.candidate.providerId,
          activeModel: primary.member.candidate.model,
          attemptedCandidateIds: slotPlans.map((p) => p.member.candidate.id),
          reviewPreFingerprint,
          lastReviewSnapshot: currentReviewSnapshot,
          blockedReason: null,
          updatedAt: now,
        };
        store.updateRun(run);
      } else {
        run = latestRunAfterDispatch;
      }

      const reusedCount = spawnedRunning.filter((r) => r.reused).length;
      const freshCount = spawnedRunning.length - reusedCount;
      const panelDesc = votes
        .map(
          (v) =>
            `#${v.slotIndex + 1} ${v.providerId}/${v.model} [${v.vendorFamily}, ${v.lens}${v.incrementalDelta ? `, reused#${v.reuseCount ?? 1}` : ""}]`,
        )
        .join(" + ");
      store.appendEvent({
        runId: run.id,
        kind: "stage.dispatched",
        stage: "review",
        message: `Dispatched ${votes.length > 1 ? `parallel blind review panel (${votes.length})` : "review"}: ${panelDesc}${reusedCount > 0 ? ` [incremental reuse: ${reusedCount}/${votes.length}]` : ""}${fullDiffRenderMode === "indexed" && freshCount > 0 ? " [indexed diff]" : ""}${panel.heterogeneousCollisionAvoided ? " [heterogeneous family anti-collision]" : ""}${panel.heterogeneousFallback ? " [same-model review fallback]" : ""}.`,
        payload: {
          panelSize: votes.length,
          reviewRound: targetRound,
          reusedCount,
          freshCount,
          diffRenderMode: fullDiffRenderMode,
          deltaDiffRenderMode,
          reverifyPanelMode: effectiveEfficiency.reviewReverifyPanelMode,
          votes: votes.map((v) => ({
            id: v.id,
            threadId: v.threadId,
            providerId: v.providerId,
            model: v.model,
            vendorFamily: v.vendorFamily,
            lens: v.lens,
            status: v.status,
            reusedFromThreadId: v.reusedFromThreadId ?? null,
            reuseCount: v.reuseCount ?? 0,
            incrementalDelta: Boolean(v.incrementalDelta),
          })),
          heterogeneousCollisionAvoided: panel.heterogeneousCollisionAvoided,
        },
      });
      publishRunUpdate(run.id, "stage.dispatched");
      return run;
    }

    // Dynamic Frontier DAG scheduler for stage === "waves" (supports parallel worktrees + serial fallback)
    let serialTargetWave: WaveRecord | null = null;
    if (run.stage === "waves") {
      let waves = store.listWaves(run.id);
      if (waves.length === 0) {
        const now = Date.now();
        const fallbackWave: WaveRecord = {
          id: `wave_${randomUUID().slice(0, 8)}`,
          runId: run.id,
          seq: 1,
          waveKey: "w1",
          title: `Implement ${run.changeId}`,
          dependsOn: [],
          executionMode: "serial",
          maxConcurrency: 1,
          taskItems: [],
          allowedScope: [],
          exemplars: [...(run.preflight?.exemplars ?? [])],
          negativeCases: [...(run.preflight?.negativeCases ?? [])],
          verifyCommands: [],
          status: "pending",
          threadId: null,
          checkpointId: null,
          ...defaultWaveM2Fields(),
          fastGate: null,
          diffGuard: null,
          summary: null,
          createdAt: now,
          updatedAt: now,
        };
        store.upsertWave(fallbackWave);
        waves = [fallbackWave];
      }
      const frontier = computeReadyWaveFrontier({
        waves,
        effectiveConcurrency: run.effectiveConcurrency,
        enableParallelWorktrees: effectiveFailover.enableParallelWorktrees,
        parallelIsolation: effectiveFailover.parallelIsolation,
        track: run.track,
        difficultyTier: run.ephemeralProfile?.difficultyTier ?? null,
      });

      if (frontier.allPassed) {
        return applyTransitionLocked(run.id, { type: "all_waves_passed" }, { autoDrive: false });
      }

      if (frontier.readyToDispatch.length === 0) {
        if (frontier.runningWaves.length > 0) {
          const primaryRunning = frontier.runningWaves[0];
          if (primaryRunning && run.status !== "waiting_agent") {
            run = {
              ...run,
              status: "waiting_agent",
              activeThreadId: primaryRunning.threadId ?? run.activeThreadId,
              updatedAt: Date.now(),
            };
            store.updateRun(run);
            publishRunUpdate(run.id, "waves.waiting");
          }
          return run;
        }

        const failedDesc = waves
          .filter((w) => w.status === "failed")
          .map((w) => `${w.waveKey || `w${w.seq}`}${w.worktreePath ? ` (worktree: ${w.worktreePath})` : ""}`)
          .join(", ");
        run = {
          ...run,
          status: "blocked",
          activeThreadId: null,
          blockedReason: failedDesc
            ? `No ready waves can proceed while failed wave(s) remain: ${failedDesc}. Retry or inspect preserved worktree(s).`
            : "No ready DAG waves can be dispatched (check unmet wave dependencies).",
          updatedAt: Date.now(),
        };
        store.updateRun(run);
        store.appendEvent({
          runId: run.id,
          kind: "waves.blocked",
          stage: "waves",
          message: run.blockedReason ?? "Waves blocked",
        });
        publishRunUpdate(run.id, "waves.blocked");
        return run;
      }

      // Shared-directory zero-worktree parallel execution (in_place):
      // Concurrent workers edit strictly disjoint allowedScope files in run.environmentPath,
      // run only slice-scoped tests, and synchronize at the Frontier Barrier for 1x Host Fast Gate + Diff Guard.
      if (frontier.useInPlaceParallel) {
        const pickByWaveId = selectCandidatesForWaveBatch({
          waves: frontier.readyToDispatch,
          hostId: run.hostId,
          cascades,
          healthRecords: health,
          catalog,
          now: Date.now(),
        });

        if (pickByWaveId.size === 0) {
          run = {
            ...run,
            status: "blocked",
            blockedReason:
              'No healthy model candidate configured for stage "worker". Add or enable a model in Spec Harness Model Cascades, or reset cooldowns.',
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "model.unavailable",
            stage: "waves",
            message: run.blockedReason ?? "No worker model available",
          });
          publishRunUpdate(run.id, "model.unavailable");
          return run;
        }
        const hasStrongInPlace = frontier.readyToDispatch.some(
          (w) => resolveWaveModelStage(w) === "worker_strong",
        );
        const strongMountedSkills = hasStrongInPlace
          ? await resolveMountedSkillsForStage(run, "worker_strong", settings, project)
          : mountedSkills;

        // Capture ONE pre-frontier lossless checkpoint so whole-frontier rollback stays safe
        // and pre-existing untracked files are preserved if surgical restoreScopedFiles is needed.
        // P0-R3-1 & P1-R4-1: Collect distinct non-null pre-existing checkpointIds across the ready
        // frontier:
        // - >1 distinct checkpoints -> Fail-Closed (never mix baselines or absorb dirty state into a new cp)
        // - exactly 1 checkpoint -> reuse it UNIFORMLY across every wave in this frontier (including null-cp siblings)
        // - 0 checkpoints -> capture one fresh pre-frontier checkpoint for the whole batch
        const existingCpIds = Array.from(
          new Set(
            frontier.readyToDispatch
              .map((w) => w.checkpointId)
              .filter((id): id is string => Boolean(id)),
          ),
        );
        if (existingCpIds.length > 1) {
          const reason = `Fail-Closed: ready in-place frontier waves carry conflicting checkpoints (${existingCpIds.join(", ")}). Roll back to a single checkpoint or retry waves individually before proceeding.`;
          run = {
            ...run,
            status: "blocked",
            activeThreadId: null,
            blockedReason: reason,
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "checkpoint.conflict",
            stage: "waves",
            message: reason,
            payload: { checkpointIds: existingCpIds },
          });
          publishRunUpdate(run.id, "checkpoint.conflict");
          return run;
        }
        let sharedExistingCp: CheckpointRecord | null = null;
        if (existingCpIds.length === 1) {
          const onlyCpId = existingCpIds[0];
          sharedExistingCp = onlyCpId ? store.getCheckpoint(onlyCpId) : null;
          if (!sharedExistingCp) {
            const reason = `Fail-Closed: ready in-place frontier references missing checkpoint "${onlyCpId}". Roll back or reset waves before proceeding.`;
            run = {
              ...run,
              status: "blocked",
              activeThreadId: null,
              blockedReason: reason,
              updatedAt: Date.now(),
            };
            store.updateRun(run);
            store.appendEvent({
              runId: run.id,
              kind: "checkpoint.conflict",
              stage: "waves",
              message: reason,
              payload: { checkpointId: onlyCpId },
            });
            publishRunUpdate(run.id, "checkpoint.conflict");
            return run;
          }
        }
        let frontierCheckpointId: string | null = sharedExistingCp?.id ?? null;
        let frontierBaseSha =
          sharedExistingCp?.stashTreeSha ?? sharedExistingCp?.headSha ?? run.baseSha;
        if (!sharedExistingCp) {
          try {
            const cp = await hostClient.call(
              "createCheckpoint",
              { cwd: run.environmentPath },
              { hostId: run.hostId, timeoutMs: 30_000 },
            );
            if (cp.ok && cp.headSha) {
              const cpRecord: CheckpointRecord = {
                id: `cp_${randomUUID().slice(0, 8)}`,
                runId: run.id,
                waveId: frontier.readyToDispatch[0]?.id ?? null,
                headSha: cp.headSha,
                stashTreeSha: cp.stashTreeSha,
                branchName: cp.branchName,
                untrackedFiles: cp.untrackedFiles ?? [],
                untrackedHashes: cp.untrackedHashes ?? {},
                createdAt: Date.now(),
                restoredAt: null,
              };
              store.insertCheckpoint(cpRecord);
              frontierCheckpointId = cpRecord.id;
              frontierBaseSha = cp.stashTreeSha ?? cp.headSha;
              store.appendEvent({
                runId: run.id,
                kind: "checkpoint.created",
                stage: "waves",
                message: `Captured pre-frontier Git checkpoint ${cpRecord.id} (${cp.headSha.slice(0, 8)}) for ${frontier.readyToDispatch.length} in-place parallel slice(s).`,
              });
            }
          } catch (err) {
            store.appendEvent({
              runId: run.id,
              kind: "checkpoint.warning",
              stage: "waves",
              message: `Pre-frontier checkpoint skipped: ${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }

        const now = Date.now();
        const titlePrefix = `[SH:${run.changeId}]`;
        const currentRunSnapshot = run;
        const allKeys = frontier.readyToDispatch.map((w) => w.waveKey || `w${w.seq}`);
        const enabledFastGates = project?.fastGates ?? [];

        const spawnedInPlace = await Promise.all(
          frontier.readyToDispatch.map(async (targetWave) => {
            const pick = pickByWaveId.get(targetWave.id);
            if (!pick) {
              return {
                ok: false as const,
                wave: targetWave,
                pick: null,
                error: "No candidate selected",
              };
            }
            const waveKey = targetWave.waveKey || `w${targetWave.seq}`;
            const waveInPlace: WaveRecord = {
              ...targetWave,
              isolationMode: "in_place",
              worktreePath: null,
              branchName: null,
              baseSha: frontierBaseSha,
              mergeStatus: "none",
              // P1-R4-1: Assign the single unified frontierCheckpointId to EVERY wave in the batch.
              checkpointId: frontierCheckpointId,
              status: "running",
              updatedAt: now,
            };
            const antiGoodhartForInPlace =
              project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
            const sliceSkills =
              pick.modelStage === "worker_strong" ? strongMountedSkills : mountedSkills;
            const prompt = buildWaveWorkerPrompt({
              run: currentRunSnapshot,
              wave: waveInPlace,
              settledDecisions,
              mountedSkills: sliceSkills,
              fastGates: enabledFastGates,
              inPlaceParallel: true,
              siblingWaveKeys: allKeys.filter((k) => k !== waveKey),
              scopeEnforcementMode: antiGoodhartForInPlace.scopeEnforcementMode ?? "flexible",
              protectedGlobs: antiGoodhartForInPlace.protectedGlobs,
            });
            try {
              const threadId = await spawnStageThread({
                run: currentRunSnapshot,
                candidate: pick.candidate,
                permissionMode: pick.resolvedPermissionMode,
                prompt,
                title: `${titlePrefix} In-Place Slice ${waveKey}: ${targetWave.title}`,
                waveId: targetWave.id,
              });
              return { ok: true as const, wave: waveInPlace, pick, threadId };
            } catch (err) {
              return {
                ok: false as const,
                wave: waveInPlace,
                pick,
                error: err instanceof Error ? err.message : String(err),
              };
            }
          }),
        );

        const dispatchedRunning: Array<{
          readonly wave: WaveRecord;
          readonly candidate: ModelCandidate;
          readonly threadId: string;
        }> = [];
        for (const res of spawnedInPlace) {
          if (res.ok) {
            const updatedWave: WaveRecord = {
              ...res.wave,
              status: "running",
              isolationMode: "in_place",
              threadId: res.threadId,
              activeCandidateId: res.pick.candidate.id,
              activeProviderId: res.pick.candidate.providerId,
              activeModel: res.pick.candidate.model,
              attemptedCandidateIds: Array.from(
                new Set([...(res.wave.attemptedCandidateIds ?? []), res.pick.candidate.id]),
              ),
              lastActivityAt: now,
              stalledAt: null,
              updatedAt: now,
            };
            store.upsertWave(updatedWave);
            dispatchedRunning.push({
              wave: updatedWave,
              candidate: res.pick.candidate,
              threadId: res.threadId,
            });
          } else {
            store.upsertWave({
              ...res.wave,
              status: "failed",
              threadId: null,
              summary: `Spawn failed: ${res.error}`,
              updatedAt: now,
            });
          }
        }

        const refreshedWaves = store.listWaves(run.id);
        const allRunning = refreshedWaves.filter((w) => w.status === "running");
        if (allRunning.length === 0) {
          const errMsg = spawnedInPlace
            .map((r) => (!r.ok ? r.error : ""))
            .filter(Boolean)
            .join("; ");
          run = {
            ...run,
            status: "blocked",
            blockedReason: `Failed to spawn in-place parallel wave slice thread(s): ${errMsg || "unknown error"}`,
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "stage.dispatch_error",
            stage: "waves",
            message: run.blockedReason ?? "In-place parallel wave spawn failed",
          });
          publishRunUpdate(run.id, "stage.dispatch_error");
          return run;
        }

        const refreshedRunInPlace = store.getRun(run.id) ?? run;
        const lead = dispatchedRunning[0];
        const leadWave = lead?.wave ?? allRunning[0];
        const leadWaveIdx = leadWave
          ? Math.max(
              0,
              refreshedWaves.findIndex((w) => w.id === leadWave.id),
            )
          : refreshedRunInPlace.currentWaveIndex;

        run = {
          ...refreshedRunInPlace,
          status: "waiting_agent",
          currentWaveIndex: leadWaveIdx,
          activeThreadId: lead?.threadId ?? leadWave?.threadId ?? refreshedRunInPlace.activeThreadId,
          activeModelStage: leadWave ? resolveWaveModelStage(leadWave) : "worker",
          activeCandidateId:
            lead?.candidate.id ?? leadWave?.activeCandidateId ?? refreshedRunInPlace.activeCandidateId,
          activeProviderId:
            lead?.candidate.providerId ??
            leadWave?.activeProviderId ??
            refreshedRunInPlace.activeProviderId,
          activeModel: lead?.candidate.model ?? leadWave?.activeModel ?? refreshedRunInPlace.activeModel,
          lastWorkerProviderId:
            lead?.candidate.providerId ??
            leadWave?.activeProviderId ??
            refreshedRunInPlace.lastWorkerProviderId,
          lastWorkerModel:
            lead?.candidate.model ?? leadWave?.activeModel ?? refreshedRunInPlace.lastWorkerModel,
          blockedReason: null,
          updatedAt: Date.now(),
        };
        store.updateRun(run);

        const sliceDesc = dispatchedRunning
          .map(
            (s) =>
              `${s.wave.waveKey || `w${s.wave.seq}`}@${s.candidate.providerId}/${s.candidate.model}`,
          )
          .join(" + ");
        store.appendEvent({
          runId: run.id,
          kind: "stage.dispatched",
          stage: "waves",
          message: `Dispatched ${dispatchedRunning.length} in-place parallel slice(s) (zero worktree, concurrency ${allRunning.length}/${run.effectiveConcurrency}): ${sliceDesc}.`,
          payload: {
            inPlaceParallel: true,
            slices: dispatchedRunning.map((s) => ({
              waveId: s.wave.id,
              waveKey: s.wave.waveKey,
              threadId: s.threadId,
              providerId: s.candidate.providerId,
              model: s.candidate.model,
            })),
          },
        });
        publishRunUpdate(run.id, "stage.dispatched");
        return run;
      }

      if (frontier.useWorktree) {
        // P2-R5-1: Capture a pre-run baseline checkpoint on pure-worktree runs (when no checkpoint
        // exists yet and no prior wave has passed) so post-wave remediation retains pre-existing
        // user untracked/dirty baseline hashes even when no serial/in_place wave preceded worktrees.
        if (
          frontier.runningWaves.length === 0 &&
          !waves.some((w) => w.status === "passed") &&
          store.listCheckpoints(run.id).length === 0
        ) {
          try {
            const cp = await hostClient.call(
              "createCheckpoint",
              { cwd: run.environmentPath },
              { hostId: run.hostId, timeoutMs: 30_000 },
            );
            if (cp.ok && cp.headSha) {
              const cpRecord: CheckpointRecord = {
                id: `cp_${randomUUID().slice(0, 8)}`,
                runId: run.id,
                waveId: frontier.readyToDispatch[0]?.id ?? null,
                headSha: cp.headSha,
                stashTreeSha: cp.stashTreeSha,
                branchName: cp.branchName,
                untrackedFiles: cp.untrackedFiles ?? [],
                untrackedHashes: cp.untrackedHashes ?? {},
                createdAt: Date.now(),
                restoredAt: null,
              };
              store.insertCheckpoint(cpRecord);
              store.appendEvent({
                runId: run.id,
                kind: "checkpoint.created",
                stage: "waves",
                message: `Captured pre-run Git baseline checkpoint ${cpRecord.id} (${cp.headSha.slice(0, 8)}) before parallel worktree dispatch.`,
              });
            }
          } catch (err) {
            store.appendEvent({
              runId: run.id,
              kind: "checkpoint.warning",
              stage: "waves",
              message: `Pre-run worktree baseline checkpoint skipped: ${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
        // P0-2 Root Fix: When prior serial foundation wave(s) already passed on the integration
        // checkout and left uncommitted tracked edits, create a local WIP checkpoint commit FIRST
        // so isolated parallel worktrees branch cleanly WITH those foundation changes (and get
        // squashed back to baseSha into 1 clean commit at archive_commit — never pushed).
        if (frontier.runningWaves.length === 0 && waves.some((w) => w.status === "passed")) {
          let wipError: string | null = null;
          try {
            const wip = await hostClient.call(
              "localCommit",
              {
                cwd: run.environmentPath,
                message: `chore(spec-harness): wip foundation checkpoint before parallel worktrees [run:${run.id}]`,
                runId: run.id,
              },
              { hostId: run.hostId, timeoutMs: 45_000 },
            );
            if (!wip.ok) {
              wipError = wip.error ?? "localCommit returned ok=false";
            } else if (!wip.nothingToCommit) {
              run = {
                ...run,
                wipCommitCount: (run.wipCommitCount ?? 0) + 1,
                updatedAt: Date.now(),
              };
              store.updateRun(run);
              store.appendEvent({
                runId: run.id,
                kind: "checkpoint.wip_committed",
                stage: "waves",
                message: `Committed local WIP foundation snapshot (${wip.commitSha?.slice(0, 8) ?? "ok"}) so parallel worktrees inherit prior serial wave changes (auto-squashed or unwound on archive; never pushed).`,
                payload: { commitSha: wip.commitSha, wipCommitCount: run.wipCommitCount },
              });
            }
          } catch (err) {
            wipError = err instanceof Error ? err.message : String(err);
          }
          // P2-3 Fail-Closed: Never proceed to create worktrees if WIP foundation commit failed!
          if (wipError) {
            const reason = `Failed to commit local WIP foundation snapshot before parallel worktrees: ${wipError}`;
            run = {
              ...run,
              status: "blocked",
              blockedReason: reason,
              updatedAt: Date.now(),
            };
            store.updateRun(run);
            store.appendEvent({
              runId: run.id,
              kind: "checkpoint.wip_failed",
              stage: "waves",
              message: reason,
              payload: { error: wipError },
            });
            publishRunUpdate(run.id, "checkpoint.wip_failed");
            return run;
          }
        }

        const pickByWaveId = selectCandidatesForWaveBatch({
          waves: frontier.readyToDispatch,
          hostId: run.hostId,
          cascades,
          healthRecords: health,
          catalog,
          now: Date.now(),
        });

        if (pickByWaveId.size === 0) {
          run = {
            ...run,
            status: "blocked",
            blockedReason:
              'No healthy model candidate configured for stage "worker". Add or enable a model in Spec Harness Model Cascades, or reset cooldowns.',
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "model.unavailable",
            stage: "waves",
            message: run.blockedReason ?? "No worker model available",
          });
          publishRunUpdate(run.id, "model.unavailable");
          return run;
        }
        const hasStrongWt = frontier.readyToDispatch.some(
          (w) => resolveWaveModelStage(w) === "worker_strong",
        );
        const strongMountedSkillsWt = hasStrongWt
          ? await resolveMountedSkillsForStage(run, "worker_strong", settings, project)
          : mountedSkills;

        // Sequentially prepare isolated slice worktrees on integration checkout to avoid git lock contention.
        const prepared: Array<{
          readonly wave: WaveRecord;
          readonly pick: NonNullable<ReturnType<typeof pickByWaveId.get>>;
          readonly worktreePath: string;
          readonly branchName: string | null;
          readonly baseSha: string | null;
          readonly sideEffectHash: string | null;
        }> = [];
        const prepErrors: string[] = [];

        for (let i = 0; i < frontier.readyToDispatch.length; i += 1) {
          const targetWave = frontier.readyToDispatch[i];
          const pick = targetWave ? pickByWaveId.get(targetWave.id) : undefined;
          if (!targetWave || !pick) continue;
          const waveKey = targetWave.waveKey || `w${targetWave.seq}`;
          try {
            const wt = await hostClient.call(
              "createSliceWorktree",
              {
                cwd: run.environmentPath,
                runId: run.id,
                waveKey,
              },
              { hostId: run.hostId, timeoutMs: 30_000 },
            );
            if (!wt.ok || !wt.worktreePath) {
              prepErrors.push(`${waveKey}: ${wt.error ?? "worktree creation failed"}`);
              if (prepared.length === 0 && frontier.runningWaves.length === 0) {
                break;
              }
              continue;
            }
            let sideEffectHash: string | null = null;
            try {
              const inspected = await hostClient.call(
                "inspectSliceWorktree",
                { worktreePath: wt.worktreePath, baseSha: wt.baseSha },
                { hostId: run.hostId, timeoutMs: 15_000 },
              );
              if (inspected.exists) {
                sideEffectHash = inspected.sideEffectHash;
              }
            } catch {
              sideEffectHash = null;
            }
            prepared.push({
              wave: targetWave,
              pick,
              worktreePath: wt.worktreePath,
              branchName: wt.branchName,
              baseSha: wt.baseSha,
              sideEffectHash,
            });
          } catch (err) {
            prepErrors.push(`${waveKey}: ${err instanceof Error ? err.message : String(err)}`);
            if (prepared.length === 0 && frontier.runningWaves.length === 0) {
              break;
            }
          }
        }

        if (prepared.length === 0) {
          if (frontier.runningWaves.length > 0) {
            store.appendEvent({
              runId: run.id,
              kind: "worktree.warning",
              stage: "waves",
              message: `Could not prepare additional parallel slice(s): ${prepErrors.join("; ")}`,
            });
            publishRunUpdate(run.id, "worktree.warning");
            return run;
          }
          run = {
            ...run,
            status: "blocked",
            blockedReason: `Failed to prepare parallel slice worktree(s): ${prepErrors.join("; ") || "unknown error"}`,
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "worktree.error",
            stage: "waves",
            message: run.blockedReason ?? "Worktree preparation failed",
          });
          publishRunUpdate(run.id, "worktree.error");
          return run;
        }

        const now = Date.now();
        const titlePrefix = `[SH:${run.changeId}]`;
        const currentRunSnapshot = run;

        const spawnedSlices = await Promise.all(
          prepared.map(async (item) => {
            const waveWithWt: WaveRecord = {
              ...item.wave,
              isolationMode: "worktree",
              worktreePath: item.worktreePath,
              branchName: item.branchName,
              baseSha: item.baseSha,
              mergeStatus: "none",
              status: "running",
              updatedAt: now,
            };
            const antiGoodhartForWt =
              project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
            const sliceSkillsWt =
              item.pick.modelStage === "worker_strong" ? strongMountedSkillsWt : mountedSkills;
            const prompt = buildWaveWorkerPrompt({
              run: currentRunSnapshot,
              wave: waveWithWt,
              settledDecisions,
              mountedSkills: sliceSkillsWt,
              fastGates: project?.fastGates ?? [],
              scopeEnforcementMode: antiGoodhartForWt.scopeEnforcementMode ?? "flexible",
              protectedGlobs: antiGoodhartForWt.protectedGlobs,
            });
            const waveKey = item.wave.waveKey || `w${item.wave.seq}`;
            try {
              const threadId = await spawnStageThread({
                run: currentRunSnapshot,
                candidate: item.pick.candidate,
                permissionMode: item.pick.resolvedPermissionMode,
                prompt,
                title: `${titlePrefix} Slice ${waveKey}: ${item.wave.title}`,
                worktreePath: item.worktreePath,
                waveId: item.wave.id,
              });
              return { ok: true as const, item, waveWithWt, threadId };
            } catch (err) {
              return {
                ok: false as const,
                item,
                waveWithWt,
                error: err instanceof Error ? err.message : String(err),
              };
            }
          }),
        );

        const dispatchedRunning: Array<{
          readonly wave: WaveRecord;
          readonly candidate: ModelCandidate;
          readonly threadId: string;
        }> = [];
        for (const res of spawnedSlices) {
          if (res.ok) {
            const updatedWave: WaveRecord = {
              ...res.waveWithWt,
              status: "running",
              threadId: res.threadId,
              activeCandidateId: res.item.pick.candidate.id,
              activeProviderId: res.item.pick.candidate.providerId,
              activeModel: res.item.pick.candidate.model,
              attemptedCandidateIds: Array.from(
                new Set([
                  ...(res.item.wave.attemptedCandidateIds ?? []),
                  res.item.pick.candidate.id,
                ]),
              ),
              lastActivityAt: now,
              lastSideEffectHash: res.item.sideEffectHash,
              stalledAt: null,
              updatedAt: now,
            };
            store.upsertWave(updatedWave);
            dispatchedRunning.push({
              wave: updatedWave,
              candidate: res.item.pick.candidate,
              threadId: res.threadId,
            });
          } else {
            store.upsertWave({
              ...res.waveWithWt,
              status: "failed",
              threadId: null,
              summary: `Spawn failed: ${res.error}`,
              updatedAt: now,
            });
          }
        }

        const refreshedWaves = store.listWaves(run.id);
        const allRunning = refreshedWaves.filter((w) => w.status === "running");
        if (allRunning.length === 0) {
          const errMsg = spawnedSlices
            .map((r) => (!r.ok ? r.error : ""))
            .filter(Boolean)
            .join("; ");
          run = {
            ...run,
            status: "blocked",
            blockedReason: `Failed to spawn parallel wave slice thread(s): ${errMsg || "unknown error"}`,
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "stage.dispatch_error",
            stage: "waves",
            message: run.blockedReason ?? "Parallel wave spawn failed",
          });
          publishRunUpdate(run.id, "stage.dispatch_error");
          return run;
        }

        const refreshedRunWt = store.getRun(run.id) ?? run;
        const lead = dispatchedRunning[0];
        const leadWave = lead?.wave ?? allRunning[0];
        const leadWaveIdx = leadWave
          ? Math.max(
              0,
              refreshedWaves.findIndex((w) => w.id === leadWave.id),
            )
          : refreshedRunWt.currentWaveIndex;

        run = {
          ...refreshedRunWt,
          status: "waiting_agent",
          currentWaveIndex: leadWaveIdx,
          activeThreadId: lead?.threadId ?? leadWave?.threadId ?? refreshedRunWt.activeThreadId,
          activeModelStage: leadWave ? resolveWaveModelStage(leadWave) : "worker",
          activeCandidateId:
            lead?.candidate.id ?? leadWave?.activeCandidateId ?? refreshedRunWt.activeCandidateId,
          activeProviderId:
            lead?.candidate.providerId ??
            leadWave?.activeProviderId ??
            refreshedRunWt.activeProviderId,
          activeModel: lead?.candidate.model ?? leadWave?.activeModel ?? refreshedRunWt.activeModel,
          lastWorkerProviderId:
            lead?.candidate.providerId ??
            leadWave?.activeProviderId ??
            refreshedRunWt.lastWorkerProviderId,
          lastWorkerModel:
            lead?.candidate.model ?? leadWave?.activeModel ?? refreshedRunWt.lastWorkerModel,
          blockedReason: null,
          updatedAt: Date.now(),
        };
        store.updateRun(run);

        const sliceDesc = dispatchedRunning
          .map(
            (s) =>
              `${s.wave.waveKey || `w${s.wave.seq}`}@${s.candidate.providerId}/${s.candidate.model}`,
          )
          .join(" + ");
        store.appendEvent({
          runId: run.id,
          kind: "stage.dispatched",
          stage: "waves",
          message: `Dispatched ${dispatchedRunning.length} parallel worktree slice(s) (concurrency ${allRunning.length}/${run.effectiveConcurrency}): ${sliceDesc}.${prepErrors.length ? ` Warnings: ${prepErrors.join("; ")}` : ""}`,
          payload: {
            parallelWorktree: true,
            slices: dispatchedRunning.map((s) => ({
              waveId: s.wave.id,
              waveKey: s.wave.waveKey,
              threadId: s.threadId,
              worktreePath: s.wave.worktreePath,
              branchName: s.wave.branchName,
              providerId: s.candidate.providerId,
              model: s.candidate.model,
            })),
          },
        });
        publishRunUpdate(run.id, "stage.dispatched");
        return run;
      }

      // Single-wave serial execution in integration checkout: align currentWaveIndex to the frontier pick.
      serialTargetWave = frontier.readyToDispatch[0] ?? null;
      if (serialTargetWave) {
        const targetIdx = waves.findIndex((w) => w.id === serialTargetWave?.id);
        if (targetIdx >= 0 && targetIdx !== run.currentWaveIndex) {
          run = { ...run, currentWaveIndex: targetIdx, updatedAt: Date.now() };
          store.updateRun(run);
        }
      }
    }

    const waves = store.listWaves(run.id);
    let activeWave = serialTargetWave ?? waves[run.currentWaveIndex] ?? waves[0] ?? null;
    const effectiveModelStage: ModelStage =
      run.stage === "waves" ? resolveWaveModelStage(activeWave) : modelStage;
    const effectiveMountedSkills =
      effectiveModelStage !== modelStage
        ? await resolveMountedSkillsForStage(run, effectiveModelStage, settings, project)
        : mountedSkills;

    const selection = selectModelCandidate({
      stage: effectiveModelStage,
      hostId: run.hostId,
      cascades,
      healthRecords: health,
      catalog,
      lastWorkerSignature,
      heterogeneousReview: settings.failover.heterogeneousReview,
      now: Date.now(),
    });

    if (!selection.candidate) {
      run = {
        ...run,
        status: "blocked",
        blockedReason: `No healthy model candidate configured for stage "${effectiveModelStage}". Add or enable a model in Spec Harness Model Cascades, or reset cooldowns.`,
        updatedAt: Date.now(),
      };
      store.updateRun(run);
      store.appendEvent({
        runId: run.id,
        kind: "model.unavailable",
        stage: run.stage,
        message: run.blockedReason ?? "No model candidate available",
        payload: { modelStage: effectiveModelStage, skippedReasons: selection.skippedReasons },
      });
      publishRunUpdate(run.id, "model.unavailable");
      return run;
    }

    const candidate = selection.candidate;
    const findings = store.listFindings(run.id);

    // Pre-wave Git checkpoint before worker/remediation writes.
    if (run.stage === "waves" && activeWave && !activeWave.checkpointId) {
      try {
        const cp = await hostClient.call(
          "createCheckpoint",
          { cwd: run.environmentPath },
          { hostId: run.hostId, timeoutMs: 30_000 },
        );
        if (cp.ok && cp.headSha) {
          const checkpoint: CheckpointRecord = {
            id: `cp_${randomUUID().slice(0, 8)}`,
            runId: run.id,
            waveId: activeWave.id,
            headSha: cp.headSha,
            stashTreeSha: cp.stashTreeSha,
            branchName: cp.branchName,
            untrackedFiles: cp.untrackedFiles ?? [],
            untrackedHashes: cp.untrackedHashes ?? {},
            createdAt: Date.now(),
            restoredAt: null,
          };
          store.insertCheckpoint(checkpoint);
          activeWave = {
            ...activeWave,
            checkpointId: checkpoint.id,
            status: "running",
            updatedAt: Date.now(),
          };
          store.upsertWave(activeWave);
          store.appendEvent({
            runId: run.id,
            kind: "checkpoint.created",
            stage: run.stage,
            message: `Captured pre-wave Git checkpoint ${checkpoint.id} (${checkpoint.headSha.slice(0, 8)}).`,
            payload: { checkpointId: checkpoint.id, headSha: checkpoint.headSha },
          });
        }
      } catch (err) {
        store.appendEvent({
          runId: run.id,
          kind: "checkpoint.warning",
          stage: run.stage,
          message: `Pre-wave checkpoint skipped: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    // Physical read-only pre-review tree fingerprint for spec_review.
    let reviewPreFingerprint = run.reviewPreFingerprint;
    if (run.stage === "spec_review") {
      try {
        reviewPreFingerprint = await hostClient.call(
          "captureTreeFingerprint",
          { cwd: run.environmentPath },
          { hostId: run.hostId, timeoutMs: 20_000 },
        );
      } catch {
        reviewPreFingerprint = null;
      }
    }

    let prompt = "";
    const titlePrefix = `[SH:${run.changeId}]`;
    let threadTitle = `${titlePrefix} ${run.stage}`;

    if (run.stage === "spec_review") {
      prompt = buildSpecReviewPrompt({
        run,
        findings,
        settledDecisions,
        mountedSkills,
        builtInPlaybookEnabled: settings.enableBuiltInStagePlaybooks,
      });
      threadTitle = `${titlePrefix} Spec Review`;
    } else if (run.stage === "preflight") {
      prompt = buildPreflightPrompt({
        run,
        waves,
        settledDecisions,
        mountedSkills,
      });
      threadTitle = `${titlePrefix} Preflight`;
    } else if (run.stage === "plan") {
      const recentEvents = store.listEvents(run.id, 30);
      const lastRejection = recentEvents.find((e) => e.kind === "plan.rejected");
      const feedback =
        typeof lastRejection?.payload?.feedback === "string"
          ? lastRejection.payload.feedback
          : null;
      const antiGoodhartForPlan =
        project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
      prompt = buildPlanPrompt({
        run,
        existingWaves: waves,
        settledDecisions,
        operatorFeedback: feedback,
        mountedSkills,
        builtInPlaybookEnabled: settings.enableBuiltInStagePlaybooks,
        fastGates: project?.fastGates ?? [],
        parallelIsolation: effectiveFailover.parallelIsolation,
        scopeEnforcementMode: antiGoodhartForPlan.scopeEnforcementMode ?? "flexible",
      });
      threadTitle = `${titlePrefix} Wave DAG Plan`;
    } else if (run.stage === "waves") {
      const wave = activeWave ?? {
        id: `wave_${randomUUID().slice(0, 8)}`,
        runId: run.id,
        seq: 1,
        waveKey: "w1",
        title: `Implement ${run.changeId}`,
        dependsOn: [],
        executionMode: "serial" as const,
        maxConcurrency: 1,
        taskItems: [],
        allowedScope: [],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        status: "running" as const,
        threadId: null,
        checkpointId: null,
        ...defaultWaveM2Fields(),
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const antiGoodhartForSerial =
        project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
      prompt = buildWaveWorkerPrompt({
        run,
        wave,
        settledDecisions,
        mountedSkills: effectiveMountedSkills,
        fastGates: project?.fastGates ?? [],
        scopeEnforcementMode: antiGoodhartForSerial.scopeEnforcementMode ?? "flexible",
        protectedGlobs: antiGoodhartForSerial.protectedGlobs,
      });
      threadTitle = `${titlePrefix} Wave #${wave.seq}: ${wave.title}`;
    } else if (run.stage === "remediation") {
      // P1-R3-1, P0-R4-1 & P1-R5-1: Remediation is an explicitly authorized Host recovery stage
      // that may edit files across previously submitted slices to fix gate/review failures —
      // EXCEPT when:
      // (a) remediation was triggered by `sibling-scope-tampered` / `sibling-freeze-missing`, OR
      // (b) a passed `in_place` wave still shares its checkpointId with a non-passed non-`in_place`
      //     wave (e.g. a serial retry wave on that same checkpoint), in which case that passed
      //     sibling MUST retain its frozen hashes so serial retry `diff_guard` never deadlocks on
      //     `sibling-freeze-missing` and keeps protecting the passed sibling!
      const hasTamperViolation = Boolean(
        activeWave?.diffGuard &&
          !activeWave.diffGuard.passed &&
          activeWave.diffGuard.violations.some(
            (v) => v.ruleId === "sibling-scope-tampered" || v.ruleId === "sibling-freeze-missing",
          ),
      );
      if (!hasTamperViolation) {
        for (const w of waves) {
          if (w.postSubmitFileHashes == null) continue;
          const isProtectedSameCpSibling =
            w.status === "passed" &&
            w.isolationMode === "in_place" &&
            Boolean(w.checkpointId) &&
            waves.some(
              (other) =>
                other.id !== w.id &&
                other.checkpointId === w.checkpointId &&
                other.status !== "passed" &&
                other.isolationMode !== "in_place",
            );
          if (!isProtectedSameCpSibling) {
            store.upsertWave({ ...w, postSubmitFileHashes: null, updatedAt: Date.now() });
          }
        }
      }
      const lastGateFailure =
        run.milestoneGate && (!run.milestoneGate.passed || run.milestoneGate.treeTampered)
          ? run.milestoneGate
          : run.holdoutGate && (!run.holdoutGate.passed || run.holdoutGate.treeTampered)
            ? run.holdoutGate
            : activeWave?.fastGate ?? null;
      const effRemediation = resolveEffectiveEfficiency(
        settings.efficiency,
        project?.efficiencyOverride,
        run.optionsOverride?.efficiency,
      );
      const antiGoodhartForRemediation =
        project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
      prompt = buildRemediationPrompt({
        run,
        wave: activeWave,
        findings,
        settledDecisions,
        lastGateFailure,
        lastDiffGuard: activeWave?.diffGuard ?? null,
        mountedSkills,
        arbitrationEnabled: effRemediation.reviewArbitrationMode !== "off",
        scopeEnforcementMode: antiGoodhartForRemediation.scopeEnforcementMode ?? "flexible",
      });
      threadTitle = `${titlePrefix} Remediation #${run.reviewRound + 1}`;
    } else if (run.stage === "simplify") {
      for (const w of waves) {
        if (w.postSubmitFileHashes != null) {
          store.upsertWave({ ...w, postSubmitFileHashes: null, updatedAt: Date.now() });
        }
      }
      const diff = await hostClient.call(
        "readDiff",
        {
          cwd: run.environmentPath,
          baseSha: run.baseSha,
          maxBytes: 16_000,
        },
        { hostId: run.hostId, timeoutMs: 30_000 },
      );
      prompt = buildSimplifyPrompt({
        run,
        diffStat: diff.stat,
        settledDecisions,
        mountedSkills,
      });
      threadTitle = `${titlePrefix} Simplify`;
    }

    const threadId = await spawnStageThread({
      run,
      candidate,
      permissionMode: selection.resolvedPermissionMode,
      prompt,
      title: threadTitle,
      waveId: run.stage === "waves" ? (activeWave?.id ?? null) : null,
    });

    const isWorkerWriteStage = run.stage === "waves" || run.stage === "remediation";
    const now = Date.now();
    const refreshedAfterSpawn = store.getRun(run.id) ?? run;
    run = {
      ...refreshedAfterSpawn,
      status: "waiting_agent",
      activeThreadId: threadId,
      activeModelStage: effectiveModelStage,
      activeCandidateId: candidate.id,
      activeProviderId: candidate.providerId,
      activeModel: candidate.model,
      attemptedCandidateIds: [candidate.id],
      lastWorkerProviderId: isWorkerWriteStage
        ? candidate.providerId
        : refreshedAfterSpawn.lastWorkerProviderId,
      lastWorkerModel: isWorkerWriteStage ? candidate.model : refreshedAfterSpawn.lastWorkerModel,
      reviewPreFingerprint,
      blockedReason: null,
      updatedAt: now,
    };
    store.updateRun(run);

    if (run.stage === "waves" && activeWave) {
      let initialSideEffectHash = activeWave.lastSideEffectHash;
      try {
        const fp = await hostClient.call(
          "captureTreeFingerprint",
          { cwd: run.environmentPath },
          { hostId: run.hostId, timeoutMs: 15_000 },
        );
        initialSideEffectHash = fp.combinedHash;
      } catch {
        // Best-effort baseline for liveness probe
      }
      store.upsertWave({
        ...activeWave,
        status: "running",
        isolationMode: "serial",
        threadId,
        activeCandidateId: candidate.id,
        activeProviderId: candidate.providerId,
        activeModel: candidate.model,
        attemptedCandidateIds: Array.from(
          new Set([...(activeWave.attemptedCandidateIds ?? []), candidate.id]),
        ),
        lastActivityAt: now,
        lastSideEffectHash: initialSideEffectHash,
        stalledAt: null,
        updatedAt: now,
      });
    }

    store.appendEvent({
      runId: run.id,
      kind: "stage.dispatched",
      stage: run.stage,
      message: `Dispatched ${run.stage} to ${candidate.providerId}/${candidate.model} (thread ${threadId})${selection.heterogeneousCollisionAvoided ? " [heterogeneous anti-collision]" : ""}${selection.heterogeneousFallback ? " [same-model review fallback]" : ""}.`,
      payload: {
        threadId,
        candidateId: candidate.id,
        providerId: candidate.providerId,
        model: candidate.model,
        heterogeneousCollisionAvoided: selection.heterogeneousCollisionAvoided,
      },
    });
    publishRunUpdate(run.id, "stage.dispatched");
    return run;
  }

  async function applyTransitionLocked(
    runId: string,
    event: TransitionEvent,
    options?: { readonly autoDrive?: boolean; readonly diffMetrics?: DiffMetrics | null },
  ): Promise<RunRecord> {
    let run = store.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const settings = store.getSettings();
    const project = store.getProject(run.projectKey);
    const waves = store.listWaves(run.id);
    const findings = store.listFindings(run.id);
    const amendments = store.listAmendments(run.id);
    const clarifications = store.listClarifications(run.id);
    const now = Date.now();
    const effEfficiency = resolveEffectiveEfficiency(
      settings.efficiency,
      project?.efficiencyOverride,
      run.optionsOverride?.efficiency,
    );

    const decision = evaluateTransition({
      run,
      waves,
      findings,
      amendments,
      clarifications,
      budget: resolveEffectiveBudget(settings.budget, run.optionsOverride),
      efficiency: effEfficiency,
      diffMetrics: options?.diffMetrics ?? null,
      event,
      now,
    });

    const stageChanged = decision.nextStage !== run.stage;
    const detachPlanThread =
      event.type === "plan_submitted" && !event.autoApprove;
    const preserveReviewFingerprint =
      event.type === "review_finished" &&
      !event.treeTampered &&
      decision.nextStage === "remediation";
    const resetDeliveryOversightOnRemediation =
      decision.nextStage === "remediation" &&
      (run.parentOversightStatus === "delivery_approved" ||
        run.parentOversightStatus === "awaiting_delivery_signoff");
    run = {
      ...run,
      stage: decision.nextStage,
      status: decision.nextStatus,
      currentWaveIndex: decision.nextWaveIndex,
      reviewRound: decision.nextReviewRound,
      premiseStrikes: decision.nextPremiseStrikes,
      lastPremiseHash: decision.nextPremiseHash,
      blockedReason: decision.blockedReason,
      ...(resetDeliveryOversightOnRemediation
        ? { parentOversightStatus: "milestone_approved" as ParentOversightStatus }
        : {}),
      ...(stageChanged || detachPlanThread
        ? {
            activeThreadId: null,
            activeModelStage: null,
            activeCandidateId: null,
            attemptedCandidateIds: [],
            ...(preserveReviewFingerprint ? {} : { reviewPreFingerprint: null }),
          }
        : {}),
      ...(decision.nextStage === "completed" ? { completedAt: now } : {}),
      updatedAt: now,
    };
    store.updateRun(run);
    // P1-1: When routing into remediation, mark any still-running active wave as "failed" so
    // subsequent post-remediation fast_gate / diff_guard failures NEVER mistake the run for a
    // fresh wave submission and wake the stale wave worker thread.
    if (decision.nextStage === "remediation") {
      const runningWave = waves[run.currentWaveIndex] ?? null;
      if (runningWave && runningWave.status === "running") {
        store.upsertWave({
          ...runningWave,
          status: "failed",
          updatedAt: now,
        });
      }
    }
    if (decision.simplifySkippedReason) {
      const nextSkipped = Array.from(new Set([...(run.skippedStages ?? []), "simplify" as const]));
      run = { ...run, skippedStages: nextSkipped };
      store.updateRun(run);
      store.appendEvent({
        runId: run.id,
        kind: "simplify.skipped",
        stage: decision.nextStage,
        message: `Skipped simplify pass: ${decision.simplifySkippedReason}.`,
        payload: {
          reason: decision.simplifySkippedReason,
          simplifyPolicy: effEfficiency.simplifyPolicy,
          diffMetrics: options?.diffMetrics ?? null,
        },
      });
    }
    store.appendEvent({
      runId: run.id,
      kind: "stage.transition",
      stage: run.stage,
      message: decision.auditMessage,
      payload: {
        eventType: event.type,
        nextStage: decision.nextStage,
        nextStatus: decision.nextStatus,
      },
    });
    if (
      decision.nextStatus === "blocked" &&
      decision.blockedReason &&
      /2-strike/i.test(decision.blockedReason)
    ) {
      const rat = applyE3RatchetLocked({
        runId: run.id,
        trigger: "two_strike_breaker",
        reason: decision.blockedReason ?? "2-strike premise circuit breaker tripped.",
      });
      if (rat.triggered && rat.run) {
        run = rat.run;
      }
    }
    publishRunUpdate(run.id, "stage.transition");

    if (options?.autoDrive !== false && run.status === "running") {
      run = await driveRunLocked(run.id);
    }
    return run;
  }

  const NON_WARM_FIXABLE_GUARD_RULES = new Set([
    "sibling-freeze-missing",
    "sibling-scope-tampered",
    "diff-truncated",
  ]);

  /**
   * Shared deep eligibility check for Opt 2 warm-thread in-place repair (used by BOTH serial
   * waves and isolated worktree slices so integrity rules, budget ceilings, and 2-Strike
   * circuit breaker accounting stay 100% unified with zero divergence).
   */
  async function evaluateWarmFixEligibility(params: {
    readonly run: RunRecord;
    readonly wave: WaveRecord | null;
    readonly settings: GlobalSettings;
    readonly project: ProjectConfig | null;
    readonly failureStage: "fast_gate" | "diff_guard";
    readonly failureReason: string;
    readonly fastGateFailure: GateRunSummary | null;
    readonly diffGuardFailure: AntiGoodhartReport | null;
    readonly now: number;
  }): Promise<
    | { readonly eligible: false }
    | {
        readonly eligible: true;
        readonly threadId: string;
        readonly attemptNumber: number;
        readonly maxAttempts: number;
        readonly nextStrikes: number;
        readonly premiseHash: string;
      }
  > {
    const {
      run,
      wave,
      settings,
      project,
      failureStage,
      failureReason,
      fastGateFailure,
      diffGuardFailure,
      now,
    } = params;
    const eff = resolveEffectiveEfficiency(
      settings.efficiency,
      project?.efficiencyOverride,
      run.optionsOverride?.efficiency,
    );
    if (eff.warmWorkerFixMode !== "first_failure" || eff.warmWorkerFixMaxAttempts <= 0) {
      return { eligible: false };
    }
    if (!wave?.threadId) {
      return { eligible: false };
    }
    const priorAttempts = wave.warmFixAttempts ?? 0;
    if (priorAttempts >= eff.warmWorkerFixMaxAttempts) {
      return { eligible: false };
    }
    if (fastGateFailure?.treeTampered) {
      return { eligible: false };
    }
    if (
      diffGuardFailure?.violations.some(
        (v) => v.severity === "error" && NON_WARM_FIXABLE_GUARD_RULES.has(v.ruleId),
      )
    ) {
      return { eligible: false };
    }

    // P2-7: Enforce token/duration budget ceiling BEFORE waking a new LLM turn.
    const effBudget = resolveEffectiveBudget(settings.budget, run.optionsOverride);
    if (evaluateBudget(run, effBudget, now).exceeded) {
      return { eligible: false };
    }

    // P2-6: Enforce 2-Strike premise circuit breaker uniformly across serial & worktree slices.
    const premiseHash = computePremiseHash(failureStage, failureReason);
    const nextStrikes = run.lastPremiseHash === premiseHash ? run.premiseStrikes + 1 : 1;
    if (nextStrikes >= effBudget.maxPremiseStrikes) {
      return { eligible: false };
    }

    try {
      const info = await bb.sdk.threads.get({ threadId: wave.threadId });
      const wakeable =
        Boolean(info) &&
        info.archivedAt == null &&
        (info.status === "idle" || info.status === "active");
      if (!wakeable) return { eligible: false };
    } catch {
      return { eligible: false };
    }

    return {
      eligible: true,
      threadId: wave.threadId,
      attemptNumber: priorAttempts + 1,
      maxAttempts: eff.warmWorkerFixMaxAttempts,
      nextStrikes,
      premiseHash,
    };
  }

  /**
   * Shared Opt 4 helper computing changed-file & net-line metrics for conditional simplify
   * across both panel and single-reviewer review finalization paths (P2-14).
   */
  async function computeSimplifyDiffMetrics(
    run: RunRecord,
    settings: GlobalSettings,
    project: ProjectConfig | null,
  ): Promise<DiffMetrics | null> {
    if (run.track !== "strict") return null;
    const eff = resolveEffectiveEfficiency(
      settings.efficiency,
      project?.efficiencyOverride,
      run.optionsOverride?.efficiency,
    );
    if (eff.simplifyPolicy !== "conditional") return null;
    try {
      const metricsDiff = await hostClient.call(
        "readDiff",
        { cwd: run.environmentPath, baseSha: run.baseSha, maxBytes: 8_192 },
        { hostId: run.hostId, timeoutMs: 25_000 },
      );
      if (metricsDiff.baseRefInvalid || metricsDiff.lineMetricsIncomplete) {
        return null;
      }
      return {
        changedFilesCount: metricsDiff.changedFiles.length,
        changedLinesCount: metricsDiff.addedLines + metricsDiff.deletedLines,
      };
    } catch {
      return null;
    }
  }

  /**
   * Opt 2: Wake the original worker thread for in-place repair on its first Fast Gate or
   * Anti-Goodhart Diff Guard failure (serial waves only — NEVER after remediation or in_place Barrier).
   */
  async function trySerialWarmWorkerFixLocked(params: {
    readonly run: RunRecord;
    readonly activeWave: WaveRecord | null;
    readonly waveWasRunningBeforeGate: boolean;
    readonly waves: readonly WaveRecord[];
    readonly settings: GlobalSettings;
    readonly project: ProjectConfig | null;
    readonly failureStage: "fast_gate" | "diff_guard";
    readonly failureReason: string;
    readonly fastGateFailure: GateRunSummary | null;
    readonly diffGuardFailure: AntiGoodhartReport | null;
  }): Promise<{ readonly handled: boolean; readonly run?: RunRecord }> {
    const {
      run,
      activeWave,
      waveWasRunningBeforeGate,
      waves,
      settings,
      project,
      failureStage,
      failureReason,
      fastGateFailure,
      diffGuardFailure,
    } = params;
    const isPostWaveRemediation =
      waves.length > 0 &&
      waves.every((w) => w.status === "passed") &&
      (run.reviewRound > 0 || run.holdoutGate != null || run.milestoneGate != null);
    // P1-1: Only allow serial warm fix when this gate run came directly from a running wave
    // submission — NEVER after remediation (where activeWave.status was already "failed").
    if (
      !waveWasRunningBeforeGate ||
      isPostWaveRemediation ||
      !activeWave ||
      activeWave.status === "passed" ||
      activeWave.isolationMode === "in_place"
    ) {
      return { handled: false };
    }

    const freshRun = store.getRun(run.id) ?? run;
    const now = Date.now();
    const elig = await evaluateWarmFixEligibility({
      run: freshRun,
      wave: activeWave,
      settings,
      project,
      failureStage,
      failureReason,
      fastGateFailure,
      diffGuardFailure,
      now,
    });
    if (!elig.eligible) {
      return { handled: false };
    }

    const latestBeforeWrite = store.getRun(run.id) ?? freshRun;
    const prevWave = { ...activeWave };
    const prevMutatedRunFields = {
      stage: latestBeforeWrite.stage,
      status: latestBeforeWrite.status,
      activeThreadId: latestBeforeWrite.activeThreadId,
      activeModelStage: latestBeforeWrite.activeModelStage,
      activeCandidateId: latestBeforeWrite.activeCandidateId,
      activeProviderId: latestBeforeWrite.activeProviderId,
      activeModel: latestBeforeWrite.activeModel,
      premiseStrikes: latestBeforeWrite.premiseStrikes,
      lastPremiseHash: latestBeforeWrite.lastPremiseHash,
      blockedReason: latestBeforeWrite.blockedReason,
      updatedAt: latestBeforeWrite.updatedAt,
    };

    // Pre-register running wave & waiting_agent run state BEFORE threads.send so synchronous
    // configure / submitWave callbacks observe consistent wave & stage authorization.
    store.upsertWave({
      ...activeWave,
      status: "running",
      warmFixAttempts: elig.attemptNumber,
      ...(fastGateFailure ? { fastGate: fastGateFailure } : {}),
      ...(diffGuardFailure ? { diffGuard: diffGuardFailure } : {}),
      lastActivityAt: now,
      stalledAt: null,
      updatedAt: now,
    });
    const nextRun: RunRecord = {
      ...latestBeforeWrite,
      stage: "waves",
      status: "waiting_agent",
      activeThreadId: elig.threadId,
      activeModelStage: resolveWaveModelStage(activeWave),
      activeCandidateId: activeWave.activeCandidateId ?? latestBeforeWrite.activeCandidateId,
      activeProviderId: activeWave.activeProviderId ?? latestBeforeWrite.activeProviderId,
      activeModel: activeWave.activeModel ?? latestBeforeWrite.activeModel,
      premiseStrikes: elig.nextStrikes,
      lastPremiseHash: elig.premiseHash,
      blockedReason: null,
      updatedAt: now,
    };
    store.updateRun(nextRun);

    const warmAntiGoodhart =
      project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
    const prompt = buildWarmWorkerFixPrompt({
      run: nextRun,
      wave: activeWave,
      attemptNumber: elig.attemptNumber,
      maxAttempts: elig.maxAttempts,
      fastGateFailure,
      diffGuardFailure,
      scopeEnforcementMode: warmAntiGoodhart.scopeEnforcementMode ?? "flexible",
    });
    try {
      await bb.sdk.threads.send({
        threadId: elig.threadId,
        mode: "auto",
        input: [{ type: "text", text: prompt, mentions: [] }],
      });
    } catch {
      // Restore ONLY the fields mutated by this warm-fix attempt so any persisted E3 ratchets /
      // ephemeralProfile / handoffCount updates are NEVER rolled back (P1-4).
      store.upsertWave(prevWave);
      const latestOnRollback = store.getRun(run.id) ?? nextRun;
      store.updateRun({
        ...latestOnRollback,
        ...prevMutatedRunFields,
      });
      return { handled: false };
    }

    store.appendEvent({
      runId: run.id,
      kind: "wave.warm_fix_dispatched",
      stage: "waves",
      message: `Woke warm worker thread ${elig.threadId} for in-place repair of wave ${activeWave.waveKey || `w${activeWave.seq}`} (attempt ${elig.attemptNumber}/${elig.maxAttempts}; ${failureStage} failed).`,
      payload: {
        waveId: activeWave.id,
        waveKey: activeWave.waveKey || `w${activeWave.seq}`,
        threadId: elig.threadId,
        failureStage,
        attemptNumber: elig.attemptNumber,
        maxAttempts: elig.maxAttempts,
        premiseStrikes: elig.nextStrikes,
      },
    });
    publishRunUpdate(run.id, "wave.warm_fix_dispatched");
    return { handled: true, run: store.getRun(run.id) ?? nextRun };
  }

  async function runSliceVerifyAndFastGatesLocked(params: {
    readonly run: RunRecord;
    readonly wave: WaveRecord | null;
    readonly verifyCommands?: readonly string[];
    readonly project: ProjectConfig | null;
    readonly settings: GlobalSettings;
  }): Promise<GateRunSummary> {
    const { run, wave, project, settings } = params;
    const enabledFastGates = (project?.fastGates ?? []).filter((g) => g.enabled);
    const eff = resolveEffectiveEfficiency(
      settings.efficiency,
      project?.efficiencyOverride,
      run.optionsOverride?.efficiency,
    );
    const rawVerifyCommands = params.verifyCommands ?? wave?.verifyCommands ?? [];
    const verifyGateCommands =
      eff.runWaveVerifyCommands && rawVerifyCommands.length > 0
        ? buildDeduplicatedVerifyGateCommands(rawVerifyCommands, enabledFastGates)
        : [];

    if (verifyGateCommands.length === 0) {
      return hostClient.call(
        "runGates",
        {
          runId: run.id,
          cwd: run.environmentPath,
          kind: "fast",
          commands: enabledFastGates,
          verifyCleanTree: true,
        },
        { hostId: run.hostId, timeoutMs: 600_000 },
      );
    }

    // Run deduplicated slice-scoped verifyCommands BEFORE read-only project fastGates
    // (with verifyCleanTree: false so slice builds such as refreshing ignored dist bundles
    // succeed cleanly before strict read-only static checks run).
    const verifyReport: GateRunSummary = await hostClient.call(
      "runGates",
      {
        runId: run.id,
        cwd: run.environmentPath,
        kind: "fast",
        commands: verifyGateCommands,
        verifyCleanTree: false,
      },
      { hostId: run.hostId, timeoutMs: 600_000 },
    );
    if (!verifyReport.passed) {
      return verifyReport;
    }

    if (enabledFastGates.length === 0) {
      return verifyReport;
    }

    const fastReport: GateRunSummary = await hostClient.call(
      "runGates",
      {
        runId: run.id,
        cwd: run.environmentPath,
        kind: "fast",
        commands: enabledFastGates,
        verifyCleanTree: true,
      },
      { hostId: run.hostId, timeoutMs: 600_000 },
    );
    return {
      kind: "fast",
      passed: verifyReport.passed && fastReport.passed && !fastReport.treeTampered,
      treeTampered: fastReport.treeTampered,
      beforeFingerprint: fastReport.beforeFingerprint,
      afterFingerprint: fastReport.afterFingerprint,
      results: [...verifyReport.results, ...fastReport.results],
      ranAt: fastReport.ranAt,
    };
  }

  async function executeHostStageLocked(runId: string): Promise<RunRecord> {
    const initialRun = store.getRun(runId);
    if (!initialRun) throw new Error(`Run not found: ${runId}`);
    let run: RunRecord = initialRun;
    const settings = store.getSettings();
    const project = store.getProject(run.projectKey);
    const waves = store.listWaves(run.id);
    const activeWave = waves[run.currentWaveIndex] ?? waves[0] ?? null;

    if (run.stage === "fast_gate") {
      const waveWasRunningBeforeGate = activeWave?.status === "running";
      const isPostWaveRemediationFastGate =
        waves.length > 0 &&
        waves.every((w) => w.status === "passed") &&
        (run.reviewRound > 0 || run.holdoutGate != null || run.milestoneGate != null);
      const frontierVerifyCommands = waveWasRunningBeforeGate
        ? (activeWave?.verifyCommands ?? [])
        : !isPostWaveRemediationFastGate && activeWave?.isolationMode === "in_place"
          ? (activeWave.checkpointId
              ? waves.filter(
                  (w) =>
                    w.isolationMode === "in_place" &&
                    w.checkpointId === activeWave.checkpointId &&
                    (w.status === "passed" || w.id === activeWave.id),
                )
              : [activeWave]
            ).flatMap((w) => w.verifyCommands)
          : [];
      const report: GateRunSummary = await runSliceVerifyAndFastGatesLocked({
        run,
        wave: waveWasRunningBeforeGate ? activeWave : null,
        verifyCommands: frontierVerifyCommands,
        project,
        settings,
      });
      if (activeWave) {
        store.upsertWave({
          ...activeWave,
          fastGate: report,
          updatedAt: Date.now(),
        });
      }
      store.appendEvent({
        runId: run.id,
        kind: "gate.fast",
        stage: "fast_gate",
        message: report.passed && !report.treeTampered
          ? `Fast Gate passed (${report.results.length} check(s)).`
          : `Fast Gate failed (tampered=${report.treeTampered}).`,
        payload: { passed: report.passed, treeTampered: report.treeTampered },
      });
      if (!report.passed && !report.treeTampered) {
        const reason = `Fast Gate failed (${report.results
          .filter((r) => r.required && !r.passed)
          .map((r) => `${r.name} exit=${r.exitCode}`)
          .join(", ") || "check failed"}).`;
        const warm = await trySerialWarmWorkerFixLocked({
          run,
          activeWave: activeWave ? { ...activeWave, fastGate: report } : null,
          waveWasRunningBeforeGate,
          waves,
          settings,
          project,
          failureStage: "fast_gate",
          failureReason: reason,
          fastGateFailure: report,
          diffGuardFailure: null,
        });
        if (warm.handled && warm.run) {
          return warm.run;
        }
      }
      return applyTransitionLocked(
        run.id,
        { type: "fast_gate_finished", report },
        { autoDrive: false },
      );
    }

    if (run.stage === "diff_guard") {
      const waveWasRunningBeforeGate = activeWave?.status === "running";
      const antiGoodhartConfig =
        project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
      const allowInRepoOpenSpec = !run.specLocation || run.specLocation === "in_repo";
      let scanBaseSha: string | null = run.baseSha;
      let ignoreUntrackedHashes: Record<string, string> | undefined;
      let effectiveAllowedScope: string[] = [];

      // P0-1, P0-R2-1, P0-R3-1 & P1-R3-1:
      // 1) Post-wave remediation (all waves already passed AND review/holdout/milestone has run):
      //    diff against run.baseSha across all passed waves' union allowedScope, with NO frozenSiblingScopes.
      // 2) Active in_place Frontier Barrier: diff strictly against pre-frontier snapshot, verify any
      //    still-active frozenSiblingScopes ONCE at the barrier, then consume/clear postSubmitFileHashes
      //    so downstream remediation can legitimately repair files without false `sibling-scope-tampered`.
      // 3) Single serial wave (or serial retry of a failed slice) with preserved pre-wave checkpoint:
      //    diff strictly against that wave's original checkpoint baseline + its own allowedScope (plus
      //    any already-passed same-checkpoint in-place siblings verified via frozenSiblingScopes).
      const isPostWaveRemediation =
        waves.length > 0 &&
        waves.every((w) => w.status === "passed") &&
        (run.reviewRound > 0 || run.holdoutGate != null || run.milestoneGate != null);
      let frozenSiblingScopes:
        | Array<{
            readonly waveKey: string;
            readonly allowedScope: string[];
            readonly expectedHashes: Record<string, string>;
          }>
        | undefined;
      let clearFrozenHashesAfterScan: WaveRecord[] = [];
      let clearFrozenHashesOnlyOnPass = true;
      let preScanFailClosedReport: AntiGoodhartReport | null = null;

      if (!isPostWaveRemediation && activeWave?.isolationMode === "in_place") {
        const frontierCp = activeWave.checkpointId
          ? store.getCheckpoint(activeWave.checkpointId)
          : null;
        const frontierWaves = activeWave.checkpointId
          ? waves.filter(
              (w) =>
                w.isolationMode === "in_place" &&
                w.checkpointId === activeWave.checkpointId &&
                (w.status === "passed" || w.id === activeWave.id),
            )
          : waves.filter((w) => w.id === activeWave.id);
        const scopedFrontier = frontierWaves.length > 0 ? frontierWaves : [activeWave];
        if (frontierCp) {
          scanBaseSha = frontierCp.stashTreeSha ?? frontierCp.headSha;
          ignoreUntrackedHashes = frontierCp.untrackedHashes;
        } else if (activeWave.baseSha) {
          scanBaseSha = activeWave.baseSha;
        }
        const allFrontierScoped =
          scopedFrontier.length > 0 &&
          scopedFrontier.every((w) => w.allowedScope.length > 0);
        effectiveAllowedScope = allFrontierScoped
          ? Array.from(
              new Set([
                ...scopedFrontier.flatMap((w) => w.allowedScope),
                ...(allowInRepoOpenSpec ? ["openspec/**"] : []),
              ]),
            )
          : [];
        // P0-R4-1 & P1-R3-1: Enforce frozenSiblingScopes for every passed frontier wave that still
        // holds postSubmitFileHashes (even if activeWave failed tamper check and returned via remediation!),
        // while clearing postSubmitFileHashes ONLY when report.passed === true.
        const frozen = scopedFrontier
          .filter(
            (w) =>
              w.status === "passed" &&
              w.allowedScope.length > 0 &&
              w.postSubmitFileHashes != null,
          )
          .map((w) => ({
            waveKey: w.waveKey || `w${w.seq}`,
            allowedScope: w.allowedScope,
            expectedHashes: w.postSubmitFileHashes ?? {},
          }));
        if (frozen.length > 0) {
          frozenSiblingScopes = frozen;
        }
        clearFrozenHashesAfterScan = scopedFrontier.filter((w) => w.postSubmitFileHashes != null);
        clearFrozenHashesOnlyOnPass = true;
      } else if (
        !isPostWaveRemediation &&
        activeWave &&
        activeWave.status !== "passed" &&
        activeWave.checkpointId
      ) {
        const waveCp = store.getCheckpoint(activeWave.checkpointId);
        if (waveCp) {
          scanBaseSha = waveCp.stashTreeSha ?? waveCp.headSha;
          ignoreUntrackedHashes = waveCp.untrackedHashes;
          // If this wave is a serial retry of a slice that shared a frontier checkpoint with
          // already-passed in-place siblings, include those passed siblings' scopes ONLY with
          // their frozen post-submit hashes enforced (Fail-Closed if any passed sibling lost its freeze!).
          const sameCpPassedSiblings = waves.filter(
            (w) =>
              w.id !== activeWave.id &&
              w.isolationMode === "in_place" &&
              w.checkpointId === activeWave.checkpointId &&
              w.status === "passed",
          );
          const missingFreezeSiblings = sameCpPassedSiblings.filter(
            (w) => w.allowedScope.length > 0 && w.postSubmitFileHashes == null,
          );
          if (missingFreezeSiblings.length > 0) {
            preScanFailClosedReport = {
              passed: false,
              scannedFiles: 0,
              violations: missingFreezeSiblings.map((w) => ({
                ruleId: "sibling-freeze-missing",
                severity: "error",
                file: "(workspace)",
                line: null,
                message: `Fail-Closed: already-passed same-checkpoint sibling "${w.waveKey || `w${w.seq}`}" is missing its frozen postSubmitFileHashes snapshot; cannot verify sibling immutability during retry.`,
                excerpt: w.waveKey || `w${w.seq}`,
              })),
              ranAt: Date.now(),
            };
          } else {
            const relevantWaves = [activeWave, ...sameCpPassedSiblings];
            const allRelevantScoped = relevantWaves.every((w) => w.allowedScope.length > 0);
            effectiveAllowedScope = allRelevantScoped
              ? Array.from(
                  new Set([
                    ...relevantWaves.flatMap((w) => w.allowedScope),
                    ...(allowInRepoOpenSpec ? ["openspec/**"] : []),
                  ]),
                )
              : [];
            const frozen = sameCpPassedSiblings
              .filter((w) => w.allowedScope.length > 0 && w.postSubmitFileHashes != null)
              .map((w) => ({
                waveKey: w.waveKey || `w${w.seq}`,
                allowedScope: w.allowedScope,
                expectedHashes: w.postSubmitFileHashes ?? {},
              }));
            if (frozen.length > 0) {
              frozenSiblingScopes = frozen;
              clearFrozenHashesAfterScan = sameCpPassedSiblings.filter(
                (w) => w.postSubmitFileHashes != null,
              );
              clearFrozenHashesOnlyOnPass = true;
            }
          }
        } else {
          const activatedWaves = waves.filter(
            (w, idx) =>
              w.status === "passed" ||
              (idx <= run.currentWaveIndex && w.status !== "failed"),
          );
          const allActivatedScoped =
            activatedWaves.length > 0 &&
            activatedWaves.every((w) => w.allowedScope.length > 0);
          effectiveAllowedScope = allActivatedScoped
            ? Array.from(
                new Set([
                  ...activatedWaves.flatMap((w) => w.allowedScope),
                  ...(allowInRepoOpenSpec ? ["openspec/**"] : []),
                ]),
              )
            : [];
        }
      } else {
        // Post-wave remediation (all waves already passed) or legacy unscoped wave:
        // P2-R4-1 & P2-R5-1: Preserve the run's earliest pre-run checkpoint baseline ONLY when its
        // headSha matches `run.baseSha` (or `run.baseSha` is unset) so `scanBaseSha` and
        // `ignoreUntrackedHashes` stay strictly consistent and never mix baselines across commits.
        const runCheckpoints = store.listCheckpoints(run.id);
        const earliestCp =
          runCheckpoints.length > 0 ? (runCheckpoints[runCheckpoints.length - 1] ?? null) : null;
        if (earliestCp && (!run.baseSha || earliestCp.headSha === run.baseSha)) {
          scanBaseSha = earliestCp.stashTreeSha ?? earliestCp.headSha;
          if (earliestCp.untrackedHashes && Object.keys(earliestCp.untrackedHashes).length > 0) {
            ignoreUntrackedHashes = earliestCp.untrackedHashes;
          }
        }
        // Merge allowedScope across passed/current non-failed waves only — NEVER include `failed` waves!
        const activatedWaves = waves.filter(
          (w, idx) =>
            w.status === "passed" ||
            (idx <= run.currentWaveIndex && w.status !== "failed"),
        );
        const allActivatedScoped =
          activatedWaves.length > 0 &&
          activatedWaves.every((w) => w.allowedScope.length > 0);
        effectiveAllowedScope = allActivatedScoped
          ? Array.from(
              new Set([
                ...activatedWaves.flatMap((w) => w.allowedScope),
                ...(allowInRepoOpenSpec ? ["openspec/**"] : []),
              ]),
            )
          : [];
      }

      const collectedOutOfScopeJustifications = normalizeOutOfScopeJustifications(
        !isPostWaveRemediation && activeWave?.isolationMode === "in_place" && activeWave.checkpointId
          ? waves
              .filter(
                (w) =>
                  w.isolationMode === "in_place" &&
                  w.checkpointId === activeWave.checkpointId &&
                  (w.status === "passed" || w.id === activeWave.id),
              )
              .flatMap((w) => w.outOfScopeJustifications ?? [])
          : !isPostWaveRemediation && activeWave && activeWave.status !== "passed"
            ? (activeWave.outOfScopeJustifications ?? [])
            : waves.flatMap((w) => w.outOfScopeJustifications ?? []),
      );

      const report =
        preScanFailClosedReport ??
        (await hostClient.call(
          "scanAntiGoodhart",
          {
            cwd: run.environmentPath,
            baseSha: scanBaseSha,
            allowedScope: effectiveAllowedScope,
            ...(collectedOutOfScopeJustifications.length > 0
              ? { outOfScopeJustifications: collectedOutOfScopeJustifications }
              : {}),
            ...(ignoreUntrackedHashes ? { ignoreUntrackedHashes } : {}),
            ...(frozenSiblingScopes ? { frozenSiblingScopes } : {}),
            config: antiGoodhartConfig,
          },
          { hostId: run.hostId, timeoutMs: 60_000 },
        ));
      const scanTs = Date.now();
      const serialJustifiedWarns = report.violations.filter(
        (v) => v.ruleId === "out-of-scope-justified",
      );
      if (report.passed && serialJustifiedWarns.length > 0) {
        store.appendEvent({
          runId: run.id,
          kind: "wave.scope_justified",
          stage: "diff_guard",
          message: `Recorded ${serialJustifiedWarns.length} declared out-of-scope architectural edit(s) (${serialJustifiedWarns.map((v) => v.file).join(", ")}); flagged for blind review audit.`,
          payload: {
            waveId: activeWave?.id ?? null,
            waveKey: activeWave?.waveKey ?? null,
            files: serialJustifiedWarns.map((v) => v.file),
          },
        });
        const tier2Ratchet = applyE3RatchetLocked({
          runId: run.id,
          trigger: "tier2_out_of_scope",
          reason: `Declared Tier-2 out-of-scope edit(s): ${serialJustifiedWarns.map((v) => v.file).slice(0, 4).join(", ")}.`,
        });
        if (tier2Ratchet.run) run = tier2Ratchet.run;
      }
      const serialTypeEscapes = report.violations.filter(
        (v) => v.ruleId === "type-escape-added",
      );
      if (serialTypeEscapes.length > 0) {
        const typeEscapeRatchet = applyE3RatchetLocked({
          runId: run.id,
          trigger: "type_escape_detected",
          reason: `Type-escape signal(s) detected in diff (${serialTypeEscapes.map((v) => v.file).slice(0, 4).join(", ")}).`,
        });
        if (typeEscapeRatchet.run) run = typeEscapeRatchet.run;
      }
      // P1-R3-1: Consume frozen postSubmitFileHashes once Barrier diff_guard runs (or once serial
      // retry of a shared-checkpoint slice passes) so later remediation edits are never falsely blocked.
      if (clearFrozenHashesAfterScan.length > 0 && (!clearFrozenHashesOnlyOnPass || report.passed)) {
        for (const w of clearFrozenHashesAfterScan) {
          if (w.id === activeWave?.id) continue;
          store.upsertWave({
            ...w,
            postSubmitFileHashes: null,
            updatedAt: scanTs,
          });
        }
      }
      if (activeWave) {
        const shouldClearActiveFrozen =
          clearFrozenHashesAfterScan.some((w) => w.id === activeWave.id) &&
          (!clearFrozenHashesOnlyOnPass || report.passed);
        store.upsertWave({
          ...activeWave,
          diffGuard: report,
          status: report.passed ? "passed" : "failed",
          ...(shouldClearActiveFrozen ? { postSubmitFileHashes: null } : {}),
          updatedAt: scanTs,
        });
      }
      store.appendEvent({
        runId: run.id,
        kind: "gate.diff_guard",
        stage: "diff_guard",
        message: report.passed
          ? `Anti-Goodhart Diff Guard passed (${report.scannedFiles} file(s) scanned).`
          : `Anti-Goodhart Diff Guard blocked (${report.violations.length} violation(s)).`,
        payload: { passed: report.passed, violationCount: report.violations.length },
      });
      if (!report.passed) {
        const errorViolations = report.violations.filter((v) => v.severity === "error");
        const reason = `Anti-Goodhart Diff Guard blocked (${errorViolations.length} error violation(s): ${errorViolations
          .slice(0, 3)
          .map((v) => `${v.ruleId}@${v.file}`)
          .join(", ")}).`;
        const latestActiveWave = activeWave
          ? (store.listWaves(run.id).find((w) => w.id === activeWave.id) ?? activeWave)
          : null;
        const warm = await trySerialWarmWorkerFixLocked({
          run,
          activeWave: latestActiveWave,
          waveWasRunningBeforeGate,
          waves,
          settings,
          project,
          failureStage: "diff_guard",
          failureReason: reason,
          fastGateFailure: null,
          diffGuardFailure: report,
        });
        if (warm.handled && warm.run) {
          return warm.run;
        }
      }
      return applyTransitionLocked(
        run.id,
        { type: "diff_guard_finished", report },
        { autoDrive: false },
      );
    }

    if (run.stage === "holdout_gate") {
      const report = await hostClient.call(
        "runHoldouts",
        {
          runId: run.id,
          projectKey: run.projectKey,
          cwd: run.environmentPath,
        },
        { hostId: run.hostId, timeoutMs: 600_000 },
      );
      run = { ...run, holdoutGate: report, updatedAt: Date.now() };
      store.updateRun(run);
      store.appendEvent({
        runId: run.id,
        kind: "gate.holdout",
        stage: "holdout_gate",
        message: report.passed && !report.treeTampered
          ? `External Holdout passed (${report.results.length} slot(s)).`
          : `External Holdout failed.`,
        payload: { passed: report.passed, count: report.results.length },
      });
      return applyTransitionLocked(
        run.id,
        { type: "holdout_gate_finished", report },
        { autoDrive: false },
      );
    }

    if (run.stage === "milestone_gate") {
      const commands = (project?.milestoneGates ?? []).filter((g) => g.enabled);
      const report = await hostClient.call(
        "runGates",
        {
          runId: run.id,
          cwd: run.environmentPath,
          kind: "milestone",
          commands,
          verifyCleanTree: true,
        },
        { hostId: run.hostId, timeoutMs: 1_800_000 },
      );
      run = { ...run, milestoneGate: report, updatedAt: Date.now() };
      store.updateRun(run);
      store.appendEvent({
        runId: run.id,
        kind: "gate.milestone",
        stage: "milestone_gate",
        message: report.passed && !report.treeTampered
          ? `Milestone Gate passed (${report.results.length} check(s)).`
          : `Milestone Gate failed.`,
        payload: { passed: report.passed, treeTampered: report.treeTampered },
      });
      return applyTransitionLocked(
        run.id,
        { type: "milestone_gate_finished", report },
        { autoDrive: false },
      );
    }

    if (run.stage === "archive_commit") {
      const findings = store.listFindings(run.id);
      if (hasBlockingFindings(findings)) {
        return applyTransitionLocked(
          run.id,
          {
            type: "archive_commit_finished",
            passed: false,
            reason: "Open P0/P1 findings physically block archive & commit.",
          },
          { autoDrive: false },
        );
      }

      const openSpecHostParams = buildOpenSpecHostInput(
        run.environmentPath,
        project,
        {
          projectKey: run.projectKey,
          openspecRoot: run.openspecRoot ?? project?.openspecRoot ?? null,
        },
      );
      const squashBase =
        (run.wipCommitCount ?? 0) > 0 && run.baseSha ? run.baseSha : null;

      // P1-8 & P1-9: Pre-validate branch identity & squash provenance BEFORE mutating OpenSpec
      // so branch switch / foreign user commits fail cleanly before moving changes/<id> to archive!
      if (squashBase) {
        const ready = await hostClient.call(
          "checkCommitReady",
          {
            cwd: run.environmentPath,
            squashToBaseSha: squashBase,
            expectedBranch: run.baseBranch ?? null,
            runId: run.id,
          },
          { hostId: run.hostId, timeoutMs: 30_000 },
        );
        if (!ready.ok) {
          return applyTransitionLocked(
            run.id,
            {
              type: "archive_commit_finished",
              passed: false,
              reason: `Pre-archive git check failed: ${ready.error ?? "unknown error"}`,
            },
            { autoDrive: false },
          );
        }
      }

      // P1-8 & P2-R2-2: Make archive_commit idempotent on retry via durable `openspecArchivedAt`
      // on `sh_runs` (never evictable by bounded event log windows) if a prior attempt already
      // archived OpenSpec and later failed during localCommit / unwindWipCommits.
      const alreadyArchivedPreviously = Boolean(run.openspecArchivedAt);

      if (!alreadyArchivedPreviously) {
        const validate = await hostClient.call(
          "validateOpenSpec",
          {
            ...openSpecHostParams,
            changeId: run.changeId,
          },
          { hostId: run.hostId, timeoutMs: 90_000 },
        );
        if (!validate.passed) {
          return applyTransitionLocked(
            run.id,
            {
              type: "archive_commit_finished",
              passed: false,
              reason: `openspec validate --strict failed: ${validate.output.slice(0, 400)}`,
            },
            { autoDrive: false },
          );
        }
      }

      const archived = await hostClient.call(
        "archiveOpenSpec",
        {
          ...openSpecHostParams,
          changeId: run.changeId,
          allowAlreadyArchived: alreadyArchivedPreviously,
        },
        { hostId: run.hostId, timeoutMs: 120_000 },
      );
      if (!archived.passed) {
        return applyTransitionLocked(
          run.id,
          {
            type: "archive_commit_finished",
            passed: false,
            reason: `openspec archive failed: ${archived.output.slice(0, 400)}`,
          },
          { autoDrive: false },
        );
      }
      if (!alreadyArchivedPreviously) {
        const archivedAt = Date.now();
        run = { ...run, openspecArchivedAt: archivedAt, updatedAt: archivedAt };
        store.updateRun(run);
        store.appendEvent({
          runId: run.id,
          kind: "archive.openspec_archived",
          stage: "archive_commit",
          message: `Archived OpenSpec change "${run.changeId}" cleanly.`,
          payload: { archivePath: archived.archivePath ?? null, archivedAt },
        });
      }

      let commitSha: string | null = null;
      let nextWipCommitCount = run.wipCommitCount ?? 0;
      if (settings.autoCommitOnArchive) {
        // Strictly local commit ONLY — git push is physically forbidden.
        // If Host created intermediate WIP foundation commits or parallel slice merge commits,
        // atomically squash back to run.baseSha into 1 clean delivery commit.
        const committed = await hostClient.call(
          "localCommit",
          {
            cwd: run.environmentPath,
            message: `feat(${run.changeId}): archive verified spec-harness delivery`,
            ...(squashBase
              ? {
                  squashToBaseSha: squashBase,
                  expectedBranch: run.baseBranch ?? null,
                  runId: run.id,
                }
              : {}),
          },
          { hostId: run.hostId, timeoutMs: 60_000 },
        );
        if (!committed.ok) {
          return applyTransitionLocked(
            run.id,
            {
              type: "archive_commit_finished",
              passed: false,
              reason: `Local git commit failed: ${committed.error ?? "unknown error"}`,
            },
            { autoDrive: false },
          );
        }
        commitSha = committed.commitSha;
        nextWipCommitCount = 0;
      } else if (squashBase) {
        // P1-7: When autoCommitOnArchive is disabled, unwind intermediate WIP/merge commits
        // back to run.baseSha so the user's branch stays clean with all edits unstaged in workspace.
        const unwound = await hostClient.call(
          "unwindWipCommits",
          {
            cwd: run.environmentPath,
            baseSha: squashBase,
            expectedBranch: run.baseBranch ?? null,
            runId: run.id,
          },
          { hostId: run.hostId, timeoutMs: 45_000 },
        );
        if (!unwound.ok) {
          return applyTransitionLocked(
            run.id,
            {
              type: "archive_commit_finished",
              passed: false,
              reason: `Failed to unwind intermediate WIP commits: ${unwound.error ?? "unknown error"}`,
            },
            { autoDrive: false },
          );
        }
        nextWipCommitCount = 0;
      }

      run = { ...run, commitSha, wipCommitCount: nextWipCommitCount, updatedAt: Date.now() };
      store.updateRun(run);
      store.appendEvent({
        runId: run.id,
        kind: "archive.committed",
        stage: "archive_commit",
        message: commitSha
          ? `OpenSpec archived and committed locally (${commitSha.slice(0, 8)}). No git push executed.`
          : squashBase
            ? "OpenSpec archived and intermediate WIP commits unwound to baseSha (auto-commit disabled; workspace edits preserved)."
            : "OpenSpec archived (auto-commit disabled).",
        payload: { commitSha },
      });
      return applyTransitionLocked(
        run.id,
        { type: "archive_commit_finished", passed: true },
        { autoDrive: false },
      );
    }

    return run;
  }

  async function driveRunLocked(
    runId: string,
    options?: { readonly forceDispatch?: boolean },
  ): Promise<RunRecord> {
    let run = store.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const settings = store.getSettings();
    let hops = 0;

    while (run.status === "running" && hops < 8) {
      hops += 1;
      // P1-6 & P1-R2-2: Enforce active budget ceiling before dispatching ANY non-terminal stage so
      // resumeRun / advanceRun / retryFailedWave can never bypass duration/token/review caps
      // until the operator raises per-run limits via `run.update_options`.
      // Note: Keep `>` in evaluateBudget so a passing final review (reviewRound === maxReviewRounds)
      // still transitions cleanly, while blocking any new review dispatch at `>=`.
      if (run.stage !== "completed" && run.stage !== "archive_commit") {
        const effBudget = resolveEffectiveBudget(settings.budget, run.optionsOverride);
        const budgetCheck = evaluateBudget(run, effBudget, Date.now());
        const reviewCapReached =
          run.stage === "review" && run.reviewRound >= effBudget.maxReviewRounds;
        if (budgetCheck.exceeded || reviewCapReached) {
          const baseReason = reviewCapReached
            ? `Maximum review rounds reached (${run.reviewRound} / ${effBudget.maxReviewRounds}).`
            : (budgetCheck.reason ?? "Budget exceeded.");
          const reason = `${baseReason} Raise per-run limits via run.update_options (bb spec-harness run options) before resuming.`;
          run = {
            ...run,
            status: "blocked",
            blockedReason: reason,
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "budget.exceeded",
            stage: run.stage,
            message: reason,
          });
          publishRunUpdate(run.id, "budget.exceeded");
          return run;
        }
      }
      if (isHostStage(run.stage) || stageToModelStage(run.stage) !== null) {
        const project = store.getProject(run.projectKey);
        const eff = resolveEffectiveEfficiency(
          settings.efficiency,
          project?.efficiencyOverride,
          run.optionsOverride?.efficiency,
        );
        const waves = store.listWaves(run.id);
        if (shouldPauseForMilestoneOversight({ run, waves, eff, settings })) {
          const now = Date.now();
          const reason =
            "All waves completed; awaiting parent thread lightweight architectural review before Blind Review.";
          run = {
            ...run,
            status: "waiting_approval",
            parentOversightStatus: "awaiting_milestone_review",
            parentOversightUpdatedAt: now,
            blockedReason: reason,
            updatedAt: now,
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "oversight.milestone_requested",
            stage: run.stage,
            message: reason,
          });
          publishRunUpdate(run.id, "oversight.milestone_requested");
          return run;
        }
        const findings = store.listFindings(run.id);
        if (shouldPauseForDeliverySignOff({ run, findings, eff, settings })) {
          const now = Date.now();
          const reason =
            "Blind review and verification gates passed; awaiting parent thread final delivery sign-off before archive & local commit.";
          run = {
            ...run,
            status: "waiting_approval",
            parentOversightStatus: "awaiting_delivery_signoff",
            parentOversightUpdatedAt: now,
            blockedReason: reason,
            updatedAt: now,
          };
          store.updateRun(run);
          store.appendEvent({
            runId: run.id,
            kind: "oversight.delivery_signoff_requested",
            stage: run.stage,
            message: reason,
          });
          publishRunUpdate(run.id, "oversight.delivery_signoff_requested");
          return run;
        }
      }
      if (isHostStage(run.stage)) {
        run = await executeHostStageLocked(run.id);
        continue;
      }
      if (stageToModelStage(run.stage) !== null) {
        if (options?.forceDispatch || settings.autoDispatch) {
          run = await dispatchAgentStageLocked(run.id);
        }
        break;
      }
      break;
    }

    return run;
  }

  async function startRun(input: {
    readonly bbProjectId: string;
    readonly environmentId?: string | null;
    readonly changeId: string;
    readonly title?: string;
    readonly track?: Track;
    readonly entryMode?: EntryMode;
    readonly ephemeralProfile?: EphemeralRunProfileInput;
    readonly autoDispatch?: boolean;
    readonly autoApprovePlan?: boolean;
    readonly skipPlan?: boolean;
    readonly initialPlanDraft?: boolean;
    readonly planSummary?: string;
    readonly settledDecisions?: readonly SettledDecisionInput[];
    readonly originThreadId?: string | null;
    readonly callerThreadId?: string | null;
    readonly bindParentThread?: boolean;
    readonly optionsOverride?: RunOptionsOverride;
    readonly preflight?: {
      readonly summary?: string;
      readonly exemplars?: readonly string[];
      readonly callers?: readonly string[];
      readonly risks?: readonly string[];
      readonly negativeCases?: readonly string[];
    };
    readonly waves?: ReadonlyArray<{
      readonly waveKey?: string;
      readonly title: string;
      readonly dependsOn?: readonly string[];
      readonly executionMode?: WaveExecutionMode;
      readonly isolationHint?: ParallelIsolationMode;
      readonly maxConcurrency?: number;
      readonly taskItems?: readonly string[];
      readonly allowedScope?: readonly string[];
      readonly exemplars?: readonly string[];
      readonly negativeCases?: readonly string[];
      readonly verifyCommands?: readonly string[];
      readonly workerTier?: WaveWorkerTier;
      readonly shapeReason?: string;
    }>;
  }): Promise<RunDetail> {
    const resolved = await resolveProjectContext({
      bbProjectId: input.bbProjectId,
      environmentId: input.environmentId,
    });
    const settings = store.getSettings();
    const now = Date.now();
    const effectiveDefaultEntryMode: EntryMode =
      resolved.project.defaultEntryMode ?? settings.defaultEntryMode ?? "auto";
    const entryMode: EntryMode =
      input.entryMode ??
      (input.track
        ? "explicit"
        : input.ephemeralProfile
          ? "auto"
          : effectiveDefaultEntryMode);
    let track: Track =
      input.track ??
      (entryMode === "auto"
        ? "standard"
        : (resolved.project.defaultTrack ?? settings.defaultTrack));
    const baseFailover = resolveEffectiveFailover(settings.failover, resolved.project, null);
    const baseEfficiency = resolveEffectiveEfficiency(
      settings.efficiency,
      resolved.project?.efficiencyOverride,
      null,
    );
    let effectiveOptionsOverride: RunOptionsOverride | null = input.optionsOverride ?? null;
    let initialEphemeralProfile: EphemeralRunProfile | null = null;
    if (input.ephemeralProfile) {
      const sanitized = sanitizeAndClampEphemeralProfile({
        input: input.ephemeralProfile,
        source: "parent_chat",
        entryMode,
        currentTrack: track,
        existingOptionsOverride: effectiveOptionsOverride,
        effectiveFailover: baseFailover,
        effectiveEfficiency: baseEfficiency,
        allowTrackChange: entryMode === "auto" || !input.track,
        now,
      });
      track = sanitized.nextTrack;
      effectiveOptionsOverride = sanitized.mergedOptionsOverride;
      initialEphemeralProfile = sanitized.profile;
    } else if (track === "strict" || entryMode === "auto") {
      // P1-1: Unconditionally enforce Host Safety Floor on explicit strict or auto entrypoints
      // even when caller passed optionsOverride or inherited a global/project fast preset.
      const clamped = clampRunOptionsAgainstSafetyFloor({
        track,
        entryMode,
        currentTrack: track,
        difficultyTier: null,
        optionsOverride: effectiveOptionsOverride,
        effectiveFailover: baseFailover,
        effectiveEfficiency: baseEfficiency,
      });
      effectiveOptionsOverride = clamped.optionsOverride;
    }
    const runId = `run_${randomUUID().slice(0, 10)}`;

    let baseSha: string | null = null;
    let baseBranch: string | null = null;
    try {
      const fp = await hostClient.call(
        "captureTreeFingerprint",
        { cwd: resolved.environmentPath },
        { hostId: resolved.hostId, timeoutMs: 20_000 },
      );
      baseSha = fp.headSha;
      baseBranch = fp.branch ?? null;
    } catch {
      baseSha = null;
      baseBranch = null;
    }

    let changeInfo: OpenSpecChangeInfo | null = null;
    let resolvedOpenspecRoot: string | null = resolved.project.openspecRoot ?? null;
    let resolvedSpecLocation: SpecLocation | null = null;
    try {
      const listed = await hostClient.call(
        "listOpenSpecChanges",
        buildOpenSpecHostInput(resolved.environmentPath, resolved.project),
        { hostId: resolved.hostId, timeoutMs: 20_000 },
      );
      resolvedOpenspecRoot = listed.openspecRoot ?? resolvedOpenspecRoot;
      resolvedSpecLocation = listed.specLocation ?? null;
      changeInfo = listed.changes.find((c) => c.id === input.changeId) ?? null;
    } catch {
      changeInfo = null;
    }

    const autoApprovePlan = input.autoApprovePlan ?? settings.autoApprovePlan;
    const hasPlanStage = trackHasStage(track, "plan");
    const requestedSkipPlan = Boolean(input.skipPlan);
    const requestedInitialPlanDraft = Boolean(input.initialPlanDraft);

    if (requestedInitialPlanDraft && requestedSkipPlan) {
      throw new Error(
        "Cannot combine initialPlanDraft=true with skipPlan=true. Use initialPlanDraft=true to pause for Touchpoint 2 approval, or skipPlan=true when the user already approved the Wave DAG.",
      );
    }
    if (requestedInitialPlanDraft && input.autoApprovePlan === true) {
      throw new Error(
        "Cannot combine initialPlanDraft=true with autoApprovePlan=true. Use skipPlan=true to start waves immediately.",
      );
    }
    if (requestedSkipPlan && track === "strict" && entryMode !== "auto") {
      throw new Error(
        'skipPlan is not allowed on explicit "strict" track (explicit strict enforces spec_review + plan). Use entryMode="auto" or "standard" with pre-validated waves[], or "lite" for fast execution.',
      );
    }
    if (requestedInitialPlanDraft && track === "strict" && entryMode !== "auto") {
      throw new Error(
        'initialPlanDraft is not allowed on explicit "strict" track (explicit strict requires independent spec_review first). Use entryMode="auto" or explicit "standard".',
      );
    }
    if (requestedSkipPlan && track === "lite" && entryMode !== "auto") {
      throw new Error(
        'skipPlan is only supported on "auto" or "standard" runs ("lite" already starts directly at "waves"). Omit skipPlan on explicit "lite".',
      );
    }
    if (requestedInitialPlanDraft && track === "lite" && entryMode !== "auto") {
      throw new Error(
        'initialPlanDraft is not allowed on explicit "lite" track (explicit "lite" skips planning and starts directly at "waves"). Use entryMode="auto" or explicit "standard".',
      );
    }

    const initialPreflight: PreflightReport | null = (() => {
      const p = input.preflight;
      if (!p) return null;
      const exemplars = (p.exemplars ?? []).map((s) => s.trim()).filter(Boolean);
      const callers = (p.callers ?? []).map((s) => s.trim()).filter(Boolean);
      const risks = (p.risks ?? []).map((s) => s.trim()).filter(Boolean);
      const negativeCases = (p.negativeCases ?? []).map((s) => s.trim()).filter(Boolean);
      const summary = p.summary?.trim() || "";
      if (
        !summary &&
        exemplars.length === 0 &&
        callers.length === 0 &&
        risks.length === 0 &&
        negativeCases.length === 0
      ) {
        return null;
      }
      return {
        summary: summary || `Pre-run grounding provided for ${input.changeId}.`,
        exemplars,
        callers,
        risks,
        negativeCases,
        recordedAt: now,
      };
    })();

    let validatedCustomWaves: PlannedWaveInput[] | null = null;
    if (input.waves && input.waves.length > 0) {
      const candidateWaves: PlannedWaveInput[] = input.waves.map((def, idx) => ({
        waveKey: def.waveKey?.trim() || `w${idx + 1}`,
        title: def.title,
        dependsOn: [...(def.dependsOn ?? [])],
        executionMode: def.executionMode ?? "serial",
        ...(def.isolationHint ? { isolationHint: def.isolationHint } : {}),
        maxConcurrency: def.maxConcurrency ?? 1,
        taskItems: [...(def.taskItems ?? [])],
        allowedScope: [...(def.allowedScope ?? [])],
        exemplars:
          def.exemplars && def.exemplars.length > 0
            ? [...def.exemplars]
            : [...(initialPreflight?.exemplars ?? [])],
        negativeCases:
          def.negativeCases && def.negativeCases.length > 0
            ? [...def.negativeCases]
            : [...(initialPreflight?.negativeCases ?? [])],
        verifyCommands: [...(def.verifyCommands ?? [])],
        ...(def.workerTier ? { workerTier: def.workerTier } : {}),
        ...(def.shapeReason ? { shapeReason: def.shapeReason } : {}),
      }));
      const dagValidation = validateWaveDag(candidateWaves);
      if (!dagValidation.ok) {
        throw new Error(`Invalid Wave DAG in startRun: ${dagValidation.errors.join(" | ")}`);
      }
      validatedCustomWaves = dagValidation.orderedWaves;
    }

    if (requestedSkipPlan && (hasPlanStage || entryMode === "auto") && !validatedCustomWaves) {
      throw new Error(
        `skipPlan on "${entryMode === "auto" ? `auto/${track}` : track}" requires at least 1 pre-planned wave in waves[] so Host can validate the Wave DAG before dispatching workers.`,
      );
    }
    if (requestedInitialPlanDraft && !validatedCustomWaves) {
      throw new Error(
        "initialPlanDraft=true requires at least 1 pre-planned wave in waves[] so Host can validate the Wave DAG before waiting for Touchpoint 2 approval.",
      );
    }

    const expressSkipPlan =
      requestedSkipPlan && (hasPlanStage || entryMode === "auto") && Boolean(validatedCustomWaves);
    const isInitialPlanDraft = requestedInitialPlanDraft && Boolean(validatedCustomWaves);
    const initialStage = expressSkipPlan
      ? "waves"
      : isInitialPlanDraft
        ? "plan"
        : getInitialStage(track);
    const skippedStrictPrePlan =
      track === "strict" && (expressSkipPlan || isInitialPlanDraft);
    const initialSkippedStages = skippedStrictPrePlan
      ? (["spec_review", ...(!initialPreflight ? ["preflight"] : [])] as RunRecord["skippedStages"])
      : undefined;
    const shouldBindParent = input.bindParentThread ?? settings.bindOriginParentThread;
    const validatedOriginThreadId =
      shouldBindParent && input.originThreadId
        ? await resolveValidatedOriginThreadId(input.originThreadId, input.bbProjectId)
        : null;

    const effectiveFailoverAtStart = resolveEffectiveFailover(
      settings.failover,
      resolved.project,
      effectiveOptionsOverride,
    );
    const run: RunRecord = {
      id: runId,
      projectKey: resolved.project.projectKey,
      projectName: resolved.project.displayName,
      bbProjectId: input.bbProjectId,
      environmentId: resolved.environmentId,
      environmentPath: resolved.environmentPath,
      hostId: resolved.hostId,
      openspecRoot: resolvedOpenspecRoot,
      specLocation: resolvedSpecLocation,
      changeId: input.changeId,
      title: input.title?.trim() || changeInfo?.title || input.changeId,
      track,
      entryMode,
      ephemeralProfile: initialEphemeralProfile,
      ...(initialSkippedStages ? { skippedStages: initialSkippedStages } : {}),
      handoffCount: 0,
      stage: initialStage,
      status: isInitialPlanDraft ? "waiting_approval" : "running",
      baseSha,
      baseBranch,
      currentWaveIndex: 0,
      activeThreadId: null,
      originThreadId: validatedOriginThreadId,
      lastParentNoticeKey: null,
      lastParentProgressAt: null,
      activeModelStage: null,
      activeCandidateId: null,
      activeProviderId: null,
      activeModel: null,
      lastWorkerProviderId: null,
      lastWorkerModel: null,
      reviewPreFingerprint: null,
      reviewRound: 0,
      premiseStrikes: 0,
      lastPremiseHash: null,
      tokensUsed: 0,
      attemptedCandidateIds: [],
      compactedThreadIds: [],
      autoApprovePlan: isInitialPlanDraft ? false : autoApprovePlan,
      planStatus: expressSkipPlan
        ? "approved"
        : isInitialPlanDraft
          ? "draft"
          : hasPlanStage
            ? "none"
            : "skipped",
      planSummary: expressSkipPlan
        ? input.planSummary?.trim() ||
          `Express handoff: ${validatedCustomWaves?.length ?? 0} pre-validated wave(s) supplied at run start (plan stage skipped).`
        : isInitialPlanDraft
          ? input.planSummary?.trim() ||
            `Parent-authored Wave DAG draft (${validatedCustomWaves?.length ?? 0} pre-validated wave(s)) awaiting Touchpoint 2 approval.`
          : null,
      maxWaveConcurrency: effectiveFailoverAtStart.maxWaveConcurrency,
      effectiveConcurrency: effectiveFailoverAtStart.maxWaveConcurrency,
      preflight: initialPreflight,
      holdoutGate: null,
      milestoneGate: null,
      commitSha: null,
      blockedReason: isInitialPlanDraft
        ? "Wave DAG draft is ready for Touchpoint 2 approval before wave execution begins."
        : null,
      activeDurationMs: 0,
      activeSince: isInitialPlanDraft ? null : now,
      optionsOverride: effectiveOptionsOverride,
      wipCommitCount: 0,
      startedAt: now,
      updatedAt: now,
      completedAt: null,
    };

    store.insertRun(run);

    const waveDefs =
      validatedCustomWaves ?? [
        {
          waveKey: "w1",
          title: changeInfo?.title || `Implement ${input.changeId}`,
          dependsOn: [],
          executionMode: "serial" as const,
          maxConcurrency: 1,
          taskItems: changeInfo?.taskItems ?? [],
          allowedScope: [],
          exemplars: [],
          negativeCases: [],
          verifyCommands: [],
        },
      ];

    const insertedWaves: WaveRecord[] = [];
    waveDefs.forEach((def, idx) => {
      const wave: WaveRecord = {
        id: `wave_${randomUUID().slice(0, 8)}`,
        runId,
        seq: idx + 1,
        waveKey: def.waveKey?.trim() || `w${idx + 1}`,
        title: def.title,
        dependsOn: [...(def.dependsOn ?? [])],
        executionMode: def.executionMode ?? "serial",
        ...("isolationHint" in def && def.isolationHint
          ? { isolationHint: def.isolationHint }
          : {}),
        maxConcurrency: def.maxConcurrency ?? 1,
        taskItems: [...(def.taskItems ?? [])],
        allowedScope: [...(def.allowedScope ?? [])],
        exemplars:
          def.exemplars && def.exemplars.length > 0
            ? [...def.exemplars]
            : [...(initialPreflight?.exemplars ?? [])],
        negativeCases:
          def.negativeCases && def.negativeCases.length > 0
            ? [...def.negativeCases]
            : [...(initialPreflight?.negativeCases ?? [])],
        verifyCommands: [...(def.verifyCommands ?? [])],
        ...("workerTier" in def && def.workerTier ? { workerTier: def.workerTier } : {}),
        ...("shapeReason" in def && def.shapeReason ? { shapeReason: def.shapeReason } : {}),
        replanCount: 0,
        status: "pending",
        threadId: null,
        checkpointId: null,
        ...defaultWaveM2Fields(),
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      };
      store.upsertWave(wave);
      insertedWaves.push(wave);
    });

    const initialDecisions = (input.settledDecisions ?? [])
      .map((d) => ({
        topic: d.topic.trim(),
        decision: d.decision.trim(),
        rationale: d.rationale?.trim() ?? "",
        decisionClass: d.decisionClass ?? ("user-directed" as const),
      }))
      .filter((d) => d.topic.length > 0 && d.decision.length > 0);
    for (const d of initialDecisions) {
      store.insertSettledDecision({
        id: `dec_${randomUUID().slice(0, 8)}`,
        runId,
        topic: d.topic,
        decision: d.decision,
        rationale: d.rationale,
        source: "operator",
        sourceId: null,
        decisionClass: d.decisionClass,
        createdAt: now,
      });
    }
    if (initialDecisions.length > 0) {
      store.appendEvent({
        runId,
        kind: "decision.settled",
        stage: initialStage,
        message: `Pinned ${initialDecisions.length} initial Settled Decision(s) from Touchpoint 1 discussion at run start.`,
        payload: { count: initialDecisions.length, topics: initialDecisions.map((d) => d.topic) },
      });
    }

    if (skippedStrictPrePlan) {
      store.appendEvent({
        runId,
        kind: "spec_review.skipped",
        stage: initialStage,
        message: expressSkipPlan
          ? 'Dynamic auto high_risk_arch run started via parent Express Handoff; pre-plan spec_review did not run (7-key Safety Floor pinned).'
          : 'Dynamic auto high_risk_arch run started with parent-authored Wave DAG draft; pre-plan spec_review did not run (7-key Safety Floor pinned).',
        payload: {
          reason: expressSkipPlan ? "auto_parent_express_handoff" : "auto_parent_initial_draft",
          track,
        },
      });
    }

    // No Self-Echo: when the originating parent thread synchronously creates an initialPlanDraft,
    // it receives the validated RunDetail directly in its tool response — suppress queueing a redundant
    // `[Spec Harness · Wave DAG 待审批]` echo back into the active parent thread.
    if (
      isInitialPlanDraft &&
      validatedOriginThreadId &&
      input.callerThreadId &&
      input.callerThreadId === validatedOriginThreadId
    ) {
      store.setRunLastParentNoticeKey(runId, computePlanDraftNoticeKey(run, insertedWaves));
    }

    store.appendEvent({
      runId,
      kind: "run.started",
      stage: initialStage,
      message: expressSkipPlan
        ? `Started ${track} track run for OpenSpec change "${input.changeId}" via Express Handoff (${waveDefs.length} pre-validated wave(s), plan stage skipped).`
        : isInitialPlanDraft
          ? `Created ${track} track run for OpenSpec change "${input.changeId}" with parent-authored Wave DAG draft (${waveDefs.length} pre-validated wave(s), awaiting Touchpoint 2 approval).`
          : `Started ${track} track run for OpenSpec change "${input.changeId}" (${waveDefs.length} wave(s)).`,
      payload: {
        track,
        changeId: input.changeId,
        baseSha,
        ...(expressSkipPlan ? { skipPlan: true, waveCount: waveDefs.length } : {}),
        ...(isInitialPlanDraft ? { initialPlanDraft: true, waveCount: waveDefs.length } : {}),
      },
    });
    publishRunUpdate(runId, "run.started");

    if (!isInitialPlanDraft && input.autoDispatch !== false) {
      await withRunLock(runId, () => driveRunLocked(runId));
    }
    return getRunDetail(runId);
  }

  async function recordPreflight(input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly report: Omit<PreflightReport, "recordedAt">;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      assertActiveCaller(run, input.callerThreadId, ["preflight"]);
      const now = Date.now();
      const preflight: PreflightReport = {
        ...input.report,
        recordedAt: now,
      };
      store.updateRun({
        ...run,
        preflight,
        updatedAt: now,
      });
      // Enrich pending waves with discovered exemplars / negative cases if empty.
      for (const wave of store.listWaves(run.id)) {
        if (wave.exemplars.length === 0 || wave.negativeCases.length === 0) {
          store.upsertWave({
            ...wave,
            exemplars: wave.exemplars.length ? wave.exemplars : preflight.exemplars,
            negativeCases: wave.negativeCases.length
              ? wave.negativeCases
              : preflight.negativeCases,
            updatedAt: now,
          });
        }
      }
      store.appendEvent({
        runId: run.id,
        kind: "preflight.recorded",
        stage: run.stage,
        message: `Preflight recorded (${preflight.exemplars.length} exemplar(s), ${preflight.negativeCases.length} negative case(s)).`,
      });
      await applyTransitionLocked(run.id, { type: "preflight_completed" });
    });
    return getRunDetail(input.runId);
  }

  function buildWavesFromPlan(
    run: RunRecord,
    orderedWaves: readonly PlannedWaveInput[],
    now: number,
  ): WaveRecord[] {
    return orderedWaves.map((def, idx) => ({
      id: `wave_${randomUUID().slice(0, 8)}`,
      runId: run.id,
      seq: idx + 1,
      waveKey: def.waveKey,
      title: def.title,
      dependsOn: [...def.dependsOn],
      executionMode: def.executionMode,
      ...(def.isolationHint ? { isolationHint: def.isolationHint } : {}),
      maxConcurrency: def.maxConcurrency,
      taskItems: [...def.taskItems],
      allowedScope: [...def.allowedScope],
      exemplars:
        def.exemplars.length > 0 ? [...def.exemplars] : [...(run.preflight?.exemplars ?? [])],
      negativeCases:
        def.negativeCases.length > 0
          ? [...def.negativeCases]
          : [...(run.preflight?.negativeCases ?? [])],
      verifyCommands: [...def.verifyCommands],
      ...(def.workerTier ? { workerTier: def.workerTier } : {}),
      ...(def.shapeReason ? { shapeReason: def.shapeReason } : {}),
      replanCount: 0,
      status: "pending",
      threadId: null,
      checkpointId: null,
      ...defaultWaveM2Fields(),
      fastGate: null,
      diffGuard: null,
      summary: null,
      createdAt: now,
      updatedAt: now,
    }));
  }

  async function submitPlan(input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly plan: StructuredPlanSubmission;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      assertActiveCaller(run, input.callerThreadId, ["plan"]);

      const validation = validateWaveDag(input.plan.waves);
      if (!validation.ok) {
        throw new Error(`Invalid Wave DAG plan: ${validation.errors.join(" | ")}`);
      }

      const now = Date.now();
      const mergedPreflight: PreflightReport | null = (() => {
        const inlinePf = input.plan.preflight;
        if (!inlinePf) return run.preflight;
        const exemplars =
          inlinePf.exemplars.length > 0
            ? inlinePf.exemplars
            : (run.preflight?.exemplars ?? []);
        const callers =
          inlinePf.callers.length > 0 ? inlinePf.callers : (run.preflight?.callers ?? []);
        const risks = inlinePf.risks.length > 0 ? inlinePf.risks : (run.preflight?.risks ?? []);
        const negativeCases =
          inlinePf.negativeCases.length > 0
            ? inlinePf.negativeCases
            : (run.preflight?.negativeCases ?? []);
        const summary = inlinePf.summary?.trim() || run.preflight?.summary || input.plan.summary.trim();
        if (
          !run.preflight &&
          !inlinePf.summary?.trim() &&
          exemplars.length === 0 &&
          callers.length === 0 &&
          risks.length === 0 &&
          negativeCases.length === 0
        ) {
          return null;
        }
        return {
          summary,
          exemplars,
          callers,
          risks,
          negativeCases,
          recordedAt: run.preflight?.recordedAt ?? now,
        };
      })();

      let nextTrack: Track = run.track;
      let nextOptionsOverride: RunOptionsOverride | null = run.optionsOverride ?? null;
      let nextEphemeralProfile: EphemeralRunProfile | null = run.ephemeralProfile ?? null;
      let nextMaxWaveConcurrency = run.maxWaveConcurrency;
      let nextEffectiveConcurrency = run.effectiveConcurrency;
      const planSettings = store.getSettings();
      const planProject = store.getProject(run.projectKey);
      const planBaseFailover = resolveEffectiveFailover(planSettings.failover, planProject, null);
      const planBaseEfficiency = resolveEffectiveEfficiency(
        planSettings.efficiency,
        planProject?.efficiencyOverride,
        null,
      );
      if (input.plan.ephemeralProfile) {
        const sanitized = sanitizeAndClampEphemeralProfile({
          input: input.plan.ephemeralProfile,
          source: "plan_agent",
          entryMode: run.entryMode ?? "explicit",
          currentTrack: run.track,
          existingOptionsOverride: run.optionsOverride,
          existingProfile: run.ephemeralProfile,
          effectiveFailover: planBaseFailover,
          effectiveEfficiency: planBaseEfficiency,
          allowTrackChange: true,
          now,
        });
        nextTrack = sanitized.nextTrack;
        nextOptionsOverride = sanitized.mergedOptionsOverride;
        nextEphemeralProfile = sanitized.profile;
        if (nextOptionsOverride?.maxWaveConcurrency !== undefined) {
          nextMaxWaveConcurrency = nextOptionsOverride.maxWaveConcurrency;
          // P2-6: Preserve active 429 concurrency backoff instead of resetting to maxWaveConcurrency.
          nextEffectiveConcurrency = Math.min(run.effectiveConcurrency, nextMaxWaveConcurrency);
        }
      } else if (
        nextTrack === "strict" ||
        nextEphemeralProfile?.difficultyTier === "high_risk_arch"
      ) {
        // P1-R1: Even when plan omits ephemeralProfile, re-pin all safety floor keys against current effective settings.
        const pinned = clampRunOptionsAgainstSafetyFloor({
          track: nextTrack,
          entryMode: run.entryMode ?? "explicit",
          currentTrack: run.track,
          difficultyTier: nextEphemeralProfile?.difficultyTier ?? null,
          optionsOverride: nextOptionsOverride,
          effectiveFailover: planBaseFailover,
          effectiveEfficiency: planBaseEfficiency,
        });
        nextOptionsOverride = pinned.optionsOverride;
      }

      const upgradedToStrictAtPlan = run.track !== "strict" && nextTrack === "strict";
      const nextSkippedStages = upgradedToStrictAtPlan
        ? Array.from(
            new Set([
              ...(run.skippedStages ?? []),
              "spec_review" as const,
              ...(!run.preflight ? (["preflight"] as const) : []),
            ]),
          )
        : run.skippedStages;
      const updated: RunRecord = {
        ...run,
        track: nextTrack,
        ephemeralProfile: nextEphemeralProfile,
        optionsOverride: nextOptionsOverride,
        ...(nextSkippedStages !== undefined ? { skippedStages: nextSkippedStages } : {}),
        maxWaveConcurrency: nextMaxWaveConcurrency,
        effectiveConcurrency: Math.max(1, nextEffectiveConcurrency),
        currentWaveIndex: 0,
        planStatus: run.autoApprovePlan ? "approved" : "draft",
        planSummary: input.plan.summary.trim(),
        preflight: mergedPreflight,
        updatedAt: now,
      };
      const nextWaves = buildWavesFromPlan(updated, validation.orderedWaves, now);
      store.replaceRunWaves(run.id, nextWaves);
      store.updateRun(updated);
      if (upgradedToStrictAtPlan) {
        store.appendEvent({
          runId: run.id,
          kind: "spec_review.skipped",
          stage: "plan",
          message:
            'Dynamic workflow upgraded track to "strict" during Plan stage; pre-plan spec_review did not run.',
          payload: { reason: "dynamic_auto_upgraded_at_plan", fromTrack: run.track },
        });
      }
      if (input.plan.ephemeralProfile && nextEphemeralProfile) {
        store.appendEvent({
          runId: run.id,
          kind: "workflow.ephemeral_profile_proposed",
          stage: "plan",
          message: `Planner proposed ephemeral workflow profile (tier=${nextEphemeralProfile.difficultyTier}, track=${nextTrack}${nextEphemeralProfile.floorClamps.length ? `, clamps=${nextEphemeralProfile.floorClamps.length}` : ""}).`,
          payload: {
            difficultyTier: nextEphemeralProfile.difficultyTier,
            track: nextTrack,
            floorClamps: nextEphemeralProfile.floorClamps,
            profileOverrides: nextEphemeralProfile.profileOverrides,
          },
        });
      }
      store.appendEvent({
        runId: run.id,
        kind: "plan.submitted",
        stage: "plan",
        message: `Wave DAG plan validated (${nextWaves.length} wave(s), ${validation.layers.length} frontier layer(s), autoApprove=${run.autoApprovePlan}).`,
        payload: {
          waveCount: nextWaves.length,
          layers: validation.layers,
          warnings: validation.warnings,
          autoApprovePlan: run.autoApprovePlan,
        },
      });
      await applyTransitionLocked(run.id, {
        type: "plan_submitted",
        autoApprove: run.autoApprovePlan,
      });
    });
    return getRunDetail(input.runId);
  }

  async function approvePlan(input: {
    readonly runId: string;
    readonly note?: string;
    readonly waves?: readonly PlannedWaveInput[];
    readonly ephemeralProfile?: EphemeralRunProfileInput;
    readonly callerSource?: "human_ui" | "agent_tool" | "cli";
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.stage !== "plan") {
        throw new Error(`Cannot approve plan while run ${run.id} is in stage "${run.stage}".`);
      }
      if (run.planStatus !== "draft" || run.status !== "waiting_approval") {
        throw new Error(
          `Cannot approve plan: run ${run.id} has planStatus="${run.planStatus}" and status="${run.status}" (expected draft + waiting_approval).`,
        );
      }
      if (store.listClarifications(run.id).some((c) => c.status === "pending")) {
        throw new Error(
          `Cannot approve plan while pending clarification questions remain unanswered for run ${run.id}.`,
        );
      }
      if (store.listAmendments(run.id).some((a) => a.status === "pending")) {
        throw new Error(
          `Cannot approve plan while pending spec amendments remain unresolved for run ${run.id}.`,
        );
      }
      const now = Date.now();
      let nextRun: RunRecord = { ...run };
      let upgradedToStrictAtApproval = false;
      const approveSettings = store.getSettings();
      const approveProject = store.getProject(run.projectKey);
      const approveBaseFailover = resolveEffectiveFailover(
        approveSettings.failover,
        approveProject,
        null,
      );
      const approveBaseEfficiency = resolveEffectiveEfficiency(
        approveSettings.efficiency,
        approveProject?.efficiencyOverride,
        null,
      );
      if (input.ephemeralProfile) {
        // P0-1: Only trusted BB App UI RPC receives source="operator_override"; agent tools and CLI
        // remain tagged as "parent_chat", and Host Safety Floor clamps unconditionally across ALL sources.
        const profileSource: EphemeralRunProfile["source"] =
          input.callerSource === "human_ui" ? "operator_override" : "parent_chat";
        const sanitized = sanitizeAndClampEphemeralProfile({
          input: input.ephemeralProfile,
          source: profileSource,
          entryMode: run.entryMode ?? "explicit",
          currentTrack: run.track,
          existingOptionsOverride: run.optionsOverride,
          existingProfile: run.ephemeralProfile,
          effectiveFailover: approveBaseFailover,
          effectiveEfficiency: approveBaseEfficiency,
          allowTrackChange: true,
          now,
        });
        upgradedToStrictAtApproval =
          run.track !== "strict" &&
          sanitized.nextTrack === "strict" &&
          !store.hasEventKind(run.id, "spec_review.skipped");
        const nextMaxConc =
          sanitized.mergedOptionsOverride?.maxWaveConcurrency ?? run.maxWaveConcurrency;
        nextRun = {
          ...nextRun,
          track: sanitized.nextTrack,
          ephemeralProfile: sanitized.profile,
          optionsOverride: sanitized.mergedOptionsOverride,
          ...(upgradedToStrictAtApproval
            ? {
                skippedStages: Array.from(
                  new Set([
                    ...(run.skippedStages ?? []),
                    "spec_review" as const,
                    ...(!run.preflight ? (["preflight"] as const) : []),
                  ]),
                ),
              }
            : {}),
          maxWaveConcurrency: nextMaxConc,
          // P2-6: Preserve active 429 concurrency backoff instead of resetting to maxWaveConcurrency.
          effectiveConcurrency: Math.max(1, Math.min(run.effectiveConcurrency, nextMaxConc)),
        };
        store.appendEvent({
          runId: run.id,
          kind: "workflow.ephemeral_profile_updated",
          stage: "plan",
          message: `Updated ephemeral workflow profile during plan approval (${profileSource}, tier=${sanitized.profile.difficultyTier}, track=${sanitized.nextTrack}).`,
          payload: {
            source: profileSource,
            difficultyTier: sanitized.profile.difficultyTier,
            track: sanitized.nextTrack,
            floorClamps: sanitized.profile.floorClamps,
          },
        });
      } else if (
        nextRun.track === "strict" ||
        nextRun.ephemeralProfile?.difficultyTier === "high_risk_arch"
      ) {
        // P1-R1: Re-pin safety floor keys even when plan approval omits ephemeralProfile.
        const pinned = clampRunOptionsAgainstSafetyFloor({
          track: nextRun.track,
          entryMode: nextRun.entryMode ?? "explicit",
          currentTrack: nextRun.track,
          difficultyTier: nextRun.ephemeralProfile?.difficultyTier ?? null,
          optionsOverride: nextRun.optionsOverride,
          effectiveFailover: approveBaseFailover,
          effectiveEfficiency: approveBaseEfficiency,
        });
        nextRun = {
          ...nextRun,
          optionsOverride: pinned.optionsOverride,
        };
      }
      if (input.waves && input.waves.length > 0) {
        const validation = validateWaveDag(input.waves);
        if (!validation.ok) {
          throw new Error(`Edited Wave DAG is invalid: ${validation.errors.join(" | ")}`);
        }
        store.replaceRunWaves(run.id, buildWavesFromPlan(nextRun, validation.orderedWaves, now));
      }
      store.setRunLastParentNoticeKey(run.id, null);
      store.updateRun({
        ...nextRun,
        planStatus: "approved",
        updatedAt: now,
      });
      if (upgradedToStrictAtApproval) {
        store.appendEvent({
          runId: run.id,
          kind: "spec_review.skipped",
          stage: "plan",
          message:
            'Dynamic workflow upgraded track to "strict" during Plan approval; pre-plan spec_review did not run.',
          payload: { reason: "dynamic_auto_upgraded_at_plan_approval", fromTrack: run.track },
        });
      }
      store.appendEvent({
        runId: run.id,
        kind: "plan.approved",
        stage: "plan",
        message: `Operator approved Wave DAG plan${input.note?.trim() ? `: ${input.note.trim()}` : ""}.`,
      });
      await applyTransitionLocked(run.id, { type: "plan_approved" });
    });
    return getRunDetail(input.runId);
  }

  async function updatePlanDraft(input: {
    readonly runId: string;
    readonly summary?: string;
    readonly waves?: readonly PlannedWaveInput[];
    readonly ephemeralProfile?: EphemeralRunProfileInput;
    readonly preflight?: {
      readonly summary?: string;
      readonly exemplars?: readonly string[];
      readonly callers?: readonly string[];
      readonly risks?: readonly string[];
      readonly negativeCases?: readonly string[];
    };
    readonly callerSource?: "human_ui" | "agent_tool" | "cli";
    readonly callerThreadId?: string | null;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.stage !== "plan") {
        throw new Error(`Cannot update plan draft while run ${run.id} is in stage "${run.stage}".`);
      }
      if (run.planStatus !== "draft" || run.status !== "waiting_approval") {
        throw new Error(
          `Cannot update plan draft: run ${run.id} has planStatus="${run.planStatus}" and status="${run.status}" (expected draft + waiting_approval).`,
        );
      }
      const hasWaves = Boolean(input.waves && input.waves.length > 0);
      const hasSummary = Boolean(input.summary?.trim());
      const hasProfile = Boolean(input.ephemeralProfile);
      const hasPreflight = Boolean(input.preflight);
      if (!hasWaves && !hasSummary && !hasProfile && !hasPreflight) {
        throw new Error(
          "plan.update_draft requires at least one of waves, ephemeralProfile, summary, or preflight.",
        );
      }

      const now = Date.now();
      let nextRun: RunRecord = { ...run };
      let upgradedToStrict = false;
      const draftSettings = store.getSettings();
      const draftProject = store.getProject(run.projectKey);
      const baseFailover = resolveEffectiveFailover(draftSettings.failover, draftProject, null);
      const baseEfficiency = resolveEffectiveEfficiency(
        draftSettings.efficiency,
        draftProject?.efficiencyOverride,
        null,
      );

      if (input.preflight) {
        const p = input.preflight;
        const exemplars = (p.exemplars ?? []).map((s) => s.trim()).filter(Boolean);
        const callers = (p.callers ?? []).map((s) => s.trim()).filter(Boolean);
        const risks = (p.risks ?? []).map((s) => s.trim()).filter(Boolean);
        const negativeCases = (p.negativeCases ?? []).map((s) => s.trim()).filter(Boolean);
        const summary = p.summary?.trim() || run.preflight?.summary || `Draft preflight grounding for ${run.changeId}.`;
        nextRun = {
          ...nextRun,
          preflight: {
            summary,
            exemplars: exemplars.length > 0 ? exemplars : (run.preflight?.exemplars ?? []),
            callers: callers.length > 0 ? callers : (run.preflight?.callers ?? []),
            risks: risks.length > 0 ? risks : (run.preflight?.risks ?? []),
            negativeCases:
              negativeCases.length > 0 ? negativeCases : (run.preflight?.negativeCases ?? []),
            recordedAt: now,
          },
        };
      }

      if (input.ephemeralProfile) {
        const profileSource: EphemeralRunProfile["source"] =
          input.callerSource === "human_ui" ? "operator_override" : "parent_chat";
        const sanitized = sanitizeAndClampEphemeralProfile({
          input: input.ephemeralProfile,
          source: profileSource,
          entryMode: run.entryMode ?? "explicit",
          currentTrack: run.track,
          existingOptionsOverride: run.optionsOverride,
          existingProfile: run.ephemeralProfile,
          effectiveFailover: baseFailover,
          effectiveEfficiency: baseEfficiency,
          allowTrackChange: true,
          now,
        });
        upgradedToStrict =
          run.track !== "strict" &&
          sanitized.nextTrack === "strict" &&
          !store.hasEventKind(run.id, "spec_review.skipped");
        const nextMaxConc =
          sanitized.mergedOptionsOverride?.maxWaveConcurrency ?? run.maxWaveConcurrency;
        nextRun = {
          ...nextRun,
          track: sanitized.nextTrack,
          ephemeralProfile: sanitized.profile,
          optionsOverride: sanitized.mergedOptionsOverride,
          ...(upgradedToStrict
            ? {
                skippedStages: Array.from(
                  new Set([
                    ...(run.skippedStages ?? []),
                    "spec_review" as const,
                    ...(!nextRun.preflight ? (["preflight"] as const) : []),
                  ]),
                ),
              }
            : {}),
          maxWaveConcurrency: nextMaxConc,
          effectiveConcurrency: Math.max(1, Math.min(run.effectiveConcurrency, nextMaxConc)),
        };
      } else if (
        nextRun.track === "strict" ||
        nextRun.ephemeralProfile?.difficultyTier === "high_risk_arch"
      ) {
        const pinned = clampRunOptionsAgainstSafetyFloor({
          track: nextRun.track,
          entryMode: nextRun.entryMode ?? "explicit",
          currentTrack: nextRun.track,
          difficultyTier: nextRun.ephemeralProfile?.difficultyTier ?? null,
          optionsOverride: nextRun.optionsOverride,
          effectiveFailover: baseFailover,
          effectiveEfficiency: baseEfficiency,
        });
        nextRun = {
          ...nextRun,
          optionsOverride: pinned.optionsOverride,
        };
      }

      if (hasSummary && input.summary) {
        nextRun = {
          ...nextRun,
          planSummary: input.summary.trim(),
        };
      }

      let finalWaves = store.listWaves(run.id);
      if (hasWaves && input.waves) {
        const validation = validateWaveDag(input.waves);
        if (!validation.ok) {
          throw new Error(`Updated draft Wave DAG is invalid: ${validation.errors.join(" | ")}`);
        }
        finalWaves = buildWavesFromPlan(nextRun, validation.orderedWaves, now);
        store.replaceRunWaves(run.id, finalWaves);
      } else if (nextRun.preflight) {
        finalWaves = finalWaves.map((w) => {
          if (w.exemplars.length > 0 && w.negativeCases.length > 0) return w;
          const updatedWave: WaveRecord = {
            ...w,
            exemplars: w.exemplars.length > 0 ? w.exemplars : [...(nextRun.preflight?.exemplars ?? [])],
            negativeCases:
              w.negativeCases.length > 0
                ? w.negativeCases
                : [...(nextRun.preflight?.negativeCases ?? [])],
            updatedAt: now,
          };
          store.upsertWave(updatedWave);
          return updatedWave;
        });
      }

      const selfEcho =
        Boolean(run.originThreadId && input.callerThreadId && input.callerThreadId === run.originThreadId);
      const nextNoticeKey = selfEcho ? computePlanDraftNoticeKey(nextRun, finalWaves) : null;
      store.updateRun({
        ...nextRun,
        updatedAt: now,
      });
      store.setRunLastParentNoticeKey(run.id, nextNoticeKey);

      if (upgradedToStrict) {
        store.appendEvent({
          runId: run.id,
          kind: "spec_review.skipped",
          stage: "plan",
          message:
            'Dynamic workflow upgraded track to "strict" during Plan draft update; pre-plan spec_review did not run.',
          payload: { reason: "dynamic_auto_upgraded_at_plan_draft_update", fromTrack: run.track },
        });
      }
      store.appendEvent({
        runId: run.id,
        kind: "plan.draft_updated",
        stage: "plan",
        message: `Updated Wave DAG draft in-place without spawning planner (${finalWaves.length} wave(s)).`,
        payload: {
          waveCount: finalWaves.length,
          updatedWaves: hasWaves,
          updatedProfile: hasProfile,
          callerSource: input.callerSource ?? "agent_tool",
        },
      });
      publishRunUpdate(run.id, "plan.draft_updated");
    });
    return getRunDetail(input.runId);
  }

  async function rejectPlan(input: {
    readonly runId: string;
    readonly feedback: string;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.stage !== "plan") {
        throw new Error(`Cannot reject plan while run ${run.id} is in stage "${run.stage}".`);
      }
      const canReject =
        (run.planStatus === "draft" && run.status === "waiting_approval") ||
        run.status === "blocked";
      if (!canReject) {
        throw new Error(
          `Cannot reject plan while run ${run.id} is planStatus="${run.planStatus}" and status="${run.status}".`,
        );
      }
      const feedback = input.feedback.trim();
      const now = Date.now();
      store.setRunLastParentNoticeKey(run.id, null);
      store.updateRun({
        ...run,
        status: "running",
        planStatus: "none",
        activeThreadId: null,
        activeCandidateId: null,
        attemptedCandidateIds: [],
        blockedReason: null,
        updatedAt: now,
      });
      store.appendEvent({
        runId: run.id,
        kind: "plan.rejected",
        stage: "plan",
        message: `Operator requested Wave DAG revision: ${feedback}`,
        payload: { feedback },
      });
      publishRunUpdate(run.id, "plan.rejected");
      await driveRunLocked(run.id, { forceDispatch: true });
    });
    return getRunDetail(input.runId);
  }

  async function completeWorktreeSliceMergeLocked(params: {
    readonly runId: string;
    readonly waveId: string;
    readonly summary: string;
    readonly sliceRef: string | null;
    readonly diffGuard: AntiGoodhartReport;
    readonly outOfScopeJustifications: readonly OutOfScopeJustification[];
    readonly skipReverseMerge: boolean;
  }): Promise<void> {
    const initialRun = store.getRun(params.runId);
    if (!initialRun) return;
    let run: RunRecord = initialRun;
    const callerWave = store.listWaves(run.id).find((w) => w.id === params.waveId) ?? null;
    if (!callerWave?.worktreePath) return;

    const waveKey = callerWave.waveKey || `w${callerWave.seq}`;
    const sliceWorktreePath = callerWave.worktreePath;
    const settings = store.getSettings();
    const project = store.getProject(run.projectKey);

    const failSliceAndSyncRun = (failParams: {
      readonly mergeStatus: WaveRecord["mergeStatus"];
      readonly reason: string;
      readonly fastGate?: GateRunSummary | null;
      readonly diffGuard?: WaveRecord["diffGuard"];
      readonly eventKind: string;
    }): void => {
      const ts = Date.now();
      store.upsertWave({
        ...callerWave,
        status: "failed",
        mergeStatus: failParams.mergeStatus,
        outOfScopeJustifications: [...params.outOfScopeJustifications],
        scopeJudgeThreadId: null,
        scopeJudgePreFingerprint: null,
        summary: params.summary,
        ...(failParams.fastGate !== undefined ? { fastGate: failParams.fastGate } : {}),
        ...(failParams.diffGuard !== undefined ? { diffGuard: failParams.diffGuard } : {}),
        stalledAt: null,
        updatedAt: ts,
      });
      store.appendEvent({
        runId: run.id,
        kind: failParams.eventKind,
        stage: "waves",
        message: failParams.reason,
        payload: {
          waveId: callerWave.id,
          waveKey,
          worktreePath: sliceWorktreePath,
        },
      });
      const latestWaves = store.listWaves(run.id);
      const remainingRunning = latestWaves.filter((w) => w.status === "running");
      if (remainingRunning.length > 0) {
        const nextPrimary = remainingRunning[0];
        if (nextPrimary && run.activeThreadId === callerWave.threadId) {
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
          blockedReason: failParams.reason,
          updatedAt: ts,
        };
        store.updateRun(run);
      }
      publishRunUpdate(run.id, failParams.eventKind);
    };

    const notifySliceConflict = async (conflictParams: {
      readonly conflictFiles: readonly string[];
      readonly integrationRef: string | null;
      readonly detail: string;
    }): Promise<void> => {
      const ts = Date.now();
      const conflictText =
        conflictParams.conflictFiles.length > 0
          ? conflictParams.conflictFiles.join(", ")
          : "(inspect git status)";
      store.upsertWave({
        ...callerWave,
        status: "running",
        mergeStatus: "conflict",
        outOfScopeJustifications: [...params.outOfScopeJustifications],
        scopeJudgeThreadId: null,
        scopeJudgePreFingerprint: null,
        summary: params.summary,
        lastActivityAt: ts,
        stalledAt: null,
        updatedAt: ts,
      });
      store.appendEvent({
        runId: run.id,
        kind: "wave.merge_conflict",
        stage: "waves",
        message: `Slice ${waveKey} encountered merge conflict (${conflictText}); returning to slice worker to resolve inside worktree.`,
        payload: {
          waveId: callerWave.id,
          waveKey,
          conflictFiles: conflictParams.conflictFiles,
          integrationRef: conflictParams.integrationRef,
        },
      });
      if (callerWave.threadId) {
        try {
          await bb.sdk.threads.send({
            threadId: callerWave.threadId,
            mode: "auto",
            input: [
              {
                type: "text",
                text: `[Spec Harness — Reverse-Merge Conflict in Slice ${waveKey}]\n${conflictParams.detail}\nConflicting file(s): ${conflictText}\nPlease run \`git merge ${conflictParams.integrationRef ?? "HEAD"}\` inside your worktree (\`${sliceWorktreePath}\`), resolve conflicts cleanly, verify locally, and call \`spec_harness_submit_wave\` again.`,
                mentions: [],
              },
            ],
          });
          publishRunUpdate(run.id, "wave.merge_conflict");
          return;
        } catch {
          // Fall through to mark failed with preserved worktree if thread cannot be messaged
        }
      }
      failSliceAndSyncRun({
        mergeStatus: "conflict",
        reason: `Slice ${waveKey} merge conflict (${conflictText}) could not be delivered back to worker. Worktree preserved at ${sliceWorktreePath}.`,
        eventKind: "wave.merge_conflict",
      });
    };

    let effectiveSliceRef = params.sliceRef ?? callerWave.branchName ?? "HEAD";
    let integrationHeadSha: string | null = null;
    if (!params.skipReverseMerge) {
      const prep = await hostClient.call(
        "prepareAndReverseMergeSlice",
        {
          cwd: run.environmentPath,
          worktreePath: sliceWorktreePath,
          commitMessage: `chore(spec-harness): slice ${waveKey} snapshot`,
          runId: run.id,
        },
        { hostId: run.hostId, timeoutMs: 60_000 },
      );
      if (!prep.ok) {
        if (prep.hasConflicts || prep.conflictFiles.length > 0) {
          await notifySliceConflict({
            conflictFiles: prep.conflictFiles,
            integrationRef: prep.integrationHeadSha,
            detail:
              prep.error ??
              "Reverse-merging latest integration tip into slice worktree produced conflicts.",
          });
          return;
        }
        failSliceAndSyncRun({
          mergeStatus: "conflict",
          reason: `Slice ${waveKey} reverse-merge preparation failed: ${prep.error ?? "unknown error"}. Worktree preserved at ${sliceWorktreePath}.`,
          eventKind: "wave.merge_error",
        });
        return;
      }
      effectiveSliceRef = prep.sliceHeadSha ?? effectiveSliceRef;
      integrationHeadSha = prep.integrationHeadSha;
    }

    // Merge validated slice commit into integration checkout (--no-ff).
    const merge = await hostClient.call(
      "mergeSliceIntoIntegration",
      {
        cwd: run.environmentPath,
        sliceRef: effectiveSliceRef,
        waveKey,
        runId: run.id,
      },
      { hostId: run.hostId, timeoutMs: 60_000 },
    );
    if (!merge.ok) {
      if (merge.conflictFiles.length > 0) {
        await notifySliceConflict({
          conflictFiles: merge.conflictFiles,
          integrationRef: merge.beforeSha ?? integrationHeadSha,
          detail:
            merge.error ?? "Integration merge encountered conflicts against latest tip.",
        });
        return;
      }
      failSliceAndSyncRun({
        mergeStatus: "conflict",
        reason: `Slice ${waveKey} integration merge failed: ${merge.error ?? "unknown error"}. Worktree preserved at ${sliceWorktreePath}.`,
        eventKind: "wave.merge_error",
      });
      return;
    }

    // Independently execute deduplicated slice verifyCommands + project Fast Gates.
    const fastGate: GateRunSummary = await runSliceVerifyAndFastGatesLocked({
      run,
      wave: callerWave,
      project,
      settings,
    });
    const fastOk = fastGate.passed && !fastGate.treeTampered;

    if (!fastOk) {
      let rollbackOk = !merge.beforeSha;
      let rollbackNote = "";
      if (merge.beforeSha) {
        try {
          const rb = await hostClient.call(
            "rollbackIntegrationMerge",
            {
              cwd: run.environmentPath,
              beforeSha: merge.beforeSha,
            },
            { hostId: run.hostId, timeoutMs: 60_000 },
          );
          rollbackOk = rb.ok;
          rollbackNote = rb.ok
            ? `Integration rolled back cleanly to ${merge.beforeSha.slice(0, 8)}.`
            : `WARNING: integration rollback error (${rb.error ?? "unknown"}).`;
        } catch (err) {
          rollbackOk = false;
          rollbackNote = `WARNING: integration rollback threw (${err instanceof Error ? err.message : String(err)}).`;
        }
      }
      const fastReason = fastGate.treeTampered
        ? "Fast Gate tree tampered"
        : `Fast Gate failed (${fastGate.results
            .filter((r) => r.required && !r.passed)
            .map((r) => `${r.name} exit=${r.exitCode}`)
            .join(", ") || "check failed"})`;

      if (rollbackOk) {
        const warmTs = Date.now();
        const elig = await evaluateWarmFixEligibility({
          run,
          wave: callerWave,
          settings,
          project,
          failureStage: "fast_gate",
          failureReason: `${waveKey}:${fastReason}`,
          fastGateFailure: fastGate,
          diffGuardFailure: null,
          now: warmTs,
        });
        if (elig.eligible) {
          const prevSlice = { ...callerWave };
          const prevRun = { ...run };
          store.upsertWave({
            ...callerWave,
            status: "running",
            mergeStatus: "rolled_back",
            warmFixAttempts: elig.attemptNumber,
            outOfScopeJustifications: [...params.outOfScopeJustifications],
            fastGate,
            diffGuard: params.diffGuard,
            summary: params.summary,
            lastActivityAt: warmTs,
            stalledAt: null,
            updatedAt: warmTs,
          });
          const updatedRun: RunRecord = {
            ...run,
            premiseStrikes: elig.nextStrikes,
            lastPremiseHash: elig.premiseHash,
            updatedAt: warmTs,
          };
          store.updateRun(updatedRun);
          const warmAntiGoodhart =
            project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
          const warmPrompt = buildWarmWorkerFixPrompt({
            run: updatedRun,
            wave: callerWave,
            attemptNumber: elig.attemptNumber,
            maxAttempts: elig.maxAttempts,
            fastGateFailure: fastGate,
            diffGuardFailure: null,
            worktreePath: sliceWorktreePath,
            scopeEnforcementMode: warmAntiGoodhart.scopeEnforcementMode ?? "flexible",
          });
          try {
            await bb.sdk.threads.send({
              threadId: elig.threadId,
              mode: "auto",
              input: [{ type: "text", text: warmPrompt, mentions: [] }],
            });
            store.appendEvent({
              runId: run.id,
              kind: "wave.warm_fix_dispatched",
              stage: "waves",
              message: `Slice ${waveKey} rolled back cleanly (${fastReason}); woke warm worker thread ${elig.threadId} in worktree (attempt ${elig.attemptNumber}/${elig.maxAttempts}).`,
              payload: {
                waveId: callerWave.id,
                waveKey,
                threadId: elig.threadId,
                worktreePath: sliceWorktreePath,
                attemptNumber: elig.attemptNumber,
                maxAttempts: elig.maxAttempts,
                premiseStrikes: elig.nextStrikes,
              },
            });
            publishRunUpdate(run.id, "wave.warm_fix_dispatched");
            return;
          } catch {
            store.upsertWave(prevSlice);
            store.updateRun(prevRun);
          }
        }
      }

      failSliceAndSyncRun({
        mergeStatus: "rolled_back",
        fastGate,
        diffGuard: params.diffGuard,
        reason: `Slice ${waveKey} failed per-merge verification: ${fastReason}. ${rollbackNote} Worktree preserved at ${sliceWorktreePath}.`,
        eventKind: "wave.merge_rolled_back",
      });
      return;
    }

    // Passed Diff Guard, optional Scope Judge, Verify Commands & Fast Gate -> clean up worktree & unlock frontier.
    let cleanedWorktree = false;
    let retainedReason: string | null = null;
    try {
      const cleaned = await hostClient.call(
        "cleanupSliceWorktree",
        {
          cwd: run.environmentPath,
          worktreePath: sliceWorktreePath,
          branchName: callerWave.branchName,
          force: false,
        },
        { hostId: run.hostId, timeoutMs: 30_000 },
      );
      cleanedWorktree = cleaned.removed;
      retainedReason = cleaned.retainedReason;
    } catch (err) {
      retainedReason = err instanceof Error ? err.message : String(err);
    }

    const passedTs = Date.now();
    if (merge.mergedSha) {
      run = {
        ...run,
        wipCommitCount: (run.wipCommitCount ?? 0) + 1,
        updatedAt: passedTs,
      };
      store.updateRun(run);
    }
    store.upsertWave({
      ...callerWave,
      status: "passed",
      mergeStatus: "merged",
      mergedSha: merge.mergedSha,
      worktreePath: cleanedWorktree ? null : sliceWorktreePath,
      outOfScopeJustifications: [...params.outOfScopeJustifications],
      scopeJudgeThreadId: null,
      scopeJudgePreFingerprint: null,
      fastGate,
      diffGuard: params.diffGuard,
      summary: params.summary,
      lastActivityAt: passedTs,
      stalledAt: null,
      updatedAt: passedTs,
    });
    store.appendEvent({
      runId: run.id,
      kind: "wave.merged",
      stage: "waves",
      message: `Slice ${waveKey} merged into integration (${merge.mergedSha?.slice(0, 8) ?? "ok"}) and passed Fast Gate + Diff Guard.${cleanedWorktree ? " Worktree cleaned." : ` Worktree retained (${retainedReason ?? "safety check"}).`}`,
      payload: {
        waveId: callerWave.id,
        waveKey,
        mergedSha: merge.mergedSha,
        worktreeRemoved: cleanedWorktree,
        retainedReason,
      },
    });

    const freshWaves = store.listWaves(run.id);
    const effFailover = resolveEffectiveFailover(
      settings.failover,
      project,
      run.optionsOverride,
    );
    const nextFrontier = computeReadyWaveFrontier({
      waves: freshWaves,
      effectiveConcurrency: run.effectiveConcurrency,
      enableParallelWorktrees: effFailover.enableParallelWorktrees,
      parallelIsolation: effFailover.parallelIsolation,
      track: run.track,
      difficultyTier: run.ephemeralProfile?.difficultyTier ?? null,
    });

    if (nextFrontier.allPassed) {
      await applyTransitionLocked(run.id, { type: "all_waves_passed" });
      return;
    }
    if (nextFrontier.readyToDispatch.length > 0) {
      await dispatchAgentStageLocked(run.id);
      return;
    }
    if (nextFrontier.runningWaves.length > 0) {
      const nextPrimary = nextFrontier.runningWaves[0];
      if (nextPrimary && run.activeThreadId === callerWave.threadId) {
        run = {
          ...run,
          activeThreadId: nextPrimary.threadId ?? run.activeThreadId,
          activeCandidateId: nextPrimary.activeCandidateId ?? run.activeCandidateId,
          activeProviderId: nextPrimary.activeProviderId ?? run.activeProviderId,
          activeModel: nextPrimary.activeModel ?? run.activeModel,
          updatedAt: Date.now(),
        };
        store.updateRun(run);
      }
      publishRunUpdate(run.id, "wave.merged");
      return;
    }

    const failedKeys = freshWaves
      .filter((w) => w.status === "failed")
      .map((w) => w.waveKey || `w${w.seq}`)
      .join(", ");
    run = {
      ...run,
      status: "blocked",
      activeThreadId: null,
      blockedReason: failedKeys
        ? `Slice ${waveKey} merged, but run is paused awaiting retry/inspection of failed slice(s): ${failedKeys}.`
        : `Slice ${waveKey} merged, but remaining waves cannot be dispatched.`,
      updatedAt: Date.now(),
    };
    store.updateRun(run);
    publishRunUpdate(run.id, "waves.blocked");
  }

  async function finalizeScopeJudgeLocked(params: {
    readonly runId: string;
    readonly waveId: string;
    readonly verdict: StructuredReviewVerdict | null;
    readonly parseError?: string | null;
  }): Promise<void> {
    const run = store.getRun(params.runId);
    if (run?.stage !== "waves") return;
    const wave = store.listWaves(run.id).find((w) => w.id === params.waveId) ?? null;
    if (wave?.status !== "running" || wave.scopeJudgeStatus !== "running") return;

    const waveKey = wave.waveKey || `w${wave.seq}`;
    const sliceWorktreePath = wave.worktreePath;
    const settings = store.getSettings();
    const project = store.getProject(run.projectKey);
    const now = Date.now();

    let treeTampered = !wave.scopeJudgePreFingerprint || !sliceWorktreePath;
    if (wave.scopeJudgePreFingerprint && sliceWorktreePath) {
      try {
        const after = await hostClient.call(
          "captureTreeFingerprint",
          { cwd: sliceWorktreePath },
          { hostId: run.hostId, timeoutMs: 20_000 },
        );
        if (after.combinedHash !== wave.scopeJudgePreFingerprint.combinedHash) {
          treeTampered = true;
        }
      } catch {
        treeTampered = true;
      }
    }

    const blockingFindings = (params.verdict?.findings ?? []).filter((f) =>
      isBlockingSeverity(f.severity),
    );
    const passed =
      !params.parseError &&
      !treeTampered &&
      params.verdict?.verdict === "pass" &&
      blockingFindings.length === 0;

    if (passed && params.verdict) {
      const updatedWave: WaveRecord = {
        ...wave,
        mergeStatus: "merging",
        scopeJudgeStatus: "approved",
        scopeJudgeThreadId: null,
        scopeJudgePreFingerprint: null,
        scopeJudgeSummary: params.verdict.summary || "Approved out-of-scope architectural edits.",
        updatedAt: now,
      };
      store.upsertWave(updatedWave);
      store.appendEvent({
        runId: run.id,
        kind: "wave.scope_judge_approved",
        stage: "waves",
        message: `Per-slice Scope Judge approved out-of-scope architectural edit(s) on wave ${waveKey}: ${(params.verdict.summary || "approved").slice(0, 200)}`,
        payload: {
          waveId: wave.id,
          waveKey,
          justifiedFiles: (wave.outOfScopeJustifications ?? []).map((j) => j.file),
        },
      });
      publishRunUpdate(run.id, "wave.scope_judge_approved");

      const diffGuardReport: AntiGoodhartReport = wave.diffGuard ?? {
        passed: true,
        scannedFiles: 0,
        violations: [],
        ranAt: now,
      };
      await completeWorktreeSliceMergeLocked({
        runId: run.id,
        waveId: wave.id,
        summary: wave.summary ?? "Submitted slice after scope judge approval.",
        sliceRef: wave.branchName,
        diffGuard: diffGuardReport,
        outOfScopeJustifications: wave.outOfScopeJustifications ?? [],
        skipReverseMerge: false,
      });
      return;
    }

    const rejectReason = params.parseError
      ? params.parseError
      : treeTampered
        ? "Scope Judge mutated the read-only slice worktree (Fail-Closed)."
        : params.verdict?.summary ||
          `Scope Judge rejected out-of-scope edit(s) (${blockingFindings.length} blocking finding(s)).`;

    store.appendEvent({
      runId: run.id,
      kind: "wave.scope_judge_rejected",
      stage: "waves",
      message: `Per-slice Scope Judge rejected wave ${waveKey} before integration merge: ${rejectReason.slice(0, 260)}`,
      payload: {
        waveId: wave.id,
        waveKey,
        treeTampered,
        blockingCount: blockingFindings.length,
        parseError: params.parseError ?? null,
      },
    });

    const elig = await evaluateWarmFixEligibility({
      run,
      wave: { ...wave, scopeJudgeThreadId: null, scopeJudgeStatus: "rejected" },
      settings,
      project,
      failureStage: "diff_guard",
      failureReason: `${waveKey}:scope_judge:${rejectReason.slice(0, 120)}`,
      fastGateFailure: null,
      diffGuardFailure: null,
      now,
    });
    if (elig.eligible && sliceWorktreePath) {
      const prevWave = { ...wave };
      const prevRun = { ...run };
      store.upsertWave({
        ...wave,
        status: "running",
        mergeStatus: "rolled_back",
        scopeJudgeStatus: "rejected",
        scopeJudgeThreadId: null,
        scopeJudgePreFingerprint: null,
        scopeJudgeSummary: rejectReason,
        warmFixAttempts: elig.attemptNumber,
        lastActivityAt: now,
        stalledAt: null,
        updatedAt: now,
      });
      const updatedRun: RunRecord = {
        ...run,
        premiseStrikes: elig.nextStrikes,
        lastPremiseHash: elig.premiseHash,
        updatedAt: now,
      };
      store.updateRun(updatedRun);
      const warmAntiGoodhart =
        project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
      const warmPrompt = buildWarmWorkerFixPrompt({
        run: updatedRun,
        wave,
        attemptNumber: elig.attemptNumber,
        maxAttempts: elig.maxAttempts,
        fastGateFailure: null,
        diffGuardFailure: null,
        scopeJudgeFailure: {
          summary: rejectReason,
          findings: params.verdict?.findings ?? [],
        },
        worktreePath: sliceWorktreePath,
        scopeEnforcementMode: warmAntiGoodhart.scopeEnforcementMode ?? "flexible",
      });
      try {
        await bb.sdk.threads.send({
          threadId: elig.threadId,
          mode: "auto",
          input: [{ type: "text", text: warmPrompt, mentions: [] }],
        });
        store.appendEvent({
          runId: run.id,
          kind: "wave.warm_fix_dispatched",
          stage: "waves",
          message: `Scope Judge rejected wave ${waveKey}; woke warm worker thread ${elig.threadId} in worktree (attempt ${elig.attemptNumber}/${elig.maxAttempts}).`,
          payload: {
            waveId: wave.id,
            waveKey,
            threadId: elig.threadId,
            attemptNumber: elig.attemptNumber,
            maxAttempts: elig.maxAttempts,
          },
        });
        publishRunUpdate(run.id, "wave.warm_fix_dispatched");
        return;
      } catch {
        store.upsertWave(prevWave);
        store.updateRun(prevRun);
      }
    }

    store.upsertWave({
      ...wave,
      status: "failed",
      mergeStatus: "rolled_back",
      scopeJudgeStatus: "rejected",
      scopeJudgeThreadId: null,
      scopeJudgePreFingerprint: null,
      scopeJudgeSummary: rejectReason,
      stalledAt: null,
      updatedAt: now,
    });
    const latestWaves = store.listWaves(run.id);
    const remainingRunning = latestWaves.filter((w) => w.status === "running");
    if (remainingRunning.length > 0) {
      const nextPrimary = remainingRunning[0];
      if (nextPrimary && run.activeThreadId === wave.threadId) {
        store.updateRun({
          ...run,
          activeThreadId: nextPrimary.threadId ?? run.activeThreadId,
          activeCandidateId: nextPrimary.activeCandidateId ?? run.activeCandidateId,
          activeProviderId: nextPrimary.activeProviderId ?? run.activeProviderId,
          activeModel: nextPrimary.activeModel ?? run.activeModel,
          updatedAt: now,
        });
      }
    } else {
      store.updateRun({
        ...run,
        status: "blocked",
        activeThreadId: null,
        blockedReason: `Slice ${waveKey} rejected by Per-Slice Scope Judge: ${rejectReason}`,
        updatedAt: now,
      });
    }
    publishRunUpdate(run.id, "wave.scope_judge_rejected");
  }

  async function submitWave(input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly summary: string;
    readonly outOfScopeJustifications?: readonly OutOfScopeJustification[];
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const initialRun = store.getRun(input.runId);
      if (!initialRun) throw new Error(`Run not found: ${input.runId}`);
      let run: RunRecord = initialRun;
      assertActiveCaller(run, input.callerThreadId, ["waves", "remediation", "simplify"]);
      if (
        run.status === "waiting_approval" ||
        hasPendingFindingApproval(run.id) ||
        hasPendingParentOversight(run)
      ) {
        throw new Error(
          `Cannot submit stage "${run.stage}" while run ${run.id} is awaiting approval or pending finding arbitration / P0 waiver / parent oversight.`,
        );
      }
      const waves = store.listWaves(run.id);
      const callerWave =
        (input.callerThreadId ? store.findRunningWaveByThread(input.callerThreadId) : null) ??
        waves[run.currentWaveIndex] ??
        waves[0] ??
        null;
      const normalizedJustifications = normalizeOutOfScopeJustifications(
        input.outOfScopeJustifications ?? callerWave?.outOfScopeJustifications,
      );

      // Parallel worktree slice submission:
      // 1. Commit + reverse-merge integration tip inside slice worktree
      // 2. Pre-merge 3-tier Anti-Goodhart Diff Guard INSIDE worktree (never touches dev on failure)
      // 3. Optional Per-Slice Out-of-Scope Architectural Judge (ONLY if declared out-of-scope edits exist)
      // 4. Integration merge + deduplicated slice verifyCommands + Fast Gates + cleanup / frontier unlock.
      if (run.stage === "waves" && callerWave?.worktreePath) {
        const now = Date.now();
        const waveKey = callerWave.waveKey || `w${callerWave.seq}`;
        const sliceWorktreePath = callerWave.worktreePath;
        const settings = store.getSettings();
        const project = store.getProject(run.projectKey);

        store.upsertWave({
          ...callerWave,
          mergeStatus: "merging",
          outOfScopeJustifications: normalizedJustifications,
          scopeJudgeStatus: "none",
          scopeJudgeThreadId: null,
          scopeJudgePreFingerprint: null,
          summary: input.summary,
          lastActivityAt: now,
          stalledAt: null,
          updatedAt: now,
        });
        store.appendEvent({
          runId: run.id,
          kind: "wave.submitted",
          stage: "waves",
          message: `Slice ${waveKey} submitted from worktree; starting reverse-merge & pre-merge verification.`,
          payload: {
            waveId: callerWave.id,
            waveKey,
            worktreePath: sliceWorktreePath,
            outOfScopeJustificationsCount: normalizedJustifications.length,
          },
        });

        const failSliceBeforeMerge = (failParams: {
          readonly mergeStatus: WaveRecord["mergeStatus"];
          readonly reason: string;
          readonly diffGuard?: WaveRecord["diffGuard"];
          readonly eventKind: string;
        }): void => {
          const ts = Date.now();
          store.upsertWave({
            ...callerWave,
            status: "failed",
            mergeStatus: failParams.mergeStatus,
            outOfScopeJustifications: normalizedJustifications,
            summary: input.summary,
            ...(failParams.diffGuard !== undefined ? { diffGuard: failParams.diffGuard } : {}),
            stalledAt: null,
            updatedAt: ts,
          });
          store.appendEvent({
            runId: run.id,
            kind: failParams.eventKind,
            stage: "waves",
            message: failParams.reason,
            payload: {
              waveId: callerWave.id,
              waveKey,
              worktreePath: sliceWorktreePath,
            },
          });
          const latestWaves = store.listWaves(run.id);
          const remainingRunning = latestWaves.filter((w) => w.status === "running");
          if (remainingRunning.length > 0) {
            const nextPrimary = remainingRunning[0];
            if (nextPrimary && run.activeThreadId === callerWave.threadId) {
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
              blockedReason: failParams.reason,
              updatedAt: ts,
            };
            store.updateRun(run);
          }
          publishRunUpdate(run.id, failParams.eventKind);
        };

        // 1. Commit local slice edits & reverse-merge latest integration tip inside slice worktree.
        const prep = await hostClient.call(
          "prepareAndReverseMergeSlice",
          {
            cwd: run.environmentPath,
            worktreePath: sliceWorktreePath,
            commitMessage: `chore(spec-harness): slice ${waveKey} snapshot`,
            runId: run.id,
          },
          { hostId: run.hostId, timeoutMs: 60_000 },
        );
        if (!prep.ok) {
          if (prep.hasConflicts || prep.conflictFiles.length > 0) {
            const ts = Date.now();
            const conflictText =
              prep.conflictFiles.length > 0 ? prep.conflictFiles.join(", ") : "(inspect git status)";
            store.upsertWave({
              ...callerWave,
              status: "running",
              mergeStatus: "conflict",
              outOfScopeJustifications: normalizedJustifications,
              summary: input.summary,
              lastActivityAt: ts,
              stalledAt: null,
              updatedAt: ts,
            });
            store.appendEvent({
              runId: run.id,
              kind: "wave.merge_conflict",
              stage: "waves",
              message: `Slice ${waveKey} encountered reverse-merge conflict (${conflictText}); returning to slice worker.`,
              payload: {
                waveId: callerWave.id,
                waveKey,
                conflictFiles: prep.conflictFiles,
                integrationRef: prep.integrationHeadSha,
              },
            });
            if (callerWave.threadId) {
              try {
                await bb.sdk.threads.send({
                  threadId: callerWave.threadId,
                  mode: "auto",
                  input: [
                    {
                      type: "text",
                      text: `[Spec Harness — Reverse-Merge Conflict in Slice ${waveKey}]\n${prep.error ?? "Reverse-merging latest integration tip into slice worktree produced conflicts."}\nConflicting file(s): ${conflictText}\nPlease run \`git merge ${prep.integrationHeadSha ?? "HEAD"}\` inside your worktree (\`${sliceWorktreePath}\`), resolve conflicts cleanly, verify locally, and call \`spec_harness_submit_wave\` again.`,
                      mentions: [],
                    },
                  ],
                });
                publishRunUpdate(run.id, "wave.merge_conflict");
                return;
              } catch {
                // Fall through to mark failed
              }
            }
            failSliceBeforeMerge({
              mergeStatus: "conflict",
              reason: `Slice ${waveKey} reverse-merge conflict (${conflictText}) could not be delivered back to worker. Worktree preserved at ${sliceWorktreePath}.`,
              eventKind: "wave.merge_conflict",
            });
            return;
          }
          failSliceBeforeMerge({
            mergeStatus: "conflict",
            reason: `Slice ${waveKey} reverse-merge preparation failed: ${prep.error ?? "unknown error"}. Worktree preserved at ${sliceWorktreePath}.`,
            eventKind: "wave.merge_error",
          });
          return;
        }

        // 2. Pre-merge 3-Tier Anti-Goodhart Diff Guard INSIDE sliceWorktreePath (zero dev mutation on fail!)
        const antiGoodhartConfig =
          project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
        const allowInRepoOpenSpec = !run.specLocation || run.specLocation === "in_repo";
        const sliceAllowedScope =
          callerWave.allowedScope.length > 0
            ? Array.from(
                new Set([
                  ...callerWave.allowedScope,
                  ...(allowInRepoOpenSpec ? ["openspec/**"] : []),
                ]),
              )
            : [];
        const activeSiblingScopes = waves
          .filter((w) => w.id !== callerWave.id && w.status === "running")
          .flatMap((w) => w.allowedScope);
        const diffGuard = await hostClient.call(
          "scanAntiGoodhart",
          {
            cwd: sliceWorktreePath,
            baseSha: prep.integrationHeadSha ?? callerWave.baseSha ?? run.baseSha,
            allowedScope: sliceAllowedScope,
            ...(normalizedJustifications.length > 0
              ? { outOfScopeJustifications: normalizedJustifications }
              : {}),
            ...(activeSiblingScopes.length > 0 ? { activeSiblingScopes } : {}),
            enforceSiblingScopeIsolation: false,
            config: antiGoodhartConfig,
          },
          { hostId: run.hostId, timeoutMs: 60_000 },
        );

        if (!diffGuard.passed) {
          const errorViolations = diffGuard.violations.filter((v) => v.severity === "error");
          const detailList = errorViolations
            .slice(0, 3)
            .map((v) => `${v.ruleId}@${v.file}`)
            .join(", ");
          const diffReason = `Anti-Goodhart Diff Guard blocked (${errorViolations.length} error violation(s)${detailList ? `: ${detailList}` : ""})`;
          const warmTs = Date.now();
          const elig = await evaluateWarmFixEligibility({
            run,
            wave: callerWave,
            settings,
            project,
            failureStage: "diff_guard",
            failureReason: `${waveKey}:${diffReason}`,
            fastGateFailure: null,
            diffGuardFailure: diffGuard,
            now: warmTs,
          });
          if (elig.eligible) {
            const prevSlice = { ...callerWave };
            const prevRun = { ...run };
            store.upsertWave({
              ...callerWave,
              status: "running",
              mergeStatus: "rolled_back",
              warmFixAttempts: elig.attemptNumber,
              outOfScopeJustifications: normalizedJustifications,
              diffGuard,
              summary: input.summary,
              lastActivityAt: warmTs,
              stalledAt: null,
              updatedAt: warmTs,
            });
            const updatedRun: RunRecord = {
              ...run,
              premiseStrikes: elig.nextStrikes,
              lastPremiseHash: elig.premiseHash,
              updatedAt: warmTs,
            };
            store.updateRun(updatedRun);
            const warmAntiGoodhart =
              project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;
            const warmPrompt = buildWarmWorkerFixPrompt({
              run: updatedRun,
              wave: callerWave,
              attemptNumber: elig.attemptNumber,
              maxAttempts: elig.maxAttempts,
              fastGateFailure: null,
              diffGuardFailure: diffGuard,
              worktreePath: sliceWorktreePath,
              scopeEnforcementMode: warmAntiGoodhart.scopeEnforcementMode ?? "flexible",
            });
            try {
              await bb.sdk.threads.send({
                threadId: elig.threadId,
                mode: "auto",
                input: [{ type: "text", text: warmPrompt, mentions: [] }],
              });
              store.appendEvent({
                runId: run.id,
                kind: "wave.warm_fix_dispatched",
                stage: "waves",
                message: `Slice ${waveKey} blocked pre-merge (${diffReason}); woke warm worker thread ${elig.threadId} in worktree (attempt ${elig.attemptNumber}/${elig.maxAttempts}).`,
                payload: {
                  waveId: callerWave.id,
                  waveKey,
                  threadId: elig.threadId,
                  worktreePath: sliceWorktreePath,
                  attemptNumber: elig.attemptNumber,
                  maxAttempts: elig.maxAttempts,
                  premiseStrikes: elig.nextStrikes,
                },
              });
              publishRunUpdate(run.id, "wave.warm_fix_dispatched");
              return;
            } catch {
              store.upsertWave(prevSlice);
              store.updateRun(prevRun);
            }
          }
          failSliceBeforeMerge({
            mergeStatus: "rolled_back",
            diffGuard,
            reason: `Slice ${waveKey} failed pre-merge Diff Guard: ${diffReason}. Integration checkout untouched. Worktree preserved at ${sliceWorktreePath}.`,
            eventKind: "wave.merge_rolled_back",
          });
          return;
        }

        // 3. Conditional Per-Slice Out-of-Scope Architectural Judge (ONLY when justified cross-boundary edits exist)
        let latestWtRun: RunRecord = run;
        const wtTypeEscapes = diffGuard.violations.filter(
          (v) => v.ruleId === "type-escape-added",
        );
        if (wtTypeEscapes.length > 0) {
          const wtTypeRatchet = applyE3RatchetLocked({
            runId: run.id,
            trigger: "type_escape_detected",
            reason: `Slice ${waveKey} introduced type-escape signal(s) (${wtTypeEscapes.map((v) => v.file).slice(0, 4).join(", ")}).`,
          });
          if (wtTypeRatchet.run) latestWtRun = wtTypeRatchet.run;
        }
        const justifiedViolations = diffGuard.violations.filter(
          (v) => v.ruleId === "out-of-scope-justified",
        );
        if (justifiedViolations.length > 0) {
          const wtTier2Ratchet = applyE3RatchetLocked({
            runId: run.id,
            trigger: "tier2_out_of_scope",
            reason: `Slice ${waveKey} declared Tier-2 out-of-scope edit(s): ${justifiedViolations.map((v) => v.file).slice(0, 4).join(", ")}.`,
          });
          if (wtTier2Ratchet.run) latestWtRun = wtTier2Ratchet.run;
          // P2-4: Recompute effective efficiency AFTER E3 ratchet so per_slice_judge activates immediately on this slice.
          const effAfterRatchet = resolveEffectiveEfficiency(
            settings.efficiency,
            project?.efficiencyOverride,
            latestWtRun.optionsOverride?.efficiency,
          );
          const justifiedFilePaths = Array.from(
            new Set(justifiedViolations.map((v) => normalizeRepoRelativePath(v.file))),
          );
          const matchedJustifications = normalizedJustifications.filter((j) =>
            justifiedFilePaths.includes(normalizeRepoRelativePath(j.file)),
          );
          const siblingOverlaps = justifiedFilePaths.filter(
            (f) => activeSiblingScopes.length > 0 && matchesAnyGlob(f, activeSiblingScopes),
          );
          store.appendEvent({
            runId: run.id,
            kind: "wave.scope_justified",
            stage: "waves",
            message: `Slice ${waveKey} declared ${justifiedFilePaths.length} out-of-scope architectural edit(s): ${justifiedFilePaths.join(", ")}.`,
            payload: {
              waveId: callerWave.id,
              waveKey,
              files: justifiedFilePaths,
              siblingOverlaps,
              reviewMode: effAfterRatchet.outOfScopeReviewMode,
            },
          });

          if (effAfterRatchet.outOfScopeReviewMode === "per_slice_judge") {
            const cascades = resolveEffectiveCascades(settings.cascades, project);
            const health = store.listModelHealth();
            const catalogRes = await fetchLiveCatalog(run.hostId);
            const effFailover = resolveEffectiveFailover(
              settings.failover,
              project,
              latestWtRun.optionsOverride,
            );
            const workerSig =
              callerWave.activeProviderId && callerWave.activeModel
                ? makeModelSignature(callerWave.activeProviderId, callerWave.activeModel)
                : run.lastWorkerProviderId && run.lastWorkerModel
                  ? makeModelSignature(run.lastWorkerProviderId, run.lastWorkerModel)
                  : null;
            const judgeSelection = catalogRes.ok
              ? selectModelCandidate({
                  stage: "diff_review",
                  hostId: run.hostId,
                  cascades,
                  healthRecords: health,
                  catalog: catalogRes.providers,
                  lastWorkerSignature: workerSig,
                  heterogeneousReview: effFailover.heterogeneousReview,
                  now: Date.now(),
                })
              : null;

            if (judgeSelection?.candidate) {
              const judgeCandidate = judgeSelection.candidate;
              try {
                const [judgePreFp, oosDiff] = await Promise.all([
                  hostClient.call(
                    "captureTreeFingerprint",
                    { cwd: sliceWorktreePath },
                    { hostId: run.hostId, timeoutMs: 20_000 },
                  ),
                  hostClient.call(
                    "readDiff",
                    {
                      cwd: sliceWorktreePath,
                      baseSha: prep.integrationHeadSha ?? callerWave.baseSha ?? run.baseSha,
                      scopeFilter: justifiedFilePaths,
                      maxBytes: 40_000,
                    },
                    { hostId: run.hostId, timeoutMs: 25_000 },
                  ),
                ]);
                const judgePrompt = buildScopeJudgePrompt({
                  run,
                  wave: callerWave,
                  justifiedEdits: matchedJustifications,
                  diffStat: oosDiff.stat,
                  unifiedDiff: oosDiff.unifiedDiff,
                  diffTruncated: oosDiff.truncated,
                  siblingOverlaps,
                });
                const judgeThreadId = await spawnStageThread({
                  run,
                  candidate: judgeCandidate,
                  permissionMode: judgeSelection.resolvedPermissionMode,
                  prompt: judgePrompt,
                  title: `[SH:${run.changeId}] Scope Judge ${waveKey} (${justifiedFilePaths.length} file${justifiedFilePaths.length > 1 ? "s" : ""})`,
                  worktreePath: sliceWorktreePath,
                  waveId: callerWave.id,
                  role: "scope_judge",
                });
                const judgeTs = Date.now();
                store.upsertWave({
                  ...callerWave,
                  status: "running",
                  mergeStatus: "pending_scope_review",
                  outOfScopeJustifications: normalizedJustifications,
                  scopeJudgeThreadId: judgeThreadId,
                  scopeJudgeStatus: "running",
                  scopeJudgePreFingerprint: judgePreFp,
                  scopeJudgeSummary: null,
                  diffGuard,
                  summary: input.summary,
                  lastActivityAt: judgeTs,
                  stalledAt: null,
                  updatedAt: judgeTs,
                });
                store.appendEvent({
                  runId: run.id,
                  kind: "wave.scope_judge_dispatched",
                  stage: "waves",
                  message: `Dispatched read-only Scope Judge (${judgeCandidate.providerId}/${judgeCandidate.model}, thread ${judgeThreadId}) to verify ${justifiedFilePaths.length} out-of-scope file(s) in wave ${waveKey} before merge.`,
                  payload: {
                    waveId: callerWave.id,
                    waveKey,
                    judgeThreadId,
                    files: justifiedFilePaths,
                  },
                });
                publishRunUpdate(run.id, "wave.scope_judge_dispatched");
                return;
              } catch (judgeErr) {
                store.appendEvent({
                  runId: run.id,
                  kind: "wave.scope_judge_fallback",
                  stage: "waves",
                  message: `Per-slice Scope Judge dispatch unavailable (${judgeErr instanceof Error ? judgeErr.message : String(judgeErr)}); deferring out-of-scope audit of ${waveKey} to final Review Panel.`,
                  payload: { waveId: callerWave.id, waveKey, files: justifiedFilePaths },
                });
              }
            } else {
              store.appendEvent({
                runId: run.id,
                kind: "wave.scope_judge_fallback",
                stage: "waves",
                message: `No healthy diff_review model available for per-slice Scope Judge on ${waveKey}; deferring out-of-scope audit to final Review Panel.`,
                payload: { waveId: callerWave.id, waveKey, files: justifiedFilePaths },
              });
            }
          }
        }

        // 4. Proceed directly to integration merge + deduplicated verifyCommands + Fast Gates.
        await completeWorktreeSliceMergeLocked({
          runId: run.id,
          waveId: callerWave.id,
          summary: input.summary,
          sliceRef: prep.sliceHeadSha ?? callerWave.branchName ?? "HEAD",
          diffGuard,
          outOfScopeJustifications: normalizedJustifications,
          skipReverseMerge: true,
        });
        return;
      }

      // Shared-directory zero-worktree parallel slice submission (in_place):
      // Run lightweight slice-scoped Anti-Goodhart content check immediately; defer repo-wide
      // Fast Gate + full out-of-scope Diff Guard to the Frontier Barrier once all siblings finish.
      if (run.stage === "waves" && callerWave?.isolationMode === "in_place") {
        const now = Date.now();
        const waveKey = callerWave.waveKey || `w${callerWave.seq}`;
        const settings = store.getSettings();
        const project = store.getProject(run.projectKey);
        const antiGoodhartConfig =
          project?.antiGoodhartOverride ?? settings.antiGoodhart ?? DEFAULT_ANTI_GOODHART_CONFIG;

        const frontierCp = callerWave.checkpointId
          ? store.getCheckpoint(callerWave.checkpointId)
          : null;
        const sliceBaseSha =
          frontierCp?.stashTreeSha ?? frontierCp?.headSha ?? callerWave.baseSha ?? run.baseSha;
        const allowInRepoOpenSpec = !run.specLocation || run.specLocation === "in_repo";
        const sameFrontierWaves = callerWave.checkpointId
          ? waves.filter(
              (w) =>
                w.isolationMode === "in_place" &&
                w.checkpointId === callerWave.checkpointId &&
                (w.status === "running" || w.status === "passed"),
            )
          : [callerWave];
        const allFrontierScoped =
          sameFrontierWaves.length > 0 &&
          sameFrontierWaves.every((w) => w.allowedScope.length > 0);
        const frontierAllowedScope = allFrontierScoped
          ? Array.from(
              new Set([
                ...sameFrontierWaves.flatMap((w) => w.allowedScope),
                ...(allowInRepoOpenSpec ? ["openspec/**"] : []),
              ]),
            )
          : undefined;
        const passedSiblings = sameFrontierWaves.filter(
          (w) => w.id !== callerWave.id && w.status === "passed" && w.allowedScope.length > 0,
        );
        // P1-R3-3 Fail-Closed: Never silently skip sibling tamper verification if an already-passed
        // in-place sibling is missing its frozen postSubmitFileHashes snapshot.
        const missingFreezeSiblings = passedSiblings.filter((w) => w.postSubmitFileHashes == null);
        const frozenSiblingScopes = passedSiblings
          .filter((w) => w.postSubmitFileHashes != null)
          .map((w) => ({
            waveKey: w.waveKey || `w${w.seq}`,
            allowedScope: w.allowedScope,
            expectedHashes: w.postSubmitFileHashes ?? {},
          }));
        let sliceDiffGuard: AntiGoodhartReport = {
          passed: true,
          scannedFiles: 0,
          violations: [],
          ranAt: now,
        };
        const otherFrontierScopes = sameFrontierWaves
          .filter((w) => w.id !== callerWave.id)
          .flatMap((w) => w.allowedScope);
        if (missingFreezeSiblings.length > 0) {
          sliceDiffGuard = {
            passed: false,
            scannedFiles: 0,
            violations: missingFreezeSiblings.map((w) => ({
              ruleId: "sibling-freeze-missing",
              severity: "error",
              file: "(workspace)",
              line: null,
              message: `Fail-Closed: already-passed in-place sibling "${w.waveKey || `w${w.seq}`}" is missing its frozen postSubmitFileHashes snapshot; cannot verify sibling immutability.`,
              excerpt: w.waveKey || `w${w.seq}`,
            })),
            ranAt: now,
          };
        } else if (callerWave.allowedScope.length > 0) {
          try {
            sliceDiffGuard = await hostClient.call(
              "scanAntiGoodhart",
              {
                cwd: run.environmentPath,
                baseSha: sliceBaseSha,
                allowedScope: callerWave.allowedScope,
                scopeFilter: callerWave.allowedScope,
                ...(frontierAllowedScope ? { frontierAllowedScope } : {}),
                ...(normalizedJustifications.length > 0
                  ? { outOfScopeJustifications: normalizedJustifications }
                  : {}),
                ...(otherFrontierScopes.length > 0
                  ? { activeSiblingScopes: otherFrontierScopes }
                  : {}),
                enforceSiblingScopeIsolation: true,
                ...(frozenSiblingScopes.length > 0 ? { frozenSiblingScopes } : {}),
                ...(frontierCp?.untrackedHashes
                  ? { ignoreUntrackedHashes: frontierCp.untrackedHashes }
                  : {}),
                config: antiGoodhartConfig,
              },
              { hostId: run.hostId, timeoutMs: 60_000 },
            );
          } catch (err) {
            sliceDiffGuard = {
              passed: false,
              scannedFiles: 0,
              violations: [
                {
                  ruleId: "diff-guard-error",
                  severity: "error",
                  file: "(workspace)",
                  line: null,
                  message: `Slice Anti-Goodhart scan failed: ${err instanceof Error ? err.message : String(err)}`,
                  excerpt: "",
                },
              ],
              ranAt: Date.now(),
            };
          }
        }

        if (!sliceDiffGuard.passed) {
          const restoreRes = await restoreInPlaceWaveFilesLocked(
            run,
            callerWave,
            "in-place slice Anti-Goodhart failure",
          );
          const restoreNote = restoreRes.ok
            ? restoreRes.skipped
              ? ""
              : " Scoped edits were surgically restored."
            : ` WARNING: scoped restore FAILED (${restoreRes.error ?? "unknown error"}); inspect shared workspace manually before retrying.`;
          const reason = `In-place slice ${waveKey} failed slice-scoped Anti-Goodhart guard (${sliceDiffGuard.violations.length} violation(s)).${restoreNote}`;
          store.upsertWave({
            ...callerWave,
            status: "failed",
            diffGuard: sliceDiffGuard,
            summary: input.summary,
            lastActivityAt: now,
            stalledAt: null,
            updatedAt: now,
          });
          store.appendEvent({
            runId: run.id,
            kind: "wave.slice_guard_failed",
            stage: "waves",
            message: reason,
            payload: {
              waveId: callerWave.id,
              waveKey,
              violationCount: sliceDiffGuard.violations.length,
              scopeRestored: restoreRes.ok,
              restoreError: restoreRes.error,
            },
          });
          const latestWaves = store.listWaves(run.id);
          const remainingRunning = latestWaves.filter((w) => w.status === "running");
          if (remainingRunning.length > 0) {
            const nextPrimary = remainingRunning[0];
            if (nextPrimary && run.activeThreadId === callerWave.threadId) {
              run = {
                ...run,
                activeThreadId: nextPrimary.threadId ?? run.activeThreadId,
                activeCandidateId: nextPrimary.activeCandidateId ?? run.activeCandidateId,
                activeProviderId: nextPrimary.activeProviderId ?? run.activeProviderId,
                activeModel: nextPrimary.activeModel ?? run.activeModel,
                updatedAt: now,
              };
              store.updateRun(run);
            }
          } else {
            run = {
              ...run,
              status: "blocked",
              activeThreadId: null,
              blockedReason: reason,
              updatedAt: now,
            };
            store.updateRun(run);
          }
          publishRunUpdate(run.id, "wave.slice_guard_failed");
          return;
        }

        // P0-R2-1 & P1-R3-3 Fail-Closed: Freeze post-submit file hashes for this passed in-place
        // slice; if Host fails to capture the snapshot, DO NOT mark the slice passed (fail closed!).
        let postSubmitFileHashes: Record<string, string> | null = null;
        if (callerWave.allowedScope.length > 0) {
          try {
            const snapped = await hostClient.call(
              "captureScopedFileHashes",
              {
                cwd: run.environmentPath,
                baseSha: sliceBaseSha,
                scopeFilter: callerWave.allowedScope,
                ...(frontierCp?.untrackedHashes
                  ? { ignoreUntrackedHashes: frontierCp.untrackedHashes }
                  : {}),
              },
              { hostId: run.hostId, timeoutMs: 20_000 },
            );
            if (!snapped || typeof snapped.fileHashes !== "object" || snapped.fileHashes === null) {
              throw new Error("Host returned invalid captureScopedFileHashes payload.");
            }
            postSubmitFileHashes = snapped.fileHashes;
          } catch (err) {
            const freezeErr = err instanceof Error ? err.message : String(err);
            const reason = `Fail-Closed: in-place slice ${waveKey} passed content guard, but capturing postSubmitFileHashes failed (${freezeErr}). Slice NOT marked passed; retry once Host is healthy.`;
            store.upsertWave({
              ...callerWave,
              status: "failed",
              diffGuard: sliceDiffGuard,
              postSubmitFileHashes: null,
              summary: input.summary,
              lastActivityAt: now,
              stalledAt: null,
              updatedAt: now,
            });
            store.appendEvent({
              runId: run.id,
              kind: "wave.post_submit_freeze_failed",
              stage: "waves",
              message: reason,
              payload: { waveId: callerWave.id, waveKey, error: freezeErr },
            });
            const latestWaves = store.listWaves(run.id);
            const remainingRunning = latestWaves.filter((w) => w.status === "running");
            if (remainingRunning.length > 0) {
              const nextPrimary = remainingRunning[0];
              if (nextPrimary && run.activeThreadId === callerWave.threadId) {
                run = {
                  ...run,
                  activeThreadId: nextPrimary.threadId ?? run.activeThreadId,
                  activeCandidateId: nextPrimary.activeCandidateId ?? run.activeCandidateId,
                  activeProviderId: nextPrimary.activeProviderId ?? run.activeProviderId,
                  activeModel: nextPrimary.activeModel ?? run.activeModel,
                  updatedAt: now,
                };
                store.updateRun(run);
              }
            } else {
              run = {
                ...run,
                status: "blocked",
                activeThreadId: null,
                blockedReason: reason,
                updatedAt: now,
              };
              store.updateRun(run);
            }
            publishRunUpdate(run.id, "wave.post_submit_freeze_failed");
            return;
          }
        }

        store.upsertWave({
          ...callerWave,
          status: "passed",
          diffGuard: sliceDiffGuard,
          postSubmitFileHashes,
          outOfScopeJustifications: normalizedJustifications,
          summary: input.summary,
          lastActivityAt: now,
          stalledAt: null,
          updatedAt: now,
        });
        const freshWaves = store.listWaves(run.id);
        const remainingRunning = freshWaves.filter((w) => w.status === "running");
        store.appendEvent({
          runId: run.id,
          kind: "wave.in_place_submitted",
          stage: "waves",
          message: `In-place slice ${waveKey} completed and passed slice content guard (${remainingRunning.length} sibling(s) remaining before Frontier Barrier).`,
          payload: {
            waveId: callerWave.id,
            waveKey,
            remainingRunning: remainingRunning.length,
          },
        });

        if (remainingRunning.length > 0) {
          const nextPrimary = remainingRunning[0];
          if (nextPrimary && run.activeThreadId === callerWave.threadId) {
            run = {
              ...run,
              activeThreadId: nextPrimary.threadId ?? run.activeThreadId,
              activeCandidateId: nextPrimary.activeCandidateId ?? run.activeCandidateId,
              activeProviderId: nextPrimary.activeProviderId ?? run.activeProviderId,
              activeModel: nextPrimary.activeModel ?? run.activeModel,
              updatedAt: now,
            };
            store.updateRun(run);
          }
          publishRunUpdate(run.id, "wave.in_place_submitted");
          return;
        }

        // All running in-place slices reached the Frontier Barrier!
        const failedInFrontier = freshWaves.filter((w) => w.status === "failed");
        if (failedInFrontier.length > 0) {
          const failedKeys = failedInFrontier.map((w) => w.waveKey || `w${w.seq}`).join(", ");
          run = {
            ...run,
            status: "blocked",
            activeThreadId: null,
            blockedReason: `In-place frontier reached barrier with failed slice(s): ${failedKeys}. Retry failed slice(s) before running Fast Gate.`,
            updatedAt: now,
          };
          store.updateRun(run);
          publishRunUpdate(run.id, "waves.blocked");
          return;
        }

        const callerIdx = freshWaves.findIndex((w) => w.id === callerWave.id);
        if (callerIdx >= 0 && callerIdx !== run.currentWaveIndex) {
          run = { ...run, currentWaveIndex: callerIdx, updatedAt: now };
          store.updateRun(run);
        }
        await applyTransitionLocked(run.id, { type: "wave_submitted" });
        return;
      }

      if (callerWave) {
        store.upsertWave({
          ...callerWave,
          outOfScopeJustifications: normalizedJustifications,
          summary: input.summary,
          lastActivityAt: Date.now(),
          stalledAt: null,
          updatedAt: Date.now(),
        });
      }
      store.appendEvent({
        runId: run.id,
        kind: "wave.submitted",
        stage: run.stage,
        message: `Agent submitted ${run.stage}: ${input.summary.slice(0, 200)}`,
      });

      if (run.stage === "waves") {
        await applyTransitionLocked(run.id, { type: "wave_submitted" });
      } else if (run.stage === "remediation") {
        // P2-N5: Defensively normalize any legacy in-flight wave still marked "running" on a
        // pre-upgrade remediation run so post-remediation gates NEVER mistake it for a fresh wave.
        const activeRemWave = waves[run.currentWaveIndex] ?? null;
        if (activeRemWave && activeRemWave.status === "running") {
          store.upsertWave({
            ...activeRemWave,
            status: "failed",
            updatedAt: Date.now(),
          });
        }
        await applyTransitionLocked(run.id, { type: "remediation_submitted" });
      } else if (run.stage === "simplify") {
        await applyTransitionLocked(run.id, { type: "simplify_completed" });
      }
    });
    return getRunDetail(input.runId);
  }

  async function finalizeReviewPanelLocked(runId: string): Promise<void> {
    let run = store.getRun(runId);
    if (run?.stage !== "review") return;
    const targetRound = run.reviewRound + 1;
    const votes = store.listReviewVotesForRound(run.id, targetRound);
    if (votes.length === 0) return;
    if (votes.some((v) => v.vote.status === "running")) return;

    // Physical read-only check: verify workspace tree hash did not mutate during review.
    // P1-4 Fail-Closed: Missing pre-review fingerprint cannot prove read-only integrity.
    let treeTampered = !run.reviewPreFingerprint;
    if (run.reviewPreFingerprint) {
      try {
        const after = await hostClient.call(
          "captureTreeFingerprint",
          { cwd: run.environmentPath },
          { hostId: run.hostId, timeoutMs: 20_000 },
        );
        if (after.combinedHash !== run.reviewPreFingerprint.combinedHash) {
          treeTampered = true;
        }
      } catch {
        treeTampered = true;
      }
    }

    const existingFindings = store.listFindings(run.id);
    const aggregated = aggregateReviewPanel({
      runId: run.id,
      reviewRound: targetRound,
      existingFindings,
      votes,
      treeTampered,
      now: Date.now(),
    });
    if (aggregated.upserts.length > 0) {
      store.upsertFindings(aggregated.upserts);
    }
    // P0-2: Revoke stale arbitration settled decisions when a previously waived finding escalates in severity.
    for (const revokedId of aggregated.revokedWaiverIds) {
      store.deleteSettledDecisionBySourceId(run.id, revokedId);
    }
    const openP0AfterPanel = store
      .listFindings(run.id)
      .filter((f) => f.status === "open" && f.severity === "P0");
    if (openP0AfterPanel.length > 0) {
      const p0Ratchet = applyE3RatchetLocked({
        runId: run.id,
        trigger: "p0_finding_detected",
        reason: `Review panel #${targetRound} raised ${openP0AfterPanel.length} open P0 finding(s) (${openP0AfterPanel.map((f) => f.id).slice(0, 3).join(", ")}).`,
      });
      // P1-3: Refresh local run immediately so split arbitration & simplify metrics never clobber E3 ratchets.
      if (p0Ratchet.run) {
        run = p0Ratchet.run;
      }
    }

    store.appendEvent({
      runId: run.id,
      kind: "review.verdict",
      stage: run.stage,
      message: `Review panel (${votes.length} slot(s)) finalized: effectivePassed=${aggregated.effectivePassed}, openBlocking=${aggregated.openBlockingCount}, gaps=${aggregated.gapErrors.length}, treeTampered=${treeTampered}.`,
      payload: {
        panelSize: votes.length,
        reviewRound: targetRound,
        effectivePassed: aggregated.effectivePassed,
        upsertsCount: aggregated.upserts.length,
        rejectedClosures: aggregated.rejectedClosures,
        openBlockingCount: aggregated.openBlockingCount,
        gapErrors: aggregated.gapErrors,
        treeTampered,
      },
    });

    const settingsForSplit = store.getSettings();
    const projectForSplit = store.getProject(run.projectKey);
    const effForSplit = resolveEffectiveEfficiency(
      settingsForSplit.efficiency,
      projectForSplit?.efficiencyOverride,
      run.optionsOverride?.efficiency,
    );
    const hasPassVote = votes.some((v) => v.payload?.verdict === "pass");
    const hasFailVote = votes.some((v) => v.payload?.verdict === "fail");
    if (
      effForSplit.reviewArbitrationMode === "split_and_dispute" &&
      votes.length > 1 &&
      aggregated.allSubmitted &&
      aggregated.gapErrors.length === 0 &&
      !treeTampered &&
      !aggregated.effectivePassed &&
      hasPassVote &&
      hasFailVote
    ) {
      const latestFindings = store.listFindings(run.id);
      const splittable = latestFindings.filter(
        (f) =>
          f.status === "open" &&
          isBlockingSeverity(f.severity) &&
          (f.disputeStatus ?? "none") === "none" &&
          (f.disputeCount ?? 0) === 0,
      );
      if (splittable.length > 0) {
        const nowSplit = Date.now();
        const splitEvidence = votes
          .map((v) => {
            const label = `Reviewer #${v.vote.slotIndex + 1} (${v.vote.providerId}/${v.vote.model}, ${v.vote.lens})`;
            const summary = (v.payload?.summary ?? v.vote.summary ?? "").trim().slice(0, 400);
            return `${label}: ${(v.payload?.verdict ?? "unknown").toUpperCase()} — ${summary || "(no summary)"}`;
          })
          .join("\n")
          .slice(0, 2000);
        store.upsertFindings(
          splittable.map((f) => ({
            ...f,
            disputeStatus: "disputed" as const,
            disputeCount: 1,
            disputeCategory: "panel_split" as const,
            disputeEvidence: splitEvidence,
            disputeRebuttal:
              "Heterogeneous blind review panel returned a split verdict (PASS vs FAIL); routed to single-round arbitration.",
            disputeByThreadId: null,
            disputedAt: nowSplit,
            updatedAt: nowSplit,
          })),
        );
        store.setRunLastParentNoticeKey(run.id, null);
        store.updateRun({
          ...run,
          reviewRound: targetRound,
          status: "waiting_approval",
          activeThreadId: null,
          blockedReason: `Split blind-review panel (PASS vs FAIL) on ${splittable.length} blocking finding(s) awaits single-round arbitration.`,
          updatedAt: nowSplit,
        });
        store.appendEvent({
          runId: run.id,
          kind: "review.split_arbitration",
          stage: "review",
          message: `Split review panel (PASS vs FAIL) routed ${splittable.length} blocking finding(s) to single-round arbitration.`,
          payload: {
            reviewRound: targetRound,
            findingIds: splittable.map((f) => f.id),
          },
        });
        publishRunUpdate(run.id, "review.split_arbitration");
        return;
      }
    }

    const diffMetrics =
      aggregated.effectivePassed && !treeTampered
        ? await computeSimplifyDiffMetrics(
            run,
            settingsForSplit,
            projectForSplit,
          )
        : null;

    await applyTransitionLocked(
      run.id,
      {
        type: "review_finished",
        passed: aggregated.effectivePassed,
        treeTampered,
        parseError:
          aggregated.gapErrors.length > 0 ? aggregated.gapErrors.join(" | ") : null,
      },
      { diffMetrics },
    );
  }

  async function submitReview(input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly verdict: StructuredReviewVerdict;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      const runningScopeJudgeWave =
        run.stage === "waves" && input.callerThreadId
          ? store.findRunningScopeJudgeWaveByThread(input.callerThreadId)
          : null;
      if (runningScopeJudgeWave && runningScopeJudgeWave.runId === run.id) {
        if (run.status !== "waiting_agent" || hasPendingFindingApproval(run.id)) {
          throw new Error(
            `Cannot submit scope judge verdict while run ${run.id} is "${run.status}".`,
          );
        }
        await finalizeScopeJudgeLocked({
          runId: run.id,
          waveId: runningScopeJudgeWave.id,
          verdict: input.verdict,
          parseError: null,
        });
        return;
      }
      assertActiveCaller(run, input.callerThreadId, ["review", "spec_review"]);
      if (run.status === "waiting_approval" || hasPendingFindingApproval(run.id)) {
        throw new Error(
          `Cannot submit review while run ${run.id} is awaiting approval or pending finding arbitration / P0 waiver confirmation.`,
        );
      }

      if (run.stage === "review") {
        const targetRound = run.reviewRound + 1;
        const roundVotes = store.listReviewVotesForRound(run.id, targetRound);
        if (roundVotes.length > 0) {
          const matchedEntry = input.callerThreadId
            ? roundVotes.find((entry) => entry.vote.threadId === input.callerThreadId)
            : roundVotes.find((entry) => entry.vote.status === "running");
          if (!matchedEntry) {
            throw new Error(
              `No matching active review vote found for thread ${input.callerThreadId ?? "unspecified"} in round #${targetRound}.`,
            );
          }
          if (matchedEntry.vote.status === "submitted") {
            return;
          }
          // P1-5 Fail-Closed: Never allow a failed (GAP) review slot to be overwritten as submitted!
          if (matchedEntry.vote.status !== "running") {
            throw new Error(
              `Review vote slot #${matchedEntry.vote.slotIndex + 1} is already "${matchedEntry.vote.status}" and cannot accept late submission.`,
            );
          }
          const now = Date.now();
          store.upsertReviewVote(
            {
              ...matchedEntry.vote,
              status: "submitted",
              verdict: input.verdict.verdict,
              summary: input.verdict.summary || null,
              findingsCount: input.verdict.findings.length,
              error: null,
              completedAt: now,
            },
            input.verdict,
          );
          const refreshed = store.listReviewVotesForRound(run.id, targetRound);
          const remainingEntries = refreshed.filter((entry) => entry.vote.status === "running");
          const remaining = remainingEntries.length;
          // P0-1 Fix: When Slot 0 (run.activeThreadId) submits while sibling reviewer(s) are still running,
          // advance run.activeThreadId to the next running vote so Slot 0 transitioning to idle can NEVER
          // trigger a false Fail-Closed error on the active review round.
          if (remaining > 0 && run.activeThreadId === input.callerThreadId) {
            const nextRunning = remainingEntries[0]?.vote;
            if (nextRunning) {
              store.updateRun({
                ...run,
                activeThreadId: nextRunning.threadId,
                activeCandidateId: nextRunning.candidateId,
                activeProviderId: nextRunning.providerId,
                activeModel: nextRunning.model,
                updatedAt: now,
              });
            }
          }
          store.appendEvent({
            runId: run.id,
            kind: "review.vote_received",
            stage: "review",
            message: `Reviewer #${matchedEntry.vote.slotIndex + 1} (${matchedEntry.vote.providerId}/${matchedEntry.vote.model}, ${matchedEntry.vote.lens}) submitted verdict=${input.verdict.verdict} (${input.verdict.findings.length} finding(s), ${remaining} remaining).`,
            payload: {
              voteId: matchedEntry.vote.id,
              slotIndex: matchedEntry.vote.slotIndex,
              verdict: input.verdict.verdict,
              remaining,
            },
          });
          publishRunUpdate(run.id, "review.vote_received");
          if (remaining === 0) {
            await finalizeReviewPanelLocked(run.id);
          }
          return;
        }
      }

      // Single-reviewer path (spec_review, or direct review without panel vote rows)
      // P1-4 Fail-Closed: Missing pre-review fingerprint cannot prove read-only integrity.
      let treeTampered = !run.reviewPreFingerprint;
      if (run.reviewPreFingerprint) {
        try {
          const after = await hostClient.call(
            "captureTreeFingerprint",
            { cwd: run.environmentPath },
            { hostId: run.hostId, timeoutMs: 20_000 },
          );
          if (after.combinedHash !== run.reviewPreFingerprint.combinedHash) {
            treeTampered = true;
          }
        } catch {
          treeTampered = true;
        }
      }

      const existingFindings = store.listFindings(run.id);
      const applied = applyReviewVerdict({
        runId: run.id,
        reviewRound: run.reviewRound + 1,
        existing: existingFindings,
        verdict: input.verdict,
        now: Date.now(),
      });
      if (applied.upserts.length > 0) {
        store.upsertFindings(applied.upserts);
      }
      for (const revokedId of applied.revokedWaiverIds) {
        store.deleteSettledDecisionBySourceId(run.id, revokedId);
      }
      let latestReviewRun: RunRecord = run;
      if (run.stage === "review") {
        const openP0Single = store
          .listFindings(run.id)
          .filter((f) => f.status === "open" && f.severity === "P0");
        if (openP0Single.length > 0) {
          const singleP0Ratchet = applyE3RatchetLocked({
            runId: run.id,
            trigger: "p0_finding_detected",
            reason: `Review #${run.reviewRound + 1} raised ${openP0Single.length} open P0 finding(s) (${openP0Single.map((f) => f.id).slice(0, 3).join(", ")}).`,
          });
          if (singleP0Ratchet.run) {
            latestReviewRun = singleP0Ratchet.run;
          }
        }
      }

      store.appendEvent({
        runId: run.id,
        kind: "review.verdict",
        stage: run.stage,
        message: `Review verdict=${input.verdict.verdict} (effectivePassed=${applied.effectivePassed}, openBlocking=${applied.openBlockingCount}, treeTampered=${treeTampered}).`,
        payload: {
          verdict: input.verdict.verdict,
          upsertsCount: applied.upserts.length,
          rejectedClosures: applied.rejectedClosures,
          openBlockingCount: applied.openBlockingCount,
          treeTampered,
        },
      });

      if (run.stage === "spec_review") {
        if (treeTampered) {
          await applyTransitionLocked(run.id, {
            type: "spec_review_failed",
            reason: "Workspace mutated during read-only spec_review.",
          });
        } else if (applied.effectivePassed) {
          await applyTransitionLocked(run.id, { type: "spec_review_passed" });
        } else {
          await applyTransitionLocked(run.id, {
            type: "spec_review_failed",
            reason:
              input.verdict.summary ||
              `${applied.openBlockingCount} blocking spec finding(s) require resolution.`,
          });
        }
      } else {
        const diffMetrics =
          applied.effectivePassed && !treeTampered
            ? await computeSimplifyDiffMetrics(
                latestReviewRun,
                store.getSettings(),
                store.getProject(latestReviewRun.projectKey),
              )
            : null;
        await applyTransitionLocked(
          run.id,
          {
            type: "review_finished",
            passed: applied.effectivePassed,
            treeTampered,
          },
          { diffMetrics },
        );
      }
    });
    return getRunDetail(input.runId);
  }

  async function proposeAmendment(input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly targetFile: string;
    readonly reason: string;
    readonly proposedChange: string;
    readonly impact?: string;
    readonly scopeAdditions?: readonly string[];
    readonly targetWaveKey?: string;
  }): Promise<AmendmentRecord> {
    let created!: AmendmentRecord;
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.stage === "completed" || run.status === "completed") {
        throw new Error(`Cannot propose spec amendment on completed run ${run.id}.`);
      }
      assertActiveCaller(run, input.callerThreadId, [
        "waves",
        "remediation",
        "simplify",
        "preflight",
        "spec_review",
      ]);
      const waves = store.listWaves(run.id);
      // P1-1: Only bind amendment to a wave when actually in `waves` stage with a running wave;
      // during `remediation` / `simplify` / `preflight` / `spec_review`, keep waveId=null so
      // deciding the amendment wakes the true active stage thread instead of an old passed worker.
      const callerWave =
        run.stage === "waves" && input.callerThreadId
          ? store.findRunningWaveByThread(input.callerThreadId)
          : null;
      const cleanScopeAdditions = Array.from(
        new Set(
          (input.scopeAdditions ?? [])
            .map((p) => p.trim().replace(/\\/g, "/").replace(/^\.\//, ""))
            .filter(Boolean),
        ),
      );
      const targetWaveKey =
        input.targetWaveKey?.trim() || callerWave?.waveKey || null;
      const now = Date.now();
      created = {
        id: `amd_${randomUUID().slice(0, 8)}`,
        runId: run.id,
        waveId: callerWave?.id ?? null,
        targetFile: input.targetFile,
        reason: input.reason,
        proposedChange: input.proposedChange,
        impact: input.impact ?? "",
        scopeAdditions: cleanScopeAdditions,
        targetWaveKey,
        status: "pending",
        decisionNote: null,
        createdAt: now,
        decidedAt: null,
      };
      store.insertAmendment(created);
      store.updateRun({
        ...run,
        status: "waiting_approval",
        blockedReason: `Pending spec amendment ${created.id} for ${created.targetFile} awaits approval.`,
        updatedAt: now,
      });
      // P1-2: In parallel wave frontiers, cleanly stop other concurrently running sibling threads
      // while waiting for operator approval so siblings never finish & get rejected/stranded idle.
      if (run.stage === "waves") {
        const otherRunningSiblings = waves.filter(
          (w) => w.status === "running" && w.id !== callerWave?.id && w.threadId,
        );
        for (const sibling of otherRunningSiblings) {
          if (sibling.threadId) {
            await bb.sdk.threads.stop({ threadId: sibling.threadId }).catch(() => {});
          }
        }
      }
      store.appendEvent({
        runId: run.id,
        kind: "amendment.proposed",
        stage: run.stage,
        message: `Proposed spec amendment ${created.id} on ${created.targetFile}${cleanScopeAdditions.length ? ` (+scope: ${cleanScopeAdditions.join(", ")})` : ""}: ${created.reason}`,
        payload: {
          amendmentId: created.id,
          targetFile: created.targetFile,
          targetWaveKey,
          scopeAdditions: cleanScopeAdditions,
        },
      });
      publishRunUpdate(run.id, "amendment.proposed");
    });
    return created;
  }

  async function wakeActiveThreadOrDriveLocked(
    run: RunRecord,
    resumeMessage: string,
    now: number,
    preferredThreadId?: string | null,
    options?: { readonly deferDrive?: boolean },
  ): Promise<"still_waiting" | "woke" | "needs_dispatch"> {
    const stillPendingAmendments = store
      .listAmendments(run.id)
      .some((a) => a.status === "pending");
    const stillPendingClarifications = store
      .listClarifications(run.id)
      .some((c) => c.status === "pending");
    const stillPendingFindingArbitrations = store
      .listFindings(run.id)
      .some(
        (f) =>
          f.status === "open" &&
          (f.disputeStatus === "disputed" || f.disputeStatus === "pending_p0_waiver"),
      );
    const waitingOnPlanDraft = run.stage === "plan" && run.planStatus === "draft";
    if (
      stillPendingAmendments ||
      stillPendingClarifications ||
      stillPendingFindingArbitrations ||
      waitingOnPlanDraft ||
      run.status !== "waiting_approval"
    ) {
      return "still_waiting";
    }

    const targetThreadId = preferredThreadId?.trim() || run.activeThreadId;
    let wokeActiveThread = false;
    if (targetThreadId) {
      try {
        const thread = await bb.sdk.threads.get({ threadId: targetThreadId });
        if (thread.status === "idle") {
          await bb.sdk.threads.send({
            threadId: targetThreadId,
            mode: "auto",
            input: [{ type: "text", text: resumeMessage, mentions: [] }],
          });
          wokeActiveThread = true;
        } else if (thread.status === "active") {
          await bb.sdk.threads.send({
            threadId: targetThreadId,
            mode: "queue-if-active",
            input: [{ type: "text", text: resumeMessage, mentions: [] }],
          });
          wokeActiveThread = true;
        }
      } catch {
        wokeActiveThread = false;
      }
    }

    if (wokeActiveThread && targetThreadId) {
      store.updateRun({
        ...run,
        status: "waiting_agent",
        activeThreadId: targetThreadId,
        blockedReason: null,
        updatedAt: now,
      });
      return "woke";
    }

    if (options?.deferDrive) {
      return "needs_dispatch";
    }

    store.updateRun({
      ...run,
      status: "running",
      activeThreadId: null,
      blockedReason: null,
      updatedAt: now,
    });
    await driveRunLocked(run.id, { forceDispatch: true });
    return "needs_dispatch";
  }

  function hasPendingFindingApproval(runId: string): boolean {
    return store
      .listFindings(runId)
      .some(
        (f) =>
          f.status === "open" &&
          (f.disputeStatus === "disputed" || f.disputeStatus === "pending_p0_waiver"),
      );
  }

  function recordWaiverSettledDecision(params: {
    readonly runId: string;
    readonly finding: FindingRecord;
    readonly reason: string;
    readonly callerSource: "human_ui" | "agent_tool" | "cli";
    readonly now: number;
  }): void {
    const existing = store.listSettledDecisions(params.runId);
    if (existing.some((d) => d.sourceId === params.finding.id)) {
      return;
    }
    const loc = params.finding.file
      ? `${params.finding.file}${params.finding.line ? `:${params.finding.line}` : ""}`
      : params.finding.dimension;
    store.insertSettledDecision({
      id: `dec_${randomUUID().slice(0, 8)}`,
      runId: params.runId,
      topic: `Waived ${params.finding.severity} finding (${loc}): ${params.finding.title.slice(0, 120)}`,
      decision:
        "Waived — do not re-raise this settled design trade-off or false positive unless a new independent defect is introduced.",
      rationale: params.reason,
      source: "arbitration",
      sourceId: params.finding.id,
      decisionClass: params.callerSource === "human_ui" ? "user-directed" : "user-approved",
      createdAt: params.now,
    });
  }

  function computeWaitingApprovalBlockedReason(params: {
    readonly pendingP0: readonly FindingRecord[];
    readonly pendingDisputes: readonly FindingRecord[];
    readonly pendingClarificationsCount: number;
    readonly pendingAmendmentsCount: number;
    readonly waitingOnPlanDraft: boolean;
  }): string | null {
    if (params.pendingP0.length > 0) {
      const p0Policy = store.getSettings().p0WaiverPolicy ?? "human_ui_only";
      const ids = params.pendingP0.map((f) => f.id).join(", ");
      return `P0 waiver guardrail (${p0Policy}): ${params.pendingP0.length} finding(s) (${ids}) require human confirmation before waiving.`;
    }
    if (params.pendingDisputes.length > 0) {
      const ids = params.pendingDisputes.map((f) => f.id).join(", ");
      return `Single-round arbitration awaiting decision on ${params.pendingDisputes.length} blocking finding(s) (${ids}).`;
    }
    if (params.pendingClarificationsCount > 0) {
      return `${params.pendingClarificationsCount} requirement clarification(s) awaiting operator answer.`;
    }
    if (params.pendingAmendmentsCount > 0) {
      return `${params.pendingAmendmentsCount} spec amendment(s) awaiting operator approval.`;
    }
    if (params.waitingOnPlanDraft) {
      return "Wave DAG draft plan awaiting operator approval.";
    }
    return null;
  }

  async function maybeAdvanceAfterFindingArbitrationLocked(
    runId: string,
    now: number,
    resumeMessage: string,
  ): Promise<void> {
    const run = store.getRun(runId);
    if (run?.status !== "waiting_approval") return;

    const allFindings = store.listFindings(runId);
    const pendingP0 = allFindings.filter(
      (f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver",
    );
    const pendingDisputes = allFindings.filter(
      (f) => f.status === "open" && f.disputeStatus === "disputed",
    );
    const pendingAmendments = store
      .listAmendments(runId)
      .filter((a) => a.status === "pending");
    const pendingClarifications = store
      .listClarifications(runId)
      .filter((c) => c.status === "pending");
    const waitingOnPlanDraft = run.stage === "plan" && run.planStatus === "draft";

    if (
      pendingP0.length > 0 ||
      pendingDisputes.length > 0 ||
      pendingAmendments.length > 0 ||
      pendingClarifications.length > 0 ||
      waitingOnPlanDraft ||
      hasPendingParentOversight(run)
    ) {
      // P1-5: Refresh run.blockedReason so partially resolved pending gates never show stale IDs/counts.
      const nextReason = computeWaitingApprovalBlockedReason({
        pendingP0,
        pendingDisputes,
        pendingClarificationsCount: pendingClarifications.length,
        pendingAmendmentsCount: pendingAmendments.length,
        waitingOnPlanDraft,
      });
      if (nextReason && nextReason !== run.blockedReason) {
        store.setRunLastParentNoticeKey(run.id, null);
        store.updateRun({
          ...run,
          blockedReason: nextReason,
          updatedAt: now,
        });
      }
      return;
    }

    const openBlocking = listBlockingFindings(allFindings);
    const settings = store.getSettings();
    const project = store.getProject(run.projectKey);

    if (run.stage === "review") {
      store.setRunLastParentNoticeKey(run.id, null);
      if (openBlocking.length === 0) {
        // P1-4 Fail-Closed: Missing pre-review tree fingerprint cannot prove read-only integrity.
        let treeTampered = !run.reviewPreFingerprint;
        if (run.reviewPreFingerprint) {
          try {
            const after = await hostClient.call(
              "captureTreeFingerprint",
              { cwd: run.environmentPath },
              { hostId: run.hostId, timeoutMs: 20_000 },
            );
            if (after.combinedHash !== run.reviewPreFingerprint.combinedHash) {
              treeTampered = true;
            }
          } catch {
            treeTampered = true;
          }
        }
        const diffMetrics = !treeTampered
          ? await computeSimplifyDiffMetrics(run, settings, project)
          : null;
        await applyTransitionLocked(
          run.id,
          {
            type: "review_finished",
            passed: !treeTampered,
            treeTampered,
            alreadyCountedRound: true,
          },
          { diffMetrics },
        );
      } else {
        await applyTransitionLocked(run.id, {
          type: "review_finished",
          passed: false,
          treeTampered: false,
          alreadyCountedRound: true,
        });
      }
      return;
    }

    if (run.stage === "remediation") {
      const waves = store.listWaves(run.id);
      const hasGateOrGuardFailure =
        Boolean(run.milestoneGate && (!run.milestoneGate.passed || run.milestoneGate.treeTampered)) ||
        Boolean(run.holdoutGate && (!run.holdoutGate.passed || run.holdoutGate.treeTampered)) ||
        waves.some(
          (w) =>
            Boolean(w.fastGate && (!w.fastGate.passed || w.fastGate.treeTampered)) ||
            Boolean(w.diffGuard && !w.diffGuard.passed),
        );
      if (openBlocking.length === 0 && !hasGateOrGuardFailure && run.reviewPreFingerprint) {
        let treeUnchanged = false;
        try {
          const after = await hostClient.call(
            "captureTreeFingerprint",
            { cwd: run.environmentPath },
            { hostId: run.hostId, timeoutMs: 20_000 },
          );
          treeUnchanged = after.combinedHash === run.reviewPreFingerprint.combinedHash;
        } catch {
          treeUnchanged = false;
        }
        if (treeUnchanged) {
          store.setRunLastParentNoticeKey(run.id, null);
          const diffMetrics = await computeSimplifyDiffMetrics(run, settings, project);
          await applyTransitionLocked(
            run.id,
            {
              type: "review_finished",
              passed: true,
              treeTampered: false,
              alreadyCountedRound: true,
              fromArbitratedRemediation: true,
            },
            { diffMetrics },
          );
          return;
        }
      }
    }

    store.setRunLastParentNoticeKey(run.id, null);
    await wakeActiveThreadOrDriveLocked(run, resumeMessage, now, run.activeThreadId);
  }

  async function disputeFinding(input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly findingId: string;
    readonly category: Exclude<FindingDisputeCategory, "panel_split">;
    readonly evidence: string;
    readonly rebuttal: string;
  }): Promise<FindingRecord> {
    let updated!: FindingRecord;
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot dispute finding on completed run: ${run.id}`);
      }
      assertActiveCaller(run, input.callerThreadId, ["remediation"]);

      const settings = store.getSettings();
      const project = store.getProject(run.projectKey);
      const eff = resolveEffectiveEfficiency(
        settings.efficiency,
        project?.efficiencyOverride,
        run.optionsOverride?.efficiency,
      );
      if (eff.reviewArbitrationMode === "off") {
        throw new Error(
          `Review arbitration is disabled for run ${run.id} (reviewArbitrationMode=off). Implement the fix directly or propose a spec amendment.`,
        );
      }

      const findings = store.listFindings(run.id);
      const found = findings.find((f) => f.id === input.findingId.trim());
      if (!found) {
        throw new Error(`Finding not found: ${input.findingId}`);
      }
      if (found.status !== "open") {
        throw new Error(
          `Finding ${found.id} is already "${found.status}" and cannot be disputed.`,
        );
      }
      if (!isBlockingSeverity(found.severity)) {
        throw new Error(
          `Only blocking P0/P1 findings can be disputed (${found.id} is ${found.severity}).`,
        );
      }
      if (
        (found.disputeCount ?? 0) >= 1 ||
        found.disputeStatus === "disputed" ||
        found.disputeStatus === "upheld" ||
        found.disputeStatus === "pending_p0_waiver"
      ) {
        throw new Error(
          `Finding ${found.id} has already been disputed or arbitrated (max 1 dispute per finding). Implement the required fix directly.`,
        );
      }

      const cleanEvidence = input.evidence.trim();
      const cleanRebuttal = input.rebuttal.trim();
      if (cleanEvidence.length < 12) {
        throw new Error(
          "spec_harness_dispute_finding requires substantive `evidence` (>= 12 chars citing file:line, test output, or Settled Decision).",
        );
      }
      if (cleanRebuttal.length < 8) {
        throw new Error(
          "spec_harness_dispute_finding requires a concrete `rebuttal` (>= 8 chars).",
        );
      }

      const now = Date.now();
      updated = {
        ...found,
        disputeStatus: "disputed",
        disputeCount: (found.disputeCount ?? 0) + 1,
        disputeCategory: input.category,
        disputeEvidence: cleanEvidence,
        disputeRebuttal: cleanRebuttal,
        disputeByThreadId: input.callerThreadId ?? run.activeThreadId ?? null,
        disputedAt: now,
        updatedAt: now,
      };
      store.upsertFindings([updated]);
      store.setRunLastParentNoticeKey(run.id, null);
      store.updateRun({
        ...run,
        status: "waiting_approval",
        blockedReason: `Single-round arbitration requested for ${found.severity} finding ${found.id} (${input.category}).`,
        updatedAt: now,
      });
      store.appendEvent({
        runId: run.id,
        kind: "finding.disputed",
        stage: run.stage,
        message: `Remediation disputed ${found.severity} finding ${found.id} (${input.category}): ${cleanRebuttal.slice(0, 180)}`,
        payload: {
          findingId: found.id,
          severity: found.severity,
          category: input.category,
        },
      });
      publishRunUpdate(run.id, "finding.disputed");
    });
    return updated;
  }

  async function upholdFindingLocked(input: {
    readonly runId: string;
    readonly findingId: string;
    readonly guidance?: string;
    readonly callerSource?: "human_ui" | "agent_tool" | "cli";
  }): Promise<void> {
    const run = store.getRun(input.runId);
    if (!run) throw new Error(`Run not found: ${input.runId}`);
    if (run.status === "completed" || run.stage === "completed") {
      throw new Error(`Cannot uphold finding on completed run: ${input.runId}`);
    }
    const findings = store.listFindings(input.runId);
    const found = findings.find((f) => f.id === input.findingId.trim());
    if (!found) throw new Error(`Finding not found: ${input.findingId}`);
    if (found.status !== "open") {
      throw new Error(`Finding ${found.id} is already "${found.status}" and cannot be upheld.`);
    }
    const now = Date.now();
    const note =
      input.guidance?.trim() || "Arbitration upheld reviewer finding; fix required.";
    const updated: FindingRecord = {
      ...found,
      disputeStatus: "upheld",
      disputeCount: Math.max(1, found.disputeCount ?? 0),
      arbitrationNote: note,
      pendingWaiverReason: null,
      pendingWaiverByThreadId: null,
      pendingWaiverAt: null,
      updatedAt: now,
    };
    store.upsertFindings([updated]);
    store.appendEvent({
      runId: input.runId,
      kind: "finding.upheld",
      stage: run.stage,
      message: `Arbitration upheld ${found.severity} finding ${found.id}: ${note}`,
      payload: {
        findingId: found.id,
        severity: found.severity,
        callerSource: input.callerSource ?? "agent_tool",
      },
    });
    const resumeText = `[Spec Harness — Arbitration Ruling: UPHELD]\nFinding ${found.id} (${found.severity} · ${found.title}) was UPHELD.\nGuidance: ${note}\nDispute is closed (no further dispute allowed on this finding). Implement the required fix, verify locally, and call \`spec_harness_submit_wave\`.`;
    await maybeAdvanceAfterFindingArbitrationLocked(run.id, now, resumeText);
    publishRunUpdate(input.runId, "finding.upheld");
  }

  async function upholdFinding(input: {
    readonly runId: string;
    readonly findingId: string;
    readonly guidance?: string;
    readonly callerSource?: "human_ui" | "agent_tool" | "cli";
  }): Promise<RunDetail> {
    await withRunLock(input.runId, () => upholdFindingLocked(input));
    return getRunDetail(input.runId);
  }

  async function waiveFindingLocked(input: {
    readonly runId: string;
    readonly findingId: string;
    readonly reason: string;
    readonly callerSource?: "human_ui" | "agent_tool" | "cli";
    readonly callerThreadId?: string | null;
    readonly humanConfirmed?: boolean;
  }): Promise<void> {
    const run = store.getRun(input.runId);
    if (!run) throw new Error(`Run not found: ${input.runId}`);
    if (run.status === "completed" || run.stage === "completed") {
      throw new Error(`Cannot waive finding on completed run: ${input.runId}`);
    }
    const findings = store.listFindings(input.runId);
    const found = findings.find((f) => f.id === input.findingId.trim());
    if (!found) throw new Error(`Finding not found: ${input.findingId}`);
    if (found.status !== "open") {
      throw new Error(`Finding ${found.id} is already "${found.status}" and cannot be waived.`);
    }
    const cleanReason = input.reason.trim();
    if (!cleanReason) throw new Error("waiveFinding requires non-empty `reason`.");

    const callerSource = input.callerSource ?? "agent_tool";
    const isP0 = found.severity === "P0" || found.maxSeverity === "P0";
    // P1-1 Fail-Closed: Never infer direct human identity from a missing BB_THREAD_ID in CLI
    // (an AI shell can unset BB_THREAD_ID). Only BB App UI RPC counts as direct human confirmation.
    const isDirectHuman = callerSource === "human_ui";
    const settings = store.getSettings();
    const p0Policy = settings.p0WaiverPolicy ?? "human_ui_only";
    const now = Date.now();

    if (isP0 && !isDirectHuman) {
      const allowExplicitChat =
        p0Policy === "ui_or_explicit_chat" && input.humanConfirmed === true;
      if (!allowExplicitChat) {
        const pendingUpdated: FindingRecord = {
          ...found,
          disputeStatus: "pending_p0_waiver",
          pendingWaiverReason: cleanReason,
          pendingWaiverByThreadId: input.callerThreadId ?? null,
          pendingWaiverAt: now,
          updatedAt: now,
        };
        store.upsertFindings([pendingUpdated]);
        const allPendingP0 = store
          .listFindings(input.runId)
          .filter((f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver");
        store.setRunLastParentNoticeKey(run.id, null);
        store.updateRun({
          ...run,
          status: "waiting_approval",
          blockedReason:
            computeWaitingApprovalBlockedReason({
              pendingP0: allPendingP0,
              pendingDisputes: [],
              pendingClarificationsCount: 0,
              pendingAmendmentsCount: 0,
              waitingOnPlanDraft: false,
            }) ??
            `P0 waiver guardrail (${p0Policy}): finding ${found.id} requires human confirmation before waiving.`,
          updatedAt: now,
        });
        store.appendEvent({
          runId: input.runId,
          kind: "finding.p0_waiver_requested",
          stage: run.stage,
          message: `P0 waiver requested for ${found.id} (awaiting human confirmation under ${p0Policy}): ${cleanReason}`,
          payload: {
            findingId: found.id,
            p0Policy,
            callerThreadId: input.callerThreadId ?? null,
          },
        });
        publishRunUpdate(input.runId, "finding.p0_waiver_requested");
        return;
      }
    }

    const updated: FindingRecord = {
      ...found,
      status: "waived",
      disputeStatus: "none",
      arbitrationNote: cleanReason,
      closureProof: `Waived (${callerSource}): ${cleanReason}`,
      pendingWaiverReason: null,
      pendingWaiverByThreadId: null,
      pendingWaiverAt: null,
      updatedAt: now,
    };
    store.upsertFindings([updated]);
    recordWaiverSettledDecision({
      runId: input.runId,
      finding: updated,
      reason: cleanReason,
      callerSource,
      now,
    });
    store.appendEvent({
      runId: input.runId,
      kind: "finding.waived",
      stage: run.stage,
      message: `Waived ${found.severity} finding ${found.id} (${callerSource}): ${cleanReason}`,
      payload: {
        findingId: found.id,
        severity: found.severity,
        callerSource,
      },
    });
    const resumeText = `[Spec Harness — Arbitration Ruling: WAIVED]\nFinding ${found.id} (${found.severity} · ${found.title}) has been WAIVED and recorded in Settled Decisions.\nRationale: ${cleanReason}\nProceed with any remaining open fixes and call \`spec_harness_submit_wave\` when ready.`;
    await maybeAdvanceAfterFindingArbitrationLocked(run.id, now, resumeText);
    publishRunUpdate(input.runId, "finding.waived");
  }

  async function waiveFinding(input: {
    readonly runId: string;
    readonly findingId: string;
    readonly reason: string;
    readonly callerSource?: "human_ui" | "agent_tool" | "cli";
    readonly callerThreadId?: string | null;
    readonly humanConfirmed?: boolean;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, () => waiveFindingLocked(input));
    return getRunDetail(input.runId);
  }

  async function approveP0Waiver(input: {
    readonly runId: string;
    readonly findingId: string;
    readonly note?: string;
    readonly callerSource?: "human_ui" | "agent_tool" | "cli";
    readonly callerThreadId?: string | null;
    readonly humanConfirmed?: boolean;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot approve P0 waiver on completed run: ${input.runId}`);
      }
      const found = store.listFindings(input.runId).find((f) => f.id === input.findingId.trim());
      if (!found) throw new Error(`Finding not found: ${input.findingId}`);
      if (found.status !== "open") {
        throw new Error(
          `Finding ${found.id} is already "${found.status}" and cannot approve P0 waiver.`,
        );
      }
      const isP0 = found.severity === "P0" || found.maxSeverity === "P0";
      if (!isP0) {
        throw new Error(
          `Finding ${found.id} has severity ${found.severity} and does not require P0 waiver approval.`,
        );
      }
      if (found.disputeStatus !== "pending_p0_waiver") {
        throw new Error(
          `Finding ${found.id} is not awaiting P0 waiver confirmation (disputeStatus=${found.disputeStatus}).`,
        );
      }
      const callerSource = input.callerSource ?? "agent_tool";
      // P1-1 Fail-Closed: Never infer direct human identity from missing BB_THREAD_ID in CLI.
      const isDirectHuman = callerSource === "human_ui";
      const p0Policy = store.getSettings().p0WaiverPolicy ?? "human_ui_only";
      if (!isDirectHuman) {
        if (p0Policy === "human_ui_only") {
          throw new Error(
            "Unauthorized caller: P0 waiver approval requires direct human confirmation in Spec Harness Workbench or Thread Sidebar (p0WaiverPolicy=human_ui_only). CLI and agent tool calls cannot approve P0 waivers under human_ui_only.",
          );
        }
        if (input.humanConfirmed !== true) {
          throw new Error(
            "P0 waiver approval in chat requires explicit `humanConfirmed: true` after the user explicitly approves waiving this P0 finding.",
          );
        }
      }
      const baseReason = found.pendingWaiverReason?.trim() || "Approved by human operator.";
      const combinedReason = input.note?.trim()
        ? `${baseReason} [Confirmation note: ${input.note.trim()}]`
        : baseReason;
      await waiveFindingLocked({
        runId: input.runId,
        findingId: found.id,
        reason: combinedReason,
        callerSource,
        callerThreadId: input.callerThreadId,
        humanConfirmed: true,
      });
    });
    return getRunDetail(input.runId);
  }

  async function rejectP0Waiver(input: {
    readonly runId: string;
    readonly findingId: string;
    readonly guidance?: string;
    readonly callerSource?: "human_ui" | "agent_tool" | "cli";
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot reject P0 waiver on completed run: ${input.runId}`);
      }
      const found = store.listFindings(input.runId).find((f) => f.id === input.findingId.trim());
      if (!found) throw new Error(`Finding not found: ${input.findingId}`);
      if (found.status !== "open") {
        throw new Error(
          `Finding ${found.id} is already "${found.status}" and cannot reject P0 waiver.`,
        );
      }
      if (found.disputeStatus !== "pending_p0_waiver") {
        throw new Error(
          `Finding ${found.id} is not awaiting P0 waiver confirmation (disputeStatus=${found.disputeStatus}).`,
        );
      }
      const note = input.guidance?.trim()
        ? `P0 waiver rejected by operator: ${input.guidance.trim()}`
        : "P0 waiver rejected by operator; fix is mandatory.";
      await upholdFindingLocked({
        runId: input.runId,
        findingId: found.id,
        guidance: note,
        callerSource: input.callerSource,
      });
    });
    return getRunDetail(input.runId);
  }

  async function decideAmendment(input: {
    readonly runId: string;
    readonly amendmentId: string;
    readonly status: "approved" | "rejected";
    readonly note?: string;
    readonly applyScopeAdditions?: readonly string[];
    readonly targetWaveKey?: string;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot decide amendment on completed run: ${input.runId}`);
      }
      const now = Date.now();
      const targetAmendment =
        store.listAmendments(run.id).find((a) => a.id === input.amendmentId) ?? null;
      if (targetAmendment?.status !== "pending") {
        throw new Error(
          `Pending spec amendment "${input.amendmentId}" not found for run ${run.id}.`,
        );
      }

      // P0-3 Root Fix: Validate and compute atomic wave allowedScope expansion BEFORE marking
      // the amendment approved so invalid/conflicting scope paths fail closed without losing pending state.
      const waves = store.listWaves(run.id);
      let expandedWave: WaveRecord | null = null;
      let addedScopePaths: string[] = [];
      if (input.status === "approved") {
        // P1-3: Merge & deduplicate the amendment's own proposed scopeAdditions with any
        // extra operator-supplied applyScopeAdditions instead of silently overwriting.
        const requestedPaths = Array.from(
          new Set([
            ...(targetAmendment.scopeAdditions ?? []),
            ...(input.applyScopeAdditions ?? []),
          ]),
        );
        if (requestedPaths.length > 0) {
          // P1-4 Fail-Closed: Never silently fall back to another wave when an explicit
          // targetWaveKey was specified and does not match any wave in this run.
          const operatorKey = input.targetWaveKey?.trim() || null;
          const amendmentKey = targetAmendment.targetWaveKey?.trim() || null;
          const explicitKey = operatorKey ?? amendmentKey;
          let resolvedWave: WaveRecord | null = null;
          if (explicitKey) {
            resolvedWave =
              waves.find((w) => w.waveKey === explicitKey || w.id === explicitKey) ?? null;
            if (!resolvedWave) {
              throw new Error(
                `Cannot apply scopeAdditions: explicit target wave "${explicitKey}" not found in run ${run.id}.`,
              );
            }
          } else {
            resolvedWave =
              (targetAmendment.waveId
                ? waves.find((w) => w.id === targetAmendment.waveId)
                : null) ??
              waves[run.currentWaveIndex] ??
              waves[0] ??
              null;
          }
          if (!resolvedWave) {
            throw new Error(
              `Cannot apply scopeAdditions: target wave "${targetAmendment.waveId ?? "active"}" not found in run ${run.id}.`,
            );
          }
          const settings = store.getSettings();
          const project = store.getProject(run.projectKey);
          const validatedPaths = sanitizeAndValidateScopeAdditions({
            run,
            project,
            settings,
            waves,
            targetWave: resolvedWave,
            rawPaths: requestedPaths,
          });
          if (validatedPaths.length > 0) {
            const existingSet = new Set(resolvedWave.allowedScope);
            addedScopePaths = validatedPaths.filter((p) => !existingSet.has(p));
            expandedWave = {
              ...resolvedWave,
              allowedScope: Array.from(new Set([...resolvedWave.allowedScope, ...validatedPaths])),
              updatedAt: now,
            };
          }
        }
      }

      const updatedCount = store.updateAmendmentDecision({
        runId: run.id,
        id: input.amendmentId,
        status: input.status,
        decisionNote: input.note?.trim() || null,
        decidedAt: now,
      });
      if (updatedCount === 0) {
        throw new Error(
          `Pending spec amendment "${input.amendmentId}" not found for run ${run.id}.`,
        );
      }

      if (expandedWave) {
        store.upsertWave(expandedWave);
        store.appendEvent({
          runId: run.id,
          kind: "wave.scope_expanded",
          stage: run.stage,
          message: `Atomically expanded wave "${expandedWave.waveKey || `w${expandedWave.seq}`}" allowedScope via approved amendment ${input.amendmentId}: +[${(addedScopePaths.length > 0 ? addedScopePaths : expandedWave.allowedScope).join(", ")}].`,
          payload: {
            amendmentId: input.amendmentId,
            waveId: expandedWave.id,
            waveKey: expandedWave.waveKey,
            addedPaths: addedScopePaths,
            allowedScope: expandedWave.allowedScope,
          },
        });
      }

      if (input.status === "approved") {
        store.insertSettledDecision({
          id: `dec_${randomUUID().slice(0, 8)}`,
          runId: run.id,
          topic: `Spec Amendment (${targetAmendment.targetFile})`,
          decision:
            expandedWave && addedScopePaths.length > 0
              ? `${targetAmendment.proposedChange} [Expanded ${expandedWave.waveKey} allowedScope: +${addedScopePaths.join(", ")}]`
              : targetAmendment.proposedChange,
          rationale: input.note?.trim() || targetAmendment.reason,
          source: "amendment",
          sourceId: targetAmendment.id,
          decisionClass: "user-approved",
          createdAt: now,
        });
      }
      store.appendEvent({
        runId: run.id,
        kind: `amendment.${input.status}`,
        stage: run.stage,
        message: `Spec amendment ${input.amendmentId} ${input.status}${input.note ? `: ${input.note}` : ""}${expandedWave ? ` (wave ${expandedWave.waveKey} allowedScope updated)` : ""}.`,
      });
      const scopeNotice = expandedWave
        ? `\nUpdated Allowed Scope for wave \`${expandedWave.waveKey || `w${expandedWave.seq}`}\` (enforced by Host Diff Guard): ${expandedWave.allowedScope.join(", ")}`
        : "";
      const decisionText = `[Spec Harness — Amendment Decision]\nAmendment ${input.amendmentId} was ${input.status.toUpperCase()}${input.note?.trim() ? ` (note: ${input.note.trim()})` : ""}.${scopeNotice}\nProceed with the current stage (${run.stage}) accordingly and submit via the stage tool when finished.`;
      // P1-1 & P1-R2-5: Only pass proposingWaveThread when still in `waves` stage AND that wave
      // is actively running. Defer auto-drive during `waves` so we first reset any un-wakeable
      // proposing wave AND recover/reset siblings cleanly before calling `driveRunLocked` once.
      const latestWavesForWake = store.listWaves(run.id);
      const proposingWave =
        run.stage === "waves" && targetAmendment.waveId
          ? (latestWavesForWake.find(
              (w) => w.id === targetAmendment.waveId && w.status === "running",
            ) ?? null)
          : null;
      const wakeOutcome = await wakeActiveThreadOrDriveLocked(
        run,
        decisionText,
        now,
        proposingWave?.threadId ?? null,
        { deferDrive: run.stage === "waves" },
      );

      if (wakeOutcome !== "still_waiting" && run.stage === "waves") {
        let needReDispatch = wakeOutcome === "needs_dispatch";
        // P1-R2-5: If proposingWave failed to wake, reset it to `pending` (restoring scoped
        // in-place edits Fail-Closed first) so `driveRunLocked` re-dispatches it instead of deadlocking.
        if (wakeOutcome === "needs_dispatch" && proposingWave) {
          if (proposingWave.isolationMode === "in_place" && !proposingWave.worktreePath) {
            const restoreRes = await restoreInPlaceWaveFilesLocked(
              run,
              proposingWave,
              `amendment resume for un-wakeable in-place wave ${proposingWave.waveKey || `w${proposingWave.seq}`}`,
            );
            if (!restoreRes.ok) {
              await stopActiveRunThreadsLocked(run);
              const reason = `Amendment ${input.amendmentId} ${input.status}, but failed to restore un-wakeable in-place wave ${proposingWave.waveKey || `w${proposingWave.seq}`} scoped files (${restoreRes.error ?? "unknown error"}). Clean workspace manually before resuming.`;
              store.updateRun({
                ...run,
                status: "blocked",
                activeThreadId: null,
                blockedReason: reason,
                updatedAt: Date.now(),
              });
              publishRunUpdate(run.id, "wave.scope_restore_failed");
              return;
            }
          }
          // P0-R3-1: Preserve original checkpointId so retrying never absorbs stray edits into a new baseline.
          store.upsertWave({
            ...proposingWave,
            status: "pending",
            threadId: null,
            stalledAt: null,
            ...(proposingWave.isolationMode === "in_place" && !proposingWave.worktreePath
              ? { isolationMode: null, postSubmitFileHashes: null }
              : {}),
            updatedAt: Date.now(),
          });
        }

        // P1-2: Resume all remaining running sibling waves that were paused during waiting_approval
        // so parallel frontiers (worktree OR in_place) always converge cleanly!
        const skipWaveId = wakeOutcome === "woke" ? proposingWave?.id : undefined;
        const siblingRunning = store
          .listWaves(run.id)
          .filter((w) => w.status === "running" && w.id !== skipWaveId);
        let wokeAnySiblingThreadId: string | null = null;
        for (const sibling of siblingRunning) {
          let wokeSibling = false;
          if (sibling.threadId) {
            try {
              const sibThread = await bb.sdk.threads.get({ threadId: sibling.threadId });
              if (sibThread.status === "idle" || sibThread.status === "active") {
                await bb.sdk.threads.send({
                  threadId: sibling.threadId,
                  mode: sibThread.status === "active" ? "queue-if-active" : "auto",
                  input: [
                    {
                      type: "text",
                      text: `[Spec Harness — Parallel Frontier Resumed]\nSpec amendment ${input.amendmentId} was ${input.status.toUpperCase()}. Continue implementing your slice (${sibling.waveKey || `w${sibling.seq}`}) within your Allowed Scope and call \`spec_harness_submit_wave\` when ready.`,
                      mentions: [],
                    },
                  ],
                });
                wokeSibling = true;
                if (!wokeAnySiblingThreadId) {
                  wokeAnySiblingThreadId = sibling.threadId;
                }
              }
            } catch {
              wokeSibling = false;
            }
          }
          if (!wokeSibling) {
            if (sibling.isolationMode === "in_place" && !sibling.worktreePath) {
              const restoreRes = await restoreInPlaceWaveFilesLocked(
                run,
                sibling,
                `amendment resume for un-wakeable sibling wave ${sibling.waveKey || `w${sibling.seq}`}`,
              );
              if (!restoreRes.ok) {
                await stopActiveRunThreadsLocked(run);
                const reason = `Amendment ${input.amendmentId} ${input.status}, but failed to restore un-wakeable sibling wave ${sibling.waveKey || `w${sibling.seq}`} scoped files (${restoreRes.error ?? "unknown error"}). Clean workspace manually before resuming.`;
                store.updateRun({
                  ...run,
                  status: "blocked",
                  activeThreadId: null,
                  blockedReason: reason,
                  updatedAt: Date.now(),
                });
                publishRunUpdate(run.id, "wave.scope_restore_failed");
                return;
              }
            }
            // P0-R3-1: Preserve original checkpointId so retrying never absorbs stray edits into a new baseline.
            store.upsertWave({
              ...sibling,
              status: "pending",
              threadId: null,
              stalledAt: null,
              ...(sibling.isolationMode === "in_place" && !sibling.worktreePath
                ? { isolationMode: null, postSubmitFileHashes: null }
                : {}),
              updatedAt: Date.now(),
            });
            needReDispatch = true;
          }
        }
        if (needReDispatch) {
          const curRun = store.getRun(run.id) ?? run;
          store.updateRun({
            ...curRun,
            status: "running",
            activeThreadId:
              wakeOutcome === "woke"
                ? curRun.activeThreadId
                : (wokeAnySiblingThreadId ?? null),
            blockedReason: null,
            updatedAt: Date.now(),
          });
          await driveRunLocked(run.id, { forceDispatch: true });
        }
      }
      publishRunUpdate(run.id, `amendment.${input.status}`);
    });
    return getRunDetail(input.runId);
  }

  async function askClarification(input: {
    readonly runId: string;
    readonly callerThreadId?: string;
    readonly question: string;
    readonly context?: string;
    readonly options?: readonly ClarificationOption[];
    readonly recommendedOption?: string | null;
  }): Promise<ClarificationRecord> {
    let created!: ClarificationRecord;
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.stage === "completed" || run.status === "completed") {
        throw new Error(`Cannot ask clarification on completed run ${run.id}.`);
      }
      assertActiveCaller(run, input.callerThreadId, [
        "spec_review",
        "preflight",
        "plan",
      ]);
      const now = Date.now();
      const options = [...(input.options ?? [])];
      const recommendedOption =
        input.recommendedOption?.trim() ||
        options.find((o) => o.recommended)?.label ||
        options[0]?.label ||
        null;
      created = {
        id: `clr_${randomUUID().slice(0, 8)}`,
        runId: run.id,
        stage: run.stage,
        question: input.question.trim(),
        context: input.context?.trim() ?? "",
        options,
        recommendedOption,
        status: "pending",
        answer: null,
        decisionClass: null,
        createdAt: now,
        answeredAt: null,
      };
      store.insertClarification(created);
      store.updateRun({
        ...run,
        status: "waiting_approval",
        blockedReason: `Clarification needed (${created.id}): ${created.question.slice(0, 140)}`,
        updatedAt: now,
      });
      store.appendEvent({
        runId: run.id,
        kind: "clarification.asked",
        stage: run.stage,
        message: `Clarification ${created.id} raised: ${created.question}`,
        payload: {
          clarificationId: created.id,
          recommendedOption,
          optionsCount: options.length,
        },
      });
      publishRunUpdate(run.id, "clarification.asked");
    });
    return created;
  }

  async function answerClarification(input: {
    readonly runId: string;
    readonly clarificationId: string;
    readonly answer: string;
    readonly lockAsSettledDecision?: boolean;
    readonly topic?: string;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot answer clarification on completed run: ${input.runId}`);
      }
      const existing = store.getClarification(input.clarificationId);
      if (!existing || existing.runId !== run.id || existing.status !== "pending") {
        throw new Error(
          `Pending clarification "${input.clarificationId}" not found for run ${run.id}.`,
        );
      }
      const cleanAnswer = input.answer.trim();
      const now = Date.now();
      const decisionClass: DecisionClass =
        existing.recommendedOption &&
        cleanAnswer.toLowerCase() === existing.recommendedOption.trim().toLowerCase()
          ? "user-approved"
          : "user-directed";

      const updatedCount = store.updateClarificationDecision({
        runId: run.id,
        id: input.clarificationId,
        status: "answered",
        answer: cleanAnswer,
        decisionClass,
        answeredAt: now,
      });
      if (updatedCount === 0) {
        throw new Error(
          `Pending clarification "${input.clarificationId}" was already resolved.`,
        );
      }

      if (input.lockAsSettledDecision !== false) {
        const decisionRecord: SettledDecisionRecord = {
          id: `dec_${randomUUID().slice(0, 8)}`,
          runId: run.id,
          topic: input.topic?.trim() || existing.question.slice(0, 120),
          decision: cleanAnswer,
          rationale: existing.context,
          source: "clarification",
          sourceId: existing.id,
          decisionClass,
          createdAt: now,
        };
        store.insertSettledDecision(decisionRecord);
      }

      store.appendEvent({
        runId: run.id,
        kind: "clarification.answered",
        stage: run.stage,
        message: `Clarification ${existing.id} answered (${decisionClass}): ${cleanAnswer.slice(0, 160)}`,
        payload: {
          clarificationId: existing.id,
          decisionClass,
          locked: input.lockAsSettledDecision !== false,
        },
      });

      const resumeText = [
        `[Spec Harness — Clarification Answered & Settled]`,
        `Question: ${existing.question}`,
        `Operator Decision (${decisionClass}): ${cleanAnswer}`,
        input.lockAsSettledDecision !== false
          ? `This decision is now locked as a Settled Decision for this run — do NOT re-ask or override it.`
          : `Apply this guidance to the current stage.`,
        `Continue stage "${run.stage}" and submit via the required \`spec_harness_*\` tool when finished.`,
      ].join("\n");
      await wakeActiveThreadOrDriveLocked(run, resumeText, now);
      publishRunUpdate(run.id, "clarification.answered");
    });
    return getRunDetail(input.runId);
  }

  async function dismissClarification(input: {
    readonly runId: string;
    readonly clarificationId: string;
    readonly note?: string;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot dismiss clarification on completed run: ${input.runId}`);
      }
      const now = Date.now();
      const updatedCount = store.updateClarificationDecision({
        runId: run.id,
        id: input.clarificationId,
        status: "dismissed",
        answer: input.note?.trim() || null,
        decisionClass: null,
        answeredAt: now,
      });
      if (updatedCount === 0) {
        throw new Error(
          `Pending clarification "${input.clarificationId}" not found for run ${run.id}.`,
        );
      }
      store.appendEvent({
        runId: run.id,
        kind: "clarification.dismissed",
        stage: run.stage,
        message: `Clarification ${input.clarificationId} dismissed${input.note?.trim() ? `: ${input.note.trim()}` : ""}.`,
      });
      const resumeText = `[Spec Harness — Clarification Dismissed]\nOperator dismissed clarification ${input.clarificationId}${input.note?.trim() ? ` (${input.note.trim()})` : ""}. Use your best engineering judgment grounded in the repository and continue stage "${run.stage}".`;
      await wakeActiveThreadOrDriveLocked(run, resumeText, now);
      publishRunUpdate(run.id, "clarification.dismissed");
    });
    return getRunDetail(input.runId);
  }

  async function addSettledDecision(input: {
    readonly runId: string;
    readonly topic: string;
    readonly decision: string;
    readonly rationale?: string;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot add settled decision to completed run: ${input.runId}`);
      }
      const now = Date.now();
      const record: SettledDecisionRecord = {
        id: `dec_${randomUUID().slice(0, 8)}`,
        runId: run.id,
        topic: input.topic.trim(),
        decision: input.decision.trim(),
        rationale: input.rationale?.trim() ?? "",
        source: "operator",
        sourceId: null,
        decisionClass: "user-directed",
        createdAt: now,
      };
      store.insertSettledDecision(record);
      store.appendEvent({
        runId: run.id,
        kind: "decision.settled",
        stage: run.stage,
        message: `Operator pinned Settled Decision "${record.topic}": ${record.decision.slice(0, 140)}`,
        payload: { decisionId: record.id },
      });
      publishRunUpdate(run.id, "decision.settled");
    });
    return getRunDetail(input.runId);
  }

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
          let restoreRes: { readonly ok: boolean; readonly skipped?: boolean; readonly error: string | null } =
            { ok: true, skipped: true, error: null };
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
            const prompt = buildDiffReviewPrompt({
              run,
              findings: store.listFindings(run.id),
              settledDecisions: store.listSettledDecisions(run.id),
              diffStat: diff.stat,
              unifiedDiff: diff.unifiedDiff,
              diffTruncated: diff.truncated,
              diffRenderMode: selectReviewDiffRenderMode(effFailoverReview, diff),
              changedFiles: diff.changedFiles,
              deletedFiles: diff.deletedFiles,
              untrackedFiles: diff.untrackedFiles,
              waves: store.listWaves(run.id),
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
      // submitted and transitioned out of "running", its turn-end idle event MUST NOT double-submit.
      if (currentRun.stage === "waves") {
        const waveForThread = store
          .listWaves(currentRun.id)
          .find((w) => w.threadId === params.threadId);
        if (waveForThread && waveForThread.status !== "running") {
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

  async function rollbackWave(input: {
    readonly runId: string;
    readonly checkpointId: string;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot roll back completed run: ${input.runId}`);
      }
      const cp = store.getCheckpoint(input.checkpointId);
      if (!cp || cp.runId !== run.id) {
        throw new Error(`Checkpoint not found: ${input.checkpointId}`);
      }

      const existingWaves = store.listWaves(run.id);
      if (existingWaves.some((w) => w.mergeStatus === "merging")) {
        throw new Error(
          `Cannot roll back while a slice merge is in progress for run ${run.id}.`,
        );
      }

      // Pause run in SQLite FIRST and stop all in-flight threads so no agent keeps writing into
      // integration or slice worktrees. If Git rollback subsequently fails, the run stays cleanly
      // recoverable in "blocked" state instead of deadlocking in "waiting_agent" with stopped threads.
      const preTs = Date.now();
      store.updateRun({
        ...run,
        status: "paused",
        blockedReason: `Stopping active threads to roll back to checkpoint ${cp.id}...`,
        updatedAt: preTs,
      });
      const stopped = await stopActiveRunThreadsLocked(run);

      const markRollbackFailed = (errMsg: string): never => {
        const failTs = Date.now();
        for (const w of store.listWaves(run.id)) {
          if (w.status === "running") {
            store.upsertWave({
              ...w,
              status: "pending",
              threadId: null,
              stalledAt: null,
              updatedAt: failTs,
            });
          }
        }
        const reason = `Git rollback to checkpoint ${cp.id} failed after stopping ${stopped.stoppedCount}/${stopped.attemptedThreads.length} thread(s): ${errMsg}. Inspect workspace before retrying rollback or resuming.`;
        store.updateRun({
          ...run,
          status: "blocked",
          activeThreadId: null,
          blockedReason: reason,
          updatedAt: failTs,
        });
        store.appendEvent({
          runId: run.id,
          kind: "checkpoint.rollback_failed",
          stage: run.stage,
          message: reason,
          payload: {
            checkpointId: cp.id,
            stoppedThreads: stopped.attemptedThreads,
            error: errMsg,
          },
        });
        publishRunUpdate(run.id, "checkpoint.rollback_failed");
        throw new Error(`Git rollback failed: ${errMsg}`);
      };

      let res: {
        readonly ok: boolean;
        readonly restoredHeadSha: string | null;
        readonly error: string | null;
      };
      try {
        res = await hostClient.call(
          "rollbackCheckpoint",
          {
            cwd: run.environmentPath,
            headSha: cp.headSha,
            stashTreeSha: cp.stashTreeSha,
            preserveUntrackedFiles: cp.untrackedFiles ?? [],
          },
          { hostId: run.hostId, timeoutMs: 60_000 },
        );
      } catch (err) {
        markRollbackFailed(err instanceof Error ? err.message : String(err));
        return;
      }
      if (!res.ok) {
        markRollbackFailed(res.error ?? "unknown error");
      }

      const now = Date.now();
      store.markCheckpointRestored(cp.id, now);
      const waves = store.listWaves(run.id);
      let nextWaveIndex = run.currentWaveIndex;
      const retainedWorktrees: string[] = [];
      const rolledIdx = cp.waveId ? waves.findIndex((w) => w.id === cp.waveId) : 0;
      const startResetIdx = Math.max(rolledIdx, 0);
      if (cp.waveId && rolledIdx >= 0) {
        nextWaveIndex = rolledIdx;
      }

      // Detach & safely clean worktrees for rolled-back/downstream waves so resumeRun can NEVER
      // double-write or re-merge commits that the operator just rolled back!
      for (let i = startResetIdx; i < waves.length; i += 1) {
        const w = waves[i];
        if (!w) continue;
        if (w.worktreePath) {
          try {
            const cleaned = await hostClient.call(
              "cleanupSliceWorktree",
              {
                cwd: run.environmentPath,
                worktreePath: w.worktreePath,
                branchName: w.branchName,
                force: false,
              },
              { hostId: run.hostId, timeoutMs: 30_000 },
            );
            if (!cleaned.removed) {
              retainedWorktrees.push(
                `${w.waveKey || `w${w.seq}`}: ${w.worktreePath} (${cleaned.retainedReason ?? "dirty/unmerged"})`,
              );
            }
          } catch {
            retainedWorktrees.push(`${w.waveKey || `w${w.seq}`}: ${w.worktreePath}`);
          }
        }
        store.upsertWave({
          ...w,
          status: i === startResetIdx ? "rolled_back" : "pending",
          isolationMode: null,
          checkpointId: null,
          threadId: null,
          worktreePath: null,
          branchName: null,
          baseSha: null,
          mergeStatus: "none",
          mergedSha: null,
          activeCandidateId: null,
          activeProviderId: null,
          activeModel: null,
          attemptedCandidateIds: [],
          stalledAt: null,
          warmFixAttempts: 0,
          postSubmitFileHashes: null,
          fastGate: null,
          diffGuard: null,
          updatedAt: now,
        });
      }

      store.updateRun({
        ...run,
        stage: "waves",
        status: "paused",
        currentWaveIndex: nextWaveIndex,
        activeThreadId: null,
        activeCandidateId: null,
        attemptedCandidateIds: [],
        lastReviewSnapshot: null,
        blockedReason: `Rolled back workspace to checkpoint ${cp.id} (${cp.headSha.slice(0, 8)}). Stopped ${stopped.stoppedCount}/${stopped.attemptedThreads.length} thread(s).${retainedWorktrees.length ? ` Retained dirty/unmerged slice worktree(s) on disk (detached from run): ${retainedWorktrees.join("; ")}.` : ""} Resume when ready.`,
        updatedAt: now,
      });
      store.appendEvent({
        runId: run.id,
        kind: "checkpoint.restored",
        stage: "waves",
        message: `Rolled back workspace to checkpoint ${cp.id} (${cp.headSha.slice(0, 8)}) at wave #${nextWaveIndex + 1}; stopped ${stopped.stoppedCount}/${stopped.attemptedThreads.length} thread(s).`,
        payload: {
          checkpointId: cp.id,
          stoppedThreads: stopped.attemptedThreads,
          retainedWorktrees,
        },
      });
      publishRunUpdate(run.id, "checkpoint.restored");
    });
    return getRunDetail(input.runId);
  }

  async function runGatesNow(input: {
    readonly runId: string;
    readonly kind: "fast" | "milestone" | "holdout";
  }): Promise<{ readonly summary: GateRunSummary; readonly detail: RunDetail }> {
    let summary!: GateRunSummary;
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      const project = store.getProject(run.projectKey);
      if (input.kind === "holdout") {
        summary = await hostClient.call(
          "runHoldouts",
          {
            runId: run.id,
            projectKey: run.projectKey,
            cwd: run.environmentPath,
          },
          { hostId: run.hostId, timeoutMs: 600_000 },
        );
        store.updateRun({ ...run, holdoutGate: summary, updatedAt: Date.now() });
      } else {
        const commands =
          input.kind === "fast"
            ? (project?.fastGates ?? []).filter((c) => c.enabled)
            : (project?.milestoneGates ?? []).filter((c) => c.enabled);
        summary = await hostClient.call(
          "runGates",
          {
            runId: run.id,
            cwd: run.environmentPath,
            kind: input.kind,
            commands,
            verifyCleanTree: true,
          },
          { hostId: run.hostId, timeoutMs: 1_800_000 },
        );
        if (input.kind === "milestone") {
          store.updateRun({ ...run, milestoneGate: summary, updatedAt: Date.now() });
        } else {
          const waves = store.listWaves(run.id);
          const wave = waves[run.currentWaveIndex] ?? waves[0] ?? null;
          if (wave) {
            store.upsertWave({ ...wave, fastGate: summary, updatedAt: Date.now() });
          }
        }
      }
      store.appendEvent({
        runId: run.id,
        kind: `gate.manual.${input.kind}`,
        stage: run.stage,
        message: `Manual ${input.kind} gate run: ${summary.passed && !summary.treeTampered ? "PASSED" : "FAILED"} (${summary.results.length} command(s)).`,
      });
      publishRunUpdate(run.id, `gate.manual.${input.kind}`);
    });
    return { summary, detail: await getRunDetail(input.runId) };
  }

  async function mutateCascade(
    stage: ModelStage,
    projectKey: string | null | undefined,
    mutate: (current: readonly ModelCandidate[]) => ModelCandidate[],
  ): Promise<{ readonly settings: GlobalSettings; readonly project: ProjectConfig | null }> {
    const settings = store.getSettings();
    if (projectKey) {
      const project = store.getProject(projectKey);
      if (!project) throw new Error(`Project not found: ${projectKey}`);
      const base =
        project.cascadeOverrides[stage] !== undefined
          ? project.cascadeOverrides[stage]
          : settings.cascades[stage];
      const nextList = mutate(base);
      const updatedProject: ProjectConfig = {
        ...project,
        cascadeOverrides: {
          ...project.cascadeOverrides,
          [stage]: nextList,
        },
        updatedAt: Date.now(),
      };
      store.upsertProject(updatedProject);
      publishSettingsUpdate();
      return { settings, project: updatedProject };
    }

    const nextCascades: StageModelCascades = {
      ...settings.cascades,
      [stage]: mutate(settings.cascades[stage]),
    };
    const updated = store.saveSettings({
      ...settings,
      cascades: nextCascades,
    });
    publishSettingsUpdate();
    return { settings: updated, project: null };
  }

  async function reconcileOnStartup(): Promise<void> {
    const runs = store.listRuns(30);
    for (const run of runs) {
      if (run.status === "running" && isHostStage(run.stage)) {
        try {
          await withRunLock(run.id, () => driveRunLocked(run.id));
        } catch {
          // Leave untouched if host is still booting
        }
        continue;
      }
      if (run.status !== "waiting_agent") continue;
      const threadIdsToCheck = new Set<string>();
      if (run.activeThreadId) threadIdsToCheck.add(run.activeThreadId);
      if (run.stage === "review") {
        for (const entry of store.listReviewVotesForRound(run.id, run.reviewRound + 1)) {
          if (entry.vote.status === "running" && entry.vote.threadId) {
            threadIdsToCheck.add(entry.vote.threadId);
          }
        }
      }
      if (run.stage === "waves") {
        for (const w of store.listWaves(run.id)) {
          if (w.status === "running" && w.threadId) {
            threadIdsToCheck.add(w.threadId);
          }
        }
      }
      for (const tid of threadIdsToCheck) {
        try {
          const thread = await bb.sdk.threads.get({ threadId: tid });
          if (thread.status === "idle") {
            const out = await bb.sdk.threads.output({ threadId: tid });
            await handleThreadIdle({
              threadId: tid,
              lastAssistantText: typeof out.output === "string" ? out.output : null,
              threadUpdatedAt:
                typeof thread.updatedAt === "number" ? thread.updatedAt : null,
              fromReconcile: true,
            });
          } else if (thread.status === "error") {
            await handleTurnFailed({
              threadId: tid,
              attemptNumber: 1,
              inputAccepted: true,
              errorCategory: "unknown",
              errorMessage: "Recovered failed thread on plugin startup reconcile",
            });
          }
        } catch {
          // Leave state untouched if thread lookup fails during cold boot
        }
      }
    }
  }

  async function probeWaveLivenessForRunLocked(
    runId: string,
  ): Promise<{ readonly checked: number; readonly stalledWaveIds: string[] }> {
    const run = store.getRun(runId);
    if (run?.stage !== "waves" || run.status !== "waiting_agent") {
      return { checked: 0, stalledWaveIds: [] };
    }
    const settings = store.getSettings();
    const timeoutMs = settings.failover.waveStuckTimeoutSec * 1000;
    const runningWaves = store.listWaves(run.id).filter((w) => w.status === "running");
    let checked = 0;
    const stalledWaveIds: string[] = [];
    let mutated = false;
    let progressed = false;

    for (const wave of runningWaves) {
      // Skip false stall alerts while a slice is legitimately waiting on its read-only Scope Judge.
      if (wave.mergeStatus === "pending_scope_review" && wave.scopeJudgeStatus === "running") {
        continue;
      }
      let currentHash: string | null = null;
      try {
        if (wave.worktreePath) {
          const inspected = await hostClient.call(
            "inspectSliceWorktree",
            { worktreePath: wave.worktreePath, baseSha: wave.baseSha },
            { hostId: run.hostId, timeoutMs: 15_000 },
          );
          if (inspected.exists) {
            currentHash = inspected.sideEffectHash;
          }
        } else if (wave.isolationMode === "in_place" && wave.allowedScope.length > 0) {
          // P2-7 & P2-R2-5: Hash untruncated per-file SHA-256 content strictly inside this slice's
          // allowedScope so edits past 16KB are always detected while active sibling slices never mask stalls.
          const cp = wave.checkpointId ? store.getCheckpoint(wave.checkpointId) : null;
          const scopedHash = await hostClient.call(
            "captureScopedFileHashes",
            {
              cwd: run.environmentPath,
              baseSha: cp?.stashTreeSha ?? cp?.headSha ?? wave.baseSha ?? run.baseSha,
              scopeFilter: wave.allowedScope,
              ...(cp?.untrackedHashes ? { ignoreUntrackedHashes: cp.untrackedHashes } : {}),
            },
            { hostId: run.hostId, timeoutMs: 15_000 },
          );
          currentHash = scopedHash.combinedHash;
        } else {
          const fp = await hostClient.call(
            "captureTreeFingerprint",
            { cwd: run.environmentPath },
            { hostId: run.hostId, timeoutMs: 15_000 },
          );
          currentHash = fp.combinedHash;
        }
      } catch {
        continue;
      }
      if (!currentHash) continue;
      checked += 1;
      const now = Date.now();
      if (wave.lastSideEffectHash === null || currentHash !== wave.lastSideEffectHash) {
        if (wave.lastSideEffectHash !== null) {
          progressed = true;
        }
        store.upsertWave({
          ...wave,
          lastSideEffectHash: currentHash,
          lastActivityAt: now,
          stalledAt: null,
          updatedAt: now,
        });
        mutated = true;
      } else {
        const anchor = wave.lastActivityAt ?? wave.updatedAt;
        if (now - anchor >= timeoutMs) {
          // Thread-aware liveness check: large monorepo workers often spend >10 min reading files
          // and running tests before writing their first edit. Do NOT falsely flag wave.stalled
          // while the BB thread itself is actively advancing (`status === "active"` with fresh updatedAt).
          let threadActivelyProgressing = false;
          if (wave.threadId) {
            try {
              const liveThread = await bb.sdk.threads.get({ threadId: wave.threadId });
              const threadUpdatedAt =
                typeof liveThread?.updatedAt === "number" ? liveThread.updatedAt : null;
              if (
                liveThread?.status === "active" &&
                threadUpdatedAt !== null &&
                now - threadUpdatedAt < timeoutMs
              ) {
                threadActivelyProgressing = true;
                store.upsertWave({
                  ...wave,
                  lastActivityAt: Math.max(wave.lastActivityAt ?? 0, threadUpdatedAt),
                  stalledAt: null,
                  updatedAt: now,
                });
                mutated = true;
              }
            } catch {
              // Ignore if thread metadata cannot be read; fall back to side-effect anchor.
            }
          }
          if (threadActivelyProgressing) {
            continue;
          }
          stalledWaveIds.push(wave.id);
          if (!wave.stalledAt) {
            store.upsertWave({
              ...wave,
              stalledAt: now,
              updatedAt: now,
            });
            store.appendEvent({
              runId: run.id,
              kind: "wave.stalled",
              stage: "waves",
              message: `Wave ${wave.waveKey || `w${wave.seq}`} has shown no git/file side-effect changes for >= ${settings.failover.waveStuckTimeoutSec}s.`,
              payload: {
                waveId: wave.id,
                waveKey: wave.waveKey,
                threadId: wave.threadId,
                worktreePath: wave.worktreePath,
              },
            });
            mutated = true;
          }
        }
      }
    }

    if (mutated) {
      publishRunUpdate(run.id, progressed ? "wave.liveness_progressed" : "wave.liveness");
    }
    return { checked, stalledWaveIds };
  }

  async function probeWaveLiveness(runId: string): Promise<{
    readonly checked: number;
    readonly stalledWaveIds: string[];
    readonly detail: RunDetail;
  }> {
    const result = await withRunLock(runId, () => probeWaveLivenessForRunLocked(runId));
    return {
      ...result,
      detail: await getRunDetail(runId),
    };
  }

  async function cleanupWaveWorktree(input: {
    readonly runId: string;
    readonly waveId: string;
    readonly force?: boolean;
  }): Promise<{
    readonly removed: boolean;
    readonly retainedReason: string | null;
    readonly detail: RunDetail;
  }> {
    let removed = false;
    let retainedReason: string | null = null;
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      const wave = store.listWaves(run.id).find((w) => w.id === input.waveId);
      if (!wave) throw new Error(`Wave not found: ${input.waveId}`);
      if (!wave.worktreePath) {
        removed = false;
        retainedReason = "No managed worktree attached to this wave.";
        return;
      }
      if (wave.status === "running") {
        throw new Error(
          `Cannot clean up worktree while wave ${wave.waveKey || `w${wave.seq}`} is still running. Pause safely first.`,
        );
      }
      const res = await hostClient.call(
        "cleanupSliceWorktree",
        {
          cwd: run.environmentPath,
          worktreePath: wave.worktreePath,
          branchName: wave.branchName,
          force: Boolean(input.force),
        },
        { hostId: run.hostId, timeoutMs: 30_000 },
      );
      removed = res.removed;
      retainedReason = res.retainedReason;
      if (res.removed) {
        store.upsertWave({
          ...wave,
          worktreePath: null,
          updatedAt: Date.now(),
        });
        store.appendEvent({
          runId: run.id,
          kind: "worktree.cleaned",
          stage: run.stage,
          message: `Cleaned slice worktree for ${wave.waveKey || `w${wave.seq}`}${input.force ? " (force)" : ""}.`,
          payload: { waveId: wave.id, force: Boolean(input.force) },
        });
        publishRunUpdate(run.id, "worktree.cleaned");
      }
    });
    return {
      removed,
      retainedReason,
      detail: await getRunDetail(input.runId),
    };
  }

  async function retryFailedWave(input: {
    readonly runId: string;
    readonly waveId: string;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot retry wave on completed run: ${input.runId}`);
      }
      if (run.status === "waiting_approval" || hasPendingFindingApproval(run.id)) {
        throw new Error(
          `Cannot retry wave while run ${run.id} is awaiting approval or pending finding arbitration / P0 waiver confirmation. Resolve pending approval(s) first.`,
        );
      }
      const wave = store.listWaves(run.id).find((w) => w.id === input.waveId);
      if (!wave) throw new Error(`Wave not found: ${input.waveId}`);
      if (wave.status !== "failed" && wave.status !== "rolled_back") {
        throw new Error(
          `Wave ${wave.waveKey || `w${wave.seq}`} has status "${wave.status}" and does not require retry.`,
        );
      }
      const now = Date.now();
      // P1-10 & P1-R2-4 Fail-Closed: When retrying a failed in_place slice, surgically restore
      // its allowedScope files BEFORE dispatching; if restore fails, refuse to dispatch on a dirty tree.
      if (wave.isolationMode === "in_place" && !wave.worktreePath) {
        const restoreRes = await restoreInPlaceWaveFilesLocked(
          run,
          wave,
          `retry of failed in-place wave ${wave.waveKey || `w${wave.seq}`}`,
        );
        if (!restoreRes.ok) {
          const reason = `Cannot retry in-place wave ${wave.waveKey || `w${wave.seq}`}: scoped restore failed (${restoreRes.error ?? "unknown error"}). Clean shared workspace manually or roll back checkpoint before retrying.`;
          store.updateRun({
            ...run,
            status: "blocked",
            activeThreadId: null,
            blockedReason: reason,
            updatedAt: now,
          });
          publishRunUpdate(run.id, "wave.scope_restore_failed");
          return;
        }
      }
      // P0-R3-1: ALWAYS preserve wave.checkpointId across retries (serial, in_place, AND worktree)
      // so dispatch NEVER creates a new baseline checkpoint on top of dirty/violating edits!
      store.upsertWave({
        ...wave,
        status: "pending",
        isolationMode: null,
        checkpointId: wave.checkpointId,
        postSubmitFileHashes: null,
        mergeStatus: "none",
        threadId: null,
        stalledAt: null,
        warmFixAttempts: 0,
        updatedAt: now,
      });
      store.setRunLastParentNoticeKey(run.id, null);
      store.updateRun({
        ...run,
        stage: "waves",
        status: "running",
        blockedReason: null,
        updatedAt: now,
      });
      store.appendEvent({
        runId: run.id,
        kind: "wave.retried",
        stage: "waves",
        message: `Operator queued retry for wave ${wave.waveKey || `w${wave.seq}`}${wave.worktreePath ? ` (reusing worktree ${wave.worktreePath})` : ""}.`,
        payload: { waveId: wave.id, worktreePath: wave.worktreePath },
      });
      publishRunUpdate(run.id, "wave.retried");
      await driveRunLocked(run.id, { forceDispatch: true });
    });
    return getRunDetail(input.runId);
  }

  /**
   * 2-Strike Diagnostic Slice Replan (M2):
   * Instead of blind retries after a failed or stuck slice, requires an explicit root-cause
   * `diagnosis` (>= 10 chars) and atomically revises the slice brief / workerTier OR splits it
   * into 2-3 smaller slices with downstream `dependsOn` rewiring — validated Fail-Closed before
   * touching disk or SQLite.
   */
  async function replanWaveSlice(input: {
    readonly runId: string;
    readonly waveId?: string;
    readonly waveKey?: string;
    readonly diagnosis: string;
    readonly title?: string;
    readonly taskItems?: readonly string[];
    readonly allowedScope?: readonly string[];
    readonly exemplars?: readonly string[];
    readonly negativeCases?: readonly string[];
    readonly verifyCommands?: readonly string[];
    readonly workerTier?: WaveWorkerTier;
    readonly shapeReason?: string | null;
    readonly isolationHint?: ParallelIsolationMode;
    readonly splitIntoWaves?: readonly PlannedWaveInput[];
    readonly autoDispatch?: boolean;
  }): Promise<RunDetail> {
    await withRunLock(input.runId, async () => {
      const run = store.getRun(input.runId);
      if (!run) throw new Error(`Run not found: ${input.runId}`);
      if (run.status === "completed" || run.stage === "completed") {
        throw new Error(`Cannot replan wave on completed run: ${input.runId}`);
      }
      if (
        run.stage === "spec_review" ||
        run.stage === "preflight" ||
        run.stage === "plan" ||
        run.stage === "archive_commit"
      ) {
        throw new Error(
          `Cannot replan wave while run ${run.id} is in stage "${run.stage}".`,
        );
      }
      if (
        run.status === "waiting_approval" ||
        hasPendingFindingApproval(run.id) ||
        hasPendingParentOversight(run)
      ) {
        throw new Error(
          `Cannot replan wave while run ${run.id} is awaiting approval, pending finding arbitration / P0 waiver, or parent oversight. Resolve pending approval(s) first.`,
        );
      }

      const diagnosis = input.diagnosis.trim();
      if (diagnosis.length < 10) {
        throw new Error(
          "wave.replan_slice requires a concrete root-cause `diagnosis` (>= 10 chars) before revising or splitting a slice.",
        );
      }

      const existingWaves = store.listWaves(run.id);
      if (existingWaves.some((w) => w.mergeStatus === "merging")) {
        throw new Error(
          `Cannot replan wave while a slice merge is in progress for run ${run.id}.`,
        );
      }

      const rawKey = input.waveId?.trim() || input.waveKey?.trim() || "";
      const targetWave = rawKey
        ? (existingWaves.find((w) => w.id === rawKey || w.waveKey === rawKey) ?? null)
        : (existingWaves.find((w) => w.status === "failed" || w.status === "rolled_back") ??
          existingWaves[run.currentWaveIndex] ??
          null);
      if (!targetWave) {
        throw new Error(
          rawKey
            ? `Wave "${rawKey}" not found in run ${run.id}.`
            : `No target wave found to replan in run ${run.id}.`,
        );
      }
      if (
        targetWave.status !== "failed" &&
        targetWave.status !== "rolled_back" &&
        targetWave.status !== "pending"
      ) {
        throw new Error(
          `Cannot replan wave "${targetWave.waveKey || `w${targetWave.seq}`}" in status "${targetWave.status}" (only failed, rolled_back, or pending waves can be replanned).`,
        );
      }

      const isSplit = Boolean(input.splitIntoWaves && input.splitIntoWaves.length > 0);
      if (isSplit && existingWaves.some((w) => w.status === "running")) {
        throw new Error(
          "Cannot split a wave into multiple replacement slices while sibling waves are still running. Pause safely or wait for running siblings first.",
        );
      }

      const hasRevisionField =
        input.title !== undefined ||
        input.taskItems !== undefined ||
        input.allowedScope !== undefined ||
        input.exemplars !== undefined ||
        input.negativeCases !== undefined ||
        input.verifyCommands !== undefined ||
        input.workerTier !== undefined ||
        input.shapeReason !== undefined ||
        input.isolationHint !== undefined;
      if (!isSplit && !hasRevisionField) {
        throw new Error(
          "wave.replan_slice requires at least one revision field (title, taskItems, allowedScope, workerTier, verifyCommands, etc.) or splitIntoWaves (2-3 smaller waves).",
        );
      }

      const targetKeyForValidation = targetWave.waveKey || `w${targetWave.seq}`;
      const settings = store.getSettings();
      const project = store.getProject(run.projectKey);
      const validateScopeList = (rawPaths: readonly string[], label: string): string[] => {
        // P2-3: Never allow silently wiping a non-empty wave scope down to [] (which would bypass
        // Anti-Goodhart nominal out-of-scope rules and protected/sibling checks).
        if (rawPaths.length === 0) {
          if (targetWave.allowedScope.length > 0) {
            throw new Error(
              `Cannot clear non-empty allowedScope to [] on ${label}: specify explicit repo-relative scope paths.`,
            );
          }
          return [];
        }
        return sanitizeAndValidateScopeAdditions({
          run,
          project,
          settings,
          waves: existingWaves,
          targetWave,
          rawPaths,
        });
      };

      const validatedRevisionScope =
        input.allowedScope !== undefined
          ? validateScopeList(input.allowedScope, `wave "${targetKeyForValidation}"`)
          : undefined;
      const validatedSplitWaves: PlannedWaveInput[] | undefined = isSplit
        ? (input.splitIntoWaves ?? []).map((sw) => ({
            ...sw,
            allowedScope: validateScopeList(
              sw.allowedScope,
              `replacement wave "${sw.waveKey || targetKeyForValidation}"`,
            ),
          }))
        : undefined;

      const rewritten = buildReplannedWavePlan({
        existingWaves,
        targetWaveId: targetWave.id,
        revision: hasRevisionField
          ? {
              ...(input.title !== undefined ? { title: input.title } : {}),
              ...(input.taskItems !== undefined ? { taskItems: input.taskItems } : {}),
              ...(validatedRevisionScope !== undefined
                ? { allowedScope: validatedRevisionScope }
                : {}),
              ...(input.exemplars !== undefined ? { exemplars: input.exemplars } : {}),
              ...(input.negativeCases !== undefined
                ? { negativeCases: input.negativeCases }
                : {}),
              ...(input.verifyCommands !== undefined
                ? { verifyCommands: input.verifyCommands }
                : {}),
              ...(input.workerTier !== undefined ? { workerTier: input.workerTier } : {}),
              ...(input.shapeReason !== undefined ? { shapeReason: input.shapeReason } : {}),
              ...(input.isolationHint !== undefined
                ? { isolationHint: input.isolationHint }
                : {}),
            }
          : undefined,
        splitIntoWaves: validatedSplitWaves,
      });
      if (!rewritten.ok) {
        throw new Error(`Invalid replanned Wave DAG: ${rewritten.errors.join(" | ")}`);
      }

      const now = Date.now();
      // Step 1: Pre-flight worktree cleanup checks (targetWave is failed/rolled_back/pending, never
      // running) BEFORE stopping any other active thread so a Fail-Closed dirty-worktree refusal
      // leaves existing run state and active threads completely intact.
      let clearedWorktreeOnInPlaceRevision = false;
      if (!isSplit && targetWave.worktreePath && input.isolationHint === "in_place") {
        const cleanRes = await hostClient.call(
          "cleanupSliceWorktree",
          {
            cwd: run.environmentPath,
            worktreePath: targetWave.worktreePath,
            branchName: targetWave.branchName,
            force: false,
          },
          { hostId: run.hostId, timeoutMs: 25_000 },
        );
        if (!cleanRes.ok) {
          throw new Error(
            `Cannot switch worktree wave "${targetKeyForValidation}" to isolationHint="in_place": existing slice worktree cleanup refused (${cleanRes.retainedReason ?? "dirty worktree"}). Clean or commit the slice worktree first.`,
          );
        }
        clearedWorktreeOnInPlaceRevision = true;
      }

      // P2-2: Fail-Closed when splitting a worktree wave whose old slice worktree refuses safe cleanup,
      // preventing orphaned worktree directories/branches from losing their sh_waves metadata.
      if (isSplit && targetWave.worktreePath) {
        let cleanRes: { readonly ok: boolean; readonly retainedReason?: string | null };
        try {
          cleanRes = await hostClient.call(
            "cleanupSliceWorktree",
            {
              cwd: run.environmentPath,
              worktreePath: targetWave.worktreePath,
              branchName: targetWave.branchName,
              force: false,
            },
            { hostId: run.hostId, timeoutMs: 25_000 },
          );
        } catch (err) {
          throw new Error(
            `Cannot split worktree wave "${targetKeyForValidation}": failed to clean existing slice worktree (${err instanceof Error ? err.message : String(err)}). Clean or remove it via wave.cleanup first.`,
          );
        }
        if (!cleanRes.ok) {
          throw new Error(
            `Cannot split worktree wave "${targetKeyForValidation}": existing slice worktree cleanup refused (${cleanRes.retainedReason ?? "dirty worktree"}). Commit or clean the slice worktree via wave.cleanup first.`,
          );
        }
      }

      // Step 2 (P2-1): Stop any non-sibling active stage thread (e.g. an active remediation/review
      // thread) BEFORE attempting workspace restore, so a restore-failed blocked return never
      // leaves a stray thread writing to the shared workspace.
      const runningSiblingThreadIds = new Set(
        existingWaves
          .filter((w) => w.id !== targetWave.id && w.status === "running" && w.threadId)
          .map((w) => w.threadId as string),
      );
      if (run.activeThreadId && !runningSiblingThreadIds.has(run.activeThreadId)) {
        try {
          await bb.sdk.threads.stop({ threadId: run.activeThreadId });
        } catch {
          // Best-effort stop if thread already finished
        }
      }

      // Step 3 (Fail-Closed P1-10): restore failed in-place slice files before mutating SQLite or dispatching.
      if (targetWave.isolationMode === "in_place" && !targetWave.worktreePath) {
        const restoreRes = await restoreInPlaceWaveFilesLocked(
          run,
          targetWave,
          `replan of in-place wave ${targetKeyForValidation}`,
        );
        if (!restoreRes.ok) {
          const reason = `Cannot replan in-place wave ${targetKeyForValidation}: scoped restore failed (${restoreRes.error ?? "unknown error"}). Clean workspace manually before replanning.`;
          store.updateRun({
            ...run,
            status: "blocked",
            activeThreadId: null,
            blockedReason: reason,
            updatedAt: now,
          });
          publishRunUpdate(run.id, "wave.scope_restore_failed");
          return;
        }
      }

      const targetKey = targetWave.waveKey || `w${targetWave.seq}`;
      const existingByKey = new Map(
        existingWaves.map((w) => [w.waveKey || `w${w.seq}`, w] as const),
      );
      const replacementKeySet = new Set(rewritten.replacementKeys);
      const nextReplanCount = (targetWave.replanCount ?? 0) + 1;

      const nextWaveRecords: WaveRecord[] = rewritten.plannedWaves.map((pw, idx) => {
        if (!isSplit && pw.waveKey === targetKey) {
          return {
            ...targetWave,
            seq: idx + 1,
            waveKey: pw.waveKey,
            title: pw.title,
            dependsOn: [...pw.dependsOn],
            executionMode: pw.executionMode,
            ...(pw.isolationHint ? { isolationHint: pw.isolationHint } : {}),
            maxConcurrency: pw.maxConcurrency,
            taskItems: [...pw.taskItems],
            allowedScope: [...pw.allowedScope],
            exemplars: [...pw.exemplars],
            negativeCases: [...pw.negativeCases],
            verifyCommands: [...pw.verifyCommands],
            workerTier: pw.workerTier ?? "standard",
            shapeReason:
              input.shapeReason !== undefined
                ? input.shapeReason
                : (pw.shapeReason ?? null),
            replanCount: nextReplanCount,
            status: "pending",
            isolationMode: null,
            ...(clearedWorktreeOnInPlaceRevision
              ? { worktreePath: null, branchName: null, baseSha: null }
              : {}),
            checkpointId: targetWave.checkpointId,
            postSubmitFileHashes: null,
            mergeStatus: "none",
            threadId: null,
            stalledAt: null,
            warmFixAttempts: 0,
            fastGate: null,
            diffGuard: null,
            summary: null,
            updatedAt: now,
          };
        }
        if (isSplit && replacementKeySet.has(pw.waveKey)) {
          const dependsOnReplacement = pw.dependsOn.some((d) => replacementKeySet.has(d));
          return {
            id: `wave_${randomUUID().slice(0, 8)}`,
            runId: run.id,
            seq: idx + 1,
            waveKey: pw.waveKey,
            title: pw.title,
            dependsOn: [...pw.dependsOn],
            executionMode: pw.executionMode,
            ...(pw.isolationHint ? { isolationHint: pw.isolationHint } : {}),
            maxConcurrency: pw.maxConcurrency,
            taskItems: [...pw.taskItems],
            allowedScope: [...pw.allowedScope],
            exemplars:
              pw.exemplars.length > 0
                ? [...pw.exemplars]
                : [...(run.preflight?.exemplars ?? [])],
            negativeCases:
              pw.negativeCases.length > 0
                ? [...pw.negativeCases]
                : [...(run.preflight?.negativeCases ?? [])],
            verifyCommands: [...pw.verifyCommands],
            workerTier: pw.workerTier ?? "standard",
            shapeReason: pw.shapeReason ?? null,
            replanCount: nextReplanCount,
            status: "pending",
            threadId: null,
            checkpointId: dependsOnReplacement ? null : targetWave.checkpointId,
            ...defaultWaveM2Fields(),
            fastGate: null,
            diffGuard: null,
            summary: null,
            createdAt: now,
            updatedAt: now,
          };
        }
        const untouched = existingByKey.get(pw.waveKey);
        if (untouched) {
          return {
            ...untouched,
            seq: idx + 1,
            dependsOn: [...pw.dependsOn],
            updatedAt:
              untouched.seq !== idx + 1 ||
              untouched.dependsOn.join(",") !== pw.dependsOn.join(",")
                ? now
                : untouched.updatedAt,
          };
        }
        return {
          id: `wave_${randomUUID().slice(0, 8)}`,
          runId: run.id,
          seq: idx + 1,
          waveKey: pw.waveKey,
          title: pw.title,
          dependsOn: [...pw.dependsOn],
          executionMode: pw.executionMode,
          ...(pw.isolationHint ? { isolationHint: pw.isolationHint } : {}),
          maxConcurrency: pw.maxConcurrency,
          taskItems: [...pw.taskItems],
          allowedScope: [...pw.allowedScope],
          exemplars: [...pw.exemplars],
          negativeCases: [...pw.negativeCases],
          verifyCommands: [...pw.verifyCommands],
          ...(pw.workerTier ? { workerTier: pw.workerTier } : {}),
          ...(pw.shapeReason ? { shapeReason: pw.shapeReason } : {}),
          replanCount: 0,
          status: "pending",
          threadId: null,
          checkpointId: null,
          ...defaultWaveM2Fields(),
          fastGate: null,
          diffGuard: null,
          summary: null,
          createdAt: now,
          updatedAt: now,
        };
      });

      store.replaceRunWaves(run.id, nextWaveRecords);
      store.insertSettledDecision({
        id: `dec_${randomUUID().slice(0, 8)}`,
        runId: run.id,
        topic: `Slice Replan (${targetKey}${isSplit ? ` -> ${rewritten.replacementKeys.join(", ")}` : ""})`,
        decision: isSplit
          ? `Split "${targetKey}" into [${rewritten.replacementKeys.join(", ")}] after diagnosis.`
          : `Revised "${targetKey}" brief${input.workerTier ? ` (workerTier=${input.workerTier})` : ""} after diagnosis.`,
        rationale: diagnosis,
        source: "operator",
        sourceId: targetWave.id,
        decisionClass: "user-directed",
        createdAt: now,
      });

      const firstTargetIdx = nextWaveRecords.findIndex((w) =>
        replacementKeySet.has(w.waveKey || `w${w.seq}`),
      );
      const hasRunningSiblings = runningSiblingThreadIds.size > 0;
      const preservedActiveThreadId =
        run.activeThreadId && runningSiblingThreadIds.has(run.activeThreadId)
          ? run.activeThreadId
          : (Array.from(runningSiblingThreadIds)[0] ?? null);
      const nextStatus: RunRecord["status"] =
        input.autoDispatch === false
          ? hasRunningSiblings
            ? "waiting_agent"
            : "paused"
          : "running";
      store.setRunLastParentNoticeKey(run.id, null);
      store.updateRun({
        ...run,
        stage: "waves",
        status: nextStatus,
        activeThreadId: preservedActiveThreadId,
        currentWaveIndex: firstTargetIdx >= 0 ? firstTargetIdx : run.currentWaveIndex,
        premiseStrikes: 0,
        lastPremiseHash: null,
        blockedReason: null,
        updatedAt: now,
      });
      store.appendEvent({
        runId: run.id,
        kind: "wave.replanned",
        stage: "waves",
        message: isSplit
          ? `Replanned wave "${targetKey}" -> split into ${rewritten.replacementKeys.length} slice(s) [${rewritten.replacementKeys.join(", ")}] (replan #${nextReplanCount}): ${diagnosis.slice(0, 180)}`
          : `Replanned wave "${targetKey}" in-place (replan #${nextReplanCount}${input.workerTier ? `, tier=${input.workerTier}` : ""}): ${diagnosis.slice(0, 180)}`,
        payload: {
          waveId: targetWave.id,
          waveKey: targetKey,
          split: isSplit,
          replacementKeys: rewritten.replacementKeys,
          replanCount: nextReplanCount,
          diagnosis,
        },
      });
      publishRunUpdate(run.id, "wave.replanned");
      if (input.autoDispatch !== false) {
        await driveRunLocked(run.id, { forceDispatch: true });
      }
    });
    return getRunDetail(input.runId);
  }

  // Periodic side-effect liveness sweep & throttled progress heartbeat every 60s (unreffed so tests exit cleanly).
  const livenessTimer = setInterval(() => {
    const activeRuns = store
      .listRuns(30)
      .filter((r) => r.status === "running" || r.status === "waiting_agent");
    for (const r of activeRuns) {
      if (r.stage === "waves" && r.status === "waiting_agent") {
        void withRunLock(r.id, () => probeWaveLivenessForRunLocked(r.id)).catch(() => {});
      }
      // P2-8: Long silent stages (long host gates or sustained worker turns) still emit
      // a throttled 1-line heartbeat once parentProgressHeartbeatMin has elapsed.
      if (r.originThreadId) {
        maybeNotifyOriginParent(r.id, "heartbeat.tick");
      }
    }
  }, 60_000);
  if (typeof livenessTimer.unref === "function") {
    livenessTimer.unref();
  }

  /**
   * P1-R3-2 & P0-R3-1: Shared recovery helper for `advanceRun` and `resumeRun` when resuming
   * from `paused` OR `blocked` during `waves`. Any interrupted `running` wave (e.g., stopped on
   * pause, or stranded after a failed scoped restore) is safely restored (Fail-Closed on restore
   * failure) and reset to `pending` while preserving its original `checkpointId` and `worktreePath`
   * so operator retry after manual cleanup ALWAYS unblocks cleanly without deadlocking.
   */
  async function resetInterruptedRunningWavesForResumeLocked(
    run: RunRecord,
    now: number,
    actionVerb: "advance" | "resume",
  ): Promise<boolean> {
    if (run.stage !== "waves" || (run.status !== "paused" && run.status !== "blocked")) {
      return true;
    }
    const runningWaves = store.listWaves(run.id).filter((w) => w.status === "running");
    if (runningWaves.length === 0) return true;
    const wavesToReset: WaveRecord[] = [];
    for (const w of runningWaves) {
      if (w.isolationMode === "in_place" && !w.worktreePath) {
        const restoreRes = await restoreInPlaceWaveFilesLocked(
          run,
          w,
          `${actionVerb} from ${run.status} for in-place wave ${w.waveKey || `w${w.seq}`}`,
        );
        if (!restoreRes.ok) {
          const reason = `Cannot ${actionVerb} ${run.status} run: failed to restore in-place wave ${w.waveKey || `w${w.seq}`} scoped files (${restoreRes.error ?? "unknown error"}). Clean workspace manually before resuming.`;
          store.updateRun({
            ...run,
            status: "blocked",
            activeThreadId: null,
            blockedReason: reason,
            updatedAt: now,
          });
          publishRunUpdate(run.id, "wave.scope_restore_failed");
          return false;
        }
      }
      wavesToReset.push(w);
    }
    for (const w of wavesToReset) {
      store.upsertWave({
        ...w,
        status: "pending",
        threadId: null,
        stalledAt: null,
        // Preserve original checkpointId (P0-R3-1) and worktreePath; clear in_place mode/hashes.
        ...(w.isolationMode === "in_place" && !w.worktreePath
          ? { isolationMode: null, postSubmitFileHashes: null }
          : {}),
        updatedAt: now,
      });
    }
    return true;
  }

  return {
    hostClient,
    store,
    verifyPendingSpawnNonce,
    getDashboard,
    getRunDetail,
    getThreadSnapshot,
    listProjectChanges,
    listProviderCatalog,
    listAvailableSkills,
    startRun,
    recordPreflight,
    submitPlan,
    approvePlan,
    updatePlanDraft,
    rejectPlan,
    submitWave,
    submitReview,
    disputeFinding,
    upholdFinding,
    waiveFinding,
    approveP0Waiver,
    rejectP0Waiver,
    proposeAmendment,
    decideAmendment,
    async expandWaveScope(input: {
      readonly runId: string;
      readonly waveId?: string;
      readonly waveKey?: string;
      readonly paths: readonly string[];
      readonly reason?: string;
    }): Promise<RunDetail> {
      await withRunLock(input.runId, async () => {
        const run = store.getRun(input.runId);
        if (!run) throw new Error(`Run not found: ${input.runId}`);
        if (run.status === "completed" || run.stage === "completed") {
          throw new Error(`Cannot expand wave scope on completed run: ${input.runId}`);
        }
        const waves = store.listWaves(run.id);
        const rawKey = input.waveId?.trim() || input.waveKey?.trim() || "";
        const targetWave = rawKey
          ? (waves.find((w) => w.id === rawKey || w.waveKey === rawKey) ?? null)
          : (waves[run.currentWaveIndex] ??
            waves.find((w) => w.status === "running") ??
            waves[0] ??
            null);
        if (!targetWave) {
          throw new Error(
            rawKey
              ? `Wave "${rawKey}" not found in run ${run.id}.`
              : `No target wave found in run ${run.id}.`,
          );
        }
        const settings = store.getSettings();
        const project = store.getProject(run.projectKey);
        const validatedPaths = sanitizeAndValidateScopeAdditions({
          run,
          project,
          settings,
          waves,
          targetWave,
          rawPaths: input.paths,
        });
        if (validatedPaths.length === 0) {
          throw new Error("At least one valid repo-relative path is required to expand wave scope.");
        }
        const now = Date.now();
        const existingSet = new Set(targetWave.allowedScope);
        const added = validatedPaths.filter((p) => !existingSet.has(p));
        const updatedWave: WaveRecord = {
          ...targetWave,
          allowedScope: Array.from(new Set([...targetWave.allowedScope, ...validatedPaths])),
          updatedAt: now,
        };
        store.upsertWave(updatedWave);
        store.insertSettledDecision({
          id: `dec_${randomUUID().slice(0, 8)}`,
          runId: run.id,
          topic: `Wave Scope Expansion (${updatedWave.waveKey || `w${updatedWave.seq}`})`,
          decision: `Allowed editing: ${(added.length > 0 ? added : validatedPaths).join(", ")}`,
          rationale: input.reason?.trim() || "Operator expanded wave allowedScope",
          source: "operator",
          sourceId: updatedWave.id,
          decisionClass: "user-directed",
          createdAt: now,
        });
        store.appendEvent({
          runId: run.id,
          kind: "wave.scope_expanded",
          stage: run.stage,
          message: `Operator expanded wave "${updatedWave.waveKey || `w${updatedWave.seq}`}" allowedScope (+[${(added.length > 0 ? added : validatedPaths).join(", ")}]${input.reason?.trim() ? ` — ${input.reason.trim()}` : ""}).`,
          payload: {
            waveId: updatedWave.id,
            waveKey: updatedWave.waveKey,
            addedPaths: added,
            allowedScope: updatedWave.allowedScope,
          },
        });
        publishRunUpdate(run.id, "wave.scope_expanded");
      });
      return getRunDetail(input.runId);
    },
    async updateRunOptions(input: {
      readonly runId: string;
      readonly options: RunOptionsOverride;
    }): Promise<RunDetail> {
      await withRunLock(input.runId, async () => {
        const run = store.getRun(input.runId);
        if (!run) throw new Error(`Run not found: ${input.runId}`);
        if (run.status === "completed" || run.stage === "completed") {
          throw new Error(`Cannot update runtime options on completed run: ${input.runId}`);
        }
        const mergedEfficiency: EfficiencyPatch | undefined = input.options.efficiency
          ? {
              ...(run.optionsOverride?.efficiency ?? {}),
              ...stripUndefinedFields(input.options.efficiency),
            }
          : run.optionsOverride?.efficiency;
        const mergedRaw: RunOptionsOverride = {
          ...(run.optionsOverride ?? {}),
          ...Object.fromEntries(
            Object.entries(input.options).filter(
              ([k, v]) => k !== "efficiency" && v !== undefined,
            ),
          ),
          ...(mergedEfficiency && Object.keys(mergedEfficiency).length > 0
            ? { efficiency: mergedEfficiency }
            : {}),
        };
        const settingsForOpts = store.getSettings();
        const projectForOpts = store.getProject(run.projectKey);
        const clampedFloor = clampRunOptionsAgainstSafetyFloor({
          track: run.track,
          entryMode: run.entryMode ?? "explicit",
          currentTrack: run.track,
          difficultyTier: run.ephemeralProfile?.difficultyTier ?? null,
          optionsOverride: mergedRaw,
          existingOptionsOverride: run.optionsOverride,
          existingProfile: run.ephemeralProfile,
          effectiveFailover: resolveEffectiveFailover(
            settingsForOpts.failover,
            projectForOpts,
            null,
          ),
          effectiveEfficiency: resolveEffectiveEfficiency(
            settingsForOpts.efficiency,
            projectForOpts?.efficiencyOverride,
            null,
          ),
        });
        const merged: RunOptionsOverride = clampedFloor.optionsOverride ?? {};
        const now = Date.now();
        const nextMaxConc = merged.maxWaveConcurrency ?? run.maxWaveConcurrency;
        // P2-6: Only reset effectiveConcurrency when the operator explicitly updates maxWaveConcurrency;
        // updating unrelated options (e.g. maxDurationMin) must preserve any active 429 backoff.
        const nextEffConc =
          input.options.maxWaveConcurrency !== undefined
            ? Math.min(nextMaxConc, merged.maxWaveConcurrency ?? input.options.maxWaveConcurrency)
            : Math.min(run.effectiveConcurrency, nextMaxConc);
        const nextProfile =
          run.ephemeralProfile && clampedFloor.floorClamps.length > 0
            ? {
                ...run.ephemeralProfile,
                floorClamps: Array.from(
                  new Set([...run.ephemeralProfile.floorClamps, ...clampedFloor.floorClamps]),
                ),
                updatedAt: now,
              }
            : run.ephemeralProfile;
        store.updateRun({
          ...run,
          optionsOverride: merged,
          ephemeralProfile: nextProfile,
          maxWaveConcurrency: nextMaxConc,
          effectiveConcurrency: Math.max(1, nextEffConc),
          updatedAt: now,
        });
        store.appendEvent({
          runId: run.id,
          kind: "run.options_updated",
          stage: run.stage,
          message: `Updated per-run options override: ${JSON.stringify(merged)}${clampedFloor.floorClamps.length ? ` (safety floor clamped: ${clampedFloor.floorClamps.join("; ")})` : ""}.`,
          payload: {
            optionsOverride: merged,
            ...(clampedFloor.floorClamps.length > 0
              ? { floorClamps: clampedFloor.floorClamps }
              : {}),
          },
        });
        publishRunUpdate(run.id, "run.options_updated");
      });
      return getRunDetail(input.runId);
    },
    askClarification,
    answerClarification,
    dismissClarification,
    addSettledDecision,
    rollbackWave,
    runGatesNow,
    probeWaveLiveness,
    cleanupWaveWorktree,
    retryFailedWave,
    replanWaveSlice,
    handleTurnFailed,
    handleThreadIdle,
    reconcileOnStartup,
    extractRateLimitResetMs,

    async advanceRun(runId: string, forceDispatch = true): Promise<RunDetail> {
      await withRunLock(runId, async () => {
        const run = store.getRun(runId);
        if (!run) throw new Error(`Run not found: ${runId}`);
        if (hasPendingFindingApproval(run.id) || hasPendingParentOversight(run)) {
          throw new Error(
            hasPendingParentOversight(run)
              ? `Cannot advance run ${run.id} while parent oversight (${run.parentOversightStatus}) is pending. Approve via oversight.approve_milestone / oversight.approve_delivery or request remediation first.`
              : `Cannot advance run ${run.id} while finding arbitration or P0 waiver confirmation is pending. Resolve pending finding(s) first.`,
          );
        }
        if (run.status === "paused" || run.status === "blocked") {
          const now = Date.now();
          const resetOk = await resetInterruptedRunningWavesForResumeLocked(run, now, "advance");
          if (!resetOk) return;
          store.setRunLastParentNoticeKey(run.id, null);
          store.updateRun({
            ...run,
            status: "running",
            premiseStrikes: 0,
            lastPremiseHash: null,
            blockedReason: null,
            updatedAt: now,
          });
        }
        await driveRunLocked(runId, { forceDispatch });
      });
      return getRunDetail(runId);
    },

    async pauseRun(runId: string, reason?: string): Promise<RunDetail> {
      await withRunLock(runId, async () => {
        const run = store.getRun(runId);
        if (!run) throw new Error(`Run not found: ${runId}`);
        if (run.status === "completed" || run.stage === "completed") {
          throw new Error(`Cannot pause completed run: ${runId}`);
        }

        const now = Date.now();
        store.updateRun({
          ...run,
          status: "paused",
          blockedReason: reason?.trim() || "Paused safely by operator (worktrees preserved).",
          updatedAt: now,
        });

        const { attemptedThreads, stoppedCount } = await stopActiveRunThreadsLocked(run);

        store.appendEvent({
          runId: run.id,
          kind: "run.paused",
          stage: run.stage,
          message: `${reason?.trim() || "Paused safely by operator."} Stopped ${stoppedCount}/${attemptedThreads.length} active thread(s); all slice worktrees preserved.`,
          payload: {
            stoppedCount,
            attemptedThreads,
          },
        });
        publishRunUpdate(run.id, "run.paused");
      });
      return getRunDetail(runId);
    },

    async resumeRun(runId: string, resetPremiseStrikes = true): Promise<RunDetail> {
      await withRunLock(runId, async () => {
        const run = store.getRun(runId);
        if (!run) throw new Error(`Run not found: ${runId}`);
        if (run.status === "completed" || run.stage === "completed") {
          throw new Error(`Cannot resume completed run: ${runId}`);
        }
        if (hasPendingFindingApproval(run.id) || hasPendingParentOversight(run)) {
          throw new Error(
            hasPendingParentOversight(run)
              ? `Cannot resume run ${run.id} while parent oversight (${run.parentOversightStatus}) is pending. Approve via oversight.approve_milestone / oversight.approve_delivery or request remediation first.`
              : `Cannot resume run ${run.id} while finding arbitration or P0 waiver confirmation is pending. Resolve pending finding(s) first.`,
          );
        }
        const now = Date.now();
        // When resuming from Pause Safely or a restore-blocked failure during waves, recover and
        // reset interrupted running waves back to pending while keeping checkpointId & worktreePath.
        const resetOk = await resetInterruptedRunningWavesForResumeLocked(run, now, "resume");
        if (!resetOk) return;
        store.setRunLastParentNoticeKey(run.id, null);
        store.updateRun({
          ...run,
          status: "running",
          blockedReason: null,
          ...(resetPremiseStrikes ? { premiseStrikes: 0, lastPremiseHash: null } : {}),
          updatedAt: now,
        });
        store.appendEvent({
          runId: run.id,
          kind: "run.resumed",
          stage: run.stage,
          message: "Run resumed by operator.",
        });
        await driveRunLocked(run.id, { forceDispatch: true });
      });
      return getRunDetail(runId);
    },

    async reopenFinding(input: {
      readonly runId: string;
      readonly findingId: string;
      readonly note?: string;
    }): Promise<RunDetail> {
      await withRunLock(input.runId, async () => {
        const run = store.getRun(input.runId);
        if (!run) throw new Error(`Run not found: ${input.runId}`);
        if (run.status === "completed" || run.stage === "completed") {
          throw new Error(`Cannot reopen finding on completed run: ${input.runId}`);
        }
        const findings = store.listFindings(input.runId);
        const found = findings.find((f) => f.id === input.findingId);
        if (!found) throw new Error(`Finding not found: ${input.findingId}`);
        const now = Date.now();
        const wasPendingApproval =
          found.status === "open" &&
          (found.disputeStatus === "disputed" || found.disputeStatus === "pending_p0_waiver");
        const updated: FindingRecord = {
          ...found,
          status: "open",
          closureProof: null,
          disputeStatus: "none",
          disputeCategory: null,
          disputeEvidence: null,
          disputeRebuttal: null,
          disputeByThreadId: null,
          disputedAt: null,
          arbitrationNote: null,
          pendingWaiverReason: null,
          pendingWaiverByThreadId: null,
          pendingWaiverAt: null,
          updatedAt: now,
        };
        store.upsertFindings([updated]);
        store.deleteSettledDecisionBySourceId(input.runId, found.id);
        store.appendEvent({
          runId: input.runId,
          kind: "finding.reopened",
          stage: run.stage,
          message: `Reopened finding ${found.id}${input.note ? `: ${input.note}` : ""}.`,
        });
        if (wasPendingApproval && run.status === "waiting_approval") {
          const resumeText = `[Spec Harness — Finding Reopened]\nOperator reopened ${found.severity} finding ${found.id} (${found.title})${input.note?.trim() ? `: ${input.note.trim()}` : ""}. Implement the required fix and call \`spec_harness_submit_wave\` when ready.`;
          await maybeAdvanceAfterFindingArbitrationLocked(run.id, now, resumeText);
        }
        publishRunUpdate(input.runId, "finding.reopened");
      });
      return getRunDetail(input.runId);
    },

    updateSettings(settings: GlobalSettings): GlobalSettings {
      const parsed = globalSettingsSchema.parse(settings);
      const rawExternalBase = parsed.externalSpecsBaseDir?.trim() || null;
      if (rawExternalBase && (rawExternalBase.includes("\0") || /[\r\n]/.test(rawExternalBase))) {
        throw new Error("Invalid externalSpecsBaseDir: control characters or NUL bytes are not allowed.");
      }
      const cleanStageSkills = Object.fromEntries(
        MODEL_STAGES.map((st) => [
          st,
          Array.from(
            new Set(
              (parsed.stageSkills[st] ?? [])
                .map((s) => s.trim())
                .filter((s) => s.length > 0 && s !== "spec-harness"),
            ),
          ),
        ]),
      ) as GlobalSettings["stageSkills"];
      const saved = store.saveSettings({
        ...parsed,
        externalSpecsBaseDir: rawExternalBase,
        stageSkills: cleanStageSkills,
      });
      // P1-R1: Re-pin Host Safety Floor on all active strict / high_risk_arch runs so mid-flight
      // global `settings.update` (e.g. switching to `fast` preset) can NEVER weaken them.
      const nowRepin = Date.now();
      for (const activeRun of store.listActiveRuns(200)) {
        if (
          activeRun.track !== "strict" &&
          activeRun.ephemeralProfile?.difficultyTier !== "high_risk_arch" &&
          (activeRun.ephemeralProfile?.ratchets?.length ?? 0) === 0
        ) {
          continue;
        }
        const activeProj = store.getProject(activeRun.projectKey);
        const repinned = clampRunOptionsAgainstSafetyFloor({
          track: activeRun.track,
          entryMode: activeRun.entryMode ?? "explicit",
          currentTrack: activeRun.track,
          difficultyTier: activeRun.ephemeralProfile?.difficultyTier ?? null,
          optionsOverride: activeRun.optionsOverride,
          existingOptionsOverride: activeRun.optionsOverride,
          existingProfile: activeRun.ephemeralProfile,
          effectiveFailover: resolveEffectiveFailover(saved.failover, activeProj, null),
          effectiveEfficiency: resolveEffectiveEfficiency(
            saved.efficiency,
            activeProj?.efficiencyOverride,
            null,
          ),
        });
        if (JSON.stringify(repinned.optionsOverride) !== JSON.stringify(activeRun.optionsOverride)) {
          store.updateRun({
            ...activeRun,
            optionsOverride: repinned.optionsOverride,
            updatedAt: nowRepin,
          });
        }
      }
      publishSettingsUpdate();
      return saved;
    },

    updateProjectConfig(input: {
      readonly projectKey: string;
      readonly defaultEntryMode?: EntryMode | null;
      readonly defaultTrack?: Track | null;
      readonly parallelIsolationOverride?: ParallelIsolationMode | null;
      readonly efficiencyOverride?: EfficiencyPatch | null;
      readonly openspecRoot?: string | null;
      readonly fastGates?: ProjectConfig["fastGates"];
      readonly milestoneGates?: ProjectConfig["milestoneGates"];
      readonly antiGoodhartOverride?: ProjectConfig["antiGoodhartOverride"];
      readonly stageSkillsOverrides?: ProjectConfig["stageSkillsOverrides"];
    }): ProjectConfig {
      const existing = store.getProject(input.projectKey);
      if (!existing) throw new Error(`Project not found: ${input.projectKey}`);
      const cleanEfficiencyOverride =
        input.efficiencyOverride === undefined
          ? undefined
          : input.efficiencyOverride === null
            ? null
            : (() => {
                const cleaned = stripUndefinedFields(input.efficiencyOverride);
                return Object.keys(cleaned).length > 0 ? cleaned : null;
              })();
      const cleanOverrides =
        input.stageSkillsOverrides !== undefined
          ? (Object.fromEntries(
              Object.entries(input.stageSkillsOverrides).map(([st, arr]) => [
                st,
                Array.from(
                  new Set(
                    (arr ?? [])
                      .map((s) => s.trim())
                      .filter((s) => s.length > 0 && s !== "spec-harness"),
                  ),
                ),
              ]),
            ) as ProjectConfig["stageSkillsOverrides"])
          : undefined;
      const cleanOpenspecRoot =
        input.openspecRoot === undefined
          ? undefined
          : input.openspecRoot?.trim() || null;
      if (
        cleanOpenspecRoot &&
        (cleanOpenspecRoot.includes("\0") || /[\r\n]/.test(cleanOpenspecRoot))
      ) {
        throw new Error("Invalid openspecRoot: control characters or NUL bytes are not allowed.");
      }
      const updated: ProjectConfig = {
        ...existing,
        ...(input.defaultEntryMode !== undefined
          ? { defaultEntryMode: input.defaultEntryMode }
          : {}),
        ...(input.defaultTrack !== undefined ? { defaultTrack: input.defaultTrack } : {}),
        ...(input.parallelIsolationOverride !== undefined
          ? { parallelIsolationOverride: input.parallelIsolationOverride }
          : {}),
        ...(cleanEfficiencyOverride !== undefined
          ? { efficiencyOverride: cleanEfficiencyOverride }
          : {}),
        ...(cleanOpenspecRoot !== undefined ? { openspecRoot: cleanOpenspecRoot } : {}),
        ...(input.fastGates !== undefined ? { fastGates: input.fastGates } : {}),
        ...(input.milestoneGates !== undefined ? { milestoneGates: input.milestoneGates } : {}),
        ...(input.antiGoodhartOverride !== undefined
          ? { antiGoodhartOverride: input.antiGoodhartOverride }
          : {}),
        ...(cleanOverrides !== undefined ? { stageSkillsOverrides: cleanOverrides } : {}),
        updatedAt: Date.now(),
      };
      store.upsertProject(updated);
      // P1-R1: Re-pin Host Safety Floor on active strict / high_risk_arch runs in this project.
      const curSettings = store.getSettings();
      const nowProjRepin = Date.now();
      for (const activeRun of store.listActiveRuns(200)) {
        if (activeRun.projectKey !== updated.projectKey) continue;
        if (
          activeRun.track !== "strict" &&
          activeRun.ephemeralProfile?.difficultyTier !== "high_risk_arch" &&
          (activeRun.ephemeralProfile?.ratchets?.length ?? 0) === 0
        ) {
          continue;
        }
        const repinned = clampRunOptionsAgainstSafetyFloor({
          track: activeRun.track,
          entryMode: activeRun.entryMode ?? "explicit",
          currentTrack: activeRun.track,
          difficultyTier: activeRun.ephemeralProfile?.difficultyTier ?? null,
          optionsOverride: activeRun.optionsOverride,
          existingOptionsOverride: activeRun.optionsOverride,
          existingProfile: activeRun.ephemeralProfile,
          effectiveFailover: resolveEffectiveFailover(curSettings.failover, updated, null),
          effectiveEfficiency: resolveEffectiveEfficiency(
            curSettings.efficiency,
            updated.efficiencyOverride,
            null,
          ),
        });
        if (JSON.stringify(repinned.optionsOverride) !== JSON.stringify(activeRun.optionsOverride)) {
          store.updateRun({
            ...activeRun,
            optionsOverride: repinned.optionsOverride,
            updatedAt: nowProjRepin,
          });
        }
      }
      publishSettingsUpdate();
      return updated;
    },

    reorderModelCascade(input: {
      readonly stage: ModelStage;
      readonly orderedIds: readonly string[];
      readonly projectKey?: string | null;
    }) {
      return mutateCascade(input.stage, input.projectKey, (list) =>
        reorderCandidates(list, input.orderedIds),
      );
    },

    upsertModelCandidate(input: {
      readonly stage: ModelStage;
      readonly candidate: ModelCandidate;
      readonly projectKey?: string | null;
    }) {
      return mutateCascade(input.stage, input.projectKey, (list) => {
        const idx = list.findIndex((c) => c.id === input.candidate.id);
        if (idx >= 0) {
          const copy = [...list];
          copy[idx] = input.candidate;
          return copy;
        }
        return [...list, input.candidate];
      });
    },

    toggleModelCandidate(input: {
      readonly stage: ModelStage;
      readonly candidateId: string;
      readonly enabled: boolean;
      readonly projectKey?: string | null;
    }) {
      return mutateCascade(input.stage, input.projectKey, (list) => {
        if (!list.some((c) => c.id === input.candidateId)) {
          throw new Error(
            `Model candidate "${input.candidateId}" not found in stage "${input.stage}".`,
          );
        }
        return list.map((c) =>
          c.id === input.candidateId ? { ...c, enabled: input.enabled } : c,
        );
      });
    },

    removeModelCandidate(input: {
      readonly stage: ModelStage;
      readonly candidateId: string;
      readonly projectKey?: string | null;
    }) {
      return mutateCascade(input.stage, input.projectKey, (list) =>
        list.filter((c) => c.id !== input.candidateId),
      );
    },

    resetModelCooldown(key?: string | null): number {
      const cleared = store.clearModelCooldown(key);
      publishSettingsUpdate();
      return cleared;
    },

    async saveHoldout(input: {
      readonly projectKey: string;
      readonly slot: Omit<HoldoutSlot, "updatedAt">;
    }): Promise<HoldoutSlot> {
      const project = store.getProject(input.projectKey);
      const hostId = project?.hostId ?? (await resolveDefaultHostId());
      const res = await hostClient.call("saveHoldout", input, {
        hostId,
        timeoutMs: 15_000,
      });
      publishSettingsUpdate();
      return res.slot;
    },

    async deleteHoldout(input: {
      readonly projectKey: string;
      readonly holdoutId: string;
    }): Promise<boolean> {
      const project = store.getProject(input.projectKey);
      const hostId = project?.hostId ?? (await resolveDefaultHostId());
      const res = await hostClient.call("deleteHoldout", input, {
        hostId,
        timeoutMs: 15_000,
      });
      publishSettingsUpdate();
      return res.ok;
    },

    async deleteRun(runId: string): Promise<boolean> {
      let deleted = false;
      await withRunLock(runId, async () => {
        const run = store.getRun(runId);
        if (run) {
          // Stop any in-flight managed threads before removing SQLite records so no zombie threads remain.
          await stopActiveRunThreadsLocked(run);
          // Best-effort safe cleanup of clean/merged managed worktrees (dirty/unmerged WIP stays intact).
          const waves = store.listWaves(run.id);
          for (const w of waves) {
            if (!w.worktreePath) continue;
            try {
              await hostClient.call(
                "cleanupSliceWorktree",
                {
                  cwd: run.environmentPath,
                  worktreePath: w.worktreePath,
                  branchName: w.branchName,
                  force: false,
                },
                { hostId: run.hostId, timeoutMs: 20_000 },
              );
            } catch {
              // Ignore host offline / dirty worktree retention during deletion
            }
          }
        }
        deleted = store.deleteRun(runId);
        if (deleted) {
          for (const key of Array.from(sentAdvisoryNoticeKeys)) {
            if (key.startsWith(`advisory:${runId}:`)) {
              sentAdvisoryNoticeKeys.delete(key);
            }
          }
          publishRunUpdate(runId, "run.deleted");
        }
      });
      return deleted;
    },

    async switchNextModel(input: {
      readonly runId: string;
      readonly reason?: string;
    }): Promise<RunDetail> {
      await withRunLock(input.runId, async () => {
        let run = store.getRun(input.runId);
        if (!run) throw new Error(`Run not found: ${input.runId}`);
        if (run.status === "completed") {
          throw new Error("Run is already completed.");
        }
        if (
          run.status === "waiting_approval" ||
          hasPendingFindingApproval(run.id) ||
          hasPendingParentOversight(run)
        ) {
          throw new Error(
            `Cannot switch model while run ${run.id} is awaiting approval or pending finding arbitration / P0 waiver / parent oversight. Resolve pending approval(s) first.`,
          );
        }
        const modelStage = run.activeModelStage ?? stageToModelStage(run.stage);
        if (!modelStage) {
          throw new Error(
            `Stage "${run.stage}" runs on Host and does not use a model thread.`,
          );
        }

        const settings = store.getSettings();
        const project = store.getProject(run.projectKey);
        const cascades = resolveEffectiveCascades(settings.cascades, project);
        const catalogResult = await fetchLiveCatalog(run.hostId);
        if (!catalogResult.ok) {
          throw new Error(
            `无法切换模型 (catalog_unavailable)：实时 Provider 目录加载失败 (${catalogResult.error ?? "unknown error"})。`,
          );
        }
        const catalog = catalogResult.providers;

        const excludeIds = new Set<string>(run.attemptedCandidateIds ?? []);
        if (run.activeCandidateId) excludeIds.add(run.activeCandidateId);

        const lastWorkerSignature =
          run.lastWorkerProviderId && run.lastWorkerModel
            ? makeModelSignature(run.lastWorkerProviderId, run.lastWorkerModel)
            : null;

        let picked = selectModelCandidate({
          stage: modelStage,
          hostId: run.hostId,
          cascades,
          healthRecords: store.listModelHealth(),
          catalog,
          excludeCandidateIds: excludeIds,
          lastWorkerSignature,
          heterogeneousReview: settings.failover.heterogeneousReview,
          now: Date.now(),
        });

        // If all non-current candidates were already attempted earlier, wrap around excluding only activeCandidateId
        if (!picked.candidate && run.activeCandidateId) {
          picked = selectModelCandidate({
            stage: modelStage,
            hostId: run.hostId,
            cascades,
            healthRecords: store.listModelHealth(),
            catalog,
            excludeCandidateIds: new Set([run.activeCandidateId]),
            lastWorkerSignature,
            heterogeneousReview: settings.failover.heterogeneousReview,
            now: Date.now(),
          });
        }

        if (!picked.candidate) {
          throw new Error(
            `当前阶段 (${modelStage}) 没有可切换的下一候选模型，请先在模型池添加备选或解冻冷却中的模型。`,
          );
        }

        const nextCandidate = picked.candidate;
        const reason =
          input.reason?.trim() || "Operator manually switched to next model candidate";
        const attempted = new Set<string>(run.attemptedCandidateIds ?? []);
        if (run.activeCandidateId) attempted.add(run.activeCandidateId);
        attempted.add(nextCandidate.id);

        const sameProvider =
          Boolean(run.activeThreadId) &&
          run.activeProviderId === nextCandidate.providerId;
        const isWorkerStage = run.stage === "waves" || run.stage === "remediation";

        if (sameProvider && run.activeThreadId) {
          const sameThreadId = run.activeThreadId;
          const isEscalationStage =
            modelStage === "worker_strong" || modelStage === "remediation";
          const modelChanged = nextCandidate.model !== run.activeModel;
          const compactFirst =
            nextCandidate.compactOnSwitch !== undefined
              ? Boolean(nextCandidate.compactOnSwitch)
              : Boolean(settings.failover.compactOnSameProviderSwitch) ||
                (isEscalationStage && modelChanged);
          await sendSameProviderSwitch({
            threadId: sameThreadId,
            candidate: nextCandidate,
            permissionMode: picked.resolvedPermissionMode,
            compactFirst,
            prompt: `[Spec Harness — Manual Same-Provider Model Switch]\nOperator switched this thread to \`${nextCandidate.model}\` (${reason}). Continue seamlessly from the existing conversation context and call the required \`spec_harness_*\` tool when finished.`,
          });
          run = {
            ...run,
            status: "waiting_agent",
            activeModelStage: modelStage,
            activeCandidateId: nextCandidate.id,
            activeProviderId: nextCandidate.providerId,
            activeModel: nextCandidate.model,
            attemptedCandidateIds: Array.from(attempted),
            lastWorkerProviderId: isWorkerStage
              ? nextCandidate.providerId
              : run.lastWorkerProviderId,
            lastWorkerModel: isWorkerStage ? nextCandidate.model : run.lastWorkerModel,
            blockedReason: null,
            updatedAt: Date.now(),
          };
          store.updateRun(run);
          syncActiveReviewVoteOnSwitch({
            run,
            previousThreadId: sameThreadId,
            nextThreadId: sameThreadId,
            nextCandidate,
          });
          if (run.stage === "waves") {
            const activeWave =
              store.findRunningWaveByThread(sameThreadId) ??
              store.listWaves(run.id)[run.currentWaveIndex] ??
              null;
            if (activeWave) {
              store.upsertWave({
                ...activeWave,
                activeCandidateId: nextCandidate.id,
                activeProviderId: nextCandidate.providerId,
                activeModel: nextCandidate.model,
                attemptedCandidateIds: Array.from(
                  new Set([...(activeWave.attemptedCandidateIds ?? []), nextCandidate.id]),
                ),
                lastActivityAt: Date.now(),
                stalledAt: null,
                updatedAt: Date.now(),
              });
            }
          }
          store.appendEvent({
            runId: run.id,
            kind: "failover.manual",
            stage: run.stage,
            message: `Manual same-provider switch to ${nextCandidate.providerId}/${nextCandidate.model} on thread ${run.activeThreadId}.`,
            payload: {
              threadId: run.activeThreadId,
              toProviderId: nextCandidate.providerId,
              toModel: nextCandidate.model,
              mode: "same_provider",
            },
          });
          publishRunUpdate(run.id, "failover.manual");
          return;
        }

        let transcriptDigest = "";
        if (run.activeThreadId) {
          try {
            const out = await bb.sdk.threads.output({ threadId: run.activeThreadId });
            transcriptDigest = typeof out.output === "string" ? out.output : "";
          } catch {
            transcriptDigest = "";
          }
        }

        const waves = store.listWaves(run.id);
        const activeWave =
          (run.activeThreadId ? store.findRunningWaveByThread(run.activeThreadId) : null) ??
          waves[run.currentWaveIndex] ??
          waves[0] ??
          null;
        const switchCwd =
          run.stage === "waves" && activeWave?.worktreePath
            ? activeWave.worktreePath
            : run.environmentPath;
        const switchBaseSha =
          run.stage === "waves" && activeWave?.worktreePath
            ? activeWave.baseSha
            : run.baseSha;

        let gitStatusShort: string | null = null;
        let gitDiffStat: string | null = null;
        try {
          const diff = await hostClient.call(
            "readDiff",
            {
              cwd: switchCwd,
              baseSha: switchBaseSha,
              maxBytes: 16_000,
            },
            { hostId: run.hostId, timeoutMs: 30_000 },
          );
          gitStatusShort = diff.statusShort;
          gitDiffStat = diff.stat;
        } catch {
          gitStatusShort = null;
        }

        const previousThreadId = run.activeThreadId ?? "none";
        const capsule = buildHandoffCapsule({
          run,
          wave: activeWave,
          previousThreadId,
          previousProviderId: run.activeProviderId,
          previousModel: run.activeModel,
          failureReason: reason,
          inputAccepted: true,
          transcriptDigest,
          gitStatusShort,
          gitDiffStat,
          maxTranscriptChars: settings.failover.handoffTranscriptMaxChars,
        });

        const newThreadId = await spawnStageThread({
          run,
          candidate: nextCandidate,
          permissionMode: picked.resolvedPermissionMode,
          prompt: capsule,
          title: `[SH:${run.changeId}] Switch -> ${nextCandidate.providerId}/${nextCandidate.model}`,
          worktreePath: run.stage === "waves" ? (activeWave?.worktreePath ?? null) : null,
          waveId: run.stage === "waves" ? (activeWave?.id ?? null) : null,
        });
        run = store.getRun(run.id) ?? run;

        run = {
          ...run,
          status: "waiting_agent",
          activeThreadId: newThreadId,
          activeModelStage: modelStage,
          activeCandidateId: nextCandidate.id,
          activeProviderId: nextCandidate.providerId,
          activeModel: nextCandidate.model,
          attemptedCandidateIds: Array.from(attempted),
          lastWorkerProviderId: isWorkerStage
            ? nextCandidate.providerId
            : run.lastWorkerProviderId,
          lastWorkerModel: isWorkerStage ? nextCandidate.model : run.lastWorkerModel,
          blockedReason: null,
          updatedAt: Date.now(),
        };
        store.updateRun(run);
        syncActiveReviewVoteOnSwitch({
          run,
          previousThreadId: previousThreadId === "none" ? null : previousThreadId,
          nextThreadId: newThreadId,
          nextCandidate,
        });
        if (run.stage === "waves" && activeWave) {
          store.upsertWave({
            ...activeWave,
            threadId: newThreadId,
            activeCandidateId: nextCandidate.id,
            activeProviderId: nextCandidate.providerId,
            activeModel: nextCandidate.model,
            attemptedCandidateIds: Array.from(
              new Set([...(activeWave.attemptedCandidateIds ?? []), nextCandidate.id]),
            ),
            lastActivityAt: Date.now(),
            stalledAt: null,
            updatedAt: Date.now(),
          });
        }
        store.appendEvent({
          runId: run.id,
          kind: "failover.manual",
          stage: run.stage,
          message: `Manual cross-provider handoff to ${nextCandidate.providerId}/${nextCandidate.model} (new thread: ${newThreadId}).`,
          payload: {
            previousThreadId,
            newThreadId,
            toProviderId: nextCandidate.providerId,
            toModel: nextCandidate.model,
            mode: "cross_provider",
          },
        });
        publishRunUpdate(run.id, "failover.manual");
      });
      return getRunDetail(input.runId);
    },

    async copyModelCascade(input: {
      readonly fromStage: ModelStage;
      readonly toStage: ModelStage;
      readonly projectKey?: string | null;
    }) {
      const settings = store.getSettings();
      const project = input.projectKey ? store.getProject(input.projectKey) : null;
      const effective = resolveEffectiveCascades(settings.cascades, project);
      const source = effective[input.fromStage] ?? [];
      const cloned: ModelCandidate[] = source.map((c, idx) => ({
        ...c,
        id: `mc_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      }));
      return mutateCascade(input.toStage, input.projectKey, () => cloned);
    },

    resetProjectCascadeOverride(input: {
      readonly projectKey: string;
      readonly stage?: ModelStage | null;
    }): { readonly settings: GlobalSettings; readonly project: ProjectConfig } {
      const settings = store.getSettings();
      const project = store.getProject(input.projectKey);
      if (!project) throw new Error(`Project not found: ${input.projectKey}`);
      const nextOverrides = { ...project.cascadeOverrides };
      if (input.stage) {
        delete nextOverrides[input.stage];
      } else {
        for (const k of Object.keys(nextOverrides) as ModelStage[]) {
          delete nextOverrides[k];
        }
      }
      const updatedProject: ProjectConfig = {
        ...project,
        cascadeOverrides: nextOverrides,
        updatedAt: Date.now(),
      };
      store.upsertProject(updatedProject);
      publishSettingsUpdate();
      return { settings, project: updatedProject };
    },

    async seedRecommendedCascades(input: {
      readonly hostId?: string | null;
      readonly projectKey?: string | null;
      readonly overwrite?: boolean;
    }): Promise<{
      readonly settings: GlobalSettings;
      readonly project: ProjectConfig | null;
      readonly seededCount: number;
      readonly summary: string;
    }> {
      const catalogRes = await listProviderCatalog(input.hostId);
      const availableProviders = catalogRes.providers.filter(
        (p) => p.available && p.models.length > 0,
      );
      if (availableProviders.length === 0) {
        throw new Error(
          "当前 Host 上未发现可用且包含模型的 Provider，请先在 BB 中登录或启用至少一个供应商。",
        );
      }

      // Pick default model from up to 3 distinct available providers first, then secondary models if only 1 provider.
      const pickedEntries: Array<{
        readonly providerId: string;
        readonly model: string;
        readonly reasoningLevel?: string;
      }> = [];
      for (const provider of availableProviders) {
        const primary =
          provider.models.find((m) => m.isDefault) ?? provider.models[0];
        if (!primary) continue;
        pickedEntries.push({
          providerId: provider.providerId,
          model: primary.model,
          ...(primary.defaultReasoningLevel
            ? { reasoningLevel: primary.defaultReasoningLevel }
            : {}),
        });
        if (pickedEntries.length >= 3) break;
      }
      if (pickedEntries.length === 1 && availableProviders[0]) {
        const provider = availableProviders[0];
        for (const m of provider.models) {
          if (pickedEntries.some((p) => p.model === m.model)) continue;
          pickedEntries.push({
            providerId: provider.providerId,
            model: m.model,
            ...(m.defaultReasoningLevel
              ? { reasoningLevel: m.defaultReasoningLevel }
              : {}),
          });
          if (pickedEntries.length >= 2) break;
        }
      }

      const makeCandidates = (
        entries: typeof pickedEntries,
        tag: string,
      ): ModelCandidate[] =>
        entries.map((entry, idx) => ({
          id: `mc_seed_${tag}_${idx}_${Date.now().toString(36)}`,
          providerId: entry.providerId,
          model: entry.model,
          ...(entry.reasoningLevel ? { reasoningLevel: entry.reasoningLevel } : {}),
          enabled: true,
        }));

      const firstPicked = pickedEntries[0];
      const rotatedForReview =
        pickedEntries.length > 1 && firstPicked
          ? [...pickedEntries.slice(1), firstPicked]
          : pickedEntries;

      const workerList = makeCandidates(pickedEntries, "worker");
      const reviewList = makeCandidates(rotatedForReview, "review");
      const specReviewList = makeCandidates(rotatedForReview, "spec");

      const settings = store.getSettings();
      const overwrite = Boolean(input.overwrite);

      if (input.projectKey) {
        const project = store.getProject(input.projectKey);
        if (!project) throw new Error(`Project not found: ${input.projectKey}`);
        const nextOverrides = { ...project.cascadeOverrides };
        let seededCount = 0;
        if (overwrite || !nextOverrides.worker?.length) {
          nextOverrides.worker = workerList;
          seededCount += workerList.length;
        }
        if (overwrite || !nextOverrides.diff_review?.length) {
          nextOverrides.diff_review = reviewList;
          seededCount += reviewList.length;
        }
        if (overwrite || !nextOverrides.spec_review?.length) {
          nextOverrides.spec_review = specReviewList;
          seededCount += specReviewList.length;
        }
        const updatedProject: ProjectConfig = {
          ...project,
          cascadeOverrides: nextOverrides,
          updatedAt: Date.now(),
        };
        store.upsertProject(updatedProject);
        publishSettingsUpdate();
        return {
          settings,
          project: updatedProject,
          seededCount,
          summary: `已为项目初始化主实现 (${workerList.length}) 与异构审查 (${reviewList.length}) 候选模型队列（其余阶段默认继承主实现队列）。`,
        };
      }

      const nextCascades: StageModelCascades = { ...settings.cascades };
      let seededCount = 0;
      if (overwrite || nextCascades.worker.length === 0) {
        nextCascades.worker = workerList;
        seededCount += workerList.length;
      }
      if (overwrite || nextCascades.diff_review.length === 0) {
        nextCascades.diff_review = reviewList;
        seededCount += reviewList.length;
      }
      if (overwrite || nextCascades.spec_review.length === 0) {
        nextCascades.spec_review = specReviewList;
        seededCount += specReviewList.length;
      }
      const saved = store.saveSettings({
        ...settings,
        cascades: nextCascades,
      });
      publishSettingsUpdate();
      return {
        settings: saved,
        project: null,
        seededCount,
        summary: `已根据本机在线 Provider 初始化主实现 (${workerList.length}) 与异构审查 (${reviewList.length}) 推荐队列（其余阶段默认继承主实现队列）。`,
      };
    },

    async getProjectWorkspaceInfo(input: {
      readonly bbProjectId?: string | null;
      readonly projectKey?: string | null;
    }): Promise<{
      readonly project: ProjectConfig;
      readonly holdouts: HoldoutSlot[];
      readonly effectiveCascades: StageModelCascades;
      readonly effectiveStageSkills: StageSkillsConfig;
      readonly detectedGates: DetectedGateSuggestion[];
      readonly openspecDetected: boolean;
      readonly openspecCliAvailable: boolean;
      readonly openspecRoot: string | null;
      readonly specLocation: SpecLocation;
      readonly isExternalSpec: boolean;
      readonly changes: OpenSpecChangeInfo[];
    }> {
      const settings = store.getSettings();
      let project: ProjectConfig | null = input.projectKey
        ? store.getProject(input.projectKey)
        : null;
      let hostId: string | null = project?.hostId ?? null;
      let workspacePath: string | null = project?.workspacePath ?? null;
      let openspecDetected = false;
      let openspecCliAvailable = false;

      const targetBbProjectId = input.bbProjectId ?? project?.bbProjectId ?? null;
      if (targetBbProjectId) {
        try {
          const resolved = await resolveProjectContext({
            bbProjectId: targetBbProjectId,
          });
          project = resolved.project;
          hostId = resolved.hostId;
          workspacePath = resolved.environmentPath;
          openspecDetected = resolved.openspecDetected;
          openspecCliAvailable = resolved.openspecCliAvailable;
        } catch (err) {
          if (!project) throw err;
        }
      }
      if (!project) {
        throw new Error("Project could not be resolved; select a valid BB project.");
      }

      const resolvedHostId = hostId ?? (await resolveDefaultHostId());
      let holdouts: HoldoutSlot[] = [];
      try {
        const res = await hostClient.call(
          "listHoldouts",
          { projectKey: project.projectKey },
          { hostId: resolvedHostId, timeoutMs: 10_000 },
        );
        holdouts = res.slots;
      } catch {
        holdouts = [];
      }

      let detectedGates: DetectedGateSuggestion[] = [];
      let changes: OpenSpecChangeInfo[] = [];
      let resolvedOpenspecRoot: string | null = project.openspecRoot ?? null;
      let specLocation: SpecLocation = "external_managed";
      let isExternalSpec = true;
      if (workspacePath) {
        try {
          const detected = await hostClient.call(
            "detectProjectGates",
            { cwd: workspacePath },
            { hostId: resolvedHostId, timeoutMs: 10_000 },
          );
          detectedGates = detected.suggestions;
        } catch {
          detectedGates = [];
        }
        try {
          const listed = await hostClient.call(
            "listOpenSpecChanges",
            buildOpenSpecHostInput(workspacePath, project),
            { hostId: resolvedHostId, timeoutMs: 10_000 },
          );
          changes = listed.changes;
          resolvedOpenspecRoot = listed.openspecRoot ?? resolvedOpenspecRoot;
          specLocation = listed.specLocation ?? specLocation;
          isExternalSpec = listed.isExternalSpec ?? specLocation !== "in_repo";
          if (listed.openspecExists || isExternalSpec) openspecDetected = true;
        } catch {
          changes = [];
        }
      }

      return {
        project,
        holdouts,
        effectiveCascades: resolveEffectiveCascades(settings.cascades, project),
        effectiveStageSkills: resolveEffectiveStageSkills(settings.stageSkills, project),
        detectedGates,
        openspecDetected,
        openspecCliAvailable,
        openspecRoot: resolvedOpenspecRoot,
        specLocation,
        isExternalSpec,
        changes,
      };
    },

    async createOpenSpecChange(input: {
      readonly bbProjectId: string;
      readonly environmentId?: string | null;
      readonly changeId: string;
      readonly title?: string;
      readonly proposal?: string;
      readonly design?: string;
      readonly tasks?: string;
      readonly specFiles?: Readonly<Record<string, string>>;
      readonly overwrite?: boolean;
    }) {
      const resolved = await resolveProjectContext({
        bbProjectId: input.bbProjectId,
        environmentId: input.environmentId,
      });
      const res = await hostClient.call(
        "createOpenSpecChange",
        {
          ...buildOpenSpecHostInput(resolved.environmentPath, resolved.project),
          projectKey: resolved.project.projectKey,
          changeId: input.changeId,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.proposal !== undefined ? { proposal: input.proposal } : {}),
          ...(input.design !== undefined ? { design: input.design } : {}),
          ...(input.tasks !== undefined ? { tasks: input.tasks } : {}),
          ...(input.specFiles !== undefined ? { specFiles: { ...input.specFiles } } : {}),
          ...(input.overwrite !== undefined ? { overwrite: input.overwrite } : {}),
        },
        { hostId: resolved.hostId, timeoutMs: 20_000 },
      );
      publishSettingsUpdate();
      return {
        projectKey: resolved.project.projectKey,
        ...res,
      };
    },

    async readOpenSpecChange(input: {
      readonly bbProjectId: string;
      readonly environmentId?: string | null;
      readonly changeId: string;
    }) {
      const resolved = await resolveProjectContext({
        bbProjectId: input.bbProjectId,
        environmentId: input.environmentId,
      });
      const res = await hostClient.call(
        "readOpenSpecChange",
        {
          ...buildOpenSpecHostInput(resolved.environmentPath, resolved.project),
          changeId: input.changeId,
        },
        { hostId: resolved.hostId, timeoutMs: 20_000 },
      );
      return {
        projectKey: resolved.project.projectKey,
        ...res,
      };
    },

    async updateOpenSpecFile(input: {
      readonly bbProjectId: string;
      readonly environmentId?: string | null;
      readonly changeId: string;
      readonly relativePath: string;
      readonly content: string;
    }) {
      const resolved = await resolveProjectContext({
        bbProjectId: input.bbProjectId,
        environmentId: input.environmentId,
      });
      const res = await hostClient.call(
        "updateOpenSpecFile",
        {
          ...buildOpenSpecHostInput(resolved.environmentPath, resolved.project),
          projectKey: resolved.project.projectKey,
          changeId: input.changeId,
          relativePath: input.relativePath,
          content: input.content,
        },
        { hostId: resolved.hostId, timeoutMs: 20_000 },
      );
      return {
        projectKey: resolved.project.projectKey,
        ...res,
      };
    },

    async validateOpenSpecChange(input: {
      readonly bbProjectId: string;
      readonly environmentId?: string | null;
      readonly changeId: string;
    }) {
      const resolved = await resolveProjectContext({
        bbProjectId: input.bbProjectId,
        environmentId: input.environmentId,
      });
      return hostClient.call(
        "validateOpenSpec",
        {
          ...buildOpenSpecHostInput(resolved.environmentPath, resolved.project),
          changeId: input.changeId,
        },
        { hostId: resolved.hostId, timeoutMs: 90_000 },
      );
    },

    async archiveOpenSpecChange(input: {
      readonly bbProjectId: string;
      readonly environmentId?: string | null;
      readonly changeId: string;
    }) {
      const resolved = await resolveProjectContext({
        bbProjectId: input.bbProjectId,
        environmentId: input.environmentId,
      });
      const res = await hostClient.call(
        "archiveOpenSpec",
        {
          ...buildOpenSpecHostInput(resolved.environmentPath, resolved.project),
          changeId: input.changeId,
        },
        { hostId: resolved.hostId, timeoutMs: 120_000 },
      );
      publishSettingsUpdate();
      return res;
    },

    async listHoldoutsForProject(projectKey: string): Promise<HoldoutSlot[]> {
      const project = store.getProject(projectKey);
      const hostId = project?.hostId ?? (await resolveDefaultHostId());
      const res = await hostClient.call(
        "listHoldouts",
        { projectKey },
        { hostId, timeoutMs: 15_000 },
      );
      return res.slots;
    },

    async detectProjectGatesForProject(input: {
      readonly bbProjectId: string;
      readonly environmentId?: string | null;
    }): Promise<{
      readonly projectKey: string;
      readonly suggestions: DetectedGateSuggestion[];
    }> {
      const resolved = await resolveProjectContext(input);
      const res = await hostClient.call(
        "detectProjectGates",
        { cwd: resolved.environmentPath },
        { hostId: resolved.hostId, timeoutMs: 15_000 },
      );
      return {
        projectKey: resolved.project.projectKey,
        suggestions: res.suggestions,
      };
    },

    async getRunWorkspacePreview(runId: string): Promise<RunWorkspacePreview> {
      const run = store.getRun(runId);
      if (!run) throw new Error(`Run not found: ${runId}`);
      const project = store.getProject(run.projectKey);

      let changeInfo: OpenSpecChangeInfo | null = null;
      let resolvedOpenspecRoot: string | null = run.openspecRoot ?? project?.openspecRoot ?? null;
      let specLocation: SpecLocation | null = run.specLocation ?? null;
      let isExternalSpec =
        specLocation === "external_managed" || specLocation === "external_custom";
      try {
        const listed = await hostClient.call(
          "listOpenSpecChanges",
          buildOpenSpecHostInput(run.environmentPath, project, {
            projectKey: run.projectKey,
            openspecRoot: run.openspecRoot ?? project?.openspecRoot ?? null,
          }),
          { hostId: run.hostId, timeoutMs: 10_000 },
        );
        resolvedOpenspecRoot = listed.openspecRoot ?? resolvedOpenspecRoot;
        specLocation = listed.specLocation ?? specLocation;
        isExternalSpec = listed.isExternalSpec ?? isExternalSpec;
        changeInfo = listed.changes.find((c) => c.id === run.changeId) ?? null;
      } catch {
        changeInfo = null;
      }

      let diffStat = "";
      let statusShort = "";
      let changedFiles: string[] = [];
      let deletedFiles: string[] = [];
      let truncated = false;
      try {
        const diff = await hostClient.call(
          "readDiff",
          {
            cwd: run.environmentPath,
            baseSha: run.baseSha,
            maxBytes: 32_000,
          },
          { hostId: run.hostId, timeoutMs: 15_000 },
        );
        diffStat = diff.stat;
        statusShort = diff.statusShort;
        changedFiles = diff.changedFiles;
        deletedFiles = diff.deletedFiles;
        truncated = diff.truncated;
      } catch {
        // Leave empty preview if workspace is unreachable
      }

      return {
        changeId: run.changeId,
        openspecRoot: resolvedOpenspecRoot,
        specLocation,
        isExternalSpec,
        changeInfo,
        diffStat,
        statusShort,
        changedFiles,
        deletedFiles,
        truncated,
      };
    },

    async addParentReviewFocus(input: {
      readonly runId: string;
      readonly items: readonly string[];
      readonly note?: string;
      readonly callerSource?: "human_ui" | "agent_tool" | "cli";
    }): Promise<RunDetail> {
      await withRunLock(input.runId, async () => {
        const run = store.getRun(input.runId);
        if (!run) throw new Error(`Run not found: ${input.runId}`);
        if (run.status === "completed" || run.stage === "completed") {
          throw new Error(`Cannot add review focus on completed run: ${input.runId}`);
        }
        const cleaned = input.items
          .map((item) => item.trim().replace(/\s+/g, " "))
          .filter((item) => item.length >= 4);
        if (cleaned.length === 0) {
          throw new Error("At least one non-empty architectural focus item (>=4 chars) is required.");
        }
        const existing = run.parentReviewFocus ?? [];
        const merged = Array.from(new Set([...existing, ...cleaned])).slice(0, 30);
        const now = Date.now();
        store.updateRun({
          ...run,
          parentReviewFocus: merged,
          ...(input.note?.trim() ? { parentOversightNote: input.note.trim() } : {}),
          parentOversightUpdatedAt: now,
          updatedAt: now,
        });
        store.appendEvent({
          runId: run.id,
          kind: "oversight.focus_added",
          stage: run.stage,
          message: `Parent oversight pinned ${cleaned.length} architectural audit focus item(s) (total: ${merged.length}).`,
          payload: {
            addedCount: cleaned.length,
            totalCount: merged.length,
            items: cleaned,
            callerSource: input.callerSource ?? "agent_tool",
          },
        });
        publishRunUpdate(run.id, "oversight.focus_added");
      });
      return getRunDetail(input.runId);
    },

    async approveParentMilestone(input: {
      readonly runId: string;
      readonly note?: string;
      readonly reviewFocus?: readonly string[];
      readonly callerSource?: "human_ui" | "agent_tool" | "cli";
    }): Promise<RunDetail> {
      await withRunLock(input.runId, async () => {
        const run = store.getRun(input.runId);
        if (!run) throw new Error(`Run not found: ${input.runId}`);
        if (run.status === "completed" || run.stage === "completed") {
          throw new Error(`Run ${run.id} is already completed.`);
        }
        if (run.parentOversightStatus !== "awaiting_milestone_review") {
          throw new Error(
            `Run ${run.id} is not awaiting milestone architectural review (current parentOversightStatus=${run.parentOversightStatus ?? "none"}).`,
          );
        }
        const now = Date.now();
        const extraFocus = (input.reviewFocus ?? [])
          .map((item) => item.trim().replace(/\s+/g, " "))
          .filter((item) => item.length >= 4);
        const mergedFocus = Array.from(new Set([...(run.parentReviewFocus ?? []), ...extraFocus])).slice(
          0,
          30,
        );
        const note = input.note?.trim() || "Architectural milestone review approved.";
        store.setRunLastParentNoticeKey(run.id, null);
        store.updateRun({
          ...run,
          status: "running",
          parentOversightStatus: "milestone_approved",
          parentReviewFocus: mergedFocus,
          parentOversightNote: note,
          parentOversightUpdatedAt: now,
          blockedReason: null,
          updatedAt: now,
        });
        store.appendEvent({
          runId: run.id,
          kind: "oversight.milestone_approved",
          stage: run.stage,
          message: `Parent oversight approved milestone architecture (${extraFocus.length} focus item(s) pinned): ${note}`,
          payload: {
            note,
            focusAdded: extraFocus.length,
            callerSource: input.callerSource ?? "agent_tool",
          },
        });
        publishRunUpdate(run.id, "oversight.milestone_approved");
        await driveRunLocked(run.id, { forceDispatch: true });
      });
      return getRunDetail(input.runId);
    },

    async approveParentDelivery(input: {
      readonly runId: string;
      readonly note?: string;
      readonly callerSource?: "human_ui" | "agent_tool" | "cli";
      readonly callerThreadId?: string | null;
    }): Promise<RunDetail> {
      await withRunLock(input.runId, async () => {
        const run = store.getRun(input.runId);
        if (!run) throw new Error(`Run not found: ${input.runId}`);
        if (run.status === "completed" || run.stage === "completed") {
          throw new Error(`Run ${run.id} is already completed.`);
        }
        if (run.parentOversightStatus !== "awaiting_delivery_signoff") {
          throw new Error(
            `Run ${run.id} is not awaiting final delivery sign-off (current parentOversightStatus=${run.parentOversightStatus ?? "none"}).`,
          );
        }
        const findings = store.listFindings(run.id);
        if (hasBlockingFindings(findings)) {
          throw new Error(
            `Fail-Closed: cannot approve delivery sign-off on run ${run.id} while open P0/P1 findings remain.`,
          );
        }
        const now = Date.now();
        const note = input.note?.trim() || "Final delivery sign-off approved.";
        store.setRunLastParentNoticeKey(run.id, null);
        store.updateRun({
          ...run,
          status: "running",
          parentOversightStatus: "delivery_approved",
          parentOversightNote: note,
          parentOversightUpdatedAt: now,
          blockedReason: null,
          updatedAt: now,
        });
        store.appendEvent({
          runId: run.id,
          kind: "oversight.delivery_approved",
          stage: run.stage,
          message: `Parent oversight signed off final delivery: ${note}`,
          payload: {
            note,
            callerSource: input.callerSource ?? "agent_tool",
          },
        });
        publishRunUpdate(run.id, "oversight.delivery_approved");
        const suppressSelfCompletedEcho = Boolean(
          run.originThreadId &&
            input.callerThreadId &&
            input.callerThreadId === run.originThreadId,
        );
        try {
          if (suppressSelfCompletedEcho) {
            suppressCompletedEchoRunIds.add(run.id);
          }
          await driveRunLocked(run.id, { forceDispatch: true });
        } finally {
          suppressCompletedEchoRunIds.delete(run.id);
        }
      });
      return getRunDetail(input.runId);
    },

    async requestParentRemediation(input: {
      readonly runId: string;
      readonly findings: ReadonlyArray<{
        readonly severity: "P0" | "P1";
        readonly dimension?: FindingDimension;
        readonly file?: string | null;
        readonly line?: number | null;
        readonly title: string;
        readonly detail: string;
        readonly fix?: string;
      }>;
      readonly summary?: string;
      readonly callerSource?: "human_ui" | "agent_tool" | "cli";
    }): Promise<RunDetail> {
      await withRunLock(input.runId, async () => {
        const run = store.getRun(input.runId);
        if (!run) throw new Error(`Run not found: ${input.runId}`);
        if (run.status === "completed" || run.stage === "completed") {
          throw new Error(`Cannot request remediation on completed run: ${input.runId}`);
        }
        if (!input.findings || input.findings.length === 0) {
          throw new Error("At least one concrete P0/P1 finding is required to request remediation.");
        }
        const now = Date.now();
        const createdIds: string[] = [];
        const createdFindings: FindingRecord[] = [];
        const focusEntries: string[] = [];
        for (const item of input.findings) {
          const title = item.title.trim();
          const detail = item.detail.trim();
          if (!title || !detail) continue;
          const dimension: FindingDimension = item.dimension ?? "convergence";
          const severity: FindingSeverity = item.severity;
          const file = item.file?.trim() || null;
          const line = typeof item.line === "number" && item.line > 0 ? Math.floor(item.line) : null;
          const id = `fnd_${randomUUID().slice(0, 8)}`;
          const chainKey = normalizeChainKey({ dimension, file, title });
          createdFindings.push({
            id,
            runId: run.id,
            chainKey,
            severity,
            maxSeverity: severity,
            dimension,
            file,
            line,
            title,
            detail,
            fix: item.fix?.trim() || "",
            status: "open",
            closureProof: null,
            disputeStatus: "none",
            disputeCount: 0,
            disputeCategory: null,
            disputeEvidence: null,
            disputeRebuttal: null,
            disputeByThreadId: null,
            disputedAt: null,
            arbitrationNote: null,
            pendingWaiverReason: null,
            pendingWaiverByThreadId: null,
            pendingWaiverAt: null,
            reviewRound: run.reviewRound,
            createdAt: now,
            updatedAt: now,
          });
          createdIds.push(id);
          focusEntries.push(
            `[${severity}] ${file ? `${file}${line ? `:${line}` : ""} — ` : ""}${title}`,
          );
        }
        if (createdIds.length === 0) {
          throw new Error("Findings must include non-empty title and detail.");
        }
        store.upsertFindings(createdFindings);

        const mergedFocus = Array.from(
          new Set([...(run.parentReviewFocus ?? []), ...focusEntries]),
        ).slice(0, 30);
        const waves = store.listWaves(run.id);
        const hasActiveRunningWaves =
          run.stage === "waves" && waves.some((w) => w.status === "running");
        const summaryText =
          input.summary?.trim() ||
          `Parent oversight filed ${createdIds.length} blocking architectural finding(s).`;

        if (hasActiveRunningWaves) {
          // Non-destructive while parallel slices are still in flight: pin blocking findings + review focus
          // so Blind Review & post-wave gates enforce them without destroying running sibling worktrees.
          store.updateRun({
            ...run,
            parentReviewFocus: mergedFocus,
            parentOversightNote: summaryText,
            parentOversightUpdatedAt: now,
            updatedAt: now,
          });
          store.appendEvent({
            runId: run.id,
            kind: "oversight.remediation_queued",
            stage: run.stage,
            message: `${summaryText} Active waves are still running; finding(s) [${createdIds.join(", ")}] pinned for mandatory Blind Review & remediation enforcement.`,
            payload: {
              findingIds: createdIds,
              callerSource: input.callerSource ?? "agent_tool",
            },
          });
          publishRunUpdate(run.id, "oversight.remediation_queued");
          return;
        }

        await stopActiveRunThreadsLocked(run);
        const nextOversightStatus: ParentOversightStatus =
          run.parentOversightStatus === "awaiting_milestone_review"
            ? "none"
            : "milestone_approved";
        store.setRunLastParentNoticeKey(run.id, null);
        store.updateRun({
          ...run,
          stage: "remediation",
          status: "running",
          activeThreadId: null,
          activeModelStage: null,
          activeCandidateId: null,
          attemptedCandidateIds: [],
          reviewPreFingerprint: null,
          premiseStrikes: 0,
          lastPremiseHash: null,
          blockedReason: null,
          parentOversightStatus: nextOversightStatus,
          parentReviewFocus: mergedFocus,
          parentOversightNote: summaryText,
          parentOversightUpdatedAt: now,
          updatedAt: now,
        });
        store.appendEvent({
          runId: run.id,
          kind: "oversight.remediation_requested",
          stage: "remediation",
          message: `${summaryText} Routed directly to targeted remediation for [${createdIds.join(", ")}].`,
          payload: {
            findingIds: createdIds,
            callerSource: input.callerSource ?? "agent_tool",
          },
        });
        publishRunUpdate(run.id, "oversight.remediation_requested");
        await driveRunLocked(run.id, { forceDispatch: true });
      });
      return getRunDetail(input.runId);
    },

    async flushParentNotifications(): Promise<void> {
      while (pendingParentNotifications.size > 0) {
        await Promise.allSettled(Array.from(pendingParentNotifications));
      }
    },

    dispose(): void {
      disposed = true;
      for (const cancel of Array.from(activeRetryCancels)) {
        cancel();
      }
      activeRetryCancels.clear();
      clearInterval(livenessTimer);
      unsubGateSignal();
      pendingSpawnNonces.clear();
      recentFailureHandledAt.clear();
      inFlightParentNotices.clear();
      sentAdvisoryNoticeKeys.clear();
      pendingParentNotifications.clear();
    },
  };
}

export type SpecHarnessRuntime = ReturnType<typeof createSpecHarnessRuntime>;
