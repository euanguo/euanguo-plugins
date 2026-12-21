import { evaluateBranchPromotion, evaluateCommitReadiness } from "../../kernel/index.ts";
import type { StoredWorktreeRecord } from "../ledger/store-workspace.ts";
import { clearInteractiveFailureStreakForSession } from "./breaker-state.ts";
import {
  type CoreServiceContext,
  digestCanonicalTreeContent,
  makePrefixedId,
  requireSession,
  resolveHost,
} from "./context.ts";
import { BelayServiceError, mapHostError } from "./errors.ts";
import {
  recordProtectedViolation,
  recordProtectedViolationCleared,
} from "./protected-violation.ts";

/** Internal worktree operations composed into `createWorkspaceService`. */
export function createWorkspaceWorktreeOps(ctx: CoreServiceContext) {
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
    const reviewFindings = ctx.stores.review.listUnresolvedFindings(session.sessionId);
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
      minBlockingSeverity: trusted.config.minBlockingSeverity,
      reviewFindings,
      debts,
    });
    if (!readiness.ok) {
      if (readiness.code === "PROTECTED_VIOLATION") {
        recordProtectedViolation(ctx, {
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          headSha: mainFp.headSha,
          treeContentDigest: digestCanonicalTreeContent(ctx.hash, mainFp),
          paths: readiness.reasons,
          source: "worktree_merge",
        });
      }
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
    const mergedFp = await host.captureFingerprint({ repoPath: session.repoPath });
    const mergedAudit = await host.evaluateAntiGoodhart({
      repoPath: session.repoPath,
      baseRef: session.baseSha,
      config: trusted.config,
    });
    const mergedProtectedPaths = mergedAudit.findings
      .filter((finding) => finding.ruleId === "protected_path")
      .map((finding) => finding.path);
    const mergedTreeContentDigest = digestCanonicalTreeContent(ctx.hash, mergedFp);
    if (mergedProtectedPaths.length > 0) {
      recordProtectedViolation(ctx, {
        sessionId: session.sessionId,
        repoPath: session.repoPath,
        headSha: mergedFp.headSha,
        treeContentDigest: mergedTreeContentDigest,
        paths: mergedProtectedPaths,
        source: "worktree_merge",
      });
    } else {
      recordProtectedViolationCleared(ctx, {
        sessionId: session.sessionId,
        repoPath: session.repoPath,
        headSha: mergedFp.headSha,
        treeContentDigest: mergedTreeContentDigest,
        source: "worktree_merge",
      });
    }
    const now = ctx.clock.nowMs();
    ctx.stores.workspace.updateWorktreeStatus({
      worktreeId: wt.worktreeId,
      status: "merged",
      headSha: merge.headSha,
      updatedAt: now,
    });
    if (merge.merged && merge.headSha !== null) {
      ctx.stores.ledger.updateSessionWaveBase(session.sessionId, merge.headSha, now);
      // A merged slice proves forward motion: clear a non-TRIPPED interactive failure streak.
      clearInteractiveFailureStreakForSession(ctx.stores, session.sessionId, now);
      ctx.stores.workspace.putCommit({
        commitId: makePrefixedId("cmt", ctx.hash),
        sessionId: session.sessionId,
        repoPath: session.repoPath,
        branch: session.targetBranch,
        sha: merge.headSha,
        parentSha: mainFp.headSha,
        message: (input.message ?? `chore(belay): merge ${wt.label}`).trim(),
        paths: [],
        gateLedgerId: null,
        createdAt: now,
      });
    }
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

  return { worktreeCreate, worktreeList, worktreeMerge, worktreeCleanup };
}
