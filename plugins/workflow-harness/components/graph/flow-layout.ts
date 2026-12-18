import dagre from "@dagrejs/dagre";
import type { WorkflowGraph } from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";

/**
 * Pure rank layout for the flow canvas.
 *
 * Dagre owns the geometry and this module owns the honesty: only forward edges
 * enter the rank graph (a `loop_back` would bend every rank around a cycle),
 * cards get fixed deterministic footprints, and loop-back edges come back as
 * separate outer lanes with their own offsets. No DOM, no clock: the same graph
 * always lays out the same way.
 */

export type FlowDirection = "LR" | "TB";

export interface FlowNodeBox {
  readonly id: NodeId;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FlowBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface FlowLoopEdge {
  readonly id: string;
  readonly source: NodeId;
  readonly target: NodeId;
  readonly maxVisits: number;
  readonly label: string;
  /** Outer-lane index: lane 0 hugs the bounding box, lane N steps further out. */
  readonly spanOffset: number;
}

export interface FlowLayout {
  readonly nodes: readonly FlowNodeBox[];
  readonly bounds: FlowBounds;
  readonly loopEdges: readonly FlowLoopEdge[];
}

/** Fixed footprints keep Dagre's spacing exact. */
const CARD = { width: 248, height: 88, seats: 116 } as const;
const COMPACT_CARD = { width: 212, height: 76, seats: 100 } as const;

function footprint(node: WorkflowGraph["nodes"][number], compact: boolean) {
  const size = compact ? COMPACT_CARD : CARD;
  return { width: size.width, height: node.kind === "fanout" ? size.seats : size.height };
}

/** `loop_back` edges become outer lanes, deduplicated per (from, to) pair. */
function collectLoopEdges(graph: WorkflowGraph): readonly FlowLoopEdge[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const loops: FlowLoopEdge[] = [];
  for (const edge of graph.edges) {
    if (edge.kind !== "loop_back") continue;
    const key = `${edge.from}\u0000${edge.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const from = nodes.get(edge.from);
    loops.push({
      id: `loop-${loops.length}:${edge.from}->${edge.to}`,
      source: edge.from,
      target: edge.to,
      maxVisits: from?.kind === "router" ? from.maxVisits : 1,
      label: edge.label ?? "回跳",
      spanOffset: loops.length,
    });
  }
  return loops;
}

export function computeFlowLayout(
  graph: WorkflowGraph,
  options: { direction: FlowDirection; compact?: boolean },
): FlowLayout {
  const compact = options.compact === true;
  const loops = collectLoopEdges(graph);
  if (graph.nodes.length === 0) return { nodes: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, loopEdges: loops };

  const rank = new dagre.graphlib.Graph();
  rank.setGraph({
    rankdir: options.direction,
    align: "UL",
    nodesep: compact ? 28 : 44,
    ranksep: compact ? 52 : 76,
    marginx: 20,
    marginy: 20,
  });
  rank.setDefaultEdgeLabel(() => ({}));

  const boxes = new Map<NodeId, FlowNodeBox>();
  for (const node of graph.nodes) {
    const size = footprint(node, compact);
    rank.setNode(node.id, { width: size.width, height: size.height });
    boxes.set(node.id, { id: node.id, x: 0, y: 0, ...size });
  }

  const placed = new Set(boxes.keys());
  for (const edge of graph.edges) {
    if (edge.kind === "loop_back") continue;
    if (!placed.has(edge.from) || !placed.has(edge.to)) continue;
    rank.setEdge(edge.from, edge.to);
  }
  dagre.layout(rank);

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const nodes: FlowNodeBox[] = [];
  for (const box of boxes.values()) {
    const point = rank.node(box.id) as { x: number; y: number };
    // Dagre reports centers; React Flow wants the top-left corner.
    const placedBox: FlowNodeBox = {
      ...box,
      x: point.x - box.width / 2,
      y: point.y - box.height / 2,
    };
    nodes.push(placedBox);
    minX = Math.min(minX, placedBox.x);
    minY = Math.min(minY, placedBox.y);
    maxX = Math.max(maxX, placedBox.x + placedBox.width);
    maxY = Math.max(maxY, placedBox.y + placedBox.height);
  }

  return { nodes, bounds: { minX, minY, maxX, maxY }, loopEdges: loops };
}
