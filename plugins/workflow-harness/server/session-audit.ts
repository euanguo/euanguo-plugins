import { evaluateSessionAudit } from "../kernel/commit-guard.ts";
import type { SessionAudit, SessionPhaseView } from "../lib/domain-types.ts";
import type { PlaybookSpec } from "../lib/playbook.ts";
import type { EffectivePolicy } from "../lib/policy-schema.ts";
import { globMatches } from "../lib/scope-glob.ts";
import type { WorkflowHostRouter } from "./ports.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";

/** Computes the honest live audit for a session on its resolved host. */

export function createSessionAuditor(deps: {
  readonly store: WorkflowSqliteStore;
  readonly hosts: WorkflowHostRouter;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly resolveSessionHostId: (session: SessionRecord) => Promise<string>;
}) {
  return async function computeLiveAudit(
    session: SessionRecord,
    phases: readonly SessionPhaseView[],
    playbook: PlaybookSpec | null,
  ): Promise<SessionAudit> {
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

    const hostId = await deps.resolveSessionHostId(session);
    try {
      const host = deps.hosts.forHost(hostId);
      const inspected = await host.inspectWorkspace({ repoPath: session.repoPath });
      if (inspected.isGitRepo) {
        headSha = inspected.headSha;
        workingTreeClean = inspected.dirtyPaths.length === 0;
        currentFingerprint = await host.captureWorkspaceFingerprint({
          repoPath: session.repoPath,
          workspaceMode: "scoped_inplace",
        });
        const touched = new Set<string>(inspected.dirtyPaths);
        if (session.baseSha && inspected.headSha && inspected.headSha !== session.baseSha) {
          try {
            const diff = await host.readDiff({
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
  };
}
