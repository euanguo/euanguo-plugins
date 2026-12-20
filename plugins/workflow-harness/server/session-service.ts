import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type {
  PhaseStatus, SessionPhaseView, SessionStatus, SessionSummary, TierScope,
} from "../lib/domain-types.ts";
import { compilePlaybookToRoutingSkill, type PlaybookSpec } from "../lib/playbook.ts";
import type { EffectivePolicy } from "../lib/policy-schema.ts";
import { WorkflowActionError } from "./action-errors.ts";
import type { PlaybookStore } from "./playbook-store.ts";
import type { ClockPort, HashPort, WorkflowHostRouter } from "./ports.ts";
import { resolveRunTarget } from "./run-target.ts";
import { createSessionAuditor } from "./session-audit.ts";
import { resolveSessionHostIdFor } from "./session-host.ts";
import type { SkillPackStore } from "./skill-pack-store.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";
import { collectWaveLanes, rebindSession, resolveAutoParentSessionId } from "./wave-aggregator.ts";
/** Session lifecycle service: soft phase tracking, zero-ceremony auto-binding, and honest live git audits. */
export interface SessionServiceDeps {
  readonly bb: BbPluginApi;
  readonly store: WorkflowSqliteStore;
  readonly hosts: WorkflowHostRouter;
  readonly playbookStore: PlaybookStore;
  readonly skillPackStore: SkillPackStore;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly notify: (sessionId?: string | null) => void;
  readonly cancelRunningReviews?: (sessionId: string, reason: string) => Promise<readonly string[]>;
  readonly cancelRunningGates?: (sessionId: string, reason: string) => Promise<readonly string[]>;
  readonly cleanupReviewSnapshots?: (sessionId: string) => Promise<void>;
  readonly reconcileWorktrees?: (sessionId?: string) => Promise<unknown>;
}
export interface TargetInput {
  readonly projectId?: string | undefined;
  readonly projectKey?: string | undefined;
  readonly hostId?: string | undefined;
  readonly environmentId?: string | undefined;
  readonly repoPath?: string | undefined;
  readonly baseBranch?: string | undefined;
  readonly threadId?: string | undefined;
}
function toSummary(record: SessionRecord): SessionSummary {
  const { checkpointSha: _checkpoint, ...summary } = record;
  return summary;
}
export function createSessionService(deps: SessionServiceDeps) {
  const resolveSessionHostId = (session: SessionRecord): Promise<string> =>
    resolveSessionHostIdFor({ bb: deps.bb, store: deps.store, hosts: deps.hosts }, session);
  async function loadPlaybookFor(session: SessionRecord): Promise<PlaybookSpec | null> {
    if (!session.playbookId) return null;
    const hostId = await resolveSessionHostId(session);
    const found = await deps.playbookStore.get(session.playbookId, {
      ...(session.playbookScope ? { scope: session.playbookScope } : {}),
      projectKey: session.projectKey,
      repoPath: session.repoPath,
      hostId,
    });
    return found?.spec ?? null;
  }
  const computeLiveAudit = createSessionAuditor({
    store: deps.store,
    hosts: deps.hosts,
    getEffectivePolicy: deps.getEffectivePolicy,
    resolveSessionHostId,
  });
  function recordEvent(sessionId: string, eventType: string, actor: string, payload: Readonly<Record<string, unknown>>): void {
    deps.store.appendEvent({
      sessionId,
      eventKey: `${eventType}:${deps.clock.nowMs()}:${deps.hash.randomNonce().slice(0, 8)}`,
      eventType,
      actor,
      payload,
      createdAt: deps.clock.nowMs(),
    });
  }
  async function resolveRepoAndBase(input: TargetInput) {
    const projectId = input.projectId ?? "default";
    const target = await resolveRunTarget(
      deps.bb,
      {
        projectId,
        ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
        ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
        ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
        ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
      },
      () => deps.hosts.resolveDefaultHostId(input.hostId),
    );
    if (!target.environmentPath) {
      throw new WorkflowActionError("REPO_PATH_REQUIRED", "provide repoPath or run from a project thread with a ready environment");
    }
    let baseSha: string | null = null;
    let baseBranch = target.baseBranch;
    try {
      const host = deps.hosts.forHost(target.hostId);
      const inspected = await host.inspectWorkspace({ repoPath: target.environmentPath });
      if (inspected.isGitRepo) {
        baseSha = inspected.headSha;
        if (inspected.branch) baseBranch = inspected.branch;
      }
    } catch { /* non-git directory still tracks sessions */ }
    return {
      projectId,
      projectKey: input.projectKey ?? projectId,
      hostId: target.hostId,
      environmentId: target.environmentId,
      repoPath: target.environmentPath,
      baseBranch,
      baseSha,
    };
  }
  async function start(input: TargetInput & {
    readonly title?: string | undefined;
    readonly task: string;
    readonly playbookId?: string | undefined;
    readonly playbookScope?: TierScope | undefined;
    readonly phaseId?: string | undefined;
    readonly parentSessionId?: string | undefined;
    readonly waveLabel?: string | undefined;
    readonly scopeGlobs?: readonly string[] | undefined;
  }, actor = "agent") {
    const target = await resolveRepoAndBase(input);
    const parentSessionId = input.parentSessionId
      ?? (input.threadId ? await resolveAutoParentSessionId(deps.bb, deps.store, input.threadId) : null);
    const now = deps.clock.nowMs();
    const sessionId = `ses_${deps.hash.randomNonce().slice(0, 12)}`;
    let playbook: PlaybookSpec | null = null;
    let playbookScope: TierScope | null = null;
    if (input.playbookId) {
      const found = await deps.playbookStore.get(input.playbookId, {
        ...(input.playbookScope ? { scope: input.playbookScope } : {}),
        projectKey: target.projectKey,
        repoPath: target.repoPath,
        hostId: target.hostId,
      });
      if (!found) {
        const all = await deps.playbookStore.list(target.projectKey, target.repoPath, target.hostId);
        throw new WorkflowActionError(
          "PLAYBOOK_NOT_FOUND",
          `playbook "${input.playbookId}" not found; available: ${all.map((p) => p.id).join(", ")}`,
        );
      }
      playbook = found.spec;
      playbookScope = found.scope;
    }
    const startPhase = input.phaseId
      ? playbook?.phases.find((p) => p.id === input.phaseId) ?? null
      : playbook?.phases[0] ?? null;
    if (input.phaseId && playbook && !startPhase) {
      throw new WorkflowActionError(
        "PHASE_NOT_FOUND",
        `phase "${input.phaseId}" not in "${playbook.id}"; available: ${playbook.phases.map((p) => p.id).join(", ")}`,
      );
    }
    const session: SessionRecord = {
      sessionId,
      ...target,
      originThreadId: input.threadId ?? null,
      title: input.title ?? (playbook ? `${playbook.title}: ${input.task.slice(0, 60)}` : input.task.slice(0, 80)),
      task: input.task,
      playbookId: playbook?.id ?? null,
      playbookScope,
      activePhaseId: startPhase?.id ?? null,
      status: "active",
      checkpointSha: null,
      signoffApprovedAt: null,
      signoffNote: null,
      decisions: [],
      parentSessionId: parentSessionId ?? null, waveLabel: input.waveLabel ?? null,
      scopeGlobs: input.scopeGlobs ? [...input.scopeGlobs] : [], createdAt: now, updatedAt: now,
    };
    deps.store.putSession(session);
    deps.store.putSessionLineage({
      sessionId, parentSessionId: parentSessionId ?? null,
      waveLabel: input.waveLabel ?? null, scopeGlobs: input.scopeGlobs ?? [],
    });
    const phases: SessionPhaseView[] = [];
    if (playbook) {
      for (const def of playbook.phases) {
        const active = def.id === startPhase?.id;
        const phase: SessionPhaseView = {
          phaseId: def.id,
          title: def.title,
          kind: def.kind,
          status: active ? "active" : "pending",
          visitCount: active ? 1 : 0,
          note: null,
          optional: def.optional === true,
          skillPackId: def.skillPackId ?? null,
          requireGateTier: def.requireGateTier ?? null,
          requireZeroBlockingFindings: def.requireZeroBlockingFindings === true,
          requireHumanSignoff: def.requireHumanSignoff === true,
          allowMultiCommit: def.allowMultiCommit === true,
          updatedAt: now,
        };
        deps.store.putPhase(sessionId, phase);
        phases.push(phase);
      }
    }
    recordEvent(sessionId, "session_started", actor, {
      playbookId: session.playbookId, phaseId: session.activePhaseId,
      parentSessionId: parentSessionId ?? null, waveLabel: input.waveLabel ?? null,
    });
    let routingSkill: string | null = null;
    if (playbook) {
      const packs = await deps.skillPackStore.list(target.projectKey, target.repoPath, target.hostId);
      routingSkill = compilePlaybookToRoutingSkill(playbook, {
        packs: packs.map((p) => p.spec),
        policy: deps.getEffectivePolicy(session.projectId),
        ...(startPhase ? { phaseId: startPhase.id } : {}),
        mode: input.phaseId ? "resume_from" : "full",
      });
    }
    const audit = await computeLiveAudit(session, phases, playbook);
    deps.notify(sessionId);
    return { session: toSummary(session), routingSkill, audit };
  }
  /** Zero-ceremony auto-session: calling `wh_gate`/`wh_review`/`wh_workspace` in a normal chat binds one automatically. */
  async function ensureForCall(input: TargetInput & { readonly sessionId?: string | undefined }, fallbackTitle: string): Promise<SessionRecord> {
    if (input.sessionId) {
      const found = deps.store.getSession(input.sessionId);
      if (!found) throw new WorkflowActionError("SESSION_NOT_FOUND", `session "${input.sessionId}" does not exist`);
      return found;
    }
    if (input.threadId) {
      const existing = input.repoPath
        ? deps.store.findLatestSessionByThreadAndRepo(input.threadId, input.repoPath)
        : deps.store.findLatestSessionByThread(input.threadId);
      if (existing && (existing.status === "active" || existing.status === "paused" || existing.status === "awaiting_signoff")) {
        return existing;
      }
    }
    const created = await start({ ...input, title: fallbackTitle, task: fallbackTitle }, "auto");
    return deps.store.getSession(created.session.sessionId)!;
  }
  function getOrThrow(sessionId: string): SessionRecord {
    const found = deps.store.getSession(sessionId);
    if (!found) throw new WorkflowActionError("SESSION_NOT_FOUND", `session "${sessionId}" does not exist`);
    return found;
  }
  async function status(input: {
    readonly sessionId?: string | undefined;
    readonly threadId?: string | undefined;
    readonly repoPath?: string | undefined;
    readonly includeDescendants?: boolean | undefined;
  }) {
    let session: SessionRecord | null;
    if (input.sessionId) {
      session = getOrThrow(input.sessionId);
    } else if (input.repoPath) {
      session = input.threadId
        ? deps.store.findLatestSessionByThreadAndRepo(input.threadId, input.repoPath)
        : deps.store.findLatestSessionByRepo(input.repoPath);
      if (!session) {
        throw new WorkflowActionError(
          "SESSION_NOT_FOUND",
          `no session found for repoPath "${input.repoPath}"; start one with wh_session(action="start"), pass sessionId, or inspect wh_session(action="list")`,
        );
      }
    } else {
      session = input.threadId
        ? deps.store.findLatestSessionByThread(input.threadId)
        : deps.store.listSessions({ limit: 1 })[0] ?? null;
    }
    if (!session) throw new WorkflowActionError("SESSION_NOT_FOUND", "no session found; start one with wh_session(action=\"start\")");
    const phases = deps.store.listPhases(session.sessionId);
    const playbook = await loadPlaybookFor(session);
    const gateLedgers = deps.store.listGateLedgers(session.sessionId);
    const reviewRounds = deps.store.listReviewRounds(session.sessionId);
    const findings = deps.store.listFindings(session.sessionId);
    if (deps.reconcileWorktrees) await deps.reconcileWorktrees(session.sessionId).catch(() => undefined);
    const worktrees = deps.store.listWorktrees(session.sessionId);
    const commits = deps.store.listCommits(session.sessionId);
    const events = deps.store.listEvents(session.sessionId, 100);
    const audit = await computeLiveAudit(session, phases, playbook);
    const latest = deps.store.getSession(session.sessionId) ?? session;
    const siblingActiveSessions = latest.originThreadId
      ? deps.store.listActiveSessionsByThread(latest.originThreadId, latest.sessionId).map(toSummary)
      : [];
    const waveLanes = input.includeDescendants === false ? undefined : await collectWaveLanes(deps.bb, deps.store, latest);
    return {
      session: toSummary(latest), phases, playbook, gateLedgers, reviewRounds, findings,
      worktrees, commits, events, audit, siblingActiveSessions,
      ...(waveLanes === undefined ? {} : { waveLanes }),
    };
  }
  function list(filter?: { readonly projectId?: string | undefined; readonly status?: SessionStatus | undefined; readonly limit?: number | undefined }) {
    const clean = {
      ...(filter?.projectId ? { projectId: filter.projectId } : {}),
      ...(filter?.status ? { status: filter.status } : {}),
      ...(filter?.limit ? { limit: filter.limit } : {}),
    };
    return {
      sessions: deps.store.listSessions(clean).map(toSummary),
      total: deps.store.countSessions(clean),
    };
  }
  async function advance(input: { readonly sessionId: string; readonly phaseId: string; readonly status?: PhaseStatus | undefined; readonly note?: string | undefined }, actor = "agent") {
    const session = getOrThrow(input.sessionId);
    const phases = deps.store.listPhases(session.sessionId);
    const target = phases.find((p) => p.phaseId === input.phaseId);
    if (!target) {
      throw new WorkflowActionError(
        "PHASE_NOT_FOUND",
        `phase "${input.phaseId}" not in session; available: ${phases.map((p) => p.phaseId).join(", ") || "(adhoc session)"}`,
      );
    }
    const now = deps.clock.nowMs();
    const nextStatus: PhaseStatus = input.status ?? "active";
    const updatedTarget: SessionPhaseView = {
      ...target,
      status: nextStatus,
      visitCount: nextStatus === "active" ? target.visitCount + 1 : target.visitCount,
      note: input.note ?? target.note,
      updatedAt: now,
    };
    if (nextStatus === "active") {
      for (const phase of phases) {
        if (phase.phaseId !== target.phaseId && phase.status === "active") {
          deps.store.putPhase(session.sessionId, { ...phase, status: "completed", updatedAt: now });
        }
      }
    }
    deps.store.putPhase(session.sessionId, updatedTarget);
    const nextSession: SessionRecord = {
      ...session,
      activePhaseId: nextStatus === "active" ? target.phaseId : session.activePhaseId,
      updatedAt: now,
    };
    deps.store.putSession(nextSession);
    recordEvent(session.sessionId, "phase_advanced", actor, { phaseId: target.phaseId, status: nextStatus, note: input.note ?? null });
    const playbook = await loadPlaybookFor(nextSession);
    const phaseDef = playbook?.phases.find((p) => p.id === target.phaseId) ?? null;
    deps.notify(session.sessionId);
    return {
      session: toSummary(nextSession),
      phases: deps.store.listPhases(session.sessionId),
      activePhaseGuidance: phaseDef ? `${phaseDef.title}: ${phaseDef.guidance}` : null,
    };
  }
  function decision(input: { readonly sessionId: string; readonly key: string; readonly value: string; readonly reason?: string | undefined }, actor = "agent") {
    const session = getOrThrow(input.sessionId);
    const now = deps.clock.nowMs();
    const nextDecisions = [
      ...session.decisions.filter((d) => d.key !== input.key),
      { key: input.key, value: input.value, reason: input.reason ?? null, at: now },
    ].slice(-200);
    const updated: SessionRecord = { ...session, decisions: nextDecisions, updatedAt: now };
    deps.store.putSession(updated);
    recordEvent(session.sessionId, "decision_recorded", actor, { key: input.key, value: input.value });
    deps.notify(session.sessionId);
    return { session: toSummary(updated) };
  }
  async function finish(input: {
    readonly sessionId: string;
    readonly status: "completed" | "abandoned" | "paused";
    readonly summary?: string | undefined;
    readonly cancelRunningGates?: boolean | undefined;
  }, actor = "agent") {
    const session = getOrThrow(input.sessionId);
    const isTerminal = input.status === "completed" || input.status === "abandoned";
    const cancelledReviewRoundIds = isTerminal && deps.cancelRunningReviews
      ? [...await deps.cancelRunningReviews(session.sessionId, `Session finished (${input.status})`)]
      : [];
    const cancelledGateLedgerIds = isTerminal && input.cancelRunningGates === true && deps.cancelRunningGates
      ? [...await deps.cancelRunningGates(session.sessionId, `Session finished (${input.status})`)]
      : [];
    if (isTerminal && deps.cleanupReviewSnapshots) {
      await deps.cleanupReviewSnapshots(session.sessionId).catch(() => undefined);
    }
    const updated: SessionRecord = { ...session, status: input.status, updatedAt: deps.clock.nowMs() };
    deps.store.putSession(updated);
    if (isTerminal) deps.store.deleteSessionScopeHashes(session.sessionId);
    recordEvent(session.sessionId, "session_finished", actor, {
      status: input.status, summary: input.summary ?? null,
      ...(cancelledReviewRoundIds.length > 0 ? { cancelledReviewRoundIds } : {}),
      ...(cancelledGateLedgerIds.length > 0 ? { cancelledGateLedgerIds } : {}),
    });
    const uncleanedWorktrees = isTerminal
      ? deps.store.listWorktrees(session.sessionId).filter((w) => w.state !== "cleaned")
      : [];
    const runningGates = isTerminal
      ? deps.store.listGateLedgers(session.sessionId).filter((g) => g.status === "running")
      : [];
    const warnings = [
      ...uncleanedWorktrees.map((w) =>
        `uncleaned worktree ${w.id} (${w.label}, ${w.state}): run wh_workspace(action="worktree_cleanup", sessionId="${session.sessionId}", worktreeId="${w.id}")`),
      ...runningGates.map((g) => `running gate ${g.id} (${g.tier}) is still executing in the background`),
    ];
    const phases = deps.store.listPhases(session.sessionId);
    const playbook = await loadPlaybookFor(updated);
    const audit = await computeLiveAudit(updated, phases, playbook);
    deps.notify(session.sessionId);
    return {
      session: toSummary(updated), audit, uncleanedWorktrees, cancelledReviewRoundIds,
      ...(input.cancelRunningGates === true ? { cancelledGateLedgerIds } : {}),
      warnings,
    };
  }
  async function rebind(input: { readonly sessionId: string; readonly targetThreadId?: string | undefined }, callerThreadId: string | null) {
    const result = await rebindSession(
      { bb: deps.bb, store: deps.store, clock: deps.clock, hash: deps.hash },
      input,
      callerThreadId,
    );
    deps.notify(result.session.sessionId);
    return result;
  }
  async function approveSignoff(input: { readonly sessionId: string; readonly note?: string | undefined }, callerVerifiedUi: boolean) {
    if (!callerVerifiedUi) {
      throw new WorkflowActionError("UI_ONLY_ACTION", "delivery sign-off requires a verified BB UI client");
    }
    const session = getOrThrow(input.sessionId);
    const now = deps.clock.nowMs();
    const updated: SessionRecord = {
      ...session,
      status: session.status === "awaiting_signoff" ? "active" : session.status,
      signoffApprovedAt: now,
      signoffNote: input.note ?? null,
      updatedAt: now,
    };
    deps.store.putSession(updated);
    recordEvent(session.sessionId, "delivery_signoff_approved", "ui_human", { note: input.note ?? null });
    const phases = deps.store.listPhases(session.sessionId);
    const playbook = await loadPlaybookFor(updated);
    const audit = await computeLiveAudit(updated, phases, playbook);
    deps.notify(session.sessionId);
    return { session: toSummary(updated), audit };
  }
  return {
    start, ensureForCall, getOrThrow, status, list, advance, decision, finish, rebind, approveSignoff,
    computeLiveAudit, loadPlaybookFor, recordEvent, toSummary, resolveSessionHostId,
  };
}
export type SessionService = ReturnType<typeof createSessionService>;
