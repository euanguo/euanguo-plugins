import type { DecisionRecord } from "../domain/index.ts";

export type DecisionValidationCode =
  "DECISION_SUPERSEDE_FORBIDDEN" | "DECISION_INVALID_SUPERSEDE" | "DECISION_EVIDENCE_REQUIRED";

/** Pure kernel invariant error; core services map it to `BelayServiceError`. */
export class DecisionInvariantError extends Error {
  readonly code: DecisionValidationCode;

  constructor(code: DecisionValidationCode, message: string) {
    super(message);
    this.name = "DecisionInvariantError";
    this.code = code;
  }
}

export interface ValidateDecisionInsertInput {
  readonly candidate: DecisionRecord;
  readonly existing: readonly DecisionRecord[];
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** Detects any cycle in the append-only supersede chain (including self-references). */
export function hasSupersedeCycle(
  decisions: readonly Pick<DecisionRecord, "decisionId" | "supersedesId">[],
): boolean {
  const next = new Map<string, string>();
  for (const decision of decisions) {
    if (decision.supersedesId !== null) {
      next.set(decision.decisionId, decision.supersedesId);
    }
  }
  for (const start of next.keys()) {
    const seen = new Set<string>();
    let cursor: string | undefined = start;
    while (cursor !== undefined) {
      if (seen.has(cursor)) return true;
      seen.add(cursor);
      cursor = next.get(cursor);
    }
  }
  return false;
}

export interface ActiveDecisionsSummary {
  /** Unsyperseded decisions, ordered `seq DESC` (newest first). */
  readonly active: readonly DecisionRecord[];
  /** Unsyperseded dead-ends (`reverted` / `blocked`). */
  readonly deadEnds: readonly DecisionRecord[];
  /** Unsyperseded `one_way` decisions (including one-way dead-ends). */
  readonly oneWay: readonly DecisionRecord[];
}

/** Pure active/dead-end/one-way set computation with deterministic ordering. */
export function computeActiveDecisions(
  decisions: readonly DecisionRecord[],
): ActiveDecisionsSummary {
  const sorted = [...decisions].sort(
    (left, right) => right.seq - left.seq || compareIds(left.decisionId, right.decisionId),
  );
  const supersededIds = new Set<string>();
  for (const decision of sorted) {
    if (decision.supersedesId !== null) supersededIds.add(decision.supersedesId);
  }
  const active = sorted.filter((decision) => !supersededIds.has(decision.decisionId));
  return {
    active,
    deadEnds: active.filter(
      (decision) => decision.outcome === "reverted" || decision.outcome === "blocked",
    ),
    oneWay: active.filter((decision) => decision.reversibility === "one_way"),
  };
}

function requireEvidence(candidate: DecisionRecord): void {
  const needsEvidence =
    candidate.outcome === "reverted" ||
    (candidate.kind === "experiment" && candidate.outcome === "accepted");
  if (!needsEvidence) return;
  if (candidate.evidenceRef === null || candidate.evidenceRef.ref.trim().length === 0) {
    throw new DecisionInvariantError(
      "DECISION_EVIDENCE_REQUIRED",
      `DECISION_EVIDENCE_REQUIRED: outcome "${candidate.outcome}" requires a structured evidenceRef`,
    );
  }
}

function validateSupersede(input: ValidateDecisionInsertInput): void {
  const { candidate, existing } = input;
  const supersedesId = candidate.supersedesId;
  if (supersedesId === null) return;
  if (supersedesId === candidate.decisionId) {
    throw new DecisionInvariantError(
      "DECISION_INVALID_SUPERSEDE",
      "DECISION_INVALID_SUPERSEDE: a decision cannot supersede itself",
    );
  }
  const target = existing.find(
    (decision) =>
      decision.decisionId === supersedesId && decision.sessionId === candidate.sessionId,
  );
  if (target === undefined) {
    throw new DecisionInvariantError(
      "DECISION_INVALID_SUPERSEDE",
      `DECISION_INVALID_SUPERSEDE: supersede target "${supersedesId}" does not exist in this session`,
    );
  }
  if (candidate.actorKind === "agent") {
    const maySupersede =
      target.actorKind === "agent" &&
      target.outcome !== "reverted" &&
      target.outcome !== "blocked" &&
      target.reversibility !== "one_way";
    if (!maySupersede) {
      throw new DecisionInvariantError(
        "DECISION_SUPERSEDE_FORBIDDEN",
        `DECISION_SUPERSEDE_FORBIDDEN: agents may not supersede ${target.actorKind}/${target.outcome}/${target.reversibility} decision "${target.decisionId}"`,
      );
    }
  }
  const alreadySuperseded = existing.some(
    (decision) =>
      decision.sessionId === candidate.sessionId && decision.supersedesId === supersedesId,
  );
  if (alreadySuperseded) {
    throw new DecisionInvariantError(
      "DECISION_INVALID_SUPERSEDE",
      `DECISION_INVALID_SUPERSEDE: decision "${supersedesId}" was already superseded (no forks)`,
    );
  }
  if (candidate.seq <= target.seq) {
    throw new DecisionInvariantError(
      "DECISION_INVALID_SUPERSEDE",
      `DECISION_INVALID_SUPERSEDE: sequence ${candidate.seq} must be strictly greater than target sequence ${target.seq}`,
    );
  }
  if (hasSupersedeCycle([...existing, candidate])) {
    throw new DecisionInvariantError(
      "DECISION_INVALID_SUPERSEDE",
      "DECISION_INVALID_SUPERSEDE: supersede chain would create a cycle",
    );
  }
}

/** Validates append-only invariants before a plain `INSERT` into `belay_decisions`. */
export function validateDecisionInsert(input: ValidateDecisionInsertInput): void {
  const { candidate, existing } = input;
  if (!Number.isInteger(candidate.seq) || candidate.seq < 1) {
    throw new DecisionInvariantError(
      "DECISION_INVALID_SUPERSEDE",
      `DECISION_INVALID_SUPERSEDE: sequence must be an integer >= 1 (received ${candidate.seq})`,
    );
  }
  if (existing.some((decision) => decision.decisionId === candidate.decisionId)) {
    throw new DecisionInvariantError(
      "DECISION_INVALID_SUPERSEDE",
      `DECISION_INVALID_SUPERSEDE: decision "${candidate.decisionId}" already exists (append-only)`,
    );
  }
  requireEvidence(candidate);
  validateSupersede(input);
}
