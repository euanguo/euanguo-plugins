import { realpathSync } from "node:fs";
import path from "node:path";
import { BELAY_BRANDING } from "../../belay-core/domain/index.ts";
import { assertValidGitRef, runGit } from "./run-git.ts";

export interface MainRepositoryRoot {
  readonly repoRoot: string;
  readonly commonGitDir: string;
  readonly belayDataDir: string;
  readonly dbPath: string;
  readonly isWorktree: boolean;
}

/**
 * Resolves the active working tree root and its shared `<commonGitDir>/belay/`
 * ledger directory so linked worktrees share one SQLite DB without dirtying git status.
 */
export async function resolveMainRepositoryRoot(cwd: string): Promise<MainRepositoryRoot> {
  const topRes = await runGit({ cwd, subcommand: "rev-parse", args: ["--show-toplevel"] });
  const repoRoot = realpathSync(topRes.stdout.trim());

  const commonRes = await runGit({
    cwd: repoRoot,
    subcommand: "rev-parse",
    args: ["--git-common-dir"],
  });
  const commonGitDir = realpathSync(path.resolve(repoRoot, commonRes.stdout.trim()));

  const gitDirRes = await runGit({ cwd: repoRoot, subcommand: "rev-parse", args: ["--git-dir"] });
  const gitDir = realpathSync(path.resolve(repoRoot, gitDirRes.stdout.trim()));

  const belayDataDir = path.join(commonGitDir, BELAY_BRANDING.id);
  return {
    repoRoot,
    commonGitDir,
    belayDataDir,
    dbPath: path.join(belayDataDir, BELAY_BRANDING.dbFileName),
    isWorktree: gitDir !== commonGitDir,
  };
}

/** Returns current HEAD commit SHA, or `null` on an unborn/empty repository. */
export async function readHeadSha(cwd: string): Promise<string | null> {
  const res = await runGit({
    cwd,
    subcommand: "rev-parse",
    args: ["--verify", "--quiet", "HEAD"],
    allowNonZeroExit: true,
  });
  if (res.exitCode !== 0) {
    return null;
  }
  const sha = res.stdout.trim();
  return sha.length > 0 ? sha : null;
}

/** Returns current short branch name, or `null` when detached HEAD. */
export async function readCurrentBranch(cwd: string): Promise<string | null> {
  const res = await runGit({
    cwd,
    subcommand: "symbolic-ref",
    args: ["--quiet", "--short", "HEAD"],
    allowNonZeroExit: true,
  });
  if (res.exitCode !== 0) {
    return null;
  }
  const branch = res.stdout.trim();
  return branch.length > 0 ? branch : null;
}

/** Returns tree SHA for `ref` (default `HEAD`), or `null` if unborn/missing. */
export async function readTreeSha(cwd: string, ref?: string): Promise<string | null> {
  const target = ref !== undefined ? `${assertValidGitRef(ref)}^{tree}` : "HEAD^{tree}";
  const res = await runGit({
    cwd,
    subcommand: "rev-parse",
    args: ["--verify", "--quiet", target],
    allowNonZeroExit: true,
  });
  if (res.exitCode !== 0) {
    return null;
  }
  const sha = res.stdout.trim();
  return sha.length > 0 ? sha : null;
}
