import type { TierScope } from "../lib/domain-types.ts";
import { encodeWorkflowMentionId, type PlaybookPhase } from "../lib/playbook.ts";
import type { PlaybookSummaryView, SkillPackSummaryView } from "./use-workflow-data.ts";

/** Pure filtering, tier grouping, and mention builders for Composer `@` picker. */

export type ComposerFilterKind = "all" | "playbook" | "pack";
export type ComposerGroupTier = "project" | "global" | "builtin";

export type ComposerPickerItem =
  | { readonly kind: "playbook"; readonly key: string; readonly item: PlaybookSummaryView }
  | { readonly kind: "pack"; readonly key: string; readonly item: SkillPackSummaryView };

export interface ComposerPickerGroup {
  readonly tier: ComposerGroupTier;
  readonly label: string;
  readonly items: readonly ComposerPickerItem[];
}

export interface WorkflowMentionPart {
  readonly provider: "workflow-harness";
  readonly id: string;
  readonly label: string;
}

const GROUP_META: readonly { tier: ComposerGroupTier; label: string }[] = [
  { tier: "project", label: "当前项目" },
  { tier: "global", label: "全局" },
  { tier: "builtin", label: "内置" },
];

export function groupTierOfScope(scope: TierScope): ComposerGroupTier {
  if (scope === "project_repo" || scope === "project_external") return "project";
  return scope === "global" ? "global" : "builtin";
}

function scopeRank(scope: TierScope): number {
  if (scope === "project_repo") return 0;
  if (scope === "project_external") return 1;
  if (scope === "global") return 2;
  return 3;
}

function matchesQuery(needle: string, fields: readonly (string | undefined)[]): boolean {
  if (!needle) return true;
  return fields.some((field) => field?.toLowerCase().includes(needle) ?? false);
}

export function filterAndGroupComposerItems(
  playbooks: readonly PlaybookSummaryView[],
  packs: readonly SkillPackSummaryView[],
  query: string,
  filter: ComposerFilterKind,
): readonly ComposerPickerGroup[] {
  const needle = query.trim().toLowerCase();
  const buckets = new Map<ComposerGroupTier, ComposerPickerItem[]>([
    ["project", []],
    ["global", []],
    ["builtin", []],
  ]);

  if (filter === "all" || filter === "playbook") {
    const sortedPlaybooks = [...playbooks].sort((a, b) =>
      scopeRank(a.scope) - scopeRank(b.scope) || a.title.localeCompare(b.title));
    for (const item of sortedPlaybooks) {
      if (!matchesQuery(needle, [item.id, item.title, item.description, ...item.phaseIds])) continue;
      buckets.get(groupTierOfScope(item.scope))?.push({
        kind: "playbook",
        key: `playbook:${item.scope}:${item.id}`,
        item,
      });
    }
  }

  if (filter === "all" || filter === "pack") {
    const sortedPacks = [...packs].sort((a, b) =>
      scopeRank(a.scope) - scopeRank(b.scope) || a.title.localeCompare(b.title));
    for (const item of sortedPacks) {
      if (!matchesQuery(needle, [item.id, item.title, item.description, item.profile, ...item.skills])) continue;
      buckets.get(groupTierOfScope(item.scope))?.push({
        kind: "pack",
        key: `pack:${item.scope}:${item.id}`,
        item,
      });
    }
  }

  return GROUP_META
    .map(({ tier, label }) => ({ tier, label, items: buckets.get(tier) ?? [] }))
    .filter((group) => group.items.length > 0);
}

export function flattenPickerItems(groups: readonly ComposerPickerGroup[]): readonly ComposerPickerItem[] {
  return groups.flatMap((group) => group.items);
}

export function buildPlaybookMention(
  playbook: Pick<PlaybookSummaryView, "id" | "scope" | "title">,
  projectKey?: string | null,
): WorkflowMentionPart {
  return {
    provider: "workflow-harness",
    id: encodeWorkflowMentionId({
      kind: "playbook", scope: playbook.scope, id: playbook.id,
      ...(projectKey ? { projectKey } : {}),
    }),
    label: `路由 · ${playbook.title}`,
  };
}

export function buildPhaseMention(
  playbook: Pick<PlaybookSummaryView, "id" | "scope" | "title">,
  phase: Pick<PlaybookPhase, "id" | "title">,
  mode: "single" | "resume",
  projectKey?: string | null,
): WorkflowMentionPart {
  const prefix = mode === "single" ? "单步" : "接续";
  return {
    provider: "workflow-harness",
    id: encodeWorkflowMentionId({
      kind: "phase",
      scope: playbook.scope,
      playbookId: playbook.id,
      phaseId: phase.id,
      mode,
      ...(projectKey ? { projectKey } : {}),
    }),
    label: `${prefix} · ${playbook.title} / ${phase.title}`,
  };
}

export function buildPackMention(
  pack: Pick<SkillPackSummaryView, "id" | "scope" | "title">,
  projectKey?: string | null,
): WorkflowMentionPart {
  return {
    provider: "workflow-harness",
    id: encodeWorkflowMentionId({
      kind: "pack", scope: pack.scope, id: pack.id,
      ...(projectKey ? { projectKey } : {}),
    }),
    label: `单节点 · ${pack.title}`,
  };
}
