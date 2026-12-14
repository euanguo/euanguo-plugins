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

/**
 * Infers the underlying model vendor family for true heterogeneous anti-collision.
 * Prevents "claude-code/claude-sonnet" and "pi/anthropic/claude-opus" from being
 * mistaken as independent model families during blind review.
 */
export function inferVendorFamily(providerId: string, model: string): string {
  const combined = `${providerId} ${model}`.toLowerCase();
  if (/(claude|anthropic|sonnet|opus|haiku)/.test(combined)) return "anthropic";
  if (/(gemini|google|antigravity|hydrogen|neon|helium|gemma)/.test(combined)) return "google";
  if (/(gpt-|o1|o3|o4|codex|openai)/.test(combined)) return "openai";
  if (/deepseek/.test(combined)) return "deepseek";
  if (/(grok|xai)/.test(combined)) return "xai";
  if (/qwen/.test(combined)) return "qwen";
  if (/(kimi|moonshot)/.test(combined)) return "moonshot";
  if (/(glm|zhipu)/.test(combined)) return "zhipu";
  if (/minimax/.test(combined)) return "minimax";
  if (/(mistral|devstral|codestral)/.test(combined)) return "mistral";
  if (/llama/.test(combined)) return "meta";
  return providerId.trim().toLowerCase() || "unknown";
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
export function selectModelCandidate(params: {
  readonly stage: ModelStage;
  readonly hostId: string;
  readonly cascades: StageModelCascades;
  readonly healthRecords: readonly ModelHealthRecord[];
  readonly catalog?: readonly ProviderCatalogEntry[];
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
    excludeCandidateIds,
    lastWorkerSignature,
    heterogeneousReview = true,
    now,
  } = params;

  let sourceStage: ModelStage = stage;
  let pool = cascades[stage];
  if (pool.length === 0 && stage !== "worker" && cascades.worker.length > 0) {
    sourceStage = "worker";
    pool = cascades.worker;
  }

  const catalogByProvider = new Map(
    (catalog ?? []).map((entry) => [entry.providerId, entry]),
  );
  const skippedReasons: Array<{ readonly candidateId: string; readonly reason: string }> = [];
  const healthy: Array<{
    readonly candidate: ModelCandidate;
    readonly permissionMode: PermissionMode | undefined;
  }> = [];

  for (const candidate of pool) {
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
    healthy.push({
      candidate,
      permissionMode: resolveEffectivePermissionMode(
        candidate.permissionMode,
        providerEntry,
      ),
    });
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
    excludeCandidateIds,
    lastWorkerSignature,
    heterogeneousReview = true,
    now,
  } = params;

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
  ): ParallelReviewPanelMember | null => {
    for (const item of healthyPool) {
      const sig = makeModelSignature(item.candidate.providerId, item.candidate.model);
      if (usedSigs.has(sig)) continue;
      if (item.candidate.quotaPoolKey && usedQuotaPools.has(item.candidate.quotaPoolKey)) {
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
    // Pass 1: new vendor family AND not worker's family
    const best =
      tryPickNext(
        (m) =>
          !usedFamilies.has(m.vendorFamily) &&
          (!heterogeneousReview || !workerFamily || m.vendorFamily !== workerFamily),
      ) ??
      // Pass 2: new vendor family (even if matches worker family, since reviewer #1 is already distinct)
      tryPickNext((m) => !usedFamilies.has(m.vendorFamily)) ??
      // Pass 3: distinct model signature not equal to worker signature
      tryPickNext(
        (m) =>
          !heterogeneousReview ||
          !lastWorkerSignature ||
          makeModelSignature(m.candidate.providerId, m.candidate.model) !==
            lastWorkerSignature,
      );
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
