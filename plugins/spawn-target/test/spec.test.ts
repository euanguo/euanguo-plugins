import { describe, expect, it } from "vitest";
import {
  pickPreferredEffort,
  pickPreferredServiceTier,
  rankModelsByHistory,
  rankProvidersByHistory,
  searchCatalogModels,
  searchSpawnTargets,
} from "../lib/catalog-search.ts";
import {
  buildSpawnCliCommandHint,
  buildSpawnContextBlock,
  decodeSpawnTargetItemId,
  encodeSpawnTargetItemId,
  formatModelShortName,
  formatSpawnPillLabel,
  type CatalogProviderEntry,
  type RecentSpawnTarget,
  type SpawnPreset,
} from "../lib/target-spec.ts";

const SAMPLE_PROVIDERS: CatalogProviderEntry[] = [
  {
    id: "codex",
    displayName: "Codex",
    available: true,
    supportsServiceTier: true,
    fallbackReasoningLevels: [{ id: "low" }, { id: "medium" }, { id: "high" }],
    fallbackServiceTiers: [{ id: "default" }, { id: "fast" }],
    modelLoadError: null,
    models: [
      {
        id: "auto/gpt-6.1-sol",
        model: "auto/gpt-6.1-sol",
        displayName: "GPT-6.1 Sol",
        description: "Balanced coding model",
        isDefault: true,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [
          { id: "low" },
          { id: "medium" },
          { id: "high" },
          { id: "xhigh" },
        ],
        supportedServiceTiers: [
          { id: "default" },
          { id: "fast" },
          { id: "ultrafast" },
        ],
      },
      {
        id: "group/gpt-6.1-sol-alpha",
        model: "group/gpt-6.1-sol-alpha",
        displayName: "gpt-6.1-sol-alpha",
        description: "Channel model",
        isDefault: false,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [{ id: "medium" }, { id: "high" }],
        supportedServiceTiers: [],
      },
    ],
  },
  {
    id: "antigravity-pro",
    displayName: "Antigravity Pro",
    available: true,
    supportsServiceTier: false,
    fallbackReasoningLevels: [{ id: "high" }],
    fallbackServiceTiers: [],
    modelLoadError: null,
    models: [
      {
        id: "gemini-4-neon",
        model: "gemini-4-neon",
        displayName: "Gemini 4 Neon",
        description: "Deep reasoning model",
        isDefault: true,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [
          { id: "low" },
          { id: "medium" },
          { id: "high" },
          { id: "xhigh" },
        ],
        supportedServiceTiers: [],
      },
      {
        id: "gemini-4-hydrogen",
        model: "gemini-4-hydrogen",
        displayName: "Gemini 4 Hydrogen",
        description: "Balanced model",
        isDefault: false,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [
          { id: "low" },
          { id: "medium" },
          { id: "high" },
          { id: "xhigh" },
        ],
        supportedServiceTiers: [],
      },
      {
        id: "gemini-4-carbon",
        model: "gemini-4-carbon",
        displayName: "Gemini 4 Carbon",
        description: "No explicit effort ladder",
        isDefault: false,
        defaultReasoningEffort: null,
        supportedReasoningEfforts: [],
        supportedServiceTiers: [],
      },
    ],
  },
  {
    id: "pi",
    displayName: "Pi",
    available: true,
    supportsServiceTier: false,
    fallbackReasoningLevels: [{ id: "high" }],
    fallbackServiceTiers: [],
    modelLoadError: null,
    models: [
      {
        id: "magpie/auto/deepseek-v4.1-flash",
        model: "magpie/auto/deepseek-v4.1-flash",
        displayName: "DeepSeek V4.1 Flash",
        description: "Fast reasoning",
        isDefault: true,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [{ id: "low" }, { id: "high" }, { id: "max" }],
        supportedServiceTiers: [],
      },
    ],
  },
];

describe("target-spec encoding and formatting", () => {
  it("round-trips complex model ids without colons in wire itemId", () => {
    const spec = {
      providerId: "acp-hermes-agent",
      model: "custom:magpie:auto/deepseek-v4.1-flash[1m]",
      reasoningLevel: "xhigh",
      serviceTier: "fast",
    };
    const encoded = encodeSpawnTargetItemId(spec);
    expect(encoded).not.toContain(":");
    expect(decodeSpawnTargetItemId(encoded)).toEqual({
      providerId: "acp-hermes-agent",
      model: "custom:magpie:auto/deepseek-v4.1-flash[1m]",
      reasoningLevel: "xhigh",
      serviceTier: "fast",
    });
  });

  it("drops default serviceTier and rejects malformed itemIds", () => {
    const encoded = encodeSpawnTargetItemId({
      providerId: "codex",
      model: "auto/gpt-6.1-sol",
      reasoningLevel: "high",
      serviceTier: "default",
    });
    expect(decodeSpawnTargetItemId(encoded)?.serviceTier).toBeNull();
    expect(decodeSpawnTargetItemId("invalid-id")).toBeNull();
    expect(decodeSpawnTargetItemId("st1_***")).toBeNull();
  });

  it("condenses routing prefixes while preserving variant markers", () => {
    expect(formatModelShortName("magpie/auto/gpt-6.1-sol")).toBe("gpt-6.1-sol");
    expect(
      formatModelShortName("custom:magpie:auto/deepseek-v4.1-flash[1m]"),
    ).toBe("deepseek-v4.1-flash[1m]");
    expect(formatModelShortName("magpie/channel-a/gpt-6.1-sol")).toBe(
      "channel-a/gpt-6.1-sol",
    );
    expect(
      formatSpawnPillLabel({
        providerId: "codex",
        model: "auto/gpt-6.1-sol",
        reasoningLevel: "xhigh",
        serviceTier: "fast",
      }),
    ).toBe("codex · gpt-6.1-sol · xhigh · fast");
  });

  it("builds safe CLI hints and explicit anti-fallback contracts", () => {
    const spec = {
      providerId: "claude-code",
      model: "auto/deepseek-v4.1-flash[1m]",
      reasoningLevel: "high",
      serviceTier: null,
    };
    expect(buildSpawnCliCommandHint(spec)).toBe(
      "bb thread spawn --parent-self --provider claude-code --model 'auto/deepseek-v4.1-flash[1m]' --reasoning-level high --prompt-file -",
    );
    const context = buildSpawnContextBlock(spec, {
      strictChildSpawn: true,
      includeNativeTool: true,
    });
    expect(context).toContain("spawn_configured_thread");
    expect(context).toContain("Do NOT substitute");
    expect(context).toContain("providerId: claude-code");
  });
});

describe("catalog-search", () => {
  const presets: SpawnPreset[] = [
    {
      id: "stp_1",
      alias: "sol",
      label: "Primary coder",
      pinnedAt: "2026-01-01T00:00:00.000Z",
      spec: {
        providerId: "codex",
        model: "auto/gpt-6.1-sol",
        reasoningLevel: "xhigh",
      },
    },
  ];
  const recents: RecentSpawnTarget[] = [
    {
      spec: {
        providerId: "antigravity-pro",
        model: "gemini-4-neon",
        reasoningLevel: "high",
      },
      usedAt: "2026-01-02T00:00:00.000Z",
      count: 3,
    },
  ];

  it("caps empty-query results and prioritizes pinned -> recent -> defaults", () => {
    const items = searchSpawnTargets({
      providers: SAMPLE_PROVIDERS,
      presets,
      recents,
      query: "",
      limit: 10,
    });
    expect(items.length).toBeLessThanOrEqual(10);
    expect(items[0]?.kind).toBe("preset");
    expect(items[1]?.kind).toBe("recent");
    expect(items.some((item) => item.kind === "default")).toBe(true);
  });

  it("matches multi-token shorthand queries including service tier", () => {
    const items = searchSpawnTargets({
      providers: SAMPLE_PROVIDERS,
      presets,
      recents,
      query: "codex sol xh uf",
      limit: 12,
    });
    expect(items[0]?.spec).toMatchObject({
      providerId: "codex",
      model: "auto/gpt-6.1-sol",
      reasoningLevel: "xhigh",
      serviceTier: "ultrafast",
    });

    const agyHits = searchSpawnTargets({
      providers: SAMPLE_PROVIDERS,
      presets,
      recents,
      query: "agy neon h",
      limit: 12,
    });
    expect(agyHits[0]?.spec).toMatchObject({
      providerId: "antigravity-pro",
      model: "gemini-4-neon",
      reasoningLevel: "high",
    });

    const agyMediumHits = searchSpawnTargets({
      providers: SAMPLE_PROVIDERS,
      presets,
      recents,
      query: "agy neon m",
      limit: 12,
    });
    expect(agyMediumHits[0]?.spec).toMatchObject({
      providerId: "antigravity-pro",
      model: "gemini-4-neon",
      reasoningLevel: "medium",
    });

    // Pure dynamic glued subsequence matching (no hardcoded aliases)
    const gluedAgyHy = searchSpawnTargets({
      providers: SAMPLE_PROVIDERS,
      presets,
      recents,
      query: "agyhy",
      limit: 12,
    });
    expect(gluedAgyHy[0]?.spec).toMatchObject({
      providerId: "antigravity-pro",
      model: "gemini-4-hydrogen",
    });

    const gluedCxSolXh = searchSpawnTargets({
      providers: SAMPLE_PROVIDERS,
      presets,
      recents,
      query: "cxsolxh",
      limit: 12,
    });
    expect(gluedCxSolXh[0]?.spec).toMatchObject({
      providerId: "codex",
      model: "auto/gpt-6.1-sol",
      reasoningLevel: "xhigh",
    });

    const gluedAgyNeonH = searchSpawnTargets({
      providers: SAMPLE_PROVIDERS,
      presets,
      recents,
      query: "agyneonh",
      limit: 12,
    });
    expect(gluedAgyNeonH[0]?.spec).toMatchObject({
      providerId: "antigravity-pro",
      model: "gemini-4-neon",
      reasoningLevel: "high",
    });
  });

  it("handles models with empty supportedReasoningEfforts without inventing efforts", () => {
    const hits = searchCatalogModels(SAMPLE_PROVIDERS, "carbon");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.model.model).toBe("gemini-4-carbon");
    expect(hits[0]?.matchedReasoningLevel).toBeNull();
  });

  it("boosts popup search, 3-pane ordering, and preferred tier via presets and recency+frequency", () => {
    const richRecents: RecentSpawnTarget[] = [
      {
        spec: {
          providerId: "antigravity-pro",
          model: "gemini-4-neon",
          reasoningLevel: "medium",
        },
        usedAt: "2026-01-03T00:00:00.000Z",
        count: 1,
      },
      {
        spec: {
          providerId: "codex",
          model: "auto/gpt-6.1-sol",
          reasoningLevel: "xhigh",
          serviceTier: "fast",
        },
        usedAt: "2026-01-02T00:00:00.000Z",
        count: 6,
      },
      {
        spec: {
          providerId: "antigravity-pro",
          model: "gemini-4-hydrogen",
          reasoningLevel: "high",
        },
        usedAt: "2026-01-01T00:00:00.000Z",
        count: 8,
      },
    ];

    const customPresets: SpawnPreset[] = [
      {
        id: "stp_pi",
        alias: "ds",
        pinnedAt: "2026-01-01T00:00:00.000Z",
        spec: {
          providerId: "pi",
          model: "magpie/auto/deepseek-v4.1-flash",
          reasoningLevel: "max",
        },
      },
    ];

    // 1. Cross-provider popup search ranks high-frequency hydrogen ahead of 1-off neon on broad "gemini" query.
    const geminiHits = searchCatalogModels(SAMPLE_PROVIDERS, "gemini", {
      presets: customPresets,
      recents: richRecents,
    });
    expect(geminiHits[0]?.model.model).toBe("gemini-4-hydrogen");
    expect(geminiHits[0]?.isRecent).toBe(true);

    // Exact model match still wins over a pinned/recent boost on another model.
    const exactCarbon = searchCatalogModels(SAMPLE_PROVIDERS, "carbon", {
      presets: customPresets,
      recents: richRecents,
    });
    expect(exactCarbon[0]?.model.model).toBe("gemini-4-carbon");

    // 2. 3-pane ordering floats pinned provider first, then higher combined recency+frequency provider.
    const orderedProviders = rankProvidersByHistory(
      SAMPLE_PROVIDERS,
      customPresets,
      richRecents,
    );
    expect(orderedProviders.map((p) => p.id)).toEqual([
      "pi",
      "antigravity-pro",
      "codex",
    ]);

    const agyProvider = SAMPLE_PROVIDERS[1]!;
    const orderedModels = rankModelsByHistory(
      agyProvider.id,
      agyProvider.models,
      customPresets,
      richRecents,
    );
    expect(orderedModels.map((m) => m.model)).toEqual([
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-4-carbon",
    ]);

    // 3. Preferred effort + serviceTier recover last used non-default tier when still supported.
    const codexProvider = SAMPLE_PROVIDERS[0]!;
    const codexModel = codexProvider.models[0]!;
    expect(pickPreferredEffort(codexProvider, codexModel, richRecents)).toBe(
      "xhigh",
    );
    expect(
      pickPreferredServiceTier(codexProvider, codexModel, richRecents),
    ).toBe("fast");

    // Stale/unsupported tier or explicit "default" falls back to null.
    expect(
      pickPreferredServiceTier(codexProvider, codexModel, [
        {
          spec: {
            providerId: "codex",
            model: "auto/gpt-6.1-sol",
            serviceTier: "nonexistent-tier",
          },
        },
      ]),
    ).toBeNull();
    expect(
      pickPreferredServiceTier(codexProvider, codexModel, [
        {
          spec: {
            providerId: "codex",
            model: "auto/gpt-6.1-sol",
            serviceTier: "default",
          },
        },
      ]),
    ).toBeNull();

    // 4. Mention search also lets high-frequency recent beat 1-off recent on broad query.
    const mentionGemini = searchSpawnTargets({
      providers: SAMPLE_PROVIDERS,
      presets: customPresets,
      recents: richRecents,
      query: "agy",
      limit: 6,
    });
    expect(mentionGemini[0]?.spec.model).toBe("gemini-4-hydrogen");
  });
});
