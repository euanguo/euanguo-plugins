import { Pill } from "@bb-ui/pill";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { nodeSkills, nodeWorkspaceMode, type WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";
import type { NodeRuntime } from "./dag-layers.ts";
import {
  fanoutSeats, heterogeneityOf, kindTone, NODE_KIND_LABELS, nodeOperationLabel,
  nodeProfileOf, statusMeta, workspaceLabel, workspaceShortLabel,
} from "./node-visuals.ts";

/**
 * One graph node as a compact product card.
 *
 * Two bands, not a stack of rows: the body carries the kind glyph, the title and
 * the primitive's own operation, and the footer carries only the policies the
 * node really declares. The card is the button — `role="button"` plus
 * Enter/Space — so it stays reachable without nesting a control that would fight
 * React Flow's own hit testing.
 */

export interface FlowNodeData extends Record<string, unknown> {
  readonly node: WorkflowNodeSpec;
  readonly runtime: NodeRuntime | undefined;
  readonly blockedReason: string | null;
  readonly compact: boolean;
  readonly horizontal: boolean;
  readonly onSelect: ((nodeId: NodeId) => void) | undefined;
}

export type WorkflowFlowNode = Node<FlowNodeData, "workflow">;

/** Stroke glyphs, one per primitive: a glance reads the kind before the text. */
const KIND_PATHS: Record<WorkflowNodeSpec["kind"], readonly string[]> = {
  agent: ["M12 4.5l1.5 4 4 1.5-4 1.5L12 15.5 10.5 11.5 6.5 10l4-1.5z", "M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"],
  fanout: ["M4.5 12h3.5", "M8 12l2.5-5h3.5", "M8 12l2.5 5h3.5", "M16 5.5h3.5", "M16 18.5h3.5"],
  host_exec: ["M4.5 7h15", "M4.5 12h9.5", "M4.5 17h6.5", "M17 14.5v5", "M14.5 17h5"],
  human_gate: ["M12 4.5l7.5 13.5H4.5z", "M12 10v3.2", "M12 15.6h.01"],
  router: ["M4.5 6.5h3.5l7 11h4.5", "M4.5 17.5h3.5l7-11h4.5"],
};

function KindGlyph({ kind }: { readonly kind: WorkflowNodeSpec["kind"] }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-3.5">
      {KIND_PATHS[kind].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

/** At most three footer chips: a clipped pill is worse than a "+N" count. */
const FOOTER_CHIPS = 3;

const STATUS_FRAME: Record<string, string> = {
  running: "border-primary/70 shadow-md shadow-primary/10",
  awaiting_human: "border-amber-500/70 shadow-md shadow-amber-500/10",
  failed: "border-destructive/70 shadow-md shadow-destructive/10",
  passed: "border-emerald-500/40",
  ready: "border-sky-500/40",
  skipped: "border-dashed opacity-55",
};

export function FlowNodeView({ data, selected }: NodeProps<WorkflowFlowNode>) {
  const { node, runtime, blockedReason, compact, horizontal, onSelect } = data;
  const kind = kindTone(node.kind);
  const status = statusMeta(runtime?.status);
  const workspace = workspaceShortLabel(nodeWorkspaceMode(node));
  const workspaceFull = workspaceLabel(nodeWorkspaceMode(node));
  const heterogeneity = heterogeneityOf(node);
  const profile = nodeProfileOf(node);
  const skills = nodeSkills(node);
  const seats = fanoutSeats(node);
  const visits = runtime?.visits ?? 0;
  const skillText = skills.length > 2
    ? `${skills.slice(0, 2).join("、")} +${skills.length - 2}`
    : skills.join("、");
  const frame = selected
    ? "border-primary ring-2 ring-primary/60 shadow-lg shadow-primary/10"
    : (runtime?.status && STATUS_FRAME[runtime.status]) || "hover:border-primary/40 hover:shadow-md";

  const chips = [
    profile ? <Pill key="profile" variant="outline" size="sm" className="shrink-0 font-mono">{profile}</Pill> : null,
    workspace ? <Pill key="workspace" variant="secondary" size="sm" className="shrink-0">{workspace}</Pill> : null,
    skills.length > 0 ? (
      <Pill key="skills" variant="outline" size="sm" className="min-w-0 shrink">
        {compact ? `${skills.length} 技能` : skillText}
      </Pill>
    ) : null,
    heterogeneity ? (
      <Pill key="heterogeneity" variant="outline" size="sm"
        className={`shrink-0 ${heterogeneity.degraded
          ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
          : "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300"}`}>
        {heterogeneity.label}
      </Pill>
    ) : null,
    seats.length > 0 ? (
      <Pill key="seats" variant="secondary" size="sm" className="shrink-0">
        {compact ? `${seats.length} 席位` : `${seats.length} 席位 · ${seats.slice(0, 2).join("、")}`}
      </Pill>
    ) : null,
    blockedReason ? (
      <Pill key="blocked" variant="outline" size="sm"
        className="shrink-0 border-amber-500/40 text-amber-700 dark:text-amber-300">
        锁定
      </Pill>
    ) : null,
  ].filter((chip) => chip !== null);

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
      title={blockedReason ?? workspaceFull ?? NODE_KIND_LABELS[node.kind]}
      className={`flex h-full min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border border-l-[3px] bg-card text-card-foreground shadow-xs transition-all duration-150 ${kind.accent} ${frame}`}
    >
      <Handle type="target" position={horizontal ? Position.Left : Position.Top}
        isConnectable={false} className="wh-flow-handle" />
      <Handle type="source" position={horizontal ? Position.Right : Position.Bottom}
        isConnectable={false} className="wh-flow-handle" />

      <div className="flex min-w-0 flex-1 items-start gap-2 px-2.5 pt-1.5">
        <span className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border ${kind.chip}`}>
          <KindGlyph kind={node.kind} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="min-w-0 truncate text-[13px] font-semibold leading-4 text-foreground">{node.label}</p>
          <p className="mt-0.5 min-w-0 truncate text-[11px] leading-3.5 text-muted-foreground">{nodeOperationLabel(node)}</p>
        </div>
        <span className="mt-1 flex shrink-0 items-center gap-1">
          <span aria-hidden className={`size-1.5 rounded-full ${status.tone.dot}`} />
          <span className={`text-[10px] font-medium ${status.tone.text}`}>{status.label}</span>
        </span>
      </div>

      {chips.length === 0 && visits <= 1 ? null : (
      <div className="mt-auto flex h-[22px] min-w-0 shrink-0 items-center gap-1 overflow-hidden border-t border-border/60 bg-muted/30 px-2">
        {chips.slice(0, FOOTER_CHIPS).map((chip) => chip)}
        {chips.length > FOOTER_CHIPS ? (
          <Pill variant="outline" size="sm" className="shrink-0 tabular-nums">+{chips.length - FOOTER_CHIPS}</Pill>
        ) : null}
        {visits > 1 ? (
          <Pill variant="secondary" size="sm" className="ml-auto shrink-0 tabular-nums">×{visits}</Pill>
        ) : null}
      </div>
      )}
    </div>
  );
}
