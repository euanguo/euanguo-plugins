import {
  assessExternalReceipt,
  canonicalJson,
  evaluateBenchmarkRequirement,
  extractCanonicalTreeAnchor,
  type AcceptanceScenario,
  type AcceptanceVerdict,
  type AcceptBenchmarkReport,
  type BenchmarkRequirement,
  type ExternalEvidenceReceipt,
} from "../belay-core/index.ts";
import { BelayServiceError, circuitErrorSignature } from "../belay-core/core/index.ts";
import type { BelaySessionDetail } from "../lib/bb-domain.ts";
import type { BelayActionRuntime } from "./action-runtime-types.ts";
import {
  requireTargetSession as requireSession,
  resolveActionHost as resolveHost,
  strArg,
} from "./action-runtime-types.ts";

function mergeBenchmarkAssessment(
  verdict: AcceptanceVerdict,
  reasons: readonly string[],
  requirement: BenchmarkRequirement | undefined,
  benchmark: AcceptBenchmarkReport | undefined,
): { readonly verdict: AcceptanceVerdict; readonly reasons: readonly string[] } {
  if (requirement === undefined) return { verdict, reasons };
  const result = evaluateBenchmarkRequirement(requirement, benchmark);
  if (result.ok) return { verdict, reasons };
  return {
    verdict: verdict === "FAIL" || result.verdict === "FAIL" ? "FAIL" : "BLOCKED",
    reasons: [...reasons, ...result.reasons],
  };
}

export function handleScenarioAdd(runtime: BelayActionRuntime, input: Record<string, unknown>) {
  const session = requireSession(runtime, input);
  const now = runtime.clock.nowMs();
  const requiredChecks = input.requiredChecks as string[];
  const seam = strArg(input, "seam");
  const catches = Array.isArray(input.catches) ? (input.catches as string[]) : undefined;
  const misses = Array.isArray(input.misses) ? (input.misses as string[]) : undefined;
  const benchmarkRequirement =
    input.benchmarkRequirement !== undefined
      ? (input.benchmarkRequirement as AcceptanceScenario["benchmarkRequirement"])
      : undefined;
  const scenario: AcceptanceScenario = {
    scenarioId: String(input.scenarioId),
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    title: String(input.title),
    expectedProducer: String(input.expectedProducer),
    requiredChecks,
    ...(seam !== undefined ? { seam } : {}),
    ...(catches !== undefined ? { catches } : {}),
    ...(misses !== undefined ? { misses } : {}),
    ...(benchmarkRequirement !== undefined ? { benchmarkRequirement } : {}),
    verdict: "BLOCKED" as const,
    lastReceiptDigest: null,
    updatedAt: now,
  };
  runtime.stores.ledger.putScenario(scenario, { authorityGranted: false });
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "scenario_added",
    payload: {
      scenarioId: scenario.scenarioId,
      expectedProducer: scenario.expectedProducer,
      requiredChecksCount: requiredChecks.length,
    },
    nowMs: now,
  });
  runtime.notify(session.sessionId);
  return { scenario };
}

export async function handleWorkspaceCheckpoint(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const session = requireSession(runtime, input);
  const meta = runtime.metaStore.getSessionMeta(session.sessionId);
  const label = strArg(input, "label");
  const cp = await runtime.workspace.checkpoint({
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    ...(meta?.hostId ? { hostId: meta.hostId } : {}),
    ...(label ? { label } : {}),
  });
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "workspace_checkpoint",
    payload: { checkpointId: cp.checkpointId, sha: cp.sha, label: cp.label ?? label ?? null },
    nowMs: runtime.clock.nowMs(),
  });
  runtime.notify(session.sessionId);
  return cp;
}

export async function handleWorkspaceRollback(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const session = requireSession(runtime, input);
  const meta = runtime.metaStore.getSessionMeta(session.sessionId);
  const targetSha = strArg(input, "targetSha");
  const res = await runtime.workspace.rollback({
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    ...(meta?.hostId ? { hostId: meta.hostId } : {}),
    ...(targetSha ? { targetSha } : {}),
  });
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "workspace_rollback",
    payload: { targetSha: targetSha ?? session.checkpointSha ?? null, headSha: res.headSha },
    nowMs: runtime.clock.nowMs(),
  });
  runtime.notify(session.sessionId);
  return res;
}

export async function handleAcceptRun(runtime: BelayActionRuntime, input: Record<string, unknown>) {
  const session = requireSession(runtime, input);
  runtime.assertBreakerAllowsMutation(session.sessionId);
  try {
    const scenarioId = strArg(input, "scenarioId") ?? "";
    const scenario = runtime.stores.ledger.getScenario(session.sessionId, scenarioId);
    if (!scenario) {
      throw new BelayServiceError("INVALID_INPUT", `Scenario "${scenarioId}" not found in session "${session.sessionId}".`);
    }
    const meta = runtime.metaStore.getSessionMeta(session.sessionId);
    const { host } = await resolveHost(runtime, input, meta?.hostId);
    const policy = runtime.getEffectivePolicy(meta?.projectId);
    const producerId = strArg(input, "producerId") ?? scenario.expectedProducer;
    const artifactPath = strArg(input, "artifactPath");
    const runRes = await host.runRegisteredProducer({
      repoPath: session.repoPath,
      sessionBaseSha: session.baseSha,
      producerId,
      policyProducers: policy.producers,
      ...(artifactPath ? { artifactPath } : {}),
    });
    const now = runtime.clock.nowMs();
    if (
      runRes.timedOut ||
      runRes.drifted ||
      runRes.malformedOutput ||
      !runRes.report ||
      !runRes.artifactDigest ||
      !runRes.postFp.headSha
    ) {
      const reasons = [
        ...(runRes.timedOut ? ["PRODUCER_TIMED_OUT"] : []),
        ...(runRes.drifted ? ["WORKSPACE_DRIFTED"] : []),
        ...(runRes.malformedOutput ? ["MALFORMED_REPORT"] : []),
        ...(!runRes.report && !runRes.timedOut && !runRes.drifted
          ? [`PRODUCER_EXIT_${runRes.exitCode ?? "unknown"}`]
          : []),
      ];
      runtime.stores.ledger.updateScenarioVerdict({
        sessionId: session.sessionId,
        scenarioId,
        verdict: "BLOCKED",
        nowMs: now,
      });
      runtime.stores.ledger.appendEvent({
        eventId: runtime.hash.randomId("evt"),
        sessionId: session.sessionId,
        eventType: "accept_run",
        payload: {
          scenarioId,
          producerId,
          verdict: "BLOCKED",
          receiptDigest: null,
          drifted: runRes.drifted,
          timedOut: runRes.timedOut,
        },
        nowMs: now,
      });
      const blockReasons = reasons.length > 0 ? reasons : ["PRODUCER_NO_REPORT"];
      await runtime.recordCircuitBreakerObservation({
        sessionId: session.sessionId,
        errorSignature: `accept_blocked:${scenarioId}:${producerId}:${blockReasons.join(",")}`,
      });
      runtime.notify(session.sessionId);
      return {
        scenario: runtime.stores.ledger.getScenario(session.sessionId, scenarioId) ?? scenario,
        verdict: "BLOCKED" as AcceptanceVerdict,
        reasons: blockReasons,
        receiptDigest: null,
        drifted: runRes.drifted,
        timedOut: runRes.timedOut,
      };
    }
    const treeFingerprintDigest = runtime.hash.sha256Hex(canonicalJson(runRes.postFp)).toLowerCase();
    const treeContentDigest = runtime.hash
      .sha256Hex(canonicalJson(extractCanonicalTreeAnchor(runRes.postFp)))
      .toLowerCase();
    const receipt: ExternalEvidenceReceipt = {
      scenarioId,
      producer: producerId,
      candidateSha: runRes.postFp.headSha,
      treeFingerprintDigest,
      artifactDigest: runRes.artifactDigest,
      controlPassed: runRes.report.controlPassed,
      checks: runRes.report.checks,
      durationMs: runRes.durationMs,
      ...(runRes.logPath ? { logPath: runRes.logPath } : {}),
      ...(runRes.report.benchmark !== undefined ? { benchmark: runRes.report.benchmark } : {}),
    };
    const assessment = assessExternalReceipt(receipt, {
      scenarioId,
      expectedProducer: scenario.expectedProducer,
      candidateSha: runRes.postFp.headSha,
      treeFingerprintDigest,
      artifactDigest: runRes.artifactDigest,
      requiredChecks: scenario.requiredChecks,
      trustVerified:
        runRes.exitCode === 0 || Object.values(runRes.report.checks).some((v) => v === false),
    });
    const merged = mergeBenchmarkAssessment(
      assessment.verdict,
      assessment.reasons,
      scenario.benchmarkRequirement,
      runRes.report.benchmark,
    );
    const finalVerdict = merged.verdict;
    const finalReasons = merged.reasons;
    const receiptDigest = runtime.hash.sha256Hex(canonicalJson(receipt)).toLowerCase();
    runtime.stores.ledger.recordReceiptAndVerdict({
      sessionId: session.sessionId,
      scenarioId,
      receiptDigest,
      receipt,
      verdict: finalVerdict,
      treeContentDigest,
      nowMs: now,
    });
    runtime.stores.ledger.appendEvent({
      eventId: runtime.hash.randomId("evt"),
      sessionId: session.sessionId,
      eventType: "accept_run",
      payload: {
        scenarioId,
        producerId,
        verdict: finalVerdict,
        receiptDigest,
        drifted: false,
        timedOut: false,
      },
      nowMs: now,
    });
    await runtime.recordCircuitBreakerObservation({
      sessionId: session.sessionId,
      errorSignature:
        finalVerdict === "PASS"
          ? null
          : `accept_${finalVerdict}:${scenarioId}:${finalReasons.join(",")}`,
    });
    runtime.notify(session.sessionId);
    return {
      scenario: runtime.stores.ledger.getScenario(session.sessionId, scenarioId) ?? scenario,
      verdict: finalVerdict,
      reasons: [...finalReasons],
      receiptDigest,
      drifted: false,
      timedOut: false,
    };
  } catch (error) {
    // `circuitErrorSignature` is `null` for guard/validation/precondition refusals. Feeding a
    // `null` signature would be interpreted as a PASSING observation and erase the failure streak
    // (fail-open anti-spin hole) — so ignored errors must contribute NO observation at all.
    const errorSignature = circuitErrorSignature(error);
    if (errorSignature !== null) {
      await runtime.recordCircuitBreakerObservation({
        sessionId: session.sessionId,
        errorSignature,
      });
    }
    throw error;
  }
}

export async function handleAcceptVerify(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const session = requireSession(runtime, input);
  const scenarioId = strArg(input, "scenarioId") ?? "";
  const scenario = runtime.stores.ledger.getScenario(session.sessionId, scenarioId);
  if (!scenario) {
    throw new BelayServiceError("INVALID_INPUT", `Scenario "${scenarioId}" not found in session "${session.sessionId}".`);
  }
  const meta = runtime.metaStore.getSessionMeta(session.sessionId);
  const { host } = await resolveHost(runtime, input, meta?.hostId);
  const artifactPath = strArg(input, "artifactPath");
  const verified = await host.verifySignedReceipt({
    repoPath: session.repoPath,
    receiptPath: String(input.receiptPath),
    ...(artifactPath ? { artifactPath } : {}),
  });
  const assessment = assessExternalReceipt(verified.receipt, {
    scenarioId,
    expectedProducer: scenario.expectedProducer,
    candidateSha: verified.candidateSha ?? "",
    treeFingerprintDigest: verified.treeFingerprintDigest,
    artifactDigest: verified.expectedArtifactDigest,
    requiredChecks: scenario.requiredChecks,
    trustVerified: verified.signatureValid,
  });
  const merged = mergeBenchmarkAssessment(
    assessment.verdict,
    assessment.reasons,
    scenario.benchmarkRequirement,
    verified.receipt.benchmark,
  );
  const now = runtime.clock.nowMs();
  runtime.stores.ledger.recordReceiptAndVerdict({
    sessionId: session.sessionId,
    scenarioId,
    receiptDigest: verified.receiptDigest,
    receipt: verified.receipt,
    verdict: merged.verdict,
    treeContentDigest: verified.treeContentDigest,
    nowMs: now,
  });
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "accept_verified",
    payload: {
      scenarioId,
      verdict: merged.verdict,
      signatureValid: verified.signatureValid,
      receiptDigest: verified.receiptDigest,
    },
    nowMs: now,
  });
  runtime.notify(session.sessionId);
  return {
    scenario: runtime.stores.ledger.getScenario(session.sessionId, scenarioId) ?? scenario,
    verdict: merged.verdict,
    reasons: [
      ...(verified.signatureReason ? [verified.signatureReason] : []),
      ...merged.reasons,
    ],
    receiptDigest: verified.receiptDigest,
    signatureValid: verified.signatureValid,
  };
}

export async function handleWorkspaceVerifyTree(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const sessionId = strArg(input, "sessionId");
  const repoPathInput = strArg(input, "repoPath");
  const session = sessionId || !repoPathInput ? requireSession(runtime, input) : null;
  const repoPath = repoPathInput ?? session?.repoPath;
  if (!repoPath) {
    throw new BelayServiceError("INVALID_INPUT", "repoPath or sessionId is required for workspace.verify_tree.");
  }
  const meta = session ? runtime.metaStore.getSessionMeta(session.sessionId) : null;
  const hostId = strArg(input, "hostId") ?? meta?.hostId ?? undefined;
  return runtime.workspace.verifyTreeInvariant({
    repoPath,
    expectedTreeSha: String(input.expectedTreeSha),
    ...(typeof input.expectedTreeContentDigest === "string"
      ? { expectedTreeContentDigest: input.expectedTreeContentDigest }
      : {}),
    ...(hostId ? { hostId } : {}),
  });
}

/**
 * `audit` window for `belay_verify(audit)` / `session.status`: forwards the caller's
 * `baseRef` / `scopeGlobs` / `strictLangs` to the host Anti-Goodhart evaluator. Pure read —
 * the report is attached to the session detail for ACI/UI rendering.
 *
 * The trusted config is loaded through the policy-wrapped port, so the evaluator sees the same
 * effective, monotonically tightened `protectedGlobs`/`scopeGlobs` the commit guard uses.
 */
export async function handleSessionAudit(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
  detail: BelaySessionDetail,
): Promise<BelaySessionDetail> {
  const baseRef = strArg(input, "baseRef");
  const scopeGlobs = Array.isArray(input.scopeGlobs)
    ? (input.scopeGlobs as string[]).filter((value) => typeof value === "string")
    : undefined;
  const strictLangs = typeof input.strictLangs === "boolean" ? input.strictLangs : undefined;
  const requested = input.includeAntiGoodhart === true;
  if (
    !requested &&
    baseRef === undefined &&
    scopeGlobs === undefined &&
    strictLangs === undefined
  ) {
    return detail;
  }
  const meta = runtime.metaStore.getSessionMeta(detail.session.sessionId);
  const { host } = await resolveHost(runtime, input, meta?.hostId);
  const trusted = await host.loadTrustedConfig({
    repoPath: detail.session.repoPath,
    ...(baseRef !== undefined ? { baseRef } : {}),
  });
  const report = await host.evaluateAntiGoodhart({
    repoPath: detail.session.repoPath,
    config: trusted.config,
    ...(baseRef !== undefined ? { baseRef } : {}),
    ...(scopeGlobs !== undefined && scopeGlobs.length > 0 ? { scopeGlobs } : {}),
    ...(strictLangs !== undefined ? { strictLangs } : {}),
  });
  return { ...detail, antiGoodhart: report };
}
