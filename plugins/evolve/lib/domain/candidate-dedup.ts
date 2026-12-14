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
export const DEFAULT_PENDING_CANDIDATE_TTL_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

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

const HIGH_PRIORITY_TTL_KINDS = new Set<string>([
  "constraint",
  "deterministic_check",
  "rule_overlay",
]);

const DIRTY_SNAPSHOT_PREFIX = "Worktree dirty snapshot";

const READONLY_TASK_DISPATCH_PATTERNS: readonly RegExp[] = [
  /(?:【?硬约束】?\s*)?只读\s*[：:]\s*(?:禁止|严禁|不得|不要)(?:修改|创建|编辑|写入)/iu,
  /(?:仅限|保持)只读[^。\n]{0,30}(?:禁止|严禁|不得|不要)(?:修改|创建|提交|commit)/iu,
  /(?:禁止|严禁|不要|不得)(?:修改|改动|创建)\s*\/\s*创建任何(?:仓库)?文件/iu,
  /(?:禁止|严禁|不要|不得)(?:修改|改动)任何(?:仓库)?文件[^。\n]{0,24}(?:禁止|不得|不要)\s*commit/iu,
  /\bread-?only\b[^.\n]{0,40}\b(?:do not|never|must not)\s+(?:edit|modify|write|create|commit)\b/iu,
  /\b(?:spawn_configured_thread|bbtools_thread_spawn|parentNotifications)\b/iu,
  /派发给[^\n。]{0,20}(?:评审|只读|调查|探索)?子线程/iu,
];

const EPHEMERAL_TASK_WORKLOG_PATTERNS: readonly RegExp[] = [
  /(?:本轮|本次|这次|当前)\s*(?:E2E|端到端|回归|测试|验证|排查|样本)\s*(?:中|里|显示|结果)?[^。\n]{0,24}(?:恰好|全部|均|共)\s*(?:为|是|有|显示)/iu,
  /(?:本|该|这个)\s*(?:PR|MR|变更单|需求)\s*的?(?:改动范围|修改范围|影响范围)\s*(?:仅|只)(?:在|涉及|包含)/iu,
  /(?:本次|这次|此次)\s*(?:部署单号|体验部署|预览链接|构建单号)\s*(?:为|是|[：:])/iu,
];

const EPHEMERAL_STATUS_FACT_PATTERN =
  /^(?:已|刚刚|刚才|目前已完成|本轮已)\s*(?:全部)?(?:通过|完成|提交|部署|清理|重启|同步|合并)(?:[，,。.！!\s]|$)/iu;

export function isDirtySnapshotCandidate(
  candidate: Pick<DedupComparableCandidate, "evidence" | "content">,
): boolean {
  if (candidate.evidence?.startsWith(DIRTY_SNAPSHOT_PREFIX)) return true;
  return /^本轮对话在工作区涉及\s+\d+\s+个文件变更/u.test(candidate.content.trim());
}

/**
 * Removes injected system/subagent orchestration wrappers before harvesting
 * constraints or passing messages to the closeout extractor.
 */
export function stripTaskPromptWrappers(text: string): string {
  return text
    .replace(/<system_instructions>[\s\S]*?<\/system_instructions>/giu, " ")
    .replace(/<system_reminder>[\s\S]*?<\/system_reminder>/giu, " ")
    .replace(/<rules>[\s\S]*?<\/rules>/giu, " ")
    .replace(/\[BB Spawn Target[^\]]*\][\s\S]*?(?=\n{2,}|$)/giu, " ")
    .replace(/^\[System Instructions\][\s\S]*?(?=\n\[Task\]|\n{2,}|$)/giu, " ")
    .trim();
}

/**
 * Detects task-level subagent dispatch instructions (e.g. read-only review briefs)
 * and one-off run/PR/E2E logs that must not pollute project-wide memory or overlays.
 */
export function isTaskInstructionOrEphemeralNoise(
  text: string,
  kind?: CandidateKind | string,
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;

  for (const pattern of READONLY_TASK_DISPATCH_PATTERNS) {
    if (pattern.test(trimmed)) return true;
  }
  for (const pattern of EPHEMERAL_TASK_WORKLOG_PATTERNS) {
    if (pattern.test(trimmed)) return true;
  }

  if (
    (kind === "decision" || kind === "fact" || kind === "preference") &&
    EPHEMERAL_STATUS_FACT_PATTERN.test(trimmed)
  ) {
    return true;
  }

  return false;
}

/**
 * Strips volatile per-run anchors (commit SHAs, opaque BB/Evolve IDs, deploy/PR numbers,
 * ISO timestamps, and line numbers) before similarity tokenization so paraphrased rules
 * differing only in run-specific citations still match cleanly.
 */
export function stripVolatileAnchors(text: string): string {
  return text
    .replace(/\b(?:thr|proj|env|cand|hc|cap|ovl|wk|run|sess)_[a-z0-9_-]{4,}\b/giu, " ")
    .replace(/\b[0-9a-f]{7,40}\b/giu, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?\b/giu, " ")
    .replace(/\b(?:MR|PR|TAPD|deploy|build)[-_:# ]?\d{2,}\b/giu, " ")
    .replace(/(?:^|[\s(])#\d{2,}\b/gu, " ")
    .replace(/:(\d{1,5})(?::\d{1,5})?\b/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function normalizeCandidateText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~#>\-[\]()"'“”‘’《》【】（）:：;；,，.。!！?？/\\|]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function extractTextTokens(text: string): Set<string> {
  const norm = normalizeCandidateText(stripVolatileAnchors(text));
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
  const normA = normalizeCandidateText(stripVolatileAnchors(a));
  const normB = normalizeCandidateText(stripVolatileAnchors(b));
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
  if (smaller.size >= 10) {
    return Math.max(jaccard, containment * 0.88);
  }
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
  const simThreshold = options?.similarityThreshold ?? 0.48;
  const sameEvidenceThreshold = options?.sameEvidenceSimilarityThreshold ?? 0.3;
  const normCand = normalizeCandidateText(stripVolatileAnchors(candidate.content));
  if (!normCand) {
    return { duplicate: true, reason: "exact" };
  }

  for (const prev of existing) {
    const normPrev = normalizeCandidateText(stripVolatileAnchors(prev.content));
    if (!normPrev) continue;
    if (normCand === normPrev) {
      return { duplicate: true, reason: "exact", matchedId: prev.id };
    }

    const sim = computeTextSimilarity(candidate.content, prev.content);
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
  readonly ignoreEphemeralWorkspaces?: boolean;
  readonly isEphemeralPlainWorkspace?: boolean;
  readonly now?: number;
}): { readonly allow: boolean; readonly reason: string } {
  if (args.forceModel || args.trigger === "manual") {
    return { allow: true, reason: "manual" };
  }

  if (
    (args.ignoreEphemeralWorkspaces ?? true) &&
    args.isEphemeralPlainWorkspace
  ) {
    return { allow: false, reason: "ephemeral-workspace-ignored" };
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
  readonly content?: string;
  readonly isEphemeralWorkspace?: boolean;
}): boolean {
  if (args.hasWikiRelation) return false;
  if (args.isEphemeralWorkspace) return false;
  if (
    args.content !== undefined &&
    isTaskInstructionOrEphemeralNoise(args.content, args.kind)
  ) {
    return false;
  }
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
    if (isTaskInstructionOrEphemeralNoise(item.content, item.kind)) continue;
    const dup = checkDuplicateCandidate(item, kept);
    if (dup.duplicate) continue;
    kept.push(item);
  }
  return kept;
}

export function isCandidateExpiredByTtl(
  cand: Pick<CandidateItemDto, "kind" | "createdAt">,
  ttlDays: number,
  now = Date.now(),
): boolean {
  if (ttlDays <= 0) return false;
  const effectiveTtlDays = HIGH_PRIORITY_TTL_KINDS.has(cand.kind)
    ? ttlDays * 2
    : ttlDays;
  return now - cand.createdAt >= effectiveTtlDays * DAY_MS;
}

export function planPendingBacklogCleanup(args: {
  readonly pending: readonly CandidateItemDto[];
  readonly mode: "dedupe" | "clear_idle" | "expire_stale" | "clear_all";
  readonly archivedAtByThreadId?: ReadonlyMap<string, number>;
  readonly activeMemoryTexts?: readonly string[];
  readonly existingKnowledgeTexts?: readonly string[];
  readonly ttlDays?: number;
  readonly now?: number;
}): {
  readonly keepIds: string[];
  readonly rejectIds: string[];
  readonly dirtySnapshotCount: number;
  readonly idleNoiseCount: number;
  readonly duplicateCount: number;
  readonly staleExpiredCount: number;
} {
  if (args.mode === "clear_all") {
    return {
      keepIds: [],
      rejectIds: args.pending.map((c) => c.id),
      dirtySnapshotCount: args.pending.filter((c) => isDirtySnapshotCandidate(c)).length,
      idleNoiseCount: 0,
      duplicateCount: 0,
      staleExpiredCount: 0,
    };
  }

  // Sort highest-priority and newest first so we keep the cleanest representative.
  const ordered = [...args.pending].sort((a, b) => {
    const pDiff = (KIND_PRIORITY[b.kind] ?? 30) - (KIND_PRIORITY[a.kind] ?? 30);
    if (pDiff !== 0) return pDiff;
    return b.createdAt - a.createdAt;
  });

  const existingKnowledgeComparables: DedupComparableCandidate[] = [
    ...(args.activeMemoryTexts ?? []),
    ...(args.existingKnowledgeTexts ?? []),
  ].map((content) => ({
    threadId: null,
    kind: "memory",
    content,
    evidence: null,
  }));

  const now = args.now ?? Date.now();
  const ttlDays = args.ttlDays ?? DEFAULT_PENDING_CANDIDATE_TTL_DAYS;
  const kept: CandidateItemDto[] = [];
  const rejectIds: string[] = [];
  let dirtySnapshotCount = 0;
  let idleNoiseCount = 0;
  let duplicateCount = 0;
  let staleExpiredCount = 0;

  for (const cand of ordered) {
    if (isDirtySnapshotCandidate(cand)) {
      rejectIds.push(cand.id);
      dirtySnapshotCount += 1;
      continue;
    }

    if (isTaskInstructionOrEphemeralNoise(cand.content, cand.kind)) {
      rejectIds.push(cand.id);
      idleNoiseCount += 1;
      continue;
    }

    if (args.mode === "expire_stale" && isCandidateExpiredByTtl(cand, ttlDays, now)) {
      rejectIds.push(cand.id);
      staleExpiredCount += 1;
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
      existingKnowledgeComparables.length > 0
        ? checkDuplicateCandidate(cand, existingKnowledgeComparables, {
            similarityThreshold: 0.56,
          })
        : { duplicate: false };
    if (dupAgainstMem.duplicate) {
      rejectIds.push(cand.id);
      duplicateCount += 1;
      continue;
    }

    const dupAgainstKept = checkDuplicateCandidate(cand, kept, {
      similarityThreshold: 0.5,
    });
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
    staleExpiredCount,
  };
}
