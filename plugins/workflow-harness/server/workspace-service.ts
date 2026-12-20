import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { evaluateCommitEligibility } from "../kernel/commit-guard.ts";
import type { GateTier, SessionWorktreeRecord } from "../lib/domain-types.ts";
import type { EffectivePolicy } from "../lib/policy-schema.ts";
import { globMatches } from "../lib/scope-glob.ts";
import { WorkflowActionError } from "./action-errors.ts";
import type { ClockPort, HashPort, WorkflowHostPort, WorkflowHostRouter } from "./ports.ts";
import type { SessionService, TargetInput } from "./session-service.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";
/**
 * Workspace physics service: checkpoints, rollback, isolated worktrees with
 * pre/post-merge Anti-Goodhart + protectedGlobs guards, and local-only commits.
 */
export interface WorkspaceServiceDeps {
  readonly bb: BbPluginApi; readonly store: WorkflowSqliteStore; readonly hosts: WorkflowHostRouter;
  readonly sessions: SessionService; readonly clock: ClockPort; readonly hash: HashPort;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly notify: (sessionId?: string | null) => void;
}
interface NativeEnvironment {
  readonly id: string; readonly path?: string | null; readonly branchName?: string | null;
  readonly status?: string | null; readonly lifecycle?: { readonly phase?: string | null } | null;
}
interface NativeSdk {
  readonly environments?: {
    readonly experimental_create?: (args: unknown) => Promise<NativeEnvironment>;
    readonly update?: (args: { environmentId: string; mergeBaseBranch?: string | null }) => Promise<unknown>;
    readonly delete?: (args: { environmentId: string }) => Promise<unknown>;
    readonly archiveThreads?: (args: { environmentId: string }) => Promise<unknown>;
    readonly get?: (args: { environmentId: string }) => Promise<NativeEnvironment | null | undefined>;
  };
  readonly threads?: { readonly list?: (args: { environmentId: string; archived: boolean; limit: number; offset: number }) => Promise<readonly { id: string; status?: string | null }[]> };
}
function nativeSdk(bb: BbPluginApi): NativeSdk {
  try { return (bb as unknown as { readonly sdk?: NativeSdk }).sdk ?? {}; } catch { return {}; }
}
function isNotFound(error: unknown): boolean {
  const code = (error as { status?: number; statusCode?: number } | null)?.status ?? (error as { statusCode?: number } | null)?.statusCode;
  if (code === 404) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /not_found|not found|does not exist|environment[^\n]*deleted/iu.test(message);
}
export function createWorkspaceService(deps: WorkspaceServiceDeps) {
  async function checkpoint(input: TargetInput & { readonly sessionId?: string | undefined; readonly label?: string | undefined }) {
    const session = await deps.sessions.ensureForCall(input, input.label ?? "Checkpoint");
    const host = deps.hosts.forHost(await deps.sessions.resolveSessionHostId(session));
    const result = await host.createCheckpoint({ repoPath: session.repoPath, runId: session.sessionId, label: input.label ?? "checkpoint" });
    deps.store.putSession({ ...session, checkpointSha: result.sha, updatedAt: deps.clock.nowMs() });
    deps.sessions.recordEvent(session.sessionId, "checkpoint_created", "agent", { sha: result.sha });
    deps.notify(session.sessionId);
    return { sessionId: session.sessionId, sha: result.sha };
  }
  async function rollback(input: { readonly sessionId: string; readonly targetSha?: string | undefined }) {
    const session = deps.sessions.getOrThrow(input.sessionId);
    const sha = input.targetSha ?? session.checkpointSha ?? session.baseSha;
    if (!sha) throw new WorkflowActionError("NO_ROLLBACK_TARGET", "no checkpoint or baseSha recorded for this session");
    const host = deps.hosts.forHost(await deps.sessions.resolveSessionHostId(session));
    const result = await host.rollbackCheckpoint({ repoPath: session.repoPath, sha });
    deps.sessions.recordEvent(session.sessionId, "checkpoint_rolled_back", "agent", { headSha: result.headSha });
    deps.notify(session.sessionId);
    return { headSha: result.headSha };
  }
  async function worktreeCreate(input: TargetInput & {
    readonly sessionId?: string | undefined; readonly label: string;
    readonly baseRef?: string | undefined; readonly seedMode?: "head" | "working_tree_snapshot" | undefined;
  }) {
    const session = await deps.sessions.ensureForCall(input, `Worktree ${input.label}`);
    const policy = deps.getEffectivePolicy(session.projectId);
    const openCount = deps.store.listWorktrees(session.sessionId).filter((w) => w.state === "creating" || w.state === "active" || w.state === "kept").length;
    if (openCount >= policy.maxOpenWorktrees) throw new WorkflowActionError("MAX_OPEN_WORKTREES", `open worktrees (${openCount}) reached policy cap (${policy.maxOpenWorktrees})`);
    const slug = input.label.toLowerCase().replace(/[^a-z0-9_-]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 40) || "wt";
    const id = `wt_${deps.hash.randomNonce().slice(0, 12)}`;
    const branch = `wh/${session.sessionId}/${slug}`;
    const hostId = await deps.sessions.resolveSessionHostId(session);
    const host = deps.hosts.forHost(hostId);
    const baseRef = input.baseRef ?? "HEAD";
    const seedMode = input.seedMode ?? "head";
    const envApi = nativeSdk(deps.bb).environments;
    let created: { readonly worktreePath: string; readonly branch: string; readonly headSha: string };
    let environmentId: string | null = null;
    let backing: "bb_environment" | "legacy_host" = "legacy_host";
    if (typeof envApi?.experimental_create === "function") {
      const env = await envApi.experimental_create({
        projectId: session.projectId, hostId, name: input.label,
        provider: { id: "git-worktree", inputs: { branch: { kind: "default" }, folders: [] } }, wait: true, hold: "user",
      });
      const envPath = env.path ?? "";
      const envBranch = env.branchName ?? "";
      if (!env.id || envPath.length === 0 || envBranch.length === 0) {
        if (env.id) await envApi.delete?.({ environmentId: env.id }).catch(() => undefined);
        throw new WorkflowActionError("NATIVE_ENVIRONMENT_INVALID", "git-worktree environment did not return id, path, and branchName");
      }
      try {
        const prepared = await host.prepareNativeWorktree({ repoPath: session.repoPath, worktreePath: envPath, expectedBranch: envBranch, baseRef, seedMode });
        created = { worktreePath: prepared.worktreePath, branch: prepared.branch, headSha: prepared.headSha };
        environmentId = env.id;
        backing = "bb_environment";
        await envApi.update?.({ environmentId: env.id, mergeBaseBranch: session.baseBranch }).catch(() => undefined);
      } catch (error) {
        await envApi.delete?.({ environmentId: env.id }).catch(() => undefined);
        throw error;
      }
    } else {
      created = await host.createWorktree({ repoPath: session.repoPath, runId: session.sessionId, nodeExecId: id, itemKey: slug, branch, baseRef, seedMode });
    }
    const now = deps.clock.nowMs();
    const worktree: SessionWorktreeRecord = {
      id, sessionId: session.sessionId, label: input.label, path: created.worktreePath, branch: created.branch,
      state: "active", headSha: created.headSha, environmentId, backing, createdAt: now, updatedAt: now,
    };
    deps.store.putWorktree(worktree, hostId);
    deps.sessions.recordEvent(session.sessionId, "worktree_created", "agent", { worktreeId: id, branch: worktree.branch, backing, environmentId });
    deps.notify(session.sessionId);
    return { sessionId: session.sessionId, worktree };
  }
  async function scanAntiGoodhart(repoPath: string, baseSha: string | null, policy: EffectivePolicy, host: WorkflowHostPort) {
    return host.evaluateAntiGoodhart({
      repoPath,
      base: "run_base",
      ...(baseSha ? { baseSha } : {}),
      scopeGlobs: [],
      justifications: [],
      protectedGlobs: [...policy.protectedGlobs],
    });
  }
  function resolveWorktree(sessionId: string, key: string): SessionWorktreeRecord {
    const list = deps.store.listWorktrees(sessionId);
    const match = list.find((w) => w.id === key)
      ?? list.find((w) => w.label === key)
      ?? list.find((w) => w.branch === key);
    if (!match) {
      const known = list.map((w) => `${w.id} (${w.label}, ${w.state})`).join(", ") || "(none)";
      throw new WorkflowActionError("WORKTREE_NOT_FOUND", `worktree "${key}" not found; known: ${known}`);
    }
    return match;
  }
  async function worktreeList(input: TargetInput & { readonly sessionId?: string | undefined }) {
    let session = input.sessionId ? deps.sessions.getOrThrow(input.sessionId) : null;
    if (!session) {
      session = input.repoPath
        ? (input.threadId ? deps.store.findLatestSessionByThreadAndRepo(input.threadId, input.repoPath) : deps.store.findLatestSessionByRepo(input.repoPath))
        : (input.threadId ? deps.store.findLatestSessionByThread(input.threadId) : deps.store.listSessions({ limit: 1 })[0] ?? null);
    }
    if (!session) throw new WorkflowActionError("SESSION_NOT_FOUND", "no session found for worktree_list");
    await reconcileWorktrees(session.sessionId).catch(() => undefined);
    return { sessionId: session.sessionId, worktrees: deps.store.listWorktrees(session.sessionId) };
  }
  async function worktreeMerge(input: {
    readonly sessionId: string;
    readonly worktreeId: string;
    readonly message?: string | undefined;
    readonly strategy?: "reverse_merge_self_heal" | "fail_fast" | undefined;
  }) {
    const session = deps.sessions.getOrThrow(input.sessionId);
    const host = deps.hosts.forHost(await deps.sessions.resolveSessionHostId(session));
    const worktree = resolveWorktree(session.sessionId, input.worktreeId);
    const policy = deps.getEffectivePolicy(session.projectId);
    // Pre-merge Anti-Goodhart + protectedGlobs check inside the isolated worktree.
    const preScan = await scanAntiGoodhart(worktree.path, session.baseSha, policy, host);
    const preProtected = preScan.violations.filter((v) => v.ruleId === "protected_path" || v.severity === "P0");
    if (preProtected.length > 0) {
      throw new WorkflowActionError(
        "WORKTREE_MERGE_BLOCKED",
        `pre-merge guard failed: ${preProtected.map((v) => `${v.ruleId}:${v.path}`).slice(0, 6).join(", ")}`,
      );
    }
    const preHead = (await host.inspectWorkspace({ repoPath: session.repoPath })).headSha;
    const result = await host.mergeWorktree({
      repoPath: session.repoPath,
      worktreePath: worktree.path,
      selectionKey: worktree.id,
      strategy: input.strategy ?? "reverse_merge_self_heal",
      message: input.message ?? `chore: merge worktree ${worktree.label}`,
      ...(worktree.backing === "bb_environment"
        ? { expectedBranch: worktree.branch, backing: "bb_environment" as const }
        : { backing: "legacy_host" as const }),
    });
    if (result.merged) {
      // Post-merge Anti-Goodhart + protectedGlobs check on the target checkout.
      const postScan = await scanAntiGoodhart(session.repoPath, preHead ?? session.baseSha, policy, host);
      const postProtected = postScan.violations.filter((v) => v.ruleId === "protected_path");
      if (postProtected.length > 0) {
        if (preHead) await host.rollbackCheckpoint({ repoPath: session.repoPath, sha: preHead }).catch(() => undefined);
        throw new WorkflowActionError(
          "PROTECTED_VIOLATION",
          `post-merge guard rolled back merge touching protected path(s): ${postProtected.map((v) => v.path).join(", ")}`,
        );
      }
    }
    const updated: SessionWorktreeRecord = { ...worktree, state: result.merged ? "merged" : worktree.state, headSha: result.headSha ?? worktree.headSha, updatedAt: deps.clock.nowMs() };
    deps.store.putWorktree(updated, await deps.sessions.resolveSessionHostId(session));
    deps.sessions.recordEvent(session.sessionId, "worktree_merged", "agent", { worktreeId: worktree.id, merged: result.merged, conflicts: result.conflicts });
    deps.notify(session.sessionId);
    return { merged: result.merged, headSha: result.headSha, conflicts: result.conflicts, worktree: updated };
  }
  async function reconcileEnvironmentDeleted(environmentId: string) {
    const worktree = deps.store.findWorktreeByEnvironmentId(environmentId);
    if (!worktree || worktree.state === "cleaned") return null;
    const updated: SessionWorktreeRecord = { ...worktree, state: "cleaned", updatedAt: deps.clock.nowMs() };
    deps.store.putWorktree(updated);
    deps.sessions.recordEvent(worktree.sessionId, "worktree_external_cleaned", "host", { worktreeId: worktree.id, environmentId, reason: "environment_deleted" });
    deps.notify(worktree.sessionId);
    return updated;
  }
  async function reconcileWorktrees(sessionId?: string) {
    const open = deps.store.listOpenWorktrees().filter((wt) => (!sessionId || wt.sessionId === sessionId) && wt.backing === "bb_environment" && Boolean(wt.environmentId));
    const converged: string[] = [];
    const getEnv = nativeSdk(deps.bb).environments?.get;
    if (typeof getEnv !== "function") return { converged };
    for (const wt of open) {
      const environmentId = wt.environmentId!;
      try {
        const env = await getEnv({ environmentId });
        if (!env || env.status === "destroyed" || env.lifecycle?.phase === "destroyed") {
          await reconcileEnvironmentDeleted(environmentId);
          converged.push(wt.id);
        }
      } catch (error) {
        if (isNotFound(error)) { await reconcileEnvironmentDeleted(environmentId); converged.push(wt.id); }
      }
    }
    return { converged };
  }
  async function worktreeCleanup(input: {
    readonly sessionId: string; readonly worktreeId: string; readonly deleteBranch?: boolean | undefined;
    readonly archiveThreads?: boolean | undefined; readonly force?: boolean | undefined;
  }) {
    const session = deps.sessions.getOrThrow(input.sessionId);
    const hostId = await deps.sessions.resolveSessionHostId(session);
    const host = deps.hosts.forHost(hostId);
    const worktree = resolveWorktree(session.sessionId, input.worktreeId);
    const now = deps.clock.nowMs();
    if (worktree.backing === "bb_environment" && worktree.environmentId) {
      const environmentId = worktree.environmentId;
      const sdk = nativeSdk(deps.bb);
      const envApi = sdk.environments ?? {};
      const listed: { readonly id: string; readonly status?: string | null }[] = [];
      if (typeof sdk.threads?.list === "function") {
        for (let offset = 0; ; offset += 100) {
          const page = await sdk.threads.list({ environmentId, archived: false, limit: 100, offset });
          listed.push(...page);
          if (page.length < 100) break;
        }
      }
      const activeStatuses = new Set(["active", "pending", "starting", "stopping"]);
      const active = listed.filter((thread) => thread.status && activeStatuses.has(thread.status));
      if (active.length > 0 && input.force !== true) {
        throw new WorkflowActionError("WORKTREE_HAS_ACTIVE_THREADS", `environment ${environmentId} still has active thread(s): ${active.map((t) => t.id).join(", ")}`);
      }
      const remaining = listed.filter((thread) => !thread.status || !activeStatuses.has(thread.status));
      if (remaining.length > 0 && input.archiveThreads !== true && input.force !== true) {
        throw new WorkflowActionError("WORKTREE_HAS_UNARCHIVED_THREADS", `environment ${environmentId} has unarchived thread(s): ${remaining.map((t) => t.id).join(", ")}; archive them or pass archiveThreads: true`);
      }
      if ((input.archiveThreads === true || input.force === true) && listed.length > 0) {
        if (typeof envApi.archiveThreads !== "function") throw new WorkflowActionError("WORKTREE_ARCHIVE_UNAVAILABLE", "environment archiveThreads API is unavailable");
        await envApi.archiveThreads({ environmentId });
      }
      if (typeof envApi.delete !== "function") throw new WorkflowActionError("WORKTREE_DELETE_UNAVAILABLE", "environment delete API is unavailable");
      await envApi.delete({ environmentId });
      let branchDeleted = false;
      if (input.deleteBranch !== false) {
        const deleted = await host.deleteWorktreeBranch({ repoPath: session.repoPath, branch: worktree.branch, protectedBranch: session.baseBranch });
        branchDeleted = deleted.deleted;
      }
      deps.store.putWorktree({ ...worktree, state: "cleaned", updatedAt: now }, hostId);
      deps.sessions.recordEvent(session.sessionId, "worktree_cleaned", "agent", { worktreeId: worktree.id, environmentId, branchDeleted });
      deps.notify(session.sessionId);
      return { cleaned: true, branchDeleted };
    }
    const result = await host.cleanupWorktree({ repoPath: session.repoPath, worktreePath: worktree.path, deleteBranch: input.deleteBranch ?? true });
    deps.store.putWorktree({ ...worktree, state: "cleaned", updatedAt: now }, hostId);
    deps.sessions.recordEvent(session.sessionId, "worktree_cleaned", "agent", { worktreeId: worktree.id });
    deps.notify(session.sessionId);
    return result;
  }
  async function commit(input: TargetInput & {
    readonly sessionId?: string | undefined; readonly message: string; readonly paths?: readonly string[] | undefined;
    readonly requireGateTier?: GateTier | undefined; readonly requireZeroBlockingFindings?: boolean | undefined;
  }) {
    const session = await deps.sessions.ensureForCall(input, input.message.slice(0, 60));
    const host = deps.hosts.forHost(await deps.sessions.resolveSessionHostId(session));
    const policy = deps.getEffectivePolicy(session.projectId);
    const phases = deps.store.listPhases(session.sessionId);
    const playbook = await deps.sessions.loadPlaybookFor(session);
    const activePhase = phases.find((p) => p.phaseId === session.activePhaseId) ?? null;
    const activeDef = playbook?.phases.find((p) => p.id === session.activePhaseId) ?? null;
    const inspected = await host.inspectWorkspace({ repoPath: session.repoPath });
    if (!inspected.isGitRepo) throw new WorkflowActionError("NOT_GIT_REPOSITORY", "workspace.commit requires a git repository");
    const currentFingerprint = await host.captureWorkspaceFingerprint({ repoPath: session.repoPath, workspaceMode: "scoped_inplace" });
    const candidatePaths = input.paths && input.paths.length > 0
      ? inspected.dirtyPaths.filter((file) => input.paths!.some((pattern) => globMatches(pattern, file)))
      : inspected.dirtyPaths;
    const protectedViolations = candidatePaths.filter((file) => policy.protectedGlobs.some((glob) => globMatches(glob, file)));
    const agReport = await scanAntiGoodhart(session.repoPath, inspected.headSha ?? session.baseSha, policy, host).catch(() => null);
    const agViolations = agReport
      ? agReport.violations
        .filter((v) => v.severity === "P0")
        .filter((v) => !input.paths?.length || input.paths.some((p) => globMatches(p, v.path)))
        .map((v) => `${v.ruleId}:${v.path}`)
      : [];
    const eligibility = evaluateCommitEligibility({
      baseSha: session.baseSha,
      headSha: inspected.headSha,
      currentFingerprint,
      gateLedgers: deps.store.listGateLedgers(session.sessionId),
      reviewRounds: deps.store.listReviewRounds(session.sessionId),
      findings: deps.store.listFindings(session.sessionId),
      protectedViolations,
      antiGoodhartViolations: agViolations,
      policy,
      ...(input.requireGateTier ?? activePhase?.requireGateTier
        ? { requireGateTier: (input.requireGateTier ?? activePhase?.requireGateTier)! }
        : {}),
      minBlockingSeverity: activeDef?.reviewPreset?.minBlockingSeverity ?? "P1",
      requireZeroBlockingFindings: Boolean(input.requireZeroBlockingFindings ?? activePhase?.requireZeroBlockingFindings),
      requireHumanSignoff: Boolean(activePhase?.requireHumanSignoff),
      signoffApproved: session.signoffApprovedAt !== null,
    });
    if (!eligibility.ok) throw new WorkflowActionError(eligibility.code, eligibility.message);
    const committed = await host.localCommitOnly({
      repoPath: session.repoPath,
      runId: session.sessionId,
      message: input.message,
      ...(input.paths && input.paths.length > 0 ? { allowPaths: [...input.paths] } : {}),
      ...(inspected.headSha ? { expectedHeadSha: inspected.headSha } : {}),
    });
    // For a multi-commit split (`paths[]`), committing a verified subset moves only
    // staged files into HEAD without modifying any remaining bytes on disk. Refresh
    // the verified gate's continuation fingerprint so the next split commit passes
    // cleanly while any single-byte edit between commits still trips `STALE_GATE`.
    if (input.paths && input.paths.length > 0) {
      const verifiedLedger = deps.store.getGateLedger(eligibility.gateLedgerId);
      if (verifiedLedger?.status === "passed") {
        const postFingerprint = await host.captureWorkspaceFingerprint({ repoPath: session.repoPath, workspaceMode: "scoped_inplace" }).catch(() => null);
        if (postFingerprint) {
          deps.store.putGateLedger({
            ...verifiedLedger,
            headSha: committed.sha,
            treeFingerprint: postFingerprint,
          });
        }
      }
    }
    const now = deps.clock.nowMs();
    deps.store.putCommit({ id: `cmt_${deps.hash.randomNonce().slice(0, 12)}`, sessionId: session.sessionId, sha: committed.sha, message: input.message, paths: input.paths ? [...input.paths] : [], gateLedgerId: eligibility.gateLedgerId, createdAt: now });
    deps.sessions.recordEvent(session.sessionId, "local_commit_created", "agent", { sha: committed.sha, gateLedgerId: eligibility.gateLedgerId, paths: input.paths ?? [] });
    deps.notify(session.sessionId);
    return {
      sha: committed.sha,
      gateLedgerId: eligibility.gateLedgerId,
      paths: input.paths ? [...input.paths] : [],
      auditStatus: eligibility.audit.auditStatus,
      message: input.message,
    };
  }
  return {
    checkpoint, rollback, worktreeCreate, worktreeList, worktreeMerge, worktreeCleanup, commit,
    reconcileEnvironmentDeleted, reconcileWorktrees,
  };
}
export type WorkspaceService = ReturnType<typeof createWorkspaceService>;
