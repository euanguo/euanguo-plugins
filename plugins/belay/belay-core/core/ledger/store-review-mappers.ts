import type {
  ReviewClosure,
  ReviewRoundRecord,
  ReviewSeatRecord,
  ReviewSubmittedFinding,
} from "../../domain/index.ts";
import {
  GuidanceTrustSchema,
  LensTagSchema,
  type MinBlockingSeverity,
  MinBlockingSeveritySchema,
  ReviewClosureSchema,
  ReviewDisproofSubmissionSchema,
  ReviewRoundModeSchema,
  ReviewRoundRecordSchema,
  ReviewSeatRecordSchema,
  ReviewSubmittedFindingSchema,
  Sha256HexSchema,
  type StoredReviewDiffScope,
  StoredReviewDiffScopeSchema,
} from "../../domain/index.ts";
import {
  nnum,
  nstr,
  num,
  parseJsonArray,
  parseJsonStringArray,
  type Row,
  str,
} from "./row-helpers.ts";

export interface StoredReviewRound extends ReviewRoundRecord {
  readonly repoPath: string;
  readonly treeFingerprintDigest: string | null;
  readonly treeContentDigest: string | null;
  readonly minBlockingSeverity: MinBlockingSeverity;
  readonly rubricVersion: string;
  readonly softTimeoutMin: number;
  readonly hardTimeoutMin: number;
  readonly allowAutoCloseDisprovedP1?: boolean;
  readonly updatedAt: number;
  /** Resolved diff window for this round (`wave` default, `session`, or explicit base ref). */
  readonly diffScope?: StoredReviewDiffScope;
  /** Epoch ms at which a settle notification was atomically claimed (null = unclaimed). */
  readonly notifiedAt?: number | null;
  /** Epoch ms at which terminal side-effects were atomically claimed. */
  readonly terminalHandledAt?: number | null;
}

export interface StoredReviewSeat extends ReviewSeatRecord {
  readonly vendorFamily: string | null;
  readonly actorId: string | null;
  readonly findings: readonly ReviewSubmittedFinding[];
  readonly closures: readonly ReviewClosure[];
  readonly updatedAt: number;
}

function mapSkillNames(row: Row): readonly string[] {
  const raw = nstr(row, "skill_names_json");
  if (raw === null) return [];
  return parseJsonStringArray(raw);
}

export function normalizeNonceHash(raw: string): string {
  return Sha256HexSchema.parse(raw).toLowerCase();
}

function parseDiffScope(raw: string): StoredReviewDiffScope {
  const parsed = StoredReviewDiffScopeSchema.safeParse(raw);
  return parsed.success ? parsed.data : "wave";
}

export function mapRound(row: Row): StoredReviewRound {
  const targetRaw = nstr(row, "target_finding_keys_json");
  const targetFindingKeys = targetRaw === null ? [] : parseJsonStringArray(targetRaw);
  const mode = ReviewRoundModeSchema.parse(str(row, "mode") || "review");
  const base = ReviewRoundRecordSchema.parse({
    roundId: str(row, "round_id"),
    sessionId: str(row, "session_id"),
    status: str(row, "status"),
    isolationMode: str(row, "isolation_mode"),
    snapshotPath: nstr(row, "snapshot_path"),
    snapshotTreeSha: nstr(row, "snapshot_tree_sha"),
    headSha: nstr(row, "head_sha"),
    requiredSeats: parseJsonStringArray(str(row, "required_seats_json")),
    intent: nstr(row, "intent"),
    mode,
    targetFindingKeys,
    summary: nstr(row, "summary"),
    createdAt: num(row, "created_at"),
    finishedAt: nnum(row, "settled_at"),
  });
  return {
    ...base,
    repoPath: str(row, "repo_path"),
    treeFingerprintDigest: nstr(row, "tree_fingerprint_digest"),
    treeContentDigest: nstr(row, "tree_content_digest"),
    minBlockingSeverity: MinBlockingSeveritySchema.parse(str(row, "min_blocking_severity")),
    rubricVersion: str(row, "rubric_version"),
    softTimeoutMin: num(row, "soft_timeout_min"),
    hardTimeoutMin: num(row, "hard_timeout_min"),
    mode,
    targetFindingKeys,
    allowAutoCloseDisprovedP1: num(row, "allow_auto_close_disproved_p1") === 1,
    updatedAt: num(row, "updated_at"),
    diffScope: parseDiffScope(str(row, "diff_scope")),
    notifiedAt: nnum(row, "notified_at"),
    terminalHandledAt: nnum(row, "terminal_handled_at"),
  };
}

export function mapSeat(row: Row): StoredReviewSeat {
  const base = ReviewSeatRecordSchema.parse({
    roundId: str(row, "round_id"),
    seatKey: str(row, "seat_key"),
    providerId: str(row, "provider_id"),
    model: str(row, "model"),
    lens: LensTagSchema.parse(str(row, "lens")),
    guidanceTrust: GuidanceTrustSchema.parse(str(row, "guidance_trust")),
    instructionsDigest: nstr(row, "instructions_digest"),
    skillNames: [...mapSkillNames(row)],
    status: str(row, "status"),
    nonceHash: nstr(row, "nonce_hash"),
    verdict: nstr(row, "verdict"),
    summary: nstr(row, "summary"),
    submittedAt: nnum(row, "submitted_at"),
  });
  const findingsRaw = nstr(row, "findings_json");
  const closuresRaw = nstr(row, "closures_json");
  const disproofsRaw = nstr(row, "disproofs_json");
  const disproofs =
    disproofsRaw === null
      ? []
      : parseJsonArray(disproofsRaw).map((item) => ReviewDisproofSubmissionSchema.parse(item));
  return {
    ...base,
    vendorFamily: nstr(row, "vendor_family"),
    actorId: nstr(row, "actor_id"),
    findings:
      findingsRaw === null
        ? []
        : parseJsonArray(findingsRaw).map((item) => ReviewSubmittedFindingSchema.parse(item)),
    closures:
      closuresRaw === null
        ? []
        : parseJsonArray(closuresRaw).map((item) => ReviewClosureSchema.parse(item)),
    disproofs,
    updatedAt: num(row, "updated_at"),
  };
}
