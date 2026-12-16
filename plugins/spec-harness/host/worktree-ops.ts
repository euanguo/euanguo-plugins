import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { appendHarnessRunTrailer } from "./git-ops.ts";

const execFileAsync = promisify(execFile);
const MANAGED_SLICE_BRANCH_RE = /^sh\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/;

interface GitExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

async function runGit(
  cwd: string,
  args: readonly string[],
  timeoutMs = 30_000,
): Promise<GitExecResult> {
  // Host-layer security invariant: Spec Harness Host helpers never invoke git push.
  if (args.some((arg) => arg.trim().toLowerCase() === "push")) {
    throw new Error("Spec Harness Host git helper forbids git push.");
  }
  try {
    const { stdout, stderr } = await execFileAsync(
      "git",
      ["-c", "core.quotepath=false", ...args],
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
    return { ok: true, stdout: String(stdout), stderr: String(stderr), exitCode: 0 };
  } catch (err) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
      message?: string;
    };
    return {
      ok: false,
      stdout: e.stdout ? String(e.stdout) : "",
      stderr: e.stderr ? String(e.stderr) : (e.message ?? "git failed"),
      exitCode: typeof e.code === "number" ? e.code : 1,
    };
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sanitizeSegment(raw: string): string {
  const trimmed = raw.trim();
  const clean = trimmed.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "slice";
  const hash = sha256(trimmed).slice(0, 8);
  return `${clean}_${hash}`;
}

export function isManagedSliceBranch(
  branchName: string,
  expectedPrefix?: string,
): boolean {
  const trimmed = branchName.trim();
  if (!MANAGED_SLICE_BRANCH_RE.test(trimmed)) return false;
  if (expectedPrefix) {
    return trimmed === expectedPrefix || trimmed.startsWith(`${expectedPrefix}-`);
  }
  return true;
}

/**
 * Resolves symlinks along the deepest existing ancestor of `targetPath` and
 * re-appends non-existent tail segments so containment checks cannot be defeated
 * by symlinks on the root or intermediate directories.
 */
function resolveRealPathWithAncestor(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const tail: string[] = [];
  let cursor = resolved;
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
}

function isSymlinkPath(targetPath: string): boolean {
  try {
    return lstatSync(targetPath).isSymbolicLink();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return false;
    return true;
  }
}

function hasSymlinkComponentUnderRoot(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  if (isSymlinkPath(resolvedRoot)) return true;
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return true;
  let current = resolvedRoot;
  for (const part of rel.split(path.sep)) {
    if (!part) continue;
    current = path.join(current, part);
    if (isSymlinkPath(current)) return true;
  }
  return false;
}

/**
 * Derives BB's daemon data root (`<daemonDataDir>`) from a plugin's private
 * hostDataDir (`<daemonDataDir>/plugins/<pluginId>/(host-data|bridge-data)`).
 *
 * BB rejects starting agent threads inside `<daemonDataDir>/plugins/<id>/host-data`
 * (HTTP 409 "Folder path is inside bb-managed storage"), so live slice worktrees
 * MUST live beside BB's reserved roots at `<daemonDataDir>/spec-harness-worktrees/`.
 * Plain scratch paths (such as unit test temp dirs) are returned unchanged.
 */
export function deriveDaemonDataRoot(
  hostDataDir: string,
  pathApi: Pick<typeof path, "resolve" | "basename" | "dirname"> = path,
): string {
  const resolved = pathApi.resolve(hostDataDir);
  const dataKind = pathApi.basename(resolved);
  if (dataKind !== "host-data" && dataKind !== "bridge-data") {
    return resolved;
  }
  const pluginDir = pathApi.dirname(resolved);
  const pluginId = pathApi.basename(pluginDir);
  const pluginsDir = pathApi.dirname(pluginDir);
  const pluginsSeg = pathApi.basename(pluginsDir);
  const daemonRoot = pathApi.dirname(pluginsDir);
  if (
    pluginsSeg === "plugins" &&
    pluginId &&
    pluginDir !== resolved &&
    pluginsDir !== pluginDir &&
    daemonRoot !== pluginsDir
  ) {
    return daemonRoot;
  }
  return resolved;
}

export function getWorktreeRootDir(hostDataDir: string): string {
  return path.resolve(deriveDaemonDataRoot(hostDataDir), "spec-harness-worktrees");
}

function getLegacyWorktreeRootDir(hostDataDir: string): string {
  return path.resolve(hostDataDir, "spec-harness", "worktrees");
}

export function resolveSafeWorktreePath(
  hostDataDir: string,
  runId: string,
  waveKey: string,
): string {
  const root = getWorktreeRootDir(hostDataDir);
  const target = path.resolve(root, sanitizeSegment(runId), sanitizeSegment(waveKey));
  if (!isInsideWorktreeRoot(root, target)) {
    throw new Error(`Worktree path escapes managed root: ${target}`);
  }
  return target;
}

function isInsideWorktreeRoot(root: string, candidatePath: string): boolean {
  const resolved = path.resolve(candidatePath);
  if (resolved === root || !resolved.startsWith(`${root}${path.sep}`)) {
    return false;
  }
  if (hasSymlinkComponentUnderRoot(root, resolved)) {
    return false;
  }
  const realRoot = resolveRealPathWithAncestor(root);
  const realCandidate = resolveRealPathWithAncestor(resolved);
  return realCandidate !== realRoot && realCandidate.startsWith(`${realRoot}${path.sep}`);
}

function isInsideManagedWorktreeRoot(hostDataDir: string, candidatePath: string): boolean {
  const primaryRoot = getWorktreeRootDir(hostDataDir);
  if (isInsideWorktreeRoot(primaryRoot, candidatePath)) {
    return true;
  }
  const legacyRoot = getLegacyWorktreeRootDir(hostDataDir);
  if (isSymlinkPath(path.dirname(legacyRoot))) {
    return false;
  }
  return isInsideWorktreeRoot(legacyRoot, candidatePath);
}

interface RegisteredWorktreeEntry {
  readonly path: string;
  readonly realPath: string;
  readonly branch: string | null;
}

async function listRegisteredWorktrees(cwd: string): Promise<RegisteredWorktreeEntry[]> {
  const res = await runGit(cwd, ["worktree", "list", "--porcelain"]);
  if (!res.ok) return [];
  const entries: RegisteredWorktreeEntry[] = [];
  let currentPath: string | null = null;
  let currentBranch: string | null = null;

  const flush = () => {
    if (!currentPath) return;
    const resolved = path.resolve(currentPath);
    entries.push({
      path: resolved,
      realPath: resolveRealPathWithAncestor(resolved),
      branch: currentBranch,
    });
    currentPath = null;
    currentBranch = null;
  };

  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) {
      flush();
      currentPath = line.slice("worktree ".length).trim();
    } else if (line.startsWith("branch refs/heads/")) {
      currentBranch = line.slice("branch refs/heads/".length).trim();
    }
  }
  flush();
  return entries;
}

async function resolveGitCommonDirReal(dir: string): Promise<string | null> {
  const res = await runGit(dir, ["rev-parse", "--git-common-dir"]);
  if (!res.ok || !res.stdout.trim()) return null;
  const raw = res.stdout.trim();
  const abs = path.isAbsolute(raw) ? raw : path.resolve(dir, raw);
  return resolveRealPathWithAncestor(abs);
}

async function listConflictFiles(cwd: string): Promise<string[]> {
  const res = await runGit(cwd, ["diff", "--name-only", "--diff-filter=U"]);
  if (!res.ok) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Creates an isolated Git worktree for a parallel wave slice under the plugin's
 * managed hostDataDir (zero intrusion into the target repository checkout).
 */
export async function createSliceWorktree(params: {
  readonly hostDataDir: string;
  readonly cwd: string;
  readonly runId: string;
  readonly waveKey: string;
  readonly baseRef?: string | null;
}): Promise<{
  readonly ok: boolean;
  readonly worktreePath: string | null;
  readonly branchName: string | null;
  readonly baseSha: string | null;
  readonly error: string | null;
}> {
  const { hostDataDir, cwd, runId, waveKey, baseRef } = params;

  const headRes = await runGit(cwd, ["rev-parse", baseRef?.trim() || "HEAD"]);
  if (!headRes.ok || !headRes.stdout.trim()) {
    return {
      ok: false,
      worktreePath: null,
      branchName: null,
      baseSha: null,
      error: `Cannot resolve base Git revision in integration checkout: ${headRes.stderr}`,
    };
  }
  const baseSha = headRes.stdout.trim();

  // Fail-Closed: tracked files on integration checkout must be clean so sequential merges can succeed cleanly.
  const trackedDirty = await runGit(cwd, ["status", "--porcelain=v1", "--untracked-files=no"]);
  if (!trackedDirty.ok) {
    return {
      ok: false,
      worktreePath: null,
      branchName: null,
      baseSha: null,
      error: `Failed to inspect integration workspace status: ${trackedDirty.stderr}`,
    };
  }
  if (trackedDirty.stdout.trim().length > 0) {
    return {
      ok: false,
      worktreePath: null,
      branchName: null,
      baseSha,
      error:
        "Integration workspace has uncommitted tracked edits. Commit or stash tracked changes before launching parallel worktrees.",
    };
  }

  let worktreePath: string;
  try {
    worktreePath = resolveSafeWorktreePath(hostDataDir, runId, waveKey);
  } catch (err) {
    return {
      ok: false,
      worktreePath: null,
      branchName: null,
      baseSha,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const safeRun = sanitizeSegment(runId);
  const safeWave = sanitizeSegment(waveKey);
  const expectedBranchPrefix = `sh/${safeRun}/${safeWave}`;
  let branchName = expectedBranchPrefix;

  // Reuse ONLY if the exact registered worktree belongs to this repo AND checks out our managed slice branch.
  const registered = await listRegisteredWorktrees(cwd);
  const targetReal = resolveRealPathWithAncestor(worktreePath);
  const matchedEntry = registered.find((e) => e.realPath === targetReal);
  if (existsSync(worktreePath) && matchedEntry) {
    const [repoCommon, wtCommon, existingBranchRes] = await Promise.all([
      resolveGitCommonDirReal(cwd),
      resolveGitCommonDirReal(worktreePath),
      runGit(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]),
    ]);
    const existingBranch = existingBranchRes.ok ? existingBranchRes.stdout.trim() : "";
    if (!repoCommon || !wtCommon || repoCommon !== wtCommon) {
      return {
        ok: false,
        worktreePath: null,
        branchName: null,
        baseSha,
        error: `Unexpected worktree state at ${worktreePath}: worktree does not belong to integration repository.`,
      };
    }
    if (!isManagedSliceBranch(existingBranch, expectedBranchPrefix)) {
      return {
        ok: false,
        worktreePath: null,
        branchName: null,
        baseSha,
        error: `Unexpected worktree state at ${worktreePath}: checked-out branch "${existingBranch || "HEAD"}" does not match managed slice prefix "${expectedBranchPrefix}".`,
      };
    }
    return {
      ok: true,
      worktreePath,
      branchName: existingBranch,
      baseSha,
      error: null,
    };
  }
  if (existsSync(worktreePath) && !matchedEntry) {
    return {
      ok: false,
      worktreePath: null,
      branchName: null,
      baseSha,
      error: `Unexpected unregistered directory already exists at managed worktree path: ${worktreePath}`,
    };
  }

  // Avoid colliding with a stale branch from an earlier attempt
  const branchExists = await runGit(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`]);
  if (branchExists.ok) {
    branchName = `${expectedBranchPrefix}-${Date.now().toString(36).slice(-4)}`;
  }

  mkdirSync(path.dirname(worktreePath), { recursive: true });
  const addRes = await runGit(
    cwd,
    ["worktree", "add", "-b", branchName, worktreePath, baseSha],
    60_000,
  );
  if (!addRes.ok) {
    return {
      ok: false,
      worktreePath: null,
      branchName: null,
      baseSha,
      error: `git worktree add failed: ${addRes.stderr || addRes.stdout}`,
    };
  }

  return {
    ok: true,
    worktreePath,
    branchName,
    baseSha,
    error: null,
  };
}

/**
 * Inspects a slice worktree for side-effect liveness (zero-token progress hash)
 * and cleanup safety checks.
 */
export async function inspectSliceWorktree(params: {
  readonly worktreePath: string;
  readonly baseSha?: string | null;
}): Promise<{
  readonly exists: boolean;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly dirtyCount: number;
  readonly statusShort: string;
  readonly commitsAhead: number;
  readonly sideEffectHash: string;
  readonly changedFiles: string[];
  readonly error: string | null;
}> {
  const { worktreePath, baseSha } = params;
  if (!existsSync(worktreePath)) {
    return {
      exists: false,
      branch: null,
      headSha: null,
      dirtyCount: 0,
      statusShort: "",
      commitsAhead: 0,
      sideEffectHash: sha256(`missing:${worktreePath}`),
      changedFiles: [],
      error: "Worktree directory does not exist.",
    };
  }

  const [branchRes, headRes, statusRes, diffRes] = await Promise.all([
    runGit(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(worktreePath, ["rev-parse", "HEAD"]),
    runGit(worktreePath, ["status", "--porcelain=v1", "-uall"]),
    runGit(worktreePath, ["diff", "--no-ext-diff", "HEAD"]),
  ]);

  if (!headRes.ok) {
    return {
      exists: true,
      branch: null,
      headSha: null,
      dirtyCount: 0,
      statusShort: "",
      commitsAhead: 0,
      sideEffectHash: sha256(`invalid:${worktreePath}`),
      changedFiles: [],
      error: headRes.stderr,
    };
  }

  const headSha = headRes.stdout.trim();
  const branch = branchRes.ok ? branchRes.stdout.trim() || null : null;
  const statusLines = statusRes.stdout
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  const dirtyCount = statusLines.length;

  let commitsAhead = 0;
  const changedFilesSet = new Set<string>();
  if (baseSha?.trim()) {
    const countRes = await runGit(worktreePath, [
      "rev-list",
      "--count",
      `${baseSha.trim()}..HEAD`,
    ]);
    if (countRes.ok) {
      commitsAhead = Number.parseInt(countRes.stdout.trim(), 10) || 0;
    }
    const nameRes = await runGit(worktreePath, [
      "diff",
      "--name-only",
      baseSha.trim(),
    ]);
    if (nameRes.ok) {
      for (const line of nameRes.stdout.split(/\r?\n/)) {
        if (line.trim()) changedFilesSet.add(line.trim());
      }
    }
  }
  for (const line of statusLines) {
    const rel = line.slice(3).trim();
    if (rel) changedFilesSet.add(rel);
  }

  const sideEffectHash = sha256(
    `${headSha}::${sha256(statusRes.stdout)}::${sha256(diffRes.stdout)}`,
  );

  return {
    exists: true,
    branch,
    headSha,
    dirtyCount,
    statusShort: statusLines.join("\n"),
    commitsAhead,
    sideEffectHash,
    changedFiles: Array.from(changedFilesSet).sort(),
    error: null,
  };
}

/**
 * Commits any local slice edits inside the slice worktree and reverse-merges the
 * current integration HEAD into the slice before sequential integration merge.
 * On conflict, aborts the merge cleanly so the slice worker can resolve in-place.
 */
export async function prepareAndReverseMergeSlice(params: {
  readonly cwd: string;
  readonly worktreePath: string;
  readonly commitMessage: string;
  readonly runId?: string | null;
}): Promise<{
  readonly ok: boolean;
  readonly sliceHeadSha: string | null;
  readonly integrationHeadSha: string | null;
  readonly reverseMerged: boolean;
  readonly hasConflicts: boolean;
  readonly conflictFiles: string[];
  readonly error: string | null;
}> {
  const { cwd, worktreePath, commitMessage, runId } = params;
  if (!existsSync(worktreePath)) {
    return {
      ok: false,
      sliceHeadSha: null,
      integrationHeadSha: null,
      reverseMerged: false,
      hasConflicts: false,
      conflictFiles: [],
      error: `Slice worktree missing: ${worktreePath}`,
    };
  }

  const intHeadRes = await runGit(cwd, ["rev-parse", "HEAD"]);
  if (!intHeadRes.ok || !intHeadRes.stdout.trim()) {
    return {
      ok: false,
      sliceHeadSha: null,
      integrationHeadSha: null,
      reverseMerged: false,
      hasConflicts: false,
      conflictFiles: [],
      error: `Cannot resolve integration HEAD: ${intHeadRes.stderr}`,
    };
  }
  const integrationHeadSha = intHeadRes.stdout.trim();

  // Stage & commit local worktree edits (strictly local, never pushes)
  const statusRes = await runGit(worktreePath, ["status", "--porcelain=v1"]);
  if (!statusRes.ok) {
    return {
      ok: false,
      sliceHeadSha: null,
      integrationHeadSha,
      reverseMerged: false,
      hasConflicts: false,
      conflictFiles: [],
      error: statusRes.stderr,
    };
  }
  if (statusRes.stdout.trim().length > 0) {
    const addRes = await runGit(worktreePath, ["add", "-A"]);
    if (!addRes.ok) {
      return {
        ok: false,
        sliceHeadSha: null,
        integrationHeadSha,
        reverseMerged: false,
        hasConflicts: false,
        conflictFiles: [],
        error: `git add -A in slice failed: ${addRes.stderr}`,
      };
    }
    const commitRes = await runGit(worktreePath, [
      "commit",
      "-m",
      appendHarnessRunTrailer(commitMessage, runId),
    ]);
    if (!commitRes.ok) {
      return {
        ok: false,
        sliceHeadSha: null,
        integrationHeadSha,
        reverseMerged: false,
        hasConflicts: false,
        conflictFiles: [],
        error: `git commit in slice failed: ${commitRes.stderr || commitRes.stdout}`,
      };
    }
  }

  // Reverse-merge integration tip into slice if integration has advanced
  const ancestorCheck = await runGit(worktreePath, [
    "merge-base",
    "--is-ancestor",
    integrationHeadSha,
    "HEAD",
  ]);
  let reverseMerged = false;
  if (!ancestorCheck.ok) {
    const revMerge = await runGit(
      worktreePath,
      [
        "merge",
        "--no-edit",
        "-m",
        appendHarnessRunTrailer(
          `merge(spec-harness): reverse-merge integration ${integrationHeadSha.slice(0, 8)}`,
          runId,
        ),
        integrationHeadSha,
      ],
      60_000,
    );
    if (!revMerge.ok) {
      const conflictFiles = await listConflictFiles(worktreePath);
      await runGit(worktreePath, ["merge", "--abort"]);
      const curHead = await runGit(worktreePath, ["rev-parse", "HEAD"]);
      return {
        ok: false,
        sliceHeadSha: curHead.ok ? curHead.stdout.trim() : null,
        integrationHeadSha,
        reverseMerged: false,
        hasConflicts: conflictFiles.length > 0,
        conflictFiles,
        error:
          conflictFiles.length > 0
            ? `Reverse-merge conflicted in ${conflictFiles.join(", ")}`
            : `Reverse-merge failed: ${revMerge.stderr || revMerge.stdout}`,
      };
    }
    reverseMerged = true;
  }

  const finalHead = await runGit(worktreePath, ["rev-parse", "HEAD"]);
  return {
    ok: true,
    sliceHeadSha: finalHead.ok ? finalHead.stdout.trim() : null,
    integrationHeadSha,
    reverseMerged,
    hasConflicts: false,
    conflictFiles: [],
    error: null,
  };
}

/**
 * Sequentially merges a validated slice commit/branch into the integration checkout (--no-ff).
 * Aborts cleanly on conflict so the integration branch is never left dirty.
 */
export async function mergeSliceIntoIntegration(params: {
  readonly cwd: string;
  readonly sliceRef: string;
  readonly waveKey: string;
  readonly runId?: string | null;
}): Promise<{
  readonly ok: boolean;
  readonly beforeSha: string | null;
  readonly mergedSha: string | null;
  readonly conflictFiles: string[];
  readonly error: string | null;
}> {
  const { cwd, sliceRef, waveKey, runId } = params;
  const beforeRes = await runGit(cwd, ["rev-parse", "HEAD"]);
  if (!beforeRes.ok || !beforeRes.stdout.trim()) {
    return {
      ok: false,
      beforeSha: null,
      mergedSha: null,
      conflictFiles: [],
      error: `Cannot resolve integration HEAD before merge: ${beforeRes.stderr}`,
    };
  }
  const beforeSha = beforeRes.stdout.trim();

  const dirtyRes = await runGit(cwd, ["status", "--porcelain=v1", "--untracked-files=no"]);
  if (dirtyRes.ok && dirtyRes.stdout.trim().length > 0) {
    return {
      ok: false,
      beforeSha,
      mergedSha: null,
      conflictFiles: [],
      error: "Integration checkout has uncommitted tracked edits; aborting slice merge.",
    };
  }

  // If sliceRef is already an ancestor (empty no-op slice), treat as clean pass at beforeSha.
  const alreadyMerged = await runGit(cwd, ["merge-base", "--is-ancestor", sliceRef, "HEAD"]);
  if (alreadyMerged.ok) {
    return {
      ok: true,
      beforeSha,
      mergedSha: beforeSha,
      conflictFiles: [],
      error: null,
    };
  }

  const mergeRes = await runGit(
    cwd,
    [
      "merge",
      "--no-ff",
      "--no-edit",
      "-m",
      appendHarnessRunTrailer(`feat(spec-harness): merge slice ${waveKey}`, runId),
      sliceRef,
    ],
    60_000,
  );
  if (!mergeRes.ok) {
    const conflictFiles = await listConflictFiles(cwd);
    await runGit(cwd, ["merge", "--abort"]);
    return {
      ok: false,
      beforeSha,
      mergedSha: null,
      conflictFiles,
      error:
        conflictFiles.length > 0
          ? `Integration merge conflict in ${conflictFiles.join(", ")}`
          : `Integration merge failed: ${mergeRes.stderr || mergeRes.stdout}`,
    };
  }

  const mergedRes = await runGit(cwd, ["rev-parse", "HEAD"]);
  return {
    ok: true,
    beforeSha,
    mergedSha: mergedRes.ok ? mergedRes.stdout.trim() : beforeSha,
    conflictFiles: [],
    error: null,
  };
}

/**
 * Rolls back a failed per-merge integration commit back to beforeSha without deleting
 * pre-existing untracked files in the integration checkout.
 */
export async function rollbackIntegrationMerge(params: {
  readonly cwd: string;
  readonly beforeSha: string;
}): Promise<{
  readonly ok: boolean;
  readonly restoredSha: string | null;
  readonly error: string | null;
}> {
  const res = await runGit(params.cwd, ["reset", "--hard", params.beforeSha]);
  if (!res.ok) {
    return {
      ok: false,
      restoredSha: null,
      error: `Failed to roll back integration merge to ${params.beforeSha}: ${res.stderr}`,
    };
  }
  const head = await runGit(params.cwd, ["rev-parse", "HEAD"]);
  return {
    ok: true,
    restoredSha: head.ok ? head.stdout.trim() : params.beforeSha,
    error: null,
  };
}

/**
 * Safely removes a slice worktree and its local branch ONLY after confirming:
 * 1. Path is strictly inside `<daemonDataDir>/spec-harness-worktrees/` (or legacy `<hostDataDir>/spec-harness/worktrees/`)
 * 2. When force=false: zero uncommitted files AND branch is merged into integration HEAD.
 * Preserves failed/unmerged/dirty worktrees intact!
 */
export async function cleanupSliceWorktree(params: {
  readonly hostDataDir: string;
  readonly cwd: string;
  readonly worktreePath: string;
  readonly branchName?: string | null;
  readonly force?: boolean;
}): Promise<{
  readonly ok: boolean;
  readonly removed: boolean;
  readonly retainedReason: string | null;
}> {
  const { hostDataDir, cwd, worktreePath, branchName, force = false } = params;
  if (!isInsideManagedWorktreeRoot(hostDataDir, worktreePath)) {
    return {
      ok: false,
      removed: false,
      retainedReason: `Refusing to remove unmanaged worktree path outside plugin dataDir: ${worktreePath}`,
    };
  }

  if (existsSync(worktreePath) && !force) {
    const statusRes = await runGit(worktreePath, ["status", "--porcelain=v1"]);
    if (!statusRes.ok || statusRes.stdout.trim().length > 0) {
      return {
        ok: false,
        removed: false,
        retainedReason: "Worktree retained: uncommitted changes detected.",
      };
    }
    if (branchName?.trim()) {
      const mergedRes = await runGit(cwd, [
        "merge-base",
        "--is-ancestor",
        branchName.trim(),
        "HEAD",
      ]);
      if (!mergedRes.ok) {
        return {
          ok: false,
          removed: false,
          retainedReason: `Worktree retained: branch ${branchName} is not yet merged into integration HEAD.`,
        };
      }
    }
  }

  const registered = await listRegisteredWorktrees(cwd);
  const resolved = path.resolve(worktreePath);
  const resolvedReal = resolveRealPathWithAncestor(resolved);
  const matchedWorktree = registered.find((e) => e.realPath === resolvedReal);
  if (matchedWorktree) {
    const args = force
      ? ["worktree", "remove", "--force", resolved]
      : ["worktree", "remove", resolved];
    const rmRes = await runGit(cwd, args, 60_000);
    if (!rmRes.ok) {
      return {
        ok: false,
        removed: false,
        retainedReason: `git worktree remove failed: ${rmRes.stderr || rmRes.stdout}`,
      };
    }
  } else if (existsSync(resolved)) {
    if (isSymlinkPath(resolved)) {
      return {
        ok: false,
        removed: false,
        retainedReason: `Refusing to remove symlinked worktree path: ${resolved}`,
      };
    }
    rmSync(resolved, { recursive: true, force: true });
  }

  await runGit(cwd, ["worktree", "prune"]);

  // Only delete a local branch when it strictly matches the Spec Harness managed slice prefix
  // (`sh/<run>/<wave>`) AND is not checked out in any remaining worktree.
  const trimmedBranch = branchName?.trim() ?? "";
  if (trimmedBranch && isManagedSliceBranch(trimmedBranch)) {
    const remainingWorktrees = await listRegisteredWorktrees(cwd);
    const checkedOutElsewhere = remainingWorktrees.some((e) => e.branch === trimmedBranch);
    if (!checkedOutElsewhere) {
      const delFlag = force ? "-D" : "-d";
      await runGit(cwd, ["branch", delFlag, trimmedBranch]);
    }
  }

  // Clean up empty run directory cleanly
  const parentDir = path.dirname(resolved);
  if (
    isInsideManagedWorktreeRoot(hostDataDir, parentDir) &&
    existsSync(parentDir) &&
    readdirSync(parentDir).length === 0
  ) {
    rmSync(parentDir, { recursive: true, force: true });
  }

  return {
    ok: true,
    removed: true,
    retainedReason: null,
  };
}
