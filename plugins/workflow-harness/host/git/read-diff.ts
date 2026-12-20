import { globMatches } from "../../lib/scope-glob.ts";
import { readRepoState } from "../support/repo-state.ts";
import { safeRelativePath } from "../support/fs-safe.ts";
import { requireGit, runGit } from "./run-git.ts";

/**
 * Bounded diff reads for agent inputs and delivery evidence.
 *
 * `run_base` and `last_checkpoint` resolve to host-recorded anchors, so the
 * server never has to pass a sha back just to read a diff. Untracked paths are
 * listed alongside the patch because a git diff cannot carry them.
 */

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_STAT_CHARS = 200_000;
const MAX_PATCH_CHARS = 4_000_000;
const MAX_FILES = 100_000;

export type DiffBase =
  | "run_base"
  | "last_checkpoint"
  | "head"
  | { readonly kind: "commit"; readonly sha: string };

export type DiffMode = "stat" | "indexed" | "inline";

export interface ReadDiffOptions {
  readonly repoPath: string;
  readonly base: DiffBase;
  /** Explicit anchor from the server; never silently fall back to HEAD. */
  readonly baseSha?: string | undefined;
  readonly mode: DiffMode;
  readonly scopes?: readonly string[] | undefined;
  readonly hostDataDir?: string | undefined;
}

export interface ReadDiffResult {
  readonly stat: string;
  readonly patch: string;
  readonly filesChanged: string[];
  readonly truncated: boolean;
}

function clip(text: string, limit: number): { text: string; clipped: boolean } {
  if (text.length <= limit) return { text, clipped: false };
  return { text: text.slice(0, limit), clipped: true };
}

async function commitExists(cwd: string, sha: string): Promise<boolean> {
  const result = await runGit({
    cwd,
    args: ["cat-file", "-e", `${sha}^{commit}`],
    timeoutMs: 15_000,
  });
  return result.ok;
}

export async function resolveDiffBaseSha(
  cwd: string,
  options: {
    readonly base: DiffBase;
    readonly baseSha?: string | undefined;
    readonly hostDataDir?: string | undefined;
  },
): Promise<string> {
  if (options.baseSha !== undefined) {
    if (!(await commitExists(cwd, options.baseSha))) {
      throw new Error(`INVALID_BASE: ${options.baseSha} is not a commit`);
    }
    return options.baseSha;
  }
  if (typeof options.base === "object") {
    if (!(await commitExists(cwd, options.base.sha))) {
      throw new Error(`INVALID_BASE: ${options.base.sha} is not a commit`);
    }
    return options.base.sha;
  }

  const headResult = await runGit({ cwd, args: ["rev-parse", "HEAD"] });
  const headSha = headResult.ok ? headResult.stdout.trim() : "";
  if (options.base === "head") {
    return headSha.length > 0 ? headSha : EMPTY_TREE_SHA;
  }

  const state =
    options.hostDataDir === undefined
      ? {}
      : readRepoState(options.hostDataDir, cwd);
  const anchor =
    options.base === "run_base" ? state.runBaseSha : state.checkpointSha;
  if (anchor === undefined) {
    throw new Error(`DIFF_ANCHOR_MISSING: ${options.base} has no recorded commit`);
  }
  if (!(await commitExists(cwd, anchor))) {
    throw new Error(`INVALID_BASE: ${anchor} is not a commit`);
  }
  return anchor;
}

function pathspecArgs(scopes: readonly string[] | undefined): string[] {
  const cleaned = (scopes ?? [])
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  return cleaned.length === 0 ? [] : ["--", ...cleaned];
}

export async function readDiff(options: ReadDiffOptions): Promise<ReadDiffResult> {
  const baseSha = await resolveDiffBaseSha(options.repoPath, options);
  const pathspec = pathspecArgs(options.scopes);

  const [statResult, namesResult, untrackedResult] = await Promise.all([
    requireGit(
      {
        cwd: options.repoPath,
        args: ["diff", "--stat", baseSha, ...pathspec],
        timeoutMs: 120_000,
      },
      "git diff --stat",
    ),
    requireGit(
      {
        cwd: options.repoPath,
        args: ["diff", "--name-only", "-z", "--no-renames", baseSha, ...pathspec],
        timeoutMs: 120_000,
      },
      "git diff --name-only",
    ),
    runGit({
      cwd: options.repoPath,
      args: ["ls-files", "-z", "--others", "--exclude-standard", ...pathspec],
      timeoutMs: 60_000,
    }),
  ]);

  const scopes = options.scopes ?? [];
  const files = new Set<string>();
  for (const raw of namesResult.stdout.split("\u0000")) {
    const relative = safeRelativePath(raw);
    if (relative !== null) files.add(relative);
  }
  if (untrackedResult.ok) {
    for (const raw of untrackedResult.stdout.split("\u0000")) {
      const relative = safeRelativePath(raw);
      if (relative === null) continue;
      if (scopes.length > 0 && !scopes.some((scope) => globMatches(scope, relative))) {
        continue;
      }
      files.add(relative);
    }
  }

  const statClip = clip(statResult.stdout, MAX_STAT_CHARS);
  let patch = "";
  let patchClipped = false;
  if (options.mode !== "stat") {
    const patchArgs =
      options.mode === "indexed"
        ? ["diff", "--cached", baseSha, ...pathspec]
        : ["diff", baseSha, ...pathspec];
    const patchResult = await runGit({
      cwd: options.repoPath,
      args: patchArgs,
      timeoutMs: 180_000,
    });
    const patchClip = clip(patchResult.stdout, MAX_PATCH_CHARS);
    patch = patchClip.text;
    patchClipped = patchClip.clipped;
  }

  const sorted = [...files].sort();
  const fileClip = sorted.slice(0, MAX_FILES);

  return {
    stat: statClip.text,
    patch,
    filesChanged: fileClip,
    truncated: statClip.clipped || patchClipped || sorted.length > MAX_FILES,
  };
}

/** Pure content-tree diff between two immutable tree SHAs (incremental review). */
export async function readTreeDiff(input: {
  readonly repoPath: string;
  readonly fromTreeSha: string;
  readonly toTreeSha: string;
}): Promise<ReadDiffResult> {
  const range = [input.fromTreeSha, input.toTreeSha];
  const [statResult, namesResult, patchResult] = await Promise.all([
    requireGit(
      { cwd: input.repoPath, args: ["diff", "--stat", ...range], timeoutMs: 120_000 },
      "git diff --stat",
    ),
    requireGit(
      { cwd: input.repoPath, args: ["diff", "--name-only", "-z", "--no-renames", ...range], timeoutMs: 120_000 },
      "git diff --name-only",
    ),
    runGit({
      cwd: input.repoPath,
      args: ["diff", "--no-ext-diff", ...range],
      timeoutMs: 180_000,
    }),
  ]);
  const files = new Set<string>();
  for (const raw of namesResult.stdout.split("\u0000")) {
    const relative = safeRelativePath(raw);
    if (relative !== null) files.add(relative);
  }
  const sorted = [...files].sort();
  const statClip = clip(statResult.stdout, MAX_STAT_CHARS);
  const patchClip = clip(patchResult.ok ? patchResult.stdout : "", MAX_PATCH_CHARS);
  return {
    stat: statClip.text,
    patch: patchClip.text,
    filesChanged: sorted.slice(0, MAX_FILES),
    truncated: statClip.clipped || patchClip.clipped || sorted.length > MAX_FILES,
  };
}

export { EMPTY_TREE_SHA };
