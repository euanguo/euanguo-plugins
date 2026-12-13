import type {
  ConciergeSettingsDto,
  HostSummaryDto,
  ProviderCatalogItemDto,
} from "../schemas/concierge.ts";

export interface ResolvedHostTarget {
  readonly ok: true;
  readonly hostId: string | null;
  readonly hostName: string | null;
  readonly pinned: boolean;
  readonly fallbackUsed: boolean;
}

export interface UnreachablePinnedHost {
  readonly ok: false;
  readonly pinnedHostId: string;
  readonly pinnedHostName: string;
  readonly reason: string;
}

export type HostResolutionResult = ResolvedHostTarget | UnreachablePinnedHost;

export type ModelPresetKind = "fast" | "balanced" | "deep";

export interface ModelPresetSpec {
  readonly id: ModelPresetKind;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly hintZh: string;
  readonly hintEn: string;
}

export const MODEL_PRESET_SPECS: readonly ModelPresetSpec[] = [
  {
    id: "fast",
    labelZh: "日常轻量",
    labelEn: "Fast / Light",
    hintZh: "低延迟日常问答与快查",
    hintEn: "Fast responses for everyday tasks",
  },
  {
    id: "balanced",
    labelZh: "均衡主力",
    labelEn: "Balanced",
    hintZh: "默认旗舰主力路由",
    hintEn: "Default balanced primary routing",
  },
  {
    id: "deep",
    labelZh: "深度思考",
    labelEn: "Deep Think",
    hintZh: "复杂研判与高推理强度",
    hintEn: "Complex analysis with high reasoning",
  },
];

export function isHostOnline(host: HostSummaryDto): boolean {
  return host.status === "connected" && host.phase === "active";
}

export function formatHostRouteLabel(route: {
  readonly kind?: string | null;
  readonly displayName?: string | null;
} | null | undefined): string {
  if (!route) return "direct";
  const display = route.displayName?.trim();
  if (display) {
    return display;
  }
  return route.kind?.trim() || "relay";
}

/**
 * Resolves which enrolled host an assistant turn or worker should run on.
 * Explicit/agent/global pins never silently jump to another machine unless
 * `allowOfflineFallback` is explicitly requested by the user.
 */
export function resolveTargetHost(args: {
  readonly explicitHostId?: string | null;
  readonly agentHostId?: string | null;
  readonly defaultHostId?: string | null;
  readonly hosts: readonly HostSummaryDto[];
  readonly allowOfflineFallback?: boolean;
}): HostResolutionResult {
  const pinnedHostId =
    args.explicitHostId ?? args.agentHostId ?? args.defaultHostId ?? null;
  const onlineHosts = args.hosts.filter(isHostOnline);
  const autoHost =
    onlineHosts.find((h) => h.isLocal) ?? onlineHosts[0] ?? args.hosts[0] ?? null;

  if (!pinnedHostId) {
    return {
      ok: true,
      hostId: autoHost?.id ?? null,
      hostName: autoHost?.name ?? null,
      pinned: false,
      fallbackUsed: false,
    };
  }

  const matched = args.hosts.find((h) => h.id === pinnedHostId) ?? null;
  if (matched && isHostOnline(matched)) {
    return {
      ok: true,
      hostId: matched.id,
      hostName: matched.name,
      pinned: true,
      fallbackUsed: false,
    };
  }

  const fallbackHost =
    onlineHosts.find((h) => h.id !== pinnedHostId && h.isLocal) ??
    onlineHosts.find((h) => h.id !== pinnedHostId) ??
    null;

  if (args.allowOfflineFallback && fallbackHost) {
    return {
      ok: true,
      hostId: fallbackHost.id,
      hostName: fallbackHost.name,
      pinned: false,
      fallbackUsed: true,
    };
  }

  const pinnedHostName = matched?.name ?? pinnedHostId;
  return {
    ok: false,
    pinnedHostId,
    pinnedHostName,
    reason: matched
      ? `Pinned machine "${pinnedHostName}" is currently offline (${matched.status}/${matched.phase}). Switch to another online machine or retry once it reconnects.`
      : `Pinned machine "${pinnedHostId}" was not found among enrolled BB machines.`,
  };
}

function pickReasoningLevel(
  levels: readonly { readonly id: string }[],
  preferredOrder: readonly string[],
  fallback?: string | null,
): string | null {
  for (const candidate of preferredOrder) {
    if (levels.some((l) => l.id === candidate)) {
      return candidate;
    }
  }
  return fallback ?? levels[0]?.id ?? null;
}

/**
 * Resolves a semantic preset (fast/balanced/deep) against live provider catalog
 * entries while respecting `costGuardedProviders` unless no unguarded option exists.
 */
export function resolveModelPresetSelection(args: {
  readonly preset: ModelPresetKind;
  readonly providers: readonly ProviderCatalogItemDto[];
  readonly settings?: Pick<
    ConciergeSettingsDto,
    | "costGuardedProviders"
    | "defaultFrontDeskProvider"
    | "defaultFrontDeskModel"
    | "defaultFrontDeskReasoning"
  >;
}): { providerId: string; model: string; reasoning: string | null } | null {
  const guarded = new Set(
    args.settings?.costGuardedProviders ?? ["antigravity-cli", "antigravity-pro"],
  );
  const available = args.providers.filter(
    (p) => p.available && p.models.length > 0,
  );
  const unguarded = available.filter((p) => !guarded.has(p.id));
  const pool = unguarded.length > 0 ? unguarded : available;
  if (pool.length === 0) return null;

  if (
    args.preset === "balanced" &&
    args.settings?.defaultFrontDeskProvider &&
    args.settings.defaultFrontDeskModel &&
    pool.some((p) => p.id === args.settings?.defaultFrontDeskProvider)
  ) {
    const provider = pool.find(
      (p) => p.id === args.settings?.defaultFrontDeskProvider,
    );
    const matchingModel = provider?.models.find(
      (m) => m.model === args.settings?.defaultFrontDeskModel,
    );
    if (provider && matchingModel) {
      return {
        providerId: provider.id,
        model: matchingModel.model,
        reasoning:
          args.settings.defaultFrontDeskReasoning ??
          matchingModel.defaultReasoningEffort ??
          null,
      };
    }
  }

  const allChoices = pool.flatMap((provider) =>
    provider.models.map((m) => ({ provider, model: m })),
  );

  if (args.preset === "fast") {
    const fastMatch =
      allChoices.find((c) =>
        /deepseek|flash|mini|haiku|fast|lite/iu.test(
          `${c.model.model} ${c.model.displayName}`,
        ),
      ) ?? allChoices[0];
    if (!fastMatch) return null;
    return {
      providerId: fastMatch.provider.id,
      model: fastMatch.model.model,
      reasoning: pickReasoningLevel(
        fastMatch.provider.reasoningLevels,
        ["low", "medium", "minimal"],
        fastMatch.model.defaultReasoningEffort || null,
      ),
    };
  }

  if (args.preset === "deep") {
    const deepMatch =
      allChoices.find((c) =>
        /opus|sonnet|gpt-5|pro|reason|max|r1/iu.test(
          `${c.model.model} ${c.model.displayName}`,
        ),
      ) ??
      allChoices.find((c) => c.model.isDefault) ??
      allChoices[0];
    if (!deepMatch) return null;
    return {
      providerId: deepMatch.provider.id,
      model: deepMatch.model.model,
      reasoning: pickReasoningLevel(
        deepMatch.provider.reasoningLevels,
        ["high", "xhigh", "max", "medium"],
        deepMatch.model.defaultReasoningEffort || null,
      ),
    };
  }

  const balancedMatch =
    allChoices.find((c) => c.model.isDefault) ?? allChoices[0];
  if (!balancedMatch) return null;
  return {
    providerId: balancedMatch.provider.id,
    model: balancedMatch.model.model,
    reasoning:
      balancedMatch.model.defaultReasoningEffort ||
      pickReasoningLevel(balancedMatch.provider.reasoningLevels, ["medium", "high"], null),
  };
}
