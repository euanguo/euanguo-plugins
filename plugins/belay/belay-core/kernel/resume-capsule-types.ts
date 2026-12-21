import type {
  AcceptanceScenario,
  AuditStatus,
  DebtRecord,
  DecisionRecord,
  FindingSeverity,
  MinBlockingSeverity,
  ReviewFindingRecord,
  ReviewFindingStatus,
  ReviewRoundRecord,
  WorktreeRecord,
} from "../domain/index.ts";

export interface ResumeCapsuleInput {
  readonly session: {
    readonly sessionId: string;
    readonly title: string;
    readonly status: string;
    readonly targetBranch: string;
    readonly repoPath: string;
    readonly baseSha: string | null;
    /** Last guarded wave boundary (optional; rendered as `wave_base` when present). */
    readonly waveBaseSha?: string | null;
    readonly checkpointSha: string | null;
    readonly headSha: string | null;
  };
  readonly auditStatus: AuditStatus;
  readonly scenarioCounts: {
    readonly total: number;
    readonly pass: number;
    readonly stale: number;
    readonly fail: number;
    readonly blocked: number;
  };
  readonly staleScenarioIds: readonly string[];
  readonly staleGateTiers: readonly string[];
  readonly protectedViolations: readonly string[];
  readonly effectiveMinBlockingSeverity: MinBlockingSeverity;
  readonly breaker: { readonly status: string; readonly tripReason: string | null } | null;
  readonly totalIterations: number;
  readonly signoffStatus: string;
  readonly findings: readonly ReviewFindingRecord[];
  readonly scenarios: readonly AcceptanceScenario[];
  readonly openDebts: readonly DebtRecord[];
  readonly activeRounds: readonly ReviewRoundRecord[];
  readonly activeWorktrees: readonly WorktreeRecord[];
  readonly decisions: readonly DecisionRecord[];
}

export type ResumeBlocker = {
  readonly findingKey: string;
  readonly severity: FindingSeverity;
  readonly status: ReviewFindingStatus;
  readonly title: string;
};

type ResumeFindingLine = {
  readonly findingKey: string;
  readonly severity: FindingSeverity;
  readonly status: ReviewFindingStatus;
  readonly title: string;
};

export type ResumeScenarioLine = {
  readonly scenarioId: string;
  readonly verdict: string;
  readonly stale: boolean;
  readonly title: string;
};

export type ResumeDebtLine = {
  readonly debtId: string;
  readonly kind: string;
  readonly scopeRef: string;
  readonly reason: string;
};

export type ResumeRoundLine = {
  readonly roundId: string;
  readonly mode: string;
  readonly requiredSeats: readonly string[];
};

export type ResumeWorktreeLine = {
  readonly worktreeId: string;
  readonly branch: string;
  readonly status: string;
};

export type ResumeDecisionLine = {
  readonly decisionId: string;
  readonly seq: number;
  readonly kind: string;
  readonly outcome: string;
  readonly reversibility: string;
  readonly title: string;
};

export interface ResumeCapsuleData {
  readonly tier1: {
    readonly sessionId: string;
    readonly sessionTitle: string;
    readonly sessionStatus: string;
    readonly branch: string;
    readonly repoName: string;
    readonly baseSha: string | null;
    /** Short wave-boundary sha, or `null` when the session has no guarded wave yet. */
    readonly waveBaseSha?: string | null;
    readonly checkpointSha: string | null;
    readonly headSha: string | null;
    readonly auditStatus: AuditStatus;
    readonly minBlockingSeverity: MinBlockingSeverity;
    readonly staleGateTiers: readonly string[];
    readonly staleScenarioIds: readonly string[];
    readonly protectedViolations: readonly string[];
    readonly counts: {
      readonly totalScenarios: number;
      readonly pass: number;
      readonly stale: number;
      readonly fail: number;
      readonly blocked: number;
      readonly oneWay: number;
      readonly activeDecisions: number;
      readonly totalDecisions: number;
      readonly deadEnds: number;
      readonly iterations: number;
      readonly blockingFindings: number;
      readonly openDebts: number;
      readonly activeRounds: number;
      readonly activeWorktrees: number;
    };
    readonly breakerStatus: string;
    readonly breakerReason: string | null;
    readonly signoffStatus: string;
  };
  readonly tier2: {
    readonly blockers: readonly ResumeBlocker[];
    readonly blockersTotal: number;
    readonly openOrDisputedCount: number;
    readonly disprovedOnly: boolean;
    readonly next: string;
  };
  readonly tier3: {
    readonly findings: readonly ResumeFindingLine[];
    readonly scenarios: readonly ResumeScenarioLine[];
    readonly debts: readonly ResumeDebtLine[];
  };
  readonly tier4: {
    readonly rounds: readonly ResumeRoundLine[];
    readonly worktrees: readonly ResumeWorktreeLine[];
  };
  readonly tier5: {
    readonly deadEnds: readonly ResumeDecisionLine[];
    readonly oneWay: readonly ResumeDecisionLine[];
    readonly active: readonly ResumeDecisionLine[];
  };
  /** Complete, un-folded records for `SpillPort` overflow. */
  readonly spillRecords: readonly string[];
}
