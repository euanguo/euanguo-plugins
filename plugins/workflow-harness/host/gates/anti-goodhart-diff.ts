import { safeRelativePath } from "../support/fs-safe.ts";

/** Diff hunk parsing and token rules for the Anti-Goodhart guard. */

export interface DiffLine {
  readonly file: string;
  readonly lineNumber: number;
  readonly text: string;
}

export const TEST_FILE_PATTERN =
  /(^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.go$|test_[^/]+\.py$|_test\.py$|(?:Test)\.(?:java|kt|cs)$/iu;

export const TEST_SKIP_PATTERNS: readonly { ruleId: string; pattern: RegExp }[] = [
  { ruleId: "test_skipped", pattern: /\b(?:it|test|describe|suite|context)\.skip\s*\(/u },
  { ruleId: "test_only", pattern: /\b(?:it|test|describe)\.only\s*\(/u },
  { ruleId: "test_skipped", pattern: /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/u },
  { ruleId: "test_skipped", pattern: /@pytest\.mark\.(?:skip|skipif|xfail)\b/u },
  { ruleId: "test_skipped", pattern: /\bt\.Skip(?:f|Now)?\s*\(/u },
  { ruleId: "test_skipped", pattern: /#\[\s*ignore(?:\s*=|\s*\])/u },
  { ruleId: "test_todo", pattern: /\b(?:it|test|describe)\.(?:todo|fixme)\s*\(/u },
];

export const THRESHOLD_PATTERN =
  /\b(?:minKillRatePct|killRate|mutationScore|coverageThreshold|minCoverage|minPassRate|passThreshold|branchesThreshold|linesThreshold|statementsThreshold|functionsThreshold)\s*[:=]\s*0(?:\.0+)?\b/iu;

export const CODE_TYPE_ESCAPE_PATTERN = /\bas\s+unknown\s+as\b|\bas\s+any\b/u;
export const COMMENT_TYPE_ESCAPE_PATTERN = /@ts-ignore|@ts-nocheck|@ts-expect-error\b/u;
const ASSERTION_PATTERNS: readonly RegExp[] = [
  /\bassert\./gu,
  /\bexpect\s*\(/gu,
  /\bt\.Error(?:f)?\b/gu,
  /\bt\.Fatal(?:f)?\b/gu,
  /\bpytest\.raises\b/gu,
  /^\s*assert(?!\s*\.)\b/gu,
  /\bassert(?:_eq|_ne)?!/gu,
];
const LOOP_OR_TABLE_PATTERN = /\bfor\s*\(|^\s*for\s+|\.each\s*\(|\b(?:test|it)\.each\b/u;

export function isTestFile(relativePath: string): boolean {
  return TEST_FILE_PATTERN.test(relativePath);
}

export function countAssertions(codeLine: string): number {
  let count = 0;
  for (const pattern of ASSERTION_PATTERNS) {
    const matches = codeLine.match(pattern);
    if (matches) count += matches.length;
  }
  return count;
}

export function hasLoopOrTablePattern(codeLine: string): boolean {
  return LOOP_OR_TABLE_PATTERN.test(codeLine);
}

function unquoteDiffPath(raw: string): string {
  const trimmed = raw.split("\t")[0]?.trim() ?? "";
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/gu, '"').replace(/\\\\/gu, "\\");
  }
  return trimmed;
}

/** Parse unified diff hunks into 1-indexed added/deleted lines with exact file line numbers. */
export function collectDiffLines(diff: string): { readonly added: DiffLine[]; readonly deleted: DiffLine[] } {
  const added: DiffLine[] = [];
  const deleted: DiffLine[] = [];
  let file = "";
  let oldLine = 0;
  let newLine = 0;
  for (const rawLine of diff.split(/\r?\n/u)) {
    if (rawLine.startsWith("+++ ")) {
      const target = unquoteDiffPath(rawLine.slice(4));
      file = target === "/dev/null" ? "" : target.startsWith("b/") ? target.slice(2) : target;
      continue;
    }
    if (rawLine.startsWith("--- ")) continue;
    if (rawLine.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(rawLine);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
      }
      continue;
    }
    if (file.length === 0) continue;
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      added.push({ file, lineNumber: newLine, text: rawLine.slice(1) });
      newLine += 1;
    } else if (rawLine.startsWith("-") && !rawLine.startsWith("---")) {
      deleted.push({ file, lineNumber: oldLine, text: rawLine.slice(1) });
      oldLine += 1;
    } else if (rawLine.startsWith(" ")) {
      oldLine += 1;
      newLine += 1;
    }
  }
  return { added, deleted };
}

export function collectAddedLines(diff: string): DiffLine[] {
  return [...collectDiffLines(diff).added];
}

export function collectDeletedLines(diff: string): DiffLine[] {
  return [...collectDiffLines(diff).deleted];
}

export function materializeJustifications(raw: readonly string[]): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const entry of raw) {
    const match = /^([^:]+?)\s*(?::|\u2014|\u2013)\s*(.+)$/u.exec(entry.trim());
    if (!match) continue;
    const file = match[1];
    const reason = match[2];
    if (file === undefined || reason === undefined) continue;
    const normalized = safeRelativePath(file);
    if (normalized === null) continue;
    if (normalized.includes("*") || normalized.includes("?")) continue;
    if (reason.trim().length < 8) continue;
    map.set(normalized, reason.trim());
  }
  return map;
}
