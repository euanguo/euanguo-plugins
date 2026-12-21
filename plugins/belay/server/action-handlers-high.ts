import {
  assessExternalReceipt,
  canonicalJson,
  createInitialCircuitBreakerState,
  resetCircuitBreaker,
  type AcceptanceVerdict,
  type CircuitBreakerState,
  type ExternalEvidenceReceipt,
  type FindingSeverity,
} from "../belay-core/index.ts";
import { BelayServiceError } from "../belay-core/core/index.ts";
import {
  BelayGlobalPolicySchema,
  BelayProjectPolicySchema,
  DEFAULT_BELAY_GLOBAL_POLICY,
  mergeBelayPoliciesMonotonic,
} from "../lib/bb-policy.ts";
import type { BelayActionRuntime } from "./action-runtime-types.ts";
import { requireTargetSession as requireSession, resolveActionHost as resolveHost, strArg } from "./action-runtime-types.ts";
import { projectFindingView } from "./session-detail.ts";

function parseBreakerState(raw: string | null): CircuitBreakerState {
  if (!raw) return createInitialCircuitBreakerState(0);
  try {
    return JSON.parse(raw) as CircuitBreakerState;
  } catch {
    return createInitialCircuitBreakerState(0);
  }
}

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

export async function handleReviewWaive(runtime: BelayActionRuntime, input: Record<string, unknown>) {
  const session = requireSession(runtime, input);
  const findingKey = String(input.findingKey);
  const reason = String(input.reason).trim();
  const finding = runtime.stores.review.getFinding(session.sessionId, findingKey);
  if (!finding) throw new BelayServiceError("FINDING_NOT_FOUND", `Finding "${findingKey}" not found.`);
  const decision = await runtime.authority.authorize("p0_waiver", {
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    scopeDigest: runtime.hash.sha256Hex(
      canonicalJson({ sessionId: session.sessionId, findingKey, severity: finding.severity, reason }),
    ),
    nonce: runtime.hash.randomId("waive"),
    trustedChannel: true,
  });
  if (!decision.granted) throw new BelayServiceError("AUTHORITY_REQUIRED", decision.reason ?? "Waiver denied.");
  const now = runtime.clock.nowMs();
  const waivedBy = `authority:${decision.actorKind}`;
  const waiver = {
    sessionId: session.sessionId,
    findingKey,
    waivedSeverity: finding.severity as FindingSeverity,
    reason,
    waivedBy,
    waivedAt: now,
  };
  runtime.metaStore.putWaiver(waiver);
  runtime.metaStore.markFindingWaived({
    sessionId: session.sessionId,
    findingKey,
    reason,
    waivedBy,
    nowMs: now,
  });
  runtime.stores.ledger.updateSessionStatus(session.sessionId, session.status, now);
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "finding_waived",
    payload: { findingKey, waivedSeverity: finding.severity, reason, waivedBy },
    nowMs: now,
  });
  runtime.notify(session.sessionId);
  return {
    finding: projectFindingView(
      runtime.stores.review.getFinding(session.sessionId, findingKey) ?? finding,
    ),
    waiver,
  };
}

export async function handleDebtWaive(runtime: BelayActionRuntime, input: Record<string, unknown>) {
  const session = requireSession(runtime, input);
  const debtId = String(input.debtId);
  const reason = String(input.reason).trim();
  const debt = runtime.stores.ledger.getDebtById(debtId);
  if (!debt) throw new BelayServiceError("DEBT_NOT_FOUND", `Debt "${debtId}" not found.`);
  if (debt.resolvedAt !== null) {
    throw new BelayServiceError("INVALID_INPUT", `Debt "${debtId}" is already resolved.`);
  }
  const decision = await runtime.authority.authorize("debt_waive", {
    sessionId: session.sessionId,
    repoPath: debt.repoPath,
    scopeDigest: runtime.hash.sha256Hex(
      canonicalJson({ debtId, kind: debt.kind, scopeRef: debt.scopeRef, reason }),
    ),
    nonce: runtime.hash.randomId("dwaive"),
    trustedChannel: true,
  });
  if (!decision.granted) throw new BelayServiceError("AUTHORITY_REQUIRED", decision.reason ?? "Debt waiver denied.");
  const resolvedBy = `authority:${decision.actorKind}:${decision.actorId ?? "verified"}`;
  const now = runtime.clock.nowMs();
  runtime.stores.ledger.resolveDebt(debtId, resolvedBy, now);
  runtime.stores.ledger.updateSessionStatus(session.sessionId, session.status, now);
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "debt_waived",
    payload: { debtId, reason, resolvedBy },
    nowMs: now,
  });
  runtime.notify(session.sessionId);
  return { debt: runtime.stores.ledger.getDebtById(debtId) ?? debt, resolvedBy };
}

export async function handleApproveSignoff(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const session = requireSession(runtime, input);
  const note = strArg(input, "note") ?? null;
  const decision = await runtime.authority.authorize("delivery_signoff", {
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    scopeDigest: runtime.hash.sha256Hex(canonicalJson({ sessionId: session.sessionId, note })),
    nonce: runtime.hash.randomId("signoff"),
    trustedChannel: true,
  });
  if (!decision.granted) throw new BelayServiceError("AUTHORITY_REQUIRED", decision.reason ?? "Sign-off denied.");
  const now = runtime.clock.nowMs();
  const existing = runtime.metaStore.getSessionMeta(session.sessionId) ?? {
    sessionId: session.sessionId,
    projectId: null,
    hostId: null,
    environmentId: null,
    originThreadId: null,
    playbookId: null,
    signoff: null,
    updatedAt: now,
  };
  const meta = {
    ...existing,
    signoff: { approvedAt: now, actorId: decision.actorId ?? "bb_ui_client", note },
    updatedAt: now,
  };
  runtime.metaStore.upsertSessionMeta(meta);
  runtime.stores.ledger.updateSessionStatus(session.sessionId, session.status, now);
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "session_signoff_approved",
    payload: { note, actorId: meta.signoff.actorId },
    nowMs: now,
  });
  runtime.notify(session.sessionId);
  return { meta };
}

export async function handleResetBreaker(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const session = requireSession(runtime, input);
  const decision = await runtime.authority.authorize("breaker_reset", {
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    scopeDigest: runtime.hash.sha256Hex(
      canonicalJson({ sessionId: session.sessionId, action: "reset_breaker" }),
    ),
    nonce: runtime.hash.randomId("brk"),
    trustedChannel: true,
  });
  if (!decision.granted) throw new BelayServiceError("AUTHORITY_REQUIRED", decision.reason ?? "Breaker reset denied.");
  const now = runtime.clock.nowMs();
  const current = parseBreakerState(runtime.stores.loop.getLoopState(session.sessionId)?.stateJson ?? null);
  const next = resetCircuitBreaker(current, { authorityGranted: true, nowMs: now });
  runtime.stores.loop.putLoopState({
    sessionId: session.sessionId,
    stateJson: JSON.stringify(next),
    updatedAt: now,
  });
  runtime.stores.ledger.updateSessionStatus(session.sessionId, session.status, now);
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "breaker_reset",
    payload: { previousStatus: current.status, tripReason: current.tripReason },
    nowMs: now,
  });
  runtime.notify(session.sessionId);
  return { breaker: next };
}

export async function handlePolicyUpdate(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const scope = input.scope as "global" | "project";
  const projectId = strArg(input, "projectId");
  const actionKind = scope === "global" ? "global_policy_update" : "policy_relaxation";
  const decision = await runtime.authority.authorize(actionKind, {
    scopeDigest: runtime.hash.sha256Hex(canonicalJson({ scope, projectId: projectId ?? null })),
    nonce: runtime.hash.randomId("pol"),
    trustedChannel: true,
  });
  if (!decision.granted) throw new BelayServiceError("AUTHORITY_REQUIRED", decision.reason ?? "Policy update denied.");
  const now = runtime.clock.nowMs();
  if (scope === "global") {
    const next = BelayGlobalPolicySchema.parse(input.global ?? DEFAULT_BELAY_GLOBAL_POLICY);
    runtime.metaStore.setKv("policy:global", next, now);
    runtime.notify();
    return { global: next, project: null, effective: mergeBelayPoliciesMonotonic(next, null) };
  }
  if (!projectId) {
    throw new BelayServiceError("INVALID_INPUT", "projectId is required when scope='project'.");
  }
  const project = BelayProjectPolicySchema.parse(input.project ?? {});
  runtime.metaStore.setKv(`policy:project:${projectId}`, project, now);
  const global = runtime.getGlobalPolicy();
  runtime.notify();
  return { global, project, effective: mergeBelayPoliciesMonotonic(global, project) };
}
