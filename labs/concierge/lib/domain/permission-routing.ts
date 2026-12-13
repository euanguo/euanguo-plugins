import type {
  PermissionMode,
  ProviderCatalogItemDto,
} from "../schemas/concierge.ts";

export interface SessionOptionLike {
  readonly id: string;
  readonly type: string;
  readonly category?: string | null;
  readonly values?: ReadonlyArray<{ readonly id: string }>;
}

export interface PermissionResolution {
  readonly ok: true;
  readonly permissionMode: PermissionMode;
  readonly sessionOptions: Record<string, string> | null;
}

export interface PermissionRejection {
  readonly ok: false;
  readonly error: string;
}

export function extractSessionModeOption(
  desired: PermissionMode,
  options: readonly SessionOptionLike[] | null | undefined,
): Record<string, string> | null {
  for (const option of options ?? []) {
    if (
      option.type !== "select" ||
      (option.category !== "mode" && option.id !== "mode")
    ) {
      continue;
    }
    if (option.values?.some((v) => v.id === desired)) {
      return { [option.id]: desired };
    }
    if (option.values?.some((v) => v.id === "auto")) {
      return { [option.id]: "auto" };
    }
  }
  return null;
}

/**
 * Resolve permission mode without rejecting full-only providers such as `pi`.
 */
export function resolvePermissionMode(input: {
  readonly providerId: string;
  readonly wanted: PermissionMode;
  readonly supportedModes: readonly string[] | null | undefined;
  readonly sessionOptions?: readonly SessionOptionLike[] | null;
  readonly allowFull?: boolean;
}): PermissionResolution | PermissionRejection {
  const allowFull = input.allowFull ?? true;
  const supported = (input.supportedModes ?? []).filter(
    (m): m is PermissionMode =>
      m === "accept-edits" || m === "auto" || m === "full",
  );

  if (supported.length === 0) {
    const fallbackMode: PermissionMode =
      input.wanted === "full" && !allowFull ? "auto" : input.wanted;
    return {
      ok: true,
      permissionMode: fallbackMode,
      sessionOptions: extractSessionModeOption(
        fallbackMode,
        input.sessionOptions,
      ),
    };
  }

  const effectiveWanted: PermissionMode =
    input.wanted === "full" && !allowFull ? "auto" : input.wanted;

  let chosen: PermissionMode | undefined;
  if (supported.includes(effectiveWanted)) {
    chosen = effectiveWanted;
  } else {
    const preferenceOrder: readonly PermissionMode[] = allowFull
      ? ["auto", "accept-edits", "full"]
      : ["auto", "accept-edits"];
    chosen = preferenceOrder.find((candidate) => supported.includes(candidate));
  }

  if (!chosen) {
    return {
      ok: false,
      error: `Provider "${input.providerId}" supports [${supported.join(", ")}] only, which is disallowed by policy.`,
    };
  }

  return {
    ok: true,
    permissionMode: chosen,
    sessionOptions: extractSessionModeOption(
      input.wanted === "full" && !allowFull ? "auto" : input.wanted,
      input.sessionOptions,
    ),
  };
}

export type WorkerTaskKind =
  | "general"
  | "code"
  | "research"
  | "writing"
  | "judge"
  | "routine";

export interface ModelRef {
  readonly providerId: string;
  readonly model: string | null;
  readonly reasoning?: string | null;
}

export interface ResolvedModelSelection extends ModelRef {
  readonly source:
    | "explicit"
    | "routing_rule"
    | "agent_default"
    | "global_default"
    | "catalog_fallback";
}

/**
 * Unrestricted model router: never locks `code` or `write` tasks to a fixed provider allowlist.
 */
export function resolveWorkerModel(input: {
  readonly taskKind: WorkerTaskKind;
  readonly explicit?: ModelRef | null;
  readonly routingRules?: Partial<Record<WorkerTaskKind, ModelRef>> | null;
  readonly agentDefault?: ModelRef | null;
  readonly globalDefault?: ModelRef | null;
  readonly catalog: readonly ProviderCatalogItemDto[];
  readonly costGuardedProviders?: readonly string[];
}): ResolvedModelSelection | null {
  const isAvailable = (providerId: string): boolean => {
    const entry = input.catalog.find((p) => p.id === providerId);
    return entry ? entry.available : input.catalog.length === 0;
  };

  const candidates: Array<{
    ref: ModelRef | null | undefined;
    source: ResolvedModelSelection["source"];
  }> = [
    { ref: input.explicit, source: "explicit" },
    { ref: input.routingRules?.[input.taskKind], source: "routing_rule" },
    { ref: input.agentDefault, source: "agent_default" },
    { ref: input.globalDefault, source: "global_default" },
  ];

  for (const item of candidates) {
    if (!item.ref?.providerId) continue;
    if (!isAvailable(item.ref.providerId)) continue;
    const cat = input.catalog.find((p) => p.id === item.ref?.providerId);
    const defaultModel =
      cat?.models.find((m) => m.isDefault)?.model ??
      cat?.models[0]?.model ??
      null;
    return {
      providerId: item.ref.providerId,
      model: item.ref.model ?? defaultModel,
      reasoning: item.ref.reasoning ?? null,
      source: item.source,
    };
  }

  const guarded = new Set(input.costGuardedProviders ?? []);
  const firstAvailable =
    input.catalog.find((p) => p.available && !guarded.has(p.id)) ??
    input.catalog.find((p) => p.available);
  if (!firstAvailable) return null;
  const defaultModelObj =
    firstAvailable.models.find((m) => m.isDefault) ?? firstAvailable.models[0];
  return {
    providerId: firstAvailable.id,
    model: defaultModelObj?.model ?? null,
    reasoning: defaultModelObj?.defaultReasoningEffort || null,
    source: "catalog_fallback",
  };
}

/**
 * Filter fallback candidates so expensive providers (`costGuardedProviders`)
 * never enter automatic rate-limit fallback unless explicitly allowed.
 */
export function selectFallbackCandidates(input: {
  readonly currentProviderId: string;
  readonly currentModel: string | null;
  readonly fallbackChain: readonly ModelRef[];
  readonly costGuardedProviders: readonly string[];
  readonly catalog: readonly ProviderCatalogItemDto[];
}): ModelRef[] {
  const guarded = new Set(input.costGuardedProviders);
  return input.fallbackChain.filter((candidate) => {
    if (guarded.has(candidate.providerId)) return false;
    if (
      candidate.providerId === input.currentProviderId &&
      candidate.model === input.currentModel
    ) {
      return false;
    }
    const provider = input.catalog.find((p) => p.id === candidate.providerId);
    return provider ? provider.available : input.catalog.length === 0;
  });
}
