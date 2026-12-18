import type { RunId } from "../../lib/ids.ts";
import { globMatches, isSafeRepoScopePattern } from "../../lib/scope-glob.ts";
import { writeRepoState } from "../support/repo-state.ts";
import { inspectWorkspace } from "./inspect.ts";
import { requireGit, runGit } from "./run-git.ts";

/**
 * Local-only commit physics: checkpoints, rollback, and the mutation-gate
 * commit path.
 *
 * Three rules hold for every commit here: hooks never run (`--no-verify` plus
 * an empty `core.hooksPath`), signing never blocks (`--no-gpg-sign` plus an
 * identity fallback when the checkout has none), and nothing is ever pushed.
 * A no-op commit is refused instead of fabricating an empty success.
 */

export interface CheckpointOptions {
  /** When provided, the checkpoint anchor is recorded for `readDiff`. */
  readonly hostDataDir?: string;
}

/**
 * Deterministic identity for checkouts that never configured `user.name` or
 * `user.email`; a missing identity would otherwise fail the gate after work.
 */
export async function commitIdentityArgs(cwd: string): Promise<string[]> {
  const [nameResult, emailResult] = await Promise.all([
    runGit({ cwd, args: ["config", "user.name"] }),
    runGit({ cwd, args: ["config", "user.email"] }),
  ]);
  const args: string[] = [];
  if (!nameResult.ok || nameResult.stdout.trim().length === 0) {
    args.push("-c", "user.name=Workflow Harness");
  }
  if (!emailResult.ok || emailResult.stdout.trim().length === 0) {
    args.push("-c", "user.email=workflow-harness@example.invalid");
  }
  return args;
}

async function stageThenCommit(options: {
  readonly cwd: string;
  readonly message: string;
  readonly allowPaths?: readonly string[] | undefined;
}): Promise<string> {
  if (options.allowPaths !== undefined && options.allowPaths.length === 0) {
    throw new Error(
      "EMPTY_ALLOW_PATHS: an explicit empty allowPaths is refused; omit it for an unscoped commit",
    );
  }
  const requestedPaths = (options.allowPaths ?? [])
    .map((candidate) => candidate.trim())
    .filter((candidate) => candidate.length > 0);
  for (const candidate of requestedPaths) {
    if (candidate.startsWith(":") || !isSafeRepoScopePattern(candidate)) {
      throw new Error(
        `INVALID_ALLOW_PATH: ${JSON.stringify(candidate)} is not a repository-relative path or glob`,
      );
    }
  }

  let addPaths = requestedPaths;
  if (requestedPaths.length > 0) {
    const [tracked, untracked] = await Promise.all([
      runGit({ cwd: options.cwd, args: ["diff", "--name-only", "-z", "--no-renames", "HEAD"], timeoutMs: 60_000 }),
      runGit({ cwd: options.cwd, args: ["ls-files", "-z", "--others", "--exclude-standard"], timeoutMs: 60_000 }),
    ]);
    const changedPaths = [tracked, untracked]
      .flatMap((result) => (result.ok ? result.stdout.split("\u0000") : []))
      .filter((entry) => entry.length > 0);
    addPaths = requestedPaths.filter((pattern) =>
      changedPaths.some((file) => globMatches(pattern, file)));
    if (addPaths.length === 0) {
      throw new Error(
        "NOTHING_TO_COMMIT: no changed file matches the declared allowPaths",
      );
    }
  }
  const addArgs =
    addPaths.length === 0
      ? ["add", "-A"]
      : ["add", "-A", "--", ...addPaths];
  await requireGit({ cwd: options.cwd, args: addArgs, timeoutMs: 120_000 }, "git add");

  const stagedResult = await requireGit(
    {
      cwd: options.cwd,
      args: ["diff", "--cached", "--name-only", "-z", "--no-renames"],
    },
    "git diff --cached",
  );
  const staged = stagedResult.stdout
    .split("\u0000")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (staged.length === 0) {
    throw new Error(
      "NOTHING_TO_COMMIT: no staged change is available for a local commit",
    );
  }

  if (requestedPaths.length > 0) {
    const outOfScope = staged.filter(
      (file) => !requestedPaths.some((pattern) => globMatches(pattern, file)),
    );
    if (outOfScope.length > 0) {
      throw new Error(
        `PATH_OUT_OF_SCOPE: ${outOfScope.slice(0, 20).join(", ")}`,
      );
    }
  }

  const identity = await commitIdentityArgs(options.cwd);
  await requireGit(
    {
      cwd: options.cwd,
      args: [
        ...identity,
        "commit",
        "--no-verify",
        "--no-gpg-sign",
        "-m",
        options.message,
      ],
      timeoutMs: 120_000,
    },
    "git commit",
  );

  const head = await requireGit({ cwd: options.cwd, args: ["rev-parse", "HEAD"] });
  return head.stdout.trim();
}

/**
 * Snapshot the dirty tracked tree as a commit object without touching the
 * working tree, the index, or the stash stack. `rollbackCheckpoint` resets the
 * branch to that object, which restores the snapshotted tracked content.
 * Untracked content is covered by `captureScopedFileHashes` /
 * `restoreScopedFiles`, not by this commit.
 */
export async function createCheckpoint(
  input: { readonly repoPath: string; readonly runId: RunId; readonly label: string },
  options: CheckpointOptions = {},
): Promise<{ sha: string }> {
  const inspected = await inspectWorkspace({ repoPath: input.repoPath });
  if (!inspected.isGitRepo) {
    throw new Error("NOT_GIT_REPOSITORY: checkpoints need a git checkout");
  }
  if (inspected.headSha === null) {
    throw new Error(
      "NO_HEAD_COMMIT: create an initial commit before checkpointing",
    );
  }

  const identity = await commitIdentityArgs(input.repoPath);
  const stash = await runGit({
    cwd: input.repoPath,
    args: [
      ...identity,
      "stash",
      "create",
      `workflow-harness checkpoint: ${input.label}`,
    ],
    timeoutMs: 120_000,
  });
  const sha =
    stash.ok && stash.stdout.trim().length > 0
      ? stash.stdout.trim()
      : inspected.headSha;

  // A ref keeps the dangling snapshot object alive across `git gc`.
  await runGit({
    cwd: input.repoPath,
    args: ["update-ref", "refs/workflow-harness/checkpoint", sha],
  });
  if (options.hostDataDir !== undefined) {
    writeRepoState(options.hostDataDir, input.repoPath, { checkpointSha: sha });
  }
  return { sha };
}

export async function rollbackCheckpoint(input: {
  readonly repoPath: string;
  readonly sha: string;
}): Promise<{ headSha: string }> {
  const typeResult = await runGit({
    cwd: input.repoPath,
    args: ["cat-file", "-t", input.sha],
  });
  if (!typeResult.ok || typeResult.stdout.trim() !== "commit") {
    throw new Error(`INVALID_CHECKPOINT: ${input.sha} is not a commit object`);
  }

  await requireGit(
    {
      cwd: input.repoPath,
      args: ["reset", "--hard", input.sha],
      timeoutMs: 120_000,
    },
    "git reset --hard",
  );
  const head = await requireGit({
    cwd: input.repoPath,
    args: ["rev-parse", "HEAD"],
  });
  return { headSha: head.stdout.trim() };
}

export async function localCommitOnly(input: {
  readonly repoPath: string;
  readonly runId: RunId;
  readonly message: string;
  readonly allowPaths?: readonly string[] | undefined;
  readonly expectedHeadSha?: string;
}): Promise<{ sha: string }> {
  const inspected = await inspectWorkspace({ repoPath: input.repoPath });
  if (!inspected.isGitRepo) {
    throw new Error("NOT_GIT_REPOSITORY: local commits need a git checkout");
  }
  if (
    input.expectedHeadSha !== undefined &&
    inspected.headSha !== input.expectedHeadSha
  ) {
    throw new Error(
      `STALE_HEAD: expected ${input.expectedHeadSha}, found ${inspected.headSha ?? "unborn"}`,
    );
  }

  const sha = await stageThenCommit({
    cwd: input.repoPath,
    message: `${input.message.trim()}\n\nWorkflow-Harness-Run: ${input.runId}`,
    ...(input.allowPaths === undefined ? {} : { allowPaths: input.allowPaths }),
  });
  return { sha };
}

export { stageThenCommit as commitAllLocal };
