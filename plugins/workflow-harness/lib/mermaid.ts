import type {
  WorkflowGraph,
  WorkflowNodeSpec,
} from "./graph-ir.ts";
import { indexGraph, stableNodeOrder } from "./graph-query.ts";
import type { NodeId } from "./ids.ts";

/** Mermaid `flowchart TD` export for the CLI preview and documentation. */

function escapeMermaidLabel(label: string): string {
  return label
    .replace(/"/gu, "#quot;")
    .replace(/\|/gu, "#124;")
    .replace(/\r?\n/gu, " ");
}

function mermaidNodeDeclaration(node: WorkflowNodeSpec, ref: string): string {
  const label = escapeMermaidLabel(node.label);
  switch (node.kind) {
    case "agent":
      return `${ref}["${label}"]`;
    case "fanout":
      return `${ref}[["${label}"]]`;
    case "host_exec":
      return `${ref}(["${label}"])`;
    case "human_gate":
      return `${ref}{{"${label}"}}`;
    case "router":
      return `${ref}{"${label}"}`;
    default:
      return `${ref}["${label}"]`;
  }
}

/** Render a graph as a valid Mermaid `flowchart TD` for CLI and docs. */
export function exportGraphToMermaid(graph: WorkflowGraph): string {
  const index = indexGraph(graph);
  const order = stableNodeOrder(index);
  const refs = new Map<NodeId, string>();
  for (const [position, id] of order.entries()) {
    refs.set(id, `n${position}`);
  }

  const lines: string[] = ["flowchart TD"];
  for (const id of order) {
    const node = index.nodeMap.get(id);
    const ref = refs.get(id);
    if (!node || !ref) continue;
    lines.push(`  ${mermaidNodeDeclaration(node, ref)}`);
  }

  const rank = new Map(order.map((id, position) => [id, position]));
  const edges = [...graph.edges].sort((left, right) => {
    const fromDelta = (rank.get(left.from) ?? 0) - (rank.get(right.from) ?? 0);
    if (fromDelta !== 0) return fromDelta;
    return (rank.get(left.to) ?? 0) - (rank.get(right.to) ?? 0);
  });

  for (const edge of edges) {
    const from = refs.get(edge.from);
    const to = refs.get(edge.to);
    if (!from || !to) continue;
    const arrow = edge.kind === "loop_back" ? "-.->" : "-->";
    const label = edge.label ? `|${escapeMermaidLabel(edge.label)}|` : "";
    lines.push(`  ${from} ${arrow}${label} ${to}`);
  }

  return `${lines.join("\n")}\n`;
}

