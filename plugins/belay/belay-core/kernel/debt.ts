import type { AuditStatus, DebtRecord, FindingSeverity } from "../domain/index.ts";

/** Rules that can NEVER be converted into deferred_debt. */
export const NON_DEFERRABLE_VIOLATIONS = [
  "protected_path",
  "test_skipped",
  "test_only",
  "test_deleted",
  "frozen_sibling_modified",
  "frozen_sibling_deleted",
] as const;

export const DEFAULT_MAX_DEFERRED_DEBT_PER_BRANCH = 3;

/** Pure POSIX repo-relative path normalizer (zero `node:*` imports). */
export function normalizeDebtScopePath(rawPath: string): string {
  if (rawPath.includes("\0")) {
    throw new Error("Path contains forbidden NUL byte");
  }
  const slashed = rawPath.replaceAll("\\", "/").trim();
  if (slashed.length === 0) return "";
  const isAbs = slashed.startsWith("/");
  const segments = slashed.split("/");
  const stack: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!isAbs) {
        stack.push("..");
      }
      continue;
    }
    stack.push(seg);
  }
  const joined = `${isAbs ? "/" : ""}${stack.join("/")}`;
  return joined === "." ? "" : joined;
}

function tryNormalizeDebtPath(raw: string): string | null {
  try {
    const normalized = normalizeDebtScopePath(raw);
    return normalized.length > 0 ? normalized : null;
  } catch {
    return null;
  }
}

export interface DebtScopeCandidates {
  readonly trimmed: string;
  readonly rulePrefix: string | null;
  readonly pathCandidates: ReadonlySet<string>;
}

/**
 * Extracts canonical candidates from a debt `scopeRef`:
 * handles whitespace trimming, `./` and `\` path normalization,
 * trailing `:line[:col]`, and `ruleId:path[:line[:col]]`.
 */
export function buildDebtScopeCandidates(scopeRef: string): DebtScopeCandidates {
  const trimmed = scopeRef.trim();
  const pathCandidates = new Set<string>();
  const addWithOptionalLine = (candidate: string): void => {
    const direct = tryNormalizeDebtPath(candidate);
    if (direct !== null) pathCandidates.add(direct);
    const locMatch = /^(.*?):(\d+)(?::(\d+))?$/u.exec(candidate);
    if (locMatch?.[1] !== undefined) {
      const stripped = tryNormalizeDebtPath(locMatch[1]);
      if (stripped !== null) pathCandidates.add(stripped);
    }
  };
  addWithOptionalLine(trimmed);

  let rulePrefix: string | null = null;
  const firstColon = trimmed.indexOf(":");
  if (firstColon > 0) {
    const prefix = trimmed.slice(0, firstColon).trim();
    const rest = trimmed.slice(firstColon + 1).trim();
    if (prefix.length > 0 && !/^\d+$/u.test(rest)) {
      rulePrefix = prefix;
      if (rest.length > 0) addWithOptionalLine(rest);
    }
  }
  return { trimmed, rulePrefix, pathCandidates };
}

export function assertDeferrable(input: {
  readonly severity?: FindingSeverity;
  readonly violationRule?: string;
  readonly activeDebtCountOnBranch: number;
  readonly maxDeferredDebtPerBranch?: number;
  readonly authorityGranted?: boolean;
}): { readonly allowed: boolean; readonly code?: string; readonly reason?: string } {
  if (input.severity === "P0") {
    return {
      allowed: false,
      code: "P0_NOT_DEFERRABLE",
      reason: "P0 findings cannot be deferred as debt",
    };
  }
  if (
    input.violationRule &&
    (NON_DEFERRABLE_VIOLATIONS as readonly string[]).includes(input.violationRule)
  ) {
    return {
      allowed: false,
      code: "RULE_NOT_DEFERRABLE",
      reason: `violation "${input.violationRule}" cannot be deferred as debt`,
    };
  }
  const cap = input.maxDeferredDebtPerBranch ?? DEFAULT_MAX_DEFERRED_DEBT_PER_BRANCH;
  if (input.activeDebtCountOnBranch >= cap && input.authorityGranted !== true) {
    return {
      allowed: false,
      code: "DEBT_CAP_REACHED",
      reason: `active deferred debt on branch reached cap (${cap}); resolve existing debt or authorize via AuthorityPort`,
    };
  }
  return { allowed: true };
}

export function openDebtsForBranch(
  debts: readonly DebtRecord[],
  repoPath: string,
  targetBranch: string,
): readonly DebtRecord[] {
  return debts.filter(
    (debt) =>
      debt.resolvedAt === null && debt.repoPath === repoPath && debt.targetBranch === targetBranch,
  );
}

export function evaluateBranchPromotion(input: {
  readonly debts: readonly DebtRecord[];
  readonly repoPath: string;
  readonly targetBranch: string;
}): {
  readonly allowed: boolean;
  readonly auditStatus: AuditStatus;
  readonly blockingDebtIds: readonly string[];
} {
  const open = openDebtsForBranch(input.debts, input.repoPath, input.targetBranch);
  if (open.length === 0) {
    return { allowed: true, auditStatus: "verified", blockingDebtIds: [] };
  }
  return {
    allowed: false,
    auditStatus: "verified_with_debt",
    blockingDebtIds: open.map((debt) => debt.debtId),
  };
}
