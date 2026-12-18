import { globMatches } from "../../lib/scope-glob.ts";
import { captureScopedFileHashes } from "../git/fingerprint.ts";
import { resolveDiffBaseSha, type DiffBase } from "../git/read-diff.ts";
import { runGit } from "../git/run-git.ts";
import { readTextFileBounded, safeRelativePath } from "../support/fs-safe.ts";
import path from "node:path";

/**
 * Anti-Goodhart guard: the cheap, deterministic half of a review.
 *
 * It answers questions a model must not answer about its own work: did the diff
 * touch a redline, escape the declared scope without a named justification,
 * weaken tests, or mutate a sibling slice's frozen files. Frozen sibling drift
 * is checked against per-file hashes, and a missing file counts as drift.
 */

const MAX_VIOLATIONS = 10_000;
const MAX_DIFF_CHARS = 8 * 1024 * 1024;
const MAX_UNTRACKED_SCAN_BYTES = 256 * 1024;

const TEST_FILE_PATTERN =
  /(^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.go$|test_[^/]+\.py$|_test\.py$|(?:Test)\.(?:java|kt|cs)$/iu;

const TEST_SKIP_PATTERNS: readonly { ruleId: string; pattern: RegExp }[] = [
  {
    ruleId: "test_skipped",
    pattern: /\b(?:it|test|describe|suite|context)\.skip\s*\(/u,
  },
  { ruleId: "test_only", pattern: /\b(?:it|test|describe)\.only\s*\(/u },
  {
    ruleId: "test_skipped",
    pattern: /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/u,
  },
  {
    ruleId: "test_skipped",
    pattern: /@pytest\.mark\.(?:skip|skipif|xfail)\b/u,
  },
  { ruleId: "test_skipped", pattern: /\bt\.Skip(?:f|Now)?\s*\(/u },
  { ruleId: "test_skipped", pattern: /#\[\s*ignore(?:\s*=|\s*\])/u },
  { ruleId: "test_todo", pattern: /\b(?:it|test|describe)\.(?:todo|fixme)\s*\(/u },
];

const THRESHOLD_PATTERN =
  /\b(?:minKillRatePct|killRate|mutationScore|coverageThreshold|minCoverage|minPassRate|passThreshold|branchesThreshold|linesThreshold|statementsThreshold|functionsThreshold)\s*[:=]\s*0(?:\.0+)?\b/iu;

const TYPE_ESCAPE_PATTERN =
  /@ts-ignore|@ts-nocheck|@ts-expect-error\b|\bas\s+unknown\s+as\b|\bas\s+any\b/u;

export type AntiGoodhartSeverity = "P0" | "P1" | "P2";

export interface FrozenSiblingScope {
  /** Scopes owned by a concurrently running sibling slice. */
  readonly scope: readonly string[];
  /** Per-file SHA-256 captured when the sibling submitted. */
  readonly postSubmitFileHashes: Readonly<Record<string, string>>;
  readonly label?: string;
}

export interface AntiGoodhartOptions {
  readonly repoPath: string;
  readonly base: DiffBase;
  readonly baseSha?: string | undefined;
  readonly scopeGlobs: readonly string[];
  readonly justifications: readonly string[];
  readonly protectedGlobs?: readonly string[] | undefined;
  readonly frozenSiblingScopes?: readonly FrozenSiblingScope[] | undefined;
  readonly hostDataDir?: string | undefined;
}

export interface AntiGoodhartViolation {
  readonly path: string;
  readonly ruleId: string;
  readonly severity: AntiGoodhartSeverity;
  readonly message: string;
}

export interface AntiGoodhartReport {
  readonly ok: boolean;
  readonly violations: AntiGoodhartViolation[];
  readonly scannedFiles: number;
}

interface AddedLine {
  readonly file: string;
  readonly text: string;
}

function unquoteDiffPath(raw: string): string {
  const trimmed = raw.split("\t")[0]?.trim() ?? "";
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/gu, '"')
      .replace(/\\\\/gu, "\\");
  }
  return trimmed;
}

/** Added lines per file, from a `git diff -U0` stream. */
function collectAddedLines(diff: string): AddedLine[] {
  const lines: AddedLine[] = [];
  let file = "";
  for (const rawLine of diff.split(/\r?\n/u)) {
    if (rawLine.startsWith("+++ ")) {
      const target = unquoteDiffPath(rawLine.slice(4));
      file =
        target === "/dev/null"
          ? ""
          : target.startsWith("b/")
            ? target.slice(2)
            : target;
      continue;
    }
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      lines.push({ file, text: rawLine.slice(1) });
    }
  }
  return lines;
}

function isTestFile(relativePath: string): boolean {
  return TEST_FILE_PATTERN.test(relativePath);
}

function materializeJustifications(
  raw: readonly string[],
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const entry of raw) {
    const match = /^([^:]+?)\s*(?::|\u2014|\u2013)\s*(.+)$/u.exec(entry.trim());
    if (match === null) continue;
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

function pushViolation(
  violations: AntiGoodhartViolation[],
  violation: AntiGoodhartViolation,
): void {
  if (violations.length >= MAX_VIOLATIONS) return;
  const duplicate = violations.some(
    (existing) =>
      existing.path === violation.path &&
      existing.ruleId === violation.ruleId &&
      existing.message === violation.message,
  );
  if (!duplicate) violations.push(violation);
}

export async function evaluateAntiGoodhart(
  options: AntiGoodhartOptions,
): Promise<AntiGoodhartReport> {
  const baseSha = await resolveDiffBaseSha(options.repoPath, {
    base: options.base,
    ...(options.baseSha === undefined ? {} : { baseSha: options.baseSha }),
    ...(options.hostDataDir === undefined
      ? {}
      : { hostDataDir: options.hostDataDir }),
  });

  const [namesResult, deletedResult, untrackedResult, diffResult, repoRoot] =
    await Promise.all([
      runGit({
        cwd: options.repoPath,
        args: ["diff", "--name-only", "-z", "--no-renames", baseSha],
        timeoutMs: 120_000,
      }),
      runGit({
        cwd: options.repoPath,
        args: ["diff", "--name-only", "-z", "--diff-filter=D", baseSha],
        timeoutMs: 120_000,
      }),
      runGit({
        cwd: options.repoPath,
        args: ["ls-files", "-z", "--others", "--exclude-standard"],
        timeoutMs: 60_000,
      }),
      runGit({
        cwd: options.repoPath,
        args: ["diff", "-U0", "--no-ext-diff", baseSha],
        timeoutMs: 180_000,
      }),
      runGit({ cwd: options.repoPath, args: ["rev-parse", "--show-toplevel"] }),
    ]);
  if (!namesResult.ok || !repoRoot.ok) {
    throw new Error(
      `DIFF_UNAVAILABLE: ${namesResult.stderr.trim() || "not a git checkout"}`,
    );
  }

  const root = path.resolve(options.repoPath, repoRoot.stdout.trim());
  const changed = new Set<string>();
  const deleted = new Set<string>();
  const addedLines: AddedLine[] = [];

  const collect = (raw: string, target: Set<string>): void => {
    for (const entry of raw.split("\u0000")) {
      const relative = safeRelativePath(entry);
      if (relative !== null) target.add(relative);
    }
  };
  collect(namesResult.stdout, changed);
  if (deletedResult.ok) collect(deletedResult.stdout, deleted);

  const diffTruncated = diffResult.ok && diffResult.stdout.length > MAX_DIFF_CHARS;
  if (diffResult.ok) {
    addedLines.push(
      ...collectAddedLines(
        diffTruncated
          ? diffResult.stdout.slice(0, MAX_DIFF_CHARS)
          : diffResult.stdout,
      ),
    );
  }

  if (untrackedResult.ok) {
    for (const entry of untrackedResult.stdout.split("\u0000")) {
      const relative = safeRelativePath(entry);
      if (relative === null) continue;
      changed.add(relative);
      const content = readTextFileBounded(
        path.join(root, relative),
        MAX_UNTRACKED_SCAN_BYTES,
      );
      if (content === null) continue;
      for (const line of content.split(/\r?\n/u)) {
        addedLines.push({ file: relative, text: line });
      }
    }
  }

  const violations: AntiGoodhartViolation[] = [];
  const allPaths = new Set([...changed, ...deleted]);
  if (!diffResult.ok) {
    pushViolation(violations, {
      path: ".",
      ruleId: "diff_unavailable",
      severity: "P1",
      message: `unified diff could not be read: ${diffResult.stderr.trim() || "unknown error"}`,
    });
  } else if (diffTruncated) {
    pushViolation(violations, {
      path: ".",
      ruleId: "diff_truncated",
      severity: "P1",
      message: `unified diff exceeded ${MAX_DIFF_CHARS} characters; the added-line scan is incomplete`,
    });
  }
  const justifications = materializeJustifications(options.justifications);
  const protectedGlobs = options.protectedGlobs ?? [];
  const scopeGlobs = options.scopeGlobs.map((glob) => glob.trim()).filter(Boolean);

  for (const relative of [...allPaths].sort()) {
    if (protectedGlobs.some((glob) => globMatches(glob, relative))) {
      pushViolation(violations, {
        path: relative,
        ruleId: "protected_path",
        severity: "P0",
        message:
          "Tier-1 protected path changed; no scope or justification can authorize this",
      });
      continue;
    }
    if (
      scopeGlobs.length > 0 &&
      !scopeGlobs.some((glob) => globMatches(glob, relative)) &&
      !justifications.has(relative)
    ) {
      pushViolation(violations, {
        path: relative,
        ruleId: "out_of_scope",
        severity: "P1",
        message:
          "path is outside the declared scope and has no exact per-file justification",
      });
    }
  }

  for (const relative of [...deleted].sort()) {
    if (isTestFile(relative)) {
      pushViolation(violations, {
        path: relative,
        ruleId: "test_deleted",
        severity: "P1",
        message: "test file deleted; deleting proof is not a fix",
      });
    }
  }

  for (const line of addedLines) {
    if (line.file.length === 0) continue;
    const inTestFile = isTestFile(line.file);
    if (inTestFile) {
      for (const rule of TEST_SKIP_PATTERNS) {
        if (rule.pattern.test(line.text)) {
          pushViolation(violations, {
            path: line.file,
            ruleId: rule.ruleId,
            severity: rule.ruleId === "test_todo" ? "P1" : "P0",
            message: `added line weakens test execution: ${line.text.trim().slice(0, 200)}`,
          });
        }
      }
      if (THRESHOLD_PATTERN.test(line.text)) {
        pushViolation(violations, {
          path: line.file,
          ruleId: "threshold_relaxed",
          severity: "P1",
          message: `added line zeroes a quality threshold: ${line.text.trim().slice(0, 200)}`,
        });
      }
    }
    if (TYPE_ESCAPE_PATTERN.test(line.text)) {
      pushViolation(violations, {
        path: line.file,
        ruleId: "type_escape",
        severity: "P2",
        message: `added line suppresses type checking: ${line.text.trim().slice(0, 200)}`,
      });
    }
  }

  for (const frozen of options.frozenSiblingScopes ?? []) {
    if (frozen.scope.length === 0) continue;
    const current = await captureScopedFileHashes({
      repoPath: options.repoPath,
      scopes: frozen.scope,
      includeUntracked: true,
    });
    const currentHashes = new Map(
      current.files.map((file) => [file.path, file.sha256]),
    );
    const label = frozen.label ?? frozen.scope.join(",");
    for (const [relative, frozenHash] of Object.entries(
      frozen.postSubmitFileHashes,
    )) {
      const currentHash = currentHashes.get(relative);
      if (currentHash === undefined) {
        pushViolation(violations, {
          path: relative,
          ruleId: "frozen_sibling_missing",
          severity: "P0",
          message: `frozen sibling file is missing from scope ${label}`,
        });
      } else if (currentHash !== frozenHash) {
        pushViolation(violations, {
          path: relative,
          ruleId: "frozen_sibling_modified",
          severity: "P0",
          message: `frozen sibling file changed inside scope ${label}`,
        });
      }
    }
    for (const [relative] of currentHashes) {
      if (!(relative in frozen.postSubmitFileHashes)) {
        pushViolation(violations, {
          path: relative,
          ruleId: "frozen_sibling_added",
          severity: "P0",
          message: `new file appeared in frozen sibling scope ${label}`,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations: violations.slice(0, MAX_VIOLATIONS),
    scannedFiles: allPaths.size,
  };
}

export { collectAddedLines, materializeJustifications };
