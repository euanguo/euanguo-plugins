import {
  type MinBlockingSeverity,
  MinBlockingSeveritySchema,
  type ReviewIsolationMode,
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
import {
  buildBlindReviewPrompt,
  type ReviewSeatView,
  rollbackReviewStart,
  toSeatView,
} from "./review-settle-service.ts";

export const DEFAULT_RUBRIC_VERSION = "v1-5class";

export interface ReviewSeatSpec {
  readonly seatKey: string;
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: string;
  readonly vendorFamily?: string | null;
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
}

export interface ReviewStartResult {
  readonly round: StoredReviewRound;
  readonly seats: readonly ReviewSeatView[];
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
    const key = seat.seatKey.trim();
    if (key.length === 0 || seenKeys.has(key)) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        `Invalid or duplicate seatKey "${seat.seatKey}".`,
      );
    }
    seenKeys.add(key);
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
    const rawMin = (
      configLoad.trusted as { readonly config?: { readonly minBlockingSeverity?: unknown } } | null
    )?.config?.minBlockingSeverity;
    const parsedMin = MinBlockingSeveritySchema.safeParse(rawMin);
    if (parsedMin.success) {
      configMinBlockingSeverity = parsedMin.data;
    }
  }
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

  const now = deps.clock.nowMs();
  const softTimeoutMin = input.softTimeoutMin ?? 10;
  const hardTimeoutMin = input.hardTimeoutMin ?? 30;
  const tokensBySeat = new Map<string, string>();
  const storedSeats: StoredReviewSeat[] = input.seats.map((seat) => {
    const token =
      deps.hash.randomTokenHex !== undefined
        ? deps.hash.randomTokenHex(32)
        : `${deps.hash.sha256Hex(deps.hash.randomId("seat"))}${deps.hash.sha256Hex(deps.hash.randomId("tok"))}`;
    const nonceHash = deps.hash.sha256Hex(token).toLowerCase();
    tokensBySeat.set(seat.seatKey, token);
    return {
      roundId,
      seatKey: seat.seatKey,
      providerId: seat.providerId,
      model: seat.model,
      vendorFamily: seat.vendorFamily ?? null,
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
    requiredSeats: input.seats.map((seat) => seat.seatKey),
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
    if (snapshotPath !== null) {
      try {
        await host.cleanupReviewSnapshot({
          repoPath: session.repoPath,
          snapshotPath,
          sessionId: session.sessionId,
          roundId,
          deleteRef: true,
        });
      } catch {
        /* preserve original persistence error */
      }
    }
    throw error;
  }

  const spawnedActorIds: string[] = [];
  const targetPath = snapshotPath ?? input.repoPath;
  try {
    for (const spec of input.seats) {
      const token = tokensBySeat.get(spec.seatKey);
      if (token === undefined) {
        throw new BelayServiceError(
          "SEAT_SPAWN_FAILED",
          `Missing token for seat "${spec.seatKey}".`,
        );
      }
      const prompt = buildBlindReviewPrompt({
        roundId,
        seatKey: spec.seatKey,
        targetPath,
        isolationMode,
      });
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
        prompt,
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
    throw new BelayServiceError("SEAT_SPAWN_FAILED", `Failed to spawn review seat: ${message}`);
  }

  const finalSeats = deps.stores.review.listSeats(roundId).map(toSeatView);
  return { round, seats: finalSeats };
}
