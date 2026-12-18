import {
  BaseEdge, EdgeLabelRenderer, Position, getBezierPath,
  type Edge, type EdgeProps,
} from "@xyflow/react";
import type { NodeId } from "../../lib/ids.ts";
import type { FlowBounds, FlowDirection, FlowNodeBox } from "./flow-layout.ts";

/**
 * Two edge dialects for the flow canvas.
 *
 * `WorkflowForwardEdge` is the ordinary transition: an organic cubic curve, calm
 * when idle, emerald once both ends passed, marching while work moves through it,
 * and — in editable mode — a midpoint `(+)` that splices in a node.
 * `WorkflowLoopBackEdge` is the bounded retry, sweeping outside on its own lane.
 */

/** Where a midpoint `(+)` wants the new node spliced into the graph. */
export interface EdgeInsertPoint {
  readonly edgeId: string; readonly from: NodeId; readonly to: NodeId;
  readonly x: number; readonly y: number;
}

export interface ForwardEdgeData extends Record<string, unknown> {
  readonly active: boolean; readonly done: boolean;
  readonly highlighted: boolean; readonly dimmed: boolean;
  readonly label: string | null;
  readonly onInsert?: ((point: EdgeInsertPoint) => void) | undefined;
}

export interface LoopEdgeData extends Record<string, unknown> {
  readonly direction: FlowDirection; readonly bounds: FlowBounds;
  readonly source: FlowNodeBox; readonly target: FlowNodeBox;
  readonly lane: number; readonly maxVisits: number; readonly active: boolean;
  readonly label: string; readonly highlighted: boolean;
  readonly onFocus: (nodeId: NodeId) => void;
}

export type WorkflowForwardEdge = Edge<ForwardEdgeData, "forward">;
export type WorkflowLoopEdge = Edge<LoopEdgeData, "loopBack">;

/** An open chevron at the tip: two strokes, never a filled Visio triangle. */
function chevron(x: number, y: number, side: Position): string {
  const [reach, spread] = [5, 4.4];
  const [dx, dy] = side === Position.Left ? [-1, 0]
    : side === Position.Right ? [1, 0]
    : side === Position.Top ? [0, -1] : [0, 1];
  const bx = x + dx * reach;
  const by = y + dy * reach;
  return `M ${bx - dy * spread} ${by + dx * spread} L ${x} ${y} L ${bx + dy * spread} ${by - dx * spread}`;
}

/** Color is a hierarchy, not a rainbow: primary > touched > done > idle. */
function forwardTone(data: ForwardEdgeData | undefined): string {
  if (data?.dimmed) return "text-muted-foreground/35 opacity-20";
  if (data?.active) return "wh-edge-animated text-primary";
  if (data?.highlighted) return "text-foreground/80";
  if (data?.done) return "text-emerald-500/75";
  return "text-muted-foreground/35";
}

/** A 20px frosted circle that opens the inline insert menu for one edge. */
function InsertTrigger({ point, onInsert }: {
  readonly point: EdgeInsertPoint;
  readonly onInsert: (point: EdgeInsertPoint) => void;
}) {
  const open = () => onInsert(point);
  return (
    <EdgeLabelRenderer>
      <div role="button" tabIndex={0} aria-label="在此连线上插入步骤" onClick={open}
        className="nodrag nopan pointer-events-auto absolute grid size-5 cursor-pointer place-items-center rounded-full border border-border bg-card text-[12px] leading-none text-muted-foreground shadow-xs transition-all duration-150 hover:scale-110 hover:border-primary hover:text-primary"
        style={{ transform: `translate(-50%, -50%) translate(${point.x}px, ${point.y}px)` }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          open();
        }}>+</div>
    </EdgeLabelRenderer>
  );
}

export function WorkflowForwardEdge({
  id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data,
}: EdgeProps<WorkflowForwardEdge>) {
  const [path, labelX, labelY] = getBezierPath({
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, curvature: 0.35 });
  const insert = data?.onInsert;
  const width = data?.active ? 2 : data?.highlighted ? 1.85 : data?.done ? 1.6 : 1.5;

  return (
    <g className={forwardTone(data)}>
      {/* Inline style, not attributes: React Flow's path class owns `stroke`. */}
      <BaseEdge id={id} path={path} style={{ stroke: "currentColor", strokeWidth: width }} />
      <path d={chevron(targetX, targetY, targetPosition)} fill="none" stroke="currentColor"
        strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      {data?.label ? (
        <EdgeLabelRenderer>
          <div
            className="pointer-events-none absolute rounded-full border border-border bg-card/95 px-1.5 py-0.5 text-[10px] text-muted-foreground shadow-xs"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY - (insert ? 15 : 0)}px)` }}>
            {data.label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
      {insert ? (
        <InsertTrigger point={{ edgeId: id, from: source, to: target, x: labelX, y: labelY }} onInsert={insert} />
      ) : null}
    </g>
  );
}

/** A lane that clears the whole layout, then turns back into the loop target. */
function loopPath({ source, target, bounds, lane, direction }: LoopEdgeData) {
  const sideways = direction === "LR";
  const sx = sideways ? source.x + source.width / 2 : source.x + source.width;
  const sy = sideways ? source.y + source.height : source.y + source.height / 2;
  const tx = sideways ? target.x + target.width / 2 : target.x + target.width;
  const ty = sideways ? target.y + target.height : target.y + target.height / 2;
  const far = Math.max(sideways ? sy : sx, sideways ? ty : tx, sideways ? bounds.maxY : bounds.maxX);
  const outer = far + (sideways ? 34 : 36) + lane * (sideways ? 26 : 28);
  const reach = Math.max(24, Math.min(64, Math.abs(sideways ? tx - sx : ty - sy) / 3));
  const dir = (sideways ? tx >= sx : ty >= sy) ? 1 : -1;
  if (sideways) {
    return {
      path: `M ${sx},${sy} C ${sx},${outer} ${sx + dir * reach},${outer} ${(sx + tx) / 2},${outer} C ${tx - dir * reach},${outer} ${tx},${outer} ${tx},${ty}`,
      tip: { x: tx, y: ty, side: Position.Bottom },
      anchor: { x: (sx + tx) / 2, y: outer } };
  }
  return {
    path: `M ${sx},${sy} C ${outer},${sy} ${outer},${sy + dir * reach} ${outer},${(sy + ty) / 2} C ${outer},${ty - dir * reach} ${outer},${ty} ${tx},${ty}`,
    tip: { x: tx, y: ty, side: Position.Right },
    anchor: { x: outer, y: (sy + ty) / 2 } };
}

export function WorkflowLoopBackEdge({ data }: EdgeProps<WorkflowLoopEdge>) {
  if (!data) return null;
  const { path, tip, anchor } = loopPath(data);
  const warm = data.highlighted || data.active;
  const focus = () => data.onFocus(data.target.id);
  return (
    <g className={`wh-edge-loop ${warm ? "text-amber-500" : "text-muted-foreground/45"}`}>
      <path d={path} fill="none" stroke="currentColor" strokeWidth={1.5} strokeDasharray="5 4" />
      <path d={chevron(tip.x, tip.y, tip.side)} fill="none" stroke="currentColor" strokeWidth={1.6}
        strokeLinecap="round" strokeLinejoin="round" />
      <EdgeLabelRenderer>
        <div role="button" tabIndex={0} onClick={focus}
          aria-label={`回跳 ${data.source.id} 到 ${data.target.id}，最多 ${data.maxVisits} 轮`}
          title={`${data.label}：${data.source.id} → ${data.target.id}`}
          className={`nodrag nopan pointer-events-auto absolute cursor-pointer rounded-full border bg-card/95 px-1.5 py-0.5 text-[10px] font-medium shadow-xs transition-colors ${warm ? "border-amber-500/50 text-amber-700 hover:bg-amber-500/10 dark:text-amber-300" : "border-border text-muted-foreground hover:border-amber-500/50 hover:text-amber-600"}`}
          style={{ transform: `translate(-50%, -50%) translate(${anchor.x}px, ${anchor.y}px)` }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            focus();
          }}>↺ 最多 {data.maxVisits} 轮</div>
      </EdgeLabelRenderer>
    </g>
  );
}
