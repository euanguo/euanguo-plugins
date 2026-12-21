import type { BelayRecipe } from "../lib/bb-policy.ts";
import type { ListedSkillSummary } from "./catalog-logic.ts";

/** Pure filtering, grouping, and `@belay` mention builders for the Composer picker. */

export type ComposerFilterKind = "all" | "recipe" | "skill";
export type ComposerGroupTier = "builtin" | "builtin_skill" | "project" | "global";

export type ComposerPickerItem =
  | { readonly kind: "recipe"; readonly key: string; readonly item: BelayRecipe }
  | { readonly kind: "skill"; readonly key: string; readonly item: ListedSkillSummary };

export interface ComposerPickerGroup {
  readonly tier: ComposerGroupTier;
  readonly label: string;
  readonly items: readonly ComposerPickerItem[];
}

export interface BelayMentionPart {
  readonly provider: "belay";
  readonly id: string;
  readonly label: string;
}

const GROUP_META: readonly { readonly tier: ComposerGroupTier; readonly label: string }[] = [
  { tier: "builtin", label: "校验配方" },
  { tier: "builtin_skill", label: "内置技能" },
  { tier: "project", label: "项目技能" },
  { tier: "global", label: "全局技能" },
];

export function groupTierOfSkillSource(source: ListedSkillSummary["source"]): ComposerGroupTier {
  if (source === "repo_agents") return "project";
  if (source === "global_agents") return "global";
  return "builtin_skill";
}

function matchesQuery(needle: string, fields: readonly (string | undefined)[]): boolean {
  if (!needle) return true;
  return fields.some((field) => field?.toLowerCase().includes(needle) ?? false);
}

export function filterAndGroupComposerItems(
  recipes: readonly BelayRecipe[],
  skills: readonly ListedSkillSummary[],
  query: string,
  filter: ComposerFilterKind,
): readonly ComposerPickerGroup[] {
  const needle = query.trim().toLowerCase();
  const buckets = new Map<ComposerGroupTier, ComposerPickerItem[]>([
    ["builtin", []],
    ["builtin_skill", []],
    ["project", []],
    ["global", []],
  ]);

  if (filter === "all" || filter === "recipe") {
    const sortedRecipes = [...recipes].sort((a, b) => a.title.localeCompare(b.title));
    for (const item of sortedRecipes) {
      if (
        !matchesQuery(needle, [
          item.id,
          item.title,
          item.summary,
          ...item.steps.map((s) => `${s.title} ${s.action}`),
        ])
      ) {
        continue;
      }
      buckets.get("builtin")?.push({ kind: "recipe", key: `recipe:${item.id}`, item });
    }
  }

  if (filter === "all" || filter === "skill") {
    const sortedSkills = [...skills].sort((a, b) => a.name.localeCompare(b.name));
    for (const item of sortedSkills) {
      if (!matchesQuery(needle, [item.name, item.frontmatter.description, item.source])) continue;
      buckets.get(groupTierOfSkillSource(item.source))?.push({
        kind: "skill",
        key: skillPickerKey(item),
        item,
      });
    }
  }

  return GROUP_META.map(({ tier, label }) => ({
    tier,
    label,
    items: buckets.get(tier) ?? [],
  })).filter((group) => group.items.length > 0);
}

export function flattenPickerItems(groups: readonly ComposerPickerGroup[]): readonly ComposerPickerItem[] {
  return groups.flatMap((group) => group.items);
}

export function skillPickerKey(
  skill: Pick<ListedSkillSummary, "source" | "name" | "rootDir">,
): string {
  return `skill:${skill.source}:${skill.name}:${skill.rootDir}`;
}

export function buildRecipeMention(recipe: Pick<BelayRecipe, "id" | "title">): BelayMentionPart {
  return {
    provider: "belay",
    id: `recipe:${recipe.id}`,
    label: `配方 · ${recipe.title}`,
  };
}

export function buildSkillMention(
  skill: Pick<ListedSkillSummary, "name">,
  projectId?: string | null,
): BelayMentionPart {
  return {
    provider: "belay",
    id: projectId ? `skills:${projectId}:${skill.name}` : `skills::${skill.name}`,
    label: `技能 · ${skill.name}`,
  };
}
