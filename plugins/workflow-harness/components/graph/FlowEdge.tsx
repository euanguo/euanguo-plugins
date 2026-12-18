import {
  BaseEdge, EdgeLabelRenderer, Position, getSmoothStepPath,
  type Edge, type EdgeProps,
} from "@xyflow/react";
import type { NodeId } from "../../lib/ids.ts";
import type { FlowBounds, FlowDirection, FlowNodeBox } from "./flow-layout.ts";

/**
 * Two edge dialects for the flow canvas.
 *
 * `WorkflowForwardEdge` is the ordinary ranked transition: calm when idle,
 * emerald once both ends passed, marching dashes while work moves through it.
 * `WorkflowLoopBackEdge` is the bounded retry: it arcs outside the bounding box
 * on its own lane so several loops never collide, and its badge names the cap.
 */

export interface ForwardEdgeData extends Record<string, unknown> {
  readonly active: boolean;
  readonly done: boolean;
  readonly highlighted: boolean;
  readonly label: string | null;
}

export interface LoopEdgeData extends Record<string, unknown> {
  readonly direction: FlowDirection;
  readonly bounds: FlowBounds;
  readonly source: FlowNodeBox;
  readonly target: FlowNodeBox;
  readonly lane: number;
  readonly maxVisits: number;
  readonly label: string;
  readonly highlighted: boolean;
  readonly onFocus: (nodeId: NodeId) => void;
}

export type WorkflowForwardEdge = Edge<ForwardEdgeData, "forward">;
export type WorkflowLoopEdge = Edge<LoopEdgeData, "loopBack">;

/** A closed arrowhead pointing into the node the edge lands on. */
function arrowHead(x: number, y: number, side: Position): string {
  const [s, l] = [4.2, 8];
  switch (side) {
    case Position.Left:
      return `${x},${y} ${x - l},${y - s} ${x - l},${y + s}`;
    case Position.Right:
      return `${x},${y} ${x + l},${y - s} ${x + l},${y + s}`;
    case Position.Top:
      return `${x},${y} ${x - s},${y - l} ${x + s},${y - l}`;
    default:
      return `${x},${y} ${x - s},${y + l} ${x + s},${y + l}`;
  }
}

function forwardTone(data: ForwardEdgeData | undefined): string {
  if (data?.active) return "wh-edge-animated text-primary";
  if (data?.highlighted) return "text-primary";
  if (data?.done) return "text-emerald-600 dark:text-emerald-400";
  return "text-muted-foreground/50";
}

export function WorkflowForwardEdge({
  sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data,
}: EdgeProps<WorkflowForwardEdge>) {
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
    borderRadius: 16, offset: 20,
  });
  const width = data?.active ? 2 : data?.highlighted ? 2.2 : data?.done ? 1.8 : 1.6;

  return (
    <g className={forwardTone(data)}>
      {/* Inline style, not attributes: React Flow's path class owns `stroke`. */}
      <BaseEdge path={path} style={{ stroke: "currentColor", strokeWidth: width }} />
      <polygon points={arrowHead(targetX, targetY, targetPosition)} fill="currentColor" />
      {data?.label ? (
        <EdgeLabelRenderer>
          <div
            className="pointer-events-none absolute rounded-full border border-border bg-card/95 px-1.5 py-0.5 text-[10px] text-muted-foreground shadow-xs"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </g>
  );
}

interface LoopPath {
  readonly path: string;
  readonly tip: { readonly x: number; readonly y: number; readonly side: Position };
  readonly anchor: { readonly x: number; readonly y: number };
}

/** A lane that clears the whole layout, then turns back into the loop target. */
function loopPath({ source, target, bounds, lane, direction }: LoopEdgeData): LoopPath {
  if (direction === "LR") {
    const sx = source.x + source.width / 2;
    const sy = source.y + source.height;
    const tx = target.x + target.width / 2;
    const ty = target.y + target.height;
    const outer = Math.max(sy, ty, bounds.maxY) + 34 + lane * 26;
    const dir = tx >= sx ? 1 : -1;
    const reach = Math.max(24, Math.min(64, Math.abs(tx - sx) / 3));
    return {
      path: `M ${sx},${sy} C ${sx},${outer} ${sx + dir * reach},${outer} ${(sx + tx) / 2},${outer} C ${tx - dir * reach},${outer} ${tx},${outer} ${tx},${ty}`,
      tip: { x: tx, y: ty, side: Position.Bottom },
      anchor: { x: (sx + tx) / 2, y: outer },
    };
  }
  const sx = source.x + source.width;
  const sy = source.y + source.height / 2;
  const tx = target.x + target.width;
  const ty = target.y + target.height / 2;
  const outer = Math.max(sx, tx, bounds.maxX) + 36 + lane * 28;
  const dir = ty >= sy ? 1 : -1;
  const reach = Math.max(24, Math.min(64, Math.abs(ty - sy) / 3));
  return {
    path: `M ${sx},${sy} C ${outer},${sy} ${outer},${sy + dir * reach} ${outer},${(sy + ty) / 2} C ${outer},${ty - dir * reach} ${outer},${ty} ${tx},${ty}`,
    tip: { x: tx, y: ty, side: Position.Right },
    anchor: { x: outer, y: (sy + ty) / 2 },
  };
}

export function WorkflowLoopBackEdge({ data }: EdgeProps<WorkflowLoopEdge>) {
  if (!data) return null;
  const { path, tip, anchor } = loopPath(data);
  return (
    <g className={`wh-edge-loop text-amber-500 ${data.highlighted ? "opacity-100" : "opacity-80"}`}>
      <path d={path} fill="none" stroke="currentColor" strokeWidth={1.6} strokeDasharray="5 4" />
      <polygon points={arrowHead(tip.x, tip.y, tip.side)} fill="currentColor" />
      <EdgeLabelRenderer>
        <div
          role="button"
          tabIndex={0}
          aria-label={`回跳 ${data.source.id} 到 ${data.target.id}，最多 ${data.maxVisits} 轮`}
          className="nodrag nopan pointer-events-auto absolute cursor-pointer rounded-full border border-amber-500/50 bg-card/95 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 shadow-xs transition-colors hover:bg-amber-500/10 dark:text-amber-300"
          style={{ transform: `translate(-50%, -50%) translate(${anchor.x}px, ${anchor.y}px)` }}
          title={`${data.label}：${data.source.id} → ${data.target.id}`}
          onClick={() => data.onFocus(data.target.id)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            data.onFocus(data.target.id);
          }}
        >
          ↺ 最多 {data.maxVisits} 轮
        </div>
      </EdgeLabelRenderer>
    </g>
  );
}
