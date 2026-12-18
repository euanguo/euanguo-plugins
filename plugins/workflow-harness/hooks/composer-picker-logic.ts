import type { NodePackExecutionMode } from "../lib/node-pack.ts";
import { encodeWorkflowMentionId, type NodePackScope } from "../lib/node-pack.ts";
import type { PresetNodeSummary } from "../lib/domain-types.ts";
import type { NodePackSummary } from "../lib/contracts-node-packs.ts";
import type { PresetSummary } from "./use-workflow-data.ts";

/**
 * Pure composer-picker logic: which rows exist, how they group by tier, and
 * exactly which wire mention each action inserts.
 *
 * Kept out of the `.tsx` so the cascade is unit-tested without a renderer, and
 * so the composer popup only paints rows it was handed.
 */

export type PickerFilter = "all" | "node" | "preset";

export interface PickerRow {
  readonly key: string;
  readonly kind: "node" | "preset";
  readonly id: string;
  readonly title: string;
  readonly scope: NodePackScope;
  readonly scopeLabel: string;
  readonly description: string | null;
  readonly meta: string;
  readonly executionMode: NodePackExecutionMode | null;
  readonly skills: readonly string[];
  readonly nodeCount: number;
  readonly nodes: readonly PresetNodeSummary[];
  /** Lowercased haystack, so search matches ids, titles, and node names. */
  readonly haystack: string;
}

export interface PickerGroup {
  readonly tier: "project" | "global" | "builtin";
  readonly label: string;
  readonly rows: readonly PickerRow[];
}

const SCOPES = ["builtin", "global", "project_external", "project_repo"] as const;

export function isPickerScope(scope: string): scope is NodePackScope {
  return (SCOPES as readonly string[]).includes(scope);
}

export const SCOPE_LABELS: Record<NodePackScope, string> = {
  builtin: "内置",
  global: "全局",
  project_external: "项目外置",
  project_repo: "项目仓内",
};

const TIER_LABELS: Record<PickerGroup["tier"], string> = {
  project: "当前项目",
  global: "全局",
  builtin: "内置",
};

export function tierOf(scope: NodePackScope): PickerGroup["tier"] {
  if (scope === "project_external" || scope === "project_repo") return "project";
  return scope === "global" ? "global" : "builtin";
}

/** A pack row. `meta` is the compact one-glance fact: skills, or node count. */
export function nodePackRow(pack: NodePackSummary): PickerRow {
  return {
    key: `node:${pack.scope}:${pack.id}`,
    kind: "node",
    id: pack.id,
    title: pack.title,
    scope: pack.scope,
    scopeLabel: SCOPE_LABELS[pack.scope],
    description: pack.description ?? null,
    meta: pack.executionMode === "harness_run" ? `${pack.skillCount} 技能 · 引擎` : `${pack.skillCount} 技能`,
    executionMode: pack.executionMode,
    skills: pack.skills,
    nodeCount: 1,
    nodes: [],
    haystack: [pack.id, pack.title, pack.description ?? "", ...pack.skills].join(" ").toLowerCase(),
  };
}

/** A whole-workflow row; its `nodes` drive the right-column cascade instantly. */
export function presetRow(preset: PresetSummary): PickerRow {
  return {
    key: `preset:${preset.scope}:${preset.id}`,
    kind: "preset",
    id: preset.id,
    title: preset.title,
    scope: isPickerScope(preset.scope) ? preset.scope : "global",
    scopeLabel: isPickerScope(preset.scope) ? SCOPE_LABELS[preset.scope] : "动态",
    description: preset.description ?? null,
    meta: `${preset.nodeCount} 节点`,
    executionMode: null,
    skills: [],
    nodeCount: preset.nodeCount,
    nodes: preset.nodes,
    haystack: [preset.id, preset.title, preset.description ?? "", ...preset.nodes.flatMap((node) => [node.label, node.description ?? ""])]
      .join(" ")
      .toLowerCase(),
  };
}

/**
 * Node packs before workflows, higher tiers first, then by title. A query
 * matches ids, titles, descriptions, skills, and every internal node label.
 */
export function buildPickerRows(input: {
  readonly packs: readonly NodePackSummary[];
  readonly presets: readonly PresetSummary[];
  readonly query?: string;
  readonly filter?: PickerFilter;
}): readonly PickerRow[] {
  const query = (input.query ?? "").trim().toLowerCase();
  const filter = input.filter ?? "all";
  const keep = (row: PickerRow, kind: PickerRow["kind"]) =>
    (filter === "all" || filter === kind) && (query.length === 0 || row.haystack.includes(query));
  const rows = [
    ...input.packs.map(nodePackRow).filter((row) => keep(row, "node")),
    ...input.presets.map(presetRow).filter((row) => keep(row, "preset")),
  ];
  return rows.sort((left, right) => {
    const tierDelta = tierRank(left.scope) - tierRank(right.scope);
    if (tierDelta !== 0) return tierDelta;
    if (left.kind !== right.kind) return left.kind === "node" ? -1 : 1;
    return left.title.localeCompare(right.title, "zh-Hans-CN");
  });
}

function tierRank(scope: NodePackScope): number {
  if (scope === "project_repo") return 0;
  if (scope === "project_external") return 1;
  return scope === "global" ? 2 : 3;
}

/** Group ordered rows into 当前项目 → 全局 → 内置, dropping empty groups. */
export function groupPickerRows(rows: readonly PickerRow[]): readonly PickerGroup[] {
  const order: readonly PickerGroup["tier"][] = ["project", "global", "builtin"];
  return order.flatMap((tier) => {
    const grouped = rows.filter((row) => tierOf(row.scope) === tier);
    return grouped.length === 0
      ? []
      : [{ tier, label: TIER_LABELS[tier], rows: grouped }];
  });
}

/** Nodes a single-step insert can actually run. */
export function runnableNodes(row: PickerRow): readonly PresetNodeSummary[] {
  return row.nodes.filter((node) => node.kind === "agent" || node.kind === "fanout");
}

export interface MentionInsertion {
  readonly mentionId: string;
  readonly label: string;
}

function withProject(projectKey: string | null | undefined) {
  return projectKey ? { projectKey } : {};
}

/** Full-preset pill: `工作流 · <title>`. */
export function presetInsertion(row: PickerRow, projectKey: string | null | undefined): MentionInsertion {
  return {
    mentionId: encodeWorkflowMentionId({
      kind: "preset",
      scope: row.scope,
      id: row.id,
      ...withProject(projectKey),
    }),
    label: `工作流 · ${row.title}`,
  };
}

/** Single-node pill; `mode` chooses the inline or the engine-managed wire id. */
export function packInsertion(
  row: PickerRow,
  mode: NodePackExecutionMode,
  projectKey: string | null | undefined,
): MentionInsertion {
  return {
    mentionId: encodeWorkflowMentionId({
      kind: mode === "harness_run" ? "node-run" : "node",
      scope: row.scope,
      id: row.id,
      ...withProject(projectKey),
    }),
    label: `单节点 · ${row.title}`,
  };
}

/** One step lifted out of a preset; `mode` picks inline vs engine-managed. */
export function nodeInsertion(
  row: PickerRow,
  node: PresetNodeSummary,
  mode: NodePackExecutionMode,
  projectKey: string | null | undefined,
): MentionInsertion {
  return {
    mentionId: encodeWorkflowMentionId({
      kind: mode === "harness_run" ? "preset-node-run" : "preset-node",
      scope: row.scope,
      id: row.id,
      nodeId: node.id,
      ...withProject(projectKey),
    }),
    label: `单步 · ${node.label}`,
  };
}

export const EXECUTION_LABELS: Record<NodePackExecutionMode, string> = {
  inline: "轻量直驱",
  harness_run: "引擎托管",
};
