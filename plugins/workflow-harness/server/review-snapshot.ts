import type { ReviewRoundRecord } from "../lib/domain-types.ts";
import type { WorkspaceRootMode } from "../lib/policy-schema.ts";
import type { LoggerPort, WorkflowHostPort } from "./ports.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";

/** Server-side orchestration for hard read-only review snapshots and tree diffs. */
export interface PreparedReviewWorkspace {
  readonly isolationMode: "snapshot" | "inplace";
  readonly reviewRepoPath: string;
  readonly readonlyDigest: string | null;
  readonly snapshotPath: string | null;
  readonly snapshotTreeSha: string | null;
  readonly skippedUntrackedCount: number;
  readonly prevRoundId: string | null;
  readonly prevRoundTreeSha: string | null;
  readonly incrementalDiff: { readonly stat: string; readonly patch: string } | null;
}

export async function readIncrementalDiff(
  host: WorkflowHostPort,
  repoPath: string,
  round: Pick<ReviewRoundRecord, "prevRoundTreeSha" | "snapshotTreeSha">,
): Promise<{ readonly stat: string; readonly patch: string } | null> {
  const prev = round.prevRoundTreeSha ?? null;
  const current = round.snapshotTreeSha ?? null;
  if (!prev || !current || prev === current) return null;
  try {
    const diff = await host.readTreeDiff({ repoPath, fromTreeSha: prev, toTreeSha: current });
    return diff.stat.trim().length > 0 || diff.patch.trim().length > 0 ? { stat: diff.stat, patch: diff.patch } : null;
  } catch { return null; }
}

export async function prepareReviewWorkspace(
  deps: { readonly store: WorkflowSqliteStore; readonly host: WorkflowHostPort; readonly logger: LoggerPort },
  input: {
    readonly session: SessionRecord; readonly roundId: string;
    readonly reviewRepoPath: string; readonly isolationMode?: "snapshot" | "inplace" | undefined;
    readonly workspaceRoot?: { readonly mode?: WorkspaceRootMode | undefined; readonly siblingDirName?: string | undefined; readonly customRoot?: string | null | undefined } | undefined;
  },
): Promise<PreparedReviewWorkspace> {
  if ((input.isolationMode ?? "snapshot") === "snapshot") {
    try {
      const snapshot = await deps.host.createReviewSnapshot({
        repoPath: input.reviewRepoPath, roundId: input.roundId, sessionId: input.session.sessionId,
        ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
      });
      const previous = deps.store.listReviewRounds(input.session.sessionId).find((round) =>
        round.id !== input.roundId
        && (round.status === "passed" || round.status === "failed")
        && (round.repoPath ?? input.session.repoPath) === input.reviewRepoPath
        && round.snapshotTreeSha !== null && round.snapshotTreeSha !== undefined) ?? null;
      const prevTree = previous?.snapshotTreeSha ?? null;
      const incrementalDiff = await readIncrementalDiff(deps.host, input.reviewRepoPath, {
        prevRoundTreeSha: prevTree, snapshotTreeSha: snapshot.snapshotTreeSha,
      });
      return {
        isolationMode: "snapshot", reviewRepoPath: snapshot.snapshotPath, readonlyDigest: snapshot.snapshotDigest,
        snapshotPath: snapshot.snapshotPath, snapshotTreeSha: snapshot.snapshotTreeSha,
        skippedUntrackedCount: snapshot.skippedUntrackedCount, prevRoundId: previous?.id ?? null,
        prevRoundTreeSha: prevTree, incrementalDiff,
      };
    } catch (error) {
      deps.logger.warn("review snapshot unavailable; falling back to inplace", {
        roundId: input.roundId, error: String(error),
      });
    }
  }
  const readonlyDigest = await deps.host.captureScopedFileHashes({
    repoPath: input.reviewRepoPath, scopes: ["**"], includeUntracked: true,
  }).then((result) => result.digest).catch(() => null);
  return {
    isolationMode: "inplace", reviewRepoPath: input.reviewRepoPath, readonlyDigest,
    snapshotPath: null, snapshotTreeSha: null, skippedUntrackedCount: 0,
    prevRoundId: null, prevRoundTreeSha: null, incrementalDiff: null,
  };
}

export async function cleanupRoundSnapshot(input: {
  readonly host: WorkflowHostPort; readonly logger: LoggerPort;
  readonly session: SessionRecord; readonly round: Pick<ReviewRoundRecord, "id" | "repoPath" | "snapshotPath">;
  readonly deleteRef?: boolean | undefined;
}): Promise<void> {
  if (!input.round.snapshotPath) return;
  await input.host.cleanupReviewSnapshot({
    repoPath: input.round.repoPath ?? input.session.repoPath, snapshotPath: input.round.snapshotPath,
    sessionId: input.session.sessionId, roundId: input.round.id,
    ...(input.deleteRef === true ? { deleteRef: true } : {}),
  }).catch((error: unknown) => {
    input.logger.warn("review snapshot cleanup failed", { roundId: input.round.id, error: String(error) });
  });
}
