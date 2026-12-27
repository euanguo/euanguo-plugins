import type {
  BelayStores,
  SessionService,
  StoredGateLedger,
  StoredReviewFinding,
} from "../belay-core/core/index.ts";
import { DEFAULT_LENS_TAG, type ReviewFindingRecord } from "../belay-core/index.ts";
import type { ClockPort, HashPort } from "../belay-core/ports/index.ts";
import type { BelaySessionDetail } from "../lib/bb-domain.ts";
import {
  BelayGlobalPolicySchema,
  BelayProjectPolicySchema,
  DEFAULT_BELAY_GLOBAL_POLICY,
  DEFAULT_SEAT_PROFILES,
  mergeBelayPoliciesMonotonic,
  SeatProfileSchema,
  type BelayGlobalPolicy,
  type BelayProjectPolicy,
  type EffectiveBelayPolicy,
  type SeatProfile,
} from "../lib/bb-policy.ts";
import { defaultSessionMeta, type BbMetaStore } from "./bb-sqlite-adapter.ts";
import { readSessionBreakerState } from "./runtime-breaker.ts";

export function projectGateLedgerView(g: StoredGateLedger) {
  return {
    ledgerId: g.ledgerId,
    sessionId: g.sessionId,
    repoPath: g.repoPath,
    tier: g.tier,
    status: g.status,
    jobId: g.jobId,
    headSha: g.headSha,
    treeFingerprintDigest: g.treeFingerprintDigest,
    treeContentDigest: g.treeContentDigest,
    commands: g.commands.map((c) => (typeof c === "string" ? c : [...c])),
    commandsDigest: g.commandsDigest,
    commandResults: [...g.commandResults],
    logPath: g.logPath,
    notifiedAt: g.notifiedAt ?? null,
    terminalHandledAt: g.terminalHandledAt ?? null,
    createdAt: g.createdAt,
    finishedAt: g.finishedAt,
  };
}

export function projectFindingView(f: StoredReviewFinding | ReviewFindingRecord): ReviewFindingRecord {
  const raisedByLenses = [...(f.raisedByLenses ?? [DEFAULT_LENS_TAG])];
  return {
    findingKey: f.findingKey,
    sessionId: f.sessionId,
    roundId: f.roundId,
    defectClass: f.defectClass,
    severity: f.severity,
    status: f.status,
    title: f.title,
    detail: f.detail,
    file: f.file,
    line: f.line,
    symbol: f.symbol,
    evidence: [...f.evidence],
    raisedBy: [...f.raisedBy],
    raisedByLenses,
    corroboratedCount: f.corroboratedCount ?? 1,
    corroboratedLensCount: f.corroboratedLensCount ?? raisedByLenses.length,
    disputeCount: f.disputeCount,
    disputeReason: f.disputeReason,
    closureProof: f.closureProof,
    closedBy: f.closedBy,
    resolutionKind: f.resolutionKind ?? null,
    disproofEvidence: f.disproofEvidence !== undefined ? f.disproofEvidence.map((item) => ({ ...item })) : [],
    disprovedBy: f.disprovedBy !== undefined ? [...f.disprovedBy] : [],
    disproveAttempts: f.disproveAttempts ?? 0,
    updatedAt: f.updatedAt,
  };
}

/** Session cockpit detail assembly, policy/profile defaults, and waiver revocation helpers. */
export function seedBelayDefaults(metaStore: BbMetaStore, nowMs: number): void {
  if (!BelayGlobalPolicySchema.safeParse(metaStore.getKv("policy:global")).success) {
    metaStore.setKv("policy:global", DEFAULT_BELAY_GLOBAL_POLICY, nowMs);
  }
  const existingIds = metaStore.getKv("profile.ids");
  if (!Array.isArray(existingIds)) {
    const ids: string[] = [];
    for (const profile of DEFAULT_SEAT_PROFILES) {
      metaStore.setKv(`profile:${profile.id}`, profile, nowMs);
      ids.push(profile.id);
    }
    metaStore.setKv("profile.ids", ids, nowMs);
  }
}

export function createPolicyAndProfileOps(metaStore: BbMetaStore, clock: ClockPort) {
  function getGlobalPolicy(): BelayGlobalPolicy {
    const parsed = BelayGlobalPolicySchema.safeParse(metaStore.getKv("policy:global"));
    return parsed.success ? parsed.data : DEFAULT_BELAY_GLOBAL_POLICY;
  }

  function getProjectPolicy(projectId: string): BelayProjectPolicy | null {
    const parsed = BelayProjectPolicySchema.safeParse(
      metaStore.getKv(`policy:project:${projectId}`),
    );
    return parsed.success ? parsed.data : null;
  }

  function getEffectivePolicy(projectId?: string | null): EffectiveBelayPolicy {
    return mergeBelayPoliciesMonotonic(
      getGlobalPolicy(),
      projectId ? getProjectPolicy(projectId) : null,
    );
  }

  function listProfiles(): SeatProfile[] {
    const rawIds = metaStore.getKv("profile.ids");
    const ids = Array.isArray(rawIds)
      ? rawIds.filter((x): x is string => typeof x === "string")
      : [];
    const out: SeatProfile[] = [];
    for (const id of ids) {
      const parsed = SeatProfileSchema.safeParse(metaStore.getKv(`profile:${id}`));
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  }

  function upsertProfile(profile: SeatProfile): SeatProfile {
    const valid = SeatProfileSchema.parse(profile);
    const now = clock.nowMs();
    metaStore.setKv(`profile:${valid.id}`, valid, now);
    const rawIds = metaStore.getKv("profile.ids");
    const ids = Array.isArray(rawIds)
      ? rawIds.filter((x): x is string => typeof x === "string")
      : [];
    if (!ids.includes(valid.id)) metaStore.setKv("profile.ids", [...ids, valid.id], now);
    return valid;
  }

  return { getGlobalPolicy, getProjectPolicy, getEffectivePolicy, listProfiles, upsertProfile };
}

export function createSessionDetailHelpers(deps: {
  readonly stores: BelayStores;
  readonly metaStore: BbMetaStore;
  readonly sessions: SessionService;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectiveBelayPolicy;
}) {
  const { stores, metaStore, sessions, clock, hash, getEffectivePolicy } = deps;

  function revokeEscalatedWaivers(sessionId: string): string[] {
    const findings = stores.review.listFindings({ sessionId });
    const revoked = metaStore.revokeEscalatedWaivers(sessionId, findings);
    const now = clock.nowMs();
    for (const item of revoked) {
      stores.ledger.appendEvent({
        eventId: hash.randomId("evt"),
        sessionId,
        eventType: "finding_waiver_revoked",
        payload: { findingKey: item.findingKey, reason: item.reason },
        nowMs: now,
      });
    }
    return revoked.map((item) => item.findingKey);
  }

  /**
   * Builds the cockpit projection. When the owning host is offline the live-tree probe is
   * degraded to the host-free ledger view: the audit NEVER claims `verified` without a live tree.
   */
  async function buildSessionDetail(
    sessionId?: string,
    repoPath?: string,
    options?: { readonly skipLiveProbe?: boolean },
  ): Promise<BelaySessionDetail> {
    const initial = sessions.status({
      ...(sessionId ? { sessionId } : {}),
      ...(repoPath ? { repoPath } : {}),
    });
    const sid = initial.session.sessionId;
    const meta = metaStore.getSessionMeta(sid) ?? defaultSessionMeta(sid, initial.session.updatedAt);
    const policy = getEffectivePolicy(meta.projectId);
    revokeEscalatedWaivers(sid);
    let live: Awaited<ReturnType<typeof sessions.inspectLiveStatus>>;
    let hostOffline = false;
    const buildLedgerOnly = () => {
      const offline = sessions.status({
        sessionId: sid,
        minBlockingSeverity: policy.minBlockingSeverity,
      });
      return {
        ...offline,
        // Never report a stale host-free snapshot as `verified`.
        auditStatus: offline.auditStatus === "verified" ? "unverified_commit" : offline.auditStatus,
        hostId: meta.hostId ?? "host_unresolved",
        liveHeadSha: null,
        liveTreeContentDigest: "",
        liveTreeFingerprintDigest: "",
        effectiveMinBlockingSeverity: policy.minBlockingSeverity,
      };
    };
    if (options?.skipLiveProbe) {
      hostOffline = true;
      live = buildLedgerOnly();
    } else {
      try {
        live = await sessions.inspectLiveStatus({
          sessionId: sid,
          ...(meta.hostId ? { hostId: meta.hostId } : {}),
          minBlockingSeverity: policy.minBlockingSeverity,
        });
      } catch {
        hostOffline = true;
        live = buildLedgerOnly();
      }
    }
    const scenarios = stores.ledger.listScenarios(sid);
    const debts = stores.ledger.listDebts({
      repoPath: live.session.repoPath,
      targetBranch: live.session.targetBranch,
    });
    const gateLedgers = stores.workspace.listGateLedgers(sid).map(projectGateLedgerView);
    const reviewRounds = stores.review.listRounds(sid).map((r) => ({
      roundId: r.roundId,
      sessionId: r.sessionId,
      repoPath: r.repoPath,
      status: r.status,
      isolationMode: r.isolationMode,
      snapshotPath: r.snapshotPath,
      snapshotTreeSha: r.snapshotTreeSha,
      headSha: r.headSha,
      treeContentDigest: r.treeContentDigest,
      minBlockingSeverity: r.minBlockingSeverity,
      diffScope: r.diffScope ?? "wave",
      notifiedAt: r.notifiedAt ?? null,
      terminalHandledAt: r.terminalHandledAt ?? null,
      requiredSeats: [...r.requiredSeats],
      intent: r.intent ?? null,
      mode: r.mode ?? "review",
      targetFindingKeys: [...(r.targetFindingKeys ?? [])],
      allowAutoCloseDisprovedP1: r.allowAutoCloseDisprovedP1 === true,
      rubricVersion: r.rubricVersion,
      softTimeoutMin: r.softTimeoutMin,
      hardTimeoutMin: r.hardTimeoutMin,
      summary: r.summary,
      createdAt: r.createdAt,
      finishedAt: r.finishedAt,
      seats: stores.review.listSeats(r.roundId).map((s) => ({
        roundId: s.roundId,
        seatKey: s.seatKey,
        providerId: s.providerId,
        model: s.model,
        vendorFamily: s.vendorFamily ?? null,
        lens: s.lens ?? "general",
        guidanceTrust: s.guidanceTrust ?? "trusted",
        instructionsDigest: s.instructionsDigest ?? null,
        skillNames: [...(s.skillNames ?? [])],
        disproofs: [...(s.disproofs ?? [])],
        status: s.status,
        actorId: s.actorId,
        hasActiveToken: s.nonceHash !== null,
        verdict: s.verdict,
        summary: s.summary,
        submittedAt: s.submittedAt,
      })),
    }));
    const findings = stores.review.listFindings({ sessionId: sid }).map(projectFindingView);
    const waivers = metaStore.listWaivers(sid);
    const commits = stores.workspace.listCommits(sid).map((c) => ({ ...c, paths: [...c.paths] }));
    const worktrees = stores.workspace.listWorktrees(sid);
    const events = stores.ledger.listEvents(sid, 100);
    const breakerRaw = readSessionBreakerState(stores, sid, live.session.updatedAt);
    const breaker = {
      ...breakerRaw,
      seenProgressDigests: [...breakerRaw.seenProgressDigests],
      seenFailedKeys: [...(breakerRaw.seenFailedKeys ?? [])],
      passedScenarioIds: [...breakerRaw.passedScenarioIds],
      everPassedScenarioIds: [...breakerRaw.everPassedScenarioIds],
    };
    return {
      session: live.session,
      meta,
      audit: {
        auditStatus: live.auditStatus,
        scenarioCounts: {
          total: live.scenarioCounts.total,
          pass: live.scenarioCounts.pass,
          stale: live.scenarioCounts.stale,
          fail: live.scenarioCounts.fail,
          blocked: live.scenarioCounts.blocked,
        },
        staleScenarioIds: [...live.staleScenarioIds],
        staleGateTiers: [...live.staleGateTiers],
        missingRequiredGateTiers: [...live.missingRequiredGateTiers],
        commitGateTier: policy.commitGateTier,
        finishGateTier: policy.finishGateTier,
        requireAcceptanceScenarios: live.requireAcceptanceScenarios,
        hostOffline,
        protectedViolations: [...live.protectedViolations],
        openBlockingFindings: live.openBlockingFindings,
        openDebtCount: live.openDebts.length,
        activeRoundCount: live.activeRounds.length,
        activeWorktreeCount: live.activeWorktrees.length,
        hasSignoff: meta.signoff !== null,
      },
      scenarios,
      debts,
      gateLedgers,
      reviewRounds,
      findings,
      waivers,
      commits,
      worktrees,
      events,
      breaker,
      decisions: stores.decision.listDecisions({ sessionId: sid, limit: 100 }),
    };
  }

  return { revokeEscalatedWaivers, buildSessionDetail };
}
