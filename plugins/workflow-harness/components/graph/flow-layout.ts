import dagre from "@dagrejs/dagre";
import type { WorkflowGraph } from "../../lib/graph-ir.ts";
import { indexGraph, reachableFrom, reachableTo } from "../../lib/graph-query.ts";
import type { NodeId } from "../../lib/ids.ts";
import { findLoopOnlyBranches, loopJumpsOf } from "../../hooks/dag-layers.ts";

/**
 * Pure rank layout for the flow canvas.
 *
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

/** A forward edge that really runs backwards: drawn as a lane, never a rank. */
export interface FlowReturnEdge {
  readonly source: NodeId; readonly target: NodeId;
}

/** The router-to-body hop of a pre-check loop, drawn as a dashed branch. */
export interface FlowBranchEdge {
  readonly id: string; readonly source: NodeId; readonly target: NodeId;
  readonly label: string; readonly maxVisits: number;
}

export interface FlowLayout {
  readonly nodes: readonly FlowNodeBox[]; readonly bounds: FlowBounds;
  readonly loopEdges: readonly FlowLoopEdge[];
  /** Forward edges lifted out of the ranks into an outer lane. */
  readonly returnEdges: readonly FlowReturnEdge[];
  /** Pre-check loop entries, one per detected branch. */
  readonly branchEdges: readonly FlowBranchEdge[];
}

/** A screen-space viewport, ready for `setViewport` or `defaultViewport`. */
export interface ViewportState {
  readonly x: number; readonly y: number; readonly zoom: number;
}

/** Fixed footprints keep Dagre's spacing exact at both densities. */
const CARD = { width: 264, height: 94, seats: 108 } as const;
const COMPACT_CARD = { width: 224, height: 80, seats: 94 } as const;
/** Loop lanes sit outside the node bounds; a fit must cover them. */
const LANE_GAP: Record<FlowDirection, number> = { LR: 46, TB: 48 };
const LANE_STEP: Record<FlowDirection, number> = { LR: 26, TB: 28 };
export const FIT_PADDING = 0.16;
export const FIT_MAX_ZOOM = 1.05;
/** Below this, a whole-graph frame is a thumbnail: start readable instead. */
export const FULL_FIT_ZOOM_FLOOR = 0.62;
/** The zoom a wide graph opens at, so its cards are sharp on first paint. */
export const READABLE_ZOOM = 0.78;
/** Breathing room between the anchored card and the pane edge. */
const ANCHOR_MARGIN = 40;

function footprint(node: WorkflowGraph["nodes"][number], compact: boolean) {
  const size = compact ? COMPACT_CARD : CARD;
  return { width: size.width, height: node.kind === "fanout" ? size.seats : size.height };
}

/** One outer lane per `loop_back`, reusing the IR's own dedupe and visit caps. */
function collectLoopEdges(
  graph: WorkflowGraph,
  branchHeads: ReadonlySet<NodeId>,
): readonly FlowLoopEdge[] {
  return loopJumpsOf(graph)
    .filter((jump) => !branchHeads.has(jump.to))
    .map((jump, index) => ({
      id: `loop-${index}:${jump.from}->${jump.to}`, source: jump.from, target: jump.to,
      maxVisits: jump.maxVisits, label: jump.label, spanOffset: index }));
}

export function computeFlowLayout(
  graph: WorkflowGraph,
  options: { direction: FlowDirection; compact?: boolean },
): FlowLayout {
  const compact = options.compact === true;
  const branches = findLoopOnlyBranches(graph);
  const branchHeads = new Set(branches.flatMap((branch) => branch.body));
  const baseLoops = collectLoopEdges(graph, branchHeads);
  const closing = new Set(branches.map((branch) => `${branch.closingEdge.from}->${branch.closingEdge.to}`));
  // A loop body's closing edge is a forward edge running backwards; it leaves the
  // ranks and joins the outer lanes, where the sweep already draws it.
  const returnEdges: FlowReturnEdge[] = branches.map((branch) => ({
    source: branch.closingEdge.from, target: branch.closingEdge.to }));
  const loops: readonly FlowLoopEdge[] = [...baseLoops, ...branches.map((branch, index) => ({
    id: `return-${index}:${branch.closingEdge.from}->${branch.closingEdge.to}`,
    source: branch.closingEdge.from, target: branch.closingEdge.to,
    maxVisits: branch.maxVisits, label: "循环修复分支",
    spanOffset: baseLoops.length + index }))];
  if (graph.nodes.length === 0) {
    return { nodes: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, loopEdges: loops,
      returnEdges: [], branchEdges: [] };
  }

  const rank = new dagre.graphlib.Graph();
  rank.setGraph({
    rankdir: options.direction, align: "UL",
    nodesep: compact ? 32 : 48, ranksep: compact ? 58 : 88, marginx: 24, marginy: 24 });
  rank.setDefaultEdgeLabel(() => ({}));

  const boxes = new Map<NodeId, FlowNodeBox>();
  // Declare the spine before the loop bodies: Dagre breaks a sibling tie by
  // declaration order, so this keeps the main line on the upper row and hangs
  // the retry branch underneath it instead of swapping the two.
  const ordered = [
    ...graph.nodes.filter((node) => !branchHeads.has(node.id)),
    ...graph.nodes.filter((node) => branchHeads.has(node.id))];
  for (const node of ordered) {
    const size = footprint(node, compact);
    rank.setNode(node.id, { width: size.width, height: size.height });
    boxes.set(node.id, { id: node.id, x: 0, y: 0, ...size });
  }

  // Layout-only ranks first: the router really does hand work to the loop body
  // head, and inserting before the spine keeps the spine on the upper row while
  // the retry branch hangs underneath it.
  for (const branch of branches) {
    rank.setEdge(branch.routerId, branch.body[0]);
  }
  const placed = new Set(boxes.keys());
  for (const edge of graph.edges) {
    if (edge.kind === "loop_back" || !placed.has(edge.from) || !placed.has(edge.to)) continue;
    if (closing.has(`${edge.from}->${edge.to}`)) continue;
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

  return {
    nodes, bounds: { minX, minY, maxX, maxY }, loopEdges: loops, returnEdges,
    branchEdges: branches.map((branch) => ({
      id: `branch:${branch.routerId}->${branch.body[0]}`,
      source: branch.routerId, target: branch.body[0],
      label: "修复分支", maxVisits: branch.maxVisits })) };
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
 * Whole-graph fit, with React Flow's own padding and cap, computed here so a fit
 * never depends on the library's asynchronous `fitView` queue.
 */
export function fitViewport(bounds: FlowBounds, width: number, height: number): ViewportState {
  const spanX = Math.max(bounds.maxX - bounds.minX, 1);
  const spanY = Math.max(bounds.maxY - bounds.minY, 1);
  const zoom = Math.max(
    Math.min(
      width / (spanX * (1 + FIT_PADDING)),
      height / (spanY * (1 + FIT_PADDING)),
      FIT_MAX_ZOOM),
    0.02);
  return {
    x: width / 2 - ((bounds.minX + bounds.maxX) / 2) * zoom,
    y: height / 2 - ((bounds.minY + bounds.maxY) / 2) * zoom,
    zoom };
}

/**
 * The first frame of the canvas.
 *
 */
export function initialViewport(input: {
  readonly bounds: FlowBounds; readonly width: number; readonly height: number;
  readonly compact: boolean; readonly direction: FlowDirection;
  readonly loopLanes: number; readonly anchor: FlowNodeBox | null;
}): ViewportState {
  const framed = fitViewport(
    fitBounds(input.bounds, input.loopLanes, input.direction), input.width, input.height);
  if (input.compact || input.anchor === null || framed.zoom >= FULL_FIT_ZOOM_FLOOR) return framed;
  const anchor = input.anchor;
  const zoom = READABLE_ZOOM;
  return input.direction === "LR"
    ? { zoom,
        x: ANCHOR_MARGIN - anchor.x * zoom,
        y: input.height / 2 - (anchor.y + anchor.height / 2) * zoom }
    : { zoom,
        x: input.width / 2 - (anchor.x + anchor.width / 2) * zoom,
        y: ANCHOR_MARGIN - anchor.y * zoom };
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
