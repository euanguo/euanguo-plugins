import type { WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { NodePackSummary } from "../../hooks/use-workflow-data.ts";

/**
 * A ready-made node the canvas `(+)` menu can splice into one transition.
 *
 */
export interface InsertPreset {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** Group the menu lists it under; packs go first. */
  readonly group?: "pack" | "primitive";
  readonly node: WorkflowNodeSpec;
}

/** The node id a clone will really carry: the pack's own id when it is free. */
export function clonePresetNodeId(raw: string, existingIds: ReadonlySet<string>): string {
  const base = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/gu, "_").replace(/^[^a-z]+/u, "")
    .replace(/_+$/u, "").slice(0, 44) || "pack_node";
  if (!existingIds.has(base)) return base;
  let index = 2;
  while (existingIds.has(`${base}_${index}`)) index += 1;
  return `${base}_${index}`;
}

/**
 * One pack node, re-keyed so it can join a graph that may already use its id.
 *
 */
export function clonePackNodeForGraph<N extends WorkflowNodeSpec>(
  node: N,
  existingIds: ReadonlySet<string>,
): N {
  return { ...node, id: clonePresetNodeId(node.id, existingIds) };
}

/**
 * Every stored Single-Node Skill Pack as a `(+)` menu row.
 *
 */
export function packInsertPresets(packs: readonly NodePackSummary[]): readonly InsertPreset[] {
  return packs.map((pack) => {
    const node = pack.node.description || !pack.description ? pack.node : { ...pack.node, description: pack.description };
    return { id: `pack:${pack.scope}:${pack.id}`, label: pack.title,
      description: pack.nodeKind === "fanout" ? "扇出" : `${pack.skillCount} 技能`, node };
  });
}
