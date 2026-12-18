import { readFileSync } from "node:fs";
import path from "node:path";
import { sha256Hex } from "./hash.ts";
import { writeFileAtomic } from "./fs-safe.ts";

/**
 * Host-side run anchors that outlive one RPC.
 *
 * `readDiff({ base: "run_base" | "last_checkpoint" })` must resolve without a
 * round trip to the server, so the host records the two git anchors it created
 * for a checkout: the base a worktree was seeded from and the last checkpoint
 * commit. Everything else about a run stays in the server's store.
 */

const GIT_OBJECT_ID = /^[0-9a-f]{7,64}$/u;
const MAX_STATE_BYTES = 64 * 1024;

export interface RepoState {
  readonly runBaseSha?: string;
  readonly checkpointSha?: string;
}

function repoStateDirectory(hostDataDir: string): string {
  return path.join(hostDataDir, "state", "repos");
}

function repoStateFile(hostDataDir: string, repoPath: string): string {
  const key = sha256Hex(path.resolve(repoPath)).slice(0, 32);
  return path.join(repoStateDirectory(hostDataDir), `${key}.json`);
}

function isObjectId(value: unknown): value is string {
  return typeof value === "string" && GIT_OBJECT_ID.test(value);
}

export function readRepoState(
  hostDataDir: string,
  repoPath: string,
): RepoState {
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
  const state: { runBaseSha?: string; checkpointSha?: string } = {};
  const runBaseSha = Reflect.get(record, "runBaseSha");
  const checkpointSha = Reflect.get(record, "checkpointSha");
  if (isObjectId(runBaseSha)) state.runBaseSha = runBaseSha;
  if (isObjectId(checkpointSha)) state.checkpointSha = checkpointSha;
  return state;
}

export function writeRepoState(
  hostDataDir: string,
  repoPath: string,
  patch: RepoState,
): RepoState {
  const merged: { runBaseSha?: string; checkpointSha?: string } = {
    ...readRepoState(hostDataDir, repoPath),
  };
  if (isObjectId(patch.runBaseSha)) merged.runBaseSha = patch.runBaseSha;
  if (isObjectId(patch.checkpointSha)) merged.checkpointSha = patch.checkpointSha;
  writeFileAtomic(
    repoStateFile(hostDataDir, repoPath),
    `${JSON.stringify(merged)}\n`,
    0o600,
  );
  return merged;
}
