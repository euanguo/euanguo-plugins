import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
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

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function inspectGitWorkspace(cwd: string): Promise<{
  readonly exists: boolean;
  readonly isGit: boolean;
  readonly repositoryRoot: string | null;
  readonly commonDir: string | null;
  readonly remoteUrl: string | null;
  readonly branch: string | null;
  readonly headSha: string | null;
}> {
  if (!existsSync(cwd)) {
    return {
      exists: false,
      isGit: false,
      repositoryRoot: null,
      commonDir: null,
      remoteUrl: null,
      branch: null,
      headSha: null,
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

  return {
    exists: true,
    isGit: true,
    repositoryRoot,
    commonDir,
    remoteUrl: remoteRes.ok ? remoteRes.stdout.trim() || null : null,
    branch: branchRes.ok ? branchRes.stdout.trim() || null : null,
    headSha: headRes.ok ? headRes.stdout.trim() || null : null,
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
      statusHash: fallbackHash,
      diffHash: fallbackHash,
      combinedHash: fallbackHash,
    };
  }

  const [statusRes, diffRes] = await Promise.all([
    runGit(cwd, ["status", "--porcelain=v1", "-uall"]),
    info.headSha
      ? runGit(cwd, ["diff", "--no-ext-diff", "HEAD"])
      : runGit(cwd, ["diff", "--no-ext-diff"]),
  ]);

  const statusText = statusRes.stdout;
  const dirtyLines = statusText
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  const statusHash = sha256(statusText);
  const diffHash = sha256(diffRes.stdout);
  const combinedHash = sha256(
    `${info.headSha ?? "unborn"}::${statusHash}::${diffHash}`,
  );

  return {
    isGit: true,
    branch: info.branch,
    headSha: info.headSha,
    dirtyCount: dirtyLines.length,
    statusHash,
    diffHash,
    combinedHash,
  };
}

export async function createCheckpoint(cwd: string): Promise<{
  readonly ok: boolean;
  readonly headSha: string;
  readonly stashTreeSha: string | null;
  readonly branchName: string | null;
  readonly untrackedFiles: string[];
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
      error: info.isGit
        ? "Repository has no HEAD commit yet; create an initial commit to enable checkpoints."
        : "Workspace is not a Git repository.",
    };
  }

  // `git stash create` snapshots dirty tracked changes WITHOUT touching the tree or stash stack.
  // Also record pre-existing untracked files so rollback never deletes user files that existed pre-wave.
  const [stashRes, untrackedRes] = await Promise.all([
    runGit(cwd, ["stash", "create", "spec-harness-checkpoint"]),
    runGit(cwd, ["ls-files", "--others", "--exclude-standard"]),
  ]);
  const stashTreeSha = stashRes.ok && stashRes.stdout.trim() ? stashRes.stdout.trim() : null;
  const untrackedFiles = untrackedRes.ok
    ? untrackedRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
    : [];

  return {
    ok: true,
    headSha: info.headSha,
    stashTreeSha,
    branchName: info.branch,
    untrackedFiles,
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
}): Promise<{
  readonly baseSha: string | null;
  readonly headSha: string | null;
  readonly stat: string;
  readonly statusShort: string;
  readonly changedFiles: string[];
  readonly deletedFiles: string[];
  readonly unifiedDiff: string;
  readonly truncated: boolean;
}> {
  const maxBytes = params.maxBytes ?? 120_000;
  const info = await inspectGitWorkspace(params.cwd);
  if (!info.isGit) {
    return {
      baseSha: null,
      headSha: null,
      stat: "",
      statusShort: "",
      changedFiles: [],
      deletedFiles: [],
      unifiedDiff: "",
      truncated: false,
    };
  }

  const ref = params.baseSha?.trim() || info.headSha;
  const diffArgs = ref ? ["diff", "--no-ext-diff", ref] : ["diff", "--no-ext-diff"];
  const statArgs = ref ? ["diff", "--stat", ref] : ["diff", "--stat"];
  const nameStatusArgs = ref ? ["diff", "--name-status", ref] : ["diff", "--name-status"];

  const [statusRes, statRes, nameStatusRes, diffRes, untrackedRes] = await Promise.all([
    runGit(params.cwd, ["status", "--short"]),
    runGit(params.cwd, statArgs),
    runGit(params.cwd, nameStatusArgs),
    runGit(params.cwd, diffArgs),
    runGit(params.cwd, ["ls-files", "--others", "--exclude-standard"]),
  ]);

  const changedFiles = new Set<string>();
  const deletedFiles = new Set<string>();

  for (const line of nameStatusRes.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\t");
    const status = parts[0] ?? "";
    const filePath = parts[parts.length - 1] ?? "";
    if (!filePath) continue;
    changedFiles.add(filePath);
    if (status.startsWith("D")) {
      deletedFiles.add(filePath);
    }
  }

  for (const line of untrackedRes.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) changedFiles.add(trimmed);
  }

  // Synthesize unified diff sections for newly added untracked text files so
  // Anti-Goodhart content rules (test-skip, threshold-downgrade, custom rules) cannot be bypassed.
  const untrackedFiles = untrackedRes.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let combinedDiff = diffRes.stdout;
  let truncated = false;
  const repoRoot = path.resolve(params.cwd);
  for (const rel of untrackedFiles) {
    if (Buffer.byteLength(combinedDiff, "utf8") >= maxBytes) {
      truncated = true;
      break;
    }
    const absPath = path.resolve(repoRoot, rel);
    if (!absPath.startsWith(`${repoRoot}${path.sep}`) || !existsSync(absPath)) continue;
    try {
      const st = statSync(absPath);
      if (!st.isFile()) continue;
      if (st.size > 128_000) {
        // Peek first 4KB: only flag Fail-Closed truncation for large text files, not binary assets.
        const fd = openSync(absPath, "r");
        try {
          const sample = Buffer.alloc(Math.min(4096, st.size));
          readSync(fd, sample, 0, sample.length, 0);
          if (!sample.includes(0)) {
            truncated = true;
          }
        } finally {
          closeSync(fd);
        }
        continue;
      }
      const buf = readFileSync(absPath);
      // Skip binary files containing NUL bytes
      if (buf.includes(0)) continue;
      const content = buf.toString("utf8");
      const lines = content.split(/\r?\n/);
      const hunk = [
        `diff --git a/${rel} b/${rel}`,
        `new file mode 100644`,
        `--- /dev/null`,
        `+++ b/${rel}`,
        `@@ -0,0 +1,${lines.length} @@`,
        ...lines.map((l) => `+${l}`),
      ].join("\n");
      combinedDiff = combinedDiff ? `${combinedDiff}\n${hunk}` : hunk;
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
    unifiedDiff,
    truncated,
  };
}

/**
 * Performs a strictly LOCAL git commit. Never touches remotes or executes `git push`.
 * When `squashToBaseSha` is provided and is a valid ancestor of HEAD (e.g. collapsing
 * intermediate wave WIP commits + slice merges at archive_commit), atomically soft-resets
 * to `squashToBaseSha` and creates a single clean local commit — restoring HEAD if commit fails.
 */
export async function localCommitOnly(params: {
  readonly cwd: string;
  readonly message: string;
  readonly squashToBaseSha?: string | null;
}): Promise<{
  readonly ok: boolean;
  readonly commitSha: string | null;
  readonly nothingToCommit: boolean;
  readonly squashed: boolean;
  readonly error: string | null;
}> {
  const statusRes = await runGit(params.cwd, ["status", "--porcelain=v1"]);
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
    if (!/^[0-9a-f]{7,40}$/i.test(targetBase)) {
      return {
        ok: false,
        commitSha: preHead,
        nothingToCommit: false,
        squashed: false,
        error: `Invalid squashToBaseSha: ${targetBase}`,
      };
    }
    if (preHead && preHead !== targetBase) {
      const ancestorCheck = await runGit(params.cwd, [
        "merge-base",
        "--is-ancestor",
        targetBase,
        "HEAD",
      ]);
      if (!ancestorCheck.ok) {
        return {
          ok: false,
          commitSha: preHead,
          nothingToCommit: false,
          squashed: false,
          error: `Refusing to squash: baseSha ${targetBase} is not an ancestor of HEAD.`,
        };
      }
      shouldSquash = true;
    }
  }

  if (!shouldSquash && !statusRes.stdout.trim()) {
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

  const stagedStatus = await runGit(params.cwd, ["diff", "--cached", "--name-only"]);
  if (stagedStatus.ok && !stagedStatus.stdout.trim()) {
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

  const commitRes = await runGit(params.cwd, ["commit", "-m", params.message]);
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
 * and removes newly created untracked files inside `allowedScope` (preserving pre-existing
 * untracked files and NEVER touching sibling slices' files in shared-directory parallel mode).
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
    runGit(params.cwd, ["diff", "--name-only", ref]),
    runGit(params.cwd, ["diff", "--cached", "--name-only"]),
    runGit(params.cwd, ["ls-files", "--others", "--exclude-standard"]),
  ]);
  if (!dirtyTrackedRes.ok) {
    return {
      ok: false,
      restoredFiles: [],
      removedUntrackedFiles: [],
      error: `Failed to inspect tracked diffs against ${ref}: ${dirtyTrackedRes.stderr}`,
    };
  }

  const trackedSet = new Set<string>();
  for (const raw of [dirtyTrackedRes.stdout, stagedTrackedRes.stdout]) {
    for (const line of raw.split(/\r?\n/)) {
      const clean = line.trim();
      if (clean && matchesAnyGlob(clean, scope)) {
        trackedSet.add(clean);
      }
    }
  }

  const restoredFiles: string[] = [];
  const trackedList = Array.from(trackedSet).sort();
  if (trackedList.length > 0) {
    const checkoutRes = await runGit(params.cwd, ["checkout", ref, "--", ...trackedList]);
    if (!checkoutRes.ok) {
      return {
        ok: false,
        restoredFiles: [],
        removedUntrackedFiles: [],
        error: `Scoped git checkout failed: ${checkoutRes.stderr}`,
      };
    }
    restoredFiles.push(...trackedList);
  }

  const preserve = new Set(
    (params.preserveUntrackedFiles ?? []).map((p) => p.replace(/\\/g, "/")),
  );
  const removedUntrackedFiles: string[] = [];
  if (untrackedRes.ok) {
    const repoRootReal = realpathSync(path.resolve(params.cwd));
    for (const line of untrackedRes.stdout.split(/\r?\n/)) {
      const rel = line.trim();
      if (!rel) continue;
      const norm = rel.replace(/\\/g, "/");
      if (preserve.has(norm) || !matchesAnyGlob(norm, scope)) continue;
      const absTarget = path.resolve(repoRootReal, rel);
      if (absTarget === repoRootReal || !absTarget.startsWith(`${repoRootReal}${path.sep}`)) {
        continue;
      }
      try {
        const st = lstatSync(absTarget);
        if (st.isSymbolicLink()) continue;
        rmSync(absTarget, { recursive: true, force: true });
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
