import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BELAY_BRANDING, type CheckpointRecord } from "../../belay-core/domain/index.ts";
import type {
  LocalCommitInput,
  LocalCommitResult,
  PrepareCheckpointInput,
  RollbackToShaInput,
} from "../../belay-core/ports/index.ts";
import { assertRepoStateClean, writeRepoAnchors } from "../support/repo-state.ts";
import { matchesAnyGlob, normalizeRepoRelPath } from "../support/scope.ts";
import { readHeadSha, readTreeSha, resolveMainRepositoryRoot } from "./inspect.ts";
import { assertValidGitRef, runGit } from "./run-git.ts";

/**
 * Local-only commit, checkpoint, and rollback physics.
 *
 * Guarantees: hooks never execute (`core.hooksPath=<empty>` + `--no-verify`),
 * signing never blocks (`--no-gpg-sign`), nothing is ever pushed, and scoped
 * `localCommit({ paths })` uses a temporary `GIT_INDEX_FILE` so unrelated
 * staged changes in the real index are never clobbered.
 */

function sanitizeRefLabel(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : "checkpoint";
}

function validateScopedPatterns(paths: readonly string[]): string[] {
  if (paths.length === 0) {
    throw new Error(
      "EMPTY_PATHS: explicit empty paths[] is refused; omit paths for an unscoped commit",
    );
  }
  const normalized: string[] = [];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.startsWith(":") || path.isAbsolute(trimmed)) {
      throw new Error(`INVALID_COMMIT_PATH: ${JSON.stringify(raw)}`);
    }
    const norm = normalizeRepoRelPath(trimmed);
    if (norm.length === 0 || norm.startsWith("..")) {
      throw new Error(`INVALID_COMMIT_PATH: ${JSON.stringify(raw)}`);
    }
    normalized.push(norm);
  }
  return normalized;
}

function splitNullEntries(raw: string): string[] {
  return raw
    .split("\0")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Creates a local ref under `${BELAY_BRANDING.refPrefix}/checkpoints/...`
 * capturing the current working tree state without mutating the working tree,
 * real index, stash stack, or pushing.
 */
export async function prepareCheckpoint(input: PrepareCheckpointInput): Promise<CheckpointRecord> {
  const main = await resolveMainRepositoryRoot(input.repoPath);
  const headSha = await readHeadSha(main.repoRoot);
  if (headSha === null) {
    throw new Error("NO_HEAD_COMMIT: create an initial commit before checkpointing");
  }

  const label = input.label?.trim() || "manual";
  const createdAt = Date.now();
  const checkpointId = `chk_${createdAt.toString(36)}_${sanitizeRefLabel(label).slice(0, 24)}`;
  const refName = assertValidGitRef(`${BELAY_BRANDING.refPrefix}/checkpoints/${checkpointId}`);

  // Build a clean single-parent tree commit (tracked + untracked) using a temp
  // index so HEAD, the real index, and the stash stack are never mutated.
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "belay-chk-"));
  chmodSync(tempDir, 0o700);
  const tempIndex = path.join(tempDir, "index");
  let sha = headSha;
  try {
    await runGit({
      cwd: main.repoRoot,
      subcommand: "reset",
      args: ["--mixed", headSha],
      gitIndexFile: tempIndex,
      timeoutMs: 60_000,
    });
    await runGit({
      cwd: main.repoRoot,
      subcommand: "add",
      args: ["-A"],
      gitIndexFile: tempIndex,
      timeoutMs: 120_000,
    });
    const treeRes = await runGit({
      cwd: main.repoRoot,
      subcommand: "write-tree",
      gitIndexFile: tempIndex,
      timeoutMs: 60_000,
    });
    const treeSha = treeRes.stdout.trim();
    const headTreeSha = await readTreeSha(main.repoRoot);
    if (treeSha.length > 0 && treeSha !== headTreeSha) {
      const commitRes = await runGit({
        cwd: main.repoRoot,
        subcommand: "commit-tree",
        args: [treeSha, "-p", headSha, "-m", `belay checkpoint: ${label}`],
        timeoutMs: 60_000,
      });
      sha = commitRes.stdout.trim();
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  await runGit({
    cwd: main.repoRoot,
    subcommand: "update-ref",
    args: [refName, sha],
  });

  const dataDir = input.hostDataDir ?? main.belayDataDir;
  writeRepoAnchors(dataDir, main.repoRoot, { checkpointSha: sha });

  return { checkpointId, refName, sha, label, createdAt };
}

/** Hard-resets HEAD to a verified normal checkpoint or ancestor commit (never raw stash merges). */
export async function rollbackToSha(
  input: RollbackToShaInput,
): Promise<{ readonly headSha: string }> {
  const main = await resolveMainRepositoryRoot(input.repoPath);
  await assertRepoStateClean(main.repoRoot);
  const safeSha = assertValidGitRef(input.targetSha);
  const typeRes = await runGit({
    cwd: main.repoRoot,
    subcommand: "cat-file",
    args: ["-t", safeSha],
    allowNonZeroExit: true,
  });
  if (typeRes.exitCode !== 0 || typeRes.stdout.trim() !== "commit") {
    throw new Error(`INVALID_CHECKPOINT: ${input.targetSha} is not a commit object`);
  }
  const canonicalRes = await runGit({
    cwd: main.repoRoot,
    subcommand: "rev-parse",
    args: ["--verify", `${safeSha}^{commit}`],
  });
  const canonicalSha = canonicalRes.stdout.trim().toLowerCase();

  const metaRes = await runGit({
    cwd: main.repoRoot,
    subcommand: "show",
    args: ["--no-patch", "--format=%P%n%s", canonicalSha],
  });
  const [parentsLine = "", subjectLine = ""] = metaRes.stdout.split(/\r?\n/u);
  const parents = parentsLine.trim().split(/\s+/u).filter(Boolean);
  if (parents.length >= 2 && /^(?:WIP on |On |index on )/u.test(subjectLine.trim())) {
    throw new Error(
      `INVALID_CHECKPOINT: refusing rollback onto multi-parent stash commit ${canonicalSha}`,
    );
  }

  const ancestorRes = await runGit({
    cwd: main.repoRoot,
    subcommand: "merge-base",
    args: ["--is-ancestor", canonicalSha, "HEAD"],
    allowNonZeroExit: true,
  });
  const isAncestor = ancestorRes.exitCode === 0;
  let isAnchored = false;
  if (!isAncestor) {
    const refsRes = await runGit({
      cwd: main.repoRoot,
      subcommand: "for-each-ref",
      args: ["--format=%(objectname)", `${BELAY_BRANDING.refPrefix}/checkpoints`],
      allowNonZeroExit: true,
    });
    if (refsRes.exitCode === 0) {
      isAnchored = refsRes.stdout
        .split(/\r?\n/u)
        .map((line) => line.trim().toLowerCase())
        .includes(canonicalSha);
    }
  }
  if (!isAncestor && !isAnchored) {
    throw new Error(
      `INVALID_CHECKPOINT: ${canonicalSha} is neither an ancestor of HEAD nor anchored under ${BELAY_BRANDING.refPrefix}/checkpoints/`,
    );
  }

  // Preserve uncommitted/untracked edits with a safety checkpoint before hard reset.
  const dirtyStatus = await runGit({
    cwd: main.repoRoot,
    subcommand: "status",
    args: ["--porcelain=v1", "--untracked-files=all"],
    timeoutMs: 120_000,
  });
  if (dirtyStatus.stdout.trim().length > 0) {
    await prepareCheckpoint({ repoPath: main.repoRoot, label: "pre-rollback-safety" });
  }

  await runGit({
    cwd: main.repoRoot,
    subcommand: "reset",
    args: ["--hard", canonicalSha],
    timeoutMs: 120_000,
  });
  const headSha = await readHeadSha(main.repoRoot);
  if (headSha === null) {
    throw new Error("ROLLBACK_FAILED: HEAD unreadable after reset");
  }
  return { headSha };
}

async function listCandidateChangedPaths(
  repoRoot: string,
  headSha: string | null,
): Promise<string[]> {
  const changed = new Set<string>();
  if (headSha !== null) {
    const tracked = await runGit({
      cwd: repoRoot,
      subcommand: "diff",
      args: ["--name-only", "-z", "--no-renames", "HEAD", "--"],
      timeoutMs: 60_000,
    });
    for (const file of splitNullEntries(tracked.stdout)) {
      changed.add(normalizeRepoRelPath(file));
    }
  } else {
    const [cached, worktree] = await Promise.all([
      runGit({
        cwd: repoRoot,
        subcommand: "diff",
        args: ["--cached", "--name-only", "-z", "--no-renames", "--"],
        timeoutMs: 60_000,
      }),
      runGit({
        cwd: repoRoot,
        subcommand: "diff",
        args: ["--name-only", "-z", "--no-renames", "--"],
        timeoutMs: 60_000,
      }),
    ]);
    for (const file of [...splitNullEntries(cached.stdout), ...splitNullEntries(worktree.stdout)]) {
      changed.add(normalizeRepoRelPath(file));
    }
  }
  const untracked = await runGit({
    cwd: repoRoot,
    subcommand: "ls-files",
    args: ["-z", "--others", "--exclude-standard"],
    timeoutMs: 60_000,
    allowNonZeroExit: true,
  });
  if (untracked.exitCode === 0) {
    for (const file of splitNullEntries(untracked.stdout)) {
      changed.add(normalizeRepoRelPath(file));
    }
  }
  return [...changed].filter((p) => p.length > 0).sort();
}

/**
 * Commits locally with `expectedHeadSha` optimistic locking and optional scoped
 * `paths[]` slicing via a temporary `GIT_INDEX_FILE` so unrelated staged changes
 * in the real index are left untouched.
 */
export async function localCommit(input: LocalCommitInput): Promise<LocalCommitResult> {
  const message = input.message.trim();
  if (message.length === 0) {
    throw new Error("EMPTY_COMMIT_MESSAGE: commit message must be non-empty");
  }
  const main = await resolveMainRepositoryRoot(input.repoPath);
  await assertRepoStateClean(main.repoRoot);

  const parentSha = await readHeadSha(main.repoRoot);
  if (input.expectedHeadSha !== undefined) {
    const expected = input.expectedHeadSha.trim().toLowerCase();
    const actual = parentSha?.toLowerCase() ?? null;
    if (expected !== actual) {
      throw new Error(
        `STALE_HEAD: expected ${input.expectedHeadSha}, found ${parentSha ?? "unborn"}`,
      );
    }
  }

  if (input.paths === undefined) {
    await runGit({ cwd: main.repoRoot, subcommand: "add", args: ["-A"], timeoutMs: 120_000 });
    const stagedRes = await runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: ["--cached", "--name-only", "-z", "--no-renames", "--"],
    });
    const staged = splitNullEntries(stagedRes.stdout).map((p) => normalizeRepoRelPath(p));
    if (staged.length === 0) {
      throw new Error("NOTHING_TO_COMMIT: no staged changes available for local commit");
    }
    const preCommitHead = await readHeadSha(main.repoRoot);
    if (preCommitHead !== parentSha) {
      throw new Error(
        `STALE_HEAD: expected ${parentSha ?? "unborn"}, found ${preCommitHead ?? "unborn"}`,
      );
    }
    await runGit({
      cwd: main.repoRoot,
      subcommand: "commit",
      args: ["-m", message],
      timeoutMs: 120_000,
    });
    const sha = await readHeadSha(main.repoRoot);
    if (sha === null) {
      throw new Error("COMMIT_FAILED: HEAD unreadable after commit");
    }
    return { sha, parentSha, paths: staged.sort() };
  }

  const patterns = validateScopedPatterns(input.paths);
  const candidates = await listCandidateChangedPaths(main.repoRoot, parentSha);
  const candidateSet = new Set(candidates);
  const matchesPattern = (file: string, pattern: string): boolean =>
    candidateSet.has(pattern) ? file === pattern : matchesAnyGlob(file, [pattern]);
  const matchedFiles = candidates.filter((file) =>
    patterns.some((pattern) => matchesPattern(file, pattern)),
  );
  if (matchedFiles.length === 0) {
    throw new Error("NOTHING_TO_COMMIT: no changed file matches the requested paths");
  }
  const literalMatched = matchedFiles.map((file) => `:(literal)${file}`);

  const tempDir = mkdtempSync(path.join(os.tmpdir(), "belay-idx-"));
  chmodSync(tempDir, 0o700);
  const tempIndex = path.join(tempDir, "index");
  try {
    if (parentSha !== null) {
      await runGit({
        cwd: main.repoRoot,
        subcommand: "reset",
        args: ["--mixed", parentSha],
        gitIndexFile: tempIndex,
        timeoutMs: 60_000,
      });
    }
    await runGit({
      cwd: main.repoRoot,
      subcommand: "add",
      args: ["-A", "--", ...literalMatched],
      gitIndexFile: tempIndex,
      timeoutMs: 120_000,
    });
    const stagedRes = await runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: ["--cached", "--name-only", "-z", "--no-renames", "--"],
      gitIndexFile: tempIndex,
    });
    const staged = splitNullEntries(stagedRes.stdout).map((p) => normalizeRepoRelPath(p));
    if (staged.length === 0) {
      throw new Error("NOTHING_TO_COMMIT: no staged changes match the requested paths");
    }
    const outOfScope = staged.filter(
      (file) => !patterns.some((pattern) => matchesPattern(file, pattern)),
    );
    if (outOfScope.length > 0) {
      throw new Error(`PATH_OUT_OF_SCOPE: ${outOfScope.slice(0, 16).join(", ")}`);
    }
    const preCommitHead = await readHeadSha(main.repoRoot);
    if (preCommitHead !== parentSha) {
      throw new Error(
        `STALE_HEAD: expected ${parentSha ?? "unborn"}, found ${preCommitHead ?? "unborn"}`,
      );
    }
    await runGit({
      cwd: main.repoRoot,
      subcommand: "commit",
      args: ["-m", message],
      gitIndexFile: tempIndex,
      timeoutMs: 120_000,
    });
    const sha = await readHeadSha(main.repoRoot);
    if (sha === null) {
      throw new Error("COMMIT_FAILED: HEAD unreadable after commit");
    }
    // Sync only the committed paths into the real index so unrelated staged
    // files stay staged while newly committed/deleted files do not appear as
    // phantom staged reversals against the new HEAD.
    await runGit({
      cwd: main.repoRoot,
      subcommand: "reset",
      args: ["--", ...staged.map((file) => `:(literal)${file}`)],
      timeoutMs: 60_000,
    });
    return { sha, parentSha, paths: staged.sort() };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
