import {
  BelayServiceError,
  type BelayServiceErrorCode,
} from "../belay-core/core/index.ts";
import {
  BUILTIN_BELAY_RECIPES,
  findBuiltinRecipe,
  SeatProfileSchema,
} from "../lib/bb-policy.ts";
import type { BelayActionName } from "../lib/rpc-contracts.ts";
import { toBelayServiceError } from "./action-errors.ts";
import {
  handleAcceptRun,
  handleAcceptVerify,
  handleScenarioAdd,
  handleSessionAudit,
  handleWorkspaceCheckpoint,
  handleWorkspaceRollback,
  handleWorkspaceVerifyTree,
} from "./action-handlers-accept.ts";
import {
  handleDecisionAdd,
  handleDecisionList,
  handleDecisionSupersede,
  handleSessionResume,
} from "./action-handlers-decision.ts";
import {
  handleApproveSignoff,
  handleDebtWaive,
  handlePolicyUpdate,
  handleResetBreaker,
  handleReviewWaive,
} from "./action-handlers-review.ts";
import {
  requireTargetSession,
  resolveActionHost as resolveHost,
  strArg,
  type BelayActionCaller,
  type BelayActionRuntime,
} from "./action-runtime-types.ts";
import {
  parseActionCall,
  toPolicySnapshot,
  toRoundDetail,
  toSessionInitMeta,
  toSessionListResult,
  toSkillsAuditResult,
  toSkillsListResult,
} from "./action-serializers.ts";
import type { BelayCatalogInput } from "./bb-catalog.ts";
import {
  assertCallerProjectAccess,
  assertNoOpenBlockingFindingsForPolicy,
  belayPolicyError,
} from "./policy-guards.ts";
import {
  resolveAndValidateReviewSeats,
  type RequestedReviewSeat,
} from "./review-seat-policy.ts";
import { projectFindingView, projectGateLedgerView } from "./session-detail.ts";

export type { BelayActionCaller, BelayActionRuntime } from "./action-runtime-types.ts";
export { agentToolCaller, cliCaller, uiRpcCaller } from "./action-serializers.ts";

export function createBelayActionRouter(runtime: BelayActionRuntime) {
  let cachedAttention: {
    key: string;
    expiresAt: number;
    value: { count: number; tone: "critical" | "warning" | null };
  } | null = null;

  async function computeAttentionSummary(
    input: Record<string, unknown>,
    caller: BelayActionCaller,
  ): Promise<{ count: number; tone: "critical" | "warning" | null }> {
    const limit = typeof input.limit === "number" ? input.limit : 50;
    const list = toSessionListResult(runtime, { limit }, caller);
    const live = list.sessions
      .filter((s) => s.status === "active" || s.status === "paused")
      .slice(0, 20);
    if (live.length === 0) {
      return { count: 0, tone: null };
    }
    const globalSignoff = toPolicySnapshot(runtime, undefined).effective.requireSignoff;
    const key = `${caller.projectId ?? ""}|${globalSignoff ? "1" : "0"}|${live
      .map((s) => `${s.sessionId}:${s.updatedAt}`)
      .join(",")}`;
    const now = Date.now();
    if (cachedAttention && cachedAttention.key === key && cachedAttention.expiresAt > now) {
      return cachedAttention.value;
    }

    const signoffByProject = new Map<string, boolean>();
    let count = 0;
    let tone: "critical" | "warning" | null = null;
    for (const item of live) {
      let detail;
      try {
        // Ledger-only read: sidebar badge counts must never spawn N host git tree probes.
        detail = await runtime.buildSessionDetail(item.sessionId, undefined, {
          skipLiveProbe: true,
        });
      } catch {
        continue;
      }
      const pid = detail.meta.projectId;
      let needSignoff = globalSignoff;
      if (pid) {
        const hit = signoffByProject.get(pid);
        if (hit !== undefined) {
          needSignoff = hit;
        } else {
          needSignoff = toPolicySnapshot(runtime, pid).effective.requireSignoff;
          signoffByProject.set(pid, needSignoff);
        }
      }
      const isCritical =
        detail.breaker.status === "TRIPPED" ||
        detail.audit.openBlockingFindings > 0 ||
        detail.findings.some(
          (f) =>
            (f.status === "open" || f.status === "disproved_candidate") && f.severity === "P0",
        ) ||
        detail.audit.auditStatus === "gate_failed" ||
        detail.audit.auditStatus === "protected_violation";
      if (isCritical) {
        count += 1;
        tone = "critical";
        continue;
      }
      const isWarning =
        detail.audit.openDebtCount > 0 ||
        detail.audit.scenarioCounts.fail > 0 ||
        (detail.audit.scenarioCounts.stale ?? 0) > 0 ||
        detail.audit.auditStatus === "stale_scenario" ||
        (needSignoff && detail.meta.signoff === null);
      if (isWarning) {
        count += 1;
        if (tone === null) tone = "warning";
      }
    }
    const value = { count, tone };
    cachedAttention = { key, expiresAt: now + 10_000, value };
    return value;
  }

  async function dispatch(
    name: BelayActionName,
    input: Record<string, unknown>,
    caller: BelayActionCaller,
  ): Promise<unknown> {
    switch (name) {
      case "session.list":
        return toSessionListResult(runtime, input, caller);
      case "attention.summary":
        return await computeAttentionSummary(input, caller);
      case "session.status": {
        const detail = await runtime.buildSessionDetail(
          strArg(input, "sessionId"),
          strArg(input, "repoPath"),
        );
        return await handleSessionAudit(runtime, input, detail);
      }
      case "session.resume":
        return await handleSessionResume(runtime, input);
      case "decision.add":
        return await handleDecisionAdd(runtime, input, caller);
      case "decision.list":
        return await handleDecisionList(runtime, input);
      case "decision.supersede":
        return await handleDecisionSupersede(runtime, input, caller);
      case "catalog.list":
        return runtime.readCatalog(input as BelayCatalogInput);
      case "skills.list":
        return toSkillsListResult(runtime, input);
      case "skills.audit":
        return toSkillsAuditResult(runtime, input);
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
      case "policy.get":
        return toPolicySnapshot(runtime, strArg(input, "projectId"));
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
        const meta = toSessionInitMeta({
          sessionId: session.sessionId,
          input,
          caller,
          hostId,
          nowMs: runtime.clock.nowMs(),
        });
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
          minBlockingSeverity: policy.minBlockingSeverity,
          ...(summary ? { summary } : {}),
        });
        runtime.notify(session.sessionId);
        return res;
      }
      case "scenario.add":
        return handleScenarioAdd(runtime, input);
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
        return {
          ledger: projectGateLedgerView(res.ledger),
          reused: res.reused,
          asyncWakeup: res.asyncWakeup,
        };
      }
      case "gate.status": {
        const session = requireTargetSession(runtime, input);
        const meta = runtime.metaStore.getSessionMeta(session.sessionId);
        const hostId = strArg(input, "hostId") ?? meta?.hostId;
        const ledgerId = strArg(input, "ledgerId");
        // Read-only poll: `runtime.gates.status` applies the terminal host snapshot and reclaims
        // any missed settle (single breaker feed + single wakeup) — never a plugin-side notify.
        const ledger = await runtime.gates.status({
          sessionId: session.sessionId,
          ...(ledgerId ? { ledgerId } : {}),
          ...(hostId ? { hostId } : {}),
        });
        return { ledger: projectGateLedgerView(ledger) };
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
        const diffScope = input.diffScope as "wave" | "session" | undefined;
        if (diffScope !== undefined && diffScope !== "wave" && diffScope !== "session") {
          throw new BelayServiceError(
            "INVALID_INPUT",
            `Unsupported diffScope "${String(input.diffScope)}"; use "wave" or "session".`,
          );
        }
        const seats = resolveAndValidateReviewSeats({
          caller,
          requestedSeats: input.seats as RequestedReviewSeat[] | undefined,
          profileIds: input.profileIds as string[] | undefined,
          enabledProfiles,
          policy,
        });
        const hardTimeoutMin = Math.min(
          (input.hardTimeoutMin as number | undefined) ?? policy.hardTimeoutMin,
          policy.hardTimeoutMin,
        );
        const softTimeoutMin = Math.min(
          (input.softTimeoutMin as number | undefined) ?? policy.softTimeoutMin,
          policy.softTimeoutMin,
          hardTimeoutMin,
        );
        const intent = strArg(input, "intent");
        const diffBaseRef = strArg(input, "diffBaseRef");
        let resolvedDiffBaseRef: string | undefined;
        if (diffBaseRef !== undefined) {
          const { host } = await resolveHost(runtime, input, meta?.hostId);
          let inspected: Awaited<ReturnType<typeof host.inspectWorkspace>>;
          try {
            inspected = await host.inspectWorkspace({
              repoPath: session.repoPath,
              diffBaseRef,
            });
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new BelayServiceError(
              "INVALID_DIFF_BASE_REF" as BelayServiceErrorCode,
              `diffBaseRef "${diffBaseRef}" could not be resolved: ${detail}`,
            );
          }
          const resolved = inspected.resolvedDiffBaseSha;
          if (typeof resolved !== "string" || resolved.length === 0) {
            throw new BelayServiceError(
              "INVALID_DIFF_BASE_REF" as BelayServiceErrorCode,
              `diffBaseRef "${diffBaseRef}" did not resolve to a commit SHA.`,
            );
          }
          resolvedDiffBaseRef = resolved;
        }
        const started = await runtime.reviews.start({
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          ...(hostId ? { hostId } : {}),
          seats,
          minBlockingSeverity: policy.minBlockingSeverity,
          isolationMode: requestedIsolation ?? "snapshot",
          softTimeoutMin,
          hardTimeoutMin,
          parentActorId: caller.threadId ?? meta?.originThreadId ?? null,
          ...(typeof input.mode === "string" ? { mode: input.mode as "review" | "disprove" } : {}),
          ...(Array.isArray(input.targetFindingKeys)
            ? { targetFindingKeys: input.targetFindingKeys as string[] }
            : {}),
          maxDisproveRoundsPerFinding: policy.maxDisproveRoundsPerFinding,
          allowAutoCloseDisprovedP1: policy.allowAutoCloseDisprovedP1,
          ...(intent !== undefined ? { intent } : {}),
          ...(resolvedDiffBaseRef !== undefined ? { diffBaseRef: resolvedDiffBaseRef } : {}),
          ...(diffScope !== undefined && resolvedDiffBaseRef === undefined ? { diffScope } : {}),
        });
        runtime.notify(session.sessionId);
        return {
          round: toRoundDetail(runtime, started.round.roundId),
          warnings: [...started.warnings],
        };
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
      case "workspace.checkpoint":
        return handleWorkspaceCheckpoint(runtime, input);
      case "workspace.rollback":
        return handleWorkspaceRollback(runtime, input);
      case "workspace.verify_tree":
        return handleWorkspaceVerifyTree(runtime, input);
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
      case "session.signoff":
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
    const { name, data } = parseActionCall(actionName, rawInput, caller);
    try {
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
