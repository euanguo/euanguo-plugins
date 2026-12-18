import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { graphNodeMap, type WorkflowGraph } from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";
import { computeDagLayers, type NodeRuntime } from "./dag-layers.ts";
import { NodeCard } from "./NodeCard.tsx";

/**
 * Layered document-flow DAG with a measured SVG overlay.
 *
 * Rows are ordinary flex/grid layers, so a fan-out that expands in place pushes
 * every later layer down and cards never overlap — at 360px, in a sidebar, or
 * under 768px. The overlay only draws what the DOM already laid out: it measures
 * `[data-node-id]` rects under a `ResizeObserver` and repaints Bezier forward
 * edges. `loop_back` edges never enter the overlay; they become side badges.
 */

export interface WorkflowDagCanvasProps {
  readonly graph: WorkflowGraph;
  readonly runtimeByNode?: ReadonlyMap<NodeId, NodeRuntime>;
  readonly blockedReasons?: ReadonlyMap<NodeId, string>;
  readonly selectedNodeId?: NodeId | null;
  readonly onSelectNode?: (nodeId: NodeId) => void;
  readonly compact?: boolean;
  readonly className?: string;
}

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface Connector {
  readonly id: string;
  readonly d: string;
  readonly active: boolean;
}

interface Box {
  readonly width: number;
  readonly height: number;
}

function verticalPath(from: Rect, to: Rect): string {
  const x1 = from.left + from.width / 2;
  const y1 = from.top + from.height;
  const x2 = to.left + to.width / 2;
  const y2 = to.top;
  const bend = Math.max(12, (y2 - y1) / 2);
  return `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`;
}

/** A same-row or backward edge goes around the side instead of through cards. */
function sidePath(from: Rect, to: Rect): string {
  const forward = to.left >= from.left;
  const x1 = forward ? from.left + from.width : from.left;
  const y1 = from.top + from.height / 2;
  const x2 = forward ? to.left : to.left + to.width;
  const y2 = to.top + to.height / 2;
  const bend = Math.max(24, Math.abs(x2 - x1) / 2);
  const sign = forward ? 1 : -1;
  return `M ${x1} ${y1} C ${x1 + sign * bend} ${y1}, ${x2 - sign * bend} ${y2}, ${x2} ${y2}`;
}

export function WorkflowDagCanvas({
  graph,
  runtimeByNode,
  blockedReasons,
  selectedNodeId = null,
  onSelectNode,
  compact = false,
  className,
}: WorkflowDagCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const [connectors, setConnectors] = useState<readonly Connector[]>([]);
  const [box, setBox] = useState<Box>({ width: 0, height: 0 });
  const [focusNodeId, setFocusNodeId] = useState<NodeId | null>(null);
  const markerId = `wh-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const layout = useMemo(() => computeDagLayers(graph), [graph]);
  const nodesById = useMemo(() => graphNodeMap(graph), [graph]);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const origin = container.getBoundingClientRect();
    const rects = new Map<string, Rect>();
    for (const element of container.querySelectorAll<HTMLElement>("[data-node-id]")) {
      const id = element.dataset["nodeId"];
      if (!id) continue;
      const rect = element.getBoundingClientRect();
      rects.set(id, {
        left: rect.left - origin.left,
        top: rect.top - origin.top,
        width: rect.width,
        height: rect.height,
      });
    }

    const active = new Set<string>();
    const selected = selectedNodeId ?? focusNodeId;
    if (selected) {
      active.add(selected);
      for (const edge of graph.edges) {
        if (edge.from === selected) active.add(edge.to);
        if (edge.to === selected) active.add(edge.from);
      }
    }

    const next: Connector[] = [];
    for (const [index, edge] of graph.edges.entries()) {
      if (edge.kind !== "sequence") continue;
      const from = rects.get(edge.from);
      const to = rects.get(edge.to);
      if (!from || !to) continue;
      const sameRow = to.top < from.top + from.height;
      next.push({
        id: `${edge.from}-${edge.to}-${index}`,
        d: sameRow ? sidePath(from, to) : verticalPath(from, to),
        active: active.has(edge.from) && active.has(edge.to),
      });
    }

    setConnectors(next);
    setBox({ width: container.clientWidth, height: container.scrollHeight });
  }, [focusNodeId, graph, selectedNodeId]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const schedule = () => {
      if (frameRef.current !== null) return;
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        measure();
      });
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(container);
    for (const element of container.querySelectorAll("[data-node-id]")) {
      observer.observe(element);
    }
    window.addEventListener("resize", schedule);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [measure]);

  if (graph.nodes.length === 0) {
    return (
      <EmptyStatePanel className={className}>
        运行快照里没有任何节点；请换一个预设，或先合成一张图。
      </EmptyStatePanel>
    );
  }

  return (
    <div className={className}>
      <div className="@container relative min-w-0">
        <svg
          aria-hidden
          className="pointer-events-none absolute left-0 top-0 z-0 text-border"
          width={box.width}
          height={box.height}
          viewBox={`0 0 ${Math.max(1, box.width)} ${Math.max(1, box.height)}`}
        >
          <defs>
            <marker
              id={markerId}
              viewBox="0 0 8 8"
              refX={6}
              refY={4}
              markerWidth={5}
              markerHeight={5}
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 8 4 L 0 8 z" fill="currentColor" />
            </marker>
          </defs>
          {connectors.map((connector) => (
            <path
              key={connector.id}
              d={connector.d}
              fill="none"
              stroke="currentColor"
              strokeWidth={connector.active ? 2 : 1.25}
              strokeDasharray={connector.active ? undefined : "4 3"}
              markerEnd={`url(#${markerId})`}
              className={connector.active ? "text-primary" : undefined}
            />
          ))}
        </svg>

        <div ref={containerRef} className="relative z-10 flex min-w-0 flex-col gap-5">
          {layout.layers.map((layer) => (
            <div key={layer.depth} className="min-w-0">
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-subtle-foreground">
                第 {layer.depth + 1} 层
              </p>
              <div className="grid min-w-0 gap-2 @min-[30rem]:grid-cols-2 @min-[52rem]:grid-cols-3">
                {layer.nodeIds.map((nodeId) => {
                  const node = nodesById.get(nodeId);
                  if (!node) return null;
                  return (
                    <NodeCard
                      key={node.id}
                      node={node}
                      runtime={runtimeByNode?.get(node.id)}
                      selected={selectedNodeId === node.id}
                      highlighted={focusNodeId === node.id}
                      blockedReason={blockedReasons?.get(node.id) ?? null}
                      compact={compact}
                      onSelect={(id) => {
                        setFocusNodeId(id);
                        onSelectNode?.(id);
                      }}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      {layout.loopJumps.length > 0 ? (
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-subtle-foreground">回跳边</span>
          {layout.loopJumps.map((jump) => (
            <Button
              key={`${jump.from}-${jump.to}`}
              type="button"
              size="sm"
              variant={focusNodeId === jump.to ? "secondary" : "outline"}
              className="gap-1 font-mono"
              onClick={() => {
                setFocusNodeId(jump.to);
                onSelectNode?.(jump.to);
              }}
            >
              ↺ max {jump.maxVisits}
              <span className="truncate text-[11px] font-sans text-subtle-foreground">
                {jump.from} → {jump.to}
              </span>
            </Button>
          ))}
        </div>
      ) : null}

      {layout.cyclic.length > 0 ? (
        <p className="mt-2 text-[11px] text-destructive">
          正向边仍有环：{layout.cyclic.join("、")}；策略校验会拒绝这张图。
        </p>
      ) : null}
    </div>
  );
}
