import { z } from "zod";
import { GitCommitShaSchema, SessionIdSchema } from "./ids.ts";

/** First-principles slimming (D5): only two decision kinds. */
export const DECISION_KINDS = ["decision", "experiment"] as const;
export const DecisionKindSchema = z.enum(DECISION_KINDS);
export type DecisionKind = z.infer<typeof DecisionKindSchema>;

export const DECISION_OUTCOMES = ["accepted", "rejected", "reverted", "blocked", "open"] as const;
export const DecisionOutcomeSchema = z.enum(DECISION_OUTCOMES);
export type DecisionOutcome = z.infer<typeof DecisionOutcomeSchema>;

export const REVERSIBILITY_LEVELS = ["two_way", "one_way"] as const;
export const ReversibilitySchema = z.enum(REVERSIBILITY_LEVELS);
export type Reversibility = z.infer<typeof ReversibilitySchema>;

export const DECISION_ACTOR_KINDS = ["agent", "reviewer", "ui_human", "system"] as const;
export const DecisionActorKindSchema = z.enum(DECISION_ACTOR_KINDS);
export type DecisionActorKind = z.infer<typeof DecisionActorKindSchema>;

export const DECISION_EVIDENCE_KINDS = [
  "gate",
  "review",
  "commit",
  "debt",
  "decision",
  "receipt",
  "finding",
  "file",
  "test",
] as const;
export const DecisionEvidenceKindSchema = z.enum(DECISION_EVIDENCE_KINDS);
export type DecisionEvidenceKind = z.infer<typeof DecisionEvidenceKindSchema>;

function isSafeRelativeFileRef(ref: string): boolean {
  if (ref.startsWith("/") || ref.includes("\\") || ref.includes("\0")) return false;
  if (/^[A-Za-z]:/u.test(ref)) return false;
  return !ref.split("/").some((segment) => segment === "..");
}

/** Structured evidence reference replacing the old regex-only string (D5 / P1-10). */
export const DecisionEvidenceRefSchema = z
  .strictObject({
    kind: DecisionEvidenceKindSchema,
    ref: z.string().trim().min(1).max(256),
    sha: GitCommitShaSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "file" && !isSafeRelativeFileRef(value.ref)) {
      ctx.addIssue({
        code: "custom",
        path: ["ref"],
        message: "file evidence ref must be a relative POSIX path without traversal",
      });
    }
  });
export type DecisionEvidenceRef = z.infer<typeof DecisionEvidenceRefSchema>;

export const DecisionIdSchema = z.string().regex(/^dec_[a-z0-9]{6,32}$/u, "expected dec_<id>");
export type DecisionId = z.infer<typeof DecisionIdSchema>;

export const DecisionRecordSchema = z.strictObject({
  decisionId: DecisionIdSchema,
  sessionId: SessionIdSchema,
  seq: z.number().int().min(1),
  kind: DecisionKindSchema,
  outcome: DecisionOutcomeSchema,
  reversibility: ReversibilitySchema,
  actorKind: DecisionActorKindSchema,
  title: z.string().trim().min(1).max(120),
  rationale: z.string().trim().min(4).max(600),
  evidenceRef: DecisionEvidenceRefSchema.nullable(),
  supersedesId: DecisionIdSchema.nullable(),
  headSha: GitCommitShaSchema.nullable(),
  createdAt: z.number().int().nonnegative(),
});
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>;

/**
 * Agent/CLI/MCP write payload. `actorKind` is deliberately absent: it is
 * derived server-side and can never be forged by an agent.
 */
export const DecisionInputSchema = z.strictObject({
  kind: DecisionKindSchema,
  outcome: DecisionOutcomeSchema,
  reversibility: ReversibilitySchema,
  title: z.string().trim().min(1).max(120),
  rationale: z.string().trim().min(4).max(600),
  evidenceRef: DecisionEvidenceRefSchema.nullable().optional(),
  supersedesId: DecisionIdSchema.nullable().optional(),
});
export type DecisionInput = z.infer<typeof DecisionInputSchema>;
