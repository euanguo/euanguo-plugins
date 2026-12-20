import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { BELAY_BRANDING } from "../../belay-core/domain/index.ts";
import type {
  CleanupWorktreeInput,
  CreatedWorktreeResult,
  CreateWorktreeInput,
} from "../../belay-core/ports/index.ts";
import { readHeadSha, resolveMainRepositoryRoot } from "../git/inspect.ts";
import { assertValidGitRef, runGit } from "../git/run-git.ts";
import { isInsideRoot } from "../support/fs-safe.ts";
import { assertRepoStateClean } from "../support/repo-state.ts";
import { normalizeRepoRelPath } from "../support/scope.ts";
import {
  assertContainedNonSymlinkPath,
  isManagedWorktreeBranch,
  listRegisteredWorktrees,
  managedBranchFor,
  pruneEmptySessionDirectory,
  registerWorkspaceRoot,
  resolveManagedWorktreePath,
  resolveWorkspaceRootForRepo,
} from "./paths.ts";

function defaultHostDataDir(commonGitDir: string): string {
  return path.join(commonGitDir, BELAY_BRANDING.id);
}

async function branchExists(repoPath: string, branch: string): Promise<boolean> {
  const safeRef = assertValidGitRef(`refs/heads/${branch}`);
  const res = await runGit({
    cwd: repoPath,
    subcommand: "rev-parse",
    args: ["--verify", "--quiet", safeRef],
    allowNonZeroExit: true,
  });
  return res.exitCode === 0;
}

async function copyUntrackedFiles(repoRoot: string, worktreePath: string): Promise<void> {
  const listed = await runGit({
    cwd: repoRoot,
    subcommand: "ls-files",
    args: ["-z", "--others", "--exclude-standard"],
    timeoutMs: 60_000,
    allowNonZeroExit: true,
  });
  if (listed.exitCode !== 0) return;
  const repoReal = realpathSync(repoRoot);
  const wtReal = realpathSync(worktreePath);

  for (const raw of listed.stdout.split("\0")) {
    if (raw.length === 0) continue;
    const rel = normalizeRepoRelPath(raw);
    if (rel.length === 0 || rel.startsWith("..")) continue;
    const source = path.join(repoReal, rel);
    const dest = path.join(wtReal, rel);
    if (!isInsideRoot(wtReal, dest)) continue;
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(source);
    } catch {
      continue;
    }
    if (stats.isSymbolicLink()) {
      const linkTarget = readlinkSync(source);
      const sourceTarget = path.resolve(path.dirname(source), linkTarget);
      const destTarget = path.resolve(path.dirname(dest), linkTarget);
      if (
        !isInsideRoot(repoReal, sourceTarget) ||
        !isInsideRoot(repoReal, source) ||
        !isInsideRoot(wtReal, destTarget)
      ) {
        continue;
      }
      mkdirSync(path.dirname(dest), { recursive: true });
      symlinkSync(linkTarget, dest);
      continue;
    }
    if (!stats.isFile() || !isInsideRoot(repoReal, source)) continue;
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(source, dest);
    chmodSync(dest, stats.mode & 0o777);
  }
}

async function seedWorkingTreeSnapshot(
  repoRoot: string,
  worktreePath: string,
  sessionId: string,
  label: string,
): Promise<void> {
  const stash = await runGit({
    cwd: repoRoot,
    subcommand: "stash",
    args: ["create", `belay seed: ${sessionId}/${label}`],
    timeoutMs: 120_000,
    allowNonZeroExit: true,
  });
  const stashSha = stash.exitCode === 0 ? stash.stdout.trim() : "";
  let applied = false;
  if (stashSha.length > 0) {
    const res = await runGit({
      cwd: worktreePath,
      subcommand: "stash",
      args: ["apply", "--index", stashSha],
      timeoutMs: 120_000,
      allowNonZeroExit: true,
    });
    applied = res.exitCode === 0;
    if (!applied) {
      await runGit({ cwd: worktreePath, subcommand: "reset", args: ["--hard", "HEAD"] });
    }
  }
  if (!applied) {
    const diff = await runGit({
      cwd: repoRoot,
      subcommand: "diff",
      args: ["--binary", "HEAD", "--"],
      timeoutMs: 120_000,
    });
    if (diff.stdout.trim().length > 0) {
      const patchDir = mkdtempSync(path.join(os.tmpdir(), "belay-seed-"));
      chmodSync(patchDir, 0o700);
      const patchPath = path.join(patchDir, "changes.patch");
      try {
        writeFileSync(patchPath, diff.stdout, { encoding: "utf8", flag: "wx", mode: 0o600 });
        await runGit({
          cwd: worktreePath,
          subcommand: "apply",
          args: ["--binary", patchPath],
          timeoutMs: 120_000,
        });
      } finally {
        rmSync(patchDir, { recursive: true, force: true });
      }
    }
  }
  await copyUntrackedFiles(repoRoot, worktreePath);
}

async function discardFailedWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
): Promise<void> {
  await runGit({
    cwd: repoPath,
    subcommand: "worktree",
    args: ["remove", "--force", worktreePath],
    timeoutMs: 120_000,
    allowNonZeroExit: true,
  });
  await runGit({
    cwd: repoPath,
    subcommand: "branch",
    args: ["-D", branch],
    allowNonZeroExit: true,
  });
  await runGit({
    cwd: repoPath,
    subcommand: "worktree",
    args: ["prune"],
    allowNonZeroExit: true,
  });
  rmSync(worktreePath, { recursive: true, force: true });
}

export async function createWorktree(input: CreateWorktreeInput): Promise<CreatedWorktreeResult> {
  const main = await resolveMainRepositoryRoot(input.repoPath);
  await assertRepoStateClean(main.repoRoot);
  const head = await readHeadSha(main.repoRoot);
  if (head === null) {
    throw new Error("NOT_GIT_REPOSITORY: worktrees require an initial commit");
  }

  const branch = assertValidGitRef(managedBranchFor(input.sessionId, input.label));
  const baseRef = assertValidGitRef(input.baseRef ?? "HEAD");
  const baseRes = await runGit({
    cwd: main.repoRoot,
    subcommand: "rev-parse",
    args: ["--verify", `${baseRef}^{commit}`],
  });
  const baseSha = baseRes.stdout.trim();

  const hostDataDir = input.hostDataDir ?? defaultHostDataDir(main.commonGitDir);
  const wtRoot = await resolveWorkspaceRootForRepo({
    repoPath: main.repoRoot,
    hostDataDir,
    kind: "worktrees",
  });
  registerWorkspaceRoot(hostDataDir, "worktrees", wtRoot);

  const worktreePath = resolveManagedWorktreePath(wtRoot, input.sessionId, input.label);
  if (existsSync(worktreePath)) {
    throw new Error(`WORKTREE_PATH_OCCUPIED: ${worktreePath}`);
  }
  if (await branchExists(main.repoRoot, branch)) {
    throw new Error(`BRANCH_EXISTS: ${branch}`);
  }

  mkdirSync(path.dirname(worktreePath), { recursive: true, mode: 0o700 });
  try {
    await runGit({
      cwd: main.repoRoot,
      subcommand: "worktree",
      args: ["add", "-b", branch, worktreePath, baseSha],
      timeoutMs: 180_000,
    });
    if (input.seedMode === "working_tree_snapshot") {
      await seedWorkingTreeSnapshot(main.repoRoot, worktreePath, input.sessionId, input.label);
    }
  } catch (err) {
    await discardFailedWorktree(main.repoRoot, worktreePath, branch);
    throw err;
  }

  const wtHead = await readHeadSha(worktreePath);
  return {
    worktreePath,
    branch,
    baseSha,
    headSha: wtHead ?? baseSha,
  };
}

export async function cleanupWorktree(
  input: CleanupWorktreeInput,
): Promise<{ readonly cleaned: boolean; readonly branchDeleted: boolean }> {
  const main = await resolveMainRepositoryRoot(input.repoPath);
  const hostDataDir = input.hostDataDir ?? defaultHostDataDir(main.commonGitDir);
  const { resolved } = assertContainedNonSymlinkPath({
    hostDataDir,
    kind: "worktrees",
    candidate: input.worktreePath,
    errorPrefix: "WORKTREE",
  });
  const realTarget = existsSync(resolved) ? realpathSync(resolved) : resolved;
  const registered = await listRegisteredWorktrees(main.repoRoot);
  const match = registered.find(
    (entry) => entry.path === resolved || entry.realPath === realTarget,
  );

  if (match !== undefined) {
    await runGit({
      cwd: main.repoRoot,
      subcommand: "worktree",
      args: ["remove", "--force", resolved],
      timeoutMs: 180_000,
    });
  } else if (existsSync(resolved)) {
    rmSync(resolved, { recursive: true, force: true });
  }
  await runGit({
    cwd: main.repoRoot,
    subcommand: "worktree",
    args: ["prune"],
    allowNonZeroExit: true,
  });

  let branchDeleted = false;
  const branch = match?.branch ?? null;
  if (input.deleteBranch === true && branch !== null && isManagedWorktreeBranch(branch)) {
    const remaining = await listRegisteredWorktrees(main.repoRoot);
    if (!remaining.some((entry) => entry.branch === branch)) {
      const del = await runGit({
        cwd: main.repoRoot,
        subcommand: "branch",
        args: ["-D", assertValidGitRef(branch)],
        allowNonZeroExit: true,
      });
      branchDeleted = del.exitCode === 0;
    }
  }

  pruneEmptySessionDirectory(hostDataDir, resolved);
  return { cleaned: !existsSync(resolved), branchDeleted };
}
