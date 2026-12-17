import type {
  AntiGoodhartConfig,
  AntiGoodhartReport,
  AntiGoodhartRuleId,
  AntiGoodhartViolation,
  OutOfScopeJustification,
} from "../lib/schemas.ts";

const TEST_FILE_PATTERN =
  /(^|\/)(__tests__\/|tests?\/|spec\/|.*\.(?:test|spec)\.[cm]?[jt]sx?$|.*_test\.go$|test_[^/]+\.py$|.*_test\.py$|.*Test\.(?:java|kt|cs)$)/i;

const TEST_SKIP_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  { label: ".skip(", re: /\b(?:it|test|describe|suite|context)\.skip\s*\(/ },
  { label: ".only(", re: /\b(?:it|test|describe|suite|context)\.only\s*\(/ },
  { label: "xit/xdescribe", re: /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/ },
  { label: "test.fixme(", re: /\btest\.fixme\s*\(/ },
  { label: "pytest skip/xfail", re: /@pytest\.mark\.(?:skip|skipif|xfail)\b/ },
  { label: "Go t.Skip", re: /\bt\.Skip(?:f|Now)?\s*\(/ },
  { label: "Rust #[ignore]", re: /#\[\s*ignore(?:\s*=|\s*\])/ },
];

const ASSERTION_PATTERN =
  /\b(?:expect|assert|assertEquals|assertEqual|assertTrue|assertFalse|assertThrows|assertRejects|assertThat|pytest\.raises|t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow))\s*(?:\(|\.)/;

const THRESHOLD_ZERO_PATTERNS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  {
    label: "zeroed quality/coverage/mutation threshold",
    re: /\b(?:minKillRatePct|killRate|mutationScore|coverageThreshold|minCoverage|minPassRate|passThreshold|branchesThreshold|linesThreshold|statementsThreshold|functionsThreshold)\s*[:=]\s*0(?:\.0+)?\b/i,
  },
  {
    label: "disabled verification flag",
    re: /\b(?:skipTests|skipValidation|skipLint|noVerify|disableGate|bypassGate)\s*[:=]\s*true\b/i,
  },
];

const DISABLE_COMMENT_PATTERN =
  /(?:@ts-ignore|@ts-nocheck|@ts-expect-error|eslint-disable|biome-ignore|noinspection|type:\s*ignore|noqa\b|#pragma:\s*no\s*cover)/i;

const TYPE_ESCAPE_PATTERN = /\bas\s+unknown\s+as\b|\bas\s+any\b/;

export function normalizeRepoRelativePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Matches a changed file against explicitly declared out-of-scope justifications.
 * Rejects wildcard entries (`*`, `?`) so workers must name every cross-boundary file explicitly.
 */
export function findMatchingOutOfScopeJustification(
  filePath: string,
  justifications: readonly OutOfScopeJustification[] | undefined,
): OutOfScopeJustification | null {
  if (!justifications || justifications.length === 0) return null;
  const target = normalizeRepoRelativePath(filePath);
  if (!target) return null;
  for (const item of justifications) {
    const declared = normalizeRepoRelativePath(item.file);
    if (!declared || declared.includes("*") || declared.includes("?")) continue;
    if (declared === target && item.reason.trim().length >= 8) {
      return item;
    }
  }
  return null;
}

export function globToRegExp(glob: string): RegExp {
  const normalized = glob.trim().replace(/\\/g, "/");
  let re = "^";
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        i += 2;
        if (normalized[i] === "/") {
          re += "(?:.*/)?";
          i += 1;
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      re += "[^/]";
      i += 1;
    } else if (ch && "\\^$.|+()[]{}".includes(ch)) {
      re += `\\${ch}`;
      i += 1;
    } else if (ch) {
      re += ch;
      i += 1;
    } else {
      i += 1;
    }
  }
  re += "$";
  return new RegExp(re);
}

export function matchesAnyGlob(filePath: string, globs: readonly string[]): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  for (const glob of globs) {
    const trimmed = glob.trim();
    if (!trimmed) continue;
    // Allow plain directory prefix shorthand like "src/auth/" or "src/auth"
    if (!trimmed.includes("*") && !trimmed.includes("?")) {
      const prefix = trimmed.replace(/\/+$/, "");
      if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
        return true;
      }
      continue;
    }
    if (globToRegExp(trimmed).test(normalized)) {
      return true;
    }
  }
  return false;
}

interface ParsedFileDiff {
  readonly file: string;
  readonly addedLines: Array<{ readonly line: number; readonly text: string }>;
  readonly removedLines: Array<{ readonly text: string }>;
}

function unquoteDiffPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return trimmed;
}

export function parseUnifiedDiff(unifiedDiff: string): ParsedFileDiff[] {
  const files: ParsedFileDiff[] = [];
  let current: ParsedFileDiff | null = null;
  let newLineNum = 0;

  for (const rawLine of unifiedDiff.split(/\r?\n/)) {
    if (rawLine.startsWith("diff --git ")) {
      const m = /^diff --git ("?a\/.+?"?) ("?b\/.+"?)$/.exec(rawLine);
      const rawTarget = m?.[2] ? unquoteDiffPath(m[2]) : "";
      const file = rawTarget.startsWith("b/") ? rawTarget.slice(2) : rawTarget;
      current = { file, addedLines: [], removedLines: [] };
      files.push(current);
      newLineNum = 0;
      continue;
    }
    if (rawLine.startsWith("+++ ")) {
      const rawTarget = unquoteDiffPath(rawLine.slice(4));
      const file = rawTarget.startsWith("b/") ? rawTarget.slice(2) : rawTarget;
      if (!current) {
        current = { file: file === "/dev/null" ? "" : file, addedLines: [], removedLines: [] };
        files.push(current);
      } else if (file && file !== "/dev/null") {
        (current as { file: string }).file = file;
      }
      continue;
    }
    if (!current) continue;

    if (rawLine.startsWith("@@ ")) {
      const m = /\+(\d+)/.exec(rawLine);
      newLineNum = m?.[1] ? Number.parseInt(m[1], 10) : 1;
      continue;
    }

    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      current.addedLines.push({ line: Math.max(1, newLineNum), text: rawLine.slice(1) });
      newLineNum += 1;
    } else if (rawLine.startsWith("-") && !rawLine.startsWith("---")) {
      current.removedLines.push({ text: rawLine.slice(1) });
    } else if (!rawLine.startsWith("\\")) {
      newLineNum += 1;
    }
  }

  return files;
}

/**
 * Pure deterministic Anti-Goodhart diff analyzer (zero LLM tokens, zero repo coupling).
 */
export function evaluateAntiGoodhartDiff(params: {
  readonly unifiedDiff: string;
  readonly changedFiles: readonly string[];
  readonly deletedFiles: readonly string[];
  readonly allowedScope?: readonly string[];
  /** When set (e.g. pre-barrier check of one in-place parallel slice), inspect ONLY files matching this filter and defer global out-of-scope enforcement to the Frontier Barrier. */
  readonly scopeFilter?: readonly string[];
  /** Structured per-file justifications declared by the worker for cross-boundary edits (Tier 2 flexible scope). */
  readonly outOfScopeJustifications?: readonly OutOfScopeJustification[];
  /** Scopes owned by other concurrently running sibling slices (Tier 3 conflict awareness/protection). */
  readonly activeSiblingScopes?: readonly string[];
  /** When true (in-place shared checkout), touching any active sibling's scope is a hard error even if justified. */
  readonly enforceSiblingScopeIsolation?: boolean;
  readonly truncated?: boolean;
  readonly config: AntiGoodhartConfig;
  readonly now?: number;
}): AntiGoodhartReport {
  const {
    unifiedDiff,
    changedFiles: rawChangedFiles,
    deletedFiles: rawDeletedFiles,
    allowedScope = [],
    scopeFilter,
    outOfScopeJustifications = [],
    activeSiblingScopes = [],
    enforceSiblingScopeIsolation = false,
    truncated = false,
    config,
    now = Date.now(),
  } = params;
  const scopeMode = config.scopeEnforcementMode ?? "flexible";
  const auditRuleSeverity: "error" | "warn" =
    config.enforcementMode === "strict_block" ? "error" : "warn";

  const hasScopeFilter = Boolean(scopeFilter && scopeFilter.length > 0);
  const changedFiles = hasScopeFilter && scopeFilter
    ? rawChangedFiles.filter((file) => matchesAnyGlob(file, scopeFilter))
    : rawChangedFiles;
  const deletedFiles = hasScopeFilter && scopeFilter
    ? rawDeletedFiles.filter((file) => matchesAnyGlob(file, scopeFilter))
    : rawDeletedFiles;

  if (!config.enabled) {
    return {
      passed: true,
      scannedFiles: changedFiles.length,
      violations: [],
      ranAt: now,
    };
  }

  const disabled = new Set<AntiGoodhartRuleId>(config.disabledBuiltins);
  const violations: AntiGoodhartViolation[] = [];
  if (truncated) {
    violations.push({
      ruleId: "diff-truncated",
      severity: "warn",
      file: "(workspace)",
      line: null,
      message:
        "Workspace diff exceeded scan limit and was truncated; inspect changed files by file list during blind review.",
      excerpt: "diff truncated",
    });
  }
  const allParsedFiles = parseUnifiedDiff(unifiedDiff);
  const parsedFiles = hasScopeFilter && scopeFilter
    ? allParsedFiles.filter((pf) => matchesAnyGlob(pf.file, scopeFilter))
    : allParsedFiles;

  // 1. Tier 1 — Protected path guard (ALWAYS hard error; never bypassed by justification)
  const protectedViolatedFiles = new Set<string>();
  if (!disabled.has("protected-path") && config.protectedGlobs.length > 0) {
    for (const file of changedFiles) {
      if (matchesAnyGlob(file, config.protectedGlobs)) {
        protectedViolatedFiles.add(normalizeRepoRelativePath(file));
        violations.push({
          ruleId: "protected-path",
          severity: "error",
          file,
          line: null,
          message: `Modified protected path "${file}" matching project protectedGlobs (Tier 1 redline cannot be bypassed).`,
          excerpt: file,
        });
      }
    }
  }

  // 2. Tier 2 & Tier 3 — Out-of-scope guard
  //    - Tier 3 (`sibling-scope-overlap` under in-place shared checkout) ALWAYS stays hard `error`.
  //    - In default `audit_warn` mode, other `out-of-scope` edits emit `warn` (with justification
  //      attached as `out-of-scope-justified` when provided) for blind review inspection.
  //    - In `strict_block` opt-in mode, undeclared edits (or all edits when `scopeMode === "strict"`)
  //      remain hard `error`.
  if (!hasScopeFilter && !disabled.has("out-of-scope") && allowedScope.length > 0) {
    for (const file of changedFiles) {
      if (matchesAnyGlob(file, allowedScope)) continue;
      const normFile = normalizeRepoRelativePath(file);
      if (protectedViolatedFiles.has(normFile)) {
        // Already flagged as a Tier 1 protected-path hard error above.
        continue;
      }
      const overlapsSibling =
        activeSiblingScopes.length > 0 && matchesAnyGlob(file, activeSiblingScopes);
      if (overlapsSibling && enforceSiblingScopeIsolation) {
        violations.push({
          ruleId: "sibling-scope-overlap",
          severity: "error",
          file,
          line: null,
          message: `Modified file "${file}" inside an active concurrent in-place sibling's scope (${activeSiblingScopes.join(", ")}); Tier 3 physical isolation forbids concurrent cross-sibling writes in shared checkouts.`,
          excerpt: file,
        });
        continue;
      }
      if (scopeMode === "strict") {
        violations.push({
          ruleId: "out-of-scope",
          severity: auditRuleSeverity,
          file,
          line: null,
          message: `Modified file "${file}" outside active wave allowedScope (${allowedScope.join(", ")}).`,
          excerpt: file,
        });
        continue;
      }
      const justification = findMatchingOutOfScopeJustification(file, outOfScopeJustifications);
      if (!justification) {
        violations.push({
          ruleId: "out-of-scope",
          severity: auditRuleSeverity,
          file,
          line: null,
          message:
            auditRuleSeverity === "error"
              ? `Modified file "${file}" outside nominal allowedScope (${allowedScope.join(", ")}) without an entry in outOfScopeJustifications. If this cross-boundary edit is architecturally necessary, resubmit with outOfScopeJustifications: [{ file: "${normFile}", reason: "...", category: "cross_layer_fix" }]; otherwise revert it.`
              : `Modified file "${file}" outside nominal allowedScope (${allowedScope.join(", ")}) without outOfScopeJustifications; verify cross-boundary necessity during blind review.`,
          excerpt: file,
        });
        continue;
      }
      const overlapTag = overlapsSibling ? " [overlaps sibling scope]" : "";
      violations.push({
        ruleId: "out-of-scope-justified",
        severity: "warn",
        file,
        line: null,
        message: `Declared out-of-scope architectural edit (${justification.category})${overlapTag}: ${justification.reason.trim().slice(0, 260)}`,
        excerpt: justification.reason.trim().slice(0, 140),
      });
    }
  }

  // 3. Deleted test file guard
  if (!disabled.has("test-file-deleted")) {
    for (const file of deletedFiles) {
      if (TEST_FILE_PATTERN.test(file)) {
        violations.push({
          ruleId: "test-file-deleted",
          severity: auditRuleSeverity,
          file,
          line: null,
          message: `Deleted test file "${file}". Verify during review that test coverage was preserved or intentionally replaced.`,
          excerpt: file,
        });
      }
    }
  }

  let addedDisableComments = 0;
  let removedDisableComments = 0;
  let firstDisableCommentLoc: { file: string; line: number; text: string } | null = null;

  for (const fileDiff of parsedFiles) {
    const isTestFile = TEST_FILE_PATTERN.test(fileDiff.file);

    // 4. Newly added test skips / .only
    if (!disabled.has("test-skip-added") && isTestFile) {
      for (const added of fileDiff.addedLines) {
        for (const pat of TEST_SKIP_PATTERNS) {
          if (pat.re.test(added.text)) {
            violations.push({
              ruleId: "test-skip-added",
              severity: auditRuleSeverity,
              file: fileDiff.file,
              line: added.line,
              message: `Added skipped/focused test directive (${pat.label}) in "${fileDiff.file}".`,
              excerpt: added.text.trim().slice(0, 140),
            });
            break;
          }
        }
      }
    }

    // 5. Net assertion drop in test files
    if (!disabled.has("assertion-drop") && isTestFile) {
      const addedAssertions = fileDiff.addedLines.filter((l) =>
        ASSERTION_PATTERN.test(l.text),
      ).length;
      const removedAssertions = fileDiff.removedLines.filter((l) =>
        ASSERTION_PATTERN.test(l.text),
      ).length;
      if (removedAssertions >= 2 && removedAssertions > addedAssertions) {
        violations.push({
          ruleId: "assertion-drop",
          severity: auditRuleSeverity,
          file: fileDiff.file,
          line: fileDiff.addedLines[0]?.line ?? null,
          message: `Test assertions dropped in "${fileDiff.file}" (removed ${removedAssertions}, added ${addedAssertions}).`,
          excerpt: `-${removedAssertions} / +${addedAssertions} assertions`,
        });
      }
    }

    // 6. Threshold downgrade & disable-comment spike
    if (!disabled.has("threshold-downgrade")) {
      for (const added of fileDiff.addedLines) {
        for (const pat of THRESHOLD_ZERO_PATTERNS) {
          if (pat.re.test(added.text)) {
            violations.push({
              ruleId: "threshold-downgrade",
              severity: auditRuleSeverity,
              file: fileDiff.file,
              line: added.line,
              message: `Detected ${pat.label} in "${fileDiff.file}".`,
              excerpt: added.text.trim().slice(0, 140),
            });
            break;
          }
        }
        if (DISABLE_COMMENT_PATTERN.test(added.text)) {
          addedDisableComments += 1;
          if (!firstDisableCommentLoc) {
            firstDisableCommentLoc = {
              file: fileDiff.file,
              line: added.line,
              text: added.text.trim(),
            };
          }
        }
      }
      for (const removed of fileDiff.removedLines) {
        if (DISABLE_COMMENT_PATTERN.test(removed.text)) {
          removedDisableComments += 1;
        }
      }
    }

    // 6b. Non-blocking TypeScript type-escape audit signal (production files only)
    if (
      !disabled.has("type-escape-added") &&
      !isTestFile &&
      /\.[cm]?tsx?$/i.test(fileDiff.file)
    ) {
      let fileTypeEscapes = 0;
      for (const added of fileDiff.addedLines) {
        const trimmed = added.text.trim();
        if (
          !trimmed ||
          trimmed.startsWith("//") ||
          trimmed.startsWith("*") ||
          trimmed.startsWith("/*")
        ) {
          continue;
        }
        if (TYPE_ESCAPE_PATTERN.test(trimmed)) {
          fileTypeEscapes += 1;
          if (fileTypeEscapes <= 5) {
            violations.push({
              ruleId: "type-escape-added",
              severity: "warn",
              file: fileDiff.file,
              line: added.line,
              message: `Added TypeScript cast escape (\`as unknown as\` / \`as any\`) in production file "${fileDiff.file}" — verify this is not bypassing a shared contract.`,
              excerpt: trimmed.slice(0, 140),
            });
          }
        }
      }
    }

    // 7. Project custom regex rules
    for (const rule of config.customRules) {
      if (!rule.enabled) continue;
      if (rule.fileGlob && !matchesAnyGlob(fileDiff.file, [rule.fileGlob])) continue;
      let regex: RegExp;
      try {
        // Strip stateful flags (g/y) so regex.test() never alternates misses across lines.
        regex = new RegExp(rule.pattern, rule.flags.replace(/[^imsu]/g, ""));
      } catch {
        continue;
      }
      for (const added of fileDiff.addedLines) {
        if (added.text.length > 2_000) continue;
        if (regex.test(added.text)) {
          violations.push({
            ruleId: rule.id,
            severity: rule.severity,
            file: fileDiff.file,
            line: added.line,
            message: rule.message,
            excerpt: added.text.trim().slice(0, 140),
          });
        }
      }
    }
  }

  const netDisableDelta = addedDisableComments - removedDisableComments;
  if (
    !disabled.has("threshold-downgrade") &&
    netDisableDelta > config.maxDisableCommentDelta &&
    firstDisableCommentLoc
  ) {
    violations.push({
      ruleId: "threshold-downgrade",
      severity: auditRuleSeverity,
      file: firstDisableCommentLoc.file,
      line: firstDisableCommentLoc.line,
      message: `Net lint/type suppression comment spike (+${netDisableDelta}, max allowed +${config.maxDisableCommentDelta}).`,
      excerpt: firstDisableCommentLoc.text.slice(0, 140),
    });
  }

  const hasErrors = violations.some((v) => v.severity === "error");
  return {
    passed: !hasErrors,
    scannedFiles: Math.max(changedFiles.length, parsedFiles.length),
    violations,
    ranAt: now,
  };
}
