import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readlinkSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInsideRoot, resolveRealPathWithAncestor, safeRelativePath } from "../support/fs-safe.ts";
import { commitIdentityArgs } from "../git/commit-checkpoint.ts";
import { inspectWorkspace } from "../git/inspect.ts";
import { requireGit, runGit } from "../git/run-git.ts";
import {
  assertManagedWorktreePath, isManagedWorktreeBranch, knownWorkspaceRoots, listRegisteredWorktrees, managedBranchFor,
  pruneEmptyRunDirectory, registerWorkspaceRoot, resolveManagedWorktreePath, resolveWorkspaceRootForRepo, sanitizeSegment,
  type WorkspaceRootPreference,
} from "./paths.ts";

/**
 * Worktree lifecycle for fan-out isolation.
 *
 * `git worktree` gives every item its own checkout without cloning the object
 * store. Creation is idempotent-hostile (an occupied path or an existing branch
 * is an error, never a guess), seeding never mutates the main checkout, and
 * cleanup refuses to touch a path outside the harness-owned root.
 */

export interface CreateWorktreeInput {
  readonly repoPath: string; readonly runId: string; readonly nodeExecId: string;
  readonly itemKey: string; readonly branch: string; readonly baseRef: string;
  readonly seedMode: "head" | "working_tree_snapshot";
  readonly workspaceRoot?: WorkspaceRootPreference | undefined;
}
export interface CreatedWorktree { readonly worktreePath: string; readonly branch: string; readonly headSha: string }
export interface RunWorktreeRecord {
  readonly path: string; readonly branch: string; readonly state: "creating" | "active" | "kept" | "merged" | "cleaned";
  readonly runId?: string; readonly nodeExecId?: string; readonly itemKey?: string; readonly headSha?: string;
}

async function copyUntrackedFiles(
  repoRoot: string,
  worktreePath: string,
): Promise<number> {
  const listed = await runGit({
    cwd: repoRoot,
    args: ["ls-files", "-z", "--others", "--exclude-standard"],
    timeoutMs: 60_000,
  });
  if (!listed.ok) return 0;

  let copied = 0;
  for (const raw of listed.stdout.split("\u0000")) {
    const relative = safeRelativePath(raw);
    if (relative === null) continue;
    const source = path.join(repoRoot, relative);
    const destination = path.join(worktreePath, relative);
    if (!isInsideRoot(worktreePath, destination)) continue;

    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(source);
    } catch {
      continue;
    }
    mkdirSync(path.dirname(destination), { recursive: true });
    try {
      if (stats.isSymbolicLink()) {
        symlinkSync(readlinkSync(source), destination);
      } else if (stats.isFile()) {
        copyFileSync(source, destination);
        chmodSync(destination, stats.mode & 0o777);
      } else {
        continue;
      }
      copied += 1;
    } catch {
      // A file removed mid-copy stays untracked in the main checkout; nothing
      // in the worktree was corrupted, so seeding continues.
    }
  }
  return copied;
}

async function seedWorkingTreeSnapshot(
  repoRoot: string,
  worktreePath: string,
  runId: string,
  itemKey: string,
): Promise<void> {
  const identity = await commitIdentityArgs(repoRoot);
  const stash = await runGit({
    cwd: repoRoot,
    args: [...identity, "stash", "create", `workflow-harness seed: ${runId}/${itemKey}`],
    timeoutMs: 120_000,
  });
  const stashSha = stash.ok ? stash.stdout.trim() : "";
  let applied = false;
  if (stashSha.length > 0) {
    const result = await runGit({
      cwd: worktreePath,
      args: ["stash", "apply", "--index", stashSha],
      timeoutMs: 120_000,
    });
    applied = result.ok;
    if (!result.ok) {
      // Fall back to a binary patch when stash apply hits an edge case.
      await runGit({ cwd: worktreePath, args: ["reset", "--hard", "HEAD"] });
    }
  }
  if (!applied) {
    const diff = await runGit({
      cwd: repoRoot,
      args: ["diff", "--binary", "HEAD"],
      timeoutMs: 120_000,
    });
    if (!diff.ok) {
      throw new Error(`SEED_DIFF_FAILED: ${diff.stderr.trim() || diff.stdout.trim()}`);
    }
    if (diff.stdout.trim().length > 0) {
      const patchPath = path.join(
        os.tmpdir(),
        `wh-seed-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}.patch`,
      );
      writeFileSync(patchPath, diff.stdout, "utf8");
      try {
        const result = await runGit({
          cwd: worktreePath,
          args: ["apply", "--binary", patchPath],
          timeoutMs: 120_000,
        });
        if (!result.ok) {
          throw new Error(`SEED_APPLY_FAILED: ${result.stderr.trim() || result.stdout.trim()}`);
        }
      } finally {
        rmSync(patchPath, { force: true });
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
    args: ["worktree", "remove", "--force", worktreePath],
    timeoutMs: 120_000,
  });
  await runGit({ cwd: repoPath, args: ["branch", "-D", branch] });
  await runGit({ cwd: repoPath, args: ["worktree", "prune"] });
  rmSync(worktreePath, { recursive: true, force: true });
}

async function branchExists(repoPath: string, branch: string): Promise<boolean> {
  const result = await runGit({
    cwd: repoPath,
    args: ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
  });
  return result.ok;
}

export async function createWorktree(input: CreateWorktreeInput, options: { readonly hostDataDir: string }): Promise<CreatedWorktree> {
  const inspected = await inspectWorkspace({ repoPath: input.repoPath });
  if (!inspected.isGitRepo || inspected.headSha === null) throw new Error("NOT_GIT_REPOSITORY: worktrees need a git checkout with an initial commit");
  const branch = input.branch.trim();
  const expectedBranch = managedBranchFor(input.runId, input.itemKey);
  if (branch !== expectedBranch || !isManagedWorktreeBranch(branch)) throw new Error(`BRANCH_NOT_MANAGED: ${branch} is not the managed branch for this item (expected ${expectedBranch})`);
  const baseResult = await runGit({ cwd: input.repoPath, args: ["rev-parse", "--verify", `${input.baseRef.trim()}^{commit}`] });
  if (!baseResult.ok) throw new Error(`INVALID_BASE_REF: ${input.baseRef}`);
  const baseSha = baseResult.stdout.trim();
  const wtRoot = resolveWorkspaceRootForRepo({
    hostDataDir: options.hostDataDir, kind: "worktrees",
    repoRoot: inspected.repositoryRoot ?? input.repoPath,
    commonDir: inspected.commonDir, preference: input.workspaceRoot,
  });
  registerWorkspaceRoot(options.hostDataDir, "worktrees", wtRoot);
  const worktreePath = resolveManagedWorktreePath(options.hostDataDir, input.runId, input.itemKey, wtRoot);
  if (existsSync(worktreePath)) throw new Error(`WORKTREE_PATH_OCCUPIED: ${worktreePath}`);
  if (await branchExists(input.repoPath, branch)) throw new Error(`BRANCH_EXISTS: ${branch}`);
  mkdirSync(path.dirname(worktreePath), { recursive: true, mode: 0o700 });
  try {
    await requireGit({ cwd: input.repoPath, args: ["worktree", "add", "-b", branch, worktreePath, baseSha], timeoutMs: 180_000 }, "git worktree add");
    if (input.seedMode === "working_tree_snapshot") {
      await seedWorkingTreeSnapshot(inspected.repositoryRoot ?? input.repoPath, worktreePath, input.runId, input.itemKey);
    }
  } catch (error) {
    await discardFailedWorktree(input.repoPath, worktreePath, branch);
    throw error;
  }
  const head = await requireGit({ cwd: worktreePath, args: ["rev-parse", "HEAD"] });
  return { worktreePath, branch, headSha: head.stdout.trim() };
}

export async function cleanupWorktree(
  input: {
    readonly repoPath: string;
    readonly worktreePath: string;
    readonly deleteBranch: boolean;
  },
  options: { readonly hostDataDir: string },
): Promise<{ cleaned: boolean; branchDeleted: boolean }> {
  const resolved = assertManagedWorktreePath(options.hostDataDir, input.worktreePath);
  const resolvedReal = resolveRealPathWithAncestor(resolved);
  const registered = await listRegisteredWorktrees(input.repoPath);
  const match = registered.find(
    (entry) => entry.path === resolved || entry.realPath === resolvedReal,
  );

  if (match !== undefined) {
    const removed = await runGit({
      cwd: input.repoPath,
      args: ["worktree", "remove", "--force", resolved],
      timeoutMs: 180_000,
    });
    if (!removed.ok) {
      throw new Error(
        `WORKTREE_REMOVE_FAILED: ${removed.stderr.trim() || removed.stdout.trim()}`,
      );
    }
  } else if (existsSync(resolved)) {
    rmSync(resolved, { recursive: true, force: true });
  }
  await runGit({ cwd: input.repoPath, args: ["worktree", "prune"] });

  let branchDeleted = false;
  const branch = match?.branch ?? null;
  if (input.deleteBranch && branch !== null && isManagedWorktreeBranch(branch)) {
    const remaining = await listRegisteredWorktrees(input.repoPath);
    const checkedOutElsewhere = remaining.some(
      (entry) => entry.branch === branch,
    );
    if (!checkedOutElsewhere) {
      const deleted = await runGit({
        cwd: input.repoPath,
        args: ["branch", "-D", branch],
      });
      branchDeleted = deleted.ok;
    }
  }

  pruneEmptyRunDirectory(options.hostDataDir, resolved);
  return { cleaned: true, branchDeleted };
}

export interface PrepareNativeWorktreeInput {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly expectedBranch: string;
  readonly baseRef: string;
  readonly seedMode: "head" | "working_tree_snapshot";
}

/**
 * Seed a BB-owned native `git-worktree` environment in place without switching
 * branches: BB keeps its assigned `env.branchName`, and we only move that brand
 * new branch tip with `git reset --hard` when `baseRef` differs from HEAD.
 */
export async function prepareNativeWorktree(
  input: PrepareNativeWorktreeInput,
): Promise<CreatedWorktree> {
  const target = path.resolve(input.worktreePath);
  const targetReal = resolveRealPathWithAncestor(target);
  const registered = await listRegisteredWorktrees(input.repoPath);
  const match = registered.find((entry) => entry.path === target || entry.realPath === targetReal);
  if (!match) {
    throw new Error(`WORKTREE_NOT_REGISTERED: ${target} is not a registered worktree of ${input.repoPath}`);
  }
  const expectedBranch = input.expectedBranch.trim();
  const [branchResult, statusResult] = await Promise.all([
    runGit({ cwd: target, args: ["rev-parse", "--abbrev-ref", "HEAD"] }),
    runGit({ cwd: target, args: ["status", "--porcelain=v1", "--untracked-files=all"], timeoutMs: 120_000 }),
  ]);
  const actualBranch = branchResult.ok ? branchResult.stdout.trim() : "";
  if (!branchResult.ok || actualBranch !== expectedBranch) {
    throw new Error(`WORKTREE_BRANCH_MISMATCH: expected ${expectedBranch}, got ${actualBranch || "(unreadable)"}`);
  }
  if (!statusResult.ok) {
    throw new Error(`WORKTREE_STATUS_FAILED: ${statusResult.stderr.trim()}`);
  }
  if (statusResult.stdout.trim().length > 0) {
    throw new Error(`WORKTREE_NOT_CLEAN: ${target} has uncommitted changes before seeding`);
  }
  const baseResult = await runGit({
    cwd: input.repoPath,
    args: ["rev-parse", "--verify", `${input.baseRef.trim()}^{commit}`],
  });
  if (!baseResult.ok) {
    throw new Error(`INVALID_BASE_REF: ${input.baseRef}`);
  }
  const baseSha = baseResult.stdout.trim();
  const headBefore = await requireGit({ cwd: target, args: ["rev-parse", "HEAD"] });
  if (headBefore.stdout.trim() !== baseSha) {
    await requireGit(
      { cwd: target, args: ["reset", "--hard", baseSha], timeoutMs: 120_000 },
      "git reset --hard",
    );
  }
  if (input.seedMode === "working_tree_snapshot") {
    const inspected = await inspectWorkspace({ repoPath: input.repoPath });
    await seedWorkingTreeSnapshot(
      inspected.repositoryRoot ?? input.repoPath,
      target,
      "native",
      path.basename(target),
    );
  }
  const head = await requireGit({ cwd: target, args: ["rev-parse", "HEAD"] });
  return { worktreePath: target, branch: expectedBranch, headSha: head.stdout.trim() };
}

/** Delete a worktree-dedicated branch, refusing protected or checked-out branches. */
export async function deleteWorktreeBranch(input: {
  readonly repoPath: string;
  readonly branch: string;
  readonly protectedBranch?: string | undefined;
}): Promise<{ deleted: boolean }> {
  const branch = input.branch.trim();
  if (branch.length === 0) return { deleted: false };
  if (input.protectedBranch && branch === input.protectedBranch.trim()) return { deleted: false };
  const registered = await listRegisteredWorktrees(input.repoPath);
  if (registered.some((entry) => entry.branch === branch)) return { deleted: false };
  if (!(await branchExists(input.repoPath, branch))) return { deleted: false };
  const deleted = await runGit({ cwd: input.repoPath, args: ["branch", "-D", branch] });
  return { deleted: deleted.ok };
}

/** Legacy `legacy_host` scanner: native BB worktrees live in `wh_worktree_meta` + BB environments. */
export async function listPluginWorktrees(
  input: { readonly repoPath: string; readonly runId?: string },
  options: { readonly hostDataDir: string },
): Promise<{ worktrees: RunWorktreeRecord[] }> {
  const roots = knownWorkspaceRoots(options.hostDataDir, "worktrees");
  const registered = await listRegisteredWorktrees(input.repoPath);
  const wantedRun = input.runId === undefined ? undefined : sanitizeSegment(input.runId);
  const worktrees: RunWorktreeRecord[] = [];
  for (const entry of registered) {
    if (entry.branch === null || !isManagedWorktreeBranch(entry.branch)) continue;
    if (!roots.some((root) => isInsideRoot(root, entry.path))) continue;
    const segments = entry.branch.split("/");
    const runId = segments[1];
    const itemKey = segments[2];
    if (runId === undefined || itemKey === undefined) continue;
    if (wantedRun !== undefined && runId !== wantedRun) continue;

    worktrees.push({
      path: entry.path,
      branch: entry.branch,
      state: "active",
      runId,
      itemKey,
      ...(entry.headSha === null ? {} : { headSha: entry.headSha }),
    });
  }
  return { worktrees };
}
