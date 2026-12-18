import { z } from "zod";
import {
  CapabilityProfileSchema, type CapabilityProfile, type ModelCandidate,
} from "../lib/domain-types.ts";
import type { HeterogeneityPolicy } from "../lib/graph-ir.ts";
import type { GlobalPolicy } from "../lib/policy.ts";
import type { KernelPorts, WorkflowRunRecord } from "./ports.ts";
import { activeDurationMs } from "./state.ts";

/** Capability profiles, heterogeneous seat selection, cooldowns, and budgets. */

export const CooldownRecordSchema = z.strictObject({
  providerId: z.string().min(1).max(120), model: z.string().min(1).max(200),
  quotaPoolKey: z.string().min(1).max(120).optional(),
  untilMs: z.number().int().nonnegative(), reason: z.string().max(500),
});

export type CooldownRecord = z.infer<typeof CooldownRecordSchema>;

const CooldownListSchema = z.array(CooldownRecordSchema).max(200);
export const COOLDOWN_CONFIG_KEY = "broker.cooldowns";

const VENDOR_RULES: readonly (readonly [RegExp, string])[] = [
  [/(claude|anthropic|sonnet|opus|haiku)/u, "anthropic"],
  [/(gemini|google|antigravity|hydrogen|neon|helium|gemma)/u, "google"],
  [/(gpt-|o1|o3|o4|codex|openai)/u, "openai"],
  [/deepseek/u, "deepseek"], [/(grok|xai)/u, "xai"], [/qwen/u, "qwen"],
  [/(kimi|moonshot)/u, "moonshot"], [/(glm|zhipu)/u, "zhipu"],
  [/(mistral|devstral|codestral)/u, "mistral"], [/llama/u, "meta"] ];

/** Underlying vendor, not the provider alias: `pi/anthropic` is anthropic. */
export function inferVendorFamily(providerId: string, model: string): string {
  const combined = `${providerId} ${model}`.toLowerCase();
  for (const [pattern, family] of VENDOR_RULES) if (pattern.test(combined)) return family;
  return providerId.trim().toLowerCase() || "unknown";
}

export function profileConfigKey(profileId: string): string {
  return `profile:${profileId}`;
}

/**
 * Profiles live in `wh_config`; a missing profile fails closed, never guesses.
 * The registered id list is also what a wave-plan worker is allowed to name.
 */
export async function loadProfile(ports: KernelPorts, profileId: string): Promise<CapabilityProfile | null> {
  const parsed = CapabilityProfileSchema.safeParse(await ports.store.getConfig(profileConfigKey(profileId)));
  return parsed.success ? parsed.data : null;
}

export async function registeredProfileIds(ports: KernelPorts): Promise<readonly string[]> {
  const raw = await ports.store.getConfig("broker.profile_ids");
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : [];
}

export async function loadCooldowns(ports: KernelPorts): Promise<readonly CooldownRecord[]> {
  const parsed = CooldownListSchema.safeParse(await ports.store.getConfig(COOLDOWN_CONFIG_KEY));
  const now = ports.clock.nowMs();
  return parsed.success ? parsed.data.filter((record) => record.untilMs > now) : [];
}

export function isCandidateCooling(input: {
  readonly candidate: ModelCandidate; readonly poolKey: string | null;
  readonly cooldowns: readonly CooldownRecord[]; readonly nowMs: number;
}): CooldownRecord | null {
  for (const record of input.cooldowns) {
    if (record.untilMs <= input.nowMs) continue;
    const sameModel = record.providerId === input.candidate.providerId &&
      record.model === input.candidate.model;
    const samePool = input.poolKey !== null && record.quotaPoolKey === input.poolKey;
    if (sameModel || samePool) return record;
  }
  return null;
}

export async function recordCooldown(ports: KernelPorts, record: CooldownRecord): Promise<void> {
  const existing = await loadCooldowns(ports);
  const merged = [
    ...existing.filter((current) =>
      !(current.providerId === record.providerId && current.model === record.model)),
    record ].slice(-200);
  await ports.store.setConfig(COOLDOWN_CONFIG_KEY, merged);
}

const FAILURE_COOLDOWN_MS = 5 * 60_000;

/** A provider failure or rate-limit cools the model (and its quota pool). */
export async function recordProviderFailureCooldown(
  ports: KernelPorts,
  seat: {
    readonly providerId: string | null; readonly model: string | null;
    readonly quotaPoolKey?: string | null;
  },
  reason: string,
): Promise<void> {
  if (!seat.providerId || !seat.model) return;
  const now = ports.clock.nowMs();
  await recordCooldown(ports, {
    providerId: seat.providerId,
    model: seat.model,
    ...(seat.quotaPoolKey ? { quotaPoolKey: seat.quotaPoolKey } : {}),
    untilMs: now + FAILURE_COOLDOWN_MS,
    reason: reason.slice(0, 500),
  });
}

export interface ModelSelectionInput {
  readonly profile: CapabilityProfile;
  readonly heterogeneity?: HeterogeneityPolicy | undefined;
  /** Vendors and pools already seated in this fan-out round. */
  readonly usedVendors: readonly string[];
  readonly usedQuotaPools: readonly string[];
  /** Vendors named by `excludeVendorOf`, resolved to families by the caller. */
  readonly excludedVendors: readonly string[];
  readonly cooldowns: readonly CooldownRecord[];
  readonly nowMs: number;
}

export interface ModelSelectionSuccess {
  readonly ok: true; readonly candidate: ModelCandidate; readonly vendorFamily: string;
  readonly quotaPoolKey: string | null;
  /** True when the ladder had to relax heterogeneity or the pool rule. */
  readonly degraded: boolean; readonly reasons: readonly string[];
}

export interface ModelSelectionFailure {
  readonly ok: false; readonly reasons: readonly string[];
  readonly onExhausted: "fail_run" | "degrade_and_record";
}

export type ModelSelection = ModelSelectionSuccess | ModelSelectionFailure;

interface CandidateView {
  readonly candidate: ModelCandidate; readonly vendor: string;
}

/** Four passes, weakest relaxation last: new vendor/fresh pool, new vendor, fresh pool, then least-bad healthy. */
export function selectModel(input: ModelSelectionInput): ModelSelection {
  const excluded = new Set(input.excludedVendors);
  const usedVendors = new Set(input.usedVendors);
  const usedPools = new Set(input.usedQuotaPools);
  const reasons: string[] = [];
  const healthy: CandidateView[] = [];
  const poolKey = input.profile.quotaPoolKey ?? null;

  for (const candidate of input.profile.modelCascade) {
    const vendor = inferVendorFamily(candidate.providerId, candidate.model);
    const cooling = isCandidateCooling({
      candidate, poolKey, cooldowns: input.cooldowns, nowMs: input.nowMs });
    if (cooling) {
      reasons.push(`${candidate.providerId}/${candidate.model} cooling: ${cooling.reason}`);
      continue;
    }
    healthy.push({ candidate, vendor });
  }

  const excludedView = (view: CandidateView): boolean => excluded.has(view.vendor);
  const poolUsed = (): boolean => poolKey !== null && usedPools.has(poolKey);
  const pick = (predicate: (view: CandidateView) => boolean): CandidateView | null =>
    healthy.find(predicate) ?? null;

  const pass1 = pick((view) =>
    !excludedView(view) && !usedVendors.has(view.vendor) && !poolUsed());
  const pass2 = pass1 ?? pick((view) => !excludedView(view) && !usedVendors.has(view.vendor));
  const pass3 = pass2 ?? pick((view) => !excludedView(view) && !poolUsed());
  const pass4 = pass3 ?? pick((view) => !excludedView(view));

  if (pass4) {
    const degraded = usedVendors.has(pass4.vendor) &&
      input.heterogeneity?.heterogeneousSeats === true;
    return { ok: true, candidate: pass4.candidate, vendorFamily: pass4.vendor, quotaPoolKey: poolKey, degraded, reasons };
  }

  const onExhausted = input.heterogeneity?.onExhausted ?? "fail_run";
  const fallback = healthy[0];
  if (onExhausted === "degrade_and_record" && fallback) {
    return { ok: true, candidate: fallback.candidate, vendorFamily: fallback.vendor, quotaPoolKey: poolKey, degraded: true, reasons: [...reasons, "heterogeneity_exhausted_degraded"] };
  }
  return { ok: false, reasons: [...reasons, "no_healthy_candidate"], onExhausted };
}

export type BudgetDecision =
  | { readonly ok: true; readonly activeDurationMs: number }
  | { readonly ok: false; readonly code: "active_duration_exceeded" | "cost_exceeded"; readonly message: string };

/** Hard caps; human gate waiting time is excluded from the duration budget. */
export function checkBudget(input: {
  readonly policy: GlobalPolicy; readonly run: WorkflowRunRecord; readonly nowMs: number;
}): BudgetDecision {
  const duration = activeDurationMs(input.run, input.nowMs);
  const limitMs = input.policy.maxActiveDurationMin * 60_000;
  if (duration > limitMs) {
    return { ok: false, code: "active_duration_exceeded", message: `active duration ${duration}ms exceeds ${limitMs}ms` };
  }
  if (input.run.spentUsd > input.policy.maxCostUsd) {
    return { ok: false, code: "cost_exceeded", message: `spend $${input.run.spentUsd} exceeds $${input.policy.maxCostUsd}` };
  }
  return { ok: true, activeDurationMs: duration };
}
