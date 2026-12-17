import type {
  ModelCandidate,
  ModelHealthRecord,
  ModelStage,
  PermissionMode,
  ProjectConfig,
  ProviderCatalogEntry,
  StageModelCascades,
  StageSkillsConfig,
} from "../lib/schemas.ts";

import { inferVendorFamily } from "../lib/vendor-family.ts";

export { inferVendorFamily };

export function makeModelHealthKey(
  hostId: string,
  providerId: string,
  model: string,
): string {
  return `${hostId}::${providerId}::${model}`;
}

export function makeModelSignature(providerId: string, model: string): string {
  return `${providerId}::${model}`;
}

export function resolveEffectiveStageSkills(
  globalSkills: StageSkillsConfig,
  project: Pick<ProjectConfig, "stageSkillsOverrides"> | null | undefined,
): StageSkillsConfig {
  if (!project?.stageSkillsOverrides) return globalSkills;
  const pick = (stage: ModelStage): string[] => {
    const override = project.stageSkillsOverrides?.[stage];
    // Explicit override (including []) takes precedence; undefined inherits global.
    return override !== undefined ? override : globalSkills[stage];
  };
  return {
    plan: pick("plan"),
    spec_review: pick("spec_review"),
    preflight: pick("preflight"),
    worker: pick("worker"),
    worker_strong: pick("worker_strong"),
    diff_review: pick("diff_review"),
    simplify: pick("simplify"),
    remediation: pick("remediation"),
  };
}

export function resolveEffectiveCascades(
  globalCascades: StageModelCascades,
  project: Pick<ProjectConfig, "cascadeOverrides"> | null | undefined,
): StageModelCascades {
  if (!project) return globalCascades;
  const pick = (stage: ModelStage): ModelCandidate[] => {
    const override = project.cascadeOverrides[stage];
    // Explicit override (including empty array []) takes precedence over global; undefined inherits.
    return override !== undefined ? override : globalCascades[stage];
  };
  return {
    plan: pick("plan"),
    spec_review: pick("spec_review"),
    preflight: pick("preflight"),
    worker: pick("worker"),
    worker_strong: pick("worker_strong"),
    diff_review: pick("diff_review"),
    simplify: pick("simplify"),
    remediation: pick("remediation"),
  };
}

export function reorderCandidates(
  candidates: readonly ModelCandidate[],
  orderedIds: readonly string[],
): ModelCandidate[] {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const result: ModelCandidate[] = [];
  const seen = new Set<string>();
  for (const id of orderedIds) {
    const found = byId.get(id);
    if (found && !seen.has(id)) {
      result.push(found);
      seen.add(id);
    }
  }
  for (const item of candidates) {
    if (!seen.has(item.id)) {
      result.push(item);
      seen.add(item.id);
    }
  }
  return result;
}

export function moveCandidate(
  candidates: readonly ModelCandidate[],
  candidateId: string,
  direction: "up" | "down" | "top",
): ModelCandidate[] {
  const list = [...candidates];
  const idx = list.findIndex((c) => c.id === candidateId);
  if (idx < 0) return list;
  if (direction === "top") {
    const [picked] = list.splice(idx, 1);
    if (picked) list.unshift(picked);
    return list;
  }
  const target = direction === "up" ? idx - 1 : idx + 1;
  if (target < 0 || target >= list.length) return list;
  const current = list[idx];
  const swap = list[target];
  if (current && swap) {
    list[idx] = swap;
    list[target] = current;
  }
  return list;
}

export function resolveEffectivePermissionMode(
  requested: PermissionMode | undefined,
  provider: Pick<ProviderCatalogEntry, "permissionModes"> | null | undefined,
): PermissionMode | undefined {
  const supported = provider?.permissionModes ?? [];
  if (supported.length === 0) return requested;
  if (requested && supported.includes(requested)) return requested;
  // Negotiate safely against real host provider capabilities (e.g. pi only supports "full").
  for (const preferred of ["auto", "accept-edits", "full"] as const) {
    if (supported.includes(preferred)) return preferred;
  }
  return supported[0];
}

export function isCandidateInCooldown(params: {
  readonly candidate: ModelCandidate;
  readonly hostId: string;
  readonly healthRecords: readonly ModelHealthRecord[];
  readonly now: number;
}): { readonly inCooldown: boolean; readonly cooldownUntil: number | null; readonly reason: string | null } {
  const { candidate, hostId, healthRecords, now } = params;
  const directKey = makeModelHealthKey(hostId, candidate.providerId, candidate.model);

  for (const record of healthRecords) {
    if (!record.cooldownUntil || record.cooldownUntil <= now) continue;
    if (record.key === directKey) {
      return {
        inCooldown: true,
        cooldownUntil: record.cooldownUntil,
        reason: record.lastError ?? "Model is in cooldown",
      };
    }
    // Shared quota pool circuit breaker: cool down sibling candidates on the same quota pool.
    if (
      candidate.quotaPoolKey &&
      record.hostId === hostId &&
      record.quotaPoolKey &&
      record.quotaPoolKey === candidate.quotaPoolKey
    ) {
      return {
        inCooldown: true,
        cooldownUntil: record.cooldownUntil,
        reason: `Shared quota pool "${candidate.quotaPoolKey}" is in cooldown (${record.lastError ?? "rate limited"})`,
      };
    }
  }
  return { inCooldown: false, cooldownUntil: null, reason: null };
}

export interface SelectedCandidateResult {
  readonly candidate: ModelCandidate | null;
  readonly resolvedPermissionMode: PermissionMode | undefined;
  readonly sourceStage: ModelStage;
  readonly heterogeneousCollisionAvoided: boolean;
  readonly heterogeneousFallback: boolean;
  readonly skippedReasons: Array<{ readonly candidateId: string; readonly reason: string }>;
}

const REVIEW_STAGES: ReadonlySet<ModelStage> = new Set(["diff_review", "spec_review"]);

/**
 * Selects the highest-priority healthy model candidate for a given stage.
 *
 * Guarantees:
 * - Strictly obeys dynamic cascade ordering.
 * - Skips disabled, excluded, unavailable-provider, and cooled-down (direct or shared quota pool) models.
 * - For review stages with heterogeneousReview=true, avoids picking the exact (providerId, model)
 *   used by the last active worker whenever an alternative healthy candidate exists.
 * - Negotiates permissionMode against the live host provider catalog.
 */
/**
 * Returns the ordered candidate pool chain for a given ModelStage.
 * - `worker_strong` always chains `worker_strong -> remediation -> worker` so runtime
 *   exhaustion, cooldowns, or catalog unavailability on `worker_strong` transparently fall
 *   back to `remediation` and then `worker` (P1-2).
 * - Other stages use their configured pool, falling back to `worker` only when their own
 *   cascade has no entries at all.
 */
export function resolveStageCandidatePools(
  cascades: StageModelCascades,
  stage: ModelStage,
): ReadonlyArray<{ readonly stage: ModelStage; readonly candidates: readonly ModelCandidate[] }> {
  if (stage === "worker_strong") {
    const chain: Array<{ readonly stage: ModelStage; readonly candidates: readonly ModelCandidate[] }> =
      [];
    if (cascades.worker_strong.length > 0) {
      chain.push({ stage: "worker_strong", candidates: cascades.worker_strong });
    }
    if (cascades.remediation.length > 0) {
      chain.push({ stage: "remediation", candidates: cascades.remediation });
    }
    if (cascades.worker.length > 0) {
      chain.push({ stage: "worker", candidates: cascades.worker });
    }
    return chain.length > 0 ? chain : [{ stage: "worker_strong", candidates: [] }];
  }
  const primary = cascades[stage] ?? [];
  if (primary.length > 0) {
    return [{ stage, candidates: primary }];
  }
  if (stage !== "worker" && cascades.worker.length > 0) {
    return [{ stage: "worker", candidates: cascades.worker }];
  }
  return [{ stage, candidates: primary }];
}

export function selectModelCandidate(params: {
  readonly stage: ModelStage;
  readonly hostId: string;
  readonly cascades: StageModelCascades;
  readonly healthRecords: readonly ModelHealthRecord[];
  readonly catalog?: readonly ProviderCatalogEntry[];
  readonly catalogUnavailable?: boolean;
  readonly excludeCandidateIds?: ReadonlySet<string>;
  readonly lastWorkerSignature?: string | null;
  readonly heterogeneousReview?: boolean;
  readonly now: number;
}): SelectedCandidateResult {
  const {
    stage,
    hostId,
    cascades,
    healthRecords,
    catalog,
    catalogUnavailable = false,
    excludeCandidateIds,
    lastWorkerSignature,
    heterogeneousReview = true,
    now,
  } = params;

  if (catalogUnavailable) {
    return {
      candidate: null,
      sourceStage: stage,
      resolvedPermissionMode: undefined,
      heterogeneousCollisionAvoided: false,
      heterogeneousFallback: false,
      skippedReasons: [
        {
          candidateId: "*",
          reason: "catalog_unavailable: live provider catalog failed to load",
        },
      ],
    };
  }

  const pools = resolveStageCandidatePools(cascades, stage);
  const catalogByProvider = new Map(
    (catalog ?? []).map((entry) => [entry.providerId, entry]),
  );
  const skippedReasons: Array<{ readonly candidateId: string; readonly reason: string }> = [];
  const seenCandidateIds = new Set<string>();
  let sourceStage: ModelStage = pools[0]?.stage ?? stage;
  let healthy: Array<{
    readonly candidate: ModelCandidate;
    readonly permissionMode: PermissionMode | undefined;
  }> = [];

  for (const entry of pools) {
    const poolHealthy: Array<{
      readonly candidate: ModelCandidate;
      readonly permissionMode: PermissionMode | undefined;
    }> = [];
    for (const candidate of entry.candidates) {
      if (seenCandidateIds.has(candidate.id)) continue;
      seenCandidateIds.add(candidate.id);
      if (!candidate.enabled) {
        skippedReasons.push({ candidateId: candidate.id, reason: "disabled" });
        continue;
      }
      if (excludeCandidateIds?.has(candidate.id)) {
        skippedReasons.push({ candidateId: candidate.id, reason: "already attempted" });
        continue;
      }
      const providerEntry = catalogByProvider.get(candidate.providerId);
      if (catalog && catalog.length > 0) {
        if (!providerEntry) {
          skippedReasons.push({
            candidateId: candidate.id,
            reason: `provider ${candidate.providerId} not found in live host catalog`,
          });
          continue;
        }
        if (!providerEntry.available) {
          skippedReasons.push({
            candidateId: candidate.id,
            reason: `provider ${candidate.providerId} unavailable`,
          });
          continue;
        }
        if (
          providerEntry.models.length > 0 &&
          !providerEntry.models.some((m) => m.model === candidate.model)
        ) {
          skippedReasons.push({
            candidateId: candidate.id,
            reason: `model ${candidate.model} not found in ${candidate.providerId} live catalog`,
          });
          continue;
        }
      }
      const cooldown = isCandidateInCooldown({
        candidate,
        hostId,
        healthRecords,
        now,
      });
      if (cooldown.inCooldown) {
        skippedReasons.push({
          candidateId: candidate.id,
          reason: cooldown.reason ?? "cooldown",
        });
        continue;
      }
      poolHealthy.push({
        candidate,
        permissionMode: resolveEffectivePermissionMode(
          candidate.permissionMode,
          providerEntry,
        ),
      });
    }
    if (poolHealthy.length > 0) {
      sourceStage = entry.stage;
      healthy = poolHealthy;
      break;
    }
  }

  if (healthy.length === 0) {
    return {
      candidate: null,
      resolvedPermissionMode: undefined,
      sourceStage,
      heterogeneousCollisionAvoided: false,
      heterogeneousFallback: false,
      skippedReasons,
    };
  }

  if (heterogeneousReview && REVIEW_STAGES.has(stage) && lastWorkerSignature) {
    const [lastProvider = "", ...restModel] = lastWorkerSignature.split("::");
    const lastModel = restModel.join("::");
    const lastWorkerFamily = inferVendorFamily(lastProvider, lastModel);
    const first = healthy[0];
    if (first) {
      const firstSig = makeModelSignature(first.candidate.providerId, first.candidate.model);
      const firstFamily = inferVendorFamily(first.candidate.providerId, first.candidate.model);
      if (firstFamily === lastWorkerFamily || firstSig === lastWorkerSignature) {
        // Priority 1: candidate from a genuinely different Vendor Family
        const distinctFamily = healthy.find(
          (item) =>
            inferVendorFamily(item.candidate.providerId, item.candidate.model) !== lastWorkerFamily,
        );
        if (distinctFamily) {
          return {
            candidate: distinctFamily.candidate,
            resolvedPermissionMode: distinctFamily.permissionMode,
            sourceStage,
            heterogeneousCollisionAvoided: true,
            heterogeneousFallback: false,
            skippedReasons,
          };
        }
        // Priority 2: at least a different (providerId, model) signature
        const distinctSig = healthy.find(
          (item) =>
            makeModelSignature(item.candidate.providerId, item.candidate.model) !==
            lastWorkerSignature,
        );
        if (distinctSig) {
          return {
            candidate: distinctSig.candidate,
            resolvedPermissionMode: distinctSig.permissionMode,
            sourceStage,
            heterogeneousCollisionAvoided: firstSig === lastWorkerSignature,
            heterogeneousFallback: false,
            skippedReasons,
          };
        }
        return {
          candidate: first.candidate,
          resolvedPermissionMode: first.permissionMode,
          sourceStage,
          heterogeneousCollisionAvoided: false,
          heterogeneousFallback: true,
          skippedReasons,
        };
      }
    }
  }

  const chosen = healthy[0];
  return {
    candidate: chosen ? chosen.candidate : null,
    resolvedPermissionMode: chosen?.permissionMode,
    sourceStage,
    heterogeneousCollisionAvoided: false,
    heterogeneousFallback: false,
    skippedReasons,
  };
}

export interface ParallelReviewPanelMember {
  readonly candidate: ModelCandidate;
  readonly resolvedPermissionMode: PermissionMode | undefined;
  readonly vendorFamily: string;
}

export interface SelectedReviewPanelResult {
  readonly members: ParallelReviewPanelMember[];
  readonly sourceStage: ModelStage;
  readonly heterogeneousCollisionAvoided: boolean;
  readonly heterogeneousFallback: boolean;
  readonly skippedReasons: Array<{ readonly candidateId: string; readonly reason: string }>;
}

/**
 * Selects up to `panelSize` healthy distinct reviewers for parallel blind review.
 * Maximizes Vendor Family diversity and avoids colliding with the active worker family
 * or reusing the same quotaPoolKey / (providerId, model) within the same round.
 */
export function selectParallelReviewPanel(params: {
  readonly panelSize: number;
  readonly hostId: string;
  readonly cascades: StageModelCascades;
  readonly healthRecords: readonly ModelHealthRecord[];
  readonly catalog?: readonly ProviderCatalogEntry[];
  readonly catalogUnavailable?: boolean;
  readonly excludeCandidateIds?: ReadonlySet<string>;
  readonly lastWorkerSignature?: string | null;
  readonly heterogeneousReview?: boolean;
  readonly now: number;
}): SelectedReviewPanelResult {
  const {
    panelSize,
    hostId,
    cascades,
    healthRecords,
    catalog,
    catalogUnavailable = false,
    excludeCandidateIds,
    lastWorkerSignature,
    heterogeneousReview = true,
    now,
  } = params;

  if (catalogUnavailable) {
    return {
      members: [],
      sourceStage: "diff_review",
      heterogeneousCollisionAvoided: false,
      heterogeneousFallback: false,
      skippedReasons: [
        {
          candidateId: "*",
          reason: "catalog_unavailable: live provider catalog failed to load",
        },
      ],
    };
  }

  const targetCount = Math.max(1, Math.min(3, Math.floor(panelSize)));
  const firstPick = selectModelCandidate({
    stage: "diff_review",
    hostId,
    cascades,
    healthRecords,
    catalog,
    excludeCandidateIds,
    lastWorkerSignature,
    heterogeneousReview,
    now,
  });

  if (!firstPick.candidate) {
    return {
      members: [],
      sourceStage: firstPick.sourceStage,
      heterogeneousCollisionAvoided: false,
      heterogeneousFallback: false,
      skippedReasons: firstPick.skippedReasons,
    };
  }

  const members: ParallelReviewPanelMember[] = [
    {
      candidate: firstPick.candidate,
      resolvedPermissionMode: firstPick.resolvedPermissionMode,
      vendorFamily: inferVendorFamily(
        firstPick.candidate.providerId,
        firstPick.candidate.model,
      ),
    },
  ];
  if (targetCount === 1) {
    return {
      members,
      sourceStage: firstPick.sourceStage,
      heterogeneousCollisionAvoided: firstPick.heterogeneousCollisionAvoided,
      heterogeneousFallback: firstPick.heterogeneousFallback,
      skippedReasons: firstPick.skippedReasons,
    };
  }

  const pool =
    cascades.diff_review.length > 0 ? cascades.diff_review : cascades.worker;
  const catalogByProvider = new Map(
    (catalog ?? []).map((entry) => [entry.providerId, entry]),
  );

  const healthyPool: ParallelReviewPanelMember[] = [];
  for (const candidate of pool) {
    if (!candidate.enabled) continue;
    if (excludeCandidateIds?.has(candidate.id)) continue;
    const providerEntry = catalogByProvider.get(candidate.providerId);
    if (catalog && catalog.length > 0) {
      if (!providerEntry?.available) continue;
      if (
        providerEntry.models.length > 0 &&
        !providerEntry.models.some((m) => m.model === candidate.model)
      ) {
        continue;
      }
    }
    const cd = isCandidateInCooldown({ candidate, hostId, healthRecords, now });
    if (cd.inCooldown) continue;
    healthyPool.push({
      candidate,
      resolvedPermissionMode: resolveEffectivePermissionMode(
        candidate.permissionMode,
        providerEntry,
      ),
      vendorFamily: inferVendorFamily(candidate.providerId, candidate.model),
    });
  }

  const usedSigs = new Set([
    makeModelSignature(firstPick.candidate.providerId, firstPick.candidate.model),
  ]);
  const usedFamilies = new Set([members[0]?.vendorFamily ?? ""]);
  const usedQuotaPools = new Set(
    firstPick.candidate.quotaPoolKey ? [firstPick.candidate.quotaPoolKey] : [],
  );

  const workerFamily = lastWorkerSignature
    ? (() => {
        const [p = "", ...m] = lastWorkerSignature.split("::");
        return inferVendorFamily(p, m.join("::"));
      })()
    : null;

  const tryPickNext = (
    predicate: (m: ParallelReviewPanelMember) => boolean,
    ignoreQuotaPool = false,
  ): ParallelReviewPanelMember | null => {
    for (const item of healthyPool) {
      const sig = makeModelSignature(item.candidate.providerId, item.candidate.model);
      if (usedSigs.has(sig)) continue;
      if (
        !ignoreQuotaPool &&
        item.candidate.quotaPoolKey &&
        usedQuotaPools.has(item.candidate.quotaPoolKey)
      ) {
        continue;
      }
      if (predicate(item)) {
        usedSigs.add(sig);
        usedFamilies.add(item.vendorFamily);
        if (item.candidate.quotaPoolKey) usedQuotaPools.add(item.candidate.quotaPoolKey);
        return item;
      }
    }
    return null;
  };

  while (members.length < targetCount) {
    // Pass 1: new vendor family AND not worker's family (distinct quota pool)
    const best =
      tryPickNext(
        (m) =>
          !usedFamilies.has(m.vendorFamily) &&
          (!heterogeneousReview || !workerFamily || m.vendorFamily !== workerFamily),
      ) ??
      // Pass 2: new vendor family (distinct quota pool)
      tryPickNext((m) => !usedFamilies.has(m.vendorFamily)) ??
      // Pass 3: distinct model signature not equal to worker signature (distinct quota pool)
      tryPickNext(
        (m) =>
          !heterogeneousReview ||
          !lastWorkerSignature ||
          makeModelSignature(m.candidate.providerId, m.candidate.model) !==
            lastWorkerSignature,
      ) ??
      // Pass 4: backfill from healthy pool ignoring quotaPoolKey when heterogeneous/pool options are exhausted
      tryPickNext(
        (m) =>
          !heterogeneousReview ||
          !lastWorkerSignature ||
          makeModelSignature(m.candidate.providerId, m.candidate.model) !==
            lastWorkerSignature,
        true,
      ) ??
      // Pass 5: backfill with any remaining healthy distinct model signature in the cascade
      tryPickNext(() => true, true);
    if (!best) break;
    members.push(best);
  }

  return {
    members,
    sourceStage: firstPick.sourceStage,
    heterogeneousCollisionAvoided: firstPick.heterogeneousCollisionAvoided,
    heterogeneousFallback: firstPick.heterogeneousFallback,
    skippedReasons: firstPick.skippedReasons,
  };
}

export interface ParallelWaveCandidatePick {
  readonly candidate: ModelCandidate;
  readonly resolvedPermissionMode: PermissionMode | undefined;
}

/**
 * Picks up to `count` healthy worker candidates for parallel worktree slices.
 * Spreads slices across distinct quotaPoolKeys and providers first to prevent
 * simultaneous 429 rate-limit bursts, wrapping cleanly when fewer pools exist.
 */
export function selectParallelWaveCandidates(params: {
  readonly count: number;
  readonly hostId: string;
  readonly cascades: StageModelCascades;
  readonly healthRecords: readonly ModelHealthRecord[];
  readonly catalog?: readonly ProviderCatalogEntry[];
  readonly catalogUnavailable?: boolean;
  readonly excludeCandidateIds?: ReadonlySet<string>;
  readonly now: number;
}): ParallelWaveCandidatePick[] {
  const {
    count,
    hostId,
    cascades,
    healthRecords,
    catalog,
    catalogUnavailable = false,
    excludeCandidateIds,
    now,
  } = params;
  if (catalogUnavailable) return [];
  const target = Math.max(1, Math.min(4, Math.floor(count)));
  const pool = cascades.worker;
  const catalogByProvider = new Map((catalog ?? []).map((entry) => [entry.providerId, entry]));

  const healthy: ParallelWaveCandidatePick[] = [];
  for (const candidate of pool) {
    if (!candidate.enabled) continue;
    if (excludeCandidateIds?.has(candidate.id)) continue;
    const providerEntry = catalogByProvider.get(candidate.providerId);
    if (catalog && catalog.length > 0) {
      if (!providerEntry?.available) continue;
      if (
        providerEntry.models.length > 0 &&
        !providerEntry.models.some((m) => m.model === candidate.model)
      ) {
        continue;
      }
    }
    const cd = isCandidateInCooldown({ candidate, hostId, healthRecords, now });
    if (cd.inCooldown) continue;
    healthy.push({
      candidate,
      resolvedPermissionMode: resolveEffectivePermissionMode(
        candidate.permissionMode,
        providerEntry,
      ),
    });
  }

  if (healthy.length === 0) return [];

  // Reorder healthy pool to maximize distinct quotaPoolKeys & providers up front
  const spread: ParallelWaveCandidatePick[] = [];
  const usedIds = new Set<string>();
  const usedPools = new Set<string>();
  const usedProviders = new Set<string>();

  for (const item of healthy) {
    const poolKey = item.candidate.quotaPoolKey ?? "";
    if ((!poolKey || !usedPools.has(poolKey)) && !usedProviders.has(item.candidate.providerId)) {
      spread.push(item);
      usedIds.add(item.candidate.id);
      if (poolKey) usedPools.add(poolKey);
      usedProviders.add(item.candidate.providerId);
    }
  }
  for (const item of healthy) {
    if (usedIds.has(item.candidate.id)) continue;
    spread.push(item);
    usedIds.add(item.candidate.id);
  }

  const out: ParallelWaveCandidatePick[] = [];
  for (let i = 0; i < target; i += 1) {
    const pick = spread[i % spread.length];
    if (pick) out.push(pick);
  }
  return out;
}
