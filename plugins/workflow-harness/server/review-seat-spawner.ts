import { compileReviewSeatPrompt } from "../kernel/review-prompt.ts";
import type { FindingState, ModelCandidate, ReviewSeatRecord } from "../lib/domain-types.ts";
import type { ClockPort, HashPort, ReviewThreadPort, WorkflowSkillPort } from "./ports.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";
/** Creates fenced read-only review seat threads with compiled prompts. */
export interface SpawnSeatParams {
  readonly seatId?: string | undefined;
  readonly session: SessionRecord;
  readonly roundId: string;
  readonly seatKey: string;
  readonly angle: string;
  readonly fence: number;
  readonly candidate: ModelCandidate;
  readonly vendorFamily: string;
  readonly degraded: boolean;
  readonly repoPath: string;
  readonly hostId: string;
  readonly environmentId?: string | undefined;
  readonly diffBaseRef: string;
  readonly diffStat: string;
  readonly diffPatch: string;
  readonly diffSpillPath?: string | null;
  readonly openFindings: readonly FindingState[];
  readonly skillNames: readonly string[];
  readonly extraInstructions?: string | undefined;
  readonly isolationMode?: "snapshot" | "inplace" | undefined;
  readonly skippedUntrackedCount?: number | undefined;
  readonly incrementalDiff?: { readonly stat: string; readonly patch: string } | null | undefined;
  readonly commitWarnings?: readonly string[] | undefined;
}
export function createReviewSeatSpawner(deps: {
  readonly store: WorkflowSqliteStore;
  readonly threads: ReviewThreadPort;
  readonly skills: WorkflowSkillPort;
  readonly clock: ClockPort;
  readonly hash: HashPort;
}) {
  return async function spawnOneSeat(params: SpawnSeatParams): Promise<ReviewSeatRecord> {
    const now = deps.clock.nowMs();
    const seatId = params.seatId ?? `seat_${deps.hash.randomNonce().slice(0, 12)}`;
    const environmentId = params.environmentId !== undefined
      ? params.environmentId
      : (params.repoPath === params.session.repoPath ? params.session.environmentId : "");
    const skillEnvironmentId = params.session.environmentId || environmentId || null;
    const resolvedSkills = params.skillNames.length > 0
      ? await deps.skills.resolveSkills({
        projectId: params.session.projectId,
        environmentId: skillEnvironmentId,
        names: params.skillNames,
      }).catch(() => [])
      : [];
    const prompt = compileReviewSeatPrompt({
      roundId: params.roundId,
      seatKey: params.seatKey,
      angle: params.angle,
      fence: params.fence,
      task: params.session.task,
      repoPath: params.repoPath,
      diffBaseRef: params.diffBaseRef,
      diffStat: params.diffStat,
      diffPatch: params.diffPatch,
      ...(params.diffSpillPath ? { diffSpillPath: params.diffSpillPath } : {}),
      openFindings: params.openFindings,
      skills: resolvedSkills,
      ...(params.extraInstructions ? { extraInstructions: params.extraInstructions } : {}),
      ...(params.isolationMode ? { isolationMode: params.isolationMode } : {}),
      ...(params.skippedUntrackedCount !== undefined ? { skippedUntrackedCount: params.skippedUntrackedCount } : {}),
      ...(params.incrementalDiff ? { incrementalDiff: params.incrementalDiff } : {}),
      ...(params.commitWarnings && params.commitWarnings.length > 0 ? { commitWarnings: params.commitWarnings } : {}),
    });
    const nonce = deps.hash.randomNonce();
    const handle = await deps.threads.spawnSeat({
      sessionId: params.session.sessionId,
      roundId: params.roundId,
      seatKey: params.seatKey,
      fence: params.fence,
      title: `Blind Review · ${params.seatKey}`,
      prompt,
      providerId: params.candidate.providerId,
      model: params.candidate.model,
      ...(params.candidate.reasoningLevel ? { reasoningLevel: params.candidate.reasoningLevel } : {}),
      parentThreadId: params.session.originThreadId,
      projectId: params.session.projectId,
      environmentId,
      hostId: params.hostId,
      repoPath: params.repoPath,
      nonce,
    });
    const seat: ReviewSeatRecord = {
      id: seatId,
      roundId: params.roundId,
      sessionId: params.session.sessionId,
      seatKey: params.seatKey,
      angle: params.angle,
      fence: params.fence,
      status: "running",
      threadId: handle.threadId,
      providerId: handle.providerId,
      model: handle.model,
      vendorFamily: params.vendorFamily,
      degraded: params.degraded,
      verdict: null,
      error: null,
      startedAt: now,
      finishedAt: null,
    };
    deps.store.putReviewSeat(seat);
    return seat;
  };
}
