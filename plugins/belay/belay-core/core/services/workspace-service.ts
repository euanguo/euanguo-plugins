import {
  type AntiGoodhartFinding,
  GitCommitShaSchema,
  type Reversibility,
} from "../../domain/index.ts";
import { type CommitJustification, evaluateCommitReadiness } from "../../kernel/index.ts";
import type { StoredCommitRecord } from "../ledger/store-workspace.ts";
import {
  type CoreServiceContext,
  digestCanonicalTreeContent,
  digestFingerprint,
  makePrefixedId,
  requireSession,
  resolveHost,
} from "./context.ts";
import { BelayServiceError, mapHostError } from "./errors.ts";
import {
  recordProtectedViolation,
  recordProtectedViolationCleared,
} from "./protected-violation.ts";
import { createWorkspaceDebtOps } from "./workspace-debt-service.ts";
import { createWorkspaceWorktreeOps } from "./workspace-worktree-service.ts";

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
  readonly reversibility?: Reversibility;
}

export function createWorkspaceService(ctx: CoreServiceContext) {
  const debtOps = createWorkspaceDebtOps(ctx);
  const worktreeOps = createWorkspaceWorktreeOps(ctx);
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
    const treeContentDigest = digestCanonicalTreeContent(ctx.hash, fp);
    const trusted = await host.loadTrustedConfig({
      repoPath: input.repoPath,
      baseRef: baseRef ?? fp.headSha,
    });
    const antiGoodhart = await host.evaluateAntiGoodhart({
      repoPath: input.repoPath,
      ...(baseRef !== null ? { baseRef } : {}),
      config: trusted.config,
    });
    const hasProtectedPath = antiGoodhart.findings.some(
      (finding) => finding.ruleId === "protected_path",
    );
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
      minBlockingSeverity: trusted.config.minBlockingSeverity,
      ...(input.justifications !== undefined ? { justifications: input.justifications } : {}),
      reviewFindings,
      debts,
    });
    if (!decision.ok) {
      if (decision.code === "PROTECTED_VIOLATION") {
        recordProtectedViolation(ctx, {
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          headSha: fp.headSha,
          treeContentDigest,
          paths: decision.reasons,
          source: "commit",
        });
      } else if (!hasProtectedPath && activeWt === null) {
        recordProtectedViolationCleared(ctx, {
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          headSha: fp.headSha,
          treeContentDigest,
          source: "commit",
        });
      }
      throw new BelayServiceError(decision.code, decision.message);
    }
    if (!hasProtectedPath && activeWt === null) {
      recordProtectedViolationCleared(ctx, {
        sessionId: session.sessionId,
        repoPath: session.repoPath,
        headSha: fp.headSha,
        treeContentDigest,
        source: "commit",
      });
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
      ...(input.reversibility !== undefined ? { reversibility: input.reversibility } : {}),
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

  async function verifyTreeInvariant(input: {
    readonly repoPath: string;
    readonly expectedTreeSha: string;
    readonly expectedTreeContentDigest?: string;
    readonly hostId?: string;
  }) {
    const expectedTreeSha = GitCommitShaSchema.parse(input.expectedTreeSha);
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    return host.verifyTreeInvariant({
      repoPath: input.repoPath,
      expectedTreeSha,
      ...(input.expectedTreeContentDigest !== undefined
        ? { expectedTreeContentDigest: input.expectedTreeContentDigest }
        : {}),
    });
  }

  return {
    fingerprint,
    checkpoint,
    rollback,
    ...worktreeOps,
    commit,
    verifyTreeInvariant,
    ...debtOps,
  };
}

export type WorkspaceService = ReturnType<typeof createWorkspaceService>;
