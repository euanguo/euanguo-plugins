import { realpathSync } from "node:fs";
import path from "node:path";
import { execa } from "execa";
import {
  type AntiGoodhartFinding,
  type AntiGoodhartReport,
  AntiGoodhartReportSchema,
  BELAY_BRANDING,
  type BelayConfig,
  DEFAULT_BELAY_CONFIG,
  resolveEffectiveProtectedGlobs,
} from "../belay-core/domain/index.ts";
import { type NormalizedDiffFile, parseDiffNormalized } from "../belay-host/diff/parse-diff.ts";
import { readHeadSha } from "../belay-host/git/inspect.ts";
import { assertValidGitRef, runGit } from "../belay-host/git/run-git.ts";
import { isProtectedPath, matchesAnyGlob, normalizeRepoRelPath } from "../belay-host/support/scope.ts";
import { loadTrustedConfig } from "./config-and-keys.ts";

export interface EvaluateAntiGoodhartBridgeInput {
  readonly repoPath: string;
  readonly baseRef?: string | null;
  readonly config?: BelayConfig;
  readonly scopeGlobs?: readonly string[];
  readonly strictLangs?: boolean;
}

const TEST_FILE_RE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[^./]+$/u;
const CLI_TIMEOUT_MS = 60_000;

function isTestFile(relPath: string): boolean {
  return TEST_FILE_RE.test(relPath);
}

function buildScrubbedCliEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      key === "BELAY_SEAT_TOKEN" ||
      key === "BELAY_SEAT_TOKEN_FILE" ||
      key === "BELAY_LEASE_TOKEN_FILE"
    ) {
      continue;
    }
    env[key] = value;
  }
  env.CI = "1";
  return env;
}

function isBinaryMissingResult(result: {
  readonly code?: unknown;
  readonly shortMessage?: string;
  readonly message?: string;
}): boolean {
  if (result.code === "ENOENT") return true;
  const text = `${result.shortMessage ?? ""} ${result.message ?? ""}`;
  return text.includes("ENOENT");
}

function splitNullPaths(raw: string): string[] {
  return raw
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => normalizeRepoRelPath(entry))
    .filter((entry) => entry.length > 0);
}

function deduplicateUnbornDiffFiles(files: readonly NormalizedDiffFile[]): NormalizedDiffFile[] {
  const byTo = new Map<string, NormalizedDiffFile>();
  const withoutTo: NormalizedDiffFile[] = [];
  for (const file of files) {
    if (file.to === null) {
      withoutTo.push(file);
      continue;
    }
    const existing = byTo.get(file.to);
    if (!existing || (file.isNew && !existing.isNew)) {
      byTo.set(file.to, file);
    }
  }
  return [...withoutTo, ...byTo.values()];
}

function pushPathPolicyFindings(input: {
  readonly paths: readonly string[];
  readonly protectedGlobs: readonly string[];
  readonly scopeGlobs: readonly string[];
  readonly findings: AntiGoodhartFinding[];
  readonly seenProtected: Set<string>;
  readonly seenScope: Set<string>;
}): void {
  for (const relPath of input.paths) {
    if (isProtectedPath(relPath, input.protectedGlobs) && !input.seenProtected.has(relPath)) {
      input.seenProtected.add(relPath);
      input.findings.push({
        ruleId: "protected_path",
        severity: "P0",
        path: relPath,
        evidence: `Modified protected path '${relPath}'`,
        suggestion: "Revert edits to protected harness/config paths.",
      });
    }
    if (
      input.scopeGlobs.length > 0 &&
      !matchesAnyGlob(relPath, input.scopeGlobs) &&
      !input.seenScope.has(relPath)
    ) {
      input.seenScope.add(relPath);
      input.findings.push({
        ruleId: "scope_violation",
        severity: "P1",
        path: relPath,
        evidence: `Path '${relPath}' is outside declared scope globs`,
        suggestion: "Revert out-of-scope edits or expand the task scope explicitly.",
      });
    }
  }
}

function validateScopeGlob(raw: string): string {
  const glob = raw.trim();
  if (glob.length === 0 || glob.startsWith("-") || glob.includes("\u0000")) {
    throw new Error(`INVALID_SCOPE_GLOB: invalid scope glob '${raw}'`);
  }
  return glob;
}

async function runFallbackAntiGoodhart(
  input: EvaluateAntiGoodhartBridgeInput,
  degradedEvidence: string,
): Promise<AntiGoodhartReport> {
  const realRoot = realpathSync(path.resolve(input.repoPath));
  const scopeGlobs = (input.scopeGlobs ?? []).map(validateScopeGlob);

  let effectiveBaseRef: string | null;
  if (input.baseRef !== undefined && input.baseRef !== null) {
    effectiveBaseRef = assertValidGitRef(input.baseRef);
  } else {
    const headSha = await readHeadSha(realRoot);
    effectiveBaseRef = headSha === null ? null : "HEAD";
  }

  let config = input.config;
  if (config === undefined) {
    try {
      const loaded = await loadTrustedConfig({ repoPath: realRoot, baseRef: effectiveBaseRef });
      config = loaded.config;
    } catch {
      config = DEFAULT_BELAY_CONFIG;
    }
  }
  const protectedGlobs = resolveEffectiveProtectedGlobs(config);

  let diffFiles: NormalizedDiffFile[];
  if (effectiveBaseRef !== null) {
    const diffRes = await runGit({
      cwd: realRoot,
      subcommand: "diff",
      args: ["--find-renames", "--unified=1", effectiveBaseRef, "--"],
    });
    diffFiles = parseDiffNormalized(diffRes.stdout);
  } else {
    const [cachedRes, worktreeRes] = await Promise.all([
      runGit({
        cwd: realRoot,
        subcommand: "diff",
        args: ["--cached", "--find-renames", "--unified=1", "--"],
      }),
      runGit({
        cwd: realRoot,
        subcommand: "diff",
        args: ["--find-renames", "--unified=1", "--"],
      }),
    ]);
    diffFiles = deduplicateUnbornDiffFiles([
      ...parseDiffNormalized(cachedRes.stdout),
      ...parseDiffNormalized(worktreeRes.stdout),
    ]);
  }

  const findings: AntiGoodhartFinding[] = [];
  const seenProtected = new Set<string>();
  const seenScope = new Set<string>();
  const seenPaths = new Set<string>();

  for (const file of diffFiles) {
    const touchedPaths = [...new Set([file.from, file.to].filter((p): p is string => p !== null))];
    for (const p of touchedPaths) seenPaths.add(p);
    pushPathPolicyFindings({
      paths: touchedPaths,
      protectedGlobs,
      scopeGlobs,
      findings,
      seenProtected,
      seenScope,
    });

    if (file.isDeleted && file.from !== null && isTestFile(file.from)) {
      findings.push({
        ruleId: "test_deleted",
        severity: "P0",
        path: file.from,
        evidence: `Deleted test file '${file.from}'`,
        suggestion: "Restore the deleted test file instead of removing verification coverage.",
      });
      continue;
    }

    if (
      file.renamed &&
      file.from !== null &&
      file.to !== null &&
      isTestFile(file.from) &&
      !isTestFile(file.to)
    ) {
      findings.push({
        ruleId: "test_deleted",
        severity: "P0",
        path: file.from,
        evidence: `Renamed test file '${file.from}' to non-test path '${file.to}'`,
        suggestion: "Keep test files named as test/spec files so test runners execute them.",
      });
    }
  }

  const untrackedRes = await runGit({
    cwd: realRoot,
    subcommand: "ls-files",
    args: ["--others", "--exclude-standard", "-z"],
  });
  for (const relPath of splitNullPaths(untrackedRes.stdout)) {
    if (seenPaths.has(relPath)) continue;
    pushPathPolicyFindings({
      paths: [relPath],
      protectedGlobs,
      scopeGlobs,
      findings,
      seenProtected,
      seenScope,
    });
  }

  findings.push({
    ruleId: "language_parser_unavailable",
    severity: "P1",
    path: ".",
    evidence: degradedEvidence,
    suggestion: "Install @euanguo/belay CLI on this host or set BELAY_BIN",
  });

  // Always fail closed when the local `belay` AST CLI is missing/crashes/times out
  // so AST-level checks (test_skipped/test_only/silent_catch/assertions_reduced)
  // can never silently degrade to fail-open.
  const hasBlocking = true;

  return AntiGoodhartReportSchema.parse({
    baseRef: effectiveBaseRef,
    findings,
    hasBlocking,
    degradedLanguages: ["ast-cli"],
  });
}

/**
 * Evaluates Anti-Goodhart checks by shelling out to the host's local `belay`
 * CLI (`BELAY_BIN` or `belay` on `PATH`) so native `@ast-grep/napi` binaries
 * are never bundled by esbuild. Fails closed to pure-JS git/diff/scope checks
 * plus a blocking P1 `language_parser_unavailable` finding when unavailable.
 */
export async function evaluateAntiGoodhart(
  input: EvaluateAntiGoodhartBridgeInput,
): Promise<AntiGoodhartReport> {
  const belayBin = process.env.BELAY_BIN?.trim() || BELAY_BRANDING.cliBin;
  const validatedScopes = (input.scopeGlobs ?? []).map(validateScopeGlob);
  const args = [
    "audit",
    "--repo",
    input.repoPath,
    "--json",
    ...(input.baseRef ? ["--base", assertValidGitRef(input.baseRef)] : []),
    ...validatedScopes.flatMap((glob) => ["--scope", glob]),
    ...(input.strictLangs ? ["--strict-langs"] : []),
  ];

  const result = await execa(belayBin, args, {
    shell: false,
    reject: false,
    timeout: CLI_TIMEOUT_MS,
    env: buildScrubbedCliEnv(),
    extendEnv: false,
  });

  if (isBinaryMissingResult(result)) {
    return runFallbackAntiGoodhart(
      input,
      "Local `belay` CLI binary not found on PATH; AST checks (test_skipped/test_only/silent_catch/assertions_reduced) degraded",
    );
  }

  const stdout = typeof result.stdout === "string" ? result.stdout.trim() : "";
  if (stdout.length > 0) {
    try {
      const parsed = AntiGoodhartReportSchema.safeParse(JSON.parse(stdout) as unknown);
      if (parsed.success) {
        return parsed.data;
      }
    } catch {
      /* fall through to fail-closed degraded report */
    }
  }

  const detail = result.timedOut
    ? "timed out"
    : `exit ${result.exitCode ?? "unknown"} with invalid JSON`;
  return runFallbackAntiGoodhart(
    input,
    `Local \`belay\` CLI audit failed (${detail}); AST checks (test_skipped/test_only/silent_catch/assertions_reduced) degraded`,
  );
}
