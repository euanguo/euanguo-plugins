import {
  formatModelShortName,
  formatSpawnPillLabel,
  normalizeSpawnTargetSpec,
  spawnTargetKey,
  type CatalogModelEntry,
  type CatalogProviderEntry,
  type CatalogReasoningOption,
  type CatalogServiceTierOption,
  type RecentSpawnTarget,
  type SpawnPreset,
  type SpawnTargetSpec,
} from "./target-spec.ts";

export interface SpawnMentionCandidate {
  kind: "preset" | "recent" | "default" | "catalog";
  spec: SpawnTargetSpec;
  title: string;
  subtitle: string;
  score: number;
  alias?: string;
}

export interface SearchCatalogModelHit {
  provider: CatalogProviderEntry;
  model: CatalogModelEntry;
  matchedReasoningLevel: string | null;
  matchedServiceTier: string | null;
  score: number;
  isPinned?: boolean;
  isRecent?: boolean;
}

export function getEffectiveReasoningOptions(
  model: CatalogModelEntry,
): CatalogReasoningOption[] {
  if (model.supportedReasoningEfforts.length > 0) {
    return model.supportedReasoningEfforts;
  }
  return [];
}

function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/[\s/]+/u)
    .filter((token) => token.length > 0);
}

function isSeparatorChar(ch: string): boolean {
  return /[/\-_:.\s[\](]/u.test(ch);
}

function isBoundaryAt(original: string, index: number): boolean {
  if (index === 0) return true;
  const prev = original[index - 1] ?? "";
  if (isSeparatorChar(prev)) return true;
  const cur = original[index] ?? "";
  return (
    prev >= "a" &&
    prev <= "z" &&
    cur >= "A" &&
    cur <= "Z"
  );
}

function hasOrderedSubsequence(queryLower: string, targetLower: string): boolean {
  let qi = 0;
  for (let ti = 0; ti < targetLower.length && qi < queryLower.length; ti += 1) {
    if (targetLower[ti] === queryLower[qi]) qi += 1;
  }
  return qi === queryLower.length;
}

/**
 * Optimal DP ordered-subsequence alignment score (zero hardcoded aliases).
 * Rewards word-start/camel boundaries, consecutive matches, and tight spans;
 * rejects alignments without any boundary anchor.
 */
function scoreOptimalSubsequence(
  query: string,
  targetOriginal: string,
  minBoundaryHits = 1,
): { score: number; boundaryHits: number } | null {
  const q = query.toLowerCase();
  const t = targetOriginal.toLowerCase();
  const m = q.length;
  const n = t.length;

  if (m === 0 || n === 0 || m > n) return null;
  if (m === 1) {
    for (let j = 0; j < n; j += 1) {
      if (t[j] === q[0] && isBoundaryAt(targetOriginal, j)) {
        return {
          score: j === 0 ? 180 : 145,
          boundaryHits: 1,
        };
      }
    }
    return null;
  }

  if (!hasOrderedSubsequence(q, t)) return null;

  const charBonus = new Int16Array(n);
  for (let j = 0; j < n; j += 1) {
    if (j === 0 || isSeparatorChar(targetOriginal[j - 1] ?? "")) {
      charBonus[j] = 22;
    } else if (isBoundaryAt(targetOriginal, j)) {
      charBonus[j] = 18;
    }
  }

  const NEG_INF = -1_000_000;
  let prevScore = new Int32Array(n).fill(NEG_INF);
  let prevBounds = new Int16Array(n).fill(0);
  let prevFirstIdx = new Int16Array(n).fill(-1);

  for (let j = 0; j < n; j += 1) {
    if (t[j] === q[0]) {
      const b = charBonus[j]! > 0 ? 1 : 0;
      prevScore[j] = 8 + charBonus[j]! + (j === 0 ? 12 : 0);
      prevBounds[j] = b;
      prevFirstIdx[j] = j;
    }
  }

  for (let i = 1; i < m; i += 1) {
    const currScore = new Int32Array(n).fill(NEG_INF);
    const currBounds = new Int16Array(n).fill(0);
    const currFirstIdx = new Int16Array(n).fill(-1);

    let bestGapScore = NEG_INF;
    let bestGapBounds = 0;
    let bestGapFirstIdx = -1;

    for (let j = 0; j < n; j += 1) {
      if (j > 0) {
        if (bestGapScore > NEG_INF) {
          bestGapScore -= 1;
        }
        const prevAtPrevJ = prevScore[j - 1]!;
        if (prevAtPrevJ > bestGapScore) {
          bestGapScore = prevAtPrevJ;
          bestGapBounds = prevBounds[j - 1]!;
          bestGapFirstIdx = prevFirstIdx[j - 1]!;
        }
      }

      if (t[j] !== q[i]) continue;

      let chosenScore = NEG_INF;
      let chosenBounds = 0;
      let chosenFirst = -1;

      if (j > 0 && prevScore[j - 1]! > NEG_INF) {
        const s = prevScore[j - 1]! + 18 + charBonus[j]!;
        const b = prevBounds[j - 1]! + (charBonus[j]! > 0 ? 1 : 0);
        chosenScore = s;
        chosenBounds = b;
        chosenFirst = prevFirstIdx[j - 1]!;
      }

      if (bestGapScore > NEG_INF) {
        const s = bestGapScore + 4 + charBonus[j]!;
        const b = bestGapBounds + (charBonus[j]! > 0 ? 1 : 0);
        if (
          s > chosenScore ||
          (s === chosenScore && b > chosenBounds)
        ) {
          chosenScore = s;
          chosenBounds = b;
          chosenFirst = bestGapFirstIdx;
        }
      }

      currScore[j] = chosenScore;
      currBounds[j] = chosenBounds;
      currFirstIdx[j] = chosenFirst;
    }

    prevScore = currScore;
    prevBounds = currBounds;
    prevFirstIdx = currFirstIdx;
  }

  let bestFinal = NEG_INF;
  let bestBounds = 0;
  for (let j = 0; j < n; j += 1) {
    const s = prevScore[j]!;
    if (s <= NEG_INF) continue;
    const b = prevBounds[j]!;
    if (b < minBoundaryHits) continue;
    const span = prevFirstIdx[j]! >= 0 ? j - prevFirstIdx[j]! : n;
    const tightnessBonus = Math.max(0, 16 - Math.floor(span / 3));
    const total = s + tightnessBonus;
    if (total > bestFinal || (total === bestFinal && b > bestBounds)) {
      bestFinal = total;
      bestBounds = b;
    }
  }

  if (bestFinal <= 0) return null;
  return { score: bestFinal, boundaryHits: bestBounds };
}

/**
 * Pure dynamic single-field scorer: exact -> prefix -> word segment -> substring -> DP subsequence.
 */
function scoreDynamicField(
  token: string,
  fieldOriginal: string,
  allowSubsequence = true,
): number {
  if (!fieldOriginal) return 0;
  const q = token.toLowerCase();
  const target = fieldOriginal.toLowerCase();

  if (target === q) return 240;
  if (target.startsWith(q)) return 200;

  const segments = target.split(/[/\-_:.\s[\]()]+/u).filter(Boolean);
  for (const seg of segments) {
    if (seg === q) return 190;
    if (seg.startsWith(q)) return 165;
  }

  if (q.length >= 2 && target.includes(q)) {
    return 125;
  }

  if (allowSubsequence && q.length >= 2) {
    const sub = scoreOptimalSubsequence(q, fieldOriginal, 1);
    if (sub) {
      return Math.min(120, Math.max(25, sub.score));
    }
  }

  return 0;
}

function dedupeCandidates(
  candidates: readonly SpawnMentionCandidate[],
  limit: number,
): SpawnMentionCandidate[] {
  const bestByKey = new Map<string, SpawnMentionCandidate>();
  for (const item of candidates) {
    const key = spawnTargetKey(item.spec);
    const existing = bestByKey.get(key);
    if (!existing || item.score > existing.score) {
      bestByKey.set(key, item);
    }
  }
  return [...bestByKey.values()]
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, limit);
}

export function buildEmptyQueryCandidates(input: {
  providers: readonly CatalogProviderEntry[];
  presets: readonly SpawnPreset[];
  recents: readonly RecentSpawnTarget[];
  limit?: number;
}): SpawnMentionCandidate[] {
  const limit = input.limit ?? 10;
  const results: SpawnMentionCandidate[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: SpawnMentionCandidate) => {
    const key = spawnTargetKey(item.spec);
    if (seen.has(key) || results.length >= limit) return;
    seen.add(key);
    results.push(item);
  };

  for (const preset of input.presets.slice(0, 5)) {
    const normalized = normalizeSpawnTargetSpec(preset.spec);
    const aliasTag = preset.alias ? `[置顶:${preset.alias}] ` : "[置顶] ";
    pushUnique({
      kind: "preset",
      spec: normalized,
      alias: preset.alias,
      title: formatSpawnPillLabel(normalized),
      subtitle: `${aliasTag}${preset.label ?? normalized.model}`,
      score: 1000,
    });
  }

  for (const recent of input.recents.slice(0, 4)) {
    const normalized = normalizeSpawnTargetSpec(recent.spec);
    pushUnique({
      kind: "recent",
      spec: normalized,
      title: formatSpawnPillLabel(normalized),
      subtitle: `[最近] ${normalized.providerName ?? normalized.providerId} · ${normalized.model}`,
      score: 700,
    });
  }

  const availableProviders = input.providers.filter((p) => p.available);
  for (const provider of availableProviders) {
    const defaultModel =
      provider.models.find((m) => m.isDefault) ?? provider.models[0];
    if (!defaultModel) continue;
    const reasoning =
      defaultModel.defaultReasoningEffort ??
      defaultModel.supportedReasoningEfforts[0]?.id ??
      null;
    const spec = normalizeSpawnTargetSpec({
      providerId: provider.id,
      providerName: provider.displayName,
      model: defaultModel.model,
      modelDisplayName: defaultModel.displayName,
      reasoningLevel: reasoning,
    });
    pushUnique({
      kind: "default",
      spec,
      title: formatSpawnPillLabel(spec),
      subtitle: `[默认] ${provider.displayName} · ${defaultModel.displayName}`,
      score: 500,
    });
  }

  return results;
}

function scoreSpecWithTokens(
  spec: SpawnTargetSpec,
  tokens: readonly string[],
  baseScore: number,
  extra?: { alias?: string; label?: string },
): number | null {
  const composite = [
    extra?.alias ?? "",
    extra?.label ?? "",
    spec.providerId,
    spec.providerName ?? "",
    formatModelShortName(spec.model),
    spec.modelDisplayName ?? "",
    spec.reasoningLevel ?? "",
    spec.serviceTier ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  let totalScore = baseScore;
  for (const token of tokens) {
    let best = Math.max(
      extra?.alias ? scoreDynamicField(token, extra.alias) * 1.8 : 0,
      extra?.label ? scoreDynamicField(token, extra.label) : 0,
      scoreDynamicField(token, spec.providerId),
      spec.providerName ? scoreDynamicField(token, spec.providerName) : 0,
      scoreDynamicField(token, spec.model),
      scoreDynamicField(token, formatModelShortName(spec.model)),
      spec.modelDisplayName
        ? scoreDynamicField(token, spec.modelDisplayName)
        : 0,
      spec.reasoningLevel
        ? scoreDynamicField(token, spec.reasoningLevel)
        : 0,
      spec.serviceTier ? scoreDynamicField(token, spec.serviceTier) : 0,
    );

    if (best <= 0 && token.length >= 3) {
      const sub = scoreOptimalSubsequence(token, composite, 2);
      if (sub) best = Math.min(115, sub.score);
    }

    if (best <= 0) return null;
    totalScore += best;
  }
  return totalScore;
}

interface ModelTokenEvaluation {
  score: number;
  matchedEffort: CatalogReasoningOption | null;
  matchedTier: string | null;
}

/**
 * Evaluates all query tokens dynamically against a (provider, model) pair and
 * its supported reasoning efforts & service tiers—with zero hardcoded aliases.
 */
function evaluateProviderModelTokens(
  provider: CatalogProviderEntry,
  model: CatalogModelEntry,
  tokens: readonly string[],
): ModelTokenEvaluation | null {
  const efforts = getEffectiveReasoningOptions(model);
  const tiers = model.supportedServiceTiers;
  const shortModel = formatModelShortName(model.model);
  const baseComposite = `${provider.id} ${shortModel}`;
  const baseCompositeAlt = `${provider.displayName} ${model.displayName}`;
  const baseCompositeRaw = `${provider.id} ${model.model}`;

  let totalScore = provider.available ? 140 : 25;
  if (model.isDefault) totalScore += 16;

  let matchedEffort: CatalogReasoningOption | null = null;
  let matchedTier: string | null = null;

  for (const token of tokens) {
    const providerScore = Math.max(
      scoreDynamicField(token, provider.id),
      scoreDynamicField(token, provider.displayName),
    );
    const modelScore = Math.max(
      scoreDynamicField(token, model.model),
      scoreDynamicField(token, shortModel),
      scoreDynamicField(token, model.displayName),
    );

    let bestEffort: { option: CatalogReasoningOption; score: number } | null =
      null;
    for (const effort of efforts) {
      const s = Math.max(
        scoreDynamicField(token, effort.id),
        effort.label ? scoreDynamicField(token, effort.label) : 0,
      );
      if (s > 0 && (!bestEffort || s > bestEffort.score)) {
        bestEffort = { option: effort, score: s };
      }
    }

    let bestTier: { id: string; score: number } | null = null;
    for (const tier of tiers) {
      const s = Math.max(
        scoreDynamicField(token, tier.id),
        tier.label ? scoreDynamicField(token, tier.label) : 0,
      );
      if (s > 0 && (!bestTier || s > bestTier.score)) {
        bestTier = { id: tier.id, score: s };
      }
    }

    const baseBest = Math.max(providerScore, modelScore);
    const effortScore = bestEffort?.score ?? 0;
    const tierScore = bestTier?.score ?? 0;

    // 1. Direct token hit on provider / model / effort / tier
    if (baseBest > 0 || effortScore > 0 || tierScore > 0) {
      // Prefer assigning single-token ambiguity to effort when multi-token and effort wins/ties cleanly.
      if (
        tokens.length >= 2 &&
        bestEffort &&
        effortScore >= baseBest &&
        effortScore >= tierScore
      ) {
        if (matchedEffort && matchedEffort.id !== bestEffort.option.id) {
          return null;
        }
        matchedEffort = bestEffort.option;
        totalScore += effortScore + 20;
      } else if (
        tokens.length >= 2 &&
        bestTier &&
        tierScore > baseBest &&
        tierScore > effortScore
      ) {
        matchedTier = bestTier.id;
        totalScore += tierScore + 15;
      } else if (baseBest > 0) {
        totalScore += baseBest;
      } else if (bestEffort) {
        if (matchedEffort && matchedEffort.id !== bestEffort.option.id) {
          return null;
        }
        matchedEffort = bestEffort.option;
        totalScore += effortScore + 20;
      } else if (bestTier) {
        matchedTier = bestTier.id;
        totalScore += tierScore + 15;
      }
      continue;
    }

    // 2. Dynamic cross-boundary composite subsequence (e.g. `agyhy`, `cxsolxh`, `agyneonh`)
    if (token.length < 3) return null;

    const baseSub = Math.max(
      scoreOptimalSubsequence(token, baseComposite, 2)?.score ?? 0,
      scoreOptimalSubsequence(token, baseCompositeAlt, 2)?.score ?? 0,
      scoreOptimalSubsequence(token, baseCompositeRaw, 2)?.score ?? 0,
    );

    let bestFullScore = 0;
    let bestFullEffort: CatalogReasoningOption | null = null;
    let bestFullTier: string | null = null;

    const effortCandidates: Array<CatalogReasoningOption | null> =
      efforts.length > 0 ? efforts : [null];
    const tierCandidates: Array<string | null> =
      tiers.length > 0 ? [null, ...tiers.map((t) => t.id).filter((id) => id !== "default")] : [null];

    for (const effort of effortCandidates) {
      for (const tier of tierCandidates) {
        if (!effort && !tier) continue;
        const suffix = [effort?.id ?? "", tier ?? ""].filter(Boolean).join(" ");
        const minBounds = effort && tier ? 3 : 2;
        const subScore = Math.max(
          scoreOptimalSubsequence(token, `${baseComposite} ${suffix}`, minBounds)?.score ?? 0,
          scoreOptimalSubsequence(token, `${baseCompositeAlt} ${suffix}`, minBounds)?.score ?? 0,
        );
        if (subScore > bestFullScore) {
          bestFullScore = subScore;
          bestFullEffort = effort;
          bestFullTier = tier;
        }
      }
    }

    // Only adopt effort/tier from composite alignment if the base composite alone
    // didn't already match, OR adding effort/tier materially improved the alignment.
    if (baseSub > 0 && bestFullScore <= baseSub + 18) {
      totalScore += baseSub;
      continue;
    }

    if (bestFullScore > 0) {
      if (bestFullEffort) {
        if (matchedEffort && matchedEffort.id !== bestFullEffort.id) {
          return null;
        }
        matchedEffort = bestFullEffort;
      }
      if (bestFullTier) {
        matchedTier = bestFullTier;
      }
      totalScore += bestFullScore;
      continue;
    }

    return null;
  }

  return {
    score: totalScore,
    matchedEffort,
    matchedTier,
  };
}

export interface HistoryIndex {
  presetKeys: Set<string>;
  presetModelPrefs: Map<
    string,
    {
      rank: number;
      reasoningLevel: string | null;
      serviceTier: string | null;
    }
  >;
  presetProviderRank: Map<string, number>;
  recentKeys: Set<string>;
  recentKeyScores: Map<string, number>;
  recentModelPrefs: Map<
    string,
    {
      score: number;
      rank: number;
      reasoningLevel: string | null;
      serviceTier: string | null;
    }
  >;
  recentProviderStats: Map<string, { score: number; rank: number }>;
}

function modelHistoryKey(providerId: string, model: string): string {
  return `${providerId}\0${model}`;
}

export function computeRecentHistoryBoost(
  recencyIndex: number,
  count: number,
): number {
  const safeIdx = Math.max(0, recencyIndex);
  const safeCount = Math.max(1, Number.isFinite(count) ? count : 1);
  // Bounded recency decay (0..31 slots) combined with sublinear log frequency bonus.
  const recencyBonus = Math.max(0, 64 - safeIdx * 2);
  const frequencyBonus = Math.min(
    60,
    Math.round(Math.log2(safeCount + 1) * 18),
  );
  return recencyBonus + frequencyBonus;
}

export function buildHistoryIndex(
  presets: readonly SpawnPreset[],
  recents: readonly RecentSpawnTarget[],
): HistoryIndex {
  const presetKeys = new Set<string>();
  const presetModelPrefs: HistoryIndex["presetModelPrefs"] = new Map();
  const presetProviderRank = new Map<string, number>();

  for (let i = 0; i < presets.length; i += 1) {
    const preset = presets[i]!;
    const spec = normalizeSpawnTargetSpec(preset.spec);
    presetKeys.add(spawnTargetKey(spec));
    const mKey = modelHistoryKey(spec.providerId, spec.model);
    if (!presetModelPrefs.has(mKey)) {
      presetModelPrefs.set(mKey, {
        rank: i,
        reasoningLevel: spec.reasoningLevel ?? null,
        serviceTier: spec.serviceTier ?? null,
      });
    }
    if (!presetProviderRank.has(spec.providerId)) {
      presetProviderRank.set(spec.providerId, i);
    }
  }

  const recentKeys = new Set<string>();
  const recentKeyScores = new Map<string, number>();
  const recentModelPrefs: HistoryIndex["recentModelPrefs"] = new Map();
  const recentProviderStats = new Map<string, { score: number; rank: number }>();

  for (let i = 0; i < recents.length; i += 1) {
    const recent = recents[i]!;
    const spec = normalizeSpawnTargetSpec(recent.spec);
    const key = spawnTargetKey(spec);
    const boost = computeRecentHistoryBoost(i, recent.count);

    recentKeys.add(key);
    const prevKeyScore = recentKeyScores.get(key) ?? 0;
    if (boost > prevKeyScore) {
      recentKeyScores.set(key, boost);
    }

    const mKey = modelHistoryKey(spec.providerId, spec.model);
    const prevModel = recentModelPrefs.get(mKey);
    if (!prevModel) {
      recentModelPrefs.set(mKey, {
        score: boost,
        rank: i,
        reasoningLevel: spec.reasoningLevel ?? null,
        serviceTier: spec.serviceTier ?? null,
      });
    } else if (boost > prevModel.score) {
      // Preserve most recent effort/tier while keeping peak frequency+recency score for sorting.
      prevModel.score = boost;
    }

    const prevProv = recentProviderStats.get(spec.providerId);
    if (!prevProv) {
      recentProviderStats.set(spec.providerId, { score: boost, rank: i });
    } else if (boost > prevProv.score) {
      prevProv.score = boost;
    }
  }

  return {
    presetKeys,
    presetModelPrefs,
    presetProviderRank,
    recentKeys,
    recentKeyScores,
    recentModelPrefs,
    recentProviderStats,
  };
}

function sortByHistoryPriority<T>(
  items: readonly T[],
  getStats: (item: T) => {
    presetRank: number | undefined;
    recentStat: { score: number; rank: number } | undefined;
  },
): T[] {
  return items
    .map((item, originalIndex) => {
      const { presetRank, recentStat } = getStats(item);
      return {
        item,
        originalIndex,
        hasPreset: presetRank !== undefined,
        presetRank: presetRank ?? Number.MAX_SAFE_INTEGER,
        recentScore: recentStat?.score ?? 0,
        recentRank: recentStat?.rank ?? Number.MAX_SAFE_INTEGER,
      };
    })
    .sort((a, b) => {
      if (a.hasPreset !== b.hasPreset) return a.hasPreset ? -1 : 1;
      if (a.hasPreset && b.hasPreset && a.presetRank !== b.presetRank) {
        return a.presetRank - b.presetRank;
      }
      if (a.recentScore !== b.recentScore) return b.recentScore - a.recentScore;
      if (a.recentRank !== b.recentRank) return a.recentRank - b.recentRank;
      return a.originalIndex - b.originalIndex;
    })
    .map((entry) => entry.item);
}

/**
 * Float pinned presets first, then recency+frequency ranked providers, preserving catalog order for ties.
 */
export function rankProvidersByHistory(
  providers: readonly CatalogProviderEntry[],
  presets: readonly SpawnPreset[],
  recents: readonly RecentSpawnTarget[],
): CatalogProviderEntry[] {
  if (presets.length === 0 && recents.length === 0) {
    return [...providers];
  }
  const history = buildHistoryIndex(presets, recents);
  return sortByHistoryPriority(providers, (provider) => ({
    presetRank: history.presetProviderRank.get(provider.id),
    recentStat: history.recentProviderStats.get(provider.id),
  }));
}

/**
 * Float pinned presets first, then recency+frequency ranked models under a provider.
 */
export function rankModelsByHistory(
  providerId: string,
  models: readonly CatalogModelEntry[],
  presets: readonly SpawnPreset[],
  recents: readonly RecentSpawnTarget[],
): CatalogModelEntry[] {
  if (presets.length === 0 && recents.length === 0) {
    return [...models];
  }
  const history = buildHistoryIndex(presets, recents);
  return sortByHistoryPriority(models, (model) => {
    const mKey = modelHistoryKey(providerId, model.model);
    const presetRank = history.presetModelPrefs.get(mKey)?.rank;
    const recentPref = history.recentModelPrefs.get(mKey);
    return {
      presetRank,
      recentStat: recentPref
        ? { score: recentPref.score, rank: recentPref.rank }
        : undefined,
    };
  });
}

export function getEffectiveServiceTiers(
  provider: CatalogProviderEntry | undefined,
  model: CatalogModelEntry | undefined,
): CatalogServiceTierOption[] {
  if (!model) return [];
  if (model.supportedServiceTiers.length > 0) {
    return [...model.supportedServiceTiers];
  }
  return provider?.supportsServiceTier
    ? [...provider.fallbackServiceTiers]
    : [];
}

export function pickPreferredEffort(
  provider: CatalogProviderEntry | undefined,
  model: CatalogModelEntry | undefined,
  recents: readonly { spec: SpawnTargetSpec }[],
): string | null {
  if (!provider || !model) return null;
  const options = getEffectiveReasoningOptions(model);
  if (options.length === 0) return null;
  const recentMatch = recents.find(
    (item) =>
      item.spec.providerId === provider.id &&
      item.spec.model === model.model &&
      item.spec.reasoningLevel &&
      options.some((opt) => opt.id === item.spec.reasoningLevel),
  );
  if (recentMatch?.spec.reasoningLevel) {
    return recentMatch.spec.reasoningLevel;
  }
  if (
    model.defaultReasoningEffort &&
    options.some((opt) => opt.id === model.defaultReasoningEffort)
  ) {
    return model.defaultReasoningEffort;
  }
  return options[0]?.id ?? null;
}

export function pickPreferredServiceTier(
  provider: CatalogProviderEntry | undefined,
  model: CatalogModelEntry | undefined,
  recents: readonly { spec: SpawnTargetSpec }[],
): string | null {
  if (!provider || !model) return null;
  const tiers = getEffectiveServiceTiers(provider, model);
  if (tiers.length === 0) return null;
  const recentMatch = recents.find(
    (item) =>
      item.spec.providerId === provider.id &&
      item.spec.model === model.model &&
      item.spec.serviceTier &&
      item.spec.serviceTier !== "default" &&
      tiers.some((tier) => tier.id === item.spec.serviceTier),
  );
  return recentMatch?.spec.serviceTier ?? null;
}

export function searchSpawnTargets(input: {
  providers: readonly CatalogProviderEntry[];
  presets: readonly SpawnPreset[];
  recents: readonly RecentSpawnTarget[];
  query: string;
  limit?: number;
}): SpawnMentionCandidate[] {
  const limit = input.limit ?? 12;
  const trimmed = input.query.trim();
  if (!trimmed) {
    return buildEmptyQueryCandidates(input);
  }

  const tokens = tokenizeQuery(trimmed);
  const candidates: SpawnMentionCandidate[] = [];
  const history = buildHistoryIndex(input.presets, input.recents);

  // 1. Score pinned presets (including custom alias & label).
  for (const preset of input.presets) {
    const spec = normalizeSpawnTargetSpec(preset.spec);
    const totalScore = scoreSpecWithTokens(spec, tokens, 500, {
      alias: preset.alias,
      label: preset.label,
    });
    if (totalScore !== null) {
      candidates.push({
        kind: "preset",
        spec,
        alias: preset.alias,
        title: formatSpawnPillLabel(spec),
        subtitle: `${preset.alias ? `[置顶:${preset.alias}] ` : "[置顶] "}${preset.label ?? spec.model}`,
        score: totalScore,
      });
    }
  }

  // 2. Score recent items using combined recency + frequency boost.
  for (let idx = 0; idx < input.recents.length; idx += 1) {
    const recent = input.recents[idx]!;
    const spec = normalizeSpawnTargetSpec(recent.spec);
    const recentBoost = computeRecentHistoryBoost(idx, recent.count);
    const totalScore = scoreSpecWithTokens(spec, tokens, 240 + recentBoost);
    if (totalScore !== null) {
      candidates.push({
        kind: "recent",
        spec,
        title: formatSpawnPillLabel(spec),
        subtitle: `[最近] ${spec.providerName ?? spec.providerId} · ${spec.model}`,
        score: totalScore,
      });
    }
  }

  // 3. Score live catalog dynamically across provider x model x effort/tier.
  const matchedModels: Array<{
    provider: CatalogProviderEntry;
    model: CatalogModelEntry;
    evalResult: ModelTokenEvaluation;
    sortScore: number;
  }> = [];

  for (const provider of input.providers) {
    for (const model of provider.models) {
      const evalResult = evaluateProviderModelTokens(provider, model, tokens);
      if (!evalResult) continue;
      const mKey = modelHistoryKey(provider.id, model.model);
      const historyNudge =
        (history.presetModelPrefs.has(mKey) ? 60 : 0) +
        Math.round((history.recentModelPrefs.get(mKey)?.score ?? 0) * 0.55);
      matchedModels.push({
        provider,
        model,
        evalResult,
        sortScore: evalResult.score + historyNudge,
      });
    }
  }

  matchedModels.sort((a, b) => b.sortScore - a.sortScore);
  const expandAlternativeEfforts = matchedModels.length <= 4;

  for (const hit of matchedModels.slice(0, 24)) {
    const allEfforts = getEffectiveReasoningOptions(hit.model);
    let effortsToEmit: Array<string | null>;

    if (hit.evalResult.matchedEffort) {
      effortsToEmit = [hit.evalResult.matchedEffort.id];
    } else if (allEfforts.length === 0) {
      effortsToEmit = [null];
    } else if (expandAlternativeEfforts) {
      const preferred = hit.model.defaultReasoningEffort;
      const ordered = [
        ...(preferred ? [preferred] : []),
        ...allEfforts.map((e) => e.id).filter((id) => id !== preferred),
      ];
      effortsToEmit = ordered.slice(0, 4);
    } else {
      effortsToEmit = [
        hit.model.defaultReasoningEffort ?? allEfforts[0]?.id ?? null,
      ];
    }

    const tierToEmit = hit.evalResult.matchedTier;

    for (const effort of effortsToEmit) {
      const spec = normalizeSpawnTargetSpec({
        providerId: hit.provider.id,
        providerName: hit.provider.displayName,
        model: hit.model.model,
        modelDisplayName: hit.model.displayName,
        reasoningLevel: effort,
        serviceTier: tierToEmit,
      });
      const key = spawnTargetKey(spec);
      const mKey = modelHistoryKey(spec.providerId, spec.model);
      let score = hit.evalResult.score;
      if (effort && effort === hit.model.defaultReasoningEffort) score += 8;
      const recentKeyBoost = history.recentKeyScores.get(key) ?? 0;
      const recentModelBoost =
        recentKeyBoost > 0
          ? recentKeyBoost
          : Math.round((history.recentModelPrefs.get(mKey)?.score ?? 0) * 0.55);
      if (recentModelBoost > 0) score += Math.min(75, recentModelBoost);
      if (history.presetKeys.has(key)) score += 90;
      else if (history.presetModelPrefs.has(mKey)) score += 55;

      candidates.push({
        kind: "catalog",
        spec,
        title: formatSpawnPillLabel(spec),
        subtitle: [
          hit.provider.displayName,
          hit.model.displayName !== hit.model.model
            ? hit.model.displayName
            : null,
          hit.model.model,
          tierToEmit ? `tier:${tierToEmit}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
        score,
      });
    }
  }

  return dedupeCandidates(candidates, limit);
}

export interface SearchCatalogModelsOptions {
  limit?: number;
  presets?: readonly SpawnPreset[];
  recents?: readonly RecentSpawnTarget[];
}

/**
 * Cross-provider search helper for the interactive popup picker.
 * Uses the exact same dynamic matcher and history boosting so `!` and popup search agree.
 */
export function searchCatalogModels(
  providers: readonly CatalogProviderEntry[],
  query: string,
  limitOrOptions: number | SearchCatalogModelsOptions = 60,
): SearchCatalogModelHit[] {
  const options =
    typeof limitOrOptions === "number"
      ? { limit: limitOrOptions }
      : limitOrOptions;
  const limit = options.limit ?? 60;
  const presets = options.presets ?? [];
  const recents = options.recents ?? [];

  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return [];

  const history = buildHistoryIndex(presets, recents);
  const hits: SearchCatalogModelHit[] = [];

  for (const provider of providers) {
    for (const model of provider.models) {
      const evalResult = evaluateProviderModelTokens(provider, model, tokens);
      if (!evalResult) continue;
      const mKey = modelHistoryKey(provider.id, model.model);
      const isPinned = history.presetModelPrefs.has(mKey);
      const recentPref = history.recentModelPrefs.get(mKey);
      const isRecent = recentPref !== undefined;
      const historyBoost =
        (isPinned ? 140 : 0) + (recentPref ? recentPref.score : 0);

      hits.push({
        provider,
        model,
        matchedReasoningLevel: evalResult.matchedEffort?.id ?? null,
        matchedServiceTier: evalResult.matchedTier,
        score: evalResult.score + historyBoost,
        isPinned,
        isRecent,
      });
    }
  }

  return hits
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.provider.displayName.localeCompare(b.provider.displayName) ||
        a.model.displayName.localeCompare(b.model.displayName),
    )
    .slice(0, limit);
}
