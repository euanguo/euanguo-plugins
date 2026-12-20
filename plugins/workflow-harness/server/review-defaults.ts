import type { HeterogeneityMode } from "../kernel/model-cascade.ts";
import type { BlockingSeverity } from "../lib/domain-types.ts";
import type { PlaybookPhase } from "../lib/playbook.ts";
import { DEFAULT_SEATS } from "./review-helpers.ts";
import type { SkillPackStore } from "./skill-pack-store.ts";

/** Pure review start defaults derived from the active playbook phase and caller overrides. */

export interface ReviewStartOverrides {
  readonly seats?: readonly string[] | undefined;
  readonly profile?: string | undefined;
  readonly heterogeneity?: HeterogeneityMode | undefined;
  readonly minBlockingSeverity?: BlockingSeverity | undefined;
  readonly skills?: readonly string[] | undefined;
}

export function resolveReviewStartOptions(
  activePhase: PlaybookPhase | null,
  input: ReviewStartOverrides,
): {
  readonly requestedSeats: readonly string[];
  readonly profileId: string;
  readonly heterogeneity: HeterogeneityMode;
  readonly minBlockingSeverity: BlockingSeverity;
} {
  const preset = activePhase?.reviewPreset;
  const requestedSeats = input.seats && input.seats.length > 0
    ? input.seats
    : preset?.seats && preset.seats.length > 0
      ? preset.seats
      : DEFAULT_SEATS;
  return {
    requestedSeats,
    profileId: input.profile ?? preset?.profile ?? "reviewer_strong",
    heterogeneity: input.heterogeneity ?? preset?.heterogeneity ?? "prefer",
    minBlockingSeverity: input.minBlockingSeverity ?? preset?.minBlockingSeverity ?? "P1",
  };
}

export async function resolveReviewSkillNames(input: {
  readonly skillPackStore?: SkillPackStore | undefined;
  readonly projectKey: string;
  readonly repoPath: string;
  readonly hostId?: string | undefined;
  readonly packId?: string | undefined;
  readonly profileSkills: readonly string[];
  readonly extraSkills?: readonly string[] | undefined;
}): Promise<readonly string[]> {
  const packSkills: string[] = [];
  if (input.packId && input.skillPackStore) {
    const packs = await input.skillPackStore.list(input.projectKey, input.repoPath, input.hostId).catch(() => []);
    const pack = packs.find((entry) => entry.id === input.packId);
    if (pack) packSkills.push(...pack.spec.skills);
  }
  return [...new Set([
    ...input.profileSkills,
    ...packSkills,
    ...(input.extraSkills ?? []),
  ])];
}
