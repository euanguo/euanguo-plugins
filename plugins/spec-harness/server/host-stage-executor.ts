import type { ExperimentalHostClient } from "@get-bb/plugin-sdk";
import { normalizeRepoRelativePath } from "../host/anti-goodhart.ts";
import type {
  specHarnessHostContract,
  specHarnessHostSignals,
} from "../lib/host-contract.ts";
import {
  type AntiGoodhartReport,
  DEFAULT_ANTI_GOODHART_CONFIG,
  type EphemeralRatchetTrigger,
  type FailoverPolicy,
  type GateCheckRequirement,
  type GateCommand,
  type GateObligation,
  type GateObligationKind,
  type GateRunSummary,
  type GlobalSettings,
  type HoldoutSlot,
  type OutOfScopeJustification,
  type ProjectConfig,
  type RunOptionsOverride,
  type RunRecord,
  type SpecStorageMode,
  type WaveRecord,
  resolveEffectiveEfficiency,
} from "../lib/schemas.ts";
import {
  augmentGateObligationRequiredChecks,
  evaluateGateOutcome,
  mergePendingCommands,
  pendingCommandsFor,
  requiredChecksFromGates,
  resolveGateObligation,
  upsertGateObligation,
} from "./check-ledger.ts";
import type { SpecHarnessStore } from "./db.ts";
import { hasBlockingFindings } from "./findings.ts";
import type { TransitionEvent } from "./state-machine.ts";

export type SpecHarnessHostClient = ExperimentalHostClient<
  typeof specHarnessHostContract,
  typeof specHarnessHostSignals
>;

export function normalizeShellCommand(cmd: string): string {
  return cmd.trim().replace(/\s+/g, " ");
}

export function buildDeduplicatedVerifyGateCommands(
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

export function normalizeOutOfScopeJustifications(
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

export function normalizeHoldoutCommand(command: string): string {
  return command.replace(/(?<!["'])\$HOLDOUT_SCRIPT\b(?!["'])/g, '"$HOLDOUT_SCRIPT"');
}

export function isPostWaveRemediationRun(params: {
  readonly run: Pick<
    RunRecord,
    "reviewRound" | "holdoutGate" | "milestoneGate" | "parentOversightStatus"
  >;
  readonly waves: readonly Pick<WaveRecord, "status">[];
  readonly hasOversightRemediationEvent: boolean;
}): boolean {
  return (
    params.waves.length > 0 &&
    params.waves.every((w) => w.status === "passed") &&
    (params.run.reviewRound > 0 ||
      params.run.holdoutGate != null ||
      params.run.milestoneGate != null ||
      params.run.parentOversightStatus === "milestone_approved" ||
      params.hasOversightRemediationEvent)
  );
}

export interface HostStageExecutorDeps {
  readonly hostClient: SpecHarnessHostClient;
  readonly store: SpecHarnessStore;
  readonly resolveEffectiveFailover: (
    globalFailover: FailoverPolicy,
    project: ProjectConfig | null | undefined,
    override: RunOptionsOverride | null | undefined,
  ) => FailoverPolicy;
  readonly buildOpenSpecHostInput: (
    cwd: string,
    project: Pick<ProjectConfig, "projectKey" | "openspecRoot"> | null | undefined,
    override?: { readonly projectKey?: string; readonly openspecRoot?: string | null },
  ) => {
    readonly cwd: string;
    readonly projectKey: string | null;
    readonly openspecRoot: string | null;
    readonly specStorageMode: SpecStorageMode;
    readonly externalSpecsBaseDir: string | null;
  };
  readonly applyE3RatchetLocked: (params: {
    readonly runId: string;
    readonly trigger: EphemeralRatchetTrigger;
    readonly reason: string;
    readonly changedFilesCount?: number;
    readonly changedLinesCount?: number;
  }) => { readonly triggered: boolean; readonly run: RunRecord | null };
  readonly trySerialWarmWorkerFixLocked: (params: {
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
  }) => Promise<{ readonly handled: boolean; readonly run?: RunRecord }>;
  readonly applyTransitionLocked: (
    runId: string,
    event: TransitionEvent,
    options?: { readonly autoDrive?: boolean },
  ) => Promise<RunRecord>;
}

export function createHostStageExecutor(deps: HostStageExecutorDeps) {
  const {
    hostClient,
    store,
    resolveEffectiveFailover,
    buildOpenSpecHostInput,
    applyE3RatchetLocked,
    trySerialWarmWorkerFixLocked,
    applyTransitionLocked,
  } = deps;

  function resolveAndPersistGateObligation(
    run: RunRecord,
    kind: GateObligationKind,
    options: {
      readonly configuredCount?: number;
      readonly requiredChecks?: readonly GateCheckRequirement[];
      readonly forceRequired?: boolean;
    },
  ): { readonly run: RunRecord; readonly obligation: GateObligation } {
    const now = Date.now();
    const configuredCount = options.configuredCount ?? options.requiredChecks?.length ?? 0;
    const resolved = resolveGateObligation({
      run,
      kind,
      configuredCount,
      ...(options.requiredChecks !== undefined
        ? { requiredChecks: options.requiredChecks }
        : {}),
      ...(options.forceRequired ? { forceRequired: true } : {}),
      now,
    });
    if (!resolved.created) {
      const augmented = augmentGateObligationRequiredChecks({
        obligation: resolved.obligation,
        requiredChecks: options.requiredChecks ?? [],
        now,
      });
      if (!augmented.changed) return { run, obligation: resolved.obligation };
      const nextRun: RunRecord = {
        ...run,
        gateObligations: upsertGateObligation(run.gateObligations, augmented.obligation),
        updatedAt: now,
      };
      store.updateRun(nextRun);
      return { run: nextRun, obligation: augmented.obligation };
    }
    const nextRun: RunRecord = {
      ...run,
      gateObligations: upsertGateObligation(run.gateObligations, resolved.obligation),
      updatedAt: now,
    };
    store.updateRun(nextRun);
    store.appendEvent({
      runId: run.id,
      kind: "gate.obligation_recorded",
      stage: run.stage,
      message: resolved.obligation.required
        ? `Gate obligation recorded: ${kind} is REQUIRED (${(resolved.obligation.requiredChecks ?? []).length} required check(s), ${configuredCount} configured).`
        : `Gate obligation recorded: ${kind} is NOT-APPLICABLE (${resolved.obligation.reason ?? "unconfigured"}); zero executed checks is never a pass.`,
      payload: {
        kind,
        required: resolved.obligation.required,
        reason: resolved.obligation.reason,
        configuredCount,
        requiredChecks: resolved.obligation.requiredChecks,
        source: resolved.obligation.source,
      },
    });
    return { run: nextRun, obligation: resolved.obligation };
  }

  async function runSliceVerifyAndFastGatesLocked(params: {
    readonly run: RunRecord;
    readonly wave: WaveRecord | null;
    readonly verifyCommands?: readonly string[];
    readonly project: ProjectConfig | null;
    readonly settings: GlobalSettings;
  }): Promise<{
    readonly report: GateRunSummary;
    readonly run: RunRecord;
    readonly obligation: GateObligation;
  }> {
    const { wave, project, settings } = params;
    const enabledFastGates = (project?.fastGates ?? []).filter((g) => g.enabled);
    const eff = resolveEffectiveEfficiency(
      settings.efficiency,
      project?.efficiencyOverride,
      params.run.optionsOverride?.efficiency,
    );
    const rawVerifyCommands = params.verifyCommands ?? wave?.verifyCommands ?? [];
    const verifyGateCommands =
      eff.runWaveVerifyCommands && rawVerifyCommands.length > 0
        ? buildDeduplicatedVerifyGateCommands(rawVerifyCommands, enabledFastGates)
        : [];

    const configuredFastIds = new Set((project?.fastGates ?? []).map((gate) => gate.id));
    const pending = pendingCommandsFor(params.run.checkLedger, "fast");
    const pendingFast = pending.filter((command) => configuredFastIds.has(command.id));
    const pendingVerify = pending.filter((command) => !configuredFastIds.has(command.id));
    const fastGateCommands = mergePendingCommands(pendingFast, enabledFastGates);
    const verifyGroupCommands = mergePendingCommands(pendingVerify, verifyGateCommands);

    const projectFastGates = project?.fastGates ?? [];
    const obligationResolved = resolveAndPersistGateObligation(params.run, "fast", {
      configuredCount: projectFastGates.length,
      requiredChecks: requiredChecksFromGates(projectFastGates),
    });
    const run = obligationResolved.run;
    const localVerifyRequirements = requiredChecksFromGates(verifyGateCommands);
    const effectiveObligation =
      localVerifyRequirements.length > 0
        ? augmentGateObligationRequiredChecks({
            obligation: obligationResolved.obligation,
            requiredChecks: localVerifyRequirements,
            now: Date.now(),
          }).obligation
        : obligationResolved.obligation;

    if (verifyGroupCommands.length === 0 && fastGateCommands.length === 0) {
      const report = await hostClient.call(
        "runGates",
        {
          runId: run.id,
          cwd: run.environmentPath,
          kind: "fast",
          commands: [],
          verifyCleanTree: true,
        },
        { hostId: run.hostId, timeoutMs: 600_000 },
      );
      return { report, run, obligation: effectiveObligation };
    }

    let verifyReport: GateRunSummary | null = null;
    if (verifyGroupCommands.length > 0) {
      verifyReport = await hostClient.call(
        "runGates",
        {
          runId: run.id,
          cwd: run.environmentPath,
          kind: "fast",
          commands: verifyGroupCommands,
          verifyCleanTree: false,
        },
        { hostId: run.hostId, timeoutMs: 600_000 },
      );
      if (!verifyReport.passed || verifyReport.treeTampered) {
        return { report: verifyReport, run, obligation: effectiveObligation };
      }
    }

    if (fastGateCommands.length === 0) {
      if (verifyReport) {
        return { report: verifyReport, run, obligation: effectiveObligation };
      }
      const emptyReport: GateRunSummary = {
        kind: "fast",
        passed: false,
        treeTampered: false,
        executedCount: 0,
        unconfigured: true,
        beforeFingerprint: null,
        afterFingerprint: null,
        results: [],
        ranAt: Date.now(),
      };
      return { report: emptyReport, run, obligation: effectiveObligation };
    }

    const fastReport: GateRunSummary = await hostClient.call(
      "runGates",
      {
        runId: run.id,
        cwd: run.environmentPath,
        kind: "fast",
        commands: fastGateCommands,
        verifyCleanTree: true,
      },
      { hostId: run.hostId, timeoutMs: 600_000 },
    );
    const totalExecuted = (verifyReport?.results.length ?? 0) + fastReport.results.length;
    const mergedReport: GateRunSummary = {
      kind: "fast",
      passed: (verifyReport?.passed ?? true) && fastReport.passed && !fastReport.treeTampered,
      treeTampered: fastReport.treeTampered,
      executedCount: totalExecuted,
      ...(totalExecuted === 0 ? { unconfigured: true } : {}),
      beforeFingerprint: fastReport.beforeFingerprint,
      afterFingerprint: fastReport.afterFingerprint,
      results: [...(verifyReport?.results ?? []), ...fastReport.results],
      ranAt: fastReport.ranAt,
    };
    return { report: mergedReport, run, obligation: effectiveObligation };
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
      const isPostWaveRemediationFastGate = isPostWaveRemediationRun({
        run,
        waves,
        hasOversightRemediationEvent: store.hasEventKind(
          run.id,
          "oversight.remediation_requested",
        ),
      });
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
      const gateExec = await runSliceVerifyAndFastGatesLocked({
        run,
        wave: waveWasRunningBeforeGate ? activeWave : null,
        verifyCommands: frontierVerifyCommands,
        project,
        settings,
      });
      const report = gateExec.report;
      run = gateExec.run;
      const gateOutcome = evaluateGateOutcome({
        summary: report,
        obligation: gateExec.obligation,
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
        message:
          (gateOutcome.verdict === "passed"
            ? `Fast Gate passed (${report.results.length} check(s)).`
            : gateOutcome.verdict === "not_applicable"
              ? `Fast Gate not applicable: ${gateOutcome.reason} (0 check(s) executed, NOT counted as passed).`
              : gateOutcome.verdict === "blocked_unconfigured"
                ? `Fast Gate blocked: ${gateOutcome.reason}`
                : `Fast Gate failed (tampered=${report.treeTampered}).`) +
          (gateOutcome.warnings && gateOutcome.warnings.length > 0
            ? ` 警告：${gateOutcome.warnings.join("；")}`
            : ""),
        payload: {
          passed: report.passed,
          treeTampered: report.treeTampered,
          executedCount: report.executedCount ?? report.results.length,
          unconfigured: report.unconfigured === true,
          verdict: gateOutcome.verdict,
          warnings: gateOutcome.warnings ?? [],
          obligation: gateExec.obligation,
        },
      });
      if (gateOutcome.verdict === "failed" && !report.treeTampered) {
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
        { type: "fast_gate_finished", report, obligation: gateExec.obligation },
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
      const isPostWaveRemediation = isPostWaveRemediationRun({
        run,
        waves,
        hasOversightRemediationEvent: store.hasEventKind(
          run.id,
          "oversight.remediation_requested",
        ),
      });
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
      let holdoutSlotCount = 0;
      let holdoutInventoryFailed = false;
      let holdoutSlotsForObligation: HoldoutSlot[] = [];
      try {
        const slots = await hostClient.call(
          "listHoldouts",
          { projectKey: run.projectKey },
          { hostId: run.hostId, timeoutMs: 10_000 },
        );
        holdoutSlotsForObligation = Array.isArray(slots?.slots) ? slots.slots : [];
        holdoutSlotCount = holdoutSlotsForObligation.length;
      } catch {
        holdoutSlotCount = 0;
        holdoutInventoryFailed = true;
      }
      const holdoutObligationChecks = holdoutInventoryFailed
        ? undefined
        : holdoutSlotsForObligation.map((slot) => ({
            id: slot.id,
            command: normalizeHoldoutCommand(slot.command),
            cwdRelative: null,
          }));
      const obligationResolved = resolveAndPersistGateObligation(run, "holdout", {
        configuredCount: holdoutInventoryFailed ? 1 : holdoutSlotCount,
        ...(holdoutObligationChecks !== undefined
          ? { requiredChecks: holdoutObligationChecks }
          : { forceRequired: true }),
      });
      run = obligationResolved.run;
      const report = await hostClient.call(
        "runHoldouts",
        {
          runId: run.id,
          projectKey: run.projectKey,
          cwd: run.environmentPath,
        },
        { hostId: run.hostId, timeoutMs: 600_000 },
      );
      const outcome = evaluateGateOutcome({
        summary: report,
        obligation: obligationResolved.obligation,
      });
      run = { ...run, holdoutGate: report, updatedAt: Date.now() };
      store.updateRun(run);
      store.appendEvent({
        runId: run.id,
        kind: "gate.holdout",
        stage: "holdout_gate",
        message:
          (outcome.verdict === "passed"
            ? `External Holdout passed (${report.results.length} slot(s)).`
            : outcome.verdict === "not_applicable"
              ? `External Holdout not applicable: ${outcome.reason} (0 slot(s) executed, NOT counted as passed).`
              : outcome.verdict === "blocked_unconfigured"
                ? `External Holdout blocked: ${outcome.reason}`
                : "External Holdout failed.") +
          (outcome.warnings && outcome.warnings.length > 0
            ? ` 警告：${outcome.warnings.join("；")}`
            : ""),
        payload: {
          passed: report.passed,
          count: report.results.length,
          executedCount: report.executedCount ?? report.results.length,
          unconfigured: report.unconfigured === true,
          verdict: outcome.verdict,
          warnings: outcome.warnings ?? [],
          obligation: obligationResolved.obligation,
        },
      });
      return applyTransitionLocked(
        run.id,
        {
          type: "holdout_gate_finished",
          report,
          obligation: obligationResolved.obligation,
        },
        { autoDrive: false },
      );
    }

    if (run.stage === "milestone_gate") {
      const configuredMilestoneCommands = (project?.milestoneGates ?? []).filter((g) => g.enabled);
      const milestoneObligationGates = project?.milestoneGates ?? [];
      const obligationResolved = resolveAndPersistGateObligation(run, "milestone", {
        configuredCount: milestoneObligationGates.length,
        requiredChecks: requiredChecksFromGates(milestoneObligationGates),
      });
      run = obligationResolved.run;
      const pendingMilestone = pendingCommandsFor(run.checkLedger, "milestone");
      const commands = mergePendingCommands(pendingMilestone, configuredMilestoneCommands);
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
      const outcome = evaluateGateOutcome({
        summary: report,
        obligation: obligationResolved.obligation,
      });
      let verifiedFingerprint = run.verifiedFingerprint ?? null;
      if (outcome.verdict === "passed" || outcome.verdict === "not_applicable") {
        try {
          verifiedFingerprint = await hostClient.call(
            "captureTreeFingerprint",
            { cwd: run.environmentPath },
            { hostId: run.hostId, timeoutMs: 20_000 },
          );
        } catch {
          verifiedFingerprint = report.afterFingerprint ?? verifiedFingerprint;
        }
      }
      run = { ...run, milestoneGate: report, verifiedFingerprint, updatedAt: Date.now() };
      store.updateRun(run);
      store.appendEvent({
        runId: run.id,
        kind: "gate.milestone",
        stage: "milestone_gate",
        message:
          (outcome.verdict === "passed"
            ? `Milestone Gate passed (${report.results.length} check(s)).`
            : outcome.verdict === "not_applicable"
              ? `Milestone Gate not applicable: ${outcome.reason} (0 check(s) executed, NOT counted as passed).`
              : outcome.verdict === "blocked_unconfigured"
                ? `Milestone Gate blocked: ${outcome.reason}`
                : "Milestone Gate failed.") +
          (outcome.warnings && outcome.warnings.length > 0
            ? ` 警告：${outcome.warnings.join("；")}`
            : ""),
        payload: {
          passed: report.passed,
          treeTampered: report.treeTampered,
          executedCount: report.executedCount ?? report.results.length,
          unconfigured: report.unconfigured === true,
          verdict: outcome.verdict,
          warnings: outcome.warnings ?? [],
          obligation: obligationResolved.obligation,
        },
      });
      return applyTransitionLocked(
        run.id,
        {
          type: "milestone_gate_finished",
          report,
          obligation: obligationResolved.obligation,
        },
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
      const archiveFailover = resolveEffectiveFailover(
        settings.failover,
        project,
        run.optionsOverride,
      );

      if (
        settings.autoCommitOnArchive &&
        (archiveFailover.parallelIsolation === "in_place" ||
          archiveFailover.enableParallelWorktrees === false)
      ) {
        const dirtyAtStartEvent = store.getLatestEventByKind(run.id, "workspace.dirty_at_start");
        if (dirtyAtStartEvent) {
          const recordedDirtyFiles = Array.isArray(dirtyAtStartEvent.payload?.dirtyFiles)
            ? dirtyAtStartEvent.payload.dirtyFiles.filter(
                (f): f is string => typeof f === "string" && f.trim().length > 0,
              )
            : [];
          let dirtyStillPresent = true;
          let remainingDirtyFiles = recordedDirtyFiles;
          if (recordedDirtyFiles.length > 0) {
            try {
              const ws = await hostClient.call(
                "inspectWorkspace",
                { cwd: run.environmentPath, expectedBranch: run.baseBranch ?? null },
                { hostId: run.hostId, timeoutMs: 15_000 },
              );
              let currentDirtyList: string[] | undefined = Array.isArray(ws.dirtyFiles)
                ? ws.dirtyFiles
                : undefined;
              if (currentDirtyList === undefined) {
                const fp = await hostClient.call(
                  "captureTreeFingerprint",
                  { cwd: run.environmentPath },
                  { hostId: run.hostId, timeoutMs: 20_000 },
                );
                if (Array.isArray(fp.dirtyFiles)) {
                  currentDirtyList = fp.dirtyFiles;
                }
              }
              if (currentDirtyList !== undefined) {
                const currentSet = new Set(
                  currentDirtyList.map((f) => normalizeRepoRelativePath(f)),
                );
                remainingDirtyFiles = recordedDirtyFiles.filter((f) =>
                  currentSet.has(normalizeRepoRelativePath(f)),
                );
                dirtyStillPresent = remainingDirtyFiles.length > 0;
              }
            } catch {
              dirtyStillPresent = true;
            }
          }
          if (dirtyStillPresent) {
            const detailSuffix =
              remainingDirtyFiles.length > 0
                ? ` 仍未清理的预置改动文件：${remainingDirtyFiles.slice(0, 5).join(", ")}${remainingDirtyFiles.length > 5 ? ` 等 ${remainingDirtyFiles.length} 项` : ""}。`
                : "";
            return applyTransitionLocked(
              run.id,
              {
                type: "archive_commit_finished",
                passed: false,
                reason: `Fail-Closed: 工作区在启动时已有未提交改动且处于 in_place / 禁用 worktree 模式，禁止自动提交以防夹带提交用户无关文件。请先清理/提交工作区改动，或改用 worktree 隔离。${detailSuffix}`,
              },
              { autoDrive: false },
            );
          }
        }
      }

      if (run.baseBranch) {
        try {
          const ws = await hostClient.call(
            "inspectWorkspace",
            { cwd: run.environmentPath, expectedBranch: run.baseBranch },
            { hostId: run.hostId, timeoutMs: 15_000 },
          );
          if (
            ws.isGit &&
            (ws.branchMatches === false || (ws.branch && ws.branch !== run.baseBranch))
          ) {
            return applyTransitionLocked(
              run.id,
              {
                type: "archive_commit_finished",
                passed: false,
                reason: `Fail-Closed: 当前分支 "${ws.branch ?? "<detached>"}" 与启动分支 "${run.baseBranch}" 不一致，拒绝执行归档与本地提交。`,
              },
              { autoDrive: false },
            );
          }
        } catch {
          // Verified again via captureTreeFingerprint & localCommit expectedBranch below
        }
      }

      if (run.verifiedFingerprint || run.baseBranch) {
        try {
          const currentFp = await hostClient.call(
            "captureTreeFingerprint",
            { cwd: run.environmentPath },
            { hostId: run.hostId, timeoutMs: 20_000 },
          );
          if (
            run.baseBranch &&
            currentFp.isGit &&
            currentFp.branch &&
            currentFp.branch !== run.baseBranch
          ) {
            return applyTransitionLocked(
              run.id,
              {
                type: "archive_commit_finished",
                passed: false,
                reason: `Fail-Closed: 当前分支 "${currentFp.branch}" 与启动分支 "${run.baseBranch}" 不一致，拒绝执行归档与本地提交。`,
              },
              { autoDrive: false },
            );
          }
          if (
            run.verifiedFingerprint &&
            currentFp.combinedHash !== run.verifiedFingerprint.combinedHash
          ) {
            return applyTransitionLocked(
              run.id,
              {
                type: "archive_commit_finished",
                passed: false,
                reason:
                  "Fail-Closed: 工作区指纹在最终验证后发生漂移（可能包含签核期间新增未跟踪文件或代码改写），拒绝归档与本地提交。请重新验证后再交付。",
              },
              { autoDrive: false },
            );
          }
        } catch (fpErr) {
          if (run.verifiedFingerprint) {
            return applyTransitionLocked(
              run.id,
              {
                type: "archive_commit_finished",
                passed: false,
                reason: `Fail-Closed: 交付前无法重新核验工作区指纹 (${fpErr instanceof Error ? fpErr.message : String(fpErr)})，拒绝归档与本地提交。`,
              },
              { autoDrive: false },
            );
          }
        }
      }

      // P1-8 & P1-9: Pre-validate branch identity & squash provenance BEFORE mutating OpenSpec
      // so branch switch / foreign user commits fail cleanly before moving changes/<id> to archive!
      if (squashBase || run.baseBranch) {
        const ready = await hostClient.call(
          "checkCommitReady",
          {
            cwd: run.environmentPath,
            ...(squashBase ? { squashToBaseSha: squashBase } : {}),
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
        let nextVerifiedFingerprint = run.verifiedFingerprint ?? null;
        if (run.specLocation !== "external_managed") {
          try {
            nextVerifiedFingerprint = await hostClient.call(
              "captureTreeFingerprint",
              { cwd: run.environmentPath },
              { hostId: run.hostId, timeoutMs: 20_000 },
            );
          } catch {
            // Preserve prior verifiedFingerprint if capture fails; fail-closed retry check still applies.
          }
        }
        run = {
          ...run,
          openspecArchivedAt: archivedAt,
          verifiedFingerprint: nextVerifiedFingerprint,
          updatedAt: archivedAt,
        };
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
            expectedBranch: run.baseBranch ?? null,
            runId: run.id,
            ...(squashBase ? { squashToBaseSha: squashBase } : {}),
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

  return {
    resolveAndPersistGateObligation,
    runSliceVerifyAndFastGatesLocked,
    executeHostStageLocked,
  };
}
