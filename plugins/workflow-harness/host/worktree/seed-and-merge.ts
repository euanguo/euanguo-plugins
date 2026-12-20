import { existsSync } from "node:fs";
import path from "node:path";
import { commitAllLocal, commitIdentityArgs } from "../git/commit-checkpoint.ts";
import { requireGit, runGit } from "../git/run-git.ts";
import { resolveRealPathWithAncestor } from "../support/fs-safe.ts";
import { isManagedWorktreeBranch, listRegisteredWorktrees } from "./paths.ts";

/**
 * Slice integration: reverse-merge to self-heal, forward-merge to land.
 *
 * A reverse merge pulls the integration tip into the slice before the slice is
 * merged, so a stale slice resolves its own conflicts while it still owns the
 * work. Any conflicted merge is aborted immediately and reported as data; the
 * integration checkout is never left mid-merge.
 */

export interface ReverseMergeResult {
  readonly ok: boolean;
  readonly conflicts: string[];
  readonly headSha: string;
}

export interface MergeWorktreeResult {
  readonly merged: boolean;
  readonly headSha: string | null;
  readonly conflicts: string[];
}

async function listConflictFiles(cwd: string): Promise<string[]> {
  const result = await runGit({
    cwd,
    args: ["diff", "--name-only", "-z", "--diff-filter=U"],
  });
  if (!result.ok) return [];
  return result.stdout
    .split("\u0000")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .sort();
}

async function requireWorktreeHead(
  worktreePath: string,
  options: {
    readonly expectedBranch?: string | undefined;
    readonly backing?: "bb_environment" | "legacy_host" | undefined;
  } = {},
): Promise<{ branch: string; headSha: string }> {
  if (!existsSync(worktreePath)) {
    throw new Error(`WORKTREE_MISSING: ${worktreePath}`);
  }
  const [branchResult, headResult] = await Promise.all([
    runGit({ cwd: worktreePath, args: ["rev-parse", "--abbrev-ref", "HEAD"] }),
    runGit({ cwd: worktreePath, args: ["rev-parse", "HEAD"] }),
  ]);
  const branch = branchResult.ok ? branchResult.stdout.trim() : "";
  if (!branchResult.ok || headResult.ok === false) {
    throw new Error(`WORKTREE_UNREADABLE: ${worktreePath}`);
  }
  if (options.backing === "bb_environment") {
    const expected = options.expectedBranch?.trim() ?? "";
    if (expected.length === 0 || branch !== expected) {
      throw new Error(`WORKTREE_BRANCH_MISMATCH: expected ${expected || "(missing)"}, got ${branch}`);
    }
  } else if (!isManagedWorktreeBranch(branch)) {
    throw new Error(`BRANCH_NOT_MANAGED: ${branch}`);
  }
  return { branch, headSha: headResult.stdout.trim() };
}

async function commitSliceIfDirty(worktreePath: string): Promise<void> {
  const status = await runGit({
    cwd: worktreePath,
    args: ["status", "--porcelain=v1", "--untracked-files=all"],
    timeoutMs: 120_000,
  });
  if (!status.ok) {
    throw new Error(`WORKTREE_STATUS_FAILED: ${status.stderr.trim()}`);
  }
  if (status.stdout.trim().length === 0) return;
  await commitAllLocal({
    cwd: worktreePath,
    message:
      "chore(workflow-harness): snapshot slice worktree before integration",
  });
}

async function reverseMergeTarget(
  worktreePath: string,
  targetSha: string,
): Promise<{ ok: boolean; conflicts: string[] }> {
  const ancestor = await runGit({
    cwd: worktreePath,
    args: ["merge-base", "--is-ancestor", targetSha, "HEAD"],
  });
  if (ancestor.ok) return { ok: true, conflicts: [] };

  const identity = await commitIdentityArgs(worktreePath);
  const merge = await runGit({
    cwd: worktreePath,
    args: [
      ...identity,
      "merge",
      "--no-ff",
      "--no-edit",
      "--no-verify",
      "--no-gpg-sign",
      "-m",
      `chore(workflow-harness): reverse-merge ${targetSha.slice(0, 12)}`,
      targetSha,
    ],
    timeoutMs: 180_000,
  });
  if (merge.ok) return { ok: true, conflicts: [] };

  const conflicts = await listConflictFiles(worktreePath);
  await runGit({ cwd: worktreePath, args: ["merge", "--abort"] });
  return { ok: false, conflicts };
}

export async function prepareAndReverseMerge(input: {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly targetBranch: string;
}): Promise<ReverseMergeResult> {
  await requireWorktreeHead(input.worktreePath);
  await commitSliceIfDirty(input.worktreePath);

  const target = await runGit({
    cwd: input.worktreePath,
    args: ["rev-parse", "--verify", `${input.targetBranch.trim()}^{commit}`],
  });
  if (!target.ok) {
    throw new Error(`INVALID_TARGET_BRANCH: ${input.targetBranch}`);
  }
  const targetSha = target.stdout.trim();

  const merged = await reverseMergeTarget(input.worktreePath, targetSha);
  const head = await requireGit({
    cwd: input.worktreePath,
    args: ["rev-parse", "HEAD"],
  });
  return {
    ok: merged.ok,
    conflicts: merged.conflicts,
    headSha: head.stdout.trim(),
  };
}

export async function mergeWorktree(input: {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly selectionKey: string;
  readonly strategy: "reverse_merge_self_heal" | "fail_fast";
  readonly message: string;
  readonly expectedBranch?: string | undefined;
  readonly backing?: "bb_environment" | "legacy_host" | undefined;
}): Promise<MergeWorktreeResult> {
  const resolvedWorktree = path.resolve(input.worktreePath);
  const realWorktree = resolveRealPathWithAncestor(resolvedWorktree);
  const registered = await listRegisteredWorktrees(input.repoPath);
  const registeredMatch = registered.find(
    (entry) => entry.path === resolvedWorktree || entry.realPath === realWorktree,
  );
  if (!registeredMatch) {
    throw new Error(
      `WORKTREE_NOT_REGISTERED: ${resolvedWorktree} is not a registered worktree of ${input.repoPath}`,
    );
  }
  const integrationBranchResult = await runGit({
    cwd: input.repoPath,
    args: ["rev-parse", "--abbrev-ref", "HEAD"],
  });
  const integrationBranch = integrationBranchResult.ok ? integrationBranchResult.stdout.trim() : "";
  const headOptions = {
    ...(input.expectedBranch === undefined ? {} : { expectedBranch: input.expectedBranch }),
    ...(input.backing === undefined ? {} : { backing: input.backing }),
  };

  const integrationStatus = await runGit({
    cwd: input.repoPath,
    args: ["status", "--porcelain=v1", "--untracked-files=no"],
    timeoutMs: 120_000,
  });
  if (!integrationStatus.ok) {
    throw new Error(
      `INTEGRATION_STATUS_FAILED: ${integrationStatus.stderr.trim()}`,
    );
  }
  if (integrationStatus.stdout.trim().length > 0) {
    throw new Error(
      "INTEGRATION_DIRTY: commit or stash tracked integration edits before merging",
    );
  }

  const integrationHead = await requireGit({
    cwd: input.repoPath,
    args: ["rev-parse", "HEAD"],
  });
  const integrationSha = integrationHead.stdout.trim();

  const before = await requireWorktreeHead(input.worktreePath, headOptions);
  if (input.backing === "bb_environment" && before.branch === integrationBranch) {
    throw new Error(`WORKTREE_TARGET_BRANCH: ${before.branch} is the integration branch`);
  }
  await commitSliceIfDirty(input.worktreePath);

  if (input.strategy === "reverse_merge_self_heal") {
    const healed = await reverseMergeTarget(input.worktreePath, integrationSha);
    if (!healed.ok) {
      return { merged: false, headSha: null, conflicts: healed.conflicts };
    }
  }

  const { branch } = await requireWorktreeHead(input.worktreePath, headOptions);
  if (input.backing === "bb_environment" && branch === integrationBranch) {
    throw new Error(`WORKTREE_TARGET_BRANCH: ${branch} is the integration branch`);
  }
  const alreadyMerged = await runGit({
    cwd: input.repoPath,
    args: ["merge-base", "--is-ancestor", branch, "HEAD"],
  });
  if (alreadyMerged.ok) {
    return { merged: true, headSha: integrationSha, conflicts: [] };
  }

  const identity = await commitIdentityArgs(input.repoPath);
  const merge = await runGit({
    cwd: input.repoPath,
    args: [
      ...identity,
      "merge",
      "--no-ff",
      "--no-edit",
      "--no-verify",
      "--no-gpg-sign",
      "-m",
      `${input.message.trim()}\n\nWorkflow-Harness-Selection: ${input.selectionKey}`,
      branch,
    ],
    timeoutMs: 180_000,
  });
  if (!merge.ok) {
    const conflicts = await listConflictFiles(input.repoPath);
    await runGit({ cwd: input.repoPath, args: ["merge", "--abort"] });
    return { merged: false, headSha: null, conflicts };
  }

  const mergedHead = await requireGit({
    cwd: input.repoPath,
    args: ["rev-parse", "HEAD"],
  });
  return { merged: true, headSha: mergedHead.stdout.trim(), conflicts: [] };
}
