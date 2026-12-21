import { z } from "zod";
import {
  GitCommitShaSchema,
  SessionIdSchema,
  Sha256HexSchema,
  VerifyTreeInvariantResultSchema,
  WorktreeIdSchema,
} from "../belay-core/domain/index.ts";
import { BelayWorktreeViewSchema } from "./bb-domain.ts";
import { BelayTargetFields, defineBelayAction } from "./rpc-schema-primitives.ts";

/** Standard workspace mutation RPC action specs (split from rpc-schemas-ops for file budget). */
export const BELAY_WORKSPACE_MUTATION_ACTIONS = {
  "workspace.checkpoint": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      label: z.string().trim().min(1).max(200).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      checkpointId: z.string(),
      refName: z.string(),
      sha: GitCommitShaSchema,
      label: z.string(),
      createdAt: z.number().int().nonnegative(),
    }),
    access: "standard",
    retryable: false,
    summary: "Create a non-mutating checkpoint commit under refs/belay/checkpoints",
  }),
  "workspace.rollback": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      targetSha: GitCommitShaSchema.optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ headSha: GitCommitShaSchema }),
    access: "standard",
    retryable: false,
    summary: "Rollback HEAD to a recorded checkpoint or ancestor commit",
  }),
  "workspace.verify_tree": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      expectedTreeSha: GitCommitShaSchema,
      expectedTreeContentDigest: Sha256HexSchema.optional(),
      ...BelayTargetFields,
    }),
    output: VerifyTreeInvariantResultSchema,
    access: "standard",
    retryable: true,
    summary: "Verify a clean working tree matches an expected tree SHA and optional content digest",
  }),
  "workspace.worktree_cleanup": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      worktreeId: WorktreeIdSchema,
      deleteBranch: z.boolean().optional(),
      force: z.boolean().optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      worktree: BelayWorktreeViewSchema,
      cleaned: z.boolean(),
      branchDeleted: z.boolean(),
    }),
    access: "standard",
    retryable: false,
    summary: "Clean up a managed slice worktree and optionally delete its branch",
  }),
} as const;
