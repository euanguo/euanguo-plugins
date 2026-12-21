import type { BbPluginApi, PluginMentionProviderRegistration } from "@get-bb/plugin-sdk";
import type { ResolvedSkillBundle } from "../belay-core/domain/index.ts";
import { BUILTIN_BELAY_RECIPES, findBuiltinRecipe, type BelayRecipe } from "../lib/bb-policy.ts";
import { parseSkillSdlcMetadata } from "../lib/sdlc-metadata.ts";
import type { BelayBbHostRouter } from "./bb-adapters.ts";
import { resolveImplicitTarget } from "./run-target.ts";

/**
 * Composer `@belay` mention provider resolving built-in Belay recipes and
 * host-discovered `agentskills.io` skill bundles with fair multi-skill budgets.
 */
export const DEFAULT_MULTI_SKILL_BUDGET_CHARS = 8_000;
const MAX_SEARCH_ITEMS = 30;

export function formatRecipeMentionContext(recipe: BelayRecipe): string {
  const metadata = [
    ...(recipe.requiredSkills?.length
      ? [`Required skills: ${recipe.requiredSkills.join(", ")}`]
      : []),
    ...(recipe.recommendedSkills?.length
      ? [`Recommended skills: ${recipe.recommendedSkills.join(", ")}`]
      : []),
    ...(recipe.defaultSeatLenses?.length
      ? [`Default seat lenses: ${recipe.defaultSeatLenses.join(", ")}`]
      : []),
  ];
  return [
    `# Belay Recipe: ${recipe.title} (${recipe.id})`,
    recipe.summary,
    "",
    recipe.prompt,
    "",
    ...(metadata.length > 0 ? [...metadata, ""] : []),
    "Steps:",
    ...recipe.steps.map(
      (step, index) => `${index + 1}. ${step.title} — \`${step.tool}(action="${step.action}")\`: ${step.guidance}`,
    ),
  ].join("\n");
}

export interface SkillTriggerIndexEntry {
  readonly name: string;
  readonly source: string;
  readonly entryPath: string;
  readonly frontmatter: {
    readonly description: string;
    readonly metadata?: Readonly<Record<string, string>> | undefined;
  };
}

/** Lightweight advisory trigger catalog: one compact row per discovered skill. */
export interface SkillIndexMentionTarget {
  readonly projectId?: string;
  readonly names: readonly string[];
}

function parseSkillIndexNames(raw: string): readonly string[] {
  return raw
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

/**
 * Parses `skills-index:<projectId>[:<names>]`; a bare token is treated as a
 * project id only when it starts with `proj_`, otherwise as skill name(s).
 */
export function parseSkillIndexMentionId(itemId: string): SkillIndexMentionTarget {
  const raw = (
    itemId.startsWith("skills-index:") ? itemId.slice("skills-index:".length) : itemId
  ).trim();
  const sep = raw.indexOf(":");
  if (sep >= 0) {
    const projectId = sep > 0 ? raw.slice(0, sep).trim() : undefined;
    return {
      ...(projectId ? { projectId } : {}),
      names: parseSkillIndexNames(raw.slice(sep + 1)),
    };
  }
  if (raw.startsWith("proj_")) {
    return { projectId: raw, names: [] };
  }
  return { names: parseSkillIndexNames(raw) };
}

/** Lightweight advisory trigger catalog: one compact row per discovered skill. */
export function formatSkillTriggerIndex(
  skills: readonly SkillTriggerIndexEntry[],
  budgetChars = DEFAULT_MULTI_SKILL_BUDGET_CHARS,
): string {
  const budget = Math.max(1, Math.trunc(budgetChars));
  const header = [
    "# Belay Skill Trigger Index (advisory)",
    "> Advisory only: run read_file on a skill's SKILL.md path before applying it.",
    "",
  ];
  if (skills.length === 0) {
    return [...header, "- (no discovered skills)"].join("\n");
  }
  const rows = skills.map((skill) => {
    const parsed = parseSkillSdlcMetadata(skill.frontmatter.metadata);
    const trigger = skill.frontmatter.description.replace(/\s+/gu, " ").trim().slice(0, 160);
    return `- name: ${skill.name} | source: ${skill.source} | sdlc: ${parsed.displayStage} | trigger: ${trigger} | read_file: ${skill.entryPath}`;
  });
  const kept: string[] = [];
  let used = header.join("\n").length;
  for (const row of rows) {
    const cost = row.length + 1;
    if (used + cost > budget) break;
    kept.push(row);
    used += cost;
  }
  const omitted = rows.length - kept.length;
  if (omitted > 0) {
    kept.push(`- ... ${omitted} more skill(s) omitted (budget ${budget} chars)`);
  }
  return [...header, ...kept].join("\n");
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
          const indexKeywords = ["index", "索引", "skill", "trigger", "技能"];
          const matchesIndex =
            query.length === 0 ||
            indexKeywords.some(
              (keyword) => keyword.includes(query) || query.includes(keyword),
            );
          if (skills.length > 0 && matchesIndex && items.length < MAX_SEARCH_ITEMS) {
            items.push({
              id: `skills-index:${ctx.projectId}`,
              title: "技能触发索引（全部已发现技能）",
              subtitle: `Trigger Index · ${skills.length} skills · advisory read_file`,
            });
          }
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

      if (itemId.startsWith("skills-index:")) {
        const parsed = parseSkillIndexMentionId(itemId);
        const target = await resolveImplicitTarget(
          bb,
          { projectId: parsed.projectId ?? null },
          {},
          () => hosts.resolveDefaultHostId(),
        );
        if (!target.hostId || !target.repoPath) {
          return {
            context:
              "Belay: cannot resolve the skill trigger index without an active project workspace.",
          };
        }
        const all = await hosts
          .forHost(target.hostId)
          .listSkills({ repoPath: target.repoPath, includeGlobal: true });
        const selected =
          parsed.names.length > 0
            ? all.filter((skill) => parsed.names.includes(skill.name))
            : all;
        return { context: formatSkillTriggerIndex(selected) };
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
