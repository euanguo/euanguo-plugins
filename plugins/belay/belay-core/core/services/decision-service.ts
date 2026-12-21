import {
  type DecisionActorKind,
  DecisionActorKindSchema,
  DecisionInputSchema,
  type DecisionKind,
  type DecisionOutcome,
  type DecisionRecord,
  escapePromptData,
  GitCommitShaSchema,
  type MinBlockingSeverity,
  type Reversibility,
  redactSecrets,
} from "../../domain/index.ts";
import {
  buildResumeCapsuleData,
  computeActiveDecisions,
  DecisionInvariantError,
  type DecisionValidationCode,
} from "../../kernel/index.ts";
import { formatResumeCapsule } from "../format/resume-capsule-format.ts";
import { type CoreServiceContext, makePrefixedId, requireSession } from "./context.ts";
import { BelayServiceError } from "./errors.ts";
import { inspectLiveSessionStatus } from "./session-live-status.ts";

const SOFT_CAP = 100;
const HARD_CAP = 250;
const MAX_DIGEST_CHARS = 900;
const DIGEST_CONTENT_BUDGET = 860;

function oneLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function clip(value: string, maxChars: number): string {
  const trimmed = oneLine(value);
  return trimmed.length <= maxChars ? trimmed : trimmed.slice(0, maxChars);
}

export function createDecisionService(ctx: CoreServiceContext) {
  function add(input: {
    readonly sessionId: string;
    readonly repoPath?: string;
    readonly actorKind: DecisionActorKind;
    readonly decision: unknown;
    readonly headSha?: string | null;
  }): { readonly decision: DecisionRecord; readonly warning: string | null } {
    const session = requireSession(ctx.stores, {
      sessionId: input.sessionId,
      ...(input.repoPath !== undefined ? { repoPath: input.repoPath } : {}),
    });
    const actorKind = DecisionActorKindSchema.parse(input.actorKind);
    const parsed = DecisionInputSchema.parse(input.decision);
    const headSha =
      input.headSha !== undefined && input.headSha !== null
        ? GitCommitShaSchema.parse(input.headSha)
        : null;
    const existingCount = ctx.stores.decision.countDecisions(session.sessionId);
    if (existingCount >= HARD_CAP) {
      throw new BelayServiceError(
        "DECISION_CAP_REACHED",
        `Session "${session.sessionId}" reached the hard decision cap (${HARD_CAP}).`,
      );
    }
    const decisionId = makePrefixedId("dec", ctx.hash);
    const draft: Omit<DecisionRecord, "seq"> = {
      decisionId,
      sessionId: session.sessionId,
      kind: parsed.kind,
      outcome: parsed.outcome,
      reversibility: parsed.reversibility,
      actorKind,
      title: redactSecrets(parsed.title).trim(),
      rationale: redactSecrets(parsed.rationale).trim(),
      evidenceRef: parsed.evidenceRef ?? null,
      supersedesId: parsed.supersedesId ?? null,
      headSha,
      createdAt: ctx.clock.nowMs(),
    };
    let decision: DecisionRecord;
    try {
      decision = ctx.stores.decision.appendDecision({ decision: draft });
    } catch (error) {
      if (error instanceof DecisionInvariantError) {
        const code: DecisionValidationCode = error.code;
        throw new BelayServiceError(code, error.message);
      }
      throw error;
    }
    const warning =
      existingCount + 1 >= SOFT_CAP
        ? `DECISION_SOFT_CAP_WARNING: session has ${existingCount + 1} decisions (soft cap ${SOFT_CAP}, hard cap ${HARD_CAP})`
        : null;
    return { decision, warning };
  }

  function list(input: {
    readonly sessionId: string;
    readonly kind?: DecisionKind;
    readonly outcome?: DecisionOutcome;
    readonly reversibility?: Reversibility;
    readonly onlyActive?: boolean;
    readonly limit?: number;
  }): DecisionRecord[] {
    const session = requireSession(ctx.stores, { sessionId: input.sessionId });
    return ctx.stores.decision.listDecisions({
      sessionId: session.sessionId,
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
      ...(input.reversibility !== undefined ? { reversibility: input.reversibility } : {}),
      ...(input.onlyActive !== undefined ? { onlyActive: input.onlyActive } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    });
  }

  async function buildResume(input: {
    readonly sessionId: string;
    readonly repoPath?: string;
    readonly hostId?: string;
    readonly format?: "concise" | "detailed";
    readonly minBlockingSeverity?: MinBlockingSeverity;
    /** Human delivery sign-off state; defaults to `"none"` (never inferred from liveness). */
    readonly signoffStatus?: "approved" | "none";
  }): Promise<string> {
    const live = await inspectLiveSessionStatus(ctx, {
      sessionId: input.sessionId,
      ...(input.repoPath !== undefined ? { repoPath: input.repoPath } : {}),
      ...(input.hostId !== undefined ? { hostId: input.hostId } : {}),
      ...(input.minBlockingSeverity !== undefined
        ? { minBlockingSeverity: input.minBlockingSeverity }
        : {}),
    });
    const decisions = ctx.stores.decision.listDecisions({
      sessionId: live.session.sessionId,
      limit: 500,
    });
    const data = buildResumeCapsuleData({
      session: {
        sessionId: live.session.sessionId,
        title: live.session.title,
        status: live.session.status,
        targetBranch: live.session.targetBranch,
        repoPath: live.session.repoPath,
        baseSha: live.session.baseSha,
        waveBaseSha: live.session.waveBaseSha ?? null,
        checkpointSha: live.session.checkpointSha,
        headSha: live.liveHeadSha,
      },
      auditStatus: live.auditStatus,
      scenarioCounts: live.scenarioCounts,
      staleScenarioIds: live.staleScenarioIds,
      staleGateTiers: live.staleGateTiers,
      protectedViolations: live.protectedViolations,
      effectiveMinBlockingSeverity: live.effectiveMinBlockingSeverity,
      breaker:
        live.breaker !== null
          ? { status: live.breaker.status, tripReason: live.breaker.tripReason }
          : null,
      totalIterations: live.breaker?.totalIterations ?? 0,
      signoffStatus: input.signoffStatus ?? "none",
      findings: ctx.stores.review.listFindings({ sessionId: live.session.sessionId }),
      scenarios: ctx.stores.ledger.listScenarios(live.session.sessionId),
      openDebts: live.openDebts,
      activeRounds: live.activeRounds,
      activeWorktrees: live.activeWorktrees,
      decisions,
    });
    return formatResumeCapsule({
      data,
      format: input.format ?? "concise",
      ...(ctx.spillPort !== undefined ? { spillPort: ctx.spillPort } : {}),
      spillName: `resume-${live.session.sessionId}`,
    });
  }

  function isEvidenceAnchored(sessionId: string, decision: DecisionRecord): boolean {
    const evidence = decision.evidenceRef;
    if (evidence === null) return false;
    const ref = evidence.ref;
    switch (evidence.kind) {
      case "gate":
        return ctx.stores.workspace
          .listGateLedgers(sessionId)
          .some((ledger) => ledger.ledgerId === ref);
      case "review":
        return ctx.stores.review.listRounds(sessionId).some((round) => round.roundId === ref);
      case "commit":
        return ctx.stores.workspace
          .listCommits(sessionId)
          .some((commit) => commit.commitId === ref || commit.sha === ref);
      case "debt":
        return ctx.stores.ledger.getDebtById(ref) !== null;
      case "decision":
        return ctx.stores.decision.getDecision(sessionId, ref) !== null;
      case "receipt":
        return ctx.stores.ledger.getReceiptByDigest(ref) !== null;
      case "finding":
        return ctx.stores.review.getFinding(sessionId, ref) !== null;
      case "file":
      case "test":
        return false;
      default:
        return false;
    }
  }

  function renderDigestLine(
    label: "dead_end" | "one_way",
    sessionId: string,
    decision: DecisionRecord,
    currentHeadSha: string | null,
  ): string {
    const flags: string[] = [];
    if (!isEvidenceAnchored(sessionId, decision)) flags.push("[UNANCHORED]");
    if (
      decision.headSha !== null &&
      currentHeadSha !== null &&
      decision.headSha.toLowerCase() !== currentHeadSha.toLowerCase()
    ) {
      flags.push("[STALE_HEAD]");
    }
    const evidence =
      decision.evidenceRef === null
        ? "none"
        : `${decision.evidenceRef.kind}:${clip(decision.evidenceRef.ref, 80)}`;
    const raw = [
      label,
      decision.decisionId,
      `seq=${decision.seq}`,
      decision.outcome,
      decision.reversibility,
      `head=${decision.headSha?.slice(0, 12) ?? "none"}`,
      `title=${clip(decision.title, 80)}`,
      `evidence=${evidence}`,
      ...flags,
    ].join(" ");
    return escapePromptData(redactSecrets(raw));
  }

  /** Compact anti-anchoring digest for blind-review prompts (never includes rationale prose). */
  function buildBlindReviewDecisionDigest(input: {
    readonly sessionId: string;
    readonly currentHeadSha: string | null;
  }): string {
    const session = requireSession(ctx.stores, { sessionId: input.sessionId });
    const decisions = ctx.stores.decision.listDecisions({
      sessionId: session.sessionId,
      limit: 500,
    });
    const active = computeActiveDecisions(decisions);
    const deadEndIds = new Set(active.deadEnds.map((decision) => decision.decisionId));
    const oneWay = active.oneWay.filter((decision) => !deadEndIds.has(decision.decisionId));
    const header = `decisions active=${active.active.length} total=${decisions.length} one_way=${active.oneWay.length} dead_ends=${active.deadEnds.length}`;
    const entries = [
      ...active.deadEnds.map((decision) => ({ label: "dead_end" as const, decision })),
      ...oneWay.map((decision) => ({ label: "one_way" as const, decision })),
    ].sort(
      (left, right) =>
        right.decision.seq - left.decision.seq ||
        (left.decision.decisionId < right.decision.decisionId ? -1 : 1),
    );
    const lines: string[] = [escapePromptData(redactSecrets(header))];
    let omitted = 0;
    for (const entry of entries) {
      const line = renderDigestLine(
        entry.label,
        session.sessionId,
        entry.decision,
        input.currentHeadSha,
      );
      const candidate = [...lines, line].join("\n");
      if (candidate.length <= DIGEST_CONTENT_BUDGET) {
        lines.push(line);
      } else {
        omitted += 1;
      }
    }
    if (omitted > 0) {
      const suffix = `omitted: ${omitted}`;
      if (`${lines.join("\n")}\n${suffix}`.length <= MAX_DIGEST_CHARS) lines.push(suffix);
    }
    return lines.join("\n").slice(0, MAX_DIGEST_CHARS);
  }

  return { add, list, buildResume, buildBlindReviewDecisionDigest };
}

export type DecisionService = ReturnType<typeof createDecisionService>;
