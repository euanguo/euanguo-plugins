import { z } from "zod";
import { Sha256HexSchema } from "./ids.ts";

/** Aligned with the open agentskills.io L1-L3 directory layout. */
export const SkillFrontmatterSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .regex(
      /^[a-z0-9][a-z0-9-]{0,63}$/u,
      "agentskills.io name must be lowercase alphanumeric/hyphen",
    ),
  description: z.string().trim().min(1).max(1024),
  license: z.string().trim().min(1).max(120).optional(),
  compatibility: z.string().trim().min(1).max(500).optional(),
  /** Advisory metadata only: NOT a runtime sandbox boundary. */
  allowedTools: z.array(z.string().trim().min(1).max(120)).max(64).optional(),
  metadata: z.record(z.string().trim().min(1).max(64), z.string().max(512)).optional(),
});
export type SkillFrontmatter = z.infer<typeof SkillFrontmatterSchema>;

export const SkillAssetRefSchema = z.strictObject({
  relPath: z.string().trim().min(1).max(512),
  kind: z.enum(["reference", "script", "asset"]),
  bytes: z.number().int().nonnegative(),
});
export type SkillAssetRef = z.infer<typeof SkillAssetRefSchema>;

export const SKILL_AUDIT_RULE_IDS = [
  "orchestrator_conflict",
  "host_primitive_coupling",
  "supply_chain_push",
  "supply_chain_exfil",
  "supply_chain_policy_bypass",
  "prompt_injection_pattern",
  "symlink_escape",
  "oversized_body",
  "missing_frontmatter",
  "name_dir_mismatch",
] as const;

export const SkillAuditFindingSchema = z.strictObject({
  ruleId: z.enum(SKILL_AUDIT_RULE_IDS),
  severity: z.enum(["error", "warn"]),
  file: z.string().trim().min(1).max(512),
  line: z.number().int().positive().optional(),
  evidence: z.string().trim().min(1).max(400),
  suggestion: z.string().trim().min(1).max(400),
});
export type SkillAuditFinding = z.infer<typeof SkillAuditFindingSchema>;

export const ResolvedSkillBundleSchema = z.strictObject({
  name: z.string().trim().min(1).max(64),
  rootDir: z.string().trim().min(1).max(4096),
  entryPath: z.string().trim().min(1).max(4096),
  frontmatter: SkillFrontmatterSchema,
  body: z.string().max(2_000_000),
  assets: z.array(SkillAssetRefSchema).max(1_000),
  /** Full directory tree SHA-256 (covers SKILL.md + references/ + scripts/ + assets/). */
  contentSha256: Sha256HexSchema,
  source: z.enum(["repo_agents", "global_agents", "lockfile", "host_registry", "builtin"]),
  auditFindings: z.array(SkillAuditFindingSchema).max(1_000),
});
export type ResolvedSkillBundle = z.infer<typeof ResolvedSkillBundleSchema>;
