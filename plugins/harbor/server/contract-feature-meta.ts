/**
 * The `featureMeta` RPC contract (brief, refs, decisions, and the live state:
 * notes, questions, planned tasks). Split out of `contract.ts` for source shape.
 */
import { z } from "zod";
import {
  featureBriefInputSchema,
  featureBriefSchema,
  featureDecisionInputSchema,
  featureDecisionSchema,
  featureIdSchema,
  featureLiveStateSchema,
  featureMetaSchema,
  featureNoteSchema,
  featureQuestionSchema,
  featureRefInputSchema,
  featureRefSchema,
  featureTaskInputSchema,
  featureTaskSchema,
} from "../lib/schemas/feature.ts";

export const featureMetaContract = {
    input: z.discriminatedUnion("action", [
      z.object({ action: z.literal("get"), featureId: featureIdSchema }),
      z.object({
        action: z.literal("updateBrief"),
        featureId: featureIdSchema,
        brief: featureBriefInputSchema,
      }),
      z.object({
        action: z.literal("addExternalLink"),
        featureId: featureIdSchema,
        ref: featureRefInputSchema,
      }),
      z.object({
        action: z.literal("removeExternalLink"),
        featureId: featureIdSchema,
        refId: z.string().min(1),
      }),
      z.object({ action: z.literal("addDecision"), ...featureDecisionInputSchema.shape }),
      z.object({
        action: z.literal("confirmDecision"),
        featureId: featureIdSchema,
        decisionId: z.string().min(1),
      }),
      z.object({
        action: z.literal("deleteDecisionDraft"),
        featureId: featureIdSchema,
        decisionId: z.string().min(1),
      }),
      z.object({ action: z.literal("getState"), featureId: featureIdSchema }),
      z.object({
        action: z.literal("addNote"),
        featureId: featureIdSchema,
        kind: z.enum(["progress", "handoff", "blocker", "finding"]).default("progress"),
        body: z.string().trim().min(1).max(600),
      }),
      z.object({
        action: z.literal("askQuestion"),
        featureId: featureIdSchema,
        question: z.string().trim().min(1).max(300),
        context: z.string().max(600).optional(),
      }),
      z.object({
        action: z.literal("answerQuestion"),
        featureId: featureIdSchema,
        questionId: z.string().min(1),
        answer: z.string().trim().min(1).max(2_000),
      }),
      z.object({
        action: z.literal("setPlan"),
        featureId: featureIdSchema,
        tasks: z.array(featureTaskInputSchema).min(1).max(12),
      }),
      z.object({
        action: z.literal("setTaskStatus"),
        featureId: featureIdSchema,
        taskId: z.string().min(1),
        status: z.enum(["suggested", "dispatched", "done", "dropped"]),
      }),
      z.object({
        action: z.literal("dispatchTask"),
        featureId: featureIdSchema,
        taskId: z.string().min(1),
      }),
    ]),
    output: z.union([
      featureMetaSchema,
      z.object({ brief: featureBriefSchema }),
      z.object({ ref: featureRefSchema }),
      z.object({ decision: featureDecisionSchema }),
      z.object({ ok: z.boolean() }),
      z.object({ state: featureLiveStateSchema }),
      z.object({ note: featureNoteSchema }),
      z.object({ question: featureQuestionSchema }),
      z.object({ tasks: z.array(featureTaskSchema).readonly() }),
      z.object({ task: featureTaskSchema }),
      z.object({ threadId: z.string() }),
    ]),
  };
