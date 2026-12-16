import type {
  FailoverPolicy,
  ModelCandidate,
  ModelHealthRecord,
  ModelStage,
  PermissionMode,
  ProviderCatalogEntry,
  RunRecord,
  StageModelCascades,
  WaveRecord,
} from "../lib/schemas.ts";
import { makeModelHealthKey, makeModelSignature, selectModelCandidate } from "./model-router.ts";

export type FailureKind =
  | "transient"
  | "context_window"
  | "auth_or_billing"
  | "rate_limit"
  | "terminal";

export interface TurnFailureSignal {
  readonly threadId: string;
  readonly requestId?: string | null;
  readonly attemptNumber: number;
  readonly inputAccepted: boolean;
  readonly errorCategory?: string | null;
  readonly httpStatusCode?: number | null;
  readonly errorMessage?: string | null;
  readonly rateLimitResetAtMs?: number | null;
}

export function classifyTurnFailure(signal: TurnFailureSignal): FailureKind {
  const category = signal.errorCategory?.toLowerCase() ?? "";
  const msg = signal.errorMessage?.toLowerCase() ?? "";
  const status = signal.httpStatusCode ?? null;

  if (category === "context-window-exceeded" || msg.includes("context window") || msg.includes("context length")) {
    return "context_window";
  }

  if (
    category === "unauthorized" ||
    category === "billing" ||
    category === "budget-exceeded" ||
    status === 401 ||
    status === 402 ||
    status === 403 ||
    msg.includes("user_inactive") ||
    msg.includes("invalid api key") ||
    msg.includes("insufficient_quota")
  ) {
    return "auth_or_billing";
  }

  if (
    category === "rate-limit" ||
    status === 429 ||
    msg.includes("rate limit") ||
    msg.includes("too many requests") ||
    msg.includes("quota exceeded")
  ) {
    return "rate_limit";
  }

  if (
    category === "connection-failed" ||
    category === "stream-disconnected" ||
    category === "overloaded" ||
    category === "internal" ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    msg.includes("timeout") ||
    msg.includes("econnreset") ||
    msg.includes("overloaded")
  ) {
    return "transient";
  }

  return "terminal";
}

export function computeCooldownMs(params: {
  readonly failureKind: FailureKind;
  readonly candidate: ModelCandidate | null;
  readonly policy: FailoverPolicy;
  readonly rateLimitResetAtMs?: number | null;
  readonly now: number;
}): number {
  const { failureKind, candidate, policy, rateLimitResetAtMs, now } = params;
  const base = candidate?.cooldownMs ?? policy.defaultCooldownMs;
  if (failureKind === "rate_limit" && rateLimitResetAtMs && rateLimitResetAtMs > now) {
    return Math.min(Math.max(rateLimitResetAtMs - now, 15_000), 3_600_000);
  }
  if (failureKind === "auth_or_billing") {
    return Math.max(base, 15 * 60_000);
  }
  if (failureKind === "rate_limit") {
    return Math.max(base, 5 * 60_000);
  }
  return base;
}

export type FailoverPlan =
  | {
      readonly action: "retry_in_place";
      readonly threadId: string;
      readonly turnRequestId?: string;
      readonly delayMs: number;
      readonly reason: string;
    }
  | {
      readonly action: "compact_and_retry_same_thread";
      readonly threadId: string;
      readonly candidate: ModelCandidate;
      readonly resolvedPermissionMode: PermissionMode | undefined;
      readonly reason: string;
    }
  | {
      readonly action: "switch_same_provider_same_thread";
      readonly threadId: string;
      readonly fromCandidateId: string | null;
      readonly toCandidate: ModelCandidate;
      readonly resolvedPermissionMode: PermissionMode | undefined;
      readonly compactFirst: boolean;
      readonly cooldownCandidate: ModelHealthRecord | null;
      readonly reason: string;
    }
  | {
      readonly action: "handoff_cross_provider_new_thread";
      readonly previousThreadId: string;
      readonly fromCandidateId: string | null;
      readonly toCandidate: ModelCandidate;
      readonly resolvedPermissionMode: PermissionMode | undefined;
      readonly cooldownCandidate: ModelHealthRecord | null;
      readonly includeLiveGitSnapshot: boolean;
      readonly reason: string;
    }
  | {
      readonly action: "pause_for_human";
      readonly cooldownCandidate: ModelHealthRecord | null;
      readonly reason: string;
    };

/**
 * Pure deterministic failover planner.
 *
 * Implements the three-tier failover hierarchy:
 * - Tier 0: Short in-place retry for transient errors up to maxRetries, or compact-first on context-window overflow.
 * - Tier 1 (Same provider): Reuse the EXACT same BB thread by sending with explicit model/reasoningLevel/serviceTier overrides.
 * - Tier 2 (Cross provider): Spawn a fresh thread on the same environmentId with a structured Handoff Capsule
 *   referencing @thread:<oldThreadId>, bounded transcript extract, and (when inputAccepted=true) live git status/diff snapshot.
 */
export function planFailover(params: {
  readonly run: RunRecord;
  readonly stage: ModelStage;
  readonly currentCandidate: ModelCandidate | null;
  readonly signal: TurnFailureSignal;
  readonly cascades: StageModelCascades;
  readonly healthRecords: readonly ModelHealthRecord[];
  readonly catalog?: readonly ProviderCatalogEntry[];
  readonly catalogUnavailable?: boolean;
  readonly policy: FailoverPolicy;
  readonly attemptedCandidateIds: ReadonlySet<string>;
  readonly alreadyCompactedThread?: boolean;
  readonly now: number;
}): FailoverPlan {
  const {
    run,
    stage,
    currentCandidate,
    signal,
    cascades,
    healthRecords,
    catalog,
    catalogUnavailable = false,
    policy,
    attemptedCandidateIds,
    alreadyCompactedThread = false,
    now,
  } = params;

  const failureKind = classifyTurnFailure(signal);
  const maxRetries = currentCandidate?.maxRetries ?? policy.defaultMaxRetries;
  const errorLabel =
    signal.errorMessage?.trim() ||
    signal.errorCategory?.trim() ||
    (signal.httpStatusCode ? `HTTP ${signal.httpStatusCode}` : "turn failed");

  // Context window exceeded on same model: compact in-place ONCE per thread before rotating.
  if (
    failureKind === "context_window" &&
    currentCandidate &&
    !alreadyCompactedThread &&
    signal.attemptNumber <= 1
  ) {
    const providerCatalog = catalog?.find((c) => c.providerId === currentCandidate.providerId);
    const resolvedPermissionMode =
      providerCatalog && providerCatalog.permissionModes.length > 0
        ? providerCatalog.permissionModes.includes(currentCandidate.permissionMode ?? "auto")
          ? currentCandidate.permissionMode
          : providerCatalog.permissionModes[0]
        : currentCandidate.permissionMode;
    return {
      action: "compact_and_retry_same_thread",
      threadId: signal.threadId,
      candidate: currentCandidate,
      resolvedPermissionMode,
      reason: `Context window exceeded on ${currentCandidate.providerId}/${currentCandidate.model}; compacting thread and continuing.`,
    };
  }

  // Transient transport / 5xx glitch: retry in-place first up to maxRetries.
  if (failureKind === "transient" && signal.attemptNumber <= maxRetries) {
    return {
      action: "retry_in_place",
      threadId: signal.threadId,
      ...(signal.requestId ? { turnRequestId: signal.requestId } : {}),
      delayMs: Math.min(2_000 * signal.attemptNumber, 10_000),
      reason: `Transient error (${errorLabel}); retrying attempt #${signal.attemptNumber + 1} in place.`,
    };
  }

  // Compute cooldown record for the failing candidate so it won't be picked immediately again.
  let cooldownRecord: ModelHealthRecord | null = null;
  const effectiveHealth = [...healthRecords];
  if (currentCandidate) {
    const key = makeModelHealthKey(run.hostId, currentCandidate.providerId, currentCandidate.model);
    const prev = healthRecords.find((h) => h.key === key);
    const cooldownMs = computeCooldownMs({
      failureKind,
      candidate: currentCandidate,
      policy,
      rateLimitResetAtMs: signal.rateLimitResetAtMs,
      now,
    });
    cooldownRecord = {
      key,
      hostId: run.hostId,
      providerId: currentCandidate.providerId,
      model: currentCandidate.model,
      quotaPoolKey: currentCandidate.quotaPoolKey ?? prev?.quotaPoolKey ?? null,
      consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
      cooldownUntil: now + cooldownMs,
      lastError: errorLabel.slice(0, 240),
      updatedAt: now,
    };
    const existingIdx = effectiveHealth.findIndex((h) => h.key === key);
    if (existingIdx >= 0) effectiveHealth[existingIdx] = cooldownRecord;
    else effectiveHealth.push(cooldownRecord);
  }

  const excluded = new Set(attemptedCandidateIds);
  if (currentCandidate) excluded.add(currentCandidate.id);

  const lastWorkerSig =
    run.lastWorkerProviderId && run.lastWorkerModel
      ? makeModelSignature(run.lastWorkerProviderId, run.lastWorkerModel)
      : null;

  const nextSelection = selectModelCandidate({
    stage,
    hostId: run.hostId,
    cascades,
    healthRecords: effectiveHealth,
    catalog,
    catalogUnavailable,
    excludeCandidateIds: excluded,
    lastWorkerSignature: lastWorkerSig,
    heterogeneousReview: policy.heterogeneousReview,
    now,
  });

  if (!nextSelection.candidate) {
    const catalogFailure = nextSelection.skippedReasons.some((r) =>
      r.reason.startsWith("catalog_unavailable"),
    );
    return {
      action: "pause_for_human",
      cooldownCandidate: cooldownRecord,
      reason: catalogFailure
        ? `Fail-Closed (catalog_unavailable): live provider catalog failed to load while failing over stage "${stage}" after error: ${errorLabel}. Verify BB host connectivity before resuming.`
        : `All model candidates for stage "${stage}" are exhausted or in cooldown after error: ${errorLabel}. Reorder cascade, reset cooldown, or resume manually.`,
    };
  }

  const nextCandidate = nextSelection.candidate;
  const currentProviderId = currentCandidate?.providerId ?? run.activeProviderId;

  // Same provider -> seamlessly reuse the exact same thread with explicit model override.
  // Compaction-aligned tier escalation: when rotating to a different model inside high-complexity
  // stages (`worker_strong` / `remediation`), compact first by default unless explicitly opted out.
  if (currentProviderId && nextCandidate.providerId === currentProviderId) {
    const isEscalationStage = stage === "worker_strong" || stage === "remediation";
    const modelChanged =
      nextCandidate.model !== (currentCandidate?.model ?? run.activeModel);
    const compactFirst =
      nextCandidate.compactOnSwitch !== undefined
        ? Boolean(nextCandidate.compactOnSwitch)
        : Boolean(policy.compactOnSameProviderSwitch) ||
          (isEscalationStage && modelChanged);
    return {
      action: "switch_same_provider_same_thread",
      threadId: signal.threadId,
      fromCandidateId: currentCandidate?.id ?? null,
      toCandidate: nextCandidate,
      resolvedPermissionMode: nextSelection.resolvedPermissionMode,
      compactFirst,
      cooldownCandidate: cooldownRecord,
      reason: `Same-provider fallback (${currentProviderId}): switching active thread ${signal.threadId} to ${nextCandidate.model} after ${errorLabel}.`,
    };
  }

  // Cross-provider failover when inputAccepted=true and operator enabled mid-turn dirty pause.
  if (
    signal.inputAccepted &&
    policy.pauseOnMidTurnDirtyFailover &&
    (stage === "worker" || stage === "worker_strong" || stage === "remediation")
  ) {
    return {
      action: "pause_for_human",
      cooldownCandidate: cooldownRecord,
      reason: `Mid-turn cross-provider failure (${currentProviderId ?? "unknown"} -> ${nextCandidate.providerId}) with inputAccepted=true. Paused by policy so you can inspect workspace changes or resume handoff.`,
    };
  }

  // Cross-provider -> spawn fresh thread on same environmentId with deterministic Handoff Capsule.
  return {
    action: "handoff_cross_provider_new_thread",
    previousThreadId: signal.threadId,
    fromCandidateId: currentCandidate?.id ?? null,
    toCandidate: nextCandidate,
    resolvedPermissionMode: nextSelection.resolvedPermissionMode,
    cooldownCandidate: cooldownRecord,
    includeLiveGitSnapshot: signal.inputAccepted,
    reason: `Cross-provider failover (${currentProviderId ?? "unknown"} -> ${nextCandidate.providerId}/${nextCandidate.model}) after ${errorLabel}. Spawning successor thread with Handoff Capsule.`,
  };
}

export function buildHandoffCapsule(params: {
  readonly run: RunRecord;
  readonly wave: WaveRecord | null;
  readonly previousThreadId: string;
  readonly previousProviderId: string | null;
  readonly previousModel: string | null;
  readonly failureReason: string;
  readonly inputAccepted: boolean;
  readonly transcriptDigest: string;
  readonly gitStatusShort?: string | null;
  readonly gitDiffStat?: string | null;
  readonly maxTranscriptChars?: number;
}): string {
  const {
    run,
    wave,
    previousThreadId,
    previousProviderId,
    previousModel,
    failureReason,
    inputAccepted,
    transcriptDigest,
    gitStatusShort,
    gitDiffStat,
    maxTranscriptChars = 8_000,
  } = params;

  const trimmedDigest =
    transcriptDigest.length > maxTranscriptChars
      ? `${transcriptDigest.slice(0, maxTranscriptChars)}\n... [truncated]`
      : transcriptDigest;

  const lines: string[] = [
    `[Spec Harness — Cross-Provider Handoff Capsule]`,
    `- Run: ${run.id} (${run.title})`,
    `- OpenSpec Change: ${run.changeId} | Track: ${run.track} | Stage: ${run.stage}`,
    `- Previous Thread: @thread:${previousThreadId} (${previousProviderId ?? "unknown"}/${previousModel ?? "unknown"})`,
    `- Failover Cause: ${failureReason}`,
    `- Previous Turn State: ${inputAccepted ? "MID-TURN FAILURE (workspace may contain partial edits — inspect git status/diff first)" : "REFUSED BEFORE EXECUTION (workspace untouched by failed turn)"}`,
  ];

  if (wave) {
    lines.push(`- Active Wave: #${wave.seq} (${wave.waveKey || `w${wave.seq}`}) — ${wave.title}`);
    if (wave.worktreePath) {
      lines.push(
        `- Isolated Worktree: ${wave.worktreePath}${wave.branchName ? ` (branch: ${wave.branchName})` : ""}`,
      );
    }
    if (wave.allowedScope.length > 0) {
      lines.push(`- Allowed Scope: ${wave.allowedScope.join(", ")}`);
    }
    if (wave.taskItems.length > 0) {
      lines.push(`- Wave Tasks:\n${wave.taskItems.map((t) => `  - ${t}`).join("\n")}`);
    }
  }

  if (gitStatusShort?.trim()) {
    lines.push("", "### Live Workspace `git status --short`", "```text", gitStatusShort.trim(), "```");
  }
  if (gitDiffStat?.trim()) {
    lines.push("", "### Live Workspace `git diff --stat`", "```text", gitDiffStat.trim(), "```");
  }
  if (trimmedDigest.trim()) {
    lines.push(
      "",
      "### Prior Thread Transcript Digest",
      `(Inspect full raw history via the \`@thread:${previousThreadId}\` reference if needed.)`,
      "```text",
      trimmedDigest.trim(),
      "```",
    );
  }

  lines.push(
    "",
    "### Your Mandate",
    "1. Continue seamlessly from the exact current workspace state without redoing already-completed work.",
    "2. Never invent silent spec deviations — use `spec_harness_propose_amendment` if the OpenSpec change needs updates.",
    "3. When done with this stage, call the appropriate `spec_harness_*` tool to submit your result to the deterministic gate.",
  );

  return lines.join("\n");
}
