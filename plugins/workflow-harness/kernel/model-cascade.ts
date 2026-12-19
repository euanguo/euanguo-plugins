import { z } from "zod";
import type { CapabilityProfile, ModelCandidate } from "../lib/domain-types.ts";

/** Pure heterogeneous seat selection and cooldown-aware cascade selector. */

export const CooldownRecordSchema = z.strictObject({
  providerId: z.string().min(1).max(120),
  model: z.string().min(1).max(200),
  quotaPoolKey: z.string().min(1).max(120).optional(),
  untilMs: z.number().int().nonnegative(),
  reason: z.string().max(500),
});
export type CooldownRecord = z.infer<typeof CooldownRecordSchema>;

export const COOLDOWN_CONFIG_KEY = "broker.cooldowns";
export const FAILURE_COOLDOWN_MS = 5 * 60_000;

const VENDOR_RULES: readonly (readonly [RegExp, string])[] = [
  [/(claude|anthropic|sonnet|opus|haiku)/u, "anthropic"],
  [/(gemini|google|antigravity|hydrogen|neon|helium|gemma)/u, "google"],
  [/(gpt-|o1|o3|o4|codex|openai)/u, "openai"],
  [/deepseek/u, "deepseek"],
  [/(grok|xai)/u, "xai"],
  [/qwen/u, "qwen"],
  [/(kimi|moonshot)/u, "moonshot"],
  [/(glm|zhipu)/u, "zhipu"],
  [/(mistral|devstral|codestral)/u, "mistral"],
  [/llama/u, "meta"],
];

export function inferVendorFamily(providerId: string, model: string): string {
  const combined = `${providerId} ${model}`.toLowerCase();
  for (const [pattern, family] of VENDOR_RULES) {
    if (pattern.test(combined)) return family;
  }
  return providerId.trim().toLowerCase() || "unknown";
}

export function isCandidateCooling(input: {
  readonly candidate: ModelCandidate;
  readonly poolKey: string | null;
  readonly cooldowns: readonly CooldownRecord[];
  readonly nowMs: number;
}): CooldownRecord | null {
  for (const record of input.cooldowns) {
    if (record.untilMs <= input.nowMs) continue;
    const sameModel =
      record.providerId === input.candidate.providerId && record.model === input.candidate.model;
    const samePool = input.poolKey !== null && record.quotaPoolKey === input.poolKey;
    if (sameModel || samePool) return record;
  }
  return null;
}

export type HeterogeneityMode = "prefer" | "require" | "none";

export interface SeatSelectionInput {
  readonly profile: CapabilityProfile;
  readonly heterogeneity: HeterogeneityMode;
  readonly usedVendors: readonly string[];
  readonly excludedCandidates?: readonly ModelCandidate[];
  readonly cooldowns: readonly CooldownRecord[];
  readonly nowMs: number;
}

export type SeatSelectionResult =
  | {
    readonly ok: true;
    readonly candidate: ModelCandidate;
    readonly vendorFamily: string;
    readonly degraded: boolean;
    readonly reasons: readonly string[];
  }
  | { readonly ok: false; readonly reasons: readonly string[] };

function sameCandidate(a: ModelCandidate, b: ModelCandidate): boolean {
  return a.providerId === b.providerId && a.model === b.model;
}

export function selectSeatModel(input: SeatSelectionInput): SeatSelectionResult {
  const used = new Set(input.usedVendors);
  const excluded = input.excludedCandidates ?? [];
  const poolKey = input.profile.quotaPoolKey ?? null;
  const reasons: string[] = [];
  const healthy: { candidate: ModelCandidate; vendor: string }[] = [];

  for (const candidate of input.profile.modelCascade) {
    if (excluded.some((skip) => sameCandidate(skip, candidate))) {
      reasons.push(`${candidate.providerId}/${candidate.model} excluded`);
      continue;
    }
    const cooling = isCandidateCooling({ candidate, poolKey, cooldowns: input.cooldowns, nowMs: input.nowMs });
    if (cooling) {
      reasons.push(`${candidate.providerId}/${candidate.model} cooling: ${cooling.reason}`);
      continue;
    }
    healthy.push({ candidate, vendor: inferVendorFamily(candidate.providerId, candidate.model) });
  }

  if (healthy.length === 0) {
    return { ok: false, reasons: [...reasons, "no_healthy_candidate"] };
  }

  if (input.heterogeneity === "none") {
    const first = healthy[0]!;
    return { ok: true, candidate: first.candidate, vendorFamily: first.vendor, degraded: false, reasons };
  }

  const distinct = healthy.find((entry) => !used.has(entry.vendor));
  if (distinct) {
    return { ok: true, candidate: distinct.candidate, vendorFamily: distinct.vendor, degraded: false, reasons };
  }

  if (input.heterogeneity === "require") {
    return { ok: false, reasons: [...reasons, "heterogeneity_exhausted"] };
  }

  const fallback = healthy[0]!;
  return {
    ok: true,
    candidate: fallback.candidate,
    vendorFamily: fallback.vendor,
    degraded: true,
    reasons: [...reasons, "heterogeneity_exhausted_degraded"],
  };
}

export interface SeatAssignment {
  readonly seatKey: string;
  readonly candidate: ModelCandidate;
  readonly vendorFamily: string;
  readonly degraded: boolean;
  readonly reasons: readonly string[];
}

export function assignHeterogeneousSeats(input: {
  readonly seatKeys: readonly string[];
  readonly profile: CapabilityProfile;
  readonly heterogeneity: HeterogeneityMode;
  readonly cooldowns: readonly CooldownRecord[];
  readonly nowMs: number;
  readonly override?: {
    readonly providerId?: string;
    readonly model: string;
    readonly reasoningLevel?: ModelCandidate["reasoningLevel"];
  };
}): { readonly ok: true; readonly seats: SeatAssignment[] } | { readonly ok: false; readonly reasons: readonly string[] } {
  if (input.override) {
    const candidate: ModelCandidate = {
      providerId: input.override.providerId ?? input.profile.modelCascade[0]?.providerId ?? "default",
      model: input.override.model,
      ...(input.override.reasoningLevel ? { reasoningLevel: input.override.reasoningLevel } : {}),
    };
    const vendor = inferVendorFamily(candidate.providerId, candidate.model);
    return {
      ok: true,
      seats: input.seatKeys.map((seatKey, index) => ({
        seatKey,
        candidate,
        vendorFamily: vendor,
        degraded: index > 0 && input.heterogeneity !== "none",
        reasons: index > 0 && input.heterogeneity !== "none" ? ["explicit_model_override"] : [],
      })),
    };
  }

  const usedVendors: string[] = [];
  const seats: SeatAssignment[] = [];
  for (const seatKey of input.seatKeys) {
    const picked = selectSeatModel({
      profile: input.profile,
      heterogeneity: input.heterogeneity,
      usedVendors,
      cooldowns: input.cooldowns,
      nowMs: input.nowMs,
    });
    if (!picked.ok) return { ok: false, reasons: picked.reasons };
    usedVendors.push(picked.vendorFamily);
    seats.push({ seatKey, candidate: picked.candidate, vendorFamily: picked.vendorFamily, degraded: picked.degraded, reasons: picked.reasons });
  }
  return { ok: true, seats };
}
