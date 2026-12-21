import type { SkillAuditFinding } from "../belay-core/domain/index.ts";
import type { BelayRecipe } from "../lib/belay-recipes.ts";

/** Pure fail-closed recipe dependency readiness for the `@belay` composer picker. */
export interface RecipeReadinessSkill {
  readonly name: string;
  readonly rootDir: string;
  readonly entryPath: string;
  readonly frontmatter: { readonly description: string };
}

export interface RecipeReadinessInput {
  readonly recipe: Pick<BelayRecipe, "requiredSkills" | "recommendedSkills">;
  readonly skills: readonly RecipeReadinessSkill[];
  readonly auditBySkillDir: Readonly<
    Record<string, readonly SkillAuditFinding[] | undefined>
  >;
}

export interface RecipeReadinessResult {
  readonly status: "ready" | "checking" | "blocked";
  readonly missingSkills: readonly string[];
  readonly erroredSkills: readonly { readonly name: string; readonly errorCount: number }[];
  readonly pendingSkills: readonly string[];
  readonly missingRecommended: readonly string[];
}

function usable(skill: RecipeReadinessSkill): boolean {
  return (
    skill.name.trim().length > 0 &&
    skill.rootDir.trim().length > 0 &&
    skill.entryPath.trim().length > 0 &&
    skill.frontmatter.description.trim().length > 0
  );
}

function unique(names: readonly string[] | undefined): readonly string[] {
  if (names === undefined) return [];
  return [...new Set(names.map((name) => name.trim()).filter((name) => name.length > 0))];
}

/**
 * Fail-closed readiness gate:
 * - required skill missing/unusable -> blocked
 * - required skill audit not loaded yet -> checking (launch stays blocked)
 * - required skill audit has `severity === "error"` -> blocked
 * - recommended skills only produce soft advisories and never block.
 */
export function evaluateRecipeReadiness(input: RecipeReadinessInput): RecipeReadinessResult {
  const required = unique(input.recipe.requiredSkills);
  const recommended = unique(input.recipe.recommendedSkills);
  const missingSkills: string[] = [];
  const erroredSkills: { name: string; errorCount: number }[] = [];
  const pendingSkills: string[] = [];
  const missingRecommended: string[] = [];

  for (const name of required) {
    const skill = input.skills.find((entry) => entry.name === name && usable(entry));
    if (skill === undefined) {
      missingSkills.push(name);
      continue;
    }
    const audit = input.auditBySkillDir[skill.rootDir];
    if (audit === undefined) {
      pendingSkills.push(name);
      continue;
    }
    const errorCount = audit.filter((finding) => finding.severity === "error").length;
    if (errorCount > 0) {
      erroredSkills.push({ name, errorCount });
    }
  }

  for (const name of recommended) {
    const skill = input.skills.find((entry) => entry.name === name && usable(entry));
    if (skill === undefined) missingRecommended.push(name);
  }

  const status: RecipeReadinessResult["status"] =
    missingSkills.length > 0 || erroredSkills.length > 0
      ? "blocked"
      : pendingSkills.length > 0
        ? "checking"
        : "ready";

  return { status, missingSkills, erroredSkills, pendingSkills, missingRecommended };
}
