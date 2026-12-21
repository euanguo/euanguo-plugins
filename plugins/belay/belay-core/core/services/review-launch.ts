import {
  type BelayConfig,
  DEFAULT_BELAY_CONFIG,
  DEFAULT_LENS_TAG,
  type GuidanceTrust,
  type LensTag,
  LensTagSchema,
  type MinBlockingSeverity,
  MinBlockingSeveritySchema,
  type ReviewIsolationMode,
  SeatKeySchema,
} from "../../domain/index.ts";
import { tightenMinBlockingSeverity } from "../../kernel/index.ts";
import type { StoredReviewRound, StoredReviewSeat } from "../ledger/store-review.ts";
import {
  type CoreServiceContext,
  digestCanonicalTreeContent,
  digestFingerprint,
  loadTrustedConfigSafe,
  makePrefixedId,
  requireSession,
  resolveHost,
} from "./context.ts";
import { BelayServiceError, mapHostError } from "./errors.ts";
import { type BuiltReviewSeatPrompt, buildReviewSeatPrompt } from "./review-prompt-builder.ts";
import { type ReviewSeatView, rollbackReviewStart, toSeatView } from "./review-settle-service.ts";

export const DEFAULT_RUBRIC_VERSION = "v1-5class";

export interface ReviewSeatSpec {
  readonly seatKey: string;
  readonly providerId?: string;
  readonly model?: string;
  readonly reasoningLevel?: string;
  readonly vendorFamily?: string | null;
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
}

export interface ReviewStartResult {
  readonly round: StoredReviewRound;
  readonly seats: readonly ReviewSeatView[];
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
  const requestedMin = input.minBlockingSeverity;
  const minBlockingSeverity: MinBlockingSeverity =
    requestedMin !== undefined
      ? tightenMinBlockingSeverity(configMinBlockingSeverity, requestedMin)
      : configMinBlockingSeverity;
  const isolationMode: ReviewIsolationMode = input.isolationMode ?? "snapshot";
  const roundId = makePrefixedId("rvr", deps.hash);

  let snapshotPath: string | null = null;
  let snapshotTreeSha: string | null = null;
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
        ...(spec.reviewGuidanceId !== undefined ? { reviewGuidanceId: spec.reviewGuidanceId } : {}),
        ...(spec.instructions !== undefined ? { instructions: spec.instructions } : {}),
        ...(spec.instructionsFile !== undefined ? { instructionsFile: spec.instructionsFile } : {}),
        ...(spec.skillNames !== undefined ? { skillNames: spec.skillNames } : {}),
        ...(input.diffBaseRef !== undefined ? { diffBaseRef: input.diffBaseRef } : {}),
        baseSha: session.baseSha ?? fingerprint.headSha,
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
    headSha: fingerprint.headSha,
    treeFingerprintDigest,
    treeContentDigest,
    minBlockingSeverity,
    requiredSeats: resolvedSeats.map((seat) => seat.seatKey),
    intent: intent ?? null,
    rubricVersion: DEFAULT_RUBRIC_VERSION,
    softTimeoutMin,
    hardTimeoutMin,
    summary: null,
    createdAt: now,
    finishedAt: null,
    updatedAt: now,
  };

  try {
    deps.stores.review.createRoundWithSeats(round, storedSeats);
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
    });
    if (message.includes("PROTECTED_CONFIG_DIRTY")) {
      throw new BelayServiceError("PROTECTED_CONFIG_DIRTY", message);
    }
    throw new BelayServiceError("SEAT_SPAWN_FAILED", `Failed to spawn review seat: ${message}`);
  }

  const finalSeats = deps.stores.review.listSeats(roundId).map(toSeatView);
  return { round, seats: finalSeats };
}
