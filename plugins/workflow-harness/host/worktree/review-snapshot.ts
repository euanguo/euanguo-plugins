import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync,
  realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import type { Dirent, Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import { commitIdentityArgs } from "../git/commit-checkpoint.ts";
import { captureScopedFileHashes } from "../git/fingerprint.ts";
import { inspectWorkspace } from "../git/inspect.ts";
import { requireGit, runGit } from "../git/run-git.ts";
import { isInsideRoot, resolveRealPathWithAncestor, safeRelativePath } from "../support/fs-safe.ts";
import { knownWorkspaceRoots, registerWorkspaceRoot, resolveWorkspaceRootForRepo, sanitizeSegment, type WorkspaceRootPreference } from "./paths.ts";

/** Hard read-only blind-review snapshots: detached worktree + seeded tracked/untracked
 * content, pinned content-tree ref, and symlink-safe mode-preserving read-only hints. */
const DEFAULT_MAX_UNTRACKED_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_UNTRACKED_TOTAL_BYTES = 32 * 1024 * 1024;
const reviewRefName = (sessionId: string, roundId: string): string =>
  `refs/wh-review/${sanitizeSegment(sessionId)}/${sanitizeSegment(roundId)}`;

function walkFiles(rootPath: string, onFile: (absolute: string, stats: Stats) => void): void {
  let entries: Dirent[];
  try { entries = readdirSync(rootPath, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name === ".git") continue;
    const absolute = path.join(rootPath, entry.name);
    let stats: Stats;
    try { stats = lstatSync(absolute); } catch { continue; }
    if (stats.isSymbolicLink()) continue;
    if (stats.isDirectory()) walkFiles(absolute, onFile);
    else if (stats.isFile()) onFile(absolute, stats);
  }
}
function setReadonlyHint(snapshotPath: string): void {
  walkFiles(snapshotPath, (absolute, stats) => {
    try { chmodSync(absolute, (stats.mode & 0o555) | 0o400); } catch { /* best effort */ }
  });
}
function restoreWritableModes(snapshotPath: string): void {
  walkFiles(snapshotPath, (absolute, stats) => {
    try { chmodSync(absolute, (stats.mode & 0o777) | 0o600); } catch { /* best effort */ }
  });
}

async function applyTrackedChanges(repoPath: string, snapshotPath: string, roundId: string): Promise<void> {
  const identity = await commitIdentityArgs(repoPath);
  const stash = await runGit({ cwd: repoPath, args: [...identity, "stash", "create", `workflow-harness review snapshot: ${roundId}`], timeoutMs: 120_000 });
  const stashSha = stash.ok ? stash.stdout.trim() : "";
  if (stashSha.length > 0) {
    const applied = await runGit({ cwd: snapshotPath, args: ["stash", "apply", "--index", stashSha], timeoutMs: 120_000 });
    if (applied.ok) return;
    await runGit({ cwd: snapshotPath, args: ["reset", "--hard", "HEAD"] });
  }
  const diff = await runGit({ cwd: repoPath, args: ["diff", "--binary", "HEAD"], timeoutMs: 120_000 });
  if (!diff.ok) throw new Error(`SNAPSHOT_DIFF_FAILED: ${diff.stderr.trim() || diff.stdout.trim()}`);
  if (diff.stdout.trim().length === 0) return;
  const patchPath = path.join(os.tmpdir(), `wh-review-patch-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}.patch`);
  writeFileSync(patchPath, diff.stdout, "utf8");
  try {
    const result = await runGit({ cwd: snapshotPath, args: ["apply", "--binary", patchPath], timeoutMs: 120_000 });
    if (!result.ok) throw new Error(`SNAPSHOT_APPLY_FAILED: ${result.stderr.trim() || result.stdout.trim()}`);
  } finally { rmSync(patchPath, { force: true }); }
}

async function copyUntrackedBounded(repoRoot: string, snapshotPath: string, maxFileBytes: number, maxTotalBytes: number): Promise<number> {
  const listed = await runGit({ cwd: repoRoot, args: ["ls-files", "-z", "--others", "--exclude-standard"], timeoutMs: 60_000 });
  if (!listed.ok) return 0;
  const repoReal = resolveRealPathWithAncestor(repoRoot);
  let totalBytes = 0;
  let skipped = 0;
  for (const raw of listed.stdout.split("\u0000")) {
    const relative = safeRelativePath(raw);
    if (relative === null) continue;
    const source = path.join(repoRoot, relative);
    const destination = path.join(snapshotPath, relative);
    if (!isInsideRoot(snapshotPath, destination)) { skipped += 1; continue; }
    let stats: Stats;
    try { stats = lstatSync(source); } catch { continue; }
    if (stats.isSymbolicLink()) {
      try {
        if (!isInsideRoot(repoReal, realpathSync(source))) { skipped += 1; continue; }
        const linkValue = readlinkSync(source);
        if (!isInsideRoot(snapshotPath, path.resolve(path.dirname(destination), linkValue))) { skipped += 1; continue; }
        mkdirSync(path.dirname(destination), { recursive: true });
        symlinkSync(linkValue, destination);
      } catch { skipped += 1; }
      continue;
    }
    if (!stats.isFile()) continue;
    if (stats.size > maxFileBytes || totalBytes + stats.size > maxTotalBytes) { skipped += 1; continue; }
    try {
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(source, destination);
      chmodSync(destination, stats.mode & 0o777);
      totalBytes += stats.size;
    } catch { skipped += 1; }
  }
  return skipped;
}

async function writeTreeSha(snapshotPath: string, tempIndex: string): Promise<string> {
  const env = { GIT_INDEX_FILE: tempIndex };
  try {
    await requireGit({ cwd: snapshotPath, args: ["add", "-A"], env, timeoutMs: 120_000 }, "git add -A");
    return (await requireGit({ cwd: snapshotPath, args: ["write-tree"], env }, "git write-tree")).stdout.trim();
  } finally {
    rmSync(tempIndex, { force: true });
    rmSync(`${tempIndex}.lock`, { force: true });
  }
}

export interface ReviewSnapshotResult {
  readonly snapshotPath: string;
  readonly headSha: string;
  readonly snapshotTreeSha: string;
  readonly snapshotDigest: string;
  readonly skippedUntrackedCount: number;
}

export async function createReviewSnapshot(
  input: {
    readonly repoPath: string; readonly roundId: string; readonly sessionId?: string | undefined;
    readonly maxUntrackedFileBytes?: number | undefined; readonly maxUntrackedTotalBytes?: number | undefined;
    readonly workspaceRoot?: WorkspaceRootPreference | undefined;
  },
  options: { readonly hostDataDir: string },
): Promise<ReviewSnapshotResult> {
  const inspected = await inspectWorkspace({ repoPath: input.repoPath });
  if (!inspected.isGitRepo || inspected.headSha === null) {
    throw new Error("REVIEW_SNAPSHOT_UNAVAILABLE: repository needs a git checkout with an initial commit");
  }
  const repoRoot = inspected.repositoryRoot ?? input.repoPath;
  const root = resolveWorkspaceRootForRepo({
    hostDataDir: options.hostDataDir, kind: "review-snapshots", repoRoot,
    commonDir: inspected.commonDir, preference: input.workspaceRoot,
  });
  mkdirSync(root, { recursive: true, mode: 0o700 });
  registerWorkspaceRoot(options.hostDataDir, "review-snapshots", root);
  const snapshotPath = path.join(root, sanitizeSegment(input.roundId));
  if (existsSync(snapshotPath)) {
    restoreWritableModes(snapshotPath);
    rmSync(snapshotPath, { recursive: true, force: true });
  }
  try {
    await requireGit({ cwd: repoRoot, args: ["worktree", "add", "--detach", snapshotPath, "HEAD"], timeoutMs: 180_000 }, "git worktree add");
    await applyTrackedChanges(repoRoot, snapshotPath, input.roundId);
    const skippedUntrackedCount = await copyUntrackedBounded(
      repoRoot, snapshotPath,
      input.maxUntrackedFileBytes ?? DEFAULT_MAX_UNTRACKED_FILE_BYTES,
      input.maxUntrackedTotalBytes ?? DEFAULT_MAX_UNTRACKED_TOTAL_BYTES,
    );
    const tempIndex = path.join(root, `.index-${sanitizeSegment(input.roundId)}-${process.pid}-${Date.now().toString(36)}`);
    const snapshotTreeSha = await writeTreeSha(snapshotPath, tempIndex);
    if (input.sessionId) {
      await runGit({ cwd: snapshotPath, args: ["update-ref", reviewRefName(input.sessionId, input.roundId), snapshotTreeSha] });
    }
    const snapshotDigest = (await captureScopedFileHashes({ repoPath: snapshotPath, scopes: ["**"], includeUntracked: true })).digest;
    setReadonlyHint(snapshotPath);
    return { snapshotPath, headSha: inspected.headSha, snapshotTreeSha, snapshotDigest, skippedUntrackedCount };
  } catch (error) {
    restoreWritableModes(snapshotPath);
    await runGit({ cwd: repoRoot, args: ["worktree", "remove", "--force", snapshotPath] });
    rmSync(snapshotPath, { recursive: true, force: true });
    await runGit({ cwd: repoRoot, args: ["worktree", "prune"] });
    throw error;
  }
}

export async function cleanupReviewSnapshot(
  input: {
    readonly repoPath: string; readonly snapshotPath: string; readonly sessionId?: string | undefined;
    readonly roundId?: string | undefined; readonly deleteRef?: boolean | undefined;
  },
  options: { readonly hostDataDir: string },
): Promise<{ cleaned: boolean }> {
  const roots = knownWorkspaceRoots(options.hostDataDir, "review-snapshots");
  const resolved = path.resolve(input.snapshotPath);
  if (!roots.some((root) => resolved !== path.resolve(root) && isInsideRoot(root, resolved))) {
    throw new Error(`SNAPSHOT_OUTSIDE_ROOT: ${input.snapshotPath} is not under ${roots[0]}`);
  }
  if (existsSync(resolved)) {
    restoreWritableModes(resolved);
    await runGit({ cwd: input.repoPath, args: ["worktree", "remove", "--force", resolved], timeoutMs: 180_000 });
    rmSync(resolved, { recursive: true, force: true });
  }
  await runGit({ cwd: input.repoPath, args: ["worktree", "prune"] });
  if (input.deleteRef === true && input.sessionId && input.roundId) {
    await runGit({ cwd: input.repoPath, args: ["update-ref", "-d", reviewRefName(input.sessionId, input.roundId)] });
  }
  return { cleaned: !existsSync(resolved) };
}

function inferRepoPath(snapshotPath: string): string | null {
  try {
    const raw = readFileSync(path.join(snapshotPath, ".git"), "utf8").trim();
    const match = /^gitdir:\s*(.+)$/u.exec(raw);
    if (!match?.[1]) return null;
    return path.dirname(path.dirname(path.dirname(path.resolve(snapshotPath, match[1]))));
  } catch { return null; }
}

export async function pruneReviewSnapshots(
  input: { readonly maxAgeMs: number; readonly activeRoundIds: readonly string[] },
  options: { readonly hostDataDir: string },
): Promise<{ prunedCount: number }> {
  const roots = knownWorkspaceRoots(options.hostDataDir, "review-snapshots");
  const activeNames = new Set<string>();
  for (const roundId of input.activeRoundIds) { activeNames.add(roundId); activeNames.add(sanitizeSegment(roundId)); }
  const now = Date.now();
  let prunedCount = 0;
  for (const root of roots) {
    if (!existsSync(root)) continue;
    let entries: Dirent[];
    try { entries = readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || activeNames.has(entry.name)) continue;
      const absolute = path.join(root, entry.name);
      try { if (now - statSync(absolute).mtimeMs < input.maxAgeMs) continue; } catch { continue; }
      const repoPath = inferRepoPath(absolute);
      restoreWritableModes(absolute);
      rmSync(absolute, { recursive: true, force: true });
      if (repoPath && existsSync(repoPath)) {
        await runGit({ cwd: repoPath, args: ["worktree", "prune"] }).catch(() => undefined);
        const refs = await runGit({ cwd: repoPath, args: ["for-each-ref", "--format=%(refname)", "refs/wh-review"] });
        if (refs.ok) {
          for (const ref of refs.stdout.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)) {
            if (ref.endsWith(`/${entry.name}`)) await runGit({ cwd: repoPath, args: ["update-ref", "-d", ref] }).catch(() => undefined);
          }
        }
      }
      prunedCount += 1;
    }
  }
  return { prunedCount };
}
