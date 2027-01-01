import {
  PLAYBOOK_GUIDE_ENTRIES,
  PRINCIPLE_GUIDE_ENTRIES,
  SKILL_GUIDE_ENTRIES,
  type GuideCategoryId,
  type PlaybookGuideEntry,
  type PrincipleGuideEntry,
  type SkillGuideEntry,
} from "./catalog.ts";
import type { GuideTabId } from "./prefs.ts";

export type GuideCategoryFilter = GuideTabId;

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

export function matchesSkill(entry: SkillGuideEntry, query: string): boolean {
  const needle = normalize(query);
  if (!needle) return true;
  const fields = [
    entry.id,
    entry.name,
    entry.summary,
    entry.scenario,
    entry.caveat ?? "",
    entry.examplePrompt,
    ...entry.likelyActions,
    ...entry.keywords,
    ...entry.relations.map((r) => `${r.targetId} ${r.note}`),
  ];
  return fields.some((field) => field.toLowerCase().includes(needle));
}

export function matchesPlaybook(
  entry: PlaybookGuideEntry,
  query: string,
): boolean {
  const needle = normalize(query);
  if (!needle) return true;
  return [entry.id, entry.title, entry.triggerPhrase, entry.summary, entry.note ?? ""].some(
    (field) => field.toLowerCase().includes(needle),
  );
}

export function matchesPrinciple(
  entry: PrincipleGuideEntry,
  query: string,
): boolean {
  const needle = normalize(query);
  if (!needle) return true;
  return [entry.id, entry.title, entry.summary, entry.whenToUse].some((field) =>
    field.toLowerCase().includes(needle),
  );
}

export function filterGuideCatalog(options: {
  query: string;
  category: GuideCategoryFilter;
  favoriteIds?: ReadonlySet<string>;
}): {
  skills: SkillGuideEntry[];
  playbooks: PlaybookGuideEntry[];
  principles: PrincipleGuideEntry[];
} {
  const { query, category, favoriteIds } = options;
  const skills = SKILL_GUIDE_ENTRIES.filter((entry) => {
    if (category === "favorites") {
      if (!favoriteIds || !favoriteIds.has(entry.id)) return false;
    } else if (category !== "all" && entry.category !== category) {
      return false;
    }
    return matchesSkill(entry, query);
  });

  const hasQuery = normalize(query).length > 0;
  const playbooks =
    category === "all" || (hasQuery && category !== "favorites")
      ? PLAYBOOK_GUIDE_ENTRIES.filter((entry) => matchesPlaybook(entry, query))
      : [];
  const principles =
    category === "all" || (hasQuery && category !== "favorites")
      ? PRINCIPLE_GUIDE_ENTRIES.filter((entry) => matchesPrinciple(entry, query))
      : [];

  return { skills, playbooks, principles };
}

export function groupSkillsByCategory(
  skills: readonly SkillGuideEntry[],
): Map<GuideCategoryId, SkillGuideEntry[]> {
  const grouped = new Map<GuideCategoryId, SkillGuideEntry[]>();
  for (const skill of skills) {
    const existing = grouped.get(skill.category);
    if (existing) {
      existing.push(skill);
    } else {
      grouped.set(skill.category, [skill]);
    }
  }
  return grouped;
}

export function pushNavigationHistory(
  history: readonly string[],
  fromSkillId: string | null,
  toSkillId: string,
): string[] {
  if (!fromSkillId || fromSkillId === toSkillId) return [...history];
  const next = [...history, fromSkillId];
  return next.length > 12 ? next.slice(next.length - 12) : next;
}

export function popNavigationHistory(history: readonly string[]): {
  target: string | null;
  rest: string[];
} {
  if (history.length === 0) return { target: null, rest: [] };
  const target = history[history.length - 1] ?? null;
  return { target, rest: history.slice(0, -1) };
}
