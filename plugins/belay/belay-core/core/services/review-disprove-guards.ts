import type {
  BelayConfig,
  ReviewDisproofSubmission,
  ReviewIsolationMode,
  ReviewSubmission,
} from "../../domain/index.ts";
import type { HostPort } from "../../ports/index.ts";
import type { StoredReviewFinding } from "../ledger/store-findings.ts";
import type { StoredReviewRound } from "../ledger/store-review-mappers.ts";
import { type CoreServiceContext, digestCanonicalTreeContent, resolveHost } from "./context.ts";
import { BelayServiceError } from "./errors.ts";

export interface DisproveStartSeatInput {
  readonly seatKey: string;
  readonly providerId: string;
  readonly model: string;
  readonly vendorFamily?: string | null;
  readonly actorId?: string | null;
  readonly parentActorId?: string | null;
  readonly reviewGuidanceId?: string;
  readonly instructions?: string;
  readonly instructionsFile?: string;
  readonly skillNames?: readonly string[];
}

export interface DisproveSeatIdentity {
  readonly seatKey: string;
  readonly providerId: string;
  readonly model: string;
  readonly vendorFamily?: string | null;
  readonly actorId?: string | null;
  readonly parentActorId?: string | null;
}

export interface DisproveTargetOrigin {
  readonly findingKey: string;
  readonly createdHeadSha: string | null;
  readonly createdTreeContentDigest: string | null;
  readonly originRaisers: readonly string[];
  readonly originSeats: readonly DisproveSeatIdentity[];
}

export interface ValidateDisproveRoundStartInput {
  readonly targetFindingKeys?: readonly string[];
  readonly isolationMode: ReviewIsolationMode;
  readonly seats: readonly DisproveStartSeatInput[];
  readonly existingFindings: readonly StoredReviewFinding[];
  readonly targetOrigins: Readonly<Record<string, DisproveTargetOrigin>>;
  readonly liveHeadSha: string | null;
  readonly liveTreeContentDigest: string;
  readonly roundHeadSha?: string | null;
  readonly roundTreeContentDigest?: string | null;
  readonly parentActorId?: string | null;
}

export interface ValidatedDisproveRoundStart {
  readonly targetFindingKeys: readonly string[];
  readonly targets: readonly StoredReviewFinding[];
  readonly anchor: { readonly headSha: string | null; readonly treeContentDigest: string | null };
}

export function resolveDisprovePolicy(
  trustedConfig: BelayConfig,
  input: {
    readonly maxDisproveRoundsPerFinding?: number;
    readonly allowAutoCloseDisprovedP1?: boolean;
  },
): { readonly maxDisproveRoundsPerFinding: number; readonly allowAutoCloseDisprovedP1: boolean } {
  const requested = input.maxDisproveRoundsPerFinding;
  if (requested !== undefined && (!Number.isInteger(requested) || requested < 0 || requested > 5)) {
    throw new BelayServiceError(
      "INVALID_INPUT",
      "maxDisproveRoundsPerFinding must be an integer between 0 and 5.",
    );
  }
  return {
    maxDisproveRoundsPerFinding: Math.min(
      trustedConfig.maxDisproveRoundsPerFinding,
      requested ?? trustedConfig.maxDisproveRoundsPerFinding,
    ),
    allowAutoCloseDisprovedP1:
      trustedConfig.allowAutoCloseDisprovedP1 === true || input.allowAutoCloseDisprovedP1 === true,
  };
}

function normalizeSha(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : null;
}

/**
 * Tree-content digest is the primary anchor; HEAD equality is used only when either side is a
 * legacy row without a tree digest. A one-sided tree digest fails closed.
 */
function anchorsMatch(
  a: { readonly headSha: string | null; readonly treeContentDigest: string | null },
  b: { readonly headSha: string | null; readonly treeContentDigest: string | null },
): boolean {
  const aTree = normalizeSha(a.treeContentDigest);
  const bTree = normalizeSha(b.treeContentDigest);
  if (aTree !== null || bTree !== null) {
    return aTree !== null && bTree !== null && aTree === bTree;
  }
  return normalizeSha(a.headSha) === normalizeSha(b.headSha);
}

function nonEmptyVendor(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : null;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

export function validateDisproveRoundStart(
  input: ValidateDisproveRoundStartInput,
): ValidatedDisproveRoundStart {
  for (const seat of input.seats) {
    if (
      seat.instructions !== undefined ||
      seat.instructionsFile !== undefined ||
      seat.reviewGuidanceId !== undefined ||
      seat.skillNames !== undefined
    ) {
      throw new BelayServiceError(
        "DISPROVE_FREE_GUIDANCE_FORBIDDEN",
        `Seat "${seat.seatKey}" supplied forbidden free guidance in mode="disprove".`,
      );
    }
  }
  if (input.isolationMode !== "snapshot") {
    throw new BelayServiceError(
      "INVALID_INPUT",
      'mode="disprove" requires isolationMode="snapshot".',
    );
  }
  const targets = [
    ...new Set(
      (input.targetFindingKeys ?? []).map((key) => key.trim()).filter((key) => key.length > 0),
    ),
  ];
  if (targets.length === 0) {
    throw new BelayServiceError(
      "DISPROVE_TARGET_REQUIRED",
      'mode="disprove" requires 1..10 targetFindingKeys.',
    );
  }
  if (targets.length > 10) {
    throw new BelayServiceError(
      "INVALID_INPUT",
      'mode="disprove" supports at most 10 targetFindingKeys.',
    );
  }
  const findingsByKey = new Map(
    input.existingFindings.map((finding) => [finding.findingKey, finding]),
  );
  const targetFindings: StoredReviewFinding[] = [];
  for (const key of targets) {
    const finding = findingsByKey.get(key);
    if (finding === undefined) {
      throw new BelayServiceError(
        "DISPROVE_TARGET_INVALID_STATE",
        `Target finding "${key}" does not exist in this session.`,
      );
    }
    if (
      finding.status !== "open" &&
      finding.status !== "disputed" &&
      finding.status !== "disproved_candidate"
    ) {
      throw new BelayServiceError(
        "DISPROVE_TARGET_INVALID_STATE",
        `Target finding "${key}" has invalid status "${finding.status}" for disproof.`,
      );
    }
    targetFindings.push(finding);
  }

  const origins: DisproveTargetOrigin[] = [];
  for (const key of targets) {
    const origin = input.targetOrigins[key];
    if (
      origin === undefined ||
      (normalizeSha(origin.createdHeadSha) === null &&
        normalizeSha(origin.createdTreeContentDigest) === null)
    ) {
      throw new BelayServiceError(
        "DISPROVE_HEAD_DRIFT",
        `Target finding "${key}" has no verifiable origin tree anchor.`,
      );
    }
    origins.push(origin);
  }
  const first = origins[0];
  if (first === undefined) {
    throw new BelayServiceError("DISPROVE_TARGET_REQUIRED", "No target origins available.");
  }
  const anchorHead = normalizeSha(first.createdHeadSha);
  const anchorTree = normalizeSha(first.createdTreeContentDigest);
  const firstAnchor = {
    headSha: first.createdHeadSha,
    treeContentDigest: first.createdTreeContentDigest,
  };
  for (const origin of origins) {
    if (
      !anchorsMatch(firstAnchor, {
        headSha: origin.createdHeadSha,
        treeContentDigest: origin.createdTreeContentDigest,
      })
    ) {
      throw new BelayServiceError(
        "DISPROVE_MIXED_TARGET_HEADS",
        "All target findings must share a single tree-content (or legacy HEAD) anchor.",
      );
    }
  }
  const liveHead = normalizeSha(input.liveHeadSha);
  const liveTree = normalizeSha(input.liveTreeContentDigest);
  const roundHead = input.roundHeadSha !== undefined ? normalizeSha(input.roundHeadSha) : liveHead;
  const roundTree =
    input.roundTreeContentDigest !== undefined
      ? normalizeSha(input.roundTreeContentDigest)
      : liveTree;
  if (!anchorsMatch(firstAnchor, { headSha: liveHead, treeContentDigest: liveTree })) {
    throw new BelayServiceError(
      "DISPROVE_HEAD_DRIFT",
      "Live workspace tree anchor drifted from target finding origin anchor.",
    );
  }
  if (!anchorsMatch(firstAnchor, { headSha: roundHead, treeContentDigest: roundTree })) {
    throw new BelayServiceError(
      "DISPROVE_HEAD_DRIFT",
      "Round anchor does not match target finding origin anchor.",
    );
  }

  const originRaisersAll = new Set<string>();
  const originSeatsAll: DisproveSeatIdentity[] = [];
  for (const finding of targetFindings) {
    for (const raiser of finding.raisedBy) originRaisersAll.add(raiser);
  }
  for (const origin of origins) {
    for (const raiser of origin.originRaisers) originRaisersAll.add(raiser);
    originSeatsAll.push(...origin.originSeats);
  }
  const forbiddenActors = new Set<string>();
  for (const seat of originSeatsAll) {
    const actorId = seat.actorId?.trim();
    if (actorId !== undefined && actorId.length > 0) forbiddenActors.add(actorId);
    const parentActorId = seat.parentActorId?.trim();
    if (parentActorId !== undefined && parentActorId.length > 0) forbiddenActors.add(parentActorId);
  }
  const topParent = input.parentActorId?.trim();
  if (topParent !== undefined && topParent.length > 0 && forbiddenActors.has(topParent)) {
    throw new BelayServiceError(
      "DISPROVE_SELF_SEAT_FORBIDDEN",
      "Disproof round parentActorId matches an origin seat actorId/parentActorId.",
    );
  }
  for (const seat of input.seats) {
    if (originRaisersAll.has(seat.seatKey)) {
      throw new BelayServiceError(
        "DISPROVE_SELF_SEAT_FORBIDDEN",
        `Seat "${seat.seatKey}" originated a target finding and cannot disprove it.`,
      );
    }
    for (const actor of [seat.actorId, seat.parentActorId]) {
      const known = actor?.trim();
      if (known !== undefined && known.length > 0 && forbiddenActors.has(known)) {
        throw new BelayServiceError(
          "DISPROVE_SELF_SEAT_FORBIDDEN",
          `Seat "${seat.seatKey}" actor identity matches an origin seat actorId/parentActorId.`,
        );
      }
    }
  }

  for (const finding of targetFindings) {
    const origin = input.targetOrigins[finding.findingKey];
    if (origin === undefined) continue;
    if (origin.originSeats.length !== origin.originRaisers.length) {
      throw new BelayServiceError(
        "DISPROVE_UNKNOWN_VENDOR_FAMILY",
        `Origin seat metadata is incomplete for target "${finding.findingKey}".`,
      );
    }
    const knownOriginVendors = new Set(
      origin.originSeats
        .map((seat) => nonEmptyVendor(seat.vendorFamily))
        .filter((vendor): vendor is string => vendor !== null),
    );
    if (finding.severity === "P0" || finding.severity === "P1") {
      for (const seat of input.seats) {
        if (
          origin.originSeats.some(
            (originSeat) =>
              originSeat.providerId === seat.providerId && originSeat.model === seat.model,
          )
        ) {
          throw new BelayServiceError(
            "DISPROVE_SAME_MODEL_FORBIDDEN",
            `Disproof seat "${seat.seatKey}" uses the same (providerId, model) as an origin seat.`,
          );
        }
        if (knownOriginVendors.size > 0) {
          const vendor = nonEmptyVendor(seat.vendorFamily);
          if (vendor === null) {
            throw new BelayServiceError(
              "DISPROVE_UNKNOWN_VENDOR_FAMILY",
              `Disproof seat "${seat.seatKey}" must resolve a known vendorFamily for ${finding.severity} targets.`,
            );
          }
          if (knownOriginVendors.has(vendor)) {
            throw new BelayServiceError(
              "DISPROVE_SAME_MODEL_FORBIDDEN",
              `Disproof seat "${seat.seatKey}" shares vendorFamily with an origin seat.`,
            );
          }
        }
      }
    } else {
      let hasIndependent = false;
      let sawDistinctModel = false;
      let sawUnknownVendor = false;
      let sawSameVendor = false;
      for (const seat of input.seats) {
        const modelDistinct = origin.originSeats.every(
          (originSeat) =>
            !(originSeat.providerId === seat.providerId && originSeat.model === seat.model),
        );
        if (!modelDistinct) continue;
        sawDistinctModel = true;
        if (knownOriginVendors.size === 0) {
          hasIndependent = true;
          continue;
        }
        const vendor = nonEmptyVendor(seat.vendorFamily);
        if (vendor === null) {
          sawUnknownVendor = true;
          continue;
        }
        if (knownOriginVendors.has(vendor)) {
          sawSameVendor = true;
          continue;
        }
        hasIndependent = true;
      }
      if (!hasIndependent) {
        if (!sawDistinctModel || sawSameVendor) {
          throw new BelayServiceError(
            "DISPROVE_SAME_MODEL_FORBIDDEN",
            `No independent disproof seat (distinct providerId/model/vendorFamily) for target "${finding.findingKey}".`,
          );
        }
        if (sawUnknownVendor) {
          throw new BelayServiceError(
            "DISPROVE_UNKNOWN_VENDOR_FAMILY",
            `Disproof seat vendorFamily must be known for target "${finding.findingKey}".`,
          );
        }
        throw new BelayServiceError(
          "DISPROVE_SAME_MODEL_FORBIDDEN",
          `No independent disproof seat for target "${finding.findingKey}".`,
        );
      }
    }
  }

  return {
    targetFindingKeys: targets,
    targets: targetFindings,
    anchor: { headSha: anchorHead, treeContentDigest: anchorTree },
  };
}

export function verifyDisproveSnapshotAnchor(input: {
  readonly anchor: { readonly headSha: string | null; readonly treeContentDigest: string | null };
  readonly snapshot: {
    readonly headSha: string;
    readonly snapshotTreeContentDigest?: string | null;
  };
}): void {
  const snapHead = normalizeSha(input.snapshot.headSha);
  const snapTree = normalizeSha(input.snapshot.snapshotTreeContentDigest);
  const anchorTree = normalizeSha(input.anchor.treeContentDigest);
  const drift =
    anchorTree !== null
      ? snapTree === null || snapTree !== anchorTree
      : snapHead !== normalizeSha(input.anchor.headSha);
  if (drift) {
    throw new BelayServiceError(
      "DISPROVE_HEAD_DRIFT",
      "Review snapshot anchor does not match target finding origin anchor.",
    );
  }
}

export async function verifyDisproveSubmissionBeforeSettle(
  ctx: CoreServiceContext,
  input: {
    readonly round: StoredReviewRound;
    readonly submission: ReviewSubmission;
    readonly preferredHostId?: string;
  },
): Promise<void> {
  const { round, submission } = input;
  if (submission.closures.length > 0) {
    throw new BelayServiceError(
      "DISPROVE_CLOSURES_FORBIDDEN",
      'closures[] must be empty in mode="disprove".',
    );
  }
  const targetKeys = new Set(round.targetFindingKeys ?? []);
  for (const disproof of submission.disproofs) {
    if (!targetKeys.has(disproof.findingKey)) {
      throw new BelayServiceError(
        "DISPROVE_TARGET_MISMATCH",
        `Disproof findingKey "${disproof.findingKey}" is outside round.targetFindingKeys.`,
      );
    }
  }
  const { host } = await resolveHost(ctx.hostRouter, input.preferredHostId);
  let liveHead: string | null;
  let liveTree: string;
  try {
    const liveFp = await host.captureFingerprint({ repoPath: round.repoPath });
    liveHead = normalizeSha(liveFp.headSha);
    liveTree = digestCanonicalTreeContent(ctx.hash, liveFp);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new BelayServiceError(
      "DISPROVE_HEAD_DRIFT",
      `Unable to verify live tree anchor before disprove settle: ${detail}`,
    );
  }
  if (
    !anchorsMatch(
      { headSha: round.headSha, treeContentDigest: round.treeContentDigest },
      { headSha: liveHead, treeContentDigest: liveTree },
    )
  ) {
    throw new BelayServiceError(
      "DISPROVE_HEAD_DRIFT",
      `Live workspace anchor drifted during disprove round "${round.roundId}".`,
    );
  }
  for (const disproof of submission.disproofs) {
    if (disproof.verdict !== "disproved") continue;
    await verifyDisproofQuote(host, round, disproof);
  }
}

async function verifyDisproofQuote(
  host: HostPort,
  round: StoredReviewRound,
  disproof: ReviewDisproofSubmission,
): Promise<void> {
  const evidence = disproof.evidence;
  if (evidence === undefined) {
    throw new BelayServiceError(
      "DISPROVE_THIN_EVIDENCE",
      `Disproof for "${disproof.findingKey}" requires evidence.`,
    );
  }
  if (round.snapshotPath === null) {
    throw new BelayServiceError(
      "DISPROVE_UNVERIFIED_QUOTE",
      `Disproof round "${round.roundId}" has no snapshot for quote verification.`,
    );
  }
  const quote = normalizeWhitespace(evidence.quote);
  let read: Awaited<ReturnType<typeof host.readBoundedTextFile>>;
  try {
    read = await host.readBoundedTextFile({
      repoPath: round.snapshotPath,
      relPath: evidence.file,
      maxBytes: 262_144,
      allowSourceText: true,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new BelayServiceError(
      "DISPROVE_UNVERIFIED_QUOTE",
      `Unable to read snapshot evidence file "${evidence.file}": ${detail}`,
    );
  }
  if (normalizeWhitespace(read.content).includes(quote)) return;
  if (read.truncated) {
    try {
      const diff = await host.readDiff({
        repoPath: round.repoPath,
        base:
          round.headSha !== null
            ? ({ kind: "commit", sha: round.headSha } as const)
            : ("run_base" as const),
        mode: "inline",
        scopes: [evidence.file],
        maxPatchChars: 512_000,
        maxStatChars: 64_000,
      });
      if (normalizeWhitespace(diff.patch).includes(quote)) return;
    } catch {
      /* fail closed below */
    }
  }
  throw new BelayServiceError(
    "DISPROVE_UNVERIFIED_QUOTE",
    `Evidence quote was not found in snapshot file "${evidence.file}".`,
  );
}
