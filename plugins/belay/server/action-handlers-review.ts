import {
  canonicalJson,
  createInitialCircuitBreakerState,
  resetCircuitBreaker,
  type CircuitBreakerState,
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
import { requireTargetSession as requireSession, strArg } from "./action-runtime-types.ts";
import { projectFindingView } from "./session-detail.ts";
import { readSessionBreakerState } from "./runtime-breaker.ts";

function parseBreakerState(raw: string | null): CircuitBreakerState {
  if (!raw) return createInitialCircuitBreakerState(0);
  try {
    return JSON.parse(raw) as CircuitBreakerState;
  } catch {
    return createInitialCircuitBreakerState(0);
  }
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
  const reversibility =
    input.reversibility === "two_way" || input.reversibility === "one_way"
      ? (input.reversibility as "two_way" | "one_way")
      : undefined;
  const decision = await runtime.authority.authorize("delivery_signoff", {
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    scopeDigest: runtime.hash.sha256Hex(
      canonicalJson({ sessionId: session.sessionId, note, reversibility: reversibility ?? null }),
    ),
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
    signoff: {
      approvedAt: now,
      actorId: decision.actorId ?? "bb_ui_client",
      note,
      ...(reversibility !== undefined ? { reversibility } : {}),
    },
    updatedAt: now,
  };
  runtime.metaStore.upsertSessionMeta(meta);
  runtime.stores.ledger.updateSessionStatus(session.sessionId, session.status, now);
  runtime.stores.ledger.appendEvent({
    eventId: runtime.hash.randomId("evt"),
    sessionId: session.sessionId,
    eventType: "session_signoff_approved",
    payload: { note, actorId: meta.signoff.actorId, reversibility: reversibility ?? null },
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
  const current = readSessionBreakerState(runtime.stores, session.sessionId, now);
  const loopRaw = runtime.stores.loop.getLoopState(session.sessionId, "loop");
  const interactiveRaw = runtime.stores.loop.getLoopState(session.sessionId, "interactive");
  const nextLoop = resetCircuitBreaker(parseBreakerState(loopRaw?.stateJson ?? null), {
    authorityGranted: true,
    nowMs: now,
  });
  const nextInteractive = resetCircuitBreaker(parseBreakerState(interactiveRaw?.stateJson ?? null), {
    authorityGranted: true,
    nowMs: now,
  });
  runtime.stores.loop.putLoopState({
    sessionId: session.sessionId,
    scope: "loop",
    stateJson: JSON.stringify(nextLoop),
    updatedAt: now,
  });
  runtime.stores.loop.putLoopState({
    sessionId: session.sessionId,
    scope: "interactive",
    stateJson: JSON.stringify(nextInteractive),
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
  return { breaker: nextInteractive };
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
