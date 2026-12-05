import type { CandidateItemDto, CandidateKind } from "../schemas/evolve.ts";

export interface ThreadHarvestWatermark {
  readonly lastHarvestedMessageId: string | null;
  readonly lastHarvestedMessageCount: number;
  readonly lastHarvestedAt: number | null;
}

export interface HarvestMessageLike {
  readonly id: string;
  readonly role: string;
  readonly content: string;
}

export interface DedupComparableCandidate {
  readonly id?: string;
  readonly threadId: string | null;
  readonly kind: CandidateKind | string;
  readonly content: string;
  readonly evidence: string | null;
}

export interface DuplicateCheckResult {
  readonly duplicate: boolean;
  readonly reason?: "exact" | "similar" | "same-evidence";
  readonly matchedId?: string;
}

export const IDLE_HARVEST_COOLDOWN_MS = 10 * 60 * 1000;
export const IDLE_HARVEST_MIN_NEW_MESSAGES = 6;
export const DEFAULT_MAX_CANDIDATES_PER_CLOSEOUT = 5;

const KIND_PRIORITY: Record<string, number> = {
  constraint: 100,
  deterministic_check: 95,
  rule_overlay: 90,
  workflow_issue: 80,
  pitfall: 70,
  decision: 50,
  preference: 40,
  fact: 20,
};

const DIRTY_SNAPSHOT_PREFIX = "Worktree dirty snapshot";

export function isDirtySnapshotCandidate(
  candidate: Pick<DedupComparableCandidate, "evidence" | "content">,
): boolean {
  if (candidate.evidence?.startsWith(DIRTY_SNAPSHOT_PREFIX)) return true;
  return /^本轮对话在工作区涉及\s+\d+\s+个文件变更/u.test(candidate.content.trim());
}

export function normalizeCandidateText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~#>\-[\]()"'“”‘’《》【】（）:：;；,，.。!！?？/\\|]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function extractTextTokens(text: string): Set<string> {
  const norm = normalizeCandidateText(text);
  const tokens = new Set<string>();
  if (!norm) return tokens;

  // Latin / numeric / identifier words
  const words = norm.match(/[a-z0-9_.-]{2,}/gu) ?? [];
  for (const w of words) {
    tokens.add(`w:${w}`);
  }

  // CJK contiguous runs split into overlapping 2-grams (resilient to Chinese paraphrasing)
  const cjkRuns = norm.match(/[\p{Script=Han}]{2,}/gu) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.add(`c:${run.slice(i, i + 2)}`);
    }
  }

  if (tokens.size === 0) {
    tokens.add(`raw:${norm}`);
  }
  return tokens;
}

export function computeTextSimilarity(a: string, b: string): number {
  const normA = normalizeCandidateText(a);
  const normB = normalizeCandidateText(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const setA = extractTextTokens(normA);
  const setB = extractTextTokens(normB);
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  const [smaller, larger] =
    setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const tok of smaller) {
    if (larger.has(tok)) intersection += 1;
  }
  if (intersection === 0) return 0;

  const union = setA.size + setB.size - intersection;
  const jaccard = intersection / union;
  const containment = intersection / smaller.size;

  // Containment catches expanded paraphrases when the shorter claim is substantive.
  if (smaller.size >= 8) {
    return Math.max(jaccard, containment * 0.85);
  }
  return jaccard;
}

export function extractEvidenceMessageIds(evidence: string | null): Set<string> {
  const ids = new Set<string>();
  if (!evidence) return ids;

  // Format 1: upstream closeout receipt refs `receipt:<project>:<conv>#<msgId>`
  for (const part of evidence.split(",")) {
    const trimmed = part.trim();
    const hashIdx = trimmed.indexOf("#");
    if (hashIdx >= 0 && hashIdx < trimmed.length - 1) {
      ids.add(trimmed.slice(hashIdx + 1).trim());
    }
  }

  // Format 2: deterministic extraction `Extracted deterministically from user message <msgId>`
  const detMatch = /from user message\s+(\S+)$/u.exec(evidence.trim());
  if (detMatch?.[1]) {
    ids.add(detMatch[1]);
  }

  return ids;
}

export function hasOverlappingEvidence(
  a: string | null,
  b: string | null,
): boolean {
  const idsA = extractEvidenceMessageIds(a);
  const idsB = extractEvidenceMessageIds(b);
  if (idsA.size === 0 || idsB.size === 0) return false;
  for (const id of idsA) {
    if (idsB.has(id)) return true;
  }
  return false;
}

export function checkDuplicateCandidate(
  candidate: DedupComparableCandidate,
  existing: readonly DedupComparableCandidate[],
  options?: {
    readonly similarityThreshold?: number;
    readonly sameEvidenceSimilarityThreshold?: number;
  },
): DuplicateCheckResult {
  const simThreshold = options?.similarityThreshold ?? 0.56;
  const sameEvidenceThreshold = options?.sameEvidenceSimilarityThreshold ?? 0.3;
  const normCand = normalizeCandidateText(candidate.content);
  if (!normCand) {
    return { duplicate: true, reason: "exact" };
  }

  for (const prev of existing) {
    const normPrev = normalizeCandidateText(prev.content);
    if (!normPrev) continue;
    if (normCand === normPrev) {
      return { duplicate: true, reason: "exact", matchedId: prev.id };
    }

    const sim = computeTextSimilarity(normCand, normPrev);
    if (sim >= simThreshold) {
      return { duplicate: true, reason: "similar", matchedId: prev.id };
    }

    if (
      candidate.threadId &&
      prev.threadId &&
      candidate.threadId === prev.threadId &&
      candidate.kind === prev.kind &&
      hasOverlappingEvidence(candidate.evidence, prev.evidence) &&
      sim >= sameEvidenceThreshold
    ) {
      return { duplicate: true, reason: "same-evidence", matchedId: prev.id };
    }
  }

  return { duplicate: false };
}

export function sliceIncrementalMessages<T extends HarvestMessageLike>(
  messages: readonly T[],
  watermark: ThreadHarvestWatermark | null,
): T[] {
  if (messages.length === 0) return [];
  if (!watermark) return [...messages];

  if (watermark.lastHarvestedMessageId) {
    const idx = messages.findIndex(
      (m) => m.id === watermark.lastHarvestedMessageId,
    );
    if (idx >= 0) {
      return messages.slice(idx + 1);
    }
  }

  if (watermark.lastHarvestedMessageCount > 0) {
    if (messages.length <= watermark.lastHarvestedMessageCount) {
      return [];
    }
    return messages.slice(watermark.lastHarvestedMessageCount);
  }

  return [...messages];
}

export function shouldAllowAutomaticCloseout(args: {
  readonly trigger: "thread.idle" | "thread.archived" | "manual";
  readonly forceModel?: boolean;
  readonly triggerPolicy: "terminal_only" | "idle_and_terminal";
  readonly autoCaptureOnIdle: boolean;
  readonly watermark: ThreadHarvestWatermark | null;
  readonly newMessageCount: number;
  readonly now?: number;
}): { readonly allow: boolean; readonly reason: string } {
  if (args.forceModel || args.trigger === "manual") {
    return { allow: true, reason: "manual" };
  }

  if (args.trigger === "thread.archived") {
    if (args.newMessageCount === 0) {
      return { allow: false, reason: "already-harvested-up-to-latest" };
    }
    return { allow: true, reason: "terminal-archived" };
  }

  // trigger === "thread.idle"
  if (args.triggerPolicy === "terminal_only") {
    return { allow: false, reason: "terminal-only-policy" };
  }
  if (!args.autoCaptureOnIdle) {
    return { allow: false, reason: "auto-capture-disabled" };
  }
  if (args.newMessageCount < IDLE_HARVEST_MIN_NEW_MESSAGES) {
    return { allow: false, reason: "insufficient-new-messages" };
  }
  const now = args.now ?? Date.now();
  if (
    args.watermark?.lastHarvestedAt &&
    now - args.watermark.lastHarvestedAt < IDLE_HARVEST_COOLDOWN_MS
  ) {
    return { allow: false, reason: "idle-cooldown-active" };
  }
  return { allow: true, reason: "idle-threshold-met" };
}

export function isLowRiskAutoSettleEligible(args: {
  readonly kind: CandidateKind;
  readonly hasWikiRelation: boolean;
}): boolean {
  if (args.hasWikiRelation) return false;
  return args.kind === "decision" || args.kind === "fact" || args.kind === "preference";
}

export function rankAndCapCandidates<
  T extends DedupComparableCandidate,
>(items: readonly T[], maxCount = DEFAULT_MAX_CANDIDATES_PER_CLOSEOUT): T[] {
  const sorted = [...items].sort((a, b) => {
    const pDiff = (KIND_PRIORITY[b.kind] ?? 30) - (KIND_PRIORITY[a.kind] ?? 30);
    if (pDiff !== 0) return pDiff;
    return b.content.length - a.content.length;
  });

  const kept: T[] = [];
  for (const item of sorted) {
    if (kept.length >= maxCount) break;
    if (isDirtySnapshotCandidate(item)) continue;
    const dup = checkDuplicateCandidate(item, kept);
    if (dup.duplicate) continue;
    kept.push(item);
  }
  return kept;
}

export function planPendingBacklogCleanup(args: {
  readonly pending: readonly CandidateItemDto[];
  readonly mode: "dedupe" | "clear_idle" | "clear_all";
  readonly archivedAtByThreadId?: ReadonlyMap<string, number>;
  readonly activeMemoryTexts?: readonly string[];
}): {
  readonly keepIds: string[];
  readonly rejectIds: string[];
  readonly dirtySnapshotCount: number;
  readonly idleNoiseCount: number;
  readonly duplicateCount: number;
} {
  if (args.mode === "clear_all") {
    return {
      keepIds: [],
      rejectIds: args.pending.map((c) => c.id),
      dirtySnapshotCount: args.pending.filter((c) => isDirtySnapshotCandidate(c)).length,
      idleNoiseCount: 0,
      duplicateCount: 0,
    };
  }

  // Sort highest-priority and newest first so we keep the cleanest representative.
  const ordered = [...args.pending].sort((a, b) => {
    const pDiff = (KIND_PRIORITY[b.kind] ?? 30) - (KIND_PRIORITY[a.kind] ?? 30);
    if (pDiff !== 0) return pDiff;
    return b.createdAt - a.createdAt;
  });

  const existingMemoryComparables: DedupComparableCandidate[] = (
    args.activeMemoryTexts ?? []
  ).map((content) => ({
    threadId: null,
    kind: "memory",
    content,
    evidence: null,
  }));

  const kept: CandidateItemDto[] = [];
  const rejectIds: string[] = [];
  let dirtySnapshotCount = 0;
  let idleNoiseCount = 0;
  let duplicateCount = 0;

  for (const cand of ordered) {
    if (isDirtySnapshotCandidate(cand)) {
      rejectIds.push(cand.id);
      dirtySnapshotCount += 1;
      continue;
    }

    if (args.mode === "clear_idle") {
      const archivedAt =
        cand.threadId !== null
          ? args.archivedAtByThreadId?.get(cand.threadId)
          : undefined;
      // Only candidates created at/near the terminal archive closeout window survive;
      // pre-archive `thread.idle` bursts on the same thread are classified as idle noise.
      const createdAtTerminalArchive =
        archivedAt !== undefined && cand.createdAt >= archivedAt - 120_000;
      if (!createdAtTerminalArchive) {
        rejectIds.push(cand.id);
        idleNoiseCount += 1;
        continue;
      }
    }

    const dupAgainstMem =
      existingMemoryComparables.length > 0
        ? checkDuplicateCandidate(cand, existingMemoryComparables, {
            similarityThreshold: 0.62,
          })
        : { duplicate: false };
    if (dupAgainstMem.duplicate) {
      rejectIds.push(cand.id);
      duplicateCount += 1;
      continue;
    }

    const dupAgainstKept = checkDuplicateCandidate(cand, kept);
    if (dupAgainstKept.duplicate) {
      rejectIds.push(cand.id);
      duplicateCount += 1;
      continue;
    }

    kept.push(cand);
  }

  return {
    keepIds: kept.map((c) => c.id),
    rejectIds,
    dirtySnapshotCount,
    idleNoiseCount,
    duplicateCount,
  };
}
