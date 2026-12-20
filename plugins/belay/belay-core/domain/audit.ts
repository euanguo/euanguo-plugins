import { z } from "zod";
import { FindingSeveritySchema } from "./evidence.ts";

export const ANTI_GOODHART_RULE_IDS = [
  "test_skipped",
  "test_only",
  "test_deleted",
  "assertions_reduced",
  "silent_catch",
  "protected_path",
  "scope_violation",
  "language_parser_unavailable",
  "file_too_large",
] as const;
export const AntiGoodhartRuleIdSchema = z.enum(ANTI_GOODHART_RULE_IDS);
export type AntiGoodhartRuleId = z.infer<typeof AntiGoodhartRuleIdSchema>;

export const AntiGoodhartFindingSchema = z.strictObject({
  ruleId: AntiGoodhartRuleIdSchema,
  severity: FindingSeveritySchema,
  path: z.string().trim().min(1).max(4096),
  line: z.number().int().positive().optional(),
  symbol: z.string().trim().min(1).max(240).optional(),
  evidence: z.string().trim().min(1).max(2000),
  suggestion: z.string().trim().min(1).max(1000),
});
export type AntiGoodhartFinding = z.infer<typeof AntiGoodhartFindingSchema>;

export const AntiGoodhartReportSchema = z.strictObject({
  baseRef: z.string().trim().min(1).max(256).nullable(),
  findings: z.array(AntiGoodhartFindingSchema),
  hasBlocking: z.boolean(),
  degradedLanguages: z.array(z.string().trim().min(1).max(64)),
});
export type AntiGoodhartReport = z.infer<typeof AntiGoodhartReportSchema>;
