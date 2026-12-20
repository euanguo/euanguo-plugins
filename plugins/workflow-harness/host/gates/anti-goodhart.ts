import { createReadStream, lstatSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { globMatches } from "../../lib/scope-glob.ts";
import { captureScopedFileHashes } from "../git/fingerprint.ts";
import { resolveDiffBaseSha, type DiffBase } from "../git/read-diff.ts";
import { runGit } from "../git/run-git.ts";
import { readTextFileBounded, safeRelativePath } from "../support/fs-safe.ts";
import { lexSourceForAudit, type LexedSource } from "./code-lexer.ts";
import {
  CODE_TYPE_ESCAPE_PATTERN, COMMENT_TYPE_ESCAPE_PATTERN, collectDiffLines, countAssertions,
  hasLoopOrTablePattern, isTestFile, materializeJustifications, TEST_SKIP_PATTERNS,
  THRESHOLD_PATTERN, type DiffLine,
} from "./anti-goodhart-diff.ts";

/**
 * Anti-Goodhart guard: the cheap, deterministic half of a review.
 *
 * It answers questions a model must not answer about its own work: did the diff
 * touch a redline, escape the declared scope without a named justification,
 * weaken tests, or mutate a sibling slice's frozen files. Added/deleted lines
 * are lexed per language so comments, strings, regexes, and template literals
 * cannot spoof or hide test-skip and type-escape directives.
 */
const MAX_VIOLATIONS = 10_000;
const MAX_DIFF_CHARS = 8 * 1024 * 1024;
const MAX_SCAN_BYTES = 512 * 1024;

export type AntiGoodhartSeverity = "P0" | "P1" | "P2";

export interface FrozenSiblingScope {
  /** Scopes owned by a concurrently running sibling slice. */
  readonly scope: readonly string[];
  /** Per-file SHA-256 captured when the sibling submitted. */
  readonly postSubmitFileHashes: Readonly<Record<string, string>>;
  readonly label?: string | undefined;
}

export interface AntiGoodhartOptions {
  readonly repoPath: string;
  readonly base: DiffBase;
  readonly baseSha?: string | undefined;
  readonly scopeGlobs: readonly string[];
  readonly justifications: readonly string[];
  readonly protectedGlobs?: readonly string[] | undefined;
  readonly frozenSiblingScopes?: readonly FrozenSiblingScope[] | undefined;
  readonly exemptDeletedPaths?: readonly string[] | undefined;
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

function pushViolation(violations: AntiGoodhartViolation[], violation: AntiGoodhartViolation): void {
  if (violations.length >= MAX_VIOLATIONS) return;
  const duplicate = violations.some((existing) =>
    existing.path === violation.path &&
    existing.ruleId === violation.ruleId &&
    existing.message === violation.message);
  if (!duplicate) violations.push(violation);
}

function addLine(map: Map<string, DiffLine[]>, line: DiffLine): void {
  const list = map.get(line.file);
  if (list) list.push(line);
  else map.set(line.file, [line]);
}

function collectPaths(raw: string, target: Set<string>): void {
  for (const entry of raw.split("\u0000")) {
    const relative = safeRelativePath(entry);
    if (relative !== null) target.add(relative);
  }
}

export async function evaluateAntiGoodhart(options: AntiGoodhartOptions): Promise<AntiGoodhartReport> {
  const baseSha = await resolveDiffBaseSha(options.repoPath, {
    base: options.base,
    ...(options.baseSha === undefined ? {} : { baseSha: options.baseSha }),
    ...(options.hostDataDir === undefined ? {} : { hostDataDir: options.hostDataDir }),
  });
  const [namesResult, deletedResult, untrackedResult, diffResult, repoRoot] = await Promise.all([
    runGit({ cwd: options.repoPath, args: ["diff", "--name-only", "-z", "--no-renames", baseSha], timeoutMs: 120_000 }),
    runGit({ cwd: options.repoPath, args: ["diff", "--name-only", "-z", "--diff-filter=D", "-M", baseSha], timeoutMs: 120_000 }),
    runGit({ cwd: options.repoPath, args: ["ls-files", "-z", "--others", "--exclude-standard"], timeoutMs: 60_000 }),
    runGit({ cwd: options.repoPath, args: ["diff", "-U0", "-M", "--no-ext-diff", baseSha], timeoutMs: 180_000 }),
    runGit({ cwd: options.repoPath, args: ["rev-parse", "--show-toplevel"] }),
  ]);
  if (!namesResult.ok || !repoRoot.ok) {
    throw new Error(`DIFF_UNAVAILABLE: ${namesResult.stderr.trim() || "not a git checkout"}`);
  }
  const root = path.resolve(options.repoPath, repoRoot.stdout.trim());
  const changed = new Set<string>();
  const deleted = new Set<string>();
  const addedByFile = new Map<string, DiffLine[]>();
  const deletedByFile = new Map<string, DiffLine[]>();
  collectPaths(namesResult.stdout, changed);
  if (deletedResult.ok) collectPaths(deletedResult.stdout, deleted);
  const diffTruncated = diffResult.ok && diffResult.stdout.length > MAX_DIFF_CHARS;
  if (diffResult.ok) {
    const diffText = diffTruncated ? diffResult.stdout.slice(0, MAX_DIFF_CHARS) : diffResult.stdout;
    const parsed = collectDiffLines(diffText);
    for (const line of parsed.added) addLine(addedByFile, line);
    for (const line of parsed.deleted) addLine(deletedByFile, line);
  }
  if (untrackedResult.ok) {
    for (const entry of untrackedResult.stdout.split("\u0000")) {
      const relative = safeRelativePath(entry);
      if (relative === null) continue;
      changed.add(relative);
      const absolute = path.join(root, relative);
      const content = readTextFileBounded(absolute, MAX_SCAN_BYTES);
      if (content !== null) {
        const lines = content.split(/\r?\n/u);
        for (let index = 0; index < lines.length; index += 1) {
          addLine(addedByFile, { file: relative, lineNumber: index + 1, text: lines[index] ?? "" });
        }
        continue;
      }
      try {
        const stats = lstatSync(absolute);
        if (!stats.isFile() || stats.size <= MAX_SCAN_BYTES) continue;
        const reader = createInterface({ input: createReadStream(absolute, "utf8"), crlfDelay: Infinity });
        let lineNumber = 0;
        for await (const text of reader) {
          lineNumber += 1;
          addLine(addedByFile, { file: relative, lineNumber, text });
        }
      } catch {
        // Unreadable oversized untracked entry: skip it.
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
        path: relative, ruleId: "protected_path", severity: "P0",
        message: "Tier-1 protected path changed; no scope or justification can authorize this",
      });
      continue;
    }
    if (scopeGlobs.length > 0 && !scopeGlobs.some((glob) => globMatches(glob, relative)) && !justifications.has(relative)) {
      pushViolation(violations, {
        path: relative, ruleId: "out_of_scope", severity: "P1",
        message: "path is outside the declared scope and has no exact per-file justification",
      });
    }
  }
  const exemptDeleted = new Set<string>();
  for (const raw of options.exemptDeletedPaths ?? []) {
    const normalized = safeRelativePath(raw);
    if (normalized !== null) exemptDeleted.add(normalized);
  }
  for (const relative of [...deleted].sort()) {
    if (!isTestFile(relative) || exemptDeleted.has(relative) || justifications.has(relative)) continue;
    pushViolation(violations, {
      path: relative, ruleId: "test_deleted", severity: "P1",
      message: "test file deleted; deleting proof is not a fix",
    });
  }

  const lexedFiles = new Map<string, LexedSource | null>();
  const lexedFor = (file: string): LexedSource | null => {
    if (lexedFiles.has(file)) return lexedFiles.get(file) ?? null;
    const content = readTextFileBounded(path.join(root, file), MAX_SCAN_BYTES);
    const lexed = content === null ? null : lexSourceForAudit(content, file);
    lexedFiles.set(file, lexed);
    return lexed;
  };
  const codeLineOf = (file: string, line: DiffLine): string => {
    const lexed = lexedFor(file);
    if (lexed) return lexed.codeLines[line.lineNumber - 1] ?? "";
    return lexSourceForAudit(line.text, file).codeLines[0] ?? "";
  };
  const commentLineOf = (file: string, line: DiffLine): string => {
    const lexed = lexedFor(file);
    if (lexed) return lexed.commentLines[line.lineNumber - 1] ?? "";
    return lexSourceForAudit(line.text, file).commentLines[0] ?? "";
  };

  for (const [file, lines] of addedByFile) {
    const inTestFile = isTestFile(file);
    for (const line of lines) {
      const codeLine = codeLineOf(file, line);
      const commentLine = commentLineOf(file, line);
      if (inTestFile) {
        for (const rule of TEST_SKIP_PATTERNS) {
          if (rule.pattern.test(codeLine)) {
            pushViolation(violations, {
              path: file, ruleId: rule.ruleId,
              severity: rule.ruleId === "test_todo" ? "P1" : "P0",
              message: `added line weakens test execution: ${line.text.trim().slice(0, 200)}`,
            });
          }
        }
        if (THRESHOLD_PATTERN.test(codeLine)) {
          pushViolation(violations, {
            path: file, ruleId: "threshold_relaxed", severity: "P1",
            message: `added line zeroes a quality threshold: ${line.text.trim().slice(0, 200)}`,
          });
        }
      }
      if (CODE_TYPE_ESCAPE_PATTERN.test(codeLine)) {
        pushViolation(violations, {
          path: file, ruleId: "type_escape", severity: "P2",
          message: `added line suppresses type checking: ${line.text.trim().slice(0, 200)}`,
        });
      }
      if (COMMENT_TYPE_ESCAPE_PATTERN.test(commentLine)) {
        pushViolation(violations, {
          path: file, ruleId: "type_escape", severity: "P2",
          message: `added comment suppresses type checking: ${line.text.trim().slice(0, 200)}`,
        });
      }
    }
  }

  const assertionFiles = new Set([...addedByFile.keys(), ...deletedByFile.keys()]);
  for (const file of assertionFiles) {
    if (!isTestFile(file) || deleted.has(file)) continue;
    const removed = deletedByFile.get(file) ?? [];
    if (removed.length === 0) continue;
    let deletedAssertions = 0;
    for (const line of removed) {
      const codeLine = lexSourceForAudit(line.text, file).codeLines[0] ?? "";
      deletedAssertions += countAssertions(codeLine);
    }
    if (deletedAssertions < 3) continue;
    let addedAssertions = 0;
    let refactored = false;
    for (const line of addedByFile.get(file) ?? []) {
      const codeLine = codeLineOf(file, line);
      addedAssertions += countAssertions(codeLine);
      if (hasLoopOrTablePattern(codeLine)) refactored = true;
    }
    if (refactored) continue;
    const reduction = (deletedAssertions - addedAssertions) / deletedAssertions;
    if (reduction >= 0.5) {
      pushViolation(violations, {
        path: file, ruleId: "assertions_reduced", severity: "P1",
        message: `test assertions dropped from ${deletedAssertions} to ${addedAssertions} without loop/table-driven replacement`,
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
    const currentHashes = new Map(current.files.map((file) => [file.path, file.sha256]));
    const label = frozen.label ?? frozen.scope.join(",");
    for (const [relative, frozenHash] of Object.entries(frozen.postSubmitFileHashes)) {
      const currentHash = currentHashes.get(relative);
      if (currentHash === undefined) {
        pushViolation(violations, {
          path: relative, ruleId: "frozen_sibling_missing", severity: "P0",
          message: `frozen sibling file is missing from scope ${label}`,
        });
      } else if (currentHash !== frozenHash) {
        pushViolation(violations, {
          path: relative, ruleId: "frozen_sibling_modified", severity: "P0",
          message: `frozen sibling file changed inside scope ${label}`,
        });
      }
    }
    for (const [relative] of currentHashes) {
      if (!(relative in frozen.postSubmitFileHashes)) {
        pushViolation(violations, {
          path: relative, ruleId: "frozen_sibling_added", severity: "P0",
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

export { collectAddedLines, collectDeletedLines, materializeJustifications } from "./anti-goodhart-diff.ts";
