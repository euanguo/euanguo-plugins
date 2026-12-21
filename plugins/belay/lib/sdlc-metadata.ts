/** Six canonical application-layer SDLC stages with strict whitelist parsing. */
export const SDLC_STAGES = ["plan", "implement", "verify", "review", "release", "retro"] as const;
export type SdlcStage = (typeof SDLC_STAGES)[number];

export const SDLC_STAGE_LABELS: Readonly<Record<SdlcStage, string>> = {
  plan: "规划",
  implement: "实现",
  verify: "验证",
  review: "盲审",
  release: "发布",
  retro: "复盘",
};

export const SDLC_INVOCATIONS = ["auto", "explicit", "hook"] as const;
export type SdlcInvocation = (typeof SDLC_INVOCATIONS)[number];

export const SDLC_STRICTNESSES = ["advisory", "guarded", "strict"] as const;
export type SdlcStrictness = (typeof SDLC_STRICTNESSES)[number];

export interface SkillSdlcMetadata {
  readonly stages: readonly SdlcStage[];
  readonly displayStage: string;
  readonly invocation: SdlcInvocation | "unknown";
  readonly strictness: SdlcStrictness | "unknown";
}

const STAGE_SET: ReadonlySet<string> = new Set(SDLC_STAGES);
const INVOCATION_SET: ReadonlySet<string> = new Set(SDLC_INVOCATIONS);
const STRICTNESS_SET: ReadonlySet<string> = new Set(SDLC_STRICTNESSES);

function defaults(): SkillSdlcMetadata {
  return {
    stages: [],
    displayStage: "anytime",
    invocation: "unknown",
    strictness: "unknown",
  };
}

/**
 * Strict whitelist parser for advisory agentskills.io `frontmatter.metadata`.
 * ANY malformed, non-object, non-string, or out-of-whitelist value degrades
 * cleanly to `stages: []` (`displayStage: "anytime"`) and `unknown` enums; it never throws.
 */
export function parseSkillSdlcMetadata(metadata: unknown): SkillSdlcMetadata {
  try {
    if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
      return defaults();
    }
    const record = metadata as Record<string, unknown>;
    const stageValue = record["sdlcStage"];
    let stages: SdlcStage[] = [];
    if (stageValue !== undefined) {
      if (typeof stageValue !== "string") return defaults();
      const tokens = stageValue
        .split(",")
        .map((token) => token.trim())
        .filter((token) => token.length > 0);
      if (tokens.length === 0 || !tokens.every((token) => STAGE_SET.has(token))) {
        return defaults();
      }
      stages = [...new Set(tokens as SdlcStage[])];
    }
    const invocationValue = record["invocation"];
    let invocation: SdlcInvocation | "unknown" = "unknown";
    if (invocationValue !== undefined) {
      if (typeof invocationValue !== "string") return defaults();
      const normalized = invocationValue.trim();
      if (!INVOCATION_SET.has(normalized)) return defaults();
      invocation = normalized as SdlcInvocation;
    }
    const strictnessValue = record["strictness"];
    let strictness: SdlcStrictness | "unknown" = "unknown";
    if (strictnessValue !== undefined) {
      if (typeof strictnessValue !== "string") return defaults();
      const normalized = strictnessValue.trim();
      if (!STRICTNESS_SET.has(normalized)) return defaults();
      strictness = normalized as SdlcStrictness;
    }
    return {
      stages,
      displayStage: stages.length > 0 ? stages.join(",") : "anytime",
      invocation,
      strictness,
    };
  } catch {
    return defaults();
  }
}
