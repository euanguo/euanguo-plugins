import type { z } from "zod";
import {
  BelayServiceError,
  formatAciOutput,
  formatKv,
  formatToonTable,
  type AciFormat,
} from "../belay-core/core/index.ts";
import type { DebtRecord, ReviewFindingRecord } from "../belay-core/domain/index.ts";
import type { BelayRoundDetail, BelaySessionDetail } from "../lib/bb-domain.ts";
import { toBelayServiceError } from "./action-errors.ts";
import type { BelayActionCaller, BelayActionRuntime } from "./action-router.ts";
import {
  formatDebtsAci,
  formatFindingsAci,
  formatReviewRoundAci,
} from "./agent-format.ts";
import { assertCallerProjectAccess } from "./policy-guards.ts";
import type { BelayRpcTarget } from "./run-target.ts";
import { projectFindingView } from "./session-detail.ts";
import type { belayReviewToolSchema, belayWorkspaceToolSchema } from "./tool-schemas.ts";

/** Handlers for `belay_review` and `belay_workspace` agent tools (high-authority actions omitted). */
export interface ToolCallContext {
  readonly runtime: BelayActionRuntime;
  readonly executeAction: (
    actionName: string,
    input: unknown,
    caller: BelayActionCaller,
  ) => Promise<unknown>;
  readonly caller: BelayActionCaller;
  /** Strict-RPC-safe target: `baseBranch` is structurally excluded (see `pickRpcTarget`). */
  readonly target: BelayRpcTarget;
  readonly format: AciFormat;
  readonly threadBaseBranch?: string | undefined;
}

export async function executeBelayReviewTool(
  input: z.output<typeof belayReviewToolSchema>,
  ctx: ToolCallContext,
): Promise<string> {
  const { executeAction, caller, target, format, runtime } = ctx;
  const fmt = { format, spillPort: runtime.spillPort };
  // Implicit target: resolve the active session for the target repo (never require an opaque id).
  const resolveSession = async () => {
    const found = input.sessionId
      ? runtime.stores.ledger.getSessionById(input.sessionId)
      : runtime.stores.ledger.getLatestSession(target.repoPath);
    if (!found) throw new BelayServiceError("NO_SESSION", "initialize a Belay session first.");
    await assertCallerProjectAccess(runtime, caller, {
      sessionId: found.sessionId,
      repoPath: found.repoPath,
    });
    return found;
  };
  switch (input.action) {
    case "start": {
      const res = (await executeAction(
        "review.start",
        {
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          ...(input.seats ? { seats: input.seats } : {}),
          ...(input.profileIds ? { profileIds: input.profileIds } : {}),
          ...(input.isolationMode ? { isolationMode: input.isolationMode } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
          ...(input.targetFindingKeys ? { targetFindingKeys: input.targetFindingKeys } : {}),
          ...(input.softTimeoutMin !== undefined ? { softTimeoutMin: input.softTimeoutMin } : {}),
          ...(input.hardTimeoutMin !== undefined ? { hardTimeoutMin: input.hardTimeoutMin } : {}),
          ...(input.intent ? { intent: input.intent } : {}),
          ...(input.diffBaseRef ? { diffBaseRef: input.diffBaseRef } : {}),
          ...(input.diffScope ? { diffScope: input.diffScope } : {}),
          ...target,
        },
        caller,
      )) as { round: BelayRoundDetail; warnings?: readonly string[] };
      return formatReviewRoundAci(res.round, fmt, res.warnings ?? []);
    }
    case "status": {
      const detail = (await executeAction(
        "session.status",
        {
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
        },
        caller,
      )) as BelaySessionDetail;
      const round = input.roundId
        ? detail.reviewRounds.find((r) => r.roundId === input.roundId)
        : detail.reviewRounds[0];
      if (!round) return "reviews(0): none started";
      return formatReviewRoundAci(round, fmt);
    }
    case "cancel": {
      if (!input.roundId) {
        throw new BelayServiceError("INVALID_INPUT", "roundId is required for cancel.");
      }
      const res = (await executeAction(
        "review.cancel",
        {
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          roundId: input.roundId,
          ...(input.reason ? { reason: input.reason } : {}),
          ...target,
        },
        caller,
      )) as { round: BelayRoundDetail };
      return formatReviewRoundAci(res.round, fmt);
    }
    case "findings": {
      const detail = (await executeAction(
        "session.status",
        {
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
        },
        caller,
      )) as BelaySessionDetail;
      const filtered: ReviewFindingRecord[] = runtime.reviews
        .findings({
          sessionId: detail.session.sessionId,
          ...(input.status ?? input.statusFilter
            ? { status: input.status ?? input.statusFilter }
            : {}),
          ...(input.severity ? { severity: input.severity } : {}),
          ...(input.findingKey ? { findingKey: input.findingKey } : {}),
          ...(input.lens ?? input.lensFilter ? { lens: input.lens ?? input.lensFilter } : {}),
          ...(input.limit ? { limit: input.limit } : {}),
        })
        .map(projectFindingView);
      return formatFindingsAci(filtered, fmt);
    }
    case "dispute": {
      if (!input.findingKey || !input.reason) {
        throw new BelayServiceError(
          "INVALID_INPUT",
          "findingKey and reason are required for dispute.",
        );
      }
      // `sessionId` is implicit: resolve the active session for the target repo.
      const disputeSession = await resolveSession();
      const res = (await executeAction(
        "review.dispute",
        {
          sessionId: disputeSession.sessionId,
          findingKey: input.findingKey,
          reason: input.reason,
        },
        caller,
      )) as { finding: ReviewFindingRecord };
      return formatKv([
        ["disputed", res.finding.findingKey],
        ["disputeCount", res.finding.disputeCount],
      ]);
    }
  }
}

export async function executeBelayWorkspaceTool(
  input: z.output<typeof belayWorkspaceToolSchema>,
  ctx: ToolCallContext,
): Promise<string> {
  const { executeAction, caller, target, format, runtime } = ctx;
  const fmt = { format, spillPort: runtime.spillPort };
  try {
    await assertCallerProjectAccess(runtime, caller, {
      projectId: target.projectId,
      sessionId: input.sessionId,
      repoPath: target.repoPath,
    });
    const resolveSession = async () => {
      const found = input.sessionId
        ? runtime.stores.ledger.getSessionById(input.sessionId)
        : runtime.stores.ledger.getLatestSession(target.repoPath);
      if (!found) throw new Error("NO_SESSION: initialize a Belay session first.");
      await assertCallerProjectAccess(runtime, caller, {
        sessionId: found.sessionId,
        repoPath: found.repoPath,
      });
      return found;
    };
    const resolveHostId = (sessionId: string): string | undefined =>
      target.hostId ?? runtime.metaStore.getSessionMeta(sessionId)?.hostId ?? undefined;

    switch (input.action) {
      case "fingerprint": {
        const repoPath = target.repoPath ?? (await resolveSession()).repoPath;
        const res = await runtime.workspace.fingerprint({
          repoPath,
          ...(target.hostId ? { hostId: target.hostId } : {}),
        });
        return formatKv([
          ["head", res.fingerprint.headSha?.slice(0, 8) ?? "unborn"],
          ["dirty", res.fingerprint.dirty],
          ["digest", res.treeFingerprintDigest.slice(0, 12)],
        ]);
      }
      case "checkpoint": {
        const cp = (await executeAction(
          "workspace.checkpoint",
          {
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            ...(input.label ? { label: input.label } : {}),
            ...target,
          },
          caller,
        )) as { sha: string; refName: string };
        return formatKv([
          ["checkpoint", cp.sha.slice(0, 8)],
          ["ref", cp.refName],
        ]);
      }
      case "rollback": {
        const res = (await executeAction(
          "workspace.rollback",
          {
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            ...(input.targetSha ? { targetSha: input.targetSha } : {}),
            ...target,
          },
          caller,
        )) as { headSha: string };
        return formatKv([["rollback", res.headSha.slice(0, 8)]]);
      }
      case "worktree_create": {
        if (!input.label) {
          throw new BelayServiceError("INVALID_INPUT", "label is required for worktree_create.");
        }
        const session = await resolveSession();
        const hostId = resolveHostId(session.sessionId);
        const wt = await runtime.workspace.worktreeCreate({
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          ...(hostId ? { hostId } : {}),
          label: input.label,
          ...(input.baseRef ? { baseRef: input.baseRef } : {}),
        });
        return formatKv([
          ["worktree", wt.worktreeId],
          ["branch", wt.branch],
          ["path", wt.worktreePath],
        ]);
      }
      case "worktree_list": {
        const session = await resolveSession();
        const list = runtime.workspace.worktreeList({ sessionId: session.sessionId });
        return formatAciOutput({
          text: formatToonTable(
            "worktrees",
            ["worktreeId", "label", "status", "branch"],
            list.map((w) => [w.worktreeId, w.label, w.status, w.branch]),
          ),
          format,
          spillName: `worktrees-${session.sessionId}`,
          spillPort: runtime.spillPort,
        });
      }
      case "worktree_merge": {
        if (!input.worktreeId) {
          throw new BelayServiceError("INVALID_INPUT", "worktreeId is required for worktree_merge.");
        }
        const session = await resolveSession();
        const hostId = resolveHostId(session.sessionId);
        const res = await runtime.workspace.worktreeMerge({
          sessionId: session.sessionId,
          worktreeId: input.worktreeId,
          ...(hostId ? { hostId } : {}),
          ...(input.message ? { message: input.message } : {}),
          ...(input.expectedHeadSha ? { expectedHeadSha: input.expectedHeadSha } : {}),
        });
        return formatKv([
          ["merged", res.merge.merged],
          ["head", res.merge.headSha?.slice(0, 8) ?? "-"],
        ]);
      }
      case "worktree_cleanup": {
        if (!input.worktreeId) {
          throw new BelayServiceError(
            "INVALID_INPUT",
            "worktreeId is required for worktree_cleanup.",
          );
        }
        // `sessionId` is implicit: resolve the active session for the target repo.
        const cleanupSession = input.sessionId
          ? ({ sessionId: input.sessionId } as const)
          : { sessionId: (await resolveSession()).sessionId };
        const res = (await executeAction(
          "workspace.worktree_cleanup",
          {
            sessionId: cleanupSession.sessionId,
            worktreeId: input.worktreeId,
            ...(input.deleteBranch !== undefined ? { deleteBranch: input.deleteBranch } : {}),
            ...(input.force !== undefined ? { force: input.force } : {}),
          },
          caller,
        )) as { cleaned: boolean; branchDeleted: boolean };
        return formatKv([
          ["cleaned", res.cleaned],
          ["branchDeleted", res.branchDeleted],
        ]);
      }
      case "commit": {
        if (!input.message) {
          throw new BelayServiceError("INVALID_INPUT", "message is required for commit.");
        }
        const session = await resolveSession();
        const hostId = resolveHostId(session.sessionId);
        const res = await runtime.workspace.commit({
          sessionId: session.sessionId,
          repoPath: target.repoPath ?? session.repoPath,
          ...(hostId ? { hostId } : {}),
          message: input.message,
          ...(input.paths ? { paths: input.paths } : {}),
          ...(input.expectedHeadSha ? { expectedHeadSha: input.expectedHeadSha } : {}),
          ...(input.justifications ? { justifications: input.justifications } : {}),
          ...(input.reversibility ? { reversibility: input.reversibility } : {}),
        });
        return formatKv([
          ["commit", res.commit.sha.slice(0, 8)],
          ["branch", res.commit.branch],
          ["paths", res.commit.paths.length],
          ["reversibility", res.commit.reversibility],
        ]);
      }
      case "verify_tree": {
        if (!input.expectedTreeSha) {
          throw new BelayServiceError(
            "INVALID_INPUT",
            "expectedTreeSha is required for verify_tree.",
          );
        }
        const repoPath = target.repoPath ?? (await resolveSession()).repoPath;
        let hostId = target.hostId;
        if (!hostId) {
          const session = input.sessionId
            ? runtime.stores.ledger.getSessionById(input.sessionId)
            : runtime.stores.ledger.getLatestSession(repoPath);
          hostId = session ? resolveHostId(session.sessionId) : undefined;
        }
        const res = await runtime.workspace.verifyTreeInvariant({
          repoPath,
          expectedTreeSha: input.expectedTreeSha,
          ...(input.expectedTreeContentDigest
            ? { expectedTreeContentDigest: input.expectedTreeContentDigest }
            : {}),
          ...(hostId ? { hostId } : {}),
        });
        return formatKv([
          ["ok", res.ok],
          ["expectedTreeSha", res.expectedTreeSha],
          ["actualTreeSha", res.actualTreeSha ?? "none"],
          ["dirty", res.dirty],
          ["untrackedCount", res.untrackedCount],
          ["actualTreeContentDigest", res.actualTreeContentDigest],
          ["reasons", res.reasons.length > 0 ? res.reasons.join("; ") : "none"],
        ]);
      }
      case "debt_add": {
        if (!input.kind || !input.scopeRef || !input.reason) {
          throw new BelayServiceError(
            "INVALID_INPUT",
            "kind, scopeRef, and reason are required for debt_add.",
          );
        }
        const res = (await executeAction(
          "debt.add",
          {
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            kind: input.kind,
            scopeRef: input.scopeRef,
            reason: input.reason,
            ...target,
          },
          caller,
        )) as { debt: DebtRecord };
        return formatKv([
          ["debt", res.debt.debtId],
          ["kind", res.debt.kind],
          ["scope", res.debt.scopeRef],
        ]);
      }
      case "debt_list": {
        const session = await resolveSession();
        const debts = runtime.workspace.debtList({
          repoPath: session.repoPath,
          targetBranch: session.targetBranch,
          ...(input.onlyOpen !== undefined ? { onlyOpen: input.onlyOpen } : {}),
        });
        return formatDebtsAci(debts, fmt);
      }
    }
  } catch (err) {
    throw toBelayServiceError(err);
  }
}
