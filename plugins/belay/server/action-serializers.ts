import { BelayServiceError } from "../belay-core/core/index.ts";
import { mergeBelayPoliciesMonotonic } from "../lib/bb-policy.ts";
import { BELAY_ACTIONS, type BelayActionName } from "../lib/rpc-contracts.ts";
import {
  resolveActionHost,
  strArg,
  type BelayActionCaller,
  type BelayActionRuntime,
} from "./action-runtime-types.ts";

export function uiRpcCaller(verifiedUiClient: boolean): BelayActionCaller {
  return { kind: verifiedUiClient ? "ui_rpc" : "internal", verifiedUiClient };
}

export function agentToolCaller(ctx: {
  readonly threadId?: string | null;
  readonly projectId?: string | null;
}): BelayActionCaller {
  return {
    kind: "agent_tool",
    verifiedUiClient: false,
    threadId: ctx.threadId ?? null,
    projectId: ctx.projectId ?? null,
  };
}

export function cliCaller(ctx: {
  readonly threadId?: string | null;
  readonly projectId?: string | null;
}): BelayActionCaller {
  return {
    kind: "cli",
    verifiedUiClient: false,
    threadId: ctx.threadId ?? null,
    projectId: ctx.projectId ?? null,
  };
}

export function assertHighAuthorityAllowed(name: BelayActionName, caller: BelayActionCaller): void {
  if (
    BELAY_ACTIONS[name].access === "ui_only_high_authority" &&
    (caller.kind !== "ui_rpc" || !caller.verifiedUiClient)
  ) {
    throw new BelayServiceError(
      "AUTHORITY_REQUIRED",
      `Action "${name}" is UI-only and requires a verified BB UI client.`,
    );
  }
}

export function parseActionCall(
  actionName: string,
  rawInput: unknown,
  caller: BelayActionCaller,
): { readonly name: BelayActionName; readonly data: Record<string, unknown> } {
  if (!(actionName in BELAY_ACTIONS)) {
    throw new BelayServiceError("INVALID_INPUT", `Unknown action "${actionName}".`);
  }
  const name = actionName as BelayActionName;
  assertHighAuthorityAllowed(name, caller);
  const parsed = BELAY_ACTIONS[name].input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? `${issue.path.map(String).join(".")}: ` : "";
    throw new BelayServiceError("INVALID_INPUT", `${where}${issue?.message ?? "invalid input"}`);
  }
  return { name, data: parsed.data as Record<string, unknown> };
}

export function toSessionListResult(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
  caller: BelayActionCaller,
) {
  const repoPath = strArg(input, "repoPath");
  const rawSessions = runtime.sessions.list({
    ...(repoPath ? { repoPath } : {}),
    ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
  });
  const joined = rawSessions.map((session) => {
    const meta = runtime.metaStore.getSessionMeta(session.sessionId);
    return {
      ...session,
      originThreadId: meta?.originThreadId ?? null,
      projectId: meta?.projectId ?? null,
    };
  });
  const sessions =
    caller.kind === "agent_tool" && caller.projectId
      ? joined.filter((s) => s.projectId === null || s.projectId === caller.projectId)
      : joined;
  return { sessions, total: sessions.length };
}

export async function toSkillsListResult(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const repoPath = strArg(input, "repoPath");
  if (!repoPath) throw new BelayServiceError("INVALID_INPUT", "repoPath is required to list skills.");
  const { host } = await resolveActionHost(runtime, input);
  const skills = await host.listSkills({
    repoPath,
    ...(typeof input.includeGlobal === "boolean" ? { includeGlobal: input.includeGlobal } : {}),
  });
  return { skills };
}

export async function toSkillsAuditResult(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const repoPath = strArg(input, "repoPath");
  if (!repoPath) throw new BelayServiceError("INVALID_INPUT", "repoPath is required to audit skills.");
  const { host } = await resolveActionHost(runtime, input);
  const findings = await host.auditSkillDirectory({ repoPath, dirPath: String(input.dirPath) });
  return { findings };
}

export function toPolicySnapshot(runtime: BelayActionRuntime, projectId: string | undefined) {
  const global = runtime.getGlobalPolicy();
  const project = projectId ? runtime.getProjectPolicy(projectId) : null;
  return { global, project, effective: mergeBelayPoliciesMonotonic(global, project) };
}

export function toSessionInitMeta(args: {
  readonly sessionId: string;
  readonly input: Record<string, unknown>;
  readonly caller: BelayActionCaller;
  readonly hostId: string;
  readonly nowMs: number;
}) {
  return {
    sessionId: args.sessionId,
    projectId: strArg(args.input, "projectId") ?? args.caller.projectId ?? null,
    hostId: args.hostId,
    environmentId: strArg(args.input, "environmentId") ?? null,
    originThreadId: strArg(args.input, "threadId") ?? args.caller.threadId ?? null,
    playbookId: strArg(args.input, "playbookId") ?? null,
    signoff: null,
    updatedAt: args.nowMs,
  };
}

export function toRoundDetail(runtime: BelayActionRuntime, roundId: string) {
  const round = runtime.stores.review.getRound(roundId);
  if (!round) throw new BelayServiceError("ROUND_NOT_FOUND", `Review round "${roundId}" not found.`);
  const seats = runtime.stores.review.listSeats(roundId).map((s) => ({
    roundId: s.roundId,
    seatKey: s.seatKey,
    providerId: s.providerId,
    model: s.model,
    vendorFamily: s.vendorFamily ?? null,
    lens: s.lens ?? "general",
    guidanceTrust: s.guidanceTrust ?? "trusted",
    instructionsDigest: s.instructionsDigest ?? null,
    skillNames: [...(s.skillNames ?? [])],
    disproofs: [...(s.disproofs ?? [])],
    status: s.status,
    actorId: s.actorId,
    hasActiveToken: s.nonceHash !== null,
    verdict: s.verdict,
    summary: s.summary,
    submittedAt: s.submittedAt,
  }));
  return {
    roundId: round.roundId,
    sessionId: round.sessionId,
    repoPath: round.repoPath,
    status: round.status,
    isolationMode: round.isolationMode,
    snapshotPath: round.snapshotPath,
    snapshotTreeSha: round.snapshotTreeSha,
    headSha: round.headSha,
    treeContentDigest: round.treeContentDigest,
    minBlockingSeverity: round.minBlockingSeverity,
    diffScope: round.diffScope ?? "wave",
    notifiedAt: round.notifiedAt ?? null,
    terminalHandledAt: round.terminalHandledAt ?? null,
    requiredSeats: [...round.requiredSeats],
    intent: round.intent ?? null,
    mode: round.mode ?? "review",
    targetFindingKeys: [...(round.targetFindingKeys ?? [])],
    allowAutoCloseDisprovedP1: round.allowAutoCloseDisprovedP1 === true,
    rubricVersion: round.rubricVersion,
    softTimeoutMin: round.softTimeoutMin,
    hardTimeoutMin: round.hardTimeoutMin,
    summary: round.summary,
    createdAt: round.createdAt,
    finishedAt: round.finishedAt,
    seats,
  };
}
