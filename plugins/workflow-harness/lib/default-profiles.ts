import defaultProfiles from "../presets/default-profiles.json" with { type: "json" };
import { CapabilityProfileSchema, type CapabilityProfile } from "./domain-types.ts";

/** Built-in capability profiles seeded into `wh_config` when absent. */
export const DEFAULT_CAPABILITY_PROFILES: readonly CapabilityProfile[] =
  CapabilityProfileSchema.array().parse(defaultProfiles);

export const DEFAULT_PROFILE_IDS: readonly string[] = DEFAULT_CAPABILITY_PROFILES.map(
  (profile) => profile.id,
);
