import { z } from "zod";

/**
 * Layer 0 lexical identifiers.
 *
 * These live apart from the graph IR so the condition AST can name nodes
 * without importing the node schemas (which import the condition AST).
 */

/** Stable node id: lowercase start, then lowercase letters, digits, `-`, `_`. */
export const NODE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/u;

export const NodeIdSchema = z
  .string()
  .regex(
    NODE_ID_PATTERN,
    "node id must match ^[a-z][a-z0-9_-]{0,47}$",
  );

export type NodeId = z.infer<typeof NodeIdSchema>;

/** Capability profile id, e.g. `coder_fast`, `reviewer_strong`. */
export const CapabilityProfileIdSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{0,47}$/u,
    "capability profile id must match ^[a-z][a-z0-9_]{0,47}$",
  );

export type CapabilityProfileId = z.infer<typeof CapabilityProfileIdSchema>;

/** Preset id shared by the four physical scopes and dynamic drafts. */
export const PresetIdSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]{0,63}$/u,
    "preset id must match ^[a-z0-9][a-z0-9._-]{0,63}$",
  );

export type PresetId = z.infer<typeof PresetIdSchema>;

/** Run id printed by `bb workflow-harness run status`. */
export const RunIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u, "run id must be lowercase alphanumeric");

export type RunId = z.infer<typeof RunIdSchema>;

/** Artifact kind: `finding`, `review_verdict`, `wave_plan`, and friends. */
export const ArtifactKindSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{0,63}$/u,
    "artifact kind must be lowercase snake case",
  );

export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

/** Opaque artifact / execution id minted by the store. */
export const OpaqueIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/u, "opaque id");

export type OpaqueId = z.infer<typeof OpaqueIdSchema>;
