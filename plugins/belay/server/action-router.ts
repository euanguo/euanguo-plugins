import {
  BelayServiceError,
} from "../belay-core/core/index.ts";
import {
  BUILTIN_BELAY_RECIPES,
  findBuiltinRecipe,
  mergeBelayPoliciesMonotonic,
  SeatProfileSchema,
} from "../lib/bb-policy.ts";
import { BELAY_ACTIONS, type BelayActionName } from "../lib/rpc-contracts.ts";
import { toBelayServiceError } from "./action-errors.ts";
import {
  handleAcceptRun,
  handleAcceptVerify,
  handleApproveSignoff,
  handleDebtWaive,
  handlePolicyUpdate,
  handleResetBreaker,
  handleReviewWaive,
} from "./action-handlers-high.ts";
import {
  requireTargetSession,
  resolveActionHost as resolveHost,
  strArg,
  type BelayActionCaller,
  type BelayActionRuntime,
} from "./action-runtime-types.ts";
import type { BelayCatalogInput } from "./bb-catalog.ts";
import {
  assertCallerProjectAccess,
  assertNoOpenBlockingFindingsForPolicy,
  belayPolicyError,
  validateAgentReviewSeats,
} from "./policy-guards.ts";
import { projectFindingView, projectGateLedgerView } from "./session-detail.ts";

export type { BelayActionCaller, BelayActionRuntime } from "./action-runtime-types.ts";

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

function assertHighAuthorityAllowed(name: BelayActionName, caller: BelayActionCaller): void {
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

function toRoundDetail(runtime: BelayActionRuntime, roundId: string) {
  const round = runtime.stores.review.getRound(roundId);
  if (!round) throw new BelayServiceError("ROUND_NOT_FOUND", `Review round "${roundId}" not found.`);
  const seats = runtime.stores.review.listSeats(roundId).map((s) => ({
    roundId: s.roundId,
    seatKey: s.seatKey,
    providerId: s.providerId,
    model: s.model,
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
    requiredSeats: [...round.requiredSeats],
    rubricVersion: round.rubricVersion,
    softTimeoutMin: round.softTimeoutMin,
    hardTimeoutMin: round.hardTimeoutMin,
    summary: round.summary,
    createdAt: round.createdAt,
    finishedAt: round.finishedAt,
    seats,
  };
}

export function createBelayActionRouter(runtime: BelayActionRuntime) {
  async function dispatch(
    name: BelayActionName,
    input: Record<string, unknown>,
    caller: BelayActionCaller,
  ): Promise<unknown> {
    switch (name) {
      case "session.list": {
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
      case "session.status":
        return runtime.buildSessionDetail(strArg(input, "sessionId"), strArg(input, "repoPath"));
      case "catalog.list":
        return runtime.readCatalog(input as BelayCatalogInput);
      case "skills.list": {
        const repoPath = strArg(input, "repoPath");
        if (!repoPath) throw new BelayServiceError("INVALID_INPUT", "repoPath is required to list skills.");
        const { host } = await resolveHost(runtime, input);
        const skills = await host.listSkills({
          repoPath,
          ...(typeof input.includeGlobal === "boolean" ? { includeGlobal: input.includeGlobal } : {}),
        });
        return { skills };
      }
      case "skills.audit": {
        const repoPath = strArg(input, "repoPath");
        if (!repoPath) throw new BelayServiceError("INVALID_INPUT", "repoPath is required to audit skills.");
        const { host } = await resolveHost(runtime, input);
        const findings = await host.auditSkillDirectory({ repoPath, dirPath: String(input.dirPath) });
        return { findings };
      }
      case "recipes.list":
        return { recipes: [...BUILTIN_BELAY_RECIPES] };
      case "recipes.get": {
        const recipe = findBuiltinRecipe(String(input.id));
        if (!recipe) {
          throw new BelayServiceError(
            "INVALID_INPUT",
            `Unknown recipe "${String(input.id)}". Available: ${BUILTIN_BELAY_RECIPES.map((r) => r.id).join(", ")}.`,
          );
        }
        return { recipe };
      }
      case "policy.get": {
        const projectId = strArg(input, "projectId");
        const global = runtime.getGlobalPolicy();
        const project = projectId ? runtime.getProjectPolicy(projectId) : null;
        return { global, project, effective: mergeBelayPoliciesMonotonic(global, project) };
      }
      case "profile.list":
        return { profiles: runtime.listProfiles() };
      case "profile.upsert": {
        const profile = SeatProfileSchema.parse(input.profile);
        const saved = runtime.upsertProfile(profile);
        runtime.notify();
        return { profile: saved };
      }
      case "gate.detect": {
        const repoPath = strArg(input, "repoPath");
        if (!repoPath) throw new BelayServiceError("INVALID_INPUT", "repoPath is required for gate.detect.");
        const { host } = await resolveHost(runtime, input);
        return host.detectProjectGates({ repoPath });
      }
      case "session.init": {
        const repoPath = strArg(input, "repoPath");
        if (!repoPath) throw new BelayServiceError("INVALID_INPUT", "repoPath is required for session.init.");
        const { hostId, host } = await resolveHost(runtime, input);
        const inspected = await host.inspectWorkspace({ repoPath });
        const targetBranch = strArg(input, "targetBranch") ?? inspected.branch ?? "main";
        const baseSha = input.baseSha !== undefined ? (input.baseSha as string | null) : inspected.headSha;
        const session = runtime.sessions.init({ repoPath, targetBranch, title: String(input.title), baseSha });
        const meta = {
          sessionId: session.sessionId,
          projectId: strArg(input, "projectId") ?? caller.projectId ?? null,
          hostId,
          environmentId: strArg(input, "environmentId") ?? null,
          originThreadId: strArg(input, "threadId") ?? caller.threadId ?? null,
          playbookId: strArg(input, "playbookId") ?? null,
          signoff: null,
          updatedAt: runtime.clock.nowMs(),
        };
        runtime.metaStore.upsertSessionMeta(meta);
        runtime.notify(session.sessionId);
        return { session, meta };
      }
      case "session.finish": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const status = input.status as "completed" | "paused" | "abandoned";
        const policy = runtime.getEffectivePolicy(meta?.projectId);
        if (status === "completed") {
          assertNoOpenBlockingFindingsForPolicy(
            runtime.stores.review.listFindings({ sessionId: session.sessionId }),
            policy.minBlockingSeverity,
            "complete session",
          );
          if (policy.requireSignoff && !meta?.signoff) {
            throw new BelayServiceError(
              "AUTHORITY_REQUIRED",
              "Effective policy requires verified UI sign-off before completing this session.",
            );
          }
        }
        const summary = strArg(input, "summary");
        const res = await runtime.sessions.finish({
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          ...(meta?.hostId ? { hostId: meta.hostId } : {}),
          status,
          ...(summary ? { summary } : {}),
        });
        runtime.notify(session.sessionId);
        return res;
      }
      case "scenario.add": {
        const session = requireTargetSession(runtime, input);
        const scenario = {
          scenarioId: String(input.scenarioId),
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          title: String(input.title),
          expectedProducer: String(input.expectedProducer),
          requiredChecks: input.requiredChecks as string[],
          verdict: "BLOCKED" as const,
          lastReceiptDigest: null,
          updatedAt: runtime.clock.nowMs(),
        };
        runtime.stores.ledger.putScenario(scenario, { authorityGranted: false });
        runtime.notify(session.sessionId);
        return { scenario };
      }
      case "accept.run":
        return handleAcceptRun(runtime, input);
      case "accept.verify":
        return handleAcceptVerify(runtime, input);
      case "debt.add": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const debt = await runtime.workspace.debtAdd({
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          ...(meta?.hostId ? { hostId: meta.hostId } : {}),
          kind: input.kind as "deferred_review" | "deferred_gate" | "deferred_scenario",
          scopeRef: String(input.scopeRef),
          reason: String(input.reason),
        });
        runtime.notify(session.sessionId);
        return { debt };
      }
      case "debt.resolve": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const res = await runtime.workspace.debtResolve({
          sessionId: session.sessionId,
          debtId: String(input.debtId),
          repoPath: session.repoPath,
          ...(meta?.hostId ? { hostId: meta.hostId } : {}),
          evidenceId: String(input.evidenceId),
        });
        runtime.notify(session.sessionId);
        return res;
      }
      case "gate.run": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const hostId = strArg(input, "hostId") ?? meta?.hostId;
        const res = await runtime.gates.run({
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          ...(hostId ? { hostId } : {}),
          tier: input.tier as "fast" | "milestone" | "holdout",
          ...(typeof input.waitSec === "number" ? { waitSec: input.waitSec } : {}),
          ...(typeof input.force === "boolean" ? { force: input.force } : {}),
          ...(typeof input.timeoutMs === "number" ? { timeoutMs: input.timeoutMs } : {}),
        });
        runtime.notify(session.sessionId);
        return { ledger: projectGateLedgerView(res.ledger), reused: res.reused };
      }
      case "gate.cancel": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const hostId = strArg(input, "hostId") ?? meta?.hostId;
        const ledger = await runtime.gates.cancel({
          sessionId: session.sessionId,
          ledgerId: String(input.ledgerId),
          ...(hostId ? { hostId } : {}),
        });
        runtime.notify(session.sessionId);
        return { ledger: projectGateLedgerView(ledger) };
      }
      case "review.start": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const policy = runtime.getEffectivePolicy(meta?.projectId);
        const hostId = strArg(input, "hostId") ?? meta?.hostId;
        const enabledProfiles = runtime.listProfiles().filter((p) => p.enabled);
        const requestedIsolation = input.isolationMode as "snapshot" | "inplace" | undefined;
        if (caller.kind === "agent_tool" && requestedIsolation === "inplace") {
          throw belayPolicyError(
            "POLICY_VIOLATION",
            "Agent tools cannot downgrade blind-review isolationMode to 'inplace'; use 'snapshot'.",
          );
        }
        let seats = input.seats as
          | { seatKey: string; providerId: string; model: string; reasoningLevel?: string }[]
          | undefined;
        if (seats && caller.kind === "agent_tool") {
          validateAgentReviewSeats({ requestedSeats: seats, enabledProfiles });
        }
        if (!seats) {
          const wanted = input.profileIds as string[] | undefined;
          const chosen = wanted ? enabledProfiles.filter((p) => wanted.includes(p.id)) : enabledProfiles;
          if (caller.kind === "agent_tool" && wanted && chosen.length < enabledProfiles.length) {
            throw belayPolicyError(
              "POLICY_VIOLATION",
              `Agent cannot shrink blind-review profile selection below configured floor (${enabledProfiles.length}).`,
            );
          }
          seats = chosen.map((p) => ({
            seatKey: p.seatKey,
            providerId: p.providerId,
            model: p.model,
            ...(p.reasoningLevel ? { reasoningLevel: p.reasoningLevel } : {}),
          }));
        }
        const hardTimeoutMin = Math.min(
          (input.hardTimeoutMin as number | undefined) ?? policy.hardTimeoutMin,
          policy.hardTimeoutMin,
        );
        const softTimeoutMin = Math.min(
          (input.softTimeoutMin as number | undefined) ?? policy.softTimeoutMin,
          policy.softTimeoutMin,
          hardTimeoutMin,
        );
        const started = await runtime.reviews.start({
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          ...(hostId ? { hostId } : {}),
          seats,
          isolationMode: requestedIsolation ?? "snapshot",
          softTimeoutMin,
          hardTimeoutMin,
          parentActorId: caller.threadId ?? meta?.originThreadId ?? null,
        });
        runtime.notify(session.sessionId);
        return { round: toRoundDetail(runtime, started.round.roundId) };
      }
      case "review.cancel": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const reason = strArg(input, "reason");
        const res = await runtime.reviews.cancel({
          sessionId: session.sessionId,
          roundId: String(input.roundId),
          ...(meta?.hostId ? { hostId: meta.hostId } : {}),
          ...(reason ? { reason } : {}),
        });
        for (const seat of runtime.stores.review.listSeats(res.round.roundId)) {
          runtime.spawnNonces.revokeSeat(res.round.roundId, seat.seatKey);
        }
        runtime.notify(session.sessionId);
        return {
          round: toRoundDetail(runtime, res.round.roundId),
          cancelledActors: [...res.cancelledActors],
          warnings: [...res.warnings],
        };
      }
      case "review.dispute": {
        const finding = runtime.reviews.dispute({
          sessionId: String(input.sessionId),
          findingKey: String(input.findingKey),
          reason: String(input.reason),
        });
        runtime.notify(finding.sessionId);
        return { finding: projectFindingView(finding) };
      }
      case "workspace.checkpoint": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const label = strArg(input, "label");
        const cp = await runtime.workspace.checkpoint({
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          ...(meta?.hostId ? { hostId: meta.hostId } : {}),
          ...(label ? { label } : {}),
        });
        runtime.notify(session.sessionId);
        return cp;
      }
      case "workspace.rollback": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const targetSha = strArg(input, "targetSha");
        const res = await runtime.workspace.rollback({
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          ...(meta?.hostId ? { hostId: meta.hostId } : {}),
          ...(targetSha ? { targetSha } : {}),
        });
        runtime.notify(session.sessionId);
        return res;
      }
      case "workspace.worktree_cleanup": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const res = await runtime.workspace.worktreeCleanup({
          sessionId: session.sessionId,
          worktreeId: String(input.worktreeId),
          ...(meta?.hostId ? { hostId: meta.hostId } : {}),
          ...(typeof input.deleteBranch === "boolean" ? { deleteBranch: input.deleteBranch } : {}),
          ...(typeof input.force === "boolean" ? { force: input.force } : {}),
        });
        runtime.notify(session.sessionId);
        return res;
      }
      case "review.waive":
        return handleReviewWaive(runtime, input);
      case "debt.waive":
        return handleDebtWaive(runtime, input);
      case "session.approve_signoff":
        return handleApproveSignoff(runtime, input);
      case "loop.reset_breaker":
        return handleResetBreaker(runtime, input);
      case "policy.update":
        return handlePolicyUpdate(runtime, input);
    }
  }

  async function executeAction(
    actionName: string,
    rawInput: unknown,
    caller: BelayActionCaller,
  ): Promise<unknown> {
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
    try {
      const data = parsed.data as Record<string, unknown>;
      await assertCallerProjectAccess(runtime, caller, {
        projectId: strArg(data, "projectId"),
        sessionId: strArg(data, "sessionId"),
        repoPath: strArg(data, "repoPath"),
      });
      return await dispatch(name, data, caller);
    } catch (error) {
      throw toBelayServiceError(error);
    }
  }

  return { executeAction };
}
