import type { DecisionRecord, FindingSeverity, ReviewFindingStatus } from "../domain/index.ts";
import { computeActiveDecisions } from "./decision.ts";
import { isBlockingFinding } from "./finding-severity.ts";

/** Pure JS UTF-8 byte length (zero `node:buffer`; preserves `src/kernel/` purity). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function clipUtf8(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  let out = "";
  let bytes = 0;
  for (const char of text) {
    const size = utf8ByteLength(char);
    if (bytes + size > maxBytes) break;
    out += char;
    bytes += size;
  }
  return out;
}

function oneLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function clip(value: string, maxBytes: number): string {
  return clipUtf8(oneLine(value), maxBytes);
}

function shortSha(sha: string | null): string | null {
  return sha === null ? null : sha.slice(0, 12);
}

const T1_SESSION_BYTES = 24;
const T1_STATUS_BYTES = 12;
const T1_TITLE_BYTES = 24;
const T1_BRANCH_BYTES = 24;
const T1_REPO_BYTES = 20;
const T1_STALE_BYTES = 12;
const T1_PROTECTED_BYTES = 12;
const T1_BREAKER_REASON_BYTES = 20;
const T1_SIGNOFF_BYTES = 16;
const T1_MAX_LIST = 3;
const T2_BLOCKER_LIMIT = 3;
const T2_KEY_BYTES = 18;
const T2_TITLE_BYTES = 20;
const T2_NEXT_BYTES = 120;
const LINE_KEY_BYTES = 18;
const LINE_TITLE_BYTES = 20;
const LINE_DECISION_ID_BYTES = 24;
const LINE_KIND_BYTES = 12;
const LINE_SCOPE_BYTES = 14;
const LINE_REASON_BYTES = 20;
const LINE_MODE_BYTES = 8;
const LINE_BRANCH_BYTES = 14;

export type {
  ResumeCapsuleData,
  ResumeCapsuleInput,
} from "./resume-capsule-types.ts";

import type {
  ResumeBlocker,
  ResumeCapsuleData,
  ResumeCapsuleInput,
  ResumeDebtLine,
  ResumeDecisionLine,
  ResumeRoundLine,
  ResumeScenarioLine,
  ResumeWorktreeLine,
} from "./resume-capsule-types.ts";

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function blockerStatusRank(status: ReviewFindingStatus): number {
  if (status === "open") return 0;
  if (status === "disputed") return 1;
  return 2;
}

function scenarioVerdictRank(verdict: string): number {
  if (verdict === "FAIL") return 0;
  if (verdict === "BLOCKED") return 1;
  return 2;
}

function repoNameFromPath(repoPath: string): string {
  const parts = repoPath.split(/[/\\]/u).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? repoPath;
}

function toDecisionLine(decision: DecisionRecord): ResumeDecisionLine {
  return {
    decisionId: clip(decision.decisionId, LINE_DECISION_ID_BYTES),
    seq: decision.seq,
    kind: decision.kind,
    outcome: decision.outcome,
    reversibility: decision.reversibility,
    title: clip(decision.title, LINE_TITLE_BYTES),
  };
}

function formatEvidence(decision: DecisionRecord): string {
  const evidence = decision.evidenceRef;
  if (evidence === null) return "none";
  const sha = evidence.sha !== undefined ? `@${evidence.sha}` : "";
  return `${evidence.kind}:${clip(evidence.ref, 120)}${sha}`;
}

function computeNext(input: {
  readonly tier1: ResumeCapsuleData["tier1"];
  readonly blockers: readonly ResumeBlocker[];
  readonly openOrDisputedCount: number;
  readonly disprovedOnly: boolean;
  readonly scenarios: readonly ResumeScenarioLine[];
  readonly debts: readonly ResumeDebtLine[];
  readonly deadEnds: readonly ResumeDecisionLine[];
}): string {
  const { tier1 } = input;
  if (tier1.breakerStatus === "TRIPPED") {
    return "breaker TRIPPED; human AuthorityPort reset required before continuing";
  }
  if (tier1.protectedViolations.length > 0) {
    return `resolve protected_violation: ${tier1.protectedViolations[0] ?? "unknown"}`;
  }
  const firstOpen = input.blockers.find(
    (blocker) => blocker.status === "open" || blocker.status === "disputed",
  );
  if (input.openOrDisputedCount > 0 && firstOpen !== undefined) {
    const topKeys = input.blockers
      .filter((blocker) => blocker.status === "open" || blocker.status === "disputed")
      .slice(0, 2)
      .map((blocker) => `${blocker.severity}:${blocker.findingKey}`)
      .join(",");
    return `fix ${input.openOrDisputedCount} open/disputed blocking finding(s): ${topKeys}`;
  }
  if (input.disprovedOnly) {
    const first = input.blockers[0];
    return `all blockers are disproved_candidate; request human UI/AuthorityPort review.waive confirm for ${first?.findingKey ?? "unknown"}`;
  }
  if (tier1.staleGateTiers.length > 0) {
    return `rerun stale gate tier(s): ${tier1.staleGateTiers.join(",")}`;
  }
  if (tier1.staleScenarioIds.length > 0) {
    return `rerun stale scenario(s): ${tier1.staleScenarioIds.join(",")}`;
  }
  const nextScenario = input.scenarios.find((scenario) => scenario.verdict !== "PASS");
  if (nextScenario !== undefined) {
    return `advance next scenario: ${nextScenario.scenarioId}`;
  }
  const debt = input.debts[0];
  if (debt !== undefined) {
    return `resolve open debt: ${debt.debtId}`;
  }
  const deadEnd = input.deadEnds[0];
  if (deadEnd !== undefined) {
    return `avoid dead-end decision: ${deadEnd.decisionId}`;
  }
  if (tier1.auditStatus === "verified") {
    return "none: session verified";
  }
  return "continue current session work";
}

/** Builds a deterministic, bounded five-tier resume capsule (100% pure). */
export function buildResumeCapsuleData(input: ResumeCapsuleInput): ResumeCapsuleData {
  const staleScenarioIds = new Set(input.staleScenarioIds);
  const decisionsSorted = [...input.decisions].sort(
    (left, right) => right.seq - left.seq || compareStrings(left.decisionId, right.decisionId),
  );
  const active = computeActiveDecisions(decisionsSorted);
  const deadEnds = active.deadEnds;
  const deadEndIds = new Set(deadEnds.map((decision) => decision.decisionId));
  const oneWay = active.oneWay.filter((decision) => !deadEndIds.has(decision.decisionId));
  const oneWayIds = new Set(oneWay.map((decision) => decision.decisionId));
  const otherActive = active.active.filter(
    (decision) => !deadEndIds.has(decision.decisionId) && !oneWayIds.has(decision.decisionId),
  );

  const blockingFindings = input.findings
    .filter((finding) => isBlockingFinding(finding, input.effectiveMinBlockingSeverity))
    .sort(
      (left, right) =>
        SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity] ||
        compareStrings(left.findingKey, right.findingKey),
    );
  const blockers = [...blockingFindings]
    .sort(
      (left, right) =>
        blockerStatusRank(left.status) - blockerStatusRank(right.status) ||
        SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity] ||
        compareStrings(left.findingKey, right.findingKey),
    )
    .slice(0, T2_BLOCKER_LIMIT)
    .map((finding) => ({
      findingKey: clip(finding.findingKey, T2_KEY_BYTES),
      severity: finding.severity,
      status: finding.status,
      title: clip(finding.title, T2_TITLE_BYTES),
    }));
  const openOrDisputedCount = blockingFindings.filter(
    (finding) => finding.status === "open" || finding.status === "disputed",
  ).length;
  const disprovedOnly = blockingFindings.length > 0 && openOrDisputedCount === 0;

  const scenarioLines: ResumeScenarioLine[] = input.scenarios
    .filter((scenario) => scenario.verdict !== "PASS" || staleScenarioIds.has(scenario.scenarioId))
    .sort(
      (left, right) =>
        scenarioVerdictRank(left.verdict) - scenarioVerdictRank(right.verdict) ||
        compareStrings(left.scenarioId, right.scenarioId),
    )
    .map((scenario) => ({
      scenarioId: clip(scenario.scenarioId, LINE_KEY_BYTES),
      verdict: scenario.verdict,
      stale: scenario.verdict === "PASS" && staleScenarioIds.has(scenario.scenarioId),
      title: clip(scenario.title, LINE_TITLE_BYTES),
    }));

  const debtLines: ResumeDebtLine[] = [...input.openDebts]
    .sort((left, right) => compareStrings(left.debtId, right.debtId))
    .map((debt) => ({
      debtId: clip(debt.debtId, LINE_KEY_BYTES),
      kind: clip(debt.kind, LINE_KIND_BYTES),
      scopeRef: clip(debt.scopeRef, LINE_SCOPE_BYTES),
      reason: clip(debt.reason, LINE_REASON_BYTES),
    }));

  const roundLines: ResumeRoundLine[] = [...input.activeRounds]
    .sort((left, right) => compareStrings(left.roundId, right.roundId))
    .map((round) => ({
      roundId: clip(round.roundId, LINE_KEY_BYTES),
      mode: clip(round.mode ?? "review", LINE_MODE_BYTES),
      requiredSeats: round.requiredSeats.map((seat) => clip(seat, 24)).slice(0, 4),
    }));

  const worktreeLines: ResumeWorktreeLine[] = [...input.activeWorktrees]
    .sort((left, right) => compareStrings(left.worktreeId, right.worktreeId))
    .map((worktree) => ({
      worktreeId: clip(worktree.worktreeId, LINE_KEY_BYTES),
      branch: clip(worktree.branch, LINE_BRANCH_BYTES),
      status: clip(worktree.status, T1_STATUS_BYTES),
    }));

  const tier1: ResumeCapsuleData["tier1"] = {
    sessionId: clip(input.session.sessionId, T1_SESSION_BYTES),
    sessionTitle: clip(input.session.title, T1_TITLE_BYTES),
    sessionStatus: clip(input.session.status, T1_STATUS_BYTES),
    branch: clip(input.session.targetBranch, T1_BRANCH_BYTES),
    repoName: clip(repoNameFromPath(input.session.repoPath), T1_REPO_BYTES),
    baseSha: shortSha(input.session.baseSha),
    waveBaseSha: shortSha(input.session.waveBaseSha ?? null),
    checkpointSha: shortSha(input.session.checkpointSha),
    headSha: shortSha(input.session.headSha),
    auditStatus: input.auditStatus,
    minBlockingSeverity: input.effectiveMinBlockingSeverity,
    staleGateTiers: input.staleGateTiers
      .slice(0, T1_MAX_LIST)
      .map((tier) => clip(tier, T1_STALE_BYTES)),
    staleScenarioIds: input.staleScenarioIds
      .slice(0, T1_MAX_LIST)
      .map((scenarioId) => clip(scenarioId, T1_STALE_BYTES)),
    protectedViolations: input.protectedViolations
      .slice(0, T1_MAX_LIST)
      .map((path) => clip(path, T1_PROTECTED_BYTES)),
    counts: {
      totalScenarios: input.scenarioCounts.total,
      pass: input.scenarioCounts.pass,
      stale: input.scenarioCounts.stale,
      fail: input.scenarioCounts.fail,
      blocked: input.scenarioCounts.blocked,
      oneWay: active.oneWay.length,
      activeDecisions: active.active.length,
      totalDecisions: decisionsSorted.length,
      deadEnds: deadEnds.length,
      iterations: input.totalIterations,
      blockingFindings: blockingFindings.length,
      openDebts: debtLines.length,
      activeRounds: roundLines.length,
      activeWorktrees: worktreeLines.length,
    },
    breakerStatus: input.breaker?.status ?? "none",
    breakerReason:
      input.breaker?.tripReason !== undefined && input.breaker?.tripReason !== null
        ? clip(input.breaker.tripReason, T1_BREAKER_REASON_BYTES)
        : null,
    signoffStatus: clip(input.signoffStatus, T1_SIGNOFF_BYTES),
  };

  const next = clip(
    computeNext({
      tier1,
      blockers,
      openOrDisputedCount,
      disprovedOnly,
      scenarios: scenarioLines,
      debts: debtLines,
      deadEnds: deadEnds.map(toDecisionLine),
    }),
    T2_NEXT_BYTES,
  );

  const spillRecords: string[] = [];
  for (const decision of decisionsSorted) {
    spillRecords.push(
      [
        `decision ${decision.decisionId}`,
        `seq=${decision.seq}`,
        `kind=${decision.kind}`,
        `outcome=${decision.outcome}`,
        `rev=${decision.reversibility}`,
        `actor=${decision.actorKind}`,
        `head=${decision.headSha ?? "none"}`,
        `supersedes=${decision.supersedesId ?? "none"}`,
        `evidence=${formatEvidence(decision)}`,
        `title=${oneLine(decision.title)}`,
      ].join(" "),
    );
  }
  for (const finding of blockingFindings) {
    spillRecords.push(
      [
        `finding ${finding.findingKey}`,
        finding.severity,
        finding.status,
        `file=${finding.file ?? "none"}:${finding.line ?? 0}`,
        `title=${oneLine(finding.title)}`,
      ].join(" "),
    );
  }
  for (const scenario of scenarioLines) {
    spillRecords.push(
      `scenario ${scenario.scenarioId} ${scenario.verdict}${scenario.stale ? " stale" : ""} title=${oneLine(scenario.title)}`,
    );
  }
  for (const debt of debtLines) {
    spillRecords.push(
      `debt ${debt.debtId} ${debt.kind} scope=${debt.scopeRef} reason=${oneLine(debt.reason)}`,
    );
  }
  for (const round of roundLines) {
    spillRecords.push(
      `round ${round.roundId} ${round.mode} seats=${round.requiredSeats.join("|")}`,
    );
  }
  for (const worktree of worktreeLines) {
    spillRecords.push(`worktree ${worktree.worktreeId} ${worktree.branch} ${worktree.status}`);
  }

  return {
    tier1,
    tier2: {
      blockers,
      blockersTotal: blockingFindings.length,
      openOrDisputedCount,
      disprovedOnly,
      next,
    },
    tier3: {
      findings: blockingFindings.map((finding) => ({
        findingKey: clip(finding.findingKey, LINE_KEY_BYTES),
        severity: finding.severity,
        status: finding.status,
        title: clip(finding.title, LINE_TITLE_BYTES),
      })),
      scenarios: scenarioLines,
      debts: debtLines,
    },
    tier4: { rounds: roundLines, worktrees: worktreeLines },
    tier5: {
      deadEnds: deadEnds.map(toDecisionLine),
      oneWay: oneWay.map(toDecisionLine),
      active: otherActive.map(toDecisionLine),
    },
    spillRecords,
  };
}
