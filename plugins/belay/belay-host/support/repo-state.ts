import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { GitOperationKind } from "../../belay-core/domain/index.ts";
import { runGit } from "../git/run-git.ts";
import { writeFileAtomic } from "./fs-safe.ts";
import { sha256Hex } from "./hash.ts";

/**
 * Host-side git state checks and persistent run anchors.
 *
 * Detects in-progress git operations (merge/rebase/cherry-pick/revert/bisect/am)
 * via `<gitDir>` markers so destructive ops fail closed cleanly, and persists
 * local `baseSha` / `checkpointSha` anchors for diff resolution.
 */

const GIT_OBJECT_ID_RE = /^[0-9a-f]{7,64}$/iu;
const MAX_STATE_BYTES = 64 * 1024;

export interface RepoAnchors {
  readonly baseSha?: string;
  readonly checkpointSha?: string;
}

export type InProgressGitOpResult =
  | { readonly inProgress: false; readonly operation: null; readonly marker: null }
  | { readonly inProgress: true; readonly operation: GitOperationKind; readonly marker: string };

async function resolveGitDir(repoPath: string): Promise<string> {
  const res = await runGit({
    cwd: repoPath,
    subcommand: "rev-parse",
    args: ["--git-dir"],
  });
  return realpathSync(path.resolve(repoPath, res.stdout.trim()));
}

/**
 * Detects an active merge, rebase, cherry-pick, revert, bisect, or `git am`
 * state by inspecting `<gitDir>` markers.
 */
export async function detectInProgressGitOperation(
  repoPath: string,
): Promise<InProgressGitOpResult> {
  const gitDir = await resolveGitDir(repoPath);
  const directChecks: readonly { readonly marker: string; readonly operation: GitOperationKind }[] =
    [
      { marker: "MERGE_HEAD", operation: "merge" },
      { marker: "rebase-merge", operation: "rebase" },
      { marker: "REBASE_HEAD", operation: "rebase" },
      { marker: "CHERRY_PICK_HEAD", operation: "cherry_pick" },
      { marker: "REVERT_HEAD", operation: "revert" },
      { marker: "BISECT_LOG", operation: "bisect" },
    ];

  for (const check of directChecks) {
    if (existsSync(path.join(gitDir, check.marker))) {
      return { inProgress: true, operation: check.operation, marker: check.marker };
    }
  }

  const rebaseApplyDir = path.join(gitDir, "rebase-apply");
  if (existsSync(rebaseApplyDir)) {
    const isAm = existsSync(path.join(rebaseApplyDir, "applying"));
    return {
      inProgress: true,
      operation: isAm ? "am" : "rebase",
      marker: isAm ? "rebase-apply/applying" : "rebase-apply",
    };
  }

  return { inProgress: false, operation: null, marker: null };
}

/** Throws if the repository currently has an unfinished merge/rebase/cherry-pick/revert/bisect/am. */
export async function assertRepoStateClean(repoPath: string): Promise<void> {
  const state = await detectInProgressGitOperation(repoPath);
  if (state.inProgress) {
    throw new Error(
      `REPO_OPERATION_IN_PROGRESS: active git ${state.operation} detected (${state.marker}); finish or abort it first`,
    );
  }
}

function repoStateFile(hostDataDir: string, repoPath: string): string {
  let resolved = path.resolve(repoPath);
  try {
    resolved = realpathSync(resolved);
  } catch {
    /* keep lexical resolved path when directory is not yet created */
  }
  const key = sha256Hex(resolved).slice(0, 32);
  return path.join(hostDataDir, "state", "repos", `${key}.json`);
}

function isObjectId(value: unknown): value is string {
  return typeof value === "string" && GIT_OBJECT_ID_RE.test(value);
}

export function readRepoAnchors(hostDataDir: string, repoPath: string): RepoAnchors {
  let raw: string;
  try {
    raw = readFileSync(repoStateFile(hostDataDir, repoPath), "utf8");
  } catch {
    return {};
  }
  if (raw.length > MAX_STATE_BYTES) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  const record = parsed as Record<string, unknown>;
  const baseSha = Reflect.get(record, "baseSha");
  const checkpointSha = Reflect.get(record, "checkpointSha");
  return {
    ...(isObjectId(baseSha) ? { baseSha } : {}),
    ...(isObjectId(checkpointSha) ? { checkpointSha } : {}),
  };
}

export function writeRepoAnchors(
  hostDataDir: string,
  repoPath: string,
  patch: RepoAnchors,
): RepoAnchors {
  const current = readRepoAnchors(hostDataDir, repoPath);
  const merged: RepoAnchors = {
    ...(current.baseSha !== undefined ? { baseSha: current.baseSha } : {}),
    ...(current.checkpointSha !== undefined ? { checkpointSha: current.checkpointSha } : {}),
    ...(isObjectId(patch.baseSha) ? { baseSha: patch.baseSha } : {}),
    ...(isObjectId(patch.checkpointSha) ? { checkpointSha: patch.checkpointSha } : {}),
  };
  writeFileAtomic(repoStateFile(hostDataDir, repoPath), `${JSON.stringify(merged)}\n`, {
    mode: 0o600,
  });
  return merged;
}
