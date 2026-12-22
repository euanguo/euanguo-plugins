import type { Dirent, Stats } from "node:fs";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { BELAY_BRANDING, extractCanonicalTreeAnchor } from "../../belay-core/domain/index.ts";
import type {
  CleanupReviewSnapshotInput,
  CreateReviewSnapshotInput,
  PruneReviewSnapshotsInput,
  ReviewSnapshotResult,
} from "../../belay-core/ports/index.ts";
import { captureArtifactFingerprint } from "../git/fingerprint.ts";
import { readHeadSha, resolveMainRepositoryRoot } from "../git/inspect.ts";
import { assertValidGitRef, runGit } from "../git/run-git.ts";
import { isInsideRoot, writeFileAtomic } from "../support/fs-safe.ts";
import { hashCanonicalJson } from "../support/hash.ts";
import { normalizeRepoRelPath } from "../support/scope.ts";
import {
  assertContainedNonSymlinkPath,
  knownWorkspaceRoots,
  registerWorkspaceRoot,
  resolveWorkspaceRootForRepo,
  sanitizeSegment,
} from "./paths.ts";
import {
  applyReadonlyModes,
  assertNoSymlinkEscapes,
  computeSnapshotDigest,
  restoreWritableModes,
} from "./snapshot-fs.ts";

/**
 * Symlink-safe read-only blind-review snapshots:
 * - Preserves `100755` executable mode bits (converted to read-only `0o555`)
 * - Fails closed on any symlink escape (tracked or untracked, live or dangling)
 * - Strips/deletes `<snapshotPath>/.git` and fails closed if removal fails
 * - Prevents double-cascade deletion during cleanup and pruning
 */

const DEFAULT_MAX_UNTRACKED_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_UNTRACKED_TOTAL_BYTES = 32 * 1024 * 1024;

interface SnapshotSidecarMeta {
  readonly repoPath: string;
  readonly roundId: string;
  readonly sessionId?: string;
  readonly refName?: string;
  readonly createdAt: number;
}

function reviewRefName(sessionId: string, roundId: string): string {
  return assertValidGitRef(
    `${BELAY_BRANDING.refPrefix}/review/${sanitizeSegment(sessionId)}/${sanitizeSegment(roundId)}`,
  );
}

function sidecarPath(root: string, name: string): string {
  return path.join(root, `.meta-${name}.json`);
}

function defaultHostDataDir(commonGitDir: string): string {
  return path.join(commonGitDir, BELAY_BRANDING.id);
}

function tryLstat(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") return null;
    throw err;
  }
}

async function applyTrackedChanges(
  repoRoot: string,
  snapshotPath: string,
  roundId: string,
): Promise<void> {
  const stash = await runGit({
    cwd: repoRoot,
    subcommand: "stash",
    args: ["create", `belay review snapshot: ${roundId}`],
    timeoutMs: 120_000,
    allowNonZeroExit: true,
  });
  const stashSha = stash.exitCode === 0 ? stash.stdout.trim() : "";
  if (stashSha.length > 0) {
    const applied = await runGit({
      cwd: snapshotPath,
      subcommand: "stash",
      args: ["apply", "--index", stashSha],
      timeoutMs: 120_000,
      allowNonZeroExit: true,
    });
    if (applied.exitCode === 0) return;
    await runGit({ cwd: snapshotPath, subcommand: "reset", args: ["--hard", "HEAD"] });
  }
  const diff = await runGit({
    cwd: repoRoot,
    subcommand: "diff",
    args: ["--binary", "HEAD", "--"],
    timeoutMs: 120_000,
  });
  if (diff.stdout.trim().length === 0) return;
  const patchDir = mkdtempSync(path.join(os.tmpdir(), "belay-review-"));
  chmodSync(patchDir, 0o700);
  const patchPath = path.join(patchDir, "changes.patch");
  try {
    writeFileSync(patchPath, diff.stdout, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await runGit({
      cwd: snapshotPath,
      subcommand: "apply",
      args: ["--binary", patchPath],
      timeoutMs: 120_000,
    });
  } finally {
    rmSync(patchDir, { recursive: true, force: true });
  }
}

async function copyUntrackedStrict(
  repoRoot: string,
  snapshotPath: string,
  maxFileBytes: number,
  maxTotalBytes: number,
): Promise<number> {
  const listed = await runGit({
    cwd: repoRoot,
    subcommand: "ls-files",
    args: ["-z", "--others", "--exclude-standard"],
    timeoutMs: 60_000,
    allowNonZeroExit: true,
  });
  if (listed.exitCode !== 0) return 0;
  const repoReal = realpathSync(repoRoot);
  const snapReal = realpathSync(snapshotPath);
  let totalBytes = 0;
  let skipped = 0;

  for (const raw of listed.stdout.split("\0")) {
    if (raw.length === 0) continue;
    const rel = normalizeRepoRelPath(raw);
    if (rel.length === 0 || rel.startsWith("..") || rel === ".git" || rel.startsWith(".git/")) {
      continue;
    }
    const source = path.join(repoReal, rel);
    const destination = path.join(snapReal, rel);
    if (!isInsideRoot(snapReal, destination)) {
      throw new Error(`SNAPSHOT_SYMLINK_ESCAPE: destination escapes root for '${rel}'`);
    }
    let stats: Stats;
    try {
      stats = lstatSync(source);
    } catch {
      continue;
    }
    if (stats.isSymbolicLink()) {
      const linkValue = readlinkSync(source);
      const sourceLexTarget = path.resolve(path.dirname(source), linkValue);
      const destLexTarget = path.resolve(path.dirname(destination), linkValue);
      if (
        !isInsideRoot(repoReal, sourceLexTarget) ||
        !isInsideRoot(repoReal, source) ||
        !isInsideRoot(snapReal, destLexTarget)
      ) {
        throw new Error(`SNAPSHOT_SYMLINK_ESCAPE: untracked symlink '${rel}' escapes repository`);
      }
      mkdirSync(path.dirname(destination), { recursive: true });
      symlinkSync(linkValue, destination);
      continue;
    }
    if (!isInsideRoot(repoReal, source)) {
      throw new Error(`SNAPSHOT_SYMLINK_ESCAPE: untracked file '${rel}' resolves outside repo`);
    }
    if (!stats.isFile()) continue;
    if (stats.size > maxFileBytes || totalBytes + stats.size > maxTotalBytes) {
      skipped += 1;
      continue;
    }
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(source, destination);
    chmodSync(destination, stats.mode & 0o777);
    totalBytes += stats.size;
  }
  return skipped;
}

async function computeSnapshotTreeSha(snapshotPath: string, tempIndex: string): Promise<string> {
  try {
    await runGit({
      cwd: snapshotPath,
      subcommand: "add",
      args: ["-A"],
      gitIndexFile: tempIndex,
      timeoutMs: 120_000,
    });
    const res = await runGit({
      cwd: snapshotPath,
      subcommand: "write-tree",
      gitIndexFile: tempIndex,
    });
    return res.stdout.trim();
  } finally {
    rmSync(tempIndex, { force: true });
    rmSync(`${tempIndex}.lock`, { force: true });
  }
}

export async function createReviewSnapshot(
  input: CreateReviewSnapshotInput,
): Promise<ReviewSnapshotResult> {
  const main = await resolveMainRepositoryRoot(input.repoPath);
  const headSha = await readHeadSha(main.repoRoot);
  if (headSha === null) {
    throw new Error("REVIEW_SNAPSHOT_UNAVAILABLE: repository needs an initial commit");
  }
  const hostDataDir = input.hostDataDir ?? defaultHostDataDir(main.commonGitDir);
  const root = await resolveWorkspaceRootForRepo({
    repoPath: main.repoRoot,
    hostDataDir,
    kind: "review-snapshots",
  });
  registerWorkspaceRoot(hostDataDir, "review-snapshots", root);

  const safeRoundName = sanitizeSegment(input.roundId);
  const snapshotPath = path.join(root, safeRoundName);
  const existingSnapStat = tryLstat(snapshotPath);
  if (existingSnapStat !== null) {
    if (existingSnapStat.isSymbolicLink()) {
      throw new Error(`SNAPSHOT_SYMLINK_ESCAPE: refusing symlink at ${snapshotPath}`);
    }
    restoreWritableModes(snapshotPath);
    rmSync(snapshotPath, { recursive: true, force: true });
  }

  let refName: string | undefined;
  try {
    const anchorBefore = hashCanonicalJson(
      extractCanonicalTreeAnchor(
        await captureArtifactFingerprint(main.repoRoot, { includeIgnored: false }),
      ),
    );
    await runGit({
      cwd: main.repoRoot,
      subcommand: "worktree",
      args: ["add", "--detach", snapshotPath, "HEAD"],
      timeoutMs: 180_000,
    });
    await applyTrackedChanges(main.repoRoot, snapshotPath, input.roundId);
    const skippedUntrackedCount = await copyUntrackedStrict(
      main.repoRoot,
      snapshotPath,
      input.maxUntrackedFileBytes ?? DEFAULT_MAX_UNTRACKED_FILE_BYTES,
      input.maxUntrackedTotalBytes ?? DEFAULT_MAX_UNTRACKED_TOTAL_BYTES,
    );
    assertNoSymlinkEscapes(snapshotPath);
    const anchorAfter = hashCanonicalJson(
      extractCanonicalTreeAnchor(
        await captureArtifactFingerprint(main.repoRoot, { includeIgnored: false }),
      ),
    );
    if (anchorAfter !== anchorBefore) {
      throw new Error(
        `SNAPSHOT_TREE_DRIFTED: live tree changed during snapshot creation (expected ${anchorBefore}, got ${anchorAfter})`,
      );
    }

    const tempIndex = path.join(root, `.index-${safeRoundName}-${process.pid}-${Date.now()}`);
    const snapshotTreeSha = await computeSnapshotTreeSha(snapshotPath, tempIndex);
    if (input.sessionId !== undefined) {
      refName = reviewRefName(input.sessionId, input.roundId);
      await runGit({
        cwd: snapshotPath,
        subcommand: "update-ref",
        args: [refName, snapshotTreeSha],
      });
    }
    const snapshotDigest = computeSnapshotDigest(snapshotPath);

    // Strip `.git` completely so review seats cannot traverse back into the live repo.
    const dotGitPath = path.join(snapshotPath, ".git");
    if (tryLstat(dotGitPath) !== null) {
      rmSync(dotGitPath, { recursive: true, force: false });
    }
    if (tryLstat(dotGitPath) !== null) {
      throw new Error(`SNAPSHOT_GIT_STRIP_FAILED: .git still exists at ${dotGitPath}`);
    }
    await runGit({ cwd: main.repoRoot, subcommand: "worktree", args: ["prune"] });

    const sidecar: SnapshotSidecarMeta = {
      repoPath: main.repoRoot,
      roundId: input.roundId,
      createdAt: Date.now(),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(refName !== undefined ? { refName } : {}),
    };
    writeFileAtomic(sidecarPath(root, safeRoundName), `${JSON.stringify(sidecar)}\n`, {
      mode: 0o600,
    });

    applyReadonlyModes(snapshotPath);
    return {
      snapshotPath,
      headSha,
      snapshotTreeSha,
      snapshotDigest,
      snapshotTreeContentDigest: anchorAfter,
      skippedUntrackedCount,
    };
  } catch (err) {
    restoreWritableModes(snapshotPath);
    await runGit({
      cwd: main.repoRoot,
      subcommand: "worktree",
      args: ["remove", "--force", snapshotPath],
      allowNonZeroExit: true,
    });
    rmSync(snapshotPath, { recursive: true, force: true });
    await runGit({
      cwd: main.repoRoot,
      subcommand: "worktree",
      args: ["prune"],
      allowNonZeroExit: true,
    });
    if (refName !== undefined) {
      await runGit({
        cwd: main.repoRoot,
        subcommand: "update-ref",
        args: ["-d", refName],
        allowNonZeroExit: true,
      });
    }
    throw err;
  }
}

export async function cleanupReviewSnapshot(
  input: CleanupReviewSnapshotInput,
): Promise<{ readonly cleaned: boolean }> {
  const main = await resolveMainRepositoryRoot(input.repoPath);
  const hostDataDir = input.hostDataDir ?? defaultHostDataDir(main.commonGitDir);
  const { resolved, matchedRoot } = assertContainedNonSymlinkPath({
    hostDataDir,
    kind: "review-snapshots",
    candidate: input.snapshotPath,
    directChildOnly: true,
    errorPrefix: "SNAPSHOT",
  });

  if (existsSync(resolved)) {
    restoreWritableModes(resolved);
    await runGit({
      cwd: main.repoRoot,
      subcommand: "worktree",
      args: ["remove", "--force", resolved],
      timeoutMs: 180_000,
      allowNonZeroExit: true,
    });
    rmSync(resolved, { recursive: true, force: true });
  }
  await runGit({
    cwd: main.repoRoot,
    subcommand: "worktree",
    args: ["prune"],
    allowNonZeroExit: true,
  });

  const metaFile = sidecarPath(matchedRoot, path.basename(resolved));
  let sidecarRef: string | undefined;
  try {
    const parsed = JSON.parse(readFileSync(metaFile, "utf8")) as SnapshotSidecarMeta;
    sidecarRef = parsed.refName;
  } catch {
    sidecarRef = undefined;
  }
  rmSync(metaFile, { force: true });

  if (input.deleteRef === true) {
    const refToDelete =
      sidecarRef ??
      (input.sessionId !== undefined && input.roundId !== undefined
        ? reviewRefName(input.sessionId, input.roundId)
        : undefined);
    if (refToDelete !== undefined) {
      await runGit({
        cwd: main.repoRoot,
        subcommand: "update-ref",
        args: ["-d", assertValidGitRef(refToDelete)],
        allowNonZeroExit: true,
      });
    }
  }
  return { cleaned: !existsSync(resolved) };
}

export async function pruneReviewSnapshots(
  input: PruneReviewSnapshotsInput,
): Promise<{ readonly prunedCount: number }> {
  if (input.hostDataDir === undefined) {
    return { prunedCount: 0 };
  }
  const roots = knownWorkspaceRoots(input.hostDataDir, "review-snapshots");
  const activeNames = new Set<string>();
  for (const roundId of input.activeRoundIds) {
    activeNames.add(roundId);
    activeNames.add(sanitizeSegment(roundId));
  }
  const now = Date.now();
  let prunedCount = 0;

  for (const root of roots) {
    if (!existsSync(root)) continue;
    let entries: Dirent[];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".index-")) {
        const idxPath = path.join(root, entry.name);
        const idxStat = tryLstat(idxPath);
        if (
          idxStat !== null &&
          !idxStat.isSymbolicLink() &&
          now - idxStat.mtimeMs >= input.maxAgeMs
        ) {
          rmSync(idxPath, { force: true });
        }
        continue;
      }
      if (entry.name.startsWith(".") || !entry.isDirectory() || activeNames.has(entry.name)) {
        continue;
      }
      const abs = path.join(root, entry.name);
      try {
        const stats = lstatSync(abs);
        if (stats.isSymbolicLink() || !stats.isDirectory()) continue;
        if (now - statSync(abs).mtimeMs < input.maxAgeMs) continue;
      } catch {
        continue;
      }
      const metaFile = sidecarPath(root, entry.name);
      let sidecar: SnapshotSidecarMeta | null = null;
      try {
        sidecar = JSON.parse(readFileSync(metaFile, "utf8")) as SnapshotSidecarMeta;
      } catch {
        sidecar = null;
      }
      restoreWritableModes(abs);
      rmSync(abs, { recursive: true, force: true });
      rmSync(metaFile, { force: true });
      if (sidecar !== null && existsSync(sidecar.repoPath)) {
        await runGit({
          cwd: sidecar.repoPath,
          subcommand: "worktree",
          args: ["prune"],
          allowNonZeroExit: true,
        });
        if (sidecar.refName !== undefined) {
          await runGit({
            cwd: sidecar.repoPath,
            subcommand: "update-ref",
            args: ["-d", assertValidGitRef(sidecar.refName)],
            allowNonZeroExit: true,
          });
        }
      }
      prunedCount += 1;
    }
  }
  return { prunedCount };
}
