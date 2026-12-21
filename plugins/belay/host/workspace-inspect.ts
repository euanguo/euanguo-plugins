import { existsSync } from "node:fs";
import path from "node:path";
import { resolveMainRepositoryRoot } from "../belay-host/git/inspect.ts";
import { assertValidGitRef, runGit } from "../belay-host/git/run-git.ts";

export { verifyTreeInvariant } from "../belay-host/git/fingerprint.ts";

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

export function parseStatusRecords(raw: string): StatusRecord[] {
  const tokens = raw.split("\0").filter((token) => token.length > 0);
  const records: StatusRecord[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined || token.length < 4) continue;
    const code = token.slice(0, 2);
    const filePath = token.slice(3).replace(/\\/gu, "/");
    if (code.includes("R") || code.includes("C")) {
      const previous = tokens[i + 1];
      i += 1;
      records.push(
        previous === undefined
          ? { code, path: filePath }
          : { code, path: filePath, previousPath: previous.replace(/\\/gu, "/") },
      );
      continue;
    }
    records.push({ code, path: filePath });
  }
  return records;
}

function statusRecordsToDirtyPaths(records: readonly StatusRecord[]): string[] {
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

  let main: Awaited<ReturnType<typeof resolveMainRepositoryRoot>>;
  try {
    main = await resolveMainRepositoryRoot(repoPath);
  } catch {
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

  const [statusRes, branchRes, headRes, remoteRes] = await Promise.all([
    runGit({
      cwd: repoPath,
      subcommand: "status",
      args: ["--porcelain=v1", "-z", "-uall"],
      timeoutMs: 60_000,
      allowNonZeroExit: true,
    }),
    runGit({
      cwd: repoPath,
      subcommand: "rev-parse",
      args: ["--abbrev-ref", "HEAD"],
      allowNonZeroExit: true,
    }),
    runGit({
      cwd: repoPath,
      subcommand: "rev-parse",
      args: ["--verify", "--quiet", "HEAD"],
      allowNonZeroExit: true,
    }),
    runGit({
      cwd: repoPath,
      subcommand: "config",
      args: ["--get", "remote.origin.url"],
      allowNonZeroExit: true,
    }),
  ]);

  const records = statusRes.exitCode === 0 ? parseStatusRecords(statusRes.stdout) : [];
  const rawBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : "";
  const headSha =
    headRes.exitCode === 0 && headRes.stdout.trim().length > 0 ? headRes.stdout.trim() : null;
  const remoteUrl =
    remoteRes.exitCode === 0 && remoteRes.stdout.trim().length > 0 ? remoteRes.stdout.trim() : null;

  let resolvedDiffBaseSha: string | null | undefined;
  if (input.diffBaseRef !== undefined) {
    const safeRef = assertValidGitRef(input.diffBaseRef);
    const verified = await runGit({
      cwd: repoPath,
      subcommand: "rev-parse",
      args: ["--verify", `${safeRef}^{commit}`],
      allowNonZeroExit: true,
    });
    if (verified.exitCode !== 0 || verified.stdout.trim().length === 0) {
      throw new Error(`INVALID_DIFF_BASE_REF: ${input.diffBaseRef} is not a valid commit or ref`);
    }
    resolvedDiffBaseSha = verified.stdout.trim();
  } else if (input.baseBranch !== undefined && headSha !== null) {
    for (const candidate of [input.baseBranch, `origin/${input.baseBranch}`]) {
      const safeRef = assertValidGitRef(candidate);
      const mergeBase = await runGit({
        cwd: repoPath,
        subcommand: "merge-base",
        args: ["HEAD", safeRef],
        allowNonZeroExit: true,
      });
      if (mergeBase.exitCode === 0 && mergeBase.stdout.trim().length > 0) {
        resolvedDiffBaseSha = mergeBase.stdout.trim();
        break;
      }
    }
  }

  return {
    path: path.resolve(repoPath),
    exists: true,
    isGitRepo: true,
    repositoryRoot: main.repoRoot,
    commonDir: main.commonGitDir,
    branch: rawBranch.length === 0 || rawBranch === "HEAD" ? null : rawBranch,
    headSha,
    remoteUrl,
    dirtyPaths: statusRecordsToDirtyPaths(records),
    hasUnmergedPaths: records.some((record) => isUnmergedCode(record.code)),
    ...(resolvedDiffBaseSha === undefined ? {} : { resolvedDiffBaseSha }),
  };
}
