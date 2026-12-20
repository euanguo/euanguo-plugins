import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { evaluateSessionAudit } from "../kernel/commit-guard.ts";
import type {
  PhaseStatus, SessionAudit, SessionPhaseView, SessionStatus, SessionSummary, TierScope,
} from "../lib/domain-types.ts";
import { compilePlaybookToRoutingSkill, type PlaybookSpec } from "../lib/playbook.ts";
import type { EffectivePolicy } from "../lib/policy-schema.ts";
import { globMatches } from "../lib/scope-glob.ts";
import { WorkflowActionError } from "./action-errors.ts";
import type { PlaybookStore } from "./playbook-store.ts";
import type { ClockPort, HashPort, WorkflowHostPort } from "./ports.ts";
import { resolveRunTarget } from "./run-target.ts";
import type { SkillPackStore } from "./skill-pack-store.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";

/** Session lifecycle service: soft phase tracking, zero-ceremony auto-binding, and honest live git audits. */

export interface SessionServiceDeps {
  readonly bb: BbPluginApi;
  readonly store: WorkflowSqliteStore;
  readonly host: WorkflowHostPort;
  readonly playbookStore: PlaybookStore;
  readonly skillPackStore: SkillPackStore;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly resolveHostId: (preferred?: string | null) => Promise<string>;
  readonly notify: (sessionId?: string | null) => void;
  readonly cancelRunningReviews?: (sessionId: string, reason: string) => Promise<readonly string[]>;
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
  async function loadPlaybookFor(session: SessionRecord): Promise<PlaybookSpec | null> {
    if (!session.playbookId) return null;
    const found = await deps.playbookStore.get(session.playbookId, {
      ...(session.playbookScope ? { scope: session.playbookScope } : {}),
      projectKey: session.projectKey,
      repoPath: session.repoPath,
    });
    return found?.spec ?? null;
  }

  async function computeLiveAudit(session: SessionRecord, phases: readonly SessionPhaseView[], playbook: PlaybookSpec | null): Promise<SessionAudit> {
    const policy = deps.getEffectivePolicy(session.projectId);
    const gateLedgers = deps.store.listGateLedgers(session.sessionId);
    const reviewRounds = deps.store.listReviewRounds(session.sessionId);
    const findings = deps.store.listFindings(session.sessionId);
    const activePhase = phases.find((p) => p.phaseId === session.activePhaseId) ?? null;
    const activeDef = playbook?.phases.find((p) => p.id === session.activePhaseId) ?? null;

    let headSha: string | null = session.baseSha;
    let currentFingerprint = null;
    let protectedViolations: string[] = [];
    let workingTreeClean = false;

    try {
      const inspected = await deps.host.inspectWorkspace({ repoPath: session.repoPath });
      if (inspected.isGitRepo) {
        headSha = inspected.headSha;
        workingTreeClean = inspected.dirtyPaths.length === 0;
        currentFingerprint = await deps.host.captureWorkspaceFingerprint({
          repoPath: session.repoPath,
          workspaceMode: "scoped_inplace",
        });
        const touched = new Set<string>(inspected.dirtyPaths);
        if (session.baseSha && inspected.headSha && inspected.headSha !== session.baseSha) {
          try {
            const diff = await deps.host.readDiff({
              repoPath: session.repoPath,
              base: "run_base",
              baseSha: session.baseSha,
              mode: "stat",
            });
            for (const file of diff.filesChanged) touched.add(file);
          } catch { /* keep dirtyPaths */ }
        }
        protectedViolations = [...touched].filter((file) =>
          policy.protectedGlobs.some((glob) => globMatches(glob, file)));
      }
    } catch { /* non-git or offline host reports null fingerprint -> stale_gate */ }

    const requireHumanSignoff = Boolean(activePhase?.requireHumanSignoff || phases.some((p) => p.requireHumanSignoff && p.status === "active"));
    const minBlockingSeverity = activeDef?.reviewPreset?.minBlockingSeverity ?? "P1";
    const verifiedCommitShas = deps.store.listCommits(session.sessionId)
      .filter((c) => c.gateLedgerId !== null)
      .map((c) => c.sha);

    return evaluateSessionAudit({
      baseSha: session.baseSha,
      headSha,
      currentFingerprint,
      gateLedgers,
      findings,
      protectedViolations,
      policy,
      ...(activePhase?.requireGateTier ? { requiredGateTiers: [activePhase.requireGateTier] } : {}),
      minBlockingSeverity,
      requireHumanSignoff,
      signoffApproved: session.signoffApprovedAt !== null,
      verifiedCommitShas,
      workingTreeClean,
      reviewRounds,
    });
  }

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
      () => deps.resolveHostId(input.hostId),
    );
    if (!target.environmentPath) {
      throw new WorkflowActionError("REPO_PATH_REQUIRED", "provide repoPath or run from a project thread with a ready environment");
    }
    let baseSha: string | null = null;
    let baseBranch = target.baseBranch;
    try {
      const inspected = await deps.host.inspectWorkspace({ repoPath: target.environmentPath });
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
  }, actor = "agent") {
    const target = await resolveRepoAndBase(input);
    const now = deps.clock.nowMs();
    const sessionId = `ses_${deps.hash.randomNonce().slice(0, 12)}`;
    let playbook: PlaybookSpec | null = null;
    let playbookScope: TierScope | null = null;

    if (input.playbookId) {
      const found = await deps.playbookStore.get(input.playbookId, {
        ...(input.playbookScope ? { scope: input.playbookScope } : {}),
        projectKey: target.projectKey,
        repoPath: target.repoPath,
      });
      if (!found) {
        const all = await deps.playbookStore.list(target.projectKey, target.repoPath);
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
      createdAt: now,
      updatedAt: now,
    };
    deps.store.putSession(session);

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

    recordEvent(sessionId, "session_started", actor, { playbookId: session.playbookId, phaseId: session.activePhaseId });

    let routingSkill: string | null = null;
    if (playbook) {
      const packs = await deps.skillPackStore.list(target.projectKey, target.repoPath);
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

  async function status(input: { readonly sessionId?: string | undefined; readonly threadId?: string | undefined; readonly repoPath?: string | undefined }) {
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
    const worktrees = deps.store.listWorktrees(session.sessionId);
    const commits = deps.store.listCommits(session.sessionId);
    const events = deps.store.listEvents(session.sessionId, 100);
    const audit = await computeLiveAudit(session, phases, playbook);
    const siblingActiveSessions = session.originThreadId
      ? deps.store.listActiveSessionsByThread(session.originThreadId, session.sessionId).map(toSummary)
      : [];
    return { session: toSummary(session), phases, playbook, gateLedgers, reviewRounds, findings, worktrees, commits, events, audit, siblingActiveSessions };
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

  async function finish(input: { readonly sessionId: string; readonly status: "completed" | "abandoned" | "paused"; readonly summary?: string | undefined }, actor = "agent") {
    const session = getOrThrow(input.sessionId);
    const isTerminal = input.status === "completed" || input.status === "abandoned";
    const cancelledReviewRoundIds = isTerminal && deps.cancelRunningReviews
      ? [...await deps.cancelRunningReviews(session.sessionId, `Session finished (${input.status})`)]
      : [];
    const updated: SessionRecord = { ...session, status: input.status, updatedAt: deps.clock.nowMs() };
    deps.store.putSession(updated);
    recordEvent(session.sessionId, "session_finished", actor, {
      status: input.status, summary: input.summary ?? null,
      ...(cancelledReviewRoundIds.length > 0 ? { cancelledReviewRoundIds } : {}),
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
    return { session: toSummary(updated), audit, uncleanedWorktrees, cancelledReviewRoundIds, warnings };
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
    start, ensureForCall, getOrThrow, status, list, advance, decision, finish, approveSignoff,
    computeLiveAudit, loadPlaybookFor, recordEvent, toSummary,
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
