import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  type FindingDimension,
  type FindingRecord,
  type FindingSeverity,
  findingDimensionSchema,
  findingSeveritySchema,
} from "../lib/schemas.ts";

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  P0: 3,
  P1: 2,
  P2: 1,
};

export function strongerSeverity(a: FindingSeverity, b: FindingSeverity): FindingSeverity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

export function isBlockingSeverity(severity: FindingSeverity): boolean {
  return severity === "P0" || severity === "P1";
}

export function listBlockingFindings(findings: readonly FindingRecord[]): FindingRecord[] {
  return findings.filter((f) => f.status === "open" && isBlockingSeverity(f.severity));
}

export function hasBlockingFindings(findings: readonly FindingRecord[]): boolean {
  return listBlockingFindings(findings).length > 0;
}

export function normalizeFindingFile(file: string | null | undefined): string {
  return (file ?? "").trim().replace(/\\/g, "/").toLowerCase();
}

function tokenizeFindingTitle(title: string): Set<string> {
  const tokens = new Set<string>();
  const lower = title.toLowerCase();
  for (const run of lower.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    for (const ch of run) tokens.add(ch);
  }
  const asciiSide = lower.replace(/[\u4e00-\u9fa5]+/g, " ");
  for (const word of asciiSide.split(/[^a-z0-9]+/g)) {
    if (word) tokens.add(word);
  }
  return tokens;
}

function titleJaccardSimilarity(a: string, b: string): number {
  const left = tokenizeFindingTitle(a);
  const right = tokenizeFindingTitle(b);
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export interface DuplicateFindingLookupInput {
  readonly incoming: Pick<
    IncomingFinding,
    "findingId" | "chainKey" | "dimension" | "file" | "line" | "title"
  >;
  readonly existing: readonly FindingRecord[];
}

/**
 * Pure cross-seat same-location dedupe helper. Only applies when the incoming finding has no
 * explicit findingId / chainKey and carries a concrete file path and line number.
 * Duplicate candidates share normalized file + dimension and either the exact same line or a
 * +/-5 line neighborhood with high title token similarity (Jaccard >= 0.6).
 */
export function findDuplicateFindingCandidate(
  params: DuplicateFindingLookupInput,
): FindingRecord | undefined {
  const { incoming, existing } = params;
  if (incoming.findingId?.trim() || incoming.chainKey?.trim()) return undefined;
  const file = normalizeFindingFile(incoming.file);
  if (!file || incoming.line == null) return undefined;
  let best:
    | {
        readonly record: FindingRecord;
        readonly exactLine: boolean;
        readonly similarity: number;
        readonly lineDistance: number;
      }
    | undefined;
  for (const record of existing) {
    if (record.line == null) continue;
    if (record.dimension !== incoming.dimension) continue;
    if (normalizeFindingFile(record.file) !== file) continue;
    const lineDistance = Math.abs(record.line - incoming.line);
    const exactLine = lineDistance === 0;
    const similarity = exactLine
      ? 1
      : lineDistance <= 5
        ? titleJaccardSimilarity(record.title, incoming.title)
        : 0;
    if (!exactLine && similarity < 0.6) continue;
    if (
      !best ||
      (exactLine && !best.exactLine) ||
      (exactLine === best.exactLine &&
        (similarity > best.similarity ||
          (similarity === best.similarity && lineDistance < best.lineDistance)))
    ) {
      best = { record, exactLine, similarity, lineDistance };
    }
  }
  return best?.record;
}

function mergeFindingDetailEvidence(previous: string, incoming: string): string {
  const prev = previous.trim();
  const next = incoming.trim();
  if (!next) return previous;
  if (!prev) return next;
  const normalize = (value: string) => value.replace(/\s+/g, " ").toLowerCase();
  const prevNorm = normalize(prev);
  const nextNorm = normalize(next);
  if (prevNorm === nextNorm || prevNorm.includes(nextNorm)) return prev;
  if (nextNorm.includes(prevNorm)) return next;
  return `${prev}\n\n${next}`;
}

export function normalizeChainKey(input: {
  readonly chainKey?: string | null;
  readonly dimension: FindingDimension;
  readonly file?: string | null;
  readonly title: string;
}): string {
  const explicit = input.chainKey?.trim();
  if (explicit) {
    return explicit.toLowerCase().replace(/\s+/g, "-").slice(0, 96);
  }
  const normalizedFile = normalizeFindingFile(input.file) || "global";
  const normalizedTitle = input.title
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, " ")
    .trim();
  const digest = createHash("sha256")
    .update(`${input.dimension}::${normalizedFile}::${normalizedTitle}`)
    .digest("hex")
    .slice(0, 12);
  return `${input.dimension}:${normalizedFile}:${digest}`;
}

export const incomingFindingSchema = z.object({
  findingId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Existing open finding ID (e.g. 'fnd_...') when re-raising an unresolved defect from a prior round so consensus tracking preserves its chain.",
    ),
  chainKey: z
    .string()
    .optional()
    .describe(
      "Optional stable dedupe key matching an existing finding's chainKey across parallel reviewers or rounds.",
    ),
  severity: findingSeveritySchema,
  dimension: findingDimensionSchema
    .default("code")
    .describe(
      "Audit dimension: 'spec' (requirement gap or unrequested behavior), 'code' (logic/bug/edge case), 'convergence' (cross-wave integration/architecture), 'security' (trust boundary/auth/injection), or 'goodhart' (weakened tests/checks).",
    ),
  file: z
    .string()
    .nullable()
    .optional()
    .describe("Repo-relative file path where the defect occurs (null if cross-cutting/spec-wide)."),
  line: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe("1-based line number of the defect when applicable."),
  title: z
    .string()
    .min(1)
    .describe("Short, concrete defect title stating the failure mode."),
  detail: z
    .string()
    .min(1)
    .describe("Evidence-backed explanation citing trigger path, root cause, and impact."),
  fix: z
    .string()
    .default("")
    .describe("Concrete, minimal fix guidance the remediation worker should apply."),
});
export type IncomingFinding = z.infer<typeof incomingFindingSchema>;

export const findingClosureSchema = z.object({
  findingId: z
    .string()
    .min(1)
    .describe("Exact ID of a previously open finding (e.g. 'fnd_...') that is now verifiably fixed."),
  proof: z
    .string()
    .min(8)
    .describe(
      "Concrete verification evidence (>=8 chars) citing file:line and/or fresh command/test output proving the fix.",
    ),
});
export type FindingClosure = z.infer<typeof findingClosureSchema>;

export const structuredReviewVerdictSchema = z.object({
  verdict: z.enum(["pass", "fail"]),
  summary: z.string().default(""),
  findings: z.array(incomingFindingSchema).default([]),
  closures: z.array(findingClosureSchema).default([]),
});
export type StructuredReviewVerdict = z.infer<typeof structuredReviewVerdictSchema>;

export interface ApplyVerdictResult {
  readonly upserts: FindingRecord[];
  readonly rejectedClosures: Array<{ readonly findingId: string; readonly reason: string }>;
  readonly revokedWaiverIds: string[];
  readonly openBlockingCount: number;
  readonly effectivePassed: boolean;
}

/**
 * Applies a structured review verdict against the existing findings ledger.
 *
 * Hard Fail-Closed invariants:
 * 1. Silence NEVER closes an existing open finding.
 * 2. Closing a finding requires an explicit findingId + substantive proof (>= 8 chars).
 * 3. Re-raised or reopened findings on the same chainKey inherit strongerSeverity(maxSeverity, incoming).
 * 4. effectivePassed is true ONLY if verdict === "pass" AND zero open P0/P1 findings remain.
 */
export function applyReviewVerdict(params: {
  readonly runId: string;
  readonly reviewRound: number;
  readonly existing: readonly FindingRecord[];
  readonly verdict: StructuredReviewVerdict;
  readonly now: number;
}): ApplyVerdictResult {
  const { runId, reviewRound, existing, verdict, now } = params;
  const byId = new Map<string, FindingRecord>(existing.map((f) => [f.id, { ...f }]));
  const byChain = new Map<string, FindingRecord>();
  for (const item of byId.values()) {
    byChain.set(item.chainKey, item);
  }

  const touchedIds = new Set<string>();
  const rejectedClosures: Array<{ readonly findingId: string; readonly reason: string }> = [];
  const revokedWaiverIds: string[] = [];

  for (const closure of verdict.closures) {
    const record = byId.get(closure.findingId);
    if (!record) {
      rejectedClosures.push({
        findingId: closure.findingId,
        reason: "Unknown findingId.",
      });
      continue;
    }
    const cleanProof = closure.proof.trim();
    if (cleanProof.length < 8) {
      rejectedClosures.push({
        findingId: closure.findingId,
        reason: "Closure proof is too short to substantiate fix.",
      });
      continue;
    }
    if (
      record.disputeStatus === "disputed" ||
      record.disputeStatus === "pending_p0_waiver"
    ) {
      rejectedClosures.push({
        findingId: closure.findingId,
        reason: "Finding is awaiting arbitration or P0 waiver confirmation and cannot be closed directly by review.",
      });
      continue;
    }
    if (record.status === "open") {
      record.status = "fixed";
      record.closureProof = cleanProof;
      record.disputeStatus = "none";
      record.pendingWaiverReason = null;
      record.pendingWaiverByThreadId = null;
      record.pendingWaiverAt = null;
      record.updatedAt = now;
      touchedIds.add(record.id);
    }
  }

  for (const incoming of verdict.findings) {
    const byExplicitId = incoming.findingId ? byId.get(incoming.findingId.trim()) : undefined;
    const chainKey = byExplicitId
      ? byExplicitId.chainKey
      : normalizeChainKey({
          chainKey: incoming.chainKey,
          dimension: incoming.dimension,
          file: incoming.file ?? null,
          title: incoming.title,
        });
    let prev = byExplicitId ?? byChain.get(chainKey);
    if (!prev) {
      prev = findDuplicateFindingCandidate({
        incoming,
        existing: Array.from(byId.values()),
      });
    }
    if (prev) {
      const prevMax = prev.maxSeverity;
      const nextMax = strongerSeverity(prevMax, incoming.severity);
      const severityEscalated = nextMax !== prevMax;
      prev.severity = nextMax;
      prev.maxSeverity = nextMax;
      prev.dimension = incoming.dimension;
      prev.file = incoming.file ?? prev.file;
      prev.line = incoming.line ?? prev.line;
      const prevTitle = prev.title.trim();
      if (!prevTitle || prevTitle.length < 8) {
        prev.title = incoming.title;
      }
      prev.detail = mergeFindingDetailEvidence(prev.detail, incoming.detail);
      prev.fix = prev.fix.trim() ? prev.fix : incoming.fix;
      // P0-2 Fail-Closed: If a previously waived finding escalates in severity
      // (e.g., AI-waived P1 re-raised as P0), revoke the waiver and reopen it so
      // P0 defects can NEVER inherit an earlier lower-severity waiver.
      if (prev.status !== "waived" || severityEscalated) {
        if (prev.status === "waived" && severityEscalated) {
          revokedWaiverIds.push(prev.id);
          prev.arbitrationNote = null;
          prev.disputeCategory = null;
          prev.disputeEvidence = null;
          prev.disputeRebuttal = null;
          prev.disputeByThreadId = null;
          prev.disputedAt = null;
        }
        prev.status = "open";
        prev.closureProof = null;
        if (
          severityEscalated ||
          prev.disputeStatus === "disputed" ||
          prev.disputeStatus === "pending_p0_waiver"
        ) {
          prev.disputeStatus = "none";
          prev.pendingWaiverReason = null;
          prev.pendingWaiverByThreadId = null;
          prev.pendingWaiverAt = null;
        }
      }
      prev.reviewRound = reviewRound;
      prev.updatedAt = now;
      touchedIds.add(prev.id);
    } else {
      const id = `fnd_${randomUUID().slice(0, 8)}`;
      const created: FindingRecord = {
        id,
        runId,
        chainKey,
        severity: incoming.severity,
        maxSeverity: incoming.severity,
        dimension: incoming.dimension,
        file: incoming.file ?? null,
        line: incoming.line ?? null,
        title: incoming.title,
        detail: incoming.detail,
        fix: incoming.fix,
        status: "open",
        closureProof: null,
        disputeStatus: "none",
        disputeCount: 0,
        disputeCategory: null,
        disputeEvidence: null,
        disputeRebuttal: null,
        disputeByThreadId: null,
        disputedAt: null,
        arbitrationNote: null,
        pendingWaiverReason: null,
        pendingWaiverByThreadId: null,
        pendingWaiverAt: null,
        reviewRound,
        createdAt: now,
        updatedAt: now,
      };
      byId.set(id, created);
      byChain.set(chainKey, created);
      touchedIds.add(id);
    }
  }

  const allRecords = Array.from(byId.values());
  const openBlockingCount = listBlockingFindings(allRecords).length;
  const upserts = allRecords.filter((r) => touchedIds.has(r.id));

  return {
    upserts,
    rejectedClosures,
    revokedWaiverIds,
    openBlockingCount,
    effectivePassed: verdict.verdict === "pass" && openBlockingCount === 0,
  };
}

/**
 * Fallback parser for assistant text when an agent prints a structured JSON verdict block
 * instead of invoking spec_harness_submit_review. Fail-Closed: returns null on any ambiguity.
 */
export function parseReviewVerdictText(text: string | null | undefined): StructuredReviewVerdict | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const fencedCandidates: string[] = [];
  const fencedRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null = fencedRegex.exec(trimmed);
  while (match !== null) {
    if (match[1]?.trim()) fencedCandidates.push(match[1].trim());
    match = fencedRegex.exec(trimmed);
  }

  const validVerdicts: StructuredReviewVerdict[] = [];
  const candidates = fencedCandidates.length > 0 ? fencedCandidates : [trimmed];
  for (const raw of candidates) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const checked = structuredReviewVerdictSchema.safeParse(parsed);
      if (checked.success) validVerdicts.push(checked.data);
    } catch {
      // Try next block
    }
  }
  // Fail-Closed: multiple structured verdict blocks in one reply is ambiguous -> reject.
  if (validVerdicts.length !== 1) return null;
  return validVerdicts[0] ?? null;
}
