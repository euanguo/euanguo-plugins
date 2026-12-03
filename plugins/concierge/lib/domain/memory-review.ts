import type {
  ChatEntryDto,
  MemoryBlockDto,
  ResolvedLocale,
} from "../schemas/concierge.ts";
import { detectSensitiveContent } from "./sensitive-filter.ts";

export interface MemoryReviewCandidate {
  readonly targetKind: "soul_append" | "memory_block";
  readonly title: string;
  readonly rationale: string;
  readonly proposedContent: string;
}

/**
 * OpenBot-inspired dual trigger for background memory reflection:
 * either >= 20 unreviewed messages/turns accumulated OR >= 15 minutes idle
 * after at least 3 new exchanges.
 */
export function shouldTriggerMemoryReview(args: {
  readonly latestSeq: number;
  readonly lastReviewedSeq: number;
  readonly lastActivityAt: number;
  readonly now: number;
  readonly minTurns?: number;
  readonly idleMinutes?: number;
  readonly minIdleTurns?: number;
}): boolean {
  const minTurns = args.minTurns ?? 20;
  const idleMinutes = args.idleMinutes ?? 15;
  const minIdleTurns = args.minIdleTurns ?? 3;

  const delta = Math.max(0, args.latestSeq - args.lastReviewedSeq);
  if (delta >= minTurns) {
    return true;
  }
  if (
    delta >= minIdleTurns &&
    args.lastActivityAt > 0 &&
    args.now - args.lastActivityAt >= idleMinutes * 60_000
  ) {
    return true;
  }
  return false;
}

const RULE_PREFIX_RE =
  /^(?:以后|今后|之后|每次|请始终|请总是|记住|切记|禁止|不要|别再|必须|务必|优先|下次|always|never|from now on|remember to|please always|do not|don't|prefer|make sure)/iu;

const HARD_BOUNDARY_RE =
  /(?:禁止|不要|别再|必须|严禁|切勿|never|do not|don't|must not|always ask)/iu;

const CORRECTION_SIGNAL_RE =
  /(?:太长|太短|简洁|精简|只保留|控制在|不要再|下次记得|改用|换成|format|concise|keep it under|shorter|strictly)/iu;

function normalizeCompare(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function summarizeTitle(body: string, locale: ResolvedLocale): string {
  const clean = body.replace(/\s+/g, " ").trim();
  const slice = clean.length > 26 ? `${clean.slice(0, 26)}…` : clean;
  return locale === "zh" ? `会话沉淀：${slice}` : `Learned rule: ${slice}`;
}

/**
 * Deterministically distills explicit user preferences and corrective rules
 * from unreviewed front-desk chat entries without silent Soul mutations or
 * extra LLM spend. Blocks secrets automatically via `detectSensitiveContent`.
 */
export function extractCandidateLessonsFromTranscript(args: {
  readonly entries: readonly ChatEntryDto[];
  readonly existingMemories: readonly MemoryBlockDto[];
  readonly existingPendingTitles: readonly string[];
  readonly locale: ResolvedLocale;
  readonly limit?: number;
}): MemoryReviewCandidate[] {
  const limit = Math.max(1, Math.min(3, args.limit ?? 2));
  const seenNorms = new Set<string>();
  for (const m of args.existingMemories) {
    seenNorms.add(normalizeCompare(m.title));
    seenNorms.add(normalizeCompare(m.body));
  }
  for (const title of args.existingPendingTitles) {
    seenNorms.add(normalizeCompare(title));
  }

  const results: MemoryReviewCandidate[] = [];
  for (let i = args.entries.length - 1; i >= 0; i -= 1) {
    if (results.length >= limit) break;
    const entry = args.entries[i];
    if (entry?.kind !== "user") continue;

    const raw = entry.body.trim();
    if (raw.length < 6 || raw.length > 360) continue;
    if (detectSensitiveContent(raw).length > 0) continue;

    const isRuleLike =
      RULE_PREFIX_RE.test(raw) || CORRECTION_SIGNAL_RE.test(raw);
    if (!isRuleLike) continue;

    const normBody = normalizeCompare(raw);
    const title = summarizeTitle(raw, args.locale);
    const normTitle = normalizeCompare(title);

    const alreadyKnown = [...seenNorms].some(
      (seen) =>
        seen.length >= 6 &&
        (seen === normBody ||
          seen === normTitle ||
          seen.includes(normBody) ||
          normBody.includes(seen)),
    );
    if (alreadyKnown) continue;

    seenNorms.add(normBody);
    seenNorms.add(normTitle);

    const isHardRule = HARD_BOUNDARY_RE.test(raw);
    results.push({
      targetKind: isHardRule ? "soul_append" : "memory_block",
      title,
      rationale:
        args.locale === "zh"
          ? `后台记忆复盘从近期对话（第 #${entry.seq} 轮）自动提炼，待确认后写入。`
          : `Extracted by background memory review from recent chat turn (#${entry.seq}).`,
      proposedContent: raw,
    });
  }

  return results;
}
