import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import type { MergeWorktreeInput, MergeWorktreeResult } from "../../belay-core/ports/index.ts";
import { readCurrentBranch, readHeadSha, resolveMainRepositoryRoot } from "../git/inspect.ts";
import { assertValidGitRef, runGit } from "../git/run-git.ts";
import { assertRepoStateClean } from "../support/repo-state.ts";
import { isManagedWorktreeBranch, listRegisteredWorktrees } from "./paths.ts";

/**
 * Worktree slice integration:
 * - Enforces clean repo state (no active merge/rebase/etc.)
 * - Enforces `expectedHeadSha` optimistic lock (`STALE_HEAD`)
 * - Never pushes; aborts any conflicted merge cleanly and returns conflict paths
 */

async function listConflictFiles(cwd: string): Promise<string[]> {
  const res = await runGit({
    cwd,
    subcommand: "diff",
    args: ["--name-only", "-z", "--diff-filter=U"],
    allowNonZeroExit: true,
  });
  if (res.exitCode !== 0) return [];
  return res.stdout
    .split("\0")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .sort();
}

async function requireManagedWorktreeBranch(worktreePath: string): Promise<string> {
  if (!existsSync(worktreePath)) {
    throw new Error(`WORKTREE_MISSING: ${worktreePath}`);
  }
  const branch = await readCurrentBranch(worktreePath);
  if (branch === null || !isManagedWorktreeBranch(branch)) {
    throw new Error(`BRANCH_NOT_MANAGED: ${branch ?? "(detached)"}`);
  }
  return assertValidGitRef(branch);
}

async function assertWorktreeClean(worktreePath: string): Promise<void> {
  const status = await runGit({
    cwd: worktreePath,
    subcommand: "status",
    args: ["--porcelain=v1", "--untracked-files=all"],
    timeoutMs: 120_000,
  });
  if (status.stdout.trim().length > 0) {
    throw new Error(
      `WORKTREE_DIRTY: slice worktree has uncommitted or untracked changes; commit explicitly before merging`,
    );
  }
}

async function reverseMergeTarget(
  worktreePath: string,
  targetSha: string,
): Promise<{ readonly ok: boolean; readonly conflicts: readonly string[] }> {
  const safeTarget = assertValidGitRef(targetSha);
  const ancestor = await runGit({
    cwd: worktreePath,
    subcommand: "merge-base",
    args: ["--is-ancestor", safeTarget, "HEAD"],
    allowNonZeroExit: true,
  });
  if (ancestor.exitCode === 0) {
    return { ok: true, conflicts: [] };
  }
  const merge = await runGit({
    cwd: worktreePath,
    subcommand: "merge",
    args: [
      "--no-ff",
      "--no-edit",
      "--no-verify",
      "--no-gpg-sign",
      "-m",
      `chore(belay): reverse-merge ${safeTarget.slice(0, 12)}`,
      safeTarget,
    ],
    timeoutMs: 180_000,
    allowNonZeroExit: true,
  });
  if (merge.exitCode === 0) {
    return { ok: true, conflicts: [] };
  }
  const conflicts = await listConflictFiles(worktreePath);
  await runGit({
    cwd: worktreePath,
    subcommand: "merge",
    args: ["--abort"],
    allowNonZeroExit: true,
  });
  if (conflicts.length === 0) {
    throw new Error(
      `MERGE_FAILED: reverse-merge failed without conflict paths: ${merge.stderr.trim() || "unknown git merge error"}`,
    );
  }
  return { ok: false, conflicts };
}

export async function mergeWorktree(input: MergeWorktreeInput): Promise<MergeWorktreeResult> {
  const main = await resolveMainRepositoryRoot(input.repoPath);
  await assertRepoStateClean(main.repoRoot);

  const resolvedWorktree = path.resolve(input.worktreePath);
  const realWorktree = existsSync(resolvedWorktree)
    ? realpathSync(resolvedWorktree)
    : resolvedWorktree;
  const registered = await listRegisteredWorktrees(main.repoRoot);
  const registeredMatch = registered.find(
    (entry) => entry.path === resolvedWorktree || entry.realPath === realWorktree,
  );
  if (registeredMatch === undefined) {
    throw new Error(
      `WORKTREE_NOT_REGISTERED: ${resolvedWorktree} is not a registered worktree of ${main.repoRoot}`,
    );
  }

  const integrationHead = await readHeadSha(main.repoRoot);
  if (integrationHead === null) {
    throw new Error("NO_HEAD_COMMIT: integration repository has no HEAD commit");
  }
  if (input.expectedHeadSha !== undefined) {
    if (integrationHead.toLowerCase() !== input.expectedHeadSha.trim().toLowerCase()) {
      throw new Error(`STALE_HEAD: expected ${input.expectedHeadSha}, found ${integrationHead}`);
    }
  }

  const integrationStatus = await runGit({
    cwd: main.repoRoot,
    subcommand: "status",
    args: ["--porcelain=v1", "--untracked-files=no"],
    timeoutMs: 120_000,
  });
  if (integrationStatus.stdout.trim().length > 0) {
    throw new Error("INTEGRATION_DIRTY: commit or stash tracked integration edits before merging");
  }

  await assertRepoStateClean(resolvedWorktree);
  const branch = await requireManagedWorktreeBranch(resolvedWorktree);
  await assertWorktreeClean(resolvedWorktree);

  const strategy = input.strategy ?? "reverse_merge_self_heal";
  if (strategy === "reverse_merge_self_heal") {
    const healed = await reverseMergeTarget(resolvedWorktree, integrationHead);
    if (!healed.ok) {
      return { merged: false, headSha: null, conflicts: healed.conflicts };
    }
  }

  // Re-verify HEAD immediately before git merge to close the async TOCTOU window.
  const preMergeHead = await readHeadSha(main.repoRoot);
  const expectedBeforeMerge =
    input.expectedHeadSha?.trim().toLowerCase() ?? integrationHead.toLowerCase();
  if (preMergeHead === null || preMergeHead.toLowerCase() !== expectedBeforeMerge) {
    throw new Error(
      `STALE_HEAD: expected ${input.expectedHeadSha ?? integrationHead}, found ${preMergeHead ?? "unborn"}`,
    );
  }

  const alreadyMerged = await runGit({
    cwd: main.repoRoot,
    subcommand: "merge-base",
    args: ["--is-ancestor", branch, "HEAD"],
    allowNonZeroExit: true,
  });
  if (alreadyMerged.exitCode === 0) {
    return { merged: true, headSha: preMergeHead, conflicts: [] };
  }

  const merge = await runGit({
    cwd: main.repoRoot,
    subcommand: "merge",
    args: [
      "--no-ff",
      "--no-edit",
      "--no-verify",
      "--no-gpg-sign",
      "-m",
      input.message.trim(),
      branch,
    ],
    timeoutMs: 180_000,
    allowNonZeroExit: true,
  });
  if (merge.exitCode !== 0) {
    const conflicts = await listConflictFiles(main.repoRoot);
    await runGit({
      cwd: main.repoRoot,
      subcommand: "merge",
      args: ["--abort"],
      allowNonZeroExit: true,
    });
    if (conflicts.length === 0) {
      throw new Error(
        `MERGE_FAILED: ${merge.stderr.trim() || "git merge exited non-zero without conflict paths"}`,
      );
    }
    return { merged: false, headSha: null, conflicts };
  }

  const mergedHead = await readHeadSha(main.repoRoot);
  return { merged: true, headSha: mergedHead, conflicts: [] };
}
