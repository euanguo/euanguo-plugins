import {
  SDLC_STAGES,
  SDLC_STAGE_LABELS,
  parseSkillSdlcMetadata,
  type SdlcStage,
} from "../lib/sdlc-metadata.ts";

export {
  SDLC_STAGES,
  SDLC_STAGE_LABELS,
  parseSkillSdlcMetadata,
} from "../lib/sdlc-metadata.ts";
export type {
  SdlcInvocation,
  SdlcStrictness,
  SdlcStage,
  SkillSdlcMetadata,
} from "../lib/sdlc-metadata.ts";

export interface SdlcCoverageSkill {
  readonly name: string;
  readonly frontmatter?: { readonly metadata?: unknown } | undefined;
}

export interface SdlcStageCoverage {
  readonly stage: SdlcStage;
  readonly label: string;
  readonly skills: readonly string[];
  readonly count: number;
  readonly covered: boolean;
}

export interface SdlcCoverage {
  readonly stages: readonly SdlcStageCoverage[];
  readonly coveredCount: number;
  readonly gapStages: readonly SdlcStage[];
  readonly anytimeCount: number;
}

/** Pure 6-stage SDLC coverage reducer over declared `metadata.sdlcStage` values. */
export function computeSdlcCoverage(skills: readonly SdlcCoverageSkill[]): SdlcCoverage {
  const buckets = new Map<SdlcStage, string[]>(SDLC_STAGES.map((stage) => [stage, []]));
  let anytimeCount = 0;
  for (const skill of skills) {
    const parsed = parseSkillSdlcMetadata(skill.frontmatter?.metadata);
    if (parsed.stages.length === 0) {
      anytimeCount += 1;
      continue;
    }
    for (const stage of parsed.stages) {
      buckets.get(stage)?.push(skill.name);
    }
  }
  const stages = SDLC_STAGES.map((stage) => {
    const names = buckets.get(stage) ?? [];
    return {
      stage,
      label: SDLC_STAGE_LABELS[stage],
      skills: names,
      count: names.length,
      covered: names.length > 0,
    } satisfies SdlcStageCoverage;
  });
  return {
    stages,
    coveredCount: stages.filter((entry) => entry.covered).length,
    gapStages: stages.filter((entry) => !entry.covered).map((entry) => entry.stage),
    anytimeCount,
  };
}
