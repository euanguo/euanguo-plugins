import dagre from "@dagrejs/dagre";
import type { WorkflowGraph } from "../../lib/graph-ir.ts";
import { indexGraph, reachableFrom, reachableTo } from "../../lib/graph-query.ts";
import type { NodeId } from "../../lib/ids.ts";
import { loopJumpsOf } from "./dag-layers.ts";

/**
 * Pure rank layout for the flow canvas.
 *
 * Dagre owns the geometry and this module owns the honesty: only forward edges
 * enter the rank graph (a `loop_back` would bend every rank around a cycle),
 * cards get fixed footprints, and loop-back edges come back as separate outer
 * lanes. No DOM, no clock: the same graph always lays out the same way.
 */

export type FlowDirection = "LR" | "TB";

export interface FlowNodeBox {
  readonly id: NodeId; readonly x: number; readonly y: number;
  readonly width: number; readonly height: number;
}

export interface FlowBounds {
  readonly minX: number; readonly minY: number;
  readonly maxX: number; readonly maxY: number;
}

/** One `loop_back` as an outer lane: lane 0 hugs the box, lane N steps out. */
export interface FlowLoopEdge {
  readonly id: string; readonly source: NodeId; readonly target: NodeId;
  readonly maxVisits: number; readonly label: string; readonly spanOffset: number;
}

export interface FlowLayout {
  readonly nodes: readonly FlowNodeBox[]; readonly bounds: FlowBounds;
  readonly loopEdges: readonly FlowLoopEdge[];
}

/** Fixed footprints keep Dagre's spacing exact at both densities. */
const CARD = { width: 264, height: 94, seats: 108 } as const;
const COMPACT_CARD = { width: 224, height: 80, seats: 94 } as const;
/** Loop lanes sit outside the node bounds; a fit must cover them. */
const LANE_GAP: Record<FlowDirection, number> = { LR: 46, TB: 48 };
const LANE_STEP: Record<FlowDirection, number> = { LR: 26, TB: 28 };

function footprint(node: WorkflowGraph["nodes"][number], compact: boolean) {
  const size = compact ? COMPACT_CARD : CARD;
  return { width: size.width, height: node.kind === "fanout" ? size.seats : size.height };
}

/** One outer lane per `loop_back`, reusing the IR's own dedupe and visit caps. */
function collectLoopEdges(graph: WorkflowGraph): readonly FlowLoopEdge[] {
  return loopJumpsOf(graph).map((jump, index) => ({
    id: `loop-${index}:${jump.from}->${jump.to}`, source: jump.from, target: jump.to,
    maxVisits: jump.maxVisits, label: jump.label, spanOffset: index }));
}

export function computeFlowLayout(
  graph: WorkflowGraph,
  options: { direction: FlowDirection; compact?: boolean },
): FlowLayout {
  const compact = options.compact === true;
  const loops = collectLoopEdges(graph);
  if (graph.nodes.length === 0) {
    return { nodes: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, loopEdges: loops };
  }

  const rank = new dagre.graphlib.Graph();
  rank.setGraph({
    rankdir: options.direction, align: "UL",
    nodesep: compact ? 32 : 48, ranksep: compact ? 58 : 88, marginx: 24, marginy: 24 });
  rank.setDefaultEdgeLabel(() => ({}));

  const boxes = new Map<NodeId, FlowNodeBox>();
  for (const node of graph.nodes) {
    const size = footprint(node, compact);
    rank.setNode(node.id, { width: size.width, height: size.height });
    boxes.set(node.id, { id: node.id, x: 0, y: 0, ...size });
  }

  const placed = new Set(boxes.keys());
  for (const edge of graph.edges) {
    if (edge.kind === "loop_back" || !placed.has(edge.from) || !placed.has(edge.to)) continue;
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
    const placedBox: FlowNodeBox = { ...box, x: point.x - box.width / 2, y: point.y - box.height / 2 };
    nodes.push(placedBox);
    minX = Math.min(minX, placedBox.x); minY = Math.min(minY, placedBox.y);
    maxX = Math.max(maxX, placedBox.x + placedBox.width);
    maxY = Math.max(maxY, placedBox.y + placedBox.height);
  }

  return { nodes, bounds: { minX, minY, maxX, maxY }, loopEdges: loops };
}

/**
 * The box a fit should frame: node bounds plus every loop-back outer lane, so a
 * sweeping retry arc and its visit-cap badge can never be clipped off-screen.
 */
export function fitBounds(bounds: FlowBounds, loopLanes: number, direction: FlowDirection): FlowBounds {
  if (loopLanes <= 0) return bounds;
  const reach = LANE_GAP[direction] + loopLanes * LANE_STEP[direction];
  return direction === "LR" ? { ...bounds, maxY: bounds.maxY + reach } : { ...bounds, maxX: bounds.maxX + reach };
}

/**
 * Focus spotlight over forward edges: the focus node plus every ancestor and
 * every descendant. Small graphs opt out (`null`) so a four-node pipeline never
 * dims half of itself while a large graph still gets a readable lineage.
 */
export function connectedNeighborhood(graph: WorkflowGraph, focusId: NodeId | null): ReadonlySet<NodeId> | null {
  if (focusId === null || graph.nodes.length < 4) return null;
  if (!graph.nodes.some((node) => node.id === focusId)) return null;
  const index = indexGraph(graph);
  return new Set([...reachableTo(index, focusId), ...reachableFrom(index, focusId)]);
}
