import { z } from "zod";
import { PackWorkspaceModeSchema, TierScopeSchema, type TierScope } from "./domain-types.ts";
import { CapabilityProfileIdSchema, SkillPackIdSchema } from "./ids.ts";

/** Isomorphic single-node Skill Pack (Layer 0, pure TS). */

export const CLASS_B_ORCHESTRATOR_SKILLS = [
  "interrogate",
  "arena",
  "swarm",
  "poteto-mode",
  "figure-it-out",
  "workflow-harness",
  "spec-harness",
] as const;

export type ClassBOrchestratorSkill = (typeof CLASS_B_ORCHESTRATOR_SKILLS)[number];

/** Matches `arena`, `plugin:arena`, `plugin/arena`, and underscore variants like `poteto_mode`. */
export function isClassBOrchestratorSkill(skill: string): boolean {
  const tail = skill.trim().toLowerCase().split(/[:/]/u).pop() ?? "";
  const normalized = tail.replace(/_/gu, "-");
  return (CLASS_B_ORCHESTRATOR_SKILLS as readonly string[]).includes(normalized);
}

export function assertAtomicSkills(skills: readonly string[]): void {
  const forbidden = skills.filter(isClassBOrchestratorSkill);
  if (forbidden.length > 0) {
    throw new Error(
      `NON_ATOMIC_SKILL: Class B orchestrator skill(s) are forbidden in a skill pack: ${forbidden.join(", ")}`,
    );
  }
}

export const SkillPackSpecSchema = z.strictObject({
  schemaVersion: z.literal(2),
  id: SkillPackIdSchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(1000).optional(),
  profile: CapabilityProfileIdSchema,
  workspaceMode: PackWorkspaceModeSchema,
  skills: z.array(z.string().trim().min(1).max(200)).max(32),
  instructions: z.string().trim().min(1).max(16_000),
}).superRefine((pack, ctx) => {
  for (const [index, skill] of pack.skills.entries()) {
    if (isClassBOrchestratorSkill(skill)) {
      ctx.addIssue({
        code: "custom",
        path: ["skills", index],
        message: `orchestrator skill ${JSON.stringify(skill)} is forbidden; skill packs mount atomic skills only`,
      });
    }
  }
});
export type SkillPackSpec = z.infer<typeof SkillPackSpecSchema>;

export const SkillPackSummarySchema = z.strictObject({
  id: SkillPackIdSchema,
  title: z.string().min(1).max(160),
  description: z.string().max(1000).optional(),
  scope: TierScopeSchema,
  profile: CapabilityProfileIdSchema,
  workspaceMode: PackWorkspaceModeSchema,
  skills: z.array(z.string().max(200)).max(32),
  overriddenScopes: z.array(TierScopeSchema).max(4),
});
export type SkillPackSummary = z.infer<typeof SkillPackSummarySchema>;

export interface ResolvedSkillText {
  readonly name: string;
  readonly path: string;
  readonly body: string;
}

export interface CompileSkillPackOptions {
  readonly scope?: TierScope;
  readonly totalBudgetChars?: number;
  readonly perSkillCapChars?: number;
  readonly task?: string;
}

const DEFAULT_TOTAL_BUDGET = 12_000;
const DEFAULT_PER_SKILL_CAP = 3_000;

const WORKSPACE_RULES: Readonly<Record<string, string>> = {
  repo_tree_readonly: "只读模式：禁止修改任何仓库文件或执行写入命令。",
  scoped_inplace: "原位受限模式：保持改动最小并仅限于任务相关文件。",
  worktree: "独立 worktree 模式：仅在分配的 worktree 中修改。",
};

/**
 * Compile a Skill Pack and resolved atomic skill bodies into bounded Markdown.
 * Splits remaining budget fairly across all skills and notes unresolved names explicitly.
 */
export function compileSkillPackPrompt(
  pack: SkillPackSpec,
  resolvedSkills: readonly ResolvedSkillText[],
  options: CompileSkillPackOptions = {},
): string {
  const totalBudget = Math.max(800, options.totalBudgetChars ?? DEFAULT_TOTAL_BUDGET);
  const perSkillCap = Math.max(200, options.perSkillCapChars ?? DEFAULT_PER_SKILL_CAP);
  const found = new Set(resolvedSkills.map((skill) => skill.name));
  const unresolved = pack.skills.filter((name) => !found.has(name));

  const headerLines = [
    `# 技能包：${pack.title} (\`${pack.id}\`)`,
    ...(options.scope ? [`- 作用域：${options.scope}`] : []),
    `- Profile：\`${pack.profile}\` | 工作区：\`${pack.workspaceMode}\`（${WORKSPACE_RULES[pack.workspaceMode] ?? "最小改动"}）`,
    ...(options.task ? [`- 任务：${options.task}`] : []),
    "",
    "## 执行指令",
    pack.instructions,
  ];
  const base = headerLines.join("\n");
  const unresolvedBlock = unresolved.length > 0
    ? `\n\n## 未解析技能（不要编造其内容）\n${unresolved.join(", ")}`
    : "";

  if (resolvedSkills.length === 0) {
    const out = `${base}${unresolvedBlock}`;
    return out.length <= totalBudget ? out : out.slice(0, totalBudget);
  }

  const skillHeaders = resolvedSkills.map(
    (skill, index) => `\n\n## 原子技能 ${index + 1}/${resolvedSkills.length}: ${skill.name}\npath: ${skill.path}\n`,
  );
  const fixedLen = base.length + unresolvedBlock.length + skillHeaders.reduce((sum, h) => sum + h.length, 0);
  const remaining = Math.max(0, totalBudget - fixedLen - 16);
  const fairLimit = Math.min(perSkillCap, Math.max(120, Math.floor(remaining / resolvedSkills.length)));

  const renderedSkills = resolvedSkills.map((skill, index) => {
    const body = skill.body.trim();
    const marker = `\n… [truncated, read_file: ${skill.path}]`;
    const clipped = body.length <= fairLimit
      ? body
      : fairLimit <= marker.length
        ? marker.slice(0, Math.max(0, fairLimit))
        : `${body.slice(0, fairLimit - marker.length)}${marker}`;
    return `${skillHeaders[index]}${clipped}`;
  });

  const result = `${base}${renderedSkills.join("")}${unresolvedBlock}`;
  return result.length <= totalBudget ? result : result.slice(0, totalBudget);
}
