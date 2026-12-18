import "@xyflow/react/dist/style.css";
import "./workflow-flow.css";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import {
  Background, BackgroundVariant, MiniMap, Panel, ReactFlow, ReactFlowProvider,
  useReactFlow, type EdgeTypes, type NodeTypes,
} from "@xyflow/react";
import { graphNodeMap, type WorkflowGraph } from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";
import type { NodeRuntime } from "./dag-layers.ts";
import { FlowNodeView, type FlowNodeData, type WorkflowFlowNode } from "./FlowNode.tsx";
import {
  WorkflowForwardEdge, WorkflowLoopBackEdge, type ForwardEdgeData, type LoopEdgeData,
  type WorkflowForwardEdge as ForwardEdge, type WorkflowLoopEdge as LoopEdge,
} from "./FlowEdge.tsx";
import { computeFlowLayout, type FlowBounds, type FlowDirection } from "./flow-layout.ts";
import { kindTone } from "./node-visuals.ts";

/**
 * The streaming DAG canvas, powered by React Flow and Dagre.
 *
 * Geometry comes from one pure layout pass (`flow-layout.ts`), so every surface
 * paints the identical picture and nothing overlaps at any width. Each instance
 * owns its own provider, which keeps a Workbench canvas and an open approval
 * dialog independent, and wheel zoom is confined to the full-page Workbench so
 * dialogs, settings, and thread tabs never hijack scroll.
 */

export type WorkflowCanvasSurface = "workbench" | "dialog" | "compact";

export interface WorkflowDagCanvasProps {
  readonly graph: WorkflowGraph;
  readonly runtimeByNode?: ReadonlyMap<NodeId, NodeRuntime>;
  readonly blockedReasons?: ReadonlyMap<NodeId, string>;
  readonly selectedNodeId?: NodeId | null;
  readonly onSelectNode?: (nodeId: NodeId) => void;
  readonly compact?: boolean;
  readonly className?: string;
  /** Where the canvas lives; decides defaults for direction, height, and wheel. */
  readonly surface?: WorkflowCanvasSurface;
  readonly heightClassName?: string;
}

const NODE_TYPES: NodeTypes = { workflow: FlowNodeView };
const EDGE_TYPES: EdgeTypes = { forward: WorkflowForwardEdge, loopBack: WorkflowLoopBackEdge };
const SURFACE_HEIGHT: Record<WorkflowCanvasSurface, string> = {
  workbench: "h-[520px] @min-[64rem]:h-[560px]", dialog: "h-[360px]", compact: "h-[250px]",
};
const FIT_PADDING = 0.16;
const FIT_MAX_ZOOM = 1.05;

/**
 * React Flow's own fit math, computed here so a fit never depends on the
 * library's asynchronous `fitView` queue: same padding, same clamp, same centre.
 */
function fitViewport(
  bounds: FlowBounds,
  width: number,
  height: number,
  compact: boolean,
  lanes = 0,
) {
  // Loop-back arcs and their `↺ 最多 N 轮` pill sit outside the node box, so the
  // initial frame is padded by the lanes actually drawn.
  const padded: FlowBounds = lanes === 0 ? bounds : {
    ...bounds,
    maxY: bounds.maxY + 42 + lanes * 26,
    maxX: bounds.maxX + 44 + lanes * 28 };
  const spanX = Math.max(padded.maxX - padded.minX, 1);
  const spanY = Math.max(padded.maxY - padded.minY, 1);
  const zoom = Math.min(width / (spanX * (1 + FIT_PADDING)), height / (spanY * (1 + FIT_PADDING)));
  const clamped = Math.min(Math.max(zoom, compact ? 0.12 : 0.5), FIT_MAX_ZOOM);
  return {
    x: width / 2 - ((padded.minX + padded.maxX) / 2) * clamped,
    y: height / 2 - ((padded.minY + padded.maxY) / 2) * clamped,
    zoom: clamped,
  };
}

interface ToolbarProps {
  readonly direction: FlowDirection;
  readonly onDirection: (direction: FlowDirection) => void;
  readonly onFit: () => void;
  readonly compact: boolean;
  readonly minimap: boolean;
  readonly minimapAvailable: boolean;
  readonly onMinimap: () => void;
}

/** Icon strokes for the toolbar; 14px marks read faster than five labels. */
const TOOL_PATHS = {
  flip: ["M4.5 8.5h11l-3-3", "M19.5 15.5h-11l3 3"],
  zoomIn: ["M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z", "M15.8 15.8L20 20", "M11 8v6", "M8 11h6"],
  zoomOut: ["M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z", "M15.8 15.8L20 20", "M8 11h6"],
  fit: ["M4.5 9V4.5H9", "M19.5 9V4.5H15", "M4.5 15v4.5H9", "M19.5 15v4.5H15"],
  map: ["M4.5 6.5l4.5-2 6 2 4.5-2v13l-4.5 2-6-2-4.5 2z", "M9 4.5v13", "M15 6.5v13"],
} as const;

function ToolIcon({ paths }: { readonly paths: readonly string[] }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-3.5">
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

/** Native `@bb-ui/button` controls; React Flow's own `<Controls>` is not used. */
function CanvasToolbar({ direction, onDirection, onFit, compact, minimap, minimapAvailable, onMinimap }: ToolbarProps) {
  const { zoomIn, zoomOut } = useReactFlow();
  return (
    <Panel position="top-right" className="wh-flow-toolbar">
      <Button type="button" size="sm" variant="ghost" className="px-2"
        aria-label={direction === "LR" ? "切换为纵向布局" : "切换为横向布局"}
        onClick={() => onDirection(direction === "LR" ? "TB" : "LR")}>
        <ToolIcon paths={TOOL_PATHS.flip} />
      </Button>
      {compact ? null : (
        <>
          <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="放大画布"
            onClick={() => void zoomIn({ duration: 160 })}><ToolIcon paths={TOOL_PATHS.zoomIn} /></Button>
          <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="缩小画布"
            onClick={() => void zoomOut({ duration: 160 })}><ToolIcon paths={TOOL_PATHS.zoomOut} /></Button>
        </>
      )}
      <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="缩放到全图"
        onClick={onFit}><ToolIcon paths={TOOL_PATHS.fit} /></Button>
      {minimapAvailable ? (
        <Button type="button" size="sm" variant={minimap ? "secondary" : "ghost"} className="px-2"
          aria-pressed={minimap} aria-label="显示或隐藏小地图" onClick={onMinimap}>
          <ToolIcon paths={TOOL_PATHS.map} />
        </Button>
      ) : null}
    </Panel>
  );
}

function FlowSurface({
  graph, runtimeByNode, blockedReasons, selectedNodeId = null, onSelectNode,
  compact = false, surface, className, heightClassName,
}: WorkflowDagCanvasProps & { readonly surface: WorkflowCanvasSurface }) {
  const [direction, setDirection] = useState<FlowDirection>(surface === "compact" ? "TB" : "LR");
  const [minimap, setMinimap] = useState(surface === "workbench" && graph.nodes.length >= 6);
  const host = useRef<HTMLDivElement | null>(null);
  const [pane, setPane] = useState({ width: 0, height: 0 });
  const { setViewport } = useReactFlow();
  const layout = useMemo(() => computeFlowLayout(graph, { direction, compact }), [graph, direction, compact]);
  const nodesById = useMemo(() => graphNodeMap(graph), [graph]);
  const boxesById = useMemo(() => new Map(layout.nodes.map((box) => [box.id, box])), [layout]);

  const flowNodes = useMemo<WorkflowFlowNode[]>(
    () => layout.nodes.flatMap((box) => {
      const node = nodesById.get(box.id);
      if (!node) return [];
      const data: FlowNodeData = {
        node,
        runtime: runtimeByNode?.get(box.id),
        blockedReason: blockedReasons?.get(box.id) ?? null,
        compact,
        horizontal: direction === "LR",
        onSelect: onSelectNode };
      return [{
        id: box.id, type: "workflow", position: { x: box.x, y: box.y },
        width: box.width, height: box.height, draggable: false, selectable: true,
        selected: box.id === selectedNodeId, ariaLabel: node.label, data }];
    }),
    [layout, nodesById, runtimeByNode, blockedReasons, selectedNodeId, compact, direction, onSelectNode],
  );

  const flowEdges = useMemo<(ForwardEdge | LoopEdge)[]>(() => {
    const edges: (ForwardEdge | LoopEdge)[] = graph.edges.flatMap((edge, index) => {
      if (edge.kind === "loop_back") return [];
      const from = runtimeByNode?.get(edge.from)?.status;
      const to = runtimeByNode?.get(edge.to)?.status;
      const data: ForwardEdgeData = {
        active: from === "passed" && (to === "running" || to === "awaiting_human"),
        done: from === "passed" && to === "passed",
        highlighted: selectedNodeId === edge.from || selectedNodeId === edge.to,
        label: edge.label ?? null };
      return [{
        id: `f${index}:${edge.from}->${edge.to}`, type: "forward" as const,
        source: edge.from, target: edge.to, selectable: false, data }];
    });
    for (const loop of layout.loopEdges) {
      const source = boxesById.get(loop.source);
      const target = boxesById.get(loop.target);
      if (!source || !target) continue;
      const data: LoopEdgeData = {
        direction, bounds: layout.bounds, source, target, lane: loop.spanOffset,
        maxVisits: loop.maxVisits, label: loop.label,
        highlighted: selectedNodeId === loop.target,
        onFocus: (nodeId) => onSelectNode?.(nodeId) };
      edges.push({
        id: loop.id, type: "loopBack", source: loop.source, target: loop.target,
        selectable: false, data });
    }
    return edges;
  }, [graph, runtimeByNode, selectedNodeId, direction, layout, boxesById, onSelectNode]);

  // Measure synchronously, before the canvas paints: a fit computed from a real
  // box from the first frame beats one that waits for a measurement callback.
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      setPane((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fit = () => {
    if (pane.width === 0 || pane.height === 0) return;
    void setViewport(
      fitViewport(layout.bounds, pane.width, pane.height, compact, layout.loopEdges.length),
      { duration: 160 },
    );
  };

  // Selection is owned by the page: ignore React Flow's own node diff.
  const onNodesChange = useCallback(() => undefined, []);
  // The shape key carries geometry, so React Flow re-mounts (and re-fits) only
  // when the graph actually moved — never on a status repaint.
  const shape = layout.nodes.map((box) => `${box.id}:${Math.round(box.x)},${Math.round(box.y)}`).join(";");
  const minimapAvailable = !compact && graph.nodes.length >= 5;
  const wheel = surface === "workbench";

  return (
    <div ref={host} className={`wh-flow-canvas min-w-0 ${heightClassName ?? SURFACE_HEIGHT[surface]} ${className ?? ""}`}>
      {pane.width === 0 || pane.height === 0 ? null : (
        <ReactFlow
        key={`${direction}|${shape}|${compact}`}
        defaultViewport={fitViewport(layout.bounds, pane.width, pane.height, compact, layout.loopEdges.length)}
        nodes={flowNodes} edges={flowEdges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES}
        onNodesChange={onNodesChange}
        nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} elementsSelectable
        panOnDrag zoomOnDoubleClick={false} minZoom={0.1} maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
        zoomOnScroll={wheel} preventScrolling={wheel}
        aria-label="工作流图画布"
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} />
        {minimapAvailable && minimap ? (
          <MiniMap pannable zoomable position="bottom-right" className="wh-flow-minimap"
            nodeColor={(node) => kindTone((node.data as FlowNodeData).node.kind).minimap} />
        ) : null}
        <CanvasToolbar direction={direction} onDirection={setDirection} onFit={fit}
          compact={compact} minimap={minimap} minimapAvailable={minimapAvailable}
          onMinimap={() => setMinimap(!minimap)} />
        </ReactFlow>
      )}
    </div>
  );
}

export function WorkflowDagCanvas(props: WorkflowDagCanvasProps) {
  const surface = props.surface ?? (props.compact === true ? "compact" : "workbench");
  if (props.graph.nodes.length === 0) {
    return (
      <EmptyStatePanel className={props.className}>
        运行快照里没有任何节点；请换一个预设，或先合成一张图。
      </EmptyStatePanel>
    );
  }
  return (
    <ReactFlowProvider>
      <FlowSurface {...props} surface={surface} />
    </ReactFlowProvider>
  );
}
