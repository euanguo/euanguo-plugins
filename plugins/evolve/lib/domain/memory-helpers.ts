import type {
  EpisodicByTierDto,
  MemoryItemDto,
  MemoryRecordKind,
  MemorySynthesisMode,
  MemoryTier,
} from "../schemas/evolve.ts";

export interface UpstreamMemoryRecordLike {
  readonly id: string;
  readonly content: string;
  readonly type: string;
  readonly scene: string;
  readonly session: string;
  readonly priority: number;
  readonly status: "active" | "superseded" | "archived";
  readonly tier?: MemoryTier;
  readonly recordKind?: MemoryRecordKind;
  readonly topic?: string;
  readonly tags?: readonly string[];
  readonly synthesisMode?: MemorySynthesisMode;
  readonly tierUpdatedAt?: string;
  readonly cooldownUntil?: string;
  readonly fuzzyMemberCount?: number;
  readonly fuzzyTotalMemberCount?: number;
  readonly parentFuzzyIds?: readonly string[];
  readonly expandedMembers?: ReadonlyArray<
    UpstreamMemoryRecordLike & { readonly score: number }
  >;
  readonly exactValues?: readonly string[];
  readonly supersededBy?: string;
  readonly sourceMessageIds: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: number;
  readonly score?: number;
}

export interface MemoryStorePaginateLike {
  list(options?: {
    limit?: number;
    page?: number;
    type?: string;
    scene?: string;
    session?: string;
    status?: "active" | "superseded" | "archived" | "all" | "non_active";
    tier?: MemoryTier | "top" | "all";
    tiers?: readonly MemoryTier[];
    recordKind?: MemoryRecordKind | "all";
    topic?: string;
    tag?: string;
    withinFuzzyId?: string;
  }): {
    readonly pagination?: {
      readonly nextPage: number | null;
    };
    readonly results: readonly UpstreamMemoryRecordLike[];
  };
}

/** Map upstream MemoryRecord into a serializable MemoryItemDto preserving PR #6 tier/cluster metadata. */
export function mapMemoryRecordToDto(
  rec: UpstreamMemoryRecordLike,
  extras?: { readonly score?: number },
): MemoryItemDto {
  const score = extras?.score ?? rec.score;
  return {
    id: rec.id,
    content: rec.content,
    type: rec.type,
    scene: rec.scene,
    session: rec.session,
    priority: rec.priority,
    status: rec.status,
    ...(rec.tier ? { tier: rec.tier } : {}),
    ...(rec.recordKind ? { recordKind: rec.recordKind } : {}),
    ...(rec.topic ? { topic: rec.topic } : {}),
    ...(rec.tags?.length ? { tags: [...rec.tags] } : {}),
    ...(rec.synthesisMode ? { synthesisMode: rec.synthesisMode } : {}),
    ...(rec.tierUpdatedAt ? { tierUpdatedAt: rec.tierUpdatedAt } : {}),
    ...(rec.cooldownUntil ? { cooldownUntil: rec.cooldownUntil } : {}),
    ...(rec.fuzzyMemberCount !== undefined
      ? { fuzzyMemberCount: rec.fuzzyMemberCount }
      : {}),
    ...(rec.fuzzyTotalMemberCount !== undefined
      ? { fuzzyTotalMemberCount: rec.fuzzyTotalMemberCount }
      : {}),
    ...(rec.parentFuzzyIds?.length
      ? { parentFuzzyIds: [...rec.parentFuzzyIds] }
      : {}),
    ...(rec.exactValues?.length ? { exactValues: [...rec.exactValues] } : {}),
    ...(rec.supersededBy ? { supersededBy: rec.supersededBy } : {}),
    ...(rec.expandedMembers?.length
      ? {
          expandedMembers: rec.expandedMembers.map((member) => ({
            ...mapMemoryRecordToDto(member, { score: member.score }),
            score: member.score,
          })),
        }
      : {}),
    sourceMessageIds: [...rec.sourceMessageIds],
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    version: rec.version,
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * Exhaustively paginate MemoryStore.list while respecting upstream's 1 <= limit <= 100 contract
 * so repositories with >100 memories never truncate silently.
 */
export function paginatedMemoryList(
  store: MemoryStorePaginateLike,
  options: Omit<Parameters<MemoryStorePaginateLike["list"]>[0], "limit" | "page"> = {},
  maxPages = 200,
): UpstreamMemoryRecordLike[] {
  const items: UpstreamMemoryRecordLike[] = [];
  let page = 1;
  while (page <= maxPages) {
    const res = store.list({
      ...options,
      limit: 100,
      page,
    });
    items.push(...res.results);
    const nextPage = res.pagination?.nextPage ?? null;
    if (!nextPage || nextPage <= page || res.results.length === 0) {
      break;
    }
    page = nextPage;
  }
  return items;
}

/** Tally tier breakdown across active records (excluding deep fallback zeroes unless provided). */
export function summarizeEpisodicTiers(
  records: readonly UpstreamMemoryRecordLike[],
): EpisodicByTierDto {
  let hot = 0;
  let warm = 0;
  let fuzzy = 0;
  let deep = 0;
  let superseded = 0;
  let activeTotal = 0;

  for (const rec of records) {
    if (rec.status === "superseded") {
      superseded += 1;
      continue;
    }
    if (rec.status !== "active") continue;
    activeTotal += 1;
    const tier = rec.tier ?? (rec.recordKind === "fuzzy" ? "fuzzy" : "hot");
    if (tier === "hot") hot += 1;
    else if (tier === "warm") warm += 1;
    else if (tier === "fuzzy") fuzzy += 1;
    else if (tier === "deep") deep += 1;
  }

  return {
    total: activeTotal,
    hot,
    warm,
    fuzzy,
    deep,
    stale: 0,
    superseded,
    bloated: 0,
  };
}

const TIER_INJECTION_RANK: Record<MemoryTier, number> = {
  hot: 0,
  fuzzy: 1,
  warm: 2,
  deep: 3,
};

/**
 * Prioritize top-layer active memories for prompt injection:
 * excludes deep-folded atomic details, puts hot constraints & fuzzy cluster summaries first.
 */
export function selectTopInjectionMemories(
  records: readonly MemoryItemDto[],
  limit = 15,
): MemoryItemDto[] {
  return records
    .filter((rec) => rec.status === "active" && (rec.tier ?? "hot") !== "deep")
    .sort((a, b) => {
      const tierA = a.tier ?? (a.recordKind === "fuzzy" ? "fuzzy" : "hot");
      const tierB = b.tier ?? (b.recordKind === "fuzzy" ? "fuzzy" : "hot");
      const rankDiff = TIER_INJECTION_RANK[tierA] - TIER_INJECTION_RANK[tierB];
      if (rankDiff !== 0) return rankDiff;
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.updatedAt.localeCompare(a.updatedAt);
    })
    .slice(0, Math.max(1, limit));
}

/** Check whether a query looks like a fuzzy/consolidated memory ID that supports drill-down. */
export function resolveEffectiveMemoryTier(item: {
  readonly tier?: MemoryTier;
  readonly recordKind?: MemoryRecordKind;
}): MemoryTier {
  if (item.tier) return item.tier;
  return item.recordKind === "fuzzy" ? "fuzzy" : "hot";
}
