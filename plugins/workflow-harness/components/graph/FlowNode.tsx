import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { nodeSkills, nodeWorkspaceMode, type WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";
import type { NodeRuntime } from "../../hooks/dag-layers.ts";
import {
  fanoutSeats, heterogeneityOf, kindTone, NODE_KIND_LABELS, nodeOperationLabel,
  nodeProfileOf, statusMeta, workspaceLabel, workspaceShortLabel, type StatusMeta,
} from "./node-visuals.ts";

/**
 * One graph node as a calm Linear-style card.
 *
 * Three lines, not a Christmas tree: one soft icon plate, the title with its
 * live status, the primitive's own operation, then one metadata row joined by
 * `·`. Color belongs to live status alone — a draft node shows no badge. The card
 * is the button (`role="button"` plus Enter/Space), so it stays reachable without
 * nesting a control that would fight React Flow's hit test.
 */

export interface FlowNodeData extends Record<string, unknown> {
  readonly node: WorkflowNodeSpec;
  readonly runtime: NodeRuntime | undefined;
  readonly blockedReason: string | null;
  readonly compact: boolean; readonly horizontal: boolean;
  /** Focus spotlight: unrelated branches fade while one lineage is inspected. */
  readonly dimmed: boolean;
  readonly onSelect: ((nodeId: NodeId) => void) | undefined;
}

export type WorkflowFlowNode = Node<FlowNodeData, "workflow">;

/** Stroke glyphs, one per primitive: a glance reads the kind before the text. */
const KIND_PATHS: Record<WorkflowNodeSpec["kind"], readonly string[]> = {
  agent: ["M12 4.5l1.5 4 4 1.5-4 1.5L12 15.5 10.5 11.5 6.5 10l4-1.5z", "M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"],
  fanout: ["M4.5 12h3.5", "M8 12l2.5-5h3.5", "M8 12l2.5 5h3.5", "M16 5.5h3.5", "M16 18.5h3.5"],
  host_exec: ["M4.5 7h15", "M4.5 12h9.5", "M4.5 17h6.5", "M17 14.5v5", "M14.5 17h5"],
  human_gate: ["M12 4.5l7.5 13.5H4.5z", "M12 10v3.2", "M12 15.6h.01"],
  router: ["M4.5 6.5h3.5l7 11h4.5", "M4.5 17.5h3.5l7-11h4.5"] };

function KindGlyph({ kind }: { readonly kind: WorkflowNodeSpec["kind"] }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true" className="size-4">
      {KIND_PATHS[kind].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

/** Top-right micro-indicator: a crisp check, or a live dot with its own word. */
function StatusMicro({ status, mark }: { readonly status: StatusMeta; readonly mark: StatusMeta["mark"] }) {
  if (mark === null) return null;
  if (mark === "check") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round"
        strokeLinejoin="round" aria-hidden="true" className="size-3.5 shrink-0 text-emerald-500">
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    );
  }
  return (
    <span className="flex shrink-0 items-center gap-1">
      <span aria-hidden className={`size-1.5 rounded-full ${status.tone.dot}`} />
      <span className={`text-[10px] font-medium ${status.tone.text}`}>{status.label}</span>
    </span>
  );
}

export function FlowNodeView({ data, selected }: NodeProps<WorkflowFlowNode>) {
  const { node, runtime, blockedReason, compact, horizontal, dimmed, onSelect } = data;
  const kind = kindTone(node.kind);
  const status = statusMeta(runtime?.status);
  const heterogeneity = heterogeneityOf(node);
  const profile = nodeProfileOf(node);
  const skills = nodeSkills(node);
  const seats = fanoutSeats(node);
  const visits = runtime?.visits ?? 0;
  const skillText = skills.length === 0 ? null
    : compact ? `${skills.length} 技能`
      : `${skills.slice(0, 2).join("、")}${skills.length > 2 ? ` +${skills.length - 2}` : ""}`;
  const workspace = workspaceShortLabel(nodeWorkspaceMode(node));
  const details = [
    workspace, skillText, heterogeneity?.label ?? null,
    seats.length > 0 ? `${seats.length} 席位` : null,
    visits > 1 ? `×${visits}` : null,
  ].filter((entry): entry is string => entry !== null).join(" · ");
  const frame = selected
    ? "border-foreground/55 ring-2 ring-foreground/15"
    : runtime === undefined || runtime.status === "pending"
      ? "hover:border-foreground/25"
      : status.frame ?? "hover:border-foreground/25";
  const select = () => onSelect?.(node.id);

  return (
    <div
      data-node-id={node.id}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${NODE_KIND_LABELS[node.kind]} ${node.label}，${status.label}`}
      onClick={select}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        select();
      }}
      title={node.description ?? blockedReason ?? workspaceLabel(nodeWorkspaceMode(node)) ?? NODE_KIND_LABELS[node.kind]}
      className={`wh-flow-card flex h-full min-w-0 cursor-pointer flex-col justify-center gap-1 overflow-hidden rounded-xl border border-border/80 bg-card px-3.5 py-2 text-card-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04),0_6px_16px_-6px_rgba(0,0,0,0.07)] transition duration-150 dark:shadow-[0_1px_2px_rgba(0,0,0,0.45),0_8px_20px_-8px_rgba(0,0,0,0.55)] ${frame} ${dimmed ? "opacity-30" : ""}`}
    >
      <Handle type="target" position={horizontal ? Position.Left : Position.Top}
        isConnectable={false} className="wh-flow-handle" />
      <Handle type="source" position={horizontal ? Position.Right : Position.Bottom}
        isConnectable={false} className="wh-flow-handle" />

      <div className="flex min-w-0 items-center gap-2">
        <span className={`grid size-7 shrink-0 place-items-center rounded-lg ${kind.tile}`}>
          <KindGlyph kind={node.kind} />
        </span>
        <p className="min-w-0 flex-1 truncate text-[13px] font-medium tracking-[-0.01em] text-foreground">{node.label}</p>
        <StatusMicro status={status} mark={runtime === undefined ? null : status.mark} />
      </div>

      <p className="min-w-0 truncate text-[11px] leading-4 text-muted-foreground">{node.description ?? nodeOperationLabel(node)}</p>

      <p className="flex min-w-0 items-center gap-1.5 truncate text-[11px] leading-4 text-muted-foreground">
        {profile ? <span className="shrink-0 font-mono text-[10px] text-foreground/75">{profile}</span> : null}
        {profile && details ? <span aria-hidden>·</span> : null}
        <span className="min-w-0 truncate">{details}</span>
        {blockedReason ? <span className="shrink-0" title={blockedReason}>锁定</span> : null}
      </p>
    </div>
  );
}
