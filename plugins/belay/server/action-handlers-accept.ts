import {
  assessExternalReceipt,
  canonicalJson,
  type AcceptanceVerdict,
  type ExternalEvidenceReceipt,
} from "../belay-core/index.ts";
import { BelayServiceError } from "../belay-core/core/index.ts";
import type { BelayActionRuntime } from "./action-runtime-types.ts";
import { requireTargetSession as requireSession, resolveActionHost as resolveHost, strArg } from "./action-runtime-types.ts";

export function handleScenarioAdd(runtime: BelayActionRuntime, input: Record<string, unknown>) {
  const session = requireSession(runtime, input);
  const now = runtime.clock.nowMs();
  const requiredChecks = input.requiredChecks as string[];
  const scenario = {
    scenarioId: String(input.scenarioId),
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    title: String(input.title),
    expectedProducer: String(input.expectedProducer),
    requiredChecks,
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
  const scenarioId = strArg(input, "scenarioId") ?? "";
  const scenario = runtime.stores.ledger.getScenario(session.sessionId, scenarioId);
  if (!scenario) {
    throw new BelayServiceError("INVALID_INPUT", `Scenario "${scenarioId}" not found in session "${session.sessionId}".`);
  }
  const meta = runtime.metaStore.getSessionMeta(session.sessionId);
  const { host } = await resolveHost(runtime, input, meta?.hostId);
  const producerId = strArg(input, "producerId") ?? scenario.expectedProducer;
  const artifactPath = strArg(input, "artifactPath");
  const runRes = await host.runRegisteredProducer({
    repoPath: session.repoPath,
    sessionBaseSha: session.baseSha,
    producerId,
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
    runtime.notify(session.sessionId);
    return {
      scenario: runtime.stores.ledger.getScenario(session.sessionId, scenarioId) ?? scenario,
      verdict: "BLOCKED" as AcceptanceVerdict,
      reasons: reasons.length > 0 ? reasons : ["PRODUCER_NO_REPORT"],
      receiptDigest: null,
      drifted: runRes.drifted,
      timedOut: runRes.timedOut,
    };
  }
  const treeFingerprintDigest = runtime.hash.sha256Hex(canonicalJson(runRes.postFp)).toLowerCase();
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
  const receiptDigest = runtime.hash.sha256Hex(canonicalJson(receipt)).toLowerCase();
  runtime.stores.ledger.recordReceiptAndVerdict({
    sessionId: session.sessionId,
    scenarioId,
    receiptDigest,
    receipt,
    verdict: assessment.verdict,
    nowMs: now,
  });
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "accept_run",
    payload: {
      scenarioId,
      producerId,
      verdict: assessment.verdict,
      receiptDigest,
      drifted: false,
      timedOut: false,
    },
    nowMs: now,
  });
  runtime.notify(session.sessionId);
  return {
    scenario: runtime.stores.ledger.getScenario(session.sessionId, scenarioId) ?? scenario,
    verdict: assessment.verdict,
    reasons: [...assessment.reasons],
    receiptDigest,
    drifted: false,
    timedOut: false,
  };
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
  const now = runtime.clock.nowMs();
  runtime.stores.ledger.recordReceiptAndVerdict({
    sessionId: session.sessionId,
    scenarioId,
    receiptDigest: verified.receiptDigest,
    receipt: verified.receipt,
    verdict: assessment.verdict,
    nowMs: now,
  });
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "accept_verified",
    payload: {
      scenarioId,
      verdict: assessment.verdict,
      signatureValid: verified.signatureValid,
      receiptDigest: verified.receiptDigest,
    },
    nowMs: now,
  });
  runtime.notify(session.sessionId);
  return {
    scenario: runtime.stores.ledger.getScenario(session.sessionId, scenarioId) ?? scenario,
    verdict: assessment.verdict,
    reasons: [
      ...(verified.signatureReason ? [verified.signatureReason] : []),
      ...assessment.reasons,
    ],
    receiptDigest: verified.receiptDigest,
    signatureValid: verified.signatureValid,
  };
}
