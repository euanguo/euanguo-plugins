import {
  type BelayConfig,
  DEFAULT_BELAY_CONFIG,
  DEFAULT_LENS_TAG,
  type GuidanceTrust,
  type LensTag,
  LensTagSchema,
  type MinBlockingSeverity,
  MinBlockingSeveritySchema,
  type ReviewDiffScopeInput,
  ReviewDiffScopeInputSchema,
  type ReviewIsolationMode,
  type ReviewRoundMode,
  ReviewRoundModeSchema,
  SeatKeySchema,
  type StoredReviewDiffScope,
} from "../../domain/index.ts";
import {
  isBlockingFinding,
  matchesStrictFindingIdentity,
  tightenMinBlockingSeverity,
} from "../../kernel/index.ts";
import type {
  StoredReviewFinding,
  StoredReviewRound,
  StoredReviewSeat,
} from "../ledger/store-review.ts";
import {
  type CoreServiceContext,
  digestCanonicalTreeContent,
  digestFingerprint,
  loadTrustedConfigSafe,
  makePrefixedId,
  requireSession,
  resolveHost,
} from "./context.ts";
import { createDecisionService } from "./decision-service.ts";
import { BelayServiceError, mapHostError } from "./errors.ts";
import { resolveDisprovePolicy, verifyDisproveSnapshotAnchor } from "./review-disprove-guards.ts";
import {
  type BuiltReviewSeatPrompt,
  buildReviewSeatPrompt,
  type OpenFindingOriginTrust,
  type PriorOpenFinding,
} from "./review-prompt-builder.ts";
import {
  prepareDisproveRoundStart,
  type ReviewSeatView,
  rollbackReviewStart,
  toSeatView,
} from "./review-settle-service.ts";

export const DEFAULT_RUBRIC_VERSION = "v1-5class";

export interface ReviewSeatSpec {
  readonly seatKey: string;
  readonly providerId?: string;
  readonly model?: string;
  readonly reasoningLevel?: string;
  readonly vendorFamily?: string | null;
  readonly actorId?: string | null;
  readonly templateId?: string;
  readonly lens?: LensTag;
  readonly reviewGuidanceId?: string;
  readonly instructions?: string;
  readonly instructionsFile?: string;
  readonly skillNames?: readonly string[];
}

interface ResolvedSeatSpec extends ReviewSeatSpec {
  readonly providerId: string;
  readonly model: string;
  readonly vendorFamily: string | null;
  readonly lens: LensTag;
}

export interface ReviewServiceDeps extends CoreServiceContext {
  readonly maxDisputesPerSession?: number;
}

export interface ReviewStartInput {
  readonly sessionId: string;
  readonly repoPath: string;
  readonly hostId?: string;
  readonly seats: readonly ReviewSeatSpec[];
  readonly rubric?: string;
  readonly isolationMode?: ReviewIsolationMode;
  readonly softTimeoutMin?: number;
  readonly hardTimeoutMin?: number;
  readonly parentActorId?: string | null;
  readonly minBlockingSeverity?: MinBlockingSeverity;
  readonly intent?: string;
  readonly diffBaseRef?: string;
  /** Diff window when `diffBaseRef` is omitted: `wave` (default) or `session`. */
  readonly diffScope?: ReviewDiffScopeInput;
  readonly mode?: ReviewRoundMode;
  readonly targetFindingKeys?: readonly string[];
  readonly maxDisproveRoundsPerFinding?: number;
  readonly allowAutoCloseDisprovedP1?: boolean;
}

export interface ReviewStartResult {
  readonly round: StoredReviewRound;
  readonly seats: readonly ReviewSeatView[];
  /** Non-fatal launch warnings (e.g. untrusted guidance that cannot close P0/P1). */
  readonly warnings: readonly string[];
}

export const UNTRUSTED_INSTRUCTIONS_WARNING_PREFIX = "UNTRUSTED_INSTRUCTIONS_NO_P0_P1_CLOSURE";

function resolveOriginTrust(
  seats: readonly StoredReviewSeat[],
  finding: StoredReviewFinding,
): OpenFindingOriginTrust {
  const raisers = seats.filter(
    (seat) =>
      seat.status === "submitted" &&
      seat.findings.some((submitted) => matchesStrictFindingIdentity(finding, submitted)),
  );
  const effective =
    raisers.length > 0 ? raisers : seats.filter((seat) => finding.raisedBy.includes(seat.seatKey));
  if (effective.length === 0) return "trusted";
  return effective.every((seat) => (seat.guidanceTrust ?? "trusted") === "untrusted_agent")
    ? "untrusted"
    : "trusted";
}

function buildPriorOpenFindings(
  deps: ReviewServiceDeps,
  sessionId: string,
): readonly PriorOpenFinding[] {
  const seatsByRound = new Map<string, readonly StoredReviewSeat[]>();
  const findings = deps.stores.review.listUnresolvedFindings(sessionId);
  return findings.map((finding) => {
    let seats = seatsByRound.get(finding.roundId);
    if (seats === undefined) {
      seats = deps.stores.review.listSeats(finding.roundId);
      seatsByRound.set(finding.roundId, seats);
    }
    return {
      findingKey: finding.findingKey,
      severity: finding.severity,
      status: finding.status,
      defectClass: finding.defectClass,
      file: finding.file,
      line: finding.line,
      symbol: finding.symbol,
      title: finding.title,
      detail: finding.detail,
      evidence: [...finding.evidence],
      disputeReason: finding.disputeReason,
      originTrust: resolveOriginTrust(seats, finding),
    };
  });
}

function resolveSeatSpecs(
  seats: readonly ReviewSeatSpec[],
  trustedConfig: BelayConfig,
): ResolvedSeatSpec[] {
  return seats.map((seat) => {
    const lens = LensTagSchema.parse(seat.lens ?? DEFAULT_LENS_TAG);
    if (seat.templateId !== undefined) {
      const templates = trustedConfig.verifierTemplates;
      const template =
        templates !== undefined && Object.hasOwn(templates, seat.templateId)
          ? templates[seat.templateId]
          : undefined;
      if (template === undefined) {
        throw new BelayServiceError(
          "TEMPLATE_NOT_FOUND",
          `Verifier template "${seat.templateId}" is not configured in .belay/config.json#verifierTemplates`,
        );
      }
      return {
        ...seat,
        lens,
        providerId: "subprocess",
        model: seat.templateId,
        vendorFamily: template.vendorFamily ?? seat.vendorFamily ?? null,
        ...(template.reasoningLevel !== undefined
          ? { reasoningLevel: template.reasoningLevel }
          : {}),
      };
    }
    const providerId = seat.providerId?.trim();
    const model = seat.model?.trim();
    if (
      providerId === undefined ||
      providerId.length === 0 ||
      model === undefined ||
      model.length === 0
    ) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        `Seat "${seat.seatKey}" requires providerId+model or templateId.`,
      );
    }
    if (providerId === "subprocess") {
      const templates = trustedConfig.verifierTemplates;
      const template =
        templates !== undefined && Object.hasOwn(templates, model) ? templates[model] : undefined;
      if (template === undefined) {
        throw new BelayServiceError(
          "TEMPLATE_NOT_FOUND",
          `Verifier template "${model}" is not configured in .belay/config.json#verifierTemplates`,
        );
      }
      return {
        ...seat,
        lens,
        providerId,
        model,
        vendorFamily: template.vendorFamily ?? seat.vendorFamily ?? null,
        ...(template.reasoningLevel !== undefined
          ? { reasoningLevel: template.reasoningLevel }
          : {}),
      };
    }
    return {
      ...seat,
      lens,
      providerId,
      model,
      vendorFamily: seat.vendorFamily ?? null,
    };
  });
}

export async function launchReviewRound(
  deps: ReviewServiceDeps,
  input: ReviewStartInput,
): Promise<ReviewStartResult> {
  if (input.rubric !== undefined && input.rubric !== DEFAULT_RUBRIC_VERSION) {
    throw new BelayServiceError(
      "UNSUPPORTED_RUBRIC",
      `Unsupported review rubric "${input.rubric}". Supported: ${DEFAULT_RUBRIC_VERSION}.`,
    );
  }
  const parsedMode = ReviewRoundModeSchema.safeParse(input.mode ?? "review");
  if (!parsedMode.success) {
    throw new BelayServiceError("INVALID_INPUT", `Unsupported review mode "${input.mode}".`);
  }
  const mode = parsedMode.data;
  const parsedDiffScope = ReviewDiffScopeInputSchema.safeParse(input.diffScope ?? "wave");
  if (!parsedDiffScope.success) {
    throw new BelayServiceError(
      "INVALID_INPUT",
      `Unsupported diffScope "${input.diffScope}". Supported: ${ReviewDiffScopeInputSchema.options.join(", ")}.`,
    );
  }
  const requestedDiffScope: ReviewDiffScopeInput = parsedDiffScope.data;
  if (mode === "review" && (input.targetFindingKeys?.length ?? 0) > 0) {
    throw new BelayServiceError(
      "INVALID_INPUT",
      'targetFindingKeys is only supported when mode="disprove".',
    );
  }
  if (deps.verifier === undefined) {
    throw new BelayServiceError(
      "NO_SEAT_PROVIDER",
      "VerifierPort is required to start a blind review round.",
    );
  }
  if (input.seats.length === 0) {
    throw new BelayServiceError("INVALID_INPUT", "At least one review seat is required.");
  }
  const seenKeys = new Set<string>();
  for (const seat of input.seats) {
    const parsedKey = SeatKeySchema.safeParse(seat.seatKey);
    if (!parsedKey.success || seenKeys.has(parsedKey.data)) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        `Invalid or duplicate seatKey "${seat.seatKey}".`,
      );
    }
    seenKeys.add(parsedKey.data);
  }
  const intent = input.intent?.trim();
  if (intent !== undefined && intent.length > 500) {
    throw new BelayServiceError("INVALID_INPUT", "intent must be <= 500 characters.");
  }

  const session = requireSession(deps.stores, {
    sessionId: input.sessionId,
    repoPath: input.repoPath,
  });
  const { hostId, host } = await resolveHost(deps.hostRouter, input.hostId);
  let fingerprint: Awaited<ReturnType<typeof host.captureFingerprint>>;
  try {
    fingerprint = await host.captureFingerprint({ repoPath: input.repoPath });
  } catch (error) {
    throw mapHostError(error);
  }
  const treeFingerprintDigest = digestFingerprint(deps.hash, fingerprint);
  const treeContentDigest = digestCanonicalTreeContent(deps.hash, fingerprint);
  let configMinBlockingSeverity: MinBlockingSeverity = "P1";
  let trustedConfig: BelayConfig = DEFAULT_BELAY_CONFIG;
  const configLoad = await loadTrustedConfigSafe(host, {
    repoPath: input.repoPath,
    baseRef: session.baseSha ?? fingerprint.headSha,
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
        ".belay/config.json is dirty or modified; restore it before starting a review round.",
      );
    }
    trustedConfig = configLoad.trusted.config;
    const parsedMin = MinBlockingSeveritySchema.safeParse(trustedConfig.minBlockingSeverity);
    if (parsedMin.success) {
      configMinBlockingSeverity = parsedMin.data;
    }
  }
  const resolvedSeats = resolveSeatSpecs(input.seats, trustedConfig);
  const policy = resolveDisprovePolicy(trustedConfig, input);
  const requestedMin = input.minBlockingSeverity;
  const minBlockingSeverity: MinBlockingSeverity =
    requestedMin !== undefined
      ? tightenMinBlockingSeverity(configMinBlockingSeverity, requestedMin)
      : configMinBlockingSeverity;
  const explicitDiffBaseRef =
    input.diffBaseRef !== undefined && input.diffBaseRef.trim().length > 0
      ? input.diffBaseRef.trim()
      : null;
  const diffScope: StoredReviewDiffScope =
    explicitDiffBaseRef !== null ? "explicit" : requestedDiffScope;
  const sessionBaseSha = session.baseSha ?? fingerprint.headSha;
  const diffBaseSha =
    diffScope === "session"
      ? sessionBaseSha
      : (session.waveBaseSha ?? session.baseSha ?? fingerprint.headSha);
  const priorOpenFindings: readonly PriorOpenFinding[] =
    mode === "review" ? buildPriorOpenFindings(deps, session.sessionId) : [];
  const openBlockingCount = priorOpenFindings.filter((finding) =>
    isBlockingFinding(finding, minBlockingSeverity),
  ).length;
  const isolationMode: ReviewIsolationMode = input.isolationMode ?? "snapshot";
  let targetFindingKeys: readonly string[] = [];
  let disprovePromptTargets:
    | Awaited<ReturnType<typeof prepareDisproveRoundStart>>["promptTargets"]
    | undefined;
  if (mode === "disprove") {
    const prepared = prepareDisproveRoundStart({
      stores: deps.stores,
      sessionId: session.sessionId,
      seats: resolvedSeats,
      isolationMode,
      ...(input.targetFindingKeys !== undefined
        ? { targetFindingKeys: input.targetFindingKeys }
        : {}),
      liveHeadSha: fingerprint.headSha,
      liveTreeContentDigest: treeContentDigest,
      ...(input.parentActorId !== undefined ? { parentActorId: input.parentActorId } : {}),
    });
    targetFindingKeys = prepared.targetFindingKeys;
    disprovePromptTargets = prepared.promptTargets;
  }
  const roundId = makePrefixedId("rvr", deps.hash);
  let roundHeadSha = fingerprint.headSha;
  let roundTreeContentDigest = treeContentDigest;

  let snapshotPath: string | null = null;
  let snapshotTreeSha: string | null = null;
  let snapshotResult: Awaited<ReturnType<typeof host.createReviewSnapshot>> | null = null;
  if (isolationMode === "snapshot") {
    let snap: Awaited<ReturnType<typeof host.createReviewSnapshot>>;
    try {
      snap = await host.createReviewSnapshot({
        repoPath: input.repoPath,
        roundId,
        sessionId: session.sessionId,
      });
    } catch (error) {
      throw mapHostError(error);
    }
    snapshotResult = snap;
    snapshotPath = snap.snapshotPath;
    snapshotTreeSha = snap.snapshotTreeSha;
  }
  const targetPath = snapshotPath ?? input.repoPath;

  const cleanupSnapshot = async (): Promise<void> => {
    if (snapshotPath === null) return;
    try {
      await host.cleanupReviewSnapshot({
        repoPath: session.repoPath,
        snapshotPath,
        sessionId: session.sessionId,
        roundId,
        deleteRef: true,
      });
    } catch {
      /* preserve original error */
    }
  };

  const now = deps.clock.nowMs();
  const softTimeoutMin = input.softTimeoutMin ?? 10;
  const hardTimeoutMin = input.hardTimeoutMin ?? 30;
  const tokensBySeat = new Map<string, string>();
  const promptsBySeat = new Map<string, BuiltReviewSeatPrompt>();
  let storedSeats: StoredReviewSeat[];
  try {
    if (mode === "disprove") {
      if (snapshotResult === null) {
        throw new BelayServiceError(
          "INVALID_INPUT",
          'mode="disprove" requires isolationMode="snapshot".',
        );
      }
      verifyDisproveSnapshotAnchor({
        anchor: { headSha: roundHeadSha, treeContentDigest: roundTreeContentDigest },
        snapshot: {
          headSha: snapshotResult.headSha,
          ...(snapshotResult.snapshotTreeContentDigest !== undefined
            ? { snapshotTreeContentDigest: snapshotResult.snapshotTreeContentDigest }
            : {}),
        },
      });
      roundHeadSha = snapshotResult.headSha;
      roundTreeContentDigest = snapshotResult.snapshotTreeContentDigest ?? roundTreeContentDigest;
    }
    const decisionDigest = createDecisionService(deps).buildBlindReviewDecisionDigest({
      sessionId: session.sessionId,
      currentHeadSha: roundHeadSha,
    });
    for (const spec of resolvedSeats) {
      const built = await buildReviewSeatPrompt({
        roundId,
        seatKey: spec.seatKey,
        lens: spec.lens,
        targetPath,
        repoPath: input.repoPath,
        isolationMode,
        intent: intent ?? null,
        trustedConfig,
        mode,
        decisionDigest,
        ...(disprovePromptTargets !== undefined ? { targetFindings: disprovePromptTargets } : {}),
        ...(spec.reviewGuidanceId !== undefined ? { reviewGuidanceId: spec.reviewGuidanceId } : {}),
        ...(spec.instructions !== undefined ? { instructions: spec.instructions } : {}),
        ...(spec.instructionsFile !== undefined ? { instructionsFile: spec.instructionsFile } : {}),
        ...(spec.skillNames !== undefined ? { skillNames: spec.skillNames } : {}),
        ...(explicitDiffBaseRef !== null ? { diffBaseRef: explicitDiffBaseRef } : {}),
        diffScope,
        diffBaseSha,
        sessionBaseSha,
        ...(priorOpenFindings.length > 0 ? { priorOpenFindings } : {}),
        baseSha: sessionBaseSha,
        host,
        hash: deps.hash,
        ...(deps.spillPort !== undefined ? { spillPort: deps.spillPort } : {}),
      });
      promptsBySeat.set(spec.seatKey, built);
    }
    storedSeats = resolvedSeats.map((seat) => {
      const token =
        deps.hash.randomTokenHex !== undefined
          ? deps.hash.randomTokenHex(32)
          : `${deps.hash.sha256Hex(deps.hash.randomId("seat"))}${deps.hash.sha256Hex(deps.hash.randomId("tok"))}`;
      const nonceHash = deps.hash.sha256Hex(token).toLowerCase();
      tokensBySeat.set(seat.seatKey, token);
      const built = promptsBySeat.get(seat.seatKey);
      if (built === undefined) {
        throw new BelayServiceError(
          "SEAT_SPAWN_FAILED",
          `Missing prompt for seat "${seat.seatKey}".`,
        );
      }
      const guidanceTrust: GuidanceTrust = built.guidanceTrust;
      return {
        roundId,
        seatKey: seat.seatKey,
        providerId: seat.providerId,
        model: seat.model,
        vendorFamily: seat.vendorFamily,
        lens: seat.lens,
        guidanceTrust,
        instructionsDigest: built.instructionsDigest,
        skillNames: [...(seat.skillNames ?? [])],
        status: "running",
        actorId: null,
        nonceHash,
        verdict: null,
        summary: null,
        findings: [],
        closures: [],
        disproofs: [],
        submittedAt: null,
        updatedAt: now,
      };
    });
  } catch (error) {
    await cleanupSnapshot();
    throw error;
  }

  const round: StoredReviewRound = {
    roundId,
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    status: "running",
    isolationMode,
    snapshotPath,
    snapshotTreeSha,
    headSha: roundHeadSha,
    treeFingerprintDigest,
    treeContentDigest: roundTreeContentDigest,
    minBlockingSeverity,
    mode,
    diffScope,
    targetFindingKeys: [...targetFindingKeys],
    allowAutoCloseDisprovedP1: policy.allowAutoCloseDisprovedP1,
    requiredSeats: resolvedSeats.map((seat) => seat.seatKey),
    intent: intent ?? null,
    rubricVersion: DEFAULT_RUBRIC_VERSION,
    softTimeoutMin,
    hardTimeoutMin,
    summary: null,
    createdAt: now,
    finishedAt: null,
    updatedAt: now,
    notifiedAt: null,
    terminalHandledAt: null,
  };

  try {
    deps.stores.review.createRoundWithSeats(round, storedSeats, {
      maxDisproveRoundsPerFinding: policy.maxDisproveRoundsPerFinding,
    });
  } catch (error) {
    await cleanupSnapshot();
    throw error;
  }

  const spawnedActorIds: string[] = [];
  try {
    for (const spec of resolvedSeats) {
      const token = tokensBySeat.get(spec.seatKey);
      const built = promptsBySeat.get(spec.seatKey);
      if (token === undefined || built === undefined) {
        throw new BelayServiceError(
          "SEAT_SPAWN_FAILED",
          `Missing token or prompt for seat "${spec.seatKey}".`,
        );
      }
      const spawned = await deps.verifier.spawnSeat({
        sessionId: session.sessionId,
        roundId,
        seatKey: spec.seatKey,
        fence: 1,
        hostId,
        repoPath: targetPath,
        title: `Review ${roundId} [${spec.seatKey}]`,
        parentActorId: input.parentActorId ?? null,
        providerId: spec.providerId,
        model: spec.model,
        ...(spec.reasoningLevel !== undefined ? { reasoningLevel: spec.reasoningLevel } : {}),
        prompt: built.prompt,
        nonce: token,
      });
      spawnedActorIds.push(spawned.actorId);
      deps.stores.review.updateSeatActor(
        roundId,
        spec.seatKey,
        spawned.actorId,
        deps.clock.nowMs(),
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await rollbackReviewStart(deps, {
      roundId,
      repoPath: session.repoPath,
      sessionId: session.sessionId,
      snapshotPath,
      spawnedActorIds,
      hostId,
      reason: `spawn_failed: ${message}`,
      ...(mode === "disprove" ? { disproveFindingKeys: targetFindingKeys } : {}),
    });
    if (message.includes("PROTECTED_CONFIG_DIRTY")) {
      throw new BelayServiceError("PROTECTED_CONFIG_DIRTY", message);
    }
    throw new BelayServiceError("SEAT_SPAWN_FAILED", `Failed to spawn review seat: ${message}`);
  }

  const warnings: string[] = [];
  if (mode === "review" && openBlockingCount > 0) {
    for (const spec of resolvedSeats) {
      if (promptsBySeat.get(spec.seatKey)?.guidanceTrust !== "untrusted_agent") continue;
      warnings.push(
        `${UNTRUSTED_INSTRUCTIONS_WARNING_PREFIX}: seat "${spec.seatKey}" has untrusted agent guidance and cannot close prior P0/P1 findings; omit free instructions to rely on server-injected <ledger_open_findings>.`,
      );
    }
  }
  const finalSeats = deps.stores.review.listSeats(roundId).map(toSeatView);
  return { round, seats: finalSeats, warnings };
}
