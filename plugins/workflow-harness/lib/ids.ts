import { z } from "zod";

/** Layer 0 lexical identifiers shared by domain contracts, kernel, server, and host. */

export const STORE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/u;

export const SessionIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u, "session id must be lowercase alphanumeric");
export type SessionId = z.infer<typeof SessionIdSchema>;

/** Kept for `host/` git/gate/worktree compatibility; session ids (`ses_*`) satisfy it directly. */
export const RunIdSchema = SessionIdSchema;
export type RunId = z.infer<typeof RunIdSchema>;

export const PlaybookIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "playbook id must match ^[a-z0-9][a-z0-9._-]{0,63}$");
export type PlaybookId = z.infer<typeof PlaybookIdSchema>;

/** Kept for `lib/host-schemas.ts` repo preset compatibility. */
export const PresetIdSchema = PlaybookIdSchema;
export type PresetId = PlaybookId;

export const SkillPackIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,47}$/u, "skill pack id must match ^[a-z][a-z0-9_-]{0,47}$");
export type SkillPackId = z.infer<typeof SkillPackIdSchema>;

export const PhaseIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,47}$/u, "phase id must match ^[a-z][a-z0-9_-]{0,47}$");
export type PhaseId = z.infer<typeof PhaseIdSchema>;

export const CapabilityProfileIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,47}$/u, "capability profile id must match ^[a-z][a-z0-9_]{0,47}$");
export type CapabilityProfileId = z.infer<typeof CapabilityProfileIdSchema>;

export const OpaqueIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/u, "opaque id");
export type OpaqueId = z.infer<typeof OpaqueIdSchema>;

export const SeatKeySchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u, "seat key must be lowercase alphanumeric");
export type SeatKey = z.infer<typeof SeatKeySchema>;
