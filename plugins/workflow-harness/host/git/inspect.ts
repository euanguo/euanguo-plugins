import { existsSync } from "node:fs";
import path from "node:path";
import { requireGit, resolveGitDirectory, runGit } from "./run-git.ts";

/**
 * Repository identity and dirtiness, read through the hardened git runner.
 *
 * Porcelain v1 with `-z` is the only status format this plugin parses: it is
 * stable across git versions, NUL-delimited, and never quotes a path, so a file
 * named `"a b"` cannot be mistaken for a rename record.
 */

const MAX_DIRTY_PATHS = 10_000;

export interface StatusRecord {
  readonly code: string;
  readonly path: string;
  readonly previousPath?: string;
}

export interface InspectedWorkspace {
  readonly path: string;
  readonly exists: boolean;
  readonly isGitRepo: boolean;
  readonly repositoryRoot: string | null;
  readonly commonDir: string | null;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly remoteUrl: string | null;
  readonly dirtyPaths: string[];
  readonly hasUnmergedPaths: boolean;
  readonly resolvedDiffBaseSha?: string | null;
}

function isUnmergedCode(code: string): boolean {
  return code.includes("U") || code === "AA" || code === "DD";
}

/** Parse `git status --porcelain=v1 -z` into records without losing renames. */
export function parseStatusRecords(raw: string): StatusRecord[] {
  const tokens = raw.split("\u0000").filter((token) => token.length > 0);
  const records: StatusRecord[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined || token.length < 4) continue;
    const code = token.slice(0, 2);
    const filePath = token.slice(3).replace(/\\/gu, "/");
    const renamed = code.includes("R") || code.includes("C");
    if (renamed) {
      const previous = tokens[index + 1];
      index += 1;
      records.push(
        previous === undefined
          ? { code, path: filePath }
          : {
              code,
              path: filePath,
              previousPath: previous.replace(/\\/gu, "/"),
            },
      );
      continue;
    }
    records.push({ code, path: filePath });
  }
  return records;
}

export function statusRecordsToDirtyPaths(
  records: readonly StatusRecord[],
): string[] {
  const paths = new Set<string>();
  for (const record of records) {
    if (record.path.length > 0) paths.add(record.path);
    if (record.previousPath !== undefined && record.previousPath.length > 0) {
      paths.add(record.previousPath);
    }
  }
  return [...paths].sort().slice(0, MAX_DIRTY_PATHS);
}

export async function inspectWorkspace(input: {
  readonly repoPath: string;
  readonly diffBaseRef?: string | undefined;
  readonly baseBranch?: string | undefined;
}): Promise<InspectedWorkspace> {
  const repoPath = input.repoPath.trim();
  if (!existsSync(repoPath)) {
    return {
      path: repoPath,
      exists: false,
      isGitRepo: false,
      repositoryRoot: null,
      commonDir: null,
      branch: null,
      headSha: null,
      remoteUrl: null,
      dirtyPaths: [],
      hasUnmergedPaths: false,
    };
  }

  const directories = await resolveGitDirectory(repoPath);
  if (directories === null) {
    return {
      path: repoPath,
      exists: true,
      isGitRepo: false,
      repositoryRoot: null,
      commonDir: null,
      branch: null,
      headSha: null,
      remoteUrl: null,
      dirtyPaths: [],
      hasUnmergedPaths: false,
    };
  }

  const [statusResult, branchResult, headResult, remoteResult] =
    await Promise.all([
      runGit({
        cwd: repoPath,
        args: ["status", "--porcelain=v1", "-z", "-uall"],
        timeoutMs: 60_000,
      }),
      runGit({ cwd: repoPath, args: ["rev-parse", "--abbrev-ref", "HEAD"] }),
      runGit({ cwd: repoPath, args: ["rev-parse", "HEAD"] }),
      runGit({ cwd: repoPath, args: ["config", "--get", "remote.origin.url"] }),
    ]);

  const records = statusResult.ok ? parseStatusRecords(statusResult.stdout) : [];
  const rawBranch = branchResult.ok ? branchResult.stdout.trim() : "";
  const remoteUrl = remoteResult.ok ? remoteResult.stdout.trim() : "";

  const headSha = headResult.ok && headResult.stdout.trim().length > 0 ? headResult.stdout.trim() : null;
  let resolvedDiffBaseSha: string | null | undefined;
  if (input.diffBaseRef) {
    const verified = await runGit({ cwd: repoPath, args: ["rev-parse", "--verify", `${input.diffBaseRef}^{commit}`] });
    if (!verified.ok || verified.stdout.trim().length === 0) {
      throw new Error(`INVALID_DIFF_BASE_REF: ${input.diffBaseRef} is not a valid commit or ref`);
    }
    resolvedDiffBaseSha = verified.stdout.trim();
  } else if (input.baseBranch && headSha !== null) {
    for (const candidate of [input.baseBranch, `origin/${input.baseBranch}`]) {
      const mergeBase = await runGit({ cwd: repoPath, args: ["merge-base", "HEAD", candidate] });
      if (mergeBase.ok && mergeBase.stdout.trim().length > 0) {
        resolvedDiffBaseSha = mergeBase.stdout.trim();
        break;
      }
    }
  }

  return {
    path: repoPath,
    exists: true,
    isGitRepo: true,
    repositoryRoot: directories.repoRoot,
    commonDir: directories.commonDir,
    branch: rawBranch.length === 0 || rawBranch === "HEAD" ? null : rawBranch,
    headSha,
    remoteUrl: remoteUrl.length > 0 ? remoteUrl : null,
    dirtyPaths: statusRecordsToDirtyPaths(records),
    hasUnmergedPaths: records.some((record) => isUnmergedCode(record.code)),
    ...(resolvedDiffBaseSha === undefined ? {} : { resolvedDiffBaseSha }),
  };
}

/** Resolve the one repository root every relative scope and path is based on. */
export async function resolveRepoRoot(repoPath: string): Promise<string> {
  const result = await requireGit({
    cwd: repoPath,
    args: ["rev-parse", "--show-toplevel"],
  });
  return path.resolve(repoPath, result.stdout.trim());
}

/** True when `cwd` is inside a git working tree; used by fail-closed guards. */
export async function isGitWorkspace(cwd: string): Promise<boolean> {
  const result = await runGit({
    cwd,
    args: ["rev-parse", "--is-inside-work-tree"],
    timeoutMs: 15_000,
  });
  return result.ok && result.stdout.trim() === "true";
}
