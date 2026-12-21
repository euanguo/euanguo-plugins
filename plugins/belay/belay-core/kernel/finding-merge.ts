import {
  DEFAULT_LENS_TAG,
  type GuidanceTrust,
  type LensTag,
  type ReviewClosure,
  type ReviewFindingRecord,
  type ReviewSubmittedFinding,
} from "../domain/index.ts";
import {
  deriveCanonicalFindingKey,
  matchesStrictFindingIdentity,
  normalizeFindingKey,
  normalizeSlug,
} from "./finding-key.ts";
import { SEVERITY_RANK, strongerSeverity } from "./finding-severity.ts";

export interface SeatSubmissionInput {
  readonly seatKey: string;
  readonly findings: readonly ReviewSubmittedFinding[];
  readonly closures: readonly ReviewClosure[];
  readonly lens?: LensTag;
  readonly vendorFamily?: string | null;
  readonly actorId?: string | null;
  readonly guidanceTrust?: GuidanceTrust;
}

export interface MergeFindingsInput {
  readonly sessionId: string;
  readonly roundId: string;
  readonly submissions: readonly SeatSubmissionInput[];
  readonly seatLenses?: Readonly<Record<string, LensTag>>;
  readonly findingCorroborationIdentities?: Readonly<Record<string, readonly string[]>>;
  readonly now: number;
}

const MAX_EVIDENCE_ITEMS = 16;

function mergeUniqueStrings(
  existing: readonly string[],
  incoming: readonly string[],
  limit?: number,
): string[] {
  const seen = new Set<string>(existing);
  const out = [...existing];
  for (const raw of incoming) {
    const item = raw.trim();
    if (item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (limit !== undefined && out.length >= limit) break;
  }
  return out;
}

export function sortUniqueLenses(lenses: readonly LensTag[]): LensTag[] {
  const unique = new Set<LensTag>();
  for (const lens of lenses) {
    unique.add(lens);
  }
  return [...unique].sort((a, b) => {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  });
}

export function resolveSeatLens(
  input: { readonly seatLenses?: Readonly<Record<string, LensTag>> },
  seat: { readonly seatKey: string; readonly lens?: LensTag },
): LensTag {
  return seat.lens ?? input.seatLenses?.[seat.seatKey] ?? DEFAULT_LENS_TAG;
}

/** Stable independent corroboration identity for a seat within a specific round. */
export function resolveSeatIdentity(
  seat: {
    readonly seatKey: string;
    readonly vendorFamily?: string | null;
    readonly actorId?: string | null;
  },
  roundId: string,
): string {
  const vendor = seat.vendorFamily?.trim().toLowerCase();
  if (vendor !== undefined && vendor.length > 0) return `vendor:${vendor}`;
  const actor = seat.actorId?.trim();
  if (actor !== undefined && actor.length > 0) return `actor:${actor}`;
  return `seat:${roundId}:${seat.seatKey}`;
}

function findMatchingFinding(
  ledger: ReadonlyMap<string, ReviewFindingRecord>,
  incoming: ReviewSubmittedFinding,
): ReviewFindingRecord | undefined {
  if (incoming.findingKey !== undefined) {
    const direct = ledger.get(normalizeFindingKey(incoming.findingKey));
    if (direct !== undefined && matchesStrictFindingIdentity(direct, incoming)) {
      return direct;
    }
  }
  const canonicalKey = deriveCanonicalFindingKey(incoming);
  const byCanonical = ledger.get(canonicalKey);
  if (byCanonical !== undefined && matchesStrictFindingIdentity(byCanonical, incoming)) {
    return byCanonical;
  }
  for (const existing of ledger.values()) {
    if (matchesStrictFindingIdentity(existing, incoming)) {
      return existing;
    }
  }
  return undefined;
}

function allocateNewFindingKey(
  ledger: ReadonlyMap<string, ReviewFindingRecord>,
  incoming: ReviewSubmittedFinding,
): string {
  const baseKey = deriveCanonicalFindingKey(incoming);
  if (!ledger.has(baseKey)) return baseKey;
  let suffix = 2;
  while (true) {
    const candidate = normalizeFindingKey(`${baseKey.slice(0, 112)}-dup${suffix}`);
    if (!ledger.has(candidate)) return candidate;
    suffix += 1;
  }
}

export function mergeSeatFindings(
  ledger: Map<string, ReviewFindingRecord>,
  input: MergeFindingsInput,
): { readonly touched: Set<string>; readonly raisedInRound: Map<string, Set<string>> } {
  const touched = new Set<string>();
  const raisedInRound = new Map<string, Set<string>>();
  const sourceBySeat = new Map<string, string>();
  for (const seat of input.submissions) {
    sourceBySeat.set(seat.seatKey, resolveSeatIdentity(seat, input.roundId));
  }
  const historicalIdentities = input.findingCorroborationIdentities;
  const sourcesByFinding = new Map<string, Set<string>>();
  const sourceSetFor = (key: string, record: ReviewFindingRecord): Set<string> => {
    const existing = sourcesByFinding.get(key);
    if (existing !== undefined) return existing;
    const seeded = new Set<string>();
    if (historicalIdentities !== undefined && Object.hasOwn(historicalIdentities, key)) {
      for (const identity of historicalIdentities[key] ?? []) {
        if (identity.length > 0) seeded.add(identity);
      }
    } else {
      for (const raiser of record.raisedBy) {
        const source = sourceBySeat.get(raiser);
        if (source !== undefined) seeded.add(source);
      }
    }
    sourcesByFinding.set(key, seeded);
    return seeded;
  };
  const recordRaiser = (key: string, seatKey: string): void => {
    const set = raisedInRound.get(key) ?? new Set<string>();
    set.add(seatKey);
    raisedInRound.set(key, set);
  };
  for (const seat of input.submissions) {
    const lens = resolveSeatLens(input, seat);
    const source = resolveSeatIdentity(seat, input.roundId);
    for (const incoming of seat.findings) {
      const incomingEvidence = incoming.evidence !== undefined ? [incoming.evidence] : [];
      const match = findMatchingFinding(ledger, incoming);
      if (match === undefined) {
        const key = allocateNewFindingKey(ledger, incoming);
        const created: ReviewFindingRecord = {
          findingKey: key,
          sessionId: input.sessionId,
          roundId: input.roundId,
          defectClass: normalizeSlug(incoming.defectClass, 80) || "general",
          severity: incoming.severity,
          status: "open",
          title: incoming.title.trim(),
          detail: incoming.detail.trim(),
          file: incoming.file !== undefined ? incoming.file.replaceAll("\\", "/").trim() : null,
          line: incoming.line ?? null,
          symbol: incoming.symbol?.trim() ?? null,
          evidence: mergeUniqueStrings([], incomingEvidence, MAX_EVIDENCE_ITEMS),
          raisedBy: [seat.seatKey],
          raisedByLenses: [lens],
          corroboratedCount: 1,
          corroboratedLensCount: 1,
          disputeCount: 0,
          disputeReason: null,
          closureProof: null,
          closedBy: null,
          updatedAt: input.now,
        };
        ledger.set(created.findingKey, created);
        sourcesByFinding.set(created.findingKey, new Set([source]));
        touched.add(created.findingKey);
        recordRaiser(created.findingKey, seat.seatKey);
        continue;
      }

      const escalated = SEVERITY_RANK[incoming.severity] < SEVERITY_RANK[match.severity];
      const reopened =
        match.status === "closed" ||
        match.status === "fixed" ||
        match.status === "disproved_candidate";
      const nextStatus = reopened ? "open" : match.status;
      const nextDetail =
        incoming.detail.trim().length > match.detail.length ? incoming.detail.trim() : match.detail;
      const sourceSet = sourceSetFor(match.findingKey, match);
      sourceSet.add(source);
      const corroboratedCount = sourceSet.size;
      const raisedByLenses = sortUniqueLenses([...(match.raisedByLenses ?? []), lens]);
      const merged: ReviewFindingRecord = {
        ...match,
        severity: strongerSeverity(match.severity, incoming.severity),
        status: escalated && match.status !== "disputed" ? "open" : nextStatus,
        detail: nextDetail,
        file: match.file ?? (incoming.file?.replaceAll("\\", "/").trim() || null),
        line: match.line ?? incoming.line ?? null,
        symbol: match.symbol ?? incoming.symbol?.trim() ?? null,
        evidence: mergeUniqueStrings(match.evidence, incomingEvidence, MAX_EVIDENCE_ITEMS),
        raisedBy: mergeUniqueStrings(match.raisedBy, [seat.seatKey]),
        raisedByLenses,
        corroboratedCount,
        corroboratedLensCount: raisedByLenses.length,
        closureProof: reopened ? null : match.closureProof,
        closedBy: reopened ? null : match.closedBy,
        resolutionKind: reopened ? null : (match.resolutionKind ?? null),
        ...(reopened ? { disproofEvidence: [], disprovedBy: [] } : {}),
        updatedAt: input.now,
      };
      ledger.set(match.findingKey, merged);
      touched.add(match.findingKey);
      recordRaiser(match.findingKey, seat.seatKey);
    }
  }
  return { touched, raisedInRound };
}
