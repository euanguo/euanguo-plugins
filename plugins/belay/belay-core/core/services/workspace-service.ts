import type { AntiGoodhartFinding } from "../../domain/index.ts";
import {
  type CommitJustification,
  evaluateBranchPromotion,
  evaluateCommitReadiness,
} from "../../kernel/index.ts";
import type { StoredCommitRecord, StoredWorktreeRecord } from "../ledger/store-workspace.ts";
import {
  type CoreServiceContext,
  digestFingerprint,
  makePrefixedId,
  requireSession,
  resolveHost,
} from "./context.ts";
import { BelayServiceError, mapHostError } from "./errors.ts";
import { createWorkspaceDebtOps } from "./workspace-debt-service.ts";

export type {
  WorkspaceDebtAddInput,
  WorkspaceDebtResolveInput,
} from "./workspace-debt-service.ts";

export interface WorkspaceCommitInput {
  readonly sessionId: string;
  readonly repoPath: string;
  readonly hostId?: string;
  readonly message: string;
  readonly paths?: readonly string[];
  readonly expectedHeadSha?: string;
  readonly justifications?: readonly CommitJustification[];
}

export function createWorkspaceService(ctx: CoreServiceContext) {
  const debtOps = createWorkspaceDebtOps(ctx);
  function resolveSessionAndActiveWorktree(sessionId: string, repoPath: string) {
    const existing = ctx.stores.ledger.getSessionById(sessionId);
    const activeWt =
      existing !== null
        ? (ctx.stores.workspace
            .listWorktrees(existing.sessionId)
            .find((wt) => wt.status === "active" && wt.worktreePath === repoPath) ?? null)
        : null;
    const session = requireSession(
      ctx.stores,
      activeWt !== null ? { sessionId } : { sessionId, repoPath },
    );
    return { session, activeWt };
  }

  async function fingerprint(input: { readonly repoPath: string; readonly hostId?: string }) {
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    const fp = await host.captureFingerprint({ repoPath: input.repoPath });
    return {
      fingerprint: fp,
      treeFingerprintDigest: digestFingerprint(ctx.hash, fp),
    };
  }

  async function checkpoint(input: {
    readonly sessionId: string;
    readonly repoPath: string;
    readonly hostId?: string;
    readonly label?: string;
  }) {
    const { session } = resolveSessionAndActiveWorktree(input.sessionId, input.repoPath);
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    const cp = await host.prepareCheckpoint({
      repoPath: input.repoPath,
      ...(input.label !== undefined ? { label: input.label } : {}),
    });
    ctx.stores.ledger.updateSessionCheckpoint(session.sessionId, cp.sha, ctx.clock.nowMs());
    return cp;
  }

  async function rollback(input: {
    readonly sessionId: string;
    readonly repoPath: string;
    readonly hostId?: string;
    readonly targetSha?: string;
  }) {
    const { session } = resolveSessionAndActiveWorktree(input.sessionId, input.repoPath);
    const targetSha = input.targetSha ?? session.checkpointSha;
    if (targetSha === null) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        "No targetSha provided and session has no recorded checkpointSha.",
      );
    }
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    return host.rollbackToSha({ repoPath: input.repoPath, targetSha });
  }

  async function worktreeCreate(input: {
    readonly sessionId: string;
    readonly repoPath: string;
    readonly hostId?: string;
    readonly label: string;
    readonly baseRef?: string;
  }): Promise<StoredWorktreeRecord> {
    const session = requireSession(ctx.stores, {
      sessionId: input.sessionId,
      repoPath: input.repoPath,
    });
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    const created = await host.createWorktree({
      repoPath: input.repoPath,
      sessionId: session.sessionId,
      label: input.label,
      ...(input.baseRef !== undefined ? { baseRef: input.baseRef } : {}),
    });
    const now = ctx.clock.nowMs();
    const record: StoredWorktreeRecord = {
      worktreeId: makePrefixedId("wtr", ctx.hash),
      sessionId: session.sessionId,
      repoPath: session.repoPath,
      label: input.label,
      branch: created.branch,
      worktreePath: created.worktreePath,
      baseSha: created.baseSha,
      headSha: created.headSha,
      status: "active",
      createdAt: now,
      updatedAt: now,
    };
    ctx.stores.workspace.putWorktree(record);
    return record;
  }

  function worktreeList(input: { readonly sessionId: string }): StoredWorktreeRecord[] {
    requireSession(ctx.stores, { sessionId: input.sessionId });
    return ctx.stores.workspace.listWorktrees(input.sessionId);
  }

  async function worktreeMerge(input: {
    readonly sessionId: string;
    readonly worktreeId: string;
    readonly hostId?: string;
    readonly message?: string;
    readonly expectedHeadSha?: string;
  }) {
    const session = requireSession(ctx.stores, { sessionId: input.sessionId });
    const wt = ctx.stores.workspace.getWorktree(input.worktreeId);
    if (wt === null || wt.sessionId !== session.sessionId) {
      throw new BelayServiceError(
        "WORKTREE_NOT_FOUND",
        `Worktree "${input.worktreeId}" not found.`,
      );
    }
    if (wt.status !== "active") {
      throw new BelayServiceError(
        "WORKTREE_NOT_ACTIVE",
        `Worktree "${input.worktreeId}" is "${wt.status}" and cannot be merged.`,
      );
    }
    const runningRounds = ctx.stores.review.listRounds(session.sessionId, "running");
    if (runningRounds.length > 0) {
      throw new BelayServiceError(
        "REVIEW_ROUND_RUNNING",
        `Cannot merge worktree while review round(s) are running: ${runningRounds.map((r) => r.roundId).join(", ")}.`,
      );
    }
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    const activeBranch = await host.readCurrentBranch({ repoPath: session.repoPath });
    if (activeBranch !== session.targetBranch) {
      throw new BelayServiceError(
        "BRANCH_MISMATCH",
        `Integration branch is "${activeBranch ?? "(detached)"}", expected "${session.targetBranch}".`,
      );
    }
    const wtFp = await host.captureFingerprint({ repoPath: wt.worktreePath });
    if (wtFp.dirty) {
      throw new BelayServiceError(
        "WORKTREE_DIRTY",
        `Slice worktree "${wt.worktreeId}" has uncommitted or untracked changes; commit explicitly before merging.`,
      );
    }
    const mainFp = await host.captureFingerprint({ repoPath: session.repoPath });
    const trusted = await host.loadTrustedConfig({
      repoPath: session.repoPath,
      baseRef: session.baseSha ?? wt.baseSha,
    });
    const antiGoodhart = await host.evaluateAntiGoodhart({
      repoPath: wt.worktreePath,
      baseRef: wt.baseSha,
      config: trusted.config,
    });
    const reviewFindings = ctx.stores.review.listFindings({ sessionId: session.sessionId });
    const debts = ctx.stores.ledger.listDebts({
      repoPath: session.repoPath,
      targetBranch: session.targetBranch,
      onlyOpen: true,
    });
    const promo = evaluateBranchPromotion({
      debts,
      repoPath: session.repoPath,
      targetBranch: session.targetBranch,
    });
    if (!promo.allowed) {
      throw new BelayServiceError(
        "OPEN_BRANCH_DEBT",
        `Open debt(s) block worktree merge on (${session.repoPath}, ${session.targetBranch}): ${promo.blockingDebtIds.join(", ")}.`,
      );
    }
    const readiness = evaluateCommitReadiness({
      message: input.message ?? `chore(belay): merge ${wt.label}`,
      repoPath: session.repoPath,
      targetBranch: session.targetBranch,
      protectedBranches: trusted.config.protectedBranches,
      ...(input.expectedHeadSha !== undefined ? { expectedHeadSha: input.expectedHeadSha } : {}),
      actualHeadSha: mainFp.headSha,
      antiGoodhart,
      reviewFindings,
      debts,
    });
    if (!readiness.ok) {
      throw new BelayServiceError(readiness.code, readiness.message);
    }
    let merge: Awaited<ReturnType<typeof host.mergeWorktree>>;
    try {
      merge = await host.mergeWorktree({
        repoPath: session.repoPath,
        worktreePath: wt.worktreePath,
        message: input.message ?? `chore(belay): merge ${wt.label}`,
        ...(input.expectedHeadSha !== undefined ? { expectedHeadSha: input.expectedHeadSha } : {}),
      });
    } catch (error) {
      throw mapHostError(error);
    }
    if (!merge.merged) {
      if (merge.conflicts.length === 0) {
        throw new BelayServiceError(
          "MERGE_FAILED",
          "Worktree merge failed without conflict paths.",
        );
      }
      throw new BelayServiceError(
        "MERGE_CONFLICT",
        `Merge conflict(s): ${merge.conflicts.join(", ")}.`,
      );
    }
    const now = ctx.clock.nowMs();
    ctx.stores.workspace.updateWorktreeStatus({
      worktreeId: wt.worktreeId,
      status: "merged",
      headSha: merge.headSha,
      updatedAt: now,
    });
    const updated = ctx.stores.workspace.getWorktree(wt.worktreeId) ?? wt;
    return { worktree: updated, merge };
  }

  async function worktreeCleanup(input: {
    readonly sessionId: string;
    readonly worktreeId: string;
    readonly hostId?: string;
    readonly deleteBranch?: boolean;
    readonly force?: boolean;
  }) {
    const session = requireSession(ctx.stores, { sessionId: input.sessionId });
    const wt = ctx.stores.workspace.getWorktree(input.worktreeId);
    if (wt === null || wt.sessionId !== session.sessionId) {
      throw new BelayServiceError(
        "WORKTREE_NOT_FOUND",
        `Worktree "${input.worktreeId}" not found.`,
      );
    }
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    const res = await host.cleanupWorktree({
      repoPath: session.repoPath,
      worktreePath: wt.worktreePath,
      ...(input.deleteBranch !== undefined ? { deleteBranch: input.deleteBranch } : {}),
    });
    if (res.cleaned || input.force === true) {
      ctx.stores.workspace.updateWorktreeStatus({
        worktreeId: wt.worktreeId,
        status: "cleaned",
        updatedAt: ctx.clock.nowMs(),
      });
    }
    return { worktree: ctx.stores.workspace.getWorktree(wt.worktreeId) ?? wt, ...res };
  }

  async function commit(input: WorkspaceCommitInput): Promise<{
    readonly commit: StoredCommitRecord;
    readonly excusedFindings: readonly AntiGoodhartFinding[];
  }> {
    const { session, activeWt } = resolveSessionAndActiveWorktree(input.sessionId, input.repoPath);
    const runningRounds = ctx.stores.review.listRounds(session.sessionId, "running");
    if (runningRounds.length > 0) {
      throw new BelayServiceError(
        "REVIEW_ROUND_RUNNING",
        `Cannot commit while review round(s) are running: ${runningRounds.map((r) => r.roundId).join(", ")}.`,
      );
    }
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    const expectedBranch = activeWt !== null ? activeWt.branch : session.targetBranch;
    const baseRef = activeWt !== null ? activeWt.baseSha : session.baseSha;
    const activeBranch = await host.readCurrentBranch({ repoPath: input.repoPath });
    if (activeBranch !== expectedBranch) {
      throw new BelayServiceError(
        "BRANCH_MISMATCH",
        `Active branch is "${activeBranch ?? "(detached)"}", expected "${expectedBranch}".`,
      );
    }
    const fp = await host.captureFingerprint({ repoPath: input.repoPath });
    const trusted = await host.loadTrustedConfig({
      repoPath: input.repoPath,
      baseRef: baseRef ?? fp.headSha,
    });
    const antiGoodhart = await host.evaluateAntiGoodhart({
      repoPath: input.repoPath,
      ...(baseRef !== null ? { baseRef } : {}),
      config: trusted.config,
    });
    const reviewFindings = ctx.stores.review.listFindings({ sessionId: session.sessionId });
    const debts = ctx.stores.ledger.listDebts({
      repoPath: session.repoPath,
      targetBranch: session.targetBranch,
      onlyOpen: true,
    });
    const decision = evaluateCommitReadiness({
      message: input.message,
      repoPath: session.repoPath,
      targetBranch: expectedBranch,
      protectedBranches: trusted.config.protectedBranches,
      ...(input.expectedHeadSha !== undefined ? { expectedHeadSha: input.expectedHeadSha } : {}),
      actualHeadSha: fp.headSha,
      antiGoodhart,
      ...(input.justifications !== undefined ? { justifications: input.justifications } : {}),
      reviewFindings,
      debts,
    });
    if (!decision.ok) {
      throw new BelayServiceError(decision.code, decision.message);
    }

    let committed: Awaited<ReturnType<typeof host.localCommit>>;
    try {
      committed = await host.localCommit({
        repoPath: input.repoPath,
        message: input.message,
        ...(input.paths !== undefined ? { paths: input.paths } : {}),
        ...(input.expectedHeadSha !== undefined ? { expectedHeadSha: input.expectedHeadSha } : {}),
      });
    } catch (error) {
      throw mapHostError(error);
    }

    const latestGate = ctx.stores.workspace.getLatestGateLedger(session.sessionId);
    const record: StoredCommitRecord = {
      commitId: makePrefixedId("cmt", ctx.hash),
      sessionId: session.sessionId,
      repoPath: session.repoPath,
      branch: expectedBranch,
      sha: committed.sha,
      parentSha: committed.parentSha,
      message: input.message.trim(),
      paths: [...committed.paths],
      gateLedgerId: latestGate?.status === "passed" ? latestGate.ledgerId : null,
      createdAt: ctx.clock.nowMs(),
    };
    ctx.stores.workspace.putCommit(record);
    if (decision.excusedFindings.length > 0) {
      ctx.stores.ledger.appendEvent({
        eventId: makePrefixedId("evt", ctx.hash),
        sessionId: session.sessionId,
        eventType: "commit_excused_findings",
        payload: {
          commitId: record.commitId,
          sha: record.sha,
          excusedFindings: decision.excusedFindings.map((f) => ({
            ruleId: f.ruleId,
            severity: f.severity,
            path: f.path,
          })),
          justifications: input.justifications ?? [],
        },
        nowMs: record.createdAt,
      });
    }
    return { commit: record, excusedFindings: decision.excusedFindings };
  }

  return {
    fingerprint,
    checkpoint,
    rollback,
    worktreeCreate,
    worktreeList,
    worktreeMerge,
    worktreeCleanup,
    commit,
    ...debtOps,
  };
}

export type WorkspaceService = ReturnType<typeof createWorkspaceService>;
