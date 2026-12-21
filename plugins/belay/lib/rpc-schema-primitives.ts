import { z } from "zod";
import { LensTagSchema, SeatKeySchema } from "../belay-core/domain/index.ts";

export type BelayActionAccess = "standard" | "ui_only_high_authority";

export interface BelayActionSpec<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType = z.ZodType,
> {
  readonly input: I;
  readonly output: O;
  readonly access: BelayActionAccess;
  readonly retryable: boolean;
  readonly summary: string;
}

export function defineBelayAction<I extends z.ZodType, O extends z.ZodType>(
  spec: BelayActionSpec<I, O>,
): BelayActionSpec<I, O> {
  return spec;
}

export const BelayTargetFields = {
  projectId: z.string().trim().min(1).max(160).optional(),
  hostId: z.string().trim().min(1).max(160).optional(),
  environmentId: z.string().trim().min(1).max(160).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
  threadId: z.string().trim().min(1).max(160).optional(),
};

export const ReviewSeatSpecInputSchema = z.strictObject({
  seatKey: SeatKeySchema,
  providerId: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(200),
  reasoningLevel: z.string().trim().min(1).max(40).optional(),
  lens: LensTagSchema.optional(),
  reviewGuidanceId: z.string().trim().min(1).max(64).optional(),
  instructions: z.string().max(4_000).optional(),
  instructionsFile: z.string().trim().min(1).max(512).optional(),
  skillNames: z.array(z.string().trim().min(1).max(120)).max(5).optional(),
});
