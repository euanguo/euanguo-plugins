import "@xyflow/react/dist/style.css";
import "./workflow-flow.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import {
  Background, BackgroundVariant, MiniMap, Panel, ReactFlow, ReactFlowProvider,
  useReactFlow, type EdgeTypes, type NodeTypes,
} from "@xyflow/react";
import { graphNodeMap, type WorkflowGraph, type WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";
import type { NodeRuntime } from "../../hooks/dag-layers.ts";
import { FlowNodeView, type FlowNodeData, type WorkflowFlowNode } from "./FlowNode.tsx";
import {
  WorkflowForwardEdge, WorkflowLoopBackEdge, type EdgeInsertPoint, type ForwardEdgeData,
  type LoopEdgeData, type WorkflowForwardEdge as ForwardEdge, type WorkflowLoopEdge as LoopEdge,
} from "./FlowEdge.tsx";
import {
  computeFlowLayout, connectedNeighborhood, fitBounds, fitViewport, initialViewport,
  type FlowDirection,
} from "./flow-layout.ts";
import { createQuickInsertNode, type QuickInsertKind } from "../../hooks/graph-draft.ts";
import { clonePackNodeForGraph, type InsertPreset } from "./insert-presets.ts";
import { kindTone } from "./node-visuals.ts";

/**
 * The streaming DAG canvas, powered by React Flow and Dagre.
 *
 */

export type WorkflowCanvasSurface = "workbench" | "dialog" | "compact";

export type { InsertPreset } from "./insert-presets.ts";

export interface WorkflowDagCanvasProps {
  readonly graph: WorkflowGraph;
  readonly runtimeByNode?: ReadonlyMap<NodeId, NodeRuntime>;
  readonly blockedReasons?: ReadonlyMap<NodeId, string>;
  readonly selectedNodeId?: NodeId | null;
  readonly onSelectNode?: (nodeId: NodeId) => void;
  readonly compact?: boolean; readonly className?: string;
  /** Where the canvas lives; decides defaults for direction, height, and wheel. */
  readonly surface?: WorkflowCanvasSurface; readonly heightClassName?: string;
  /** Pre-approval editing: renders the midpoint `(+)` insert triggers. */
  readonly editable?: boolean;
  readonly insertPresets?: readonly InsertPreset[];
  readonly defaultProfile?: string;
  readonly onInsertOnEdge?: (edge: { readonly from: NodeId; readonly to: NodeId }, node: WorkflowNodeSpec) => void;
}

const NODE_TYPES: NodeTypes = { workflow: FlowNodeView };
const EDGE_TYPES: EdgeTypes = { forward: WorkflowForwardEdge, loopBack: WorkflowLoopBackEdge };
const SURFACE_HEIGHT: Record<WorkflowCanvasSurface, string> = {
  workbench: "h-[520px] @min-[64rem]:h-[560px]", dialog: "h-[360px]", compact: "h-[250px]" };

/** The four primitives a midpoint `(+)` mints without asking for parameters. */
const INSERT_PRIMITIVES: readonly { readonly kind: QuickInsertKind; readonly label: string }[] = [
  { kind: "agent", label: "模型步骤" }, { kind: "fanout", label: "并行扇出" },
  { kind: "host_exec", label: "项目门禁" }, { kind: "human_gate", label: "人工审批" } ];

interface ToolbarProps {
  readonly direction: FlowDirection; readonly onDirection: (direction: FlowDirection) => void;
  readonly onFit: () => void; readonly compact: boolean; readonly minimap: boolean;
  readonly minimapAvailable: boolean; readonly onMinimap: () => void;
}

const TOOL_PATHS = {
  flip: ["M4.5 8.5h11l-3-3", "M19.5 15.5h-11l3 3"],
  zoomIn: ["M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z", "M15.8 15.8L20 20", "M11 8v6", "M8 11h6"],
  zoomOut: ["M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z", "M15.8 15.8L20 20", "M8 11h6"],
  fit: ["M4.5 9V4.5H9", "M19.5 9V4.5H15", "M4.5 15v4.5H9", "M19.5 15v4.5H15"],
  map: ["M4.5 6.5l4.5-2 6 2 4.5-2v13l-4.5 2-6-2-4.5 2z", "M9 4.5v13", "M15 6.5v13"] } as const;

function ToolIcon({ paths }: { readonly paths: readonly string[] }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-3.5">
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

function CanvasToolbar({ direction, onDirection, onFit, compact, minimap, minimapAvailable, onMinimap }: ToolbarProps) {
  const { zoomIn, zoomOut } = useReactFlow();
  return (
    <Panel position="bottom-center" className="wh-flow-toolbar">
      <Button type="button" size="sm" variant="ghost" className="px-2" onClick={() => onDirection(direction === "LR" ? "TB" : "LR")}
        aria-label={direction === "LR" ? "切换为纵向布局" : "切换为横向布局"}><ToolIcon paths={TOOL_PATHS.flip} /></Button>
      {compact ? null : (
        <>
          <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="放大画布"
            onClick={() => void zoomIn({ duration: 160 })}><ToolIcon paths={TOOL_PATHS.zoomIn} /></Button>
          <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="缩小画布"
            onClick={() => void zoomOut({ duration: 160 })}><ToolIcon paths={TOOL_PATHS.zoomOut} /></Button>
        </>
      )}
      <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="缩放到全图" onClick={onFit}><ToolIcon paths={TOOL_PATHS.fit} /></Button>
      {minimapAvailable ? (
        <Button type="button" size="sm" variant={minimap ? "secondary" : "ghost"} className="px-2" aria-label="显示或隐藏小地图"
          aria-pressed={minimap} onClick={onMinimap}><ToolIcon paths={TOOL_PATHS.map} /></Button>
      ) : null}
    </Panel>
  );
}

interface InsertMenuRow { readonly id: string; readonly label: string; readonly hint?: string; readonly node: WorkflowNodeSpec }

interface InsertMenuGroup { readonly title: string; readonly rows: readonly InsertMenuRow[] }

interface InsertMenuProps {
  readonly transition: { readonly from: string; readonly to: string };
  readonly groups: readonly InsertMenuGroup[];
  readonly onPick: (node: WorkflowNodeSpec) => void; readonly onCancel: () => void;
}

function InsertMenu({ transition, groups, onPick, onCancel }: InsertMenuProps) {
  return (
    <Panel position="top-center">
      <div className="w-[min(16rem,calc(100vw-2rem))] rounded-xl border border-border bg-card/95 p-2 shadow-lg backdrop-blur-sm">
        <p className="min-w-0 truncate px-1 pb-1.5 text-[11px] text-muted-foreground">
          在「{transition.from}」与「{transition.to}」之间插入
        </p>
        <div className="wh-scroll max-h-[min(16rem,52dvh)] overflow-y-auto">
          {groups.map((group) => (
            <div key={group.title} className="pb-1">
              <p className="px-1 pt-1 pb-0.5 text-[10px] font-medium tracking-wide text-subtle-foreground">{group.title}</p>
              <div className="flex flex-col gap-0.5">
                {group.rows.map((row) => (
                  <Button key={row.id} type="button" size="sm" variant="ghost" className="justify-start" onClick={() => onPick(row.node)}>
                    <span className="min-w-0 truncate">{row.label}</span>
                    {row.hint ? <span className="ml-auto shrink-0 text-[10px] text-subtle-foreground">{row.hint}</span> : null}
                  </Button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <Button type="button" size="sm" variant="outline" className="w-full" onClick={onCancel}>取消</Button>
      </div>
    </Panel>
  );
}

/**
 * React Flow stamps its own `.light` / `.dark` word on the canvas root and would
 * force `.light` inside a dark BB shell; mirroring BB's real class keeps the CSS
 * re-anchor and that attribute in step under any skin.
 */
function useDocumentTheme(): "light" | "dark" {
  const read = () => (typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light");
  const [theme, setTheme] = useState<"light" | "dark">(read);
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setTheme(root.classList.contains("dark") ? "dark" : "light");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/** The card a wide graph opens on: live trouble first, then the entry node. */
function anchorOf(graph: WorkflowGraph, runtimeByNode: ReadonlyMap<NodeId, NodeRuntime> | undefined): NodeId | null {
  if (runtimeByNode) {
    for (const status of ["awaiting_human", "running", "failed"]) {
      const found = graph.nodes.find((node) => runtimeByNode.get(node.id)?.status === status);
      if (found) return found.id;
    }
  }
  return graph.nodes.some((node) => node.id === graph.entryNodeId)
    ? graph.entryNodeId
    : (graph.nodes[0]?.id ?? null);
}

function FlowSurface({
  graph, runtimeByNode, blockedReasons, selectedNodeId = null, onSelectNode,
  compact = false, surface, className, heightClassName, editable = false, insertPresets,
  defaultProfile = "coder_standard", onInsertOnEdge,
}: WorkflowDagCanvasProps & { readonly surface: WorkflowCanvasSurface }) {
  const [dirOverride, setDirOverride] = useState<FlowDirection | null>(null);
  const [minimapOverride, setMinimapOverride] = useState<boolean | null>(null);
  const [insert, setInsert] = useState<EdgeInsertPoint | null>(null);
  const [hoverId, setHoverId] = useState<NodeId | null>(null);
  const host = useRef<HTMLDivElement | null>(null);
  const [pane, setPane] = useState({ width: 0, height: 0 });
  const { setViewport } = useReactFlow();
  const narrow = pane.width > 0 && pane.width < 560;
  const direction: FlowDirection = dirOverride ?? (surface === "compact" || narrow ? "TB" : "LR");
  const minimap = minimapOverride ?? (surface === "workbench" && graph.nodes.length >= 6 && pane.width >= 640);
  const layout = useMemo(() => computeFlowLayout(graph, { direction, compact }), [graph, direction, compact]);
  const nodesById = useMemo(() => graphNodeMap(graph), [graph]);
  const boxesById = useMemo(() => new Map(layout.nodes.map((box) => [box.id, box])), [layout]);
  const existingIds = useMemo(() => new Set(graph.nodes.map((node) => node.id)), [graph]);
  const returned = useMemo(
    () => new Set(layout.returnEdges.map((edge) => `${edge.source}->${edge.target}`)), [layout]);
  const insertable = editable && onInsertOnEdge !== undefined;
  // A selection only brightens its own edges; a hover spotlights the lineage.
  const focusId = hoverId ?? selectedNodeId;
  const neighborhood = useMemo(() => connectedNeighborhood(graph, hoverId), [graph, hoverId]);

  const flowNodes = useMemo<WorkflowFlowNode[]>(
    () => layout.nodes.flatMap((box) => {
      const node = nodesById.get(box.id);
      if (!node) return [];
      const data: FlowNodeData = {
        node, runtime: runtimeByNode?.get(box.id), blockedReason: blockedReasons?.get(box.id) ?? null,
        compact, horizontal: direction === "LR", onSelect: onSelectNode,
        dimmed: neighborhood !== null && !neighborhood.has(box.id) };
      return [{
        id: box.id, type: "workflow", position: { x: box.x, y: box.y },
        width: box.width, height: box.height, draggable: false, selectable: true,
        selected: box.id === selectedNodeId, ariaLabel: node.label, data }];
    }),
    [layout, nodesById, runtimeByNode, blockedReasons, selectedNodeId, compact, direction, onSelectNode, neighborhood],
  );

  const flowEdges = useMemo<(ForwardEdge | LoopEdge)[]>(() => {
    const moving = (from: string | undefined, to: string | undefined): boolean =>
      from === "passed" && (to === "running" || to === "awaiting_human");
    const edges: (ForwardEdge | LoopEdge)[] = graph.edges.flatMap((edge, index) => {
      if (edge.kind === "loop_back") return [];
      // A loop body's closing edge runs backwards; its outer lane draws it.
      if (returned.has(`${edge.from}->${edge.to}`)) return [];
      const from = runtimeByNode?.get(edge.from)?.status;
      const to = runtimeByNode?.get(edge.to)?.status;
      const data: ForwardEdgeData = {
        active: moving(from, to), done: from === "passed" && to === "passed",
        highlighted: focusId === edge.from || focusId === edge.to,
        dimmed: neighborhood !== null && !(neighborhood.has(edge.from) && neighborhood.has(edge.to)),
        label: edge.label ?? null, onInsert: insertable ? setInsert : undefined };
      return [{
        id: `f${index}:${edge.from}->${edge.to}`, type: "forward" as const,
        source: edge.from, target: edge.to, selectable: false, data }];
    });
    for (const branch of layout.branchEdges) {
      const data: ForwardEdgeData = {
        active: moving(runtimeByNode?.get(branch.source)?.status, runtimeByNode?.get(branch.target)?.status),
        done: false, dashed: true,
        highlighted: focusId === branch.source || focusId === branch.target,
        dimmed: neighborhood !== null && !(neighborhood.has(branch.source) && neighborhood.has(branch.target)),
        label: `${branch.label} · 最多 ${branch.maxVisits} 轮` };
      edges.push({ id: branch.id, type: "forward", source: branch.source, target: branch.target, selectable: false, data });
    }
    for (const loop of layout.loopEdges) {
      const source = boxesById.get(loop.source);
      const target = boxesById.get(loop.target);
      if (!source || !target) continue;
      const data: LoopEdgeData = {
        direction, bounds: layout.bounds, source, target, lane: loop.spanOffset,
        maxVisits: loop.maxVisits, label: loop.label,
        active: moving(runtimeByNode?.get(loop.source)?.status, runtimeByNode?.get(loop.target)?.status),
        highlighted: focusId === loop.target || focusId === loop.source,
        onFocus: (nodeId) => onSelectNode?.(nodeId) };
      edges.push({ id: loop.id, type: "loopBack", source: loop.source, target: loop.target, selectable: false, data });
    }
    return edges;
  }, [graph, runtimeByNode, focusId, neighborhood, direction, layout, boxesById, onSelectNode, insertable, returned]);

  // Measure synchronously: a fit from a real box on the first frame beats one
  // that waits for a measurement callback.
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

  // Loop-back lanes live outside the node bounds, so the fit must cover them.
  const bounds = useMemo(() => fitBounds(layout.bounds, layout.loopEdges.length, direction), [layout, direction]);

  const fit = () => {
    if (pane.width === 0 || pane.height === 0) return;
    void setViewport(fitViewport(bounds, pane.width, pane.height), { duration: 160 });
  };

  const groups = useMemo<readonly InsertMenuGroup[]>(() => {
    const packs = (insertPresets ?? []).map((preset) => ({
      id: preset.id, label: preset.label,
      ...(preset.description === undefined ? {} : { hint: preset.description }), node: preset.node }));
    const primitives = INSERT_PRIMITIVES.map((primitive) => ({
      id: primitive.kind, label: primitive.label,
      node: createQuickInsertNode(primitive.kind, existingIds, defaultProfile) }));
    return [
      ...(packs.length === 0 ? [] : [{ title: "单节点技能包", rows: packs }]),
      { title: "基础节点", rows: primitives }];
  }, [insertPresets, existingIds, defaultProfile]);

  // Selection is owned by the page: ignore React Flow's node diff.
  const onNodesChange = useCallback(() => undefined, []);
  // The shape key carries geometry, so React Flow re-mounts (and re-fits) only
  // when the graph actually moved — never on a status repaint.
  const shape = layout.nodes.map((box) => `${box.id}:${Math.round(box.x)},${Math.round(box.y)}`).join(";");
  const theme = useDocumentTheme();
  const minimapAvailable = !compact && graph.nodes.length >= 5 && pane.width >= 480;
  const wheel = surface === "workbench";
  const anchorId = anchorOf(graph, runtimeByNode);
  const canHover = () => typeof window === "undefined" || window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  return (
    <div ref={host} className={`wh-flow-canvas min-w-0 ${heightClassName ?? SURFACE_HEIGHT[surface]} ${className ?? ""}`}>
      {pane.width === 0 || pane.height === 0 ? null : (
        <ReactFlow
        key={`${direction}|${shape}|${compact}`}
        defaultViewport={initialViewport({
          bounds: layout.bounds, width: pane.width, height: pane.height,
          compact, direction, loopLanes: layout.loopEdges.length,
          anchor: anchorId === null ? null : (boxesById.get(anchorId) ?? null) })}
        nodes={flowNodes} edges={flowEdges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES}
        onNodesChange={onNodesChange}
        onNodeMouseEnter={(_event, node) => { if (canHover()) setHoverId(node.id); }}
        onNodeMouseLeave={() => setHoverId(null)}
        nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} elementsSelectable
        panOnDrag zoomOnDoubleClick={false} minZoom={0.1} maxZoom={1.6}
        zoomOnScroll={wheel} preventScrolling={wheel} proOptions={{ hideAttribution: true }}
        colorMode={theme}
        aria-label="工作流图画布"
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
        {minimapAvailable && minimap ? (
          <MiniMap pannable zoomable position="bottom-right" className="wh-flow-minimap"
            nodeColor={(node) => kindTone((node.data as FlowNodeData).node.kind).minimap} />
        ) : null}
        {insert !== null && insertable ? (
          <InsertMenu
            transition={{ from: nodesById.get(insert.from)?.label ?? insert.from,
              to: nodesById.get(insert.to)?.label ?? insert.to }}
            groups={groups}
            onPick={(node) => {
              onInsertOnEdge({ from: insert.from, to: insert.to }, clonePackNodeForGraph(node, existingIds));
              setInsert(null);
            }}
            onCancel={() => setInsert(null)} />
        ) : null}
        <CanvasToolbar direction={direction} onDirection={setDirOverride} onFit={fit}
          compact={compact} minimap={minimap} minimapAvailable={minimapAvailable}
          onMinimap={() => setMinimapOverride(!minimap)} />
        </ReactFlow>
      )}
    </div>
  );
}

export function WorkflowDagCanvas(props: WorkflowDagCanvasProps) {
  const surface = props.surface ?? (props.compact === true ? "compact" : "workbench");
  if (props.graph.nodes.length === 0) {
    return <EmptyStatePanel className={props.className}>运行快照里没有任何节点；请换一个预设，或先合成一张图。</EmptyStatePanel>;
  }
  return (
    <ReactFlowProvider>
      <FlowSurface {...props} surface={surface} />
    </ReactFlowProvider>
  );
}
