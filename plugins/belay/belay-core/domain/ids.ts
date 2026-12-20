import { z } from "zod";

export const SessionIdSchema = z
  .string()
  .trim()
  .regex(/^ses_[a-z0-9]{6,32}$/u, "expected ses_<id>");
export type SessionId = z.infer<typeof SessionIdSchema>;

export const ScenarioIdSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:#/-]{0,127}$/u, "invalid scenarioId");
export type ScenarioId = z.infer<typeof ScenarioIdSchema>;

export const DebtIdSchema = z
  .string()
  .trim()
  .regex(/^dbt_[a-z0-9]{6,32}$/u, "expected dbt_<id>");
export type DebtId = z.infer<typeof DebtIdSchema>;

export const GateLedgerIdSchema = z
  .string()
  .trim()
  .regex(/^gtl_[a-z0-9]{6,32}$/u, "expected gtl_<id>");
export type GateLedgerId = z.infer<typeof GateLedgerIdSchema>;

export const ReviewRoundIdSchema = z
  .string()
  .trim()
  .regex(/^rvr_[a-z0-9]{6,32}$/u, "expected rvr_<id>");
export type ReviewRoundId = z.infer<typeof ReviewRoundIdSchema>;

export const FindingKeySchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._:/-]{0,127}$/u, "invalid findingKey");
export type FindingKey = z.infer<typeof FindingKeySchema>;

export const WorktreeIdSchema = z
  .string()
  .trim()
  .regex(/^wtr_[a-z0-9]{6,32}$/u, "expected wtr_<id>");
export type WorktreeId = z.infer<typeof WorktreeIdSchema>;

export const CommitIdSchema = z
  .string()
  .trim()
  .regex(/^cmt_[a-z0-9]{6,32}$/u, "expected cmt_<id>");
export type CommitId = z.infer<typeof CommitIdSchema>;

export const Sha256HexSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{64}$/iu, "expected 64-char SHA-256 hex");
export type Sha256Hex = z.infer<typeof Sha256HexSchema>;

export const GitCommitShaSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{7,64}$/iu, "expected git SHA hex");
export type GitCommitSha = z.infer<typeof GitCommitShaSchema>;

/** Rejects leading '-' (option injection) and '..' / control characters. */
export const GitRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/@-]*$/u, "invalid git ref")
  .refine((ref) => !ref.includes("..") && !ref.includes("@{") && !ref.endsWith(".lock"), {
    message: "unsafe git ref",
  });
export type GitRef = z.infer<typeof GitRefSchema>;
