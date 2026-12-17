import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { TreeFingerprint } from "../lib/schemas.ts";
import { matchesAnyGlob } from "./anti-goodhart.ts";

const execFileAsync = promisify(execFile);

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

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function splitNulDelimited(raw: string): string[] {
  if (!raw) return [];
  return raw.split("\0").filter((entry) => entry.length > 0);
}

function countTextLines(content: string): number {
  if (content.length === 0) return 0;
  let count = 1;
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) count += 1;
  }
  if (content.endsWith("\n")) count -= 1;
  return count;
}

function countBufferTextLines(
  absPath: string,
  fileSize: number,
  maxScanBytes = 4 * 1024 * 1024,
): { readonly isBinary: boolean; readonly lines: number; readonly incomplete: boolean } {
  if (fileSize === 0) return { isBinary: false, lines: 0, incomplete: false };
  const fd = openSync(absPath, "r");
  try {
    const chunkSize = 64 * 1024;
    const buf = Buffer.alloc(Math.min(chunkSize, fileSize));
    let offset = 0;
    let newlines = 0;
    let lastByte = 0;
    const limit = Math.min(fileSize, maxScanBytes);
    while (offset < limit) {
      const toRead = Math.min(buf.length, limit - offset);
      const n = readSync(fd, buf, 0, toRead, offset);
      if (n <= 0) break;
      const slice = buf.subarray(0, n);
      if (slice.includes(0)) {
        return { isBinary: true, lines: 0, incomplete: false };
      }
      for (let i = 0; i < n; i += 1) {
        if (slice[i] === 10) newlines += 1;
      }
      lastByte = slice[n - 1] ?? 0;
      offset += n;
    }
    const incomplete = fileSize > maxScanBytes;
    const lines = newlines + (lastByte === 10 ? 0 : 1);
    return { isBinary: false, lines, incomplete };
  } finally {
    closeSync(fd);
  }
}

function hasSymlinkParentUnderRoot(repoRootReal: string, absTarget: string): boolean {
  const rel = path.relative(repoRootReal, absTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return true;
  const parts = rel.split(path.sep);
  let cursor = repoRootReal;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (!seg) continue;
    cursor = path.join(cursor, seg);
    try {
      const st = lstatSync(cursor);
      if (st.isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function hashUntrackedFileSafe(
  repoRootReal: string,
  relPath: string,
  maxContentBytes = 512_000,
): string | null {
  const absTarget = path.resolve(repoRootReal, relPath);
  if (absTarget === repoRootReal || !absTarget.startsWith(`${repoRootReal}${path.sep}`)) {
    return null;
  }
  if (hasSymlinkParentUnderRoot(repoRootReal, absTarget)) return null;
  try {
    const st = lstatSync(absTarget);
    if (st.isSymbolicLink()) {
      return `symlink:${sha256(readlinkSync(absTarget))}`;
    }
    if (!st.isFile()) return null;
    if (st.size > maxContentBytes) {
      return `large:${st.size}:${Math.trunc(st.mtimeMs)}`;
    }
    return `file:${st.size}:${sha256(readFileSync(absTarget))}`;
  } catch {
    return null;
  }
}

function untrackedHashMatches(expectedHash: string, currentHash: string | null): boolean {
  if (currentHash === null) return false;
  if (currentHash === expectedHash) return true;
  // P2-R3-2: Backward compatibility with pre-58403b6 checkpoints storing `file:<sha256>`
  // without the byte-size segment (`file:<size>:<sha256>`).
  if (expectedHash.startsWith("file:") && currentHash.startsWith("file:")) {
    const expParts = expectedHash.split(":");
    const curParts = currentHash.split(":");
    if (expParts.length === 2 && curParts.length === 3 && expParts[1] === curParts[2]) {
      return true;
    }
    if (expParts.length === 3 && curParts.length === 2 && expParts[2] === curParts[1]) {
      return true;
    }
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function formatHarnessRunTrailer(runId: string): string {
  return `Spec-Harness-Run: ${runId}`;
}

export function appendHarnessRunTrailer(message: string, runId?: string | null): string {
  const cleanId = runId?.trim();
  if (!cleanId) return message;
  const exactRe = new RegExp(`^Spec-Harness-Run:\\s*${escapeRegExp(cleanId)}\\s*$`, "m");
  if (exactRe.test(message)) return message;
  return `${message.trimEnd()}\n\n${formatHarnessRunTrailer(cleanId)}`;
}

/**
 * Classifies a commit in `baseSha..HEAD` for squash/unwind provenance verification (P1-9 / P2-R2-3 / P2-R3-1).
 * - `"exact"`: carries exact line-anchored `Spec-Harness-Run: <runId>` trailer OR legacy `[run:<runId>]` WIP anchor.
 * - `"legacy_untagged"`: pre-trailer single-line Harness merge/slice subject (migration compatibility heuristic only).
 * - `"foreign"`: carries another run's trailer/`[run:...]` tag, or any non-Harness user commit.
 */
function classifyCommitProvenance(
  body: string,
  runId: string,
): "exact" | "legacy_untagged" | "foreign" {
  const exactTrailerRe = new RegExp(`^Spec-Harness-Run:\\s*${escapeRegExp(runId)}\\s*$`, "m");
  if (exactTrailerRe.test(body)) return "exact";
  // Reject ANY commit stamped with a different runId trailer (including prefix collisions like run_abc vs run_abcdef).
  if (/^Spec-Harness-Run:\s*\S+/m.test(body)) return "foreign";
  const trimmed = body.trim();
  if (
    trimmed ===
    `chore(spec-harness): wip foundation checkpoint before parallel worktrees [run:${runId}]`
  ) {
    return "exact";
  }
  // Reject any commit referencing a different [run:<otherId>] anchor.
  if (/\[run:[^\]]+\]/i.test(trimmed)) return "foreign";
  if (/^chore\(spec-harness\): slice [a-zA-Z0-9_-]{1,48} snapshot$/.test(trimmed)) {
    return "legacy_untagged";
  }
  if (/^merge\(spec-harness\): reverse-merge integration [0-9a-f]{7,40}$/i.test(trimmed)) {
    return "legacy_untagged";
  }
  if (/^feat\(spec-harness\): merge slice [a-zA-Z0-9_-]{1,48}$/.test(trimmed)) {
    return "legacy_untagged";
  }
  return "foreign";
}

function countPorcelainZEntries(raw: string): number {
  const tokens = splitNulDelimited(raw);
  let count = 0;
  for (let i = 0; i < tokens.length; ) {
    const rec = tokens[i] ?? "";
    i += 1;
    if (!rec) continue;
    const xy = rec.slice(0, 2);
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
      i += 1;
    }
    count += 1;
  }
  return count;
}

function parsePorcelainZDirtyFiles(raw: string): string[] {
  const tokens = splitNulDelimited(raw);
  const files: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    const rec = tokens[i] ?? "";
    i += 1;
    if (!rec) continue;
    const xy = rec.slice(0, 2);
    const filePath = rec.slice(3).replace(/\\/g, "/");
    if (filePath) files.push(filePath);
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
      const oldPath = (tokens[i] ?? "").replace(/\\/g, "/");
      i += 1;
      if (oldPath) files.push(oldPath);
    }
  }
  return Array.from(new Set(files)).sort();
}

export async function inspectGitWorkspace(
  cwd: string,
  options?: { readonly expectedBranch?: string | null; readonly includeDirtyFiles?: boolean },
): Promise<{
  readonly exists: boolean;
  readonly isGit: boolean;
  readonly repositoryRoot: string | null;
  readonly commonDir: string | null;
  readonly remoteUrl: string | null;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly branchMatches?: boolean;
  readonly dirtyFiles?: string[];
}> {
  const expectedBranch = options?.expectedBranch?.trim() || null;
  if (!existsSync(cwd)) {
    return {
      exists: false,
      isGit: false,
      repositoryRoot: null,
      commonDir: null,
      remoteUrl: null,
      branch: null,
      headSha: null,
      ...(expectedBranch ? { branchMatches: false } : {}),
    };
  }

  const topRes = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!topRes.ok) {
    return {
      exists: true,
      isGit: false,
      repositoryRoot: null,
      commonDir: null,
      remoteUrl: null,
      branch: null,
      headSha: null,
      ...(expectedBranch ? { branchMatches: false } : {}),
    };
  }

  const repositoryRoot = topRes.stdout.trim() || null;
  const [commonRes, remoteRes, branchRes, headRes] = await Promise.all([
    runGit(cwd, ["rev-parse", "--git-common-dir"]),
    runGit(cwd, ["config", "--get", "remote.origin.url"]),
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(cwd, ["rev-parse", "HEAD"]),
  ]);

  const rawCommon = commonRes.ok ? commonRes.stdout.trim() : "";
  const commonDir = rawCommon
    ? path.resolve(cwd, rawCommon)
    : repositoryRoot
      ? path.join(repositoryRoot, ".git")
      : null;
  const branch = branchRes.ok ? branchRes.stdout.trim() || null : null;
  const branchMatches = expectedBranch
    ? expectedBranch === "HEAD"
      ? true
      : branch === expectedBranch
    : undefined;
  let dirtyFiles: string[] | undefined;
  if (options?.includeDirtyFiles) {
    const statusRes = await runGit(cwd, ["status", "--porcelain=v1", "-z", "-uall"]);
    dirtyFiles = statusRes.ok ? parsePorcelainZDirtyFiles(statusRes.stdout) : [];
  }

  return {
    exists: true,
    isGit: true,
    repositoryRoot,
    commonDir,
    remoteUrl: remoteRes.ok ? remoteRes.stdout.trim() || null : null,
    branch,
    headSha: headRes.ok ? headRes.stdout.trim() || null : null,
    ...(branchMatches !== undefined ? { branchMatches } : {}),
    ...(dirtyFiles !== undefined ? { dirtyFiles } : {}),
  };
}

export async function captureTreeFingerprint(cwd: string): Promise<TreeFingerprint> {
  const info = await inspectGitWorkspace(cwd);
  if (!info.isGit) {
    const fallbackHash = sha256(`non-git:${cwd}`);
    return {
      isGit: false,
      branch: null,
      headSha: null,
      dirtyCount: 0,
      dirtyFiles: [],
      statusHash: fallbackHash,
      diffHash: fallbackHash,
      combinedHash: fallbackHash,
    };
  }

  const [statusRes, diffRes] = await Promise.all([
    runGit(cwd, ["status", "--porcelain=v1", "-z", "-uall"]),
    info.headSha
      ? runGit(cwd, ["diff", "--no-ext-diff", "HEAD"])
      : runGit(cwd, ["diff", "--no-ext-diff"]),
  ]);

  const statusText = statusRes.stdout;
  const dirtyCount = countPorcelainZEntries(statusText);
  const dirtyFiles = parsePorcelainZDirtyFiles(statusText);
  const statusHash = sha256(statusText);
  const diffHash = sha256(diffRes.stdout);
  const combinedHash = sha256(
    `${info.headSha ?? "unborn"}::${statusHash}::${diffHash}`,
  );

  return {
    isGit: true,
    branch: info.branch,
    headSha: info.headSha,
    dirtyCount,
    dirtyFiles,
    statusHash,
    diffHash,
    combinedHash,
  };
}

/**
 * Lightweight path-only scan of all tracked changes, untracked additions/modifications, and
 * deleted pre-frontier untracked files relative to `baseSha` (zero unified-diff size limit).
 */
export async function listChangedPathsSinceBase(params: {
  readonly cwd: string;
  readonly baseSha?: string | null;
  readonly ignoreUntrackedHashes?: Readonly<Record<string, string>>;
}): Promise<{
  readonly changedFiles: string[];
  readonly deletedFiles: string[];
}> {
  const info = await inspectGitWorkspace(params.cwd);
  if (!info.isGit) {
    return { changedFiles: [], deletedFiles: [] };
  }
  const ref = params.baseSha?.trim() || info.headSha;
  const nameStatusArgs = ref ? ["diff", "-z", "--name-status", ref] : ["diff", "-z", "--name-status"];
  const [nameStatusRes, untrackedRes] = await Promise.all([
    runGit(params.cwd, nameStatusArgs),
    runGit(params.cwd, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ]);
  const changedFiles = new Set<string>();
  const deletedFiles = new Set<string>();
  const tokens = splitNulDelimited(nameStatusRes.stdout);
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i] ?? "";
    if (!status) {
      i += 1;
      continue;
    }
    const isRenameOrCopy = status.startsWith("R") || status.startsWith("C");
    const filePath = isRenameOrCopy ? (tokens[i + 2] ?? "") : (tokens[i + 1] ?? "");
    const oldPath = isRenameOrCopy ? (tokens[i + 1] ?? "") : "";
    i += isRenameOrCopy ? 3 : 2;
    if (filePath) {
      const normPath = filePath.replace(/\\/g, "/");
      changedFiles.add(normPath);
      if (status.startsWith("D")) {
        deletedFiles.add(normPath);
      }
    }
    if (isRenameOrCopy && oldPath) {
      // P1-R3-4: Include rename/copy source in changedFiles (for out-of-scope & frozen-hash checks),
      // but NEVER mark a rename/copy source as deletedFiles (prevents false `test-file-deleted` on `git mv`).
      const normOld = oldPath.replace(/\\/g, "/");
      changedFiles.add(normOld);
    }
  }

  const repoRootReal = realpathSync(path.resolve(params.cwd));
  const ignoreUntracked = params.ignoreUntrackedHashes ?? null;
  const currentUntrackedSet = new Set<string>();
  for (const rawRel of splitNulDelimited(untrackedRes.stdout)) {
    const norm = rawRel.replace(/\\/g, "/");
    currentUntrackedSet.add(norm);
    if (ignoreUntracked && Object.hasOwn(ignoreUntracked, norm)) {
      const currentHash = hashUntrackedFileSafe(repoRootReal, rawRel);
      const expectedHash = ignoreUntracked[norm];
      if (expectedHash !== undefined && untrackedHashMatches(expectedHash, currentHash)) {
        continue;
      }
    }
    changedFiles.add(norm);
  }

  if (ignoreUntracked) {
    for (const [preNorm, preHash] of Object.entries(ignoreUntracked)) {
      if (currentUntrackedSet.has(preNorm) || changedFiles.has(preNorm)) continue;
      const absTarget = path.resolve(repoRootReal, preNorm);
      const insideRoot =
        absTarget !== repoRootReal &&
        absTarget.startsWith(`${repoRootReal}${path.sep}`) &&
        !hasSymlinkParentUnderRoot(repoRootReal, absTarget);
      let stillExists = false;
      if (insideRoot) {
        try {
          lstatSync(absTarget);
          stillExists = true;
        } catch {
          stillExists = false;
        }
      }
      if (!stillExists) {
        changedFiles.add(preNorm);
        deletedFiles.add(preNorm);
      } else {
        const currentHash = hashUntrackedFileSafe(repoRootReal, preNorm);
        if (!untrackedHashMatches(preHash, currentHash)) {
          changedFiles.add(preNorm);
        }
      }
    }
  }

  return {
    changedFiles: Array.from(changedFiles).sort(),
    deletedFiles: Array.from(deletedFiles).sort(),
  };
}

/**
 * Untruncated per-file SHA-256 fingerprint restricted strictly to `scopeFilter`.
 * Used for both (a) in-place liveness probing (immune to 16KB diff truncation, P2-R2-5) and
 * (b) post-submit sibling scope freeze verification (P0-R2-1).
 */
export async function captureScopedFileHashes(params: {
  readonly cwd: string;
  readonly baseSha?: string | null;
  readonly scopeFilter: readonly string[];
  readonly ignoreUntrackedHashes?: Readonly<Record<string, string>>;
}): Promise<{
  readonly combinedHash: string;
  readonly fileHashes: Record<string, string>;
}> {
  const scopeFilter = params.scopeFilter.map((s) => s.trim()).filter(Boolean);
  const info = await inspectGitWorkspace(params.cwd);
  if (!info.isGit || scopeFilter.length === 0) {
    return {
      combinedHash: sha256(`scoped:${params.cwd}:${scopeFilter.join(",")}`),
      fileHashes: {},
    };
  }
  const [paths, statusRes] = await Promise.all([
    listChangedPathsSinceBase({
      cwd: params.cwd,
      baseSha: params.baseSha,
      ignoreUntrackedHashes: params.ignoreUntrackedHashes,
    }),
    runGit(params.cwd, ["status", "--porcelain=v1", "-z", "-uall"]),
  ]);
  const repoRootReal = realpathSync(path.resolve(params.cwd));
  const deletedSet = new Set(paths.deletedFiles);
  const matched = paths.changedFiles.filter((rel) => matchesAnyGlob(rel, scopeFilter));
  const fileHashes: Record<string, string> = {};
  for (const rel of matched) {
    const hashed = hashUntrackedFileSafe(repoRootReal, rel, 4 * 1024 * 1024);
    if (hashed !== null) {
      fileHashes[rel] = hashed;
    } else if (deletedSet.has(rel)) {
      fileHashes[rel] = "deleted";
    } else {
      fileHashes[rel] = "missing";
    }
  }

  // Filter NUL-delimited status entries to scopeFilter so index-only changes also move combinedHash.
  const filteredStatus: string[] = [];
  const rawTokens = splitNulDelimited(statusRes.stdout);
  for (let i = 0; i < rawTokens.length; ) {
    const entry = rawTokens[i] ?? "";
    if (entry.length < 4) {
      i += 1;
      continue;
    }
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3).replace(/\\/g, "/");
    const isRename = xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C";
    const oldPath = isRename ? (rawTokens[i + 1] ?? "").replace(/\\/g, "/") : "";
    i += isRename ? 2 : 1;
    if (
      matchesAnyGlob(filePath, scopeFilter) ||
      (oldPath && matchesAnyGlob(oldPath, scopeFilter))
    ) {
      filteredStatus.push(isRename ? `${xy} ${oldPath}->${filePath}` : `${xy} ${filePath}`);
    }
  }
  filteredStatus.sort();

  const sortedFileEntries = Object.keys(fileHashes)
    .sort()
    .map((k) => `${k}=${fileHashes[k]}`);
  const combinedHash = sha256(
    `${info.headSha ?? "unborn"}::${sortedFileEntries.join("\n")}::${filteredStatus.join("\n")}`,
  );
  return { combinedHash, fileHashes };
}

export async function createCheckpoint(cwd: string): Promise<{
  readonly ok: boolean;
  readonly headSha: string;
  readonly stashTreeSha: string | null;
  readonly branchName: string | null;
  readonly untrackedFiles: string[];
  readonly untrackedHashes: Record<string, string>;
  readonly error: string | null;
}> {
  const info = await inspectGitWorkspace(cwd);
  if (!info.isGit || !info.headSha) {
    return {
      ok: false,
      headSha: "",
      stashTreeSha: null,
      branchName: info.branch,
      untrackedFiles: [],
      untrackedHashes: {},
      error: info.isGit
        ? "Repository has no HEAD commit yet; create an initial commit to enable checkpoints."
        : "Workspace is not a Git repository.",
    };
  }

  // `git stash create` snapshots dirty tracked changes WITHOUT touching the tree or stash stack.
  // Also record pre-existing untracked files + content hashes so rollback never deletes pre-existing
  // user files AND in_place Frontier Barrier diffs detect modifications to pre-frontier untracked files.
  const [stashRes, untrackedRes] = await Promise.all([
    runGit(cwd, ["stash", "create", "spec-harness-checkpoint"]),
    runGit(cwd, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ]);
  const stashTreeSha = stashRes.ok && stashRes.stdout.trim() ? stashRes.stdout.trim() : null;
  const untrackedFiles = untrackedRes.ok
    ? splitNulDelimited(untrackedRes.stdout).map((p) => p.replace(/\\/g, "/"))
    : [];
  const untrackedHashes: Record<string, string> = {};
  if (untrackedFiles.length > 0) {
    try {
      const repoRootReal = realpathSync(path.resolve(cwd));
      for (const rel of untrackedFiles) {
        const h = hashUntrackedFileSafe(repoRootReal, rel);
        if (h) untrackedHashes[rel] = h;
      }
    } catch {
      // Best-effort hash capture
    }
  }

  return {
    ok: true,
    headSha: info.headSha,
    stashTreeSha,
    branchName: info.branch,
    untrackedFiles,
    untrackedHashes,
    error: null,
  };
}

export async function rollbackCheckpoint(params: {
  readonly cwd: string;
  readonly headSha: string;
  readonly stashTreeSha: string | null;
  readonly preserveUntrackedFiles?: readonly string[];
}): Promise<{
  readonly ok: boolean;
  readonly restoredHeadSha: string | null;
  readonly error: string | null;
}> {
  const resetRes = await runGit(params.cwd, ["reset", "--hard", params.headSha]);
  if (!resetRes.ok) {
    return {
      ok: false,
      restoredHeadSha: null,
      error: `git reset --hard failed: ${resetRes.stderr}`,
    };
  }

  // Safely remove ONLY untracked files created after the checkpoint, preserving pre-existing user files.
  const preserve = new Set(
    (params.preserveUntrackedFiles ?? []).map((p) => p.replace(/\\/g, "/")),
  );
  const currentUntracked = await runGit(params.cwd, [
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);
  if (currentUntracked.ok) {
    const repoRoot = path.resolve(params.cwd);
    for (const rel of currentUntracked.stdout.split(/\r?\n/)) {
      const cleanRel = rel.trim();
      if (!cleanRel) continue;
      if (preserve.has(cleanRel.replace(/\\/g, "/"))) continue;
      const absTarget = path.resolve(repoRoot, cleanRel);
      if (
        absTarget !== repoRoot &&
        absTarget.startsWith(`${repoRoot}${path.sep}`) &&
        existsSync(absTarget)
      ) {
        rmSync(absTarget, { recursive: true, force: true });
      }
    }
  }

  if (params.stashTreeSha) {
    const applyRes = await runGit(params.cwd, ["stash", "apply", "--index", params.stashTreeSha]);
    if (!applyRes.ok) {
      const fallback = await runGit(params.cwd, ["stash", "apply", params.stashTreeSha]);
      if (!fallback.ok) {
        return {
          ok: false,
          restoredHeadSha: params.headSha,
          error: `Reset to ${params.headSha} succeeded, but restoring pre-wave dirty tree failed: ${fallback.stderr}`,
        };
      }
    }
  }

  const headRes = await runGit(params.cwd, ["rev-parse", "HEAD"]);
  return {
    ok: true,
    restoredHeadSha: headRes.ok ? headRes.stdout.trim() : params.headSha,
    error: null,
  };
}

export async function readWorkspaceDiff(params: {
  readonly cwd: string;
  readonly baseSha?: string | null;
  readonly maxBytes?: number;
  readonly scopeFilter?: readonly string[];
  readonly ignoreUntrackedHashes?: Readonly<Record<string, string>>;
}): Promise<{
  readonly baseSha: string | null;
  readonly headSha: string | null;
  readonly stat: string;
  readonly statusShort: string;
  readonly changedFiles: string[];
  readonly deletedFiles: string[];
  readonly untrackedFiles: string[];
  readonly addedLines: number;
  readonly deletedLines: number;
  readonly baseRefInvalid: boolean;
  readonly lineMetricsIncomplete: boolean;
  readonly unifiedDiff: string;
  readonly truncated: boolean;
}> {
  const maxBytes = params.maxBytes ?? 120_000;
  const scopeFilter = params.scopeFilter?.map((s) => s.trim()).filter(Boolean) ?? [];
  const hasScopeFilter = scopeFilter.length > 0;
  const ignoreUntracked = params.ignoreUntrackedHashes ?? null;
  const info = await inspectGitWorkspace(params.cwd);
  if (!info.isGit) {
    return {
      baseSha: null,
      headSha: null,
      stat: "",
      statusShort: "",
      changedFiles: [],
      deletedFiles: [],
      untrackedFiles: [],
      addedLines: 0,
      deletedLines: 0,
      baseRefInvalid: false,
      lineMetricsIncomplete: false,
      unifiedDiff: "",
      truncated: false,
    };
  }

  const explicitBaseRef = params.baseSha?.trim() || null;
  const ref = explicitBaseRef || info.headSha;
  const statArgs = ref ? ["diff", "--stat", ref] : ["diff", "--stat"];
  const nameStatusArgs = ref ? ["diff", "-z", "--name-status", ref] : ["diff", "-z", "--name-status"];
  const numstatArgs = ref ? ["diff", "-z", "--numstat", ref] : ["diff", "-z", "--numstat"];

  const [statusRes, statRes, nameStatusRes, numstatRes, untrackedRes] = await Promise.all([
    runGit(params.cwd, ["status", "--short"]),
    runGit(params.cwd, statArgs),
    runGit(params.cwd, nameStatusArgs),
    runGit(params.cwd, numstatArgs),
    runGit(params.cwd, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ]);

  let baseRefInvalid = Boolean(
    explicitBaseRef && (!nameStatusRes.ok || !statRes.ok || !numstatRes.ok),
  );

  let addedLines = 0;
  let deletedLines = 0;
  if (numstatRes.ok && numstatRes.stdout) {
    // Parse NUL-delimited `git diff -z --numstat`:
    //   Normal entry: `<add>\t<del>\t<path>\0`
    //   Rename/copy:  `<add>\t<del>\t\0<oldPath>\0<newPath>\0`
    const rawParts = numstatRes.stdout.split("\0");
    for (let i = 0; i < rawParts.length; ) {
      const head = rawParts[i] ?? "";
      if (!head) {
        i += 1;
        continue;
      }
      const tab1 = head.indexOf("\t");
      const tab2 = tab1 >= 0 ? head.indexOf("\t", tab1 + 1) : -1;
      if (tab1 < 0 || tab2 < 0) {
        i += 1;
        continue;
      }
      const addRaw = head.slice(0, tab1);
      const delRaw = head.slice(tab1 + 1, tab2);
      const inlinePath = head.slice(tab2 + 1);
      let filePath = inlinePath;
      let oldPath = "";
      if (inlinePath.length === 0) {
        oldPath = rawParts[i + 1] ?? "";
        filePath = rawParts[i + 2] ?? "";
        i += 3;
      } else {
        i += 1;
      }
      const normPath = filePath.replace(/\\/g, "/");
      const normOld = oldPath.replace(/\\/g, "/");
      if (
        hasScopeFilter &&
        !(
          (normPath && matchesAnyGlob(normPath, scopeFilter)) ||
          (normOld && matchesAnyGlob(normOld, scopeFilter))
        )
      ) {
        continue;
      }
      const addNum = Number.parseInt(addRaw, 10);
      const delNum = Number.parseInt(delRaw, 10);
      if (Number.isFinite(addNum) && addNum > 0) addedLines += addNum;
      if (Number.isFinite(delNum) && delNum > 0) deletedLines += delNum;
    }
  }

  const changedFiles = new Set<string>();
  const deletedFiles = new Set<string>();
  const matchedTrackedFiles: string[] = [];

  // Parse NUL-delimited `git diff -z --name-status` cleanly (handles spaces/quotes/renames).
  const tokens = splitNulDelimited(nameStatusRes.stdout);
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i] ?? "";
    if (!status) {
      i += 1;
      continue;
    }
    const isRenameOrCopy = status.startsWith("R") || status.startsWith("C");
    const filePath = isRenameOrCopy ? (tokens[i + 2] ?? "") : (tokens[i + 1] ?? "");
    const oldPath = isRenameOrCopy ? (tokens[i + 1] ?? "") : "";
    i += isRenameOrCopy ? 3 : 2;
    if (filePath) {
      const normPath = filePath.replace(/\\/g, "/");
      if (!hasScopeFilter || matchesAnyGlob(normPath, scopeFilter)) {
        changedFiles.add(normPath);
        matchedTrackedFiles.push(filePath);
        if (status.startsWith("D")) {
          deletedFiles.add(normPath);
        }
      }
    }
    if (isRenameOrCopy && oldPath) {
      // P1-R3-4: Include rename/copy source in changedFiles (for out-of-scope checks) without
      // polluting deletedFiles so renaming a test file (`git mv`) never triggers `test-file-deleted`.
      const normOld = oldPath.replace(/\\/g, "/");
      if (!hasScopeFilter || matchesAnyGlob(normOld, scopeFilter)) {
        changedFiles.add(normOld);
        matchedTrackedFiles.push(oldPath);
      }
    }
  }

  const repoRootReal = realpathSync(path.resolve(params.cwd));
  const rawUntracked = splitNulDelimited(untrackedRes.stdout);
  const currentUntrackedSet = new Set<string>();
  const untrackedFiles: string[] = [];
  for (const rawRel of rawUntracked) {
    const norm = rawRel.replace(/\\/g, "/");
    currentUntrackedSet.add(norm);
    if (hasScopeFilter && !matchesAnyGlob(norm, scopeFilter)) {
      continue;
    }
    if (ignoreUntracked && Object.hasOwn(ignoreUntracked, norm)) {
      const currentHash = hashUntrackedFileSafe(repoRootReal, rawRel);
      const expectedHash = ignoreUntracked[norm];
      if (expectedHash !== undefined && untrackedHashMatches(expectedHash, currentHash)) {
        // Untracked file existed before the frontier and has not been modified since.
        continue;
      }
    }
    changedFiles.add(norm);
    untrackedFiles.push(rawRel);
  }

  // P1-R2-1 & P2-3: Detect pre-frontier/prev-round untracked files that were deleted (or mutated
  // outside `ls-files --others`) so Frontier Barrier Diff Guard and incremental re-verification
  // NEVER miss deleted untracked files.
  const deletedPreUntracked: string[] = [];
  if (ignoreUntracked) {
    for (const [preNorm, preHash] of Object.entries(ignoreUntracked)) {
      if (currentUntrackedSet.has(preNorm)) continue;
      if (hasScopeFilter && !matchesAnyGlob(preNorm, scopeFilter)) {
        continue;
      }
      if (changedFiles.has(preNorm)) continue;
      const absTarget = path.resolve(repoRootReal, preNorm);
      const insideRoot =
        absTarget !== repoRootReal &&
        absTarget.startsWith(`${repoRootReal}${path.sep}`) &&
        !hasSymlinkParentUnderRoot(repoRootReal, absTarget);
      let stillExists = false;
      if (insideRoot) {
        try {
          lstatSync(absTarget);
          stillExists = true;
        } catch {
          stillExists = false;
        }
      }
      if (!stillExists) {
        changedFiles.add(preNorm);
        deletedFiles.add(preNorm);
        deletedPreUntracked.push(preNorm);
      } else {
        const currentHash = hashUntrackedFileSafe(repoRootReal, preNorm);
        if (!untrackedHashMatches(preHash, currentHash)) {
          changedFiles.add(preNorm);
        }
      }
    }
  }

  // When `scopeFilter` is active, request git diff strictly for the matched paths so
  // large edits by concurrent sibling slices NEVER trigger false `diff-truncated` errors.
  let combinedDiff = "";
  if (hasScopeFilter) {
    if (matchedTrackedFiles.length > 0) {
      const uniqPaths = Array.from(new Set(matchedTrackedFiles));
      const scopedDiffArgs = ref
        ? ["diff", "--no-ext-diff", ref, "--", ...uniqPaths]
        : ["diff", "--no-ext-diff", "--", ...uniqPaths];
      const scopedDiffRes = await runGit(params.cwd, scopedDiffArgs);
      if (scopedDiffRes.ok) {
        combinedDiff = scopedDiffRes.stdout;
      } else if (explicitBaseRef) {
        baseRefInvalid = true;
      }
    }
  } else {
    const diffArgs = ref ? ["diff", "--no-ext-diff", ref] : ["diff", "--no-ext-diff"];
    const diffRes = await runGit(params.cwd, diffArgs);
    if (diffRes.ok) {
      combinedDiff = diffRes.stdout;
    } else if (explicitBaseRef) {
      baseRefInvalid = true;
    }
  }

  // Synthesize deletion hunks for deleted pre-existing untracked files so inline incremental
  // review prompts always surface deletions that `git diff <stashTree>` cannot see.
  for (const norm of deletedPreUntracked.sort()) {
    const delHunk = [
      `diff --git a/${norm} b/${norm}`,
      `deleted file mode 100644`,
      `--- a/${norm}`,
      `+++ /dev/null`,
      `@@ -1,0 +0,0 @@`,
      `-(pre-existing untracked file deleted)`,
    ].join("\n");
    combinedDiff = combinedDiff ? `${combinedDiff}\n${delHunk}` : delHunk;
  }

  // Synthesize unified diff sections for newly added/modified untracked text files so
  // Anti-Goodhart content rules (test-skip, threshold-downgrade, custom rules) cannot be bypassed,
  // and accumulate exact untracked addedLines (no trailing-newline inflation, large text counted).
  let truncated = baseRefInvalid;
  let lineMetricsIncomplete = baseRefInvalid;
  let diffByteLen = Buffer.byteLength(combinedDiff, "utf8");
  for (const rel of untrackedFiles) {
    const absPath = path.resolve(repoRootReal, rel);
    if (
      !absPath.startsWith(`${repoRootReal}${path.sep}`) ||
      hasSymlinkParentUnderRoot(repoRootReal, absPath) ||
      !existsSync(absPath)
    ) {
      continue;
    }
    try {
      const lst = lstatSync(absPath);
      if (lst.isSymbolicLink() || !lst.isFile()) continue;
      const st = statSync(absPath);
      if (!st.isFile()) continue;
      if (st.size > 128_000) {
        // Count exact lines up to 4 MiB for large text files while skipping binary assets.
        const counted = countBufferTextLines(absPath, st.size);
        if (!counted.isBinary) {
          truncated = true;
          addedLines += counted.lines;
          if (counted.incomplete) lineMetricsIncomplete = true;
        }
        continue;
      }
      const buf = readFileSync(absPath);
      // Skip binary files containing NUL bytes
      if (buf.includes(0)) continue;
      const content = buf.toString("utf8");
      const exactLineCount = countTextLines(content);
      addedLines += exactLineCount;
      if (diffByteLen >= maxBytes) {
        truncated = true;
        continue;
      }
      const rawLines = content.length === 0 ? [] : content.replace(/\r?\n$/, "").split(/\r?\n/);
      const norm = rel.replace(/\\/g, "/");
      const hunk = [
        `diff --git a/${norm} b/${norm}`,
        `new file mode 100644`,
        `--- /dev/null`,
        `+++ b/${norm}`,
        `@@ -0,0 +1,${rawLines.length} @@`,
        ...rawLines.map((l) => `+${l}`),
      ].join("\n");
      combinedDiff = combinedDiff ? `${combinedDiff}\n${hunk}` : hunk;
      diffByteLen = Buffer.byteLength(combinedDiff, "utf8");
    } catch {
      // Ignore unreadable file
    }
  }

  let unifiedDiff = combinedDiff;
  if (Buffer.byteLength(unifiedDiff, "utf8") > maxBytes) {
    unifiedDiff = Buffer.from(unifiedDiff, "utf8").subarray(0, maxBytes).toString("utf8");
    truncated = true;
  }

  return {
    baseSha: ref ?? null,
    headSha: info.headSha,
    stat: statRes.stdout.trim(),
    statusShort: statusRes.stdout.trim(),
    changedFiles: Array.from(changedFiles).sort(),
    deletedFiles: Array.from(deletedFiles).sort(),
    untrackedFiles: untrackedFiles.map((p) => p.replace(/\\/g, "/")).sort(),
    addedLines,
    deletedLines,
    baseRefInvalid,
    lineMetricsIncomplete,
    unifiedDiff,
    truncated,
  };
}

async function validateSquashPreconditions(params: {
  readonly cwd: string;
  readonly baseSha: string;
  readonly expectedBranch?: string | null;
  readonly runId?: string | null;
}): Promise<{
  readonly ok: boolean;
  readonly preHead: string | null;
  readonly needsSquash: boolean;
  readonly error: string | null;
}> {
  const targetBase = params.baseSha.trim();
  if (!/^[0-9a-f]{7,40}$/i.test(targetBase)) {
    return {
      ok: false,
      preHead: null,
      needsSquash: false,
      error: `Invalid squashToBaseSha: ${targetBase}`,
    };
  }
  const info = await inspectGitWorkspace(params.cwd);
  if (!info.isGit || !info.headSha) {
    return {
      ok: false,
      preHead: null,
      needsSquash: false,
      error: "Workspace is not a Git repository with a valid HEAD.",
    };
  }
  const preHead = info.headSha;
  const expectedBranch = params.expectedBranch?.trim() || null;
  if (
    expectedBranch &&
    expectedBranch !== "HEAD" &&
    info.branch &&
    info.branch !== expectedBranch
  ) {
    return {
      ok: false,
      preHead,
      needsSquash: false,
      error: `Refusing to squash/unwind WIP commits: workspace branch changed from "${expectedBranch}" to "${info.branch}".`,
    };
  }

  if (preHead === targetBase) {
    return { ok: true, preHead, needsSquash: false, error: null };
  }

  const ancestorCheck = await runGit(params.cwd, [
    "merge-base",
    "--is-ancestor",
    targetBase,
    "HEAD",
  ]);
  if (!ancestorCheck.ok) {
    return {
      ok: false,
      preHead,
      needsSquash: false,
      error: `Refusing to squash: baseSha ${targetBase} is not an ancestor of HEAD.`,
    };
  }

  // Provenance check (P1-9 + P2-R2-3 + P2-R3-1): verify EVERY commit in targetBase..HEAD
  // carries an exact line-anchored `Spec-Harness-Run: <runId>` trailer (with narrow pre-trailer
  // migration heuristic for legacy runs anchored by `[run:<runId>]` or trailerless legacy ranges).
  const runId = params.runId?.trim() || null;
  if (runId) {
    const logRes = await runGit(params.cwd, [
      "log",
      "--format=%H%x00%B%x1e",
      `${targetBase}..HEAD`,
    ]);
    if (!logRes.ok) {
      return {
        ok: false,
        preHead,
        needsSquash: false,
        error: `Failed to verify commit provenance between ${targetBase}..HEAD: ${logRes.stderr}`,
      };
    }
    const parsedCommits = logRes.stdout
      .split("\x1e")
      .map((e) => e.trim())
      .filter(Boolean)
      .map((entry) => {
        const sepIdx = entry.indexOf("\0");
        const sha = sepIdx >= 0 ? entry.slice(0, sepIdx).trim() : entry.slice(0, 12);
        const body = sepIdx >= 0 ? entry.slice(sepIdx + 1) : "";
        return { sha, body, kind: classifyCommitProvenance(body, runId) };
      });
    const hasRunBoundAnchor = parsedCommits.some((c) => c.kind === "exact");
    const hasLegacyUntagged = parsedCommits.some((c) => c.kind === "legacy_untagged");
    for (const c of parsedCommits) {
      if (c.kind === "foreign") {
        return {
          ok: false,
          preHead,
          needsSquash: false,
          error: `Refusing to squash: commit ${c.sha.slice(0, 10)} between ${targetBase.slice(0, 8)}..HEAD was not created by Spec Harness run ${runId}. Resolve manually or commit without squash.`,
        };
      }
    }
    // P2-R3-1: Require at least one runId-bound anchor (`Spec-Harness-Run: <runId>` or
    // legacy `[run:<runId>]` WIP foundation commit) whenever legacy untagged slice/merge
    // commits appear in the range so arbitrary unrelated subjects cannot be folded.
    if (hasLegacyUntagged && !hasRunBoundAnchor) {
      const firstLegacy = parsedCommits.find((c) => c.kind === "legacy_untagged");
      return {
        ok: false,
        preHead,
        needsSquash: false,
        error: `Refusing to squash: legacy commit ${firstLegacy?.sha.slice(0, 10) ?? "HEAD"} between ${targetBase.slice(0, 8)}..HEAD has no runId-bound provenance anchor for Spec Harness run ${runId}. Resolve manually or commit without squash.`,
      };
    }
  }

  return { ok: true, preHead, needsSquash: true, error: null };
}

export async function checkCommitReady(params: {
  readonly cwd: string;
  readonly squashToBaseSha?: string | null;
  readonly expectedBranch?: string | null;
  readonly runId?: string | null;
}): Promise<{ readonly ok: boolean; readonly error: string | null }> {
  const statusRes = await runGit(params.cwd, ["status", "--porcelain=v1", "-z"]);
  if (!statusRes.ok) {
    return { ok: false, error: statusRes.stderr };
  }
  const targetBase = params.squashToBaseSha?.trim() || null;
  if (targetBase) {
    const check = await validateSquashPreconditions({
      cwd: params.cwd,
      baseSha: targetBase,
      expectedBranch: params.expectedBranch,
      runId: params.runId,
    });
    if (!check.ok) {
      return { ok: false, error: check.error };
    }
  } else if (params.expectedBranch?.trim()) {
    const branchInfo = await inspectGitWorkspace(params.cwd, {
      expectedBranch: params.expectedBranch,
    });
    if (branchInfo.isGit && branchInfo.branchMatches === false) {
      return {
        ok: false,
        error: `Refusing commit: workspace branch changed from "${params.expectedBranch.trim()}" to "${branchInfo.branch ?? "<detached>"}".`,
      };
    }
  }
  return { ok: true, error: null };
}

/**
 * Unwinds intermediate Harness WIP/merge commits back to `baseSha` without creating a final
 * commit (used when `autoCommitOnArchive: false` and `wipCommitCount > 0`), leaving all
 * workspace edits intact as unstaged changes on the user's branch.
 */
export async function unwindWipCommitsToBase(params: {
  readonly cwd: string;
  readonly baseSha: string;
  readonly expectedBranch?: string | null;
  readonly runId?: string | null;
}): Promise<{
  readonly ok: boolean;
  readonly restoredSha: string | null;
  readonly unwound: boolean;
  readonly error: string | null;
}> {
  const check = await validateSquashPreconditions({
    cwd: params.cwd,
    baseSha: params.baseSha,
    expectedBranch: params.expectedBranch,
    runId: params.runId,
  });
  if (!check.ok) {
    return { ok: false, restoredSha: check.preHead, unwound: false, error: check.error };
  }
  if (!check.needsSquash) {
    return { ok: true, restoredSha: check.preHead, unwound: false, error: null };
  }
  // Mixed reset moves HEAD to baseSha and unstages index while preserving working tree files 100%.
  const resetRes = await runGit(params.cwd, ["reset", "--mixed", params.baseSha.trim()]);
  if (!resetRes.ok) {
    return {
      ok: false,
      restoredSha: check.preHead,
      unwound: false,
      error: `git reset --mixed ${params.baseSha} failed: ${resetRes.stderr}`,
    };
  }
  return { ok: true, restoredSha: params.baseSha.trim(), unwound: true, error: null };
}

/**
 * Performs a strictly LOCAL git commit. Never touches remotes or executes `git push`.
 * When `squashToBaseSha` is provided, verifies branch identity + commit provenance
 * (`Spec-Harness-Run` trailer when `runId` is given) before soft-resetting and creating
 * a single clean local commit — restoring HEAD if commit fails.
 */
export async function localCommitOnly(params: {
  readonly cwd: string;
  readonly message: string;
  readonly squashToBaseSha?: string | null;
  readonly expectedBranch?: string | null;
  readonly runId?: string | null;
}): Promise<{
  readonly ok: boolean;
  readonly commitSha: string | null;
  readonly nothingToCommit: boolean;
  readonly squashed: boolean;
  readonly error: string | null;
}> {
  const statusRes = await runGit(params.cwd, ["status", "--porcelain=v1", "-z"]);
  if (!statusRes.ok) {
    return {
      ok: false,
      commitSha: null,
      nothingToCommit: false,
      squashed: false,
      error: statusRes.stderr,
    };
  }

  const preHeadRes = await runGit(params.cwd, ["rev-parse", "HEAD"]);
  const preHead = preHeadRes.ok ? preHeadRes.stdout.trim() : null;
  const targetBase = params.squashToBaseSha?.trim() || null;

  let shouldSquash = false;
  if (targetBase) {
    const check = await validateSquashPreconditions({
      cwd: params.cwd,
      baseSha: targetBase,
      expectedBranch: params.expectedBranch,
      runId: params.runId,
    });
    if (!check.ok) {
      return {
        ok: false,
        commitSha: preHead,
        nothingToCommit: false,
        squashed: false,
        error: check.error,
      };
    }
    shouldSquash = check.needsSquash;
  } else if (params.expectedBranch?.trim()) {
    const branchInfo = await inspectGitWorkspace(params.cwd, {
      expectedBranch: params.expectedBranch,
    });
    if (branchInfo.isGit && branchInfo.branchMatches === false) {
      return {
        ok: false,
        commitSha: preHead,
        nothingToCommit: false,
        squashed: false,
        error: `Refusing commit: workspace branch changed from "${params.expectedBranch.trim()}" to "${branchInfo.branch ?? "<detached>"}".`,
      };
    }
  }

  if (!shouldSquash && countPorcelainZEntries(statusRes.stdout) === 0) {
    return {
      ok: true,
      commitSha: preHead,
      nothingToCommit: true,
      squashed: false,
      error: null,
    };
  }

  if (shouldSquash && targetBase) {
    const softReset = await runGit(params.cwd, ["reset", "--soft", targetBase]);
    if (!softReset.ok) {
      return {
        ok: false,
        commitSha: preHead,
        nothingToCommit: false,
        squashed: false,
        error: `git reset --soft ${targetBase} failed: ${softReset.stderr}`,
      };
    }
  }

  const restorePreHeadIfSquashed = async (): Promise<void> => {
    if (shouldSquash && preHead) {
      await runGit(params.cwd, ["reset", "--soft", preHead]);
    }
  };

  const addRes = await runGit(params.cwd, ["add", "-A"]);
  if (!addRes.ok) {
    await restorePreHeadIfSquashed();
    return {
      ok: false,
      commitSha: preHead,
      nothingToCommit: false,
      squashed: false,
      error: `git add -A failed: ${addRes.stderr}`,
    };
  }

  const stagedStatus = await runGit(params.cwd, ["diff", "-z", "--cached", "--name-only"]);
  if (stagedStatus.ok && splitNulDelimited(stagedStatus.stdout).length === 0) {
    if (shouldSquash) {
      const headAfter = await runGit(params.cwd, ["rev-parse", "HEAD"]);
      return {
        ok: true,
        commitSha: headAfter.ok ? headAfter.stdout.trim() : targetBase,
        nothingToCommit: true,
        squashed: true,
        error: null,
      };
    }
    return {
      ok: true,
      commitSha: preHead,
      nothingToCommit: true,
      squashed: false,
      error: null,
    };
  }

  const finalMessage =
    !shouldSquash && params.runId
      ? appendHarnessRunTrailer(params.message, params.runId)
      : params.message;
  const commitRes = await runGit(params.cwd, ["commit", "-m", finalMessage]);
  if (!commitRes.ok) {
    await restorePreHeadIfSquashed();
    return {
      ok: false,
      commitSha: preHead,
      nothingToCommit: false,
      squashed: false,
      error: `git commit failed: ${commitRes.stderr || commitRes.stdout}`,
    };
  }

  const head = await runGit(params.cwd, ["rev-parse", "HEAD"]);
  return {
    ok: true,
    commitSha: head.ok ? head.stdout.trim() : null,
    nothingToCommit: false,
    squashed: shouldSquash,
    error: null,
  };
}

/**
 * Surgically restores ONLY files matching `allowedScope` back to `baseRef` (default HEAD)
 * and removes newly created staged-new/untracked files & symlinks inside `allowedScope`
 * (preserving pre-existing untracked files and NEVER touching sibling slices' files).
 */
export async function restoreScopedFiles(params: {
  readonly cwd: string;
  readonly baseRef?: string | null;
  readonly allowedScope: readonly string[];
  readonly preserveUntrackedFiles?: readonly string[];
}): Promise<{
  readonly ok: boolean;
  readonly restoredFiles: string[];
  readonly removedUntrackedFiles: string[];
  readonly error: string | null;
}> {
  const scope = params.allowedScope.map((s) => s.trim()).filter(Boolean);
  if (scope.length === 0) {
    return {
      ok: false,
      restoredFiles: [],
      removedUntrackedFiles: [],
      error: "Refusing surgical restore with empty allowedScope.",
    };
  }
  const ref = params.baseRef?.trim() || "HEAD";
  if (ref.startsWith("-")) {
    return {
      ok: false,
      restoredFiles: [],
      removedUntrackedFiles: [],
      error: `Invalid baseRef: ${ref}`,
    };
  }

  const [dirtyTrackedRes, stagedTrackedRes, untrackedRes] = await Promise.all([
    runGit(params.cwd, ["diff", "-z", "--name-only", ref]),
    runGit(params.cwd, ["diff", "-z", "--cached", "--name-only"]),
    runGit(params.cwd, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ]);
  if (!dirtyTrackedRes.ok) {
    return {
      ok: false,
      restoredFiles: [],
      removedUntrackedFiles: [],
      error: `Failed to inspect tracked diffs against ${ref}: ${dirtyTrackedRes.stderr}`,
    };
  }

  const matchedCandidates = new Set<string>();
  for (const raw of [dirtyTrackedRes.stdout, stagedTrackedRes.stdout]) {
    for (const rel of splitNulDelimited(raw)) {
      const norm = rel.replace(/\\/g, "/");
      if (matchesAnyGlob(norm, scope)) {
        matchedCandidates.add(rel);
      }
    }
  }

  const repoRootReal = realpathSync(path.resolve(params.cwd));
  const preserve = new Set(
    (params.preserveUntrackedFiles ?? []).map((p) => p.replace(/\\/g, "/")),
  );
  const restoredFiles: string[] = [];
  const removedUntrackedFiles: string[] = [];

  const candidateList = Array.from(matchedCandidates).sort();
  if (candidateList.length > 0) {
    // Partition candidates into files that exist in `ref` (can checkout) vs staged-new files (not in `ref`).
    const lsTreeRes = await runGit(params.cwd, [
      "ls-tree",
      "-z",
      "--name-only",
      "-r",
      ref,
      "--",
      ...candidateList,
    ]);
    if (!lsTreeRes.ok) {
      return {
        ok: false,
        restoredFiles: [],
        removedUntrackedFiles: [],
        error: `Failed to inspect tree ${ref}: ${lsTreeRes.stderr}`,
      };
    }
    const existingInRefSet = new Set(
      splitNulDelimited(lsTreeRes.stdout).map((p) => p.replace(/\\/g, "/")),
    );
    const toCheckout: string[] = [];
    const stagedNew: string[] = [];
    for (const rel of candidateList) {
      if (existingInRefSet.has(rel.replace(/\\/g, "/"))) {
        toCheckout.push(rel);
      } else {
        stagedNew.push(rel);
      }
    }

    if (stagedNew.length > 0) {
      const rmIndexRes = await runGit(params.cwd, [
        "rm",
        "-f",
        "--cached",
        "--ignore-unmatch",
        "--",
        ...stagedNew,
      ]);
      if (!rmIndexRes.ok) {
        return {
          ok: false,
          restoredFiles,
          removedUntrackedFiles,
          error: `Failed to unstage new scoped files: ${rmIndexRes.stderr}`,
        };
      }
      for (const rel of stagedNew) {
        const norm = rel.replace(/\\/g, "/");
        if (preserve.has(norm)) continue;
        const absTarget = path.resolve(repoRootReal, rel);
        if (
          absTarget === repoRootReal ||
          !absTarget.startsWith(`${repoRootReal}${path.sep}`) ||
          hasSymlinkParentUnderRoot(repoRootReal, absTarget)
        ) {
          continue;
        }
        try {
          const st = lstatSync(absTarget);
          if (st.isSymbolicLink()) {
            unlinkSync(absTarget);
          } else {
            rmSync(absTarget, { recursive: true, force: true });
          }
          removedUntrackedFiles.push(norm);
        } catch {
          // Ignore already-deleted paths
        }
      }
    }

    if (toCheckout.length > 0) {
      const checkoutRes = await runGit(params.cwd, ["checkout", ref, "--", ...toCheckout]);
      if (!checkoutRes.ok) {
        return {
          ok: false,
          restoredFiles,
          removedUntrackedFiles,
          error: `Scoped git checkout failed: ${checkoutRes.stderr}`,
        };
      }
      restoredFiles.push(...toCheckout.map((p) => p.replace(/\\/g, "/")));
    }
  }

  if (untrackedRes.ok) {
    for (const rel of splitNulDelimited(untrackedRes.stdout)) {
      const norm = rel.replace(/\\/g, "/");
      if (preserve.has(norm) || !matchesAnyGlob(norm, scope)) continue;
      const absTarget = path.resolve(repoRootReal, rel);
      if (
        absTarget === repoRootReal ||
        !absTarget.startsWith(`${repoRootReal}${path.sep}`) ||
        hasSymlinkParentUnderRoot(repoRootReal, absTarget)
      ) {
        continue;
      }
      try {
        const st = lstatSync(absTarget);
        if (st.isSymbolicLink()) {
          // Remove the symlink artifact itself without traversing or mutating its target.
          unlinkSync(absTarget);
        } else {
          rmSync(absTarget, { recursive: true, force: true });
        }
        removedUntrackedFiles.push(norm);
      } catch {
        // Ignore already-deleted paths
      }
    }
  }

  return {
    ok: true,
    restoredFiles,
    removedUntrackedFiles,
    error: null,
  };
}
