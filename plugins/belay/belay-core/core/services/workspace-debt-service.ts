import {
  type BelayConfig,
  canonicalJson,
  type DebtKind,
  type DebtRecord,
  type FindingSeverity,
  type MinBlockingSeverity,
} from "../../domain/index.ts";
import {
  assertDeferrable,
  buildDebtScopeCandidates,
  isBlockingFinding,
  NON_DEFERRABLE_VIOLATIONS,
  normalizeDebtScopePath,
  strongerSeverity,
} from "../../kernel/index.ts";
import {
  type CoreServiceContext,
  digestCanonicalTreeContent,
  digestFingerprint,
  loadTrustedConfigSafe,
  makePrefixedId,
  requireSession,
  resolveHost,
} from "./context.ts";
import { BelayServiceError } from "./errors.ts";

export interface WorkspaceDebtAddInput {
  readonly sessionId: string;
  readonly repoPath: string;
  readonly hostId?: string;
  readonly kind: DebtKind;
  readonly scopeRef: string;
  readonly reason: string;
}

export interface WorkspaceDebtResolveInput {
  readonly sessionId: string;
  readonly debtId: string;
  readonly repoPath: string;
  readonly hostId?: string;
  readonly evidenceId?: string;
  readonly authorityProof?: unknown;
}

/** Internal debt operations composed into `createWorkspaceService`. */
export function createWorkspaceDebtOps(ctx: CoreServiceContext) {
  async function debtAdd(input: WorkspaceDebtAddInput): Promise<DebtRecord> {
    const session = requireSession(ctx.stores, {
      sessionId: input.sessionId,
      repoPath: input.repoPath,
    });
    const reason = input.reason.trim();
    if (reason.length < 8) {
      throw new BelayServiceError("INVALID_INPUT", "Debt reason must be at least 8 characters.");
    }
    const candidates = buildDebtScopeCandidates(input.scopeRef);
    if (candidates.trimmed.length === 0) {
      throw new BelayServiceError("INVALID_INPUT", "Debt scopeRef must be non-empty.");
    }
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    const fp = await host.captureFingerprint({ repoPath: input.repoPath });
    const trusted = await host.loadTrustedConfig({
      repoPath: input.repoPath,
      baseRef: session.baseSha ?? fp.headSha,
    });
    const audit = await host.evaluateAntiGoodhart({
      repoPath: input.repoPath,
      ...(session.baseSha !== null ? { baseRef: session.baseSha } : {}),
      config: trusted.config,
    });

    const nonDeferrableSet = new Set<string>(NON_DEFERRABLE_VIOLATIONS);
    let derivedSeverity: FindingSeverity | undefined;
    let derivedRule: string | undefined;

    if (nonDeferrableSet.has(candidates.trimmed)) {
      derivedRule = candidates.trimmed;
    } else if (candidates.rulePrefix !== null && nonDeferrableSet.has(candidates.rulePrefix)) {
      derivedRule = candidates.rulePrefix;
    }

    const recordPolicy = (severity: FindingSeverity, rule: string): void => {
      derivedSeverity =
        derivedSeverity === undefined ? severity : strongerSeverity(derivedSeverity, severity);
      if (nonDeferrableSet.has(rule)) {
        derivedRule = rule;
      } else {
        derivedRule ??= rule;
      }
    };

    const directFinding = ctx.stores.review.getFinding(session.sessionId, candidates.trimmed);
    if (directFinding !== null) {
      recordPolicy(directFinding.severity, directFinding.defectClass);
    }
    for (const finding of ctx.stores.review.listFindings({ sessionId: session.sessionId })) {
      if (finding.status === "closed" || finding.status === "fixed") continue;
      const keyMatch =
        finding.findingKey.toLowerCase() === candidates.trimmed.toLowerCase() ||
        finding.defectClass === candidates.trimmed;
      const normFile = finding.file !== null ? normalizeDebtScopePath(finding.file) : "";
      const pathMatch =
        normFile.length > 0 &&
        (candidates.pathCandidates.has(normFile) ||
          (candidates.rulePrefix === finding.defectClass &&
            candidates.pathCandidates.has(normFile)));
      if (keyMatch || pathMatch) {
        recordPolicy(finding.severity, finding.defectClass);
      }
    }

    for (const hit of audit.findings) {
      let normHitPath = "";
      try {
        normHitPath = normalizeDebtScopePath(hit.path);
      } catch {
        normHitPath = hit.path.replaceAll("\\", "/").trim();
      }
      const matches =
        hit.ruleId === candidates.trimmed ||
        (normHitPath.length > 0 && candidates.pathCandidates.has(normHitPath)) ||
        `${hit.ruleId}:${normHitPath}` === candidates.trimmed ||
        (candidates.rulePrefix === hit.ruleId &&
          normHitPath.length > 0 &&
          candidates.pathCandidates.has(normHitPath));
      if (!matches) continue;
      recordPolicy(hit.severity, hit.ruleId);
    }

    const openDebts = ctx.stores.ledger.listDebts({
      repoPath: session.repoPath,
      targetBranch: session.targetBranch,
      onlyOpen: true,
    });
    const check = assertDeferrable({
      ...(derivedSeverity !== undefined ? { severity: derivedSeverity } : {}),
      ...(derivedRule !== undefined ? { violationRule: derivedRule } : {}),
      activeDebtCountOnBranch: openDebts.length,
      maxDeferredDebtPerBranch: trusted.config.maxDeferredDebtPerBranch,
    });
    if (!check.allowed) {
      const code =
        check.code === "P0_NOT_DEFERRABLE" ||
        check.code === "RULE_NOT_DEFERRABLE" ||
        check.code === "DEBT_CAP_REACHED"
          ? check.code
          : "RULE_NOT_DEFERRABLE";
      throw new BelayServiceError(code, check.reason ?? "Debt is not deferrable.");
    }

    const debt: DebtRecord = {
      debtId: makePrefixedId("dbt", ctx.hash),
      repoPath: session.repoPath,
      targetBranch: session.targetBranch,
      originSessionId: session.sessionId,
      kind: input.kind,
      scopeRef: candidates.trimmed,
      reason,
      createdAt: ctx.clock.nowMs(),
      resolvedBy: null,
      resolvedAt: null,
    };
    ctx.stores.ledger.putDebt(debt);
    return debt;
  }

  function debtList(input: {
    readonly repoPath: string;
    readonly targetBranch: string;
    readonly onlyOpen?: boolean;
  }): DebtRecord[] {
    return ctx.stores.ledger.listDebts(input);
  }

  async function debtResolve(input: WorkspaceDebtResolveInput): Promise<{
    readonly debt: DebtRecord;
    readonly resolvedBy: string;
  }> {
    const session = requireSession(ctx.stores, {
      sessionId: input.sessionId,
      repoPath: input.repoPath,
    });
    const debt = ctx.stores.ledger.getDebtById(input.debtId);
    if (debt === null) {
      throw new BelayServiceError("DEBT_NOT_FOUND", `Debt "${input.debtId}" not found.`);
    }
    if (debt.resolvedAt !== null) {
      throw new BelayServiceError("INVALID_INPUT", `Debt "${input.debtId}" is already resolved.`);
    }
    if (debt.repoPath !== session.repoPath || debt.targetBranch !== session.targetBranch) {
      throw new BelayServiceError(
        "EVIDENCE_VERIFICATION_FAILED",
        `Debt "${debt.debtId}" belongs to (${debt.repoPath}, ${debt.targetBranch}), not session (${session.repoPath}, ${session.targetBranch}).`,
      );
    }
    const { host } = await resolveHost(ctx.hostRouter, input.hostId);
    const fp = await host.captureFingerprint({ repoPath: input.repoPath });
    const treeFingerprintDigest = digestFingerprint(ctx.hash, fp);
    const treeContentDigest = digestCanonicalTreeContent(ctx.hash, fp);
    let trustedConfig: BelayConfig | null = null;
    const configLoad = await loadTrustedConfigSafe(host, {
      repoPath: input.repoPath,
      baseRef: session.baseSha ?? fp.headSha,
    });
    if (configLoad.kind === "error") {
      const detail =
        configLoad.error instanceof Error ? configLoad.error.message : String(configLoad.error);
      throw new BelayServiceError("INVALID_CONFIG", `Failed to load trusted config: ${detail}`);
    }
    if (configLoad.kind === "ok") {
      if (configLoad.trusted.dirty) {
        throw new BelayServiceError(
          "PROTECTED_CONFIG_DIRTY",
          ".belay/config.json is dirty or modified; restore it before resolving debts.",
        );
      }
      trustedConfig = configLoad.trusted.config;
    }
    const minBlockingSeverity: MinBlockingSeverity = trustedConfig?.minBlockingSeverity ?? "P1";
    const matchesAnchor = (contentDigest: string | null, fpDigest: string | null): boolean => {
      if (contentDigest !== null) {
        return contentDigest.toLowerCase() === treeContentDigest;
      }
      return fpDigest !== null && fpDigest.toLowerCase() === treeFingerprintDigest;
    };

    if (input.authorityProof !== undefined) {
      if (ctx.authority === undefined) {
        throw new BelayServiceError(
          "AUTHORITY_REQUIRED",
          "AuthorityPort is required for manual debt waiver.",
        );
      }
      const decision = await ctx.authority.authorize("debt_waive", {
        sessionId: session.sessionId,
        repoPath: debt.repoPath,
        scopeDigest: ctx.hash.sha256Hex(
          canonicalJson({
            debtId: debt.debtId,
            kind: debt.kind,
            scopeRef: debt.scopeRef,
            headSha: fp.headSha,
            treeFingerprintDigest,
          }),
        ),
        nonce: ctx.hash.randomId("waive"),
        trustedChannel: false,
        proof: input.authorityProof,
      });
      if (!decision.granted) {
        throw new BelayServiceError(
          "AUTHORITY_REQUIRED",
          decision.reason ?? "Authority denied manual debt waiver.",
        );
      }
      const resolvedBy = `authority:${decision.actorKind}:${decision.actorId ?? "verified"}`;
      const updated = ctx.stores.ledger.resolveDebt(debt.debtId, resolvedBy, ctx.clock.nowMs());
      if (!updated) {
        throw new BelayServiceError("INVALID_INPUT", `Debt "${debt.debtId}" was already resolved.`);
      }
      return {
        debt: ctx.stores.ledger.getDebtById(debt.debtId) ?? debt,
        resolvedBy,
      };
    }

    const evidenceId = input.evidenceId?.trim();
    if (!evidenceId) {
      throw new BelayServiceError(
        "EVIDENCE_VERIFICATION_FAILED",
        "evidenceId or verified authorityProof is required to resolve debt.",
      );
    }
    if (fp.headSha === null) {
      throw new BelayServiceError(
        "EVIDENCE_VERIFICATION_FAILED",
        "Repository has no HEAD commit to bind resolution evidence.",
      );
    }
    const headLower = fp.headSha.toLowerCase();

    if (debt.kind === "deferred_scenario") {
      const receipt = ctx.stores.ledger.getReceiptByDigest(evidenceId);
      if (receipt === null) {
        throw new BelayServiceError("EVIDENCE_VERIFICATION_FAILED", "Receipt digest not found.");
      }
      const receiptSession = ctx.stores.ledger.getSessionById(receipt.sessionId);
      if (
        receipt.verdict !== "PASS" ||
        !receipt.controlPassed ||
        receipt.scenarioId !== debt.scopeRef ||
        receipt.candidateSha.toLowerCase() !== headLower ||
        !matchesAnchor(receipt.treeContentDigest, receipt.treeFingerprintDigest) ||
        receiptSession?.repoPath !== debt.repoPath ||
        receiptSession.targetBranch !== debt.targetBranch
      ) {
        throw new BelayServiceError(
          "EVIDENCE_VERIFICATION_FAILED",
          "Receipt does not verify PASS for the debt scope, branch, HEAD, and tree fingerprint.",
        );
      }
    } else if (debt.kind === "deferred_gate") {
      const gate = ctx.stores.workspace.getGateLedger(evidenceId);
      if (gate === null) {
        throw new BelayServiceError("EVIDENCE_VERIFICATION_FAILED", "Gate ledger not found.");
      }
      const gateSession = ctx.stores.ledger.getSessionById(gate.sessionId);
      if (trustedConfig === null) {
        const retryLoad = await loadTrustedConfigSafe(host, {
          repoPath: input.repoPath,
          baseRef: session.baseSha ?? fp.headSha,
        });
        if (retryLoad.kind === "error") {
          const detail =
            retryLoad.error instanceof Error ? retryLoad.error.message : String(retryLoad.error);
          throw new BelayServiceError("INVALID_CONFIG", `Failed to load trusted config: ${detail}`);
        }
        if (retryLoad.kind === "ok") {
          if (retryLoad.trusted.dirty) {
            throw new BelayServiceError(
              "PROTECTED_CONFIG_DIRTY",
              ".belay/config.json is dirty or modified; restore it before resolving debts.",
            );
          }
          trustedConfig = retryLoad.trusted.config;
        }
      }
      if (trustedConfig === null) {
        throw new BelayServiceError(
          "EVIDENCE_VERIFICATION_FAILED",
          "Trusted config is unavailable to verify deferred gate commands.",
        );
      }
      const expectedCommands = trustedConfig.gates[gate.tier] ?? [];
      const expectedCommandsDigest =
        expectedCommands.length > 0
          ? ctx.hash.sha256Hex(canonicalJson(expectedCommands)).toLowerCase()
          : null;
      if (
        gate.status !== "passed" ||
        gate.tier !== debt.scopeRef ||
        gate.repoPath !== debt.repoPath ||
        gate.headSha?.toLowerCase() !== headLower ||
        !matchesAnchor(gate.treeContentDigest, gate.treeFingerprintDigest) ||
        gateSession?.targetBranch !== debt.targetBranch ||
        expectedCommandsDigest === null ||
        gate.commandsDigest.toLowerCase() !== expectedCommandsDigest
      ) {
        throw new BelayServiceError(
          "EVIDENCE_VERIFICATION_FAILED",
          "Gate ledger does not verify passed for the debt tier, trusted commands, branch, HEAD, and tree fingerprint.",
        );
      }
    } else {
      const round = ctx.stores.review.getRound(evidenceId);
      if (round === null) {
        throw new BelayServiceError("EVIDENCE_VERIFICATION_FAILED", "Review round not found.");
      }
      const roundSession = ctx.stores.ledger.getSessionById(round.sessionId);
      const roundBlocking = ctx.stores.review
        .listFindings({ sessionId: round.sessionId })
        .filter((f) => isBlockingFinding(f, minBlockingSeverity));
      const currentBlocking =
        round.sessionId === session.sessionId
          ? roundBlocking
          : ctx.stores.review
              .listFindings({ sessionId: session.sessionId })
              .filter((f) => isBlockingFinding(f, minBlockingSeverity));
      const originBlocking =
        debt.originSessionId === session.sessionId
          ? currentBlocking
          : ctx.stores.review
              .listFindings({ sessionId: debt.originSessionId })
              .filter((f) => isBlockingFinding(f, minBlockingSeverity));
      const originScoped = ctx.stores.review.getFinding(debt.originSessionId, debt.scopeRef);
      const roundTreeMatches =
        round.treeContentDigest !== null
          ? round.treeContentDigest.toLowerCase() === treeContentDigest
          : round.treeFingerprintDigest?.toLowerCase() === treeFingerprintDigest;
      if (
        round.status !== "passed" ||
        round.repoPath !== debt.repoPath ||
        round.headSha?.toLowerCase() !== headLower ||
        !roundTreeMatches ||
        roundSession?.targetBranch !== debt.targetBranch ||
        roundBlocking.length > 0 ||
        currentBlocking.length > 0 ||
        originBlocking.length > 0 ||
        (originScoped !== null && originScoped.status !== "closed")
      ) {
        throw new BelayServiceError(
          "EVIDENCE_VERIFICATION_FAILED",
          "Review round does not verify passed with zero open blocking findings (including origin session) at current HEAD and fingerprint.",
        );
      }
    }

    const updated = ctx.stores.ledger.resolveDebt(debt.debtId, evidenceId, ctx.clock.nowMs());
    if (!updated) {
      throw new BelayServiceError("INVALID_INPUT", `Debt "${debt.debtId}" was already resolved.`);
    }
    return {
      debt: ctx.stores.ledger.getDebtById(debt.debtId) ?? debt,
      resolvedBy: evidenceId,
    };
  }

  return { debtAdd, debtList, debtResolve };
}
