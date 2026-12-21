import type {
  AntiGoodhartFinding,
  AntiGoodhartReport,
  AntiGoodhartRuleId,
  DebtRecord,
  MinBlockingSeverity,
  ReviewFindingRecord,
} from "../domain/index.ts";
import { openDebtsForBranch } from "./debt.ts";
import { isBlockingFinding, SEVERITY_RANK } from "./finding-reducer.ts";

/**
 * Pure commit readiness evaluator.
 *
 * Blocks unsafe commits deterministically on empty message, STALE_HEAD,
 * protected-path violations, unexcusable Anti-Goodhart rules, unexcused P1
 * findings, open blocking review findings, and open branch debt when targeting
 * a protected branch.
 */

const UNEXCUSABLE_ANTI_GOODHART_RULES = new Set<AntiGoodhartRuleId>([
  "test_skipped",
  "test_only",
  "test_deleted",
  "protected_path",
]);

const MIN_JUSTIFICATION_LEN = 8;

export interface CommitJustification {
  readonly ruleId: AntiGoodhartRuleId;
  readonly path: string;
  readonly reason: string;
}

export interface CommitReadinessInput {
  readonly message: string;
  readonly repoPath: string;
  readonly targetBranch: string | null;
  readonly protectedBranches?: readonly string[];
  readonly expectedHeadSha?: string | null;
  readonly actualHeadSha: string | null;
  readonly antiGoodhart?: AntiGoodhartReport;
  readonly protectedViolations?: readonly string[];
  readonly strictLangs?: boolean;
  readonly justifications?: readonly CommitJustification[];
  readonly reviewFindings?: readonly ReviewFindingRecord[];
  readonly debts?: readonly DebtRecord[];
  readonly minBlockingSeverity?: MinBlockingSeverity;
}

export type CommitReadinessCode =
  | "EMPTY_COMMIT_MESSAGE"
  | "STALE_HEAD"
  | "PROTECTED_VIOLATION"
  | "ANTI_GOODHART_FAILED"
  | "OPEN_BLOCKING_FINDINGS"
  | "OPEN_BRANCH_DEBT";

export type CommitReadinessDecision =
  | {
      readonly ok: true;
      readonly excusedFindings: readonly AntiGoodhartFinding[];
    }
  | {
      readonly ok: false;
      readonly code: CommitReadinessCode;
      readonly message: string;
      readonly reasons: readonly string[];
    };

function normalizePath(raw: string): string {
  let normalized = raw.replaceAll("\\", "/").trim();
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

function findMatchingJustification(
  finding: AntiGoodhartFinding,
  justifications: readonly CommitJustification[],
): CommitJustification | undefined {
  if (finding.severity === "P0" || UNEXCUSABLE_ANTI_GOODHART_RULES.has(finding.ruleId)) {
    return undefined;
  }
  const findingPath = normalizePath(finding.path);
  return justifications.find((entry) => {
    if (entry.ruleId !== finding.ruleId) return false;
    if (entry.reason.trim().length < MIN_JUSTIFICATION_LEN) return false;
    const entryPath = normalizePath(entry.path);
    return entryPath.length > 0 && entryPath === findingPath;
  });
}

function isProtectedBranch(
  targetBranch: string | null,
  protectedBranches: readonly string[],
): boolean {
  if (targetBranch === null || targetBranch.trim().length === 0) return false;
  const target = targetBranch.trim();
  return protectedBranches.some((branch) => branch.trim() === target);
}

export function evaluateCommitReadiness(input: CommitReadinessInput): CommitReadinessDecision {
  if (input.message.trim().length === 0) {
    return {
      ok: false,
      code: "EMPTY_COMMIT_MESSAGE",
      message: "Commit message must be non-empty.",
      reasons: ["EMPTY_COMMIT_MESSAGE"],
    };
  }

  if (input.expectedHeadSha !== undefined) {
    const expected = input.expectedHeadSha?.trim().toLowerCase() ?? null;
    const actual = input.actualHeadSha?.trim().toLowerCase() ?? null;
    if (expected !== actual) {
      return {
        ok: false,
        code: "STALE_HEAD",
        message: `STALE_HEAD: expected ${expected ?? "unborn"}, found ${actual ?? "unborn"}.`,
        reasons: [`expected=${expected ?? "unborn"}`, `actual=${actual ?? "unborn"}`],
      };
    }
  }

  const protectedPaths = new Set<string>(input.protectedViolations ?? []);
  for (const finding of input.antiGoodhart?.findings ?? []) {
    if (finding.ruleId === "protected_path") {
      protectedPaths.add(finding.path);
    }
  }
  if (protectedPaths.size > 0) {
    const sorted = [...protectedPaths].sort();
    return {
      ok: false,
      code: "PROTECTED_VIOLATION",
      message: `Protected path violation(s) block commit: ${sorted.slice(0, 8).join(", ")}`,
      reasons: sorted,
    };
  }

  const justifications = input.justifications ?? [];
  const strictLangs = input.strictLangs === true;
  const minBlockingSeverity = input.minBlockingSeverity ?? "P1";
  const blockingAntiGoodhart: string[] = [];
  const excusedFindings: AntiGoodhartFinding[] = [];

  for (const finding of input.antiGoodhart?.findings ?? []) {
    const isDegradedLang = finding.ruleId === "language_parser_unavailable";
    if (isDegradedLang && !strictLangs) {
      continue;
    }
    const isBlockingSeverity =
      SEVERITY_RANK[finding.severity] <= SEVERITY_RANK[minBlockingSeverity];
    const isUnexcusableRule = UNEXCUSABLE_ANTI_GOODHART_RULES.has(finding.ruleId);
    if (!isBlockingSeverity && !isUnexcusableRule) {
      continue;
    }
    const justification = findMatchingJustification(finding, justifications);
    if (justification !== undefined) {
      excusedFindings.push(finding);
      continue;
    }
    blockingAntiGoodhart.push(`${finding.severity}:${finding.ruleId}:${finding.path}`);
  }

  if (blockingAntiGoodhart.length > 0) {
    return {
      ok: false,
      code: "ANTI_GOODHART_FAILED",
      message: `Anti-Goodhart violations block commit: ${blockingAntiGoodhart.slice(0, 8).join(", ")}`,
      reasons: blockingAntiGoodhart,
    };
  }

  const openBlocking = (input.reviewFindings ?? []).filter((finding) =>
    isBlockingFinding(finding, minBlockingSeverity),
  );
  if (openBlocking.length > 0) {
    const keys = openBlocking.map((finding) => `${finding.severity}:${finding.findingKey}`);
    return {
      ok: false,
      code: "OPEN_BLOCKING_FINDINGS",
      message: `${openBlocking.length} open blocking review finding(s) block commit.`,
      reasons: keys,
    };
  }

  const protectedBranches = input.protectedBranches ?? [];
  if (
    input.targetBranch !== null &&
    isProtectedBranch(input.targetBranch, protectedBranches) &&
    input.debts !== undefined
  ) {
    const openDebts = openDebtsForBranch(input.debts, input.repoPath, input.targetBranch);
    if (openDebts.length > 0) {
      const debtIds = openDebts.map((debt) => debt.debtId);
      return {
        ok: false,
        code: "OPEN_BRANCH_DEBT",
        message: `${openDebts.length} open debt record(s) block commit on protected branch '${input.targetBranch}'.`,
        reasons: debtIds,
      };
    }
  }

  return { ok: true, excusedFindings };
}
