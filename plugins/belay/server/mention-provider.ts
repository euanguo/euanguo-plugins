import type { BbPluginApi, PluginMentionProviderRegistration } from "@get-bb/plugin-sdk";
import type { ResolvedSkillBundle } from "../belay-core/domain/index.ts";
import { BUILTIN_BELAY_RECIPES, findBuiltinRecipe, type BelayRecipe } from "../lib/bb-policy.ts";
import type { BelayBbHostRouter } from "./bb-adapters.ts";
import { resolveImplicitTarget } from "./run-target.ts";

/**
 * Composer `@belay` mention provider resolving built-in Belay recipes and
 * host-discovered `agentskills.io` skill bundles with fair multi-skill budgets.
 */
export const DEFAULT_MULTI_SKILL_BUDGET_CHARS = 8_000;
const MAX_SEARCH_ITEMS = 20;

export function formatRecipeMentionContext(recipe: BelayRecipe): string {
  return [
    `# Belay Recipe: ${recipe.title} (${recipe.id})`,
    recipe.summary,
    "",
    recipe.prompt,
    "",
    "Steps:",
    ...recipe.steps.map(
      (step, index) => `${index + 1}. ${step.title} — \`${step.tool}(action="${step.action}")\`: ${step.guidance}`,
    ),
  ].join("\n");
}

/**
 * Divides `totalBudgetChars` fairly across all resolved skill bundles so early
 * skills never starve trailing ones, appending `read_file: <entryPath>` on trim.
 */
export function formatMultiSkillMentionBlock(
  bundles: readonly Pick<ResolvedSkillBundle, "name" | "entryPath" | "body" | "frontmatter">[],
  totalBudgetChars = DEFAULT_MULTI_SKILL_BUDGET_CHARS,
): string {
  if (bundles.length === 0) return "Belay: no matching skill bundles resolved.";
  const sections: string[] = [];
  let remainingBudget = Math.max(1, Math.trunc(totalBudgetChars));
  let remainingCount = bundles.length;

  for (const bundle of bundles) {
    const separatorReserve = Math.max(0, (remainingCount - 1) * 2);
    const share = Math.max(0, Math.floor((remainingBudget - separatorReserve) / remainingCount));
    const header = `## Skill: ${bundle.name}\n${bundle.frontmatter.description}\n`;
    const suffix = `\n... [trimmed]\nread_file: ${bundle.entryPath}`;
    const full = `${header}${bundle.body}`;
    let section: string;
    if (full.length <= share) {
      section = full;
    } else if (share <= header.length + suffix.length) {
      section = `${header}${suffix}`.slice(0, Math.max(header.length, share));
    } else {
      const bodyBudget = share - header.length - suffix.length;
      section = `${header}${bundle.body.slice(0, bodyBudget).trimEnd()}${suffix}`;
    }
    sections.push(section);
    remainingBudget = Math.max(0, remainingBudget - section.length - (remainingCount > 1 ? 2 : 0));
    remainingCount -= 1;
  }

  return sections.join("\n\n");
}

function encodeSkillMentionId(names: readonly string[], projectId?: string): string {
  const joined = names.join(",");
  return projectId ? `skills:${projectId}:${joined}` : `skills::${joined}`;
}

export interface BelayMentionProviderOptions {
  readonly bb: BbPluginApi;
  readonly hosts: BelayBbHostRouter;
  readonly budgetChars?: number;
}

export function createBelayMentionProvider(
  options: BelayMentionProviderOptions,
): PluginMentionProviderRegistration {
  const { bb, hosts } = options;
  const budgetChars = options.budgetChars ?? DEFAULT_MULTI_SKILL_BUDGET_CHARS;

  return {
    id: "belay",
    label: "Belay",
    async search(ctx) {
      const query = ctx.query.trim().toLowerCase();
      const matches = (...texts: readonly string[]) =>
        query.length === 0 || texts.some((text) => text.toLowerCase().includes(query));
      const items = [];

      for (const recipe of BUILTIN_BELAY_RECIPES) {
        if (items.length >= MAX_SEARCH_ITEMS) break;
        if (matches(recipe.id, recipe.title, recipe.summary)) {
          items.push({
            id: `recipe:${recipe.id}`,
            title: recipe.title,
            subtitle: `Belay Recipe · ${recipe.steps.length} steps`,
          });
        }
      }

      if (items.length < MAX_SEARCH_ITEMS && ctx.projectId) {
        const target = await resolveImplicitTarget(
          bb,
          { projectId: ctx.projectId, threadId: ctx.threadId },
          {},
          () => hosts.resolveDefaultHostId(),
        );
        if (target.hostId && target.repoPath) {
          const skills = await hosts
            .forHost(target.hostId)
            .listSkills({ repoPath: target.repoPath, includeGlobal: true })
            .catch(() => []);
          for (const skill of skills) {
            if (items.length >= MAX_SEARCH_ITEMS) break;
            if (matches(skill.name, skill.frontmatter.description)) {
              items.push({
                id: encodeSkillMentionId([skill.name], ctx.projectId),
                title: skill.name,
                subtitle: `Skill · ${skill.source}`,
              });
            }
          }
        }
      }

      return items;
    },
    async resolve(itemId: string) {
      if (itemId.startsWith("recipe:")) {
        const recipeId = itemId.slice("recipe:".length);
        const recipe = findBuiltinRecipe(recipeId);
        if (!recipe) {
          return { context: `Belay: unknown recipe "${recipeId}". Available: ${BUILTIN_BELAY_RECIPES.map((r) => r.id).join(", ")}.` };
        }
        return { context: formatRecipeMentionContext(recipe) };
      }

      if (itemId.startsWith("skills:") || itemId.startsWith("skill:")) {
        let projectId: string | undefined;
        let names: string[];
        if (itemId.startsWith("skill:")) {
          names = [itemId.slice("skill:".length)].filter((n) => n.length > 0);
        } else {
          const rest = itemId.slice("skills:".length);
          const sep = rest.indexOf(":");
          projectId = sep > 0 ? rest.slice(0, sep) : undefined;
          const rawNames = sep >= 0 ? rest.slice(sep + 1) : rest;
          names = rawNames
            .split(",")
            .map((n) => n.trim())
            .filter((n) => n.length > 0);
        }
        if (names.length === 0) return { context: "Belay: empty skill mention." };
        const target = await resolveImplicitTarget(
          bb,
          { projectId: projectId ?? null },
          {},
          () => hosts.resolveDefaultHostId(),
        );
        if (!target.hostId || !target.repoPath) {
          return { context: `Belay: cannot resolve skills (${names.join(", ")}) without an active project workspace.` };
        }
        const bundles = await hosts.forHost(target.hostId).resolveSkillBundles({
          repoPath: target.repoPath,
          names,
        });
        return { context: formatMultiSkillMentionBlock(bundles, budgetChars) };
      }

      return { context: `Belay: unrecognized mention "${itemId}".` };
    },
  };
}
