import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Pill } from "@bb-ui/pill";
import { nodeWorkspaceMode, type WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";
import type { NodeRuntime } from "./dag-layers.ts";
import { keyedLabels } from "./row-identity.ts";
import {
  fanoutSeats,
  heterogeneityOf,
  kindTone,
  NODE_KIND_LABELS,
  nodeOperationLabel,
  nodeProfileOf,
  nodeSkillsOf,
  statusMeta,
  workspaceLabel,
} from "./node-visuals.ts";

/**
 * One node as a document-flow card.
 *
 * The card is the button: `role="button"` plus Enter/Space keeps it reachable
 * without a nested control, and `data-node-id` is what the SVG overlay measures.
 * A fan-out's seats expand in place, which pushes every later layer down in
 * normal document flow instead of overlapping it.
 */

export interface NodeCardProps {
  readonly node: WorkflowNodeSpec;
  readonly runtime?: NodeRuntime | undefined;
  readonly selected?: boolean;
  readonly highlighted?: boolean;
  readonly blockedReason?: string | null;
  readonly compact?: boolean;
  readonly onSelect?: (nodeId: NodeId) => void;
}

export function NodeCard({
  node,
  runtime,
  selected = false,
  highlighted = false,
  blockedReason,
  compact = false,
  onSelect,
}: NodeCardProps) {
  const [seatsOpen, setSeatsOpen] = useState(false);
  const kind = kindTone(node.kind);
  const status = statusMeta(runtime?.status);
  const workspace = workspaceLabel(nodeWorkspaceMode(node));
  const heterogeneity = heterogeneityOf(node);
  const profile = nodeProfileOf(node);
  const skills = nodeSkillsOf(node);
  const seats = keyedLabels(fanoutSeats(node));
  const visibleSkills = compact ? skills.slice(0, 2) : skills.slice(0, 4);
  const ring = selected
    ? "border-primary ring-2 ring-primary/30"
    : highlighted
      ? "border-amber-500/70 ring-2 ring-amber-500/20"
      : "hover:border-primary/50";

  const activate = () => onSelect?.(node.id);

  return (
    <Card
      data-node-id={node.id}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${NODE_KIND_LABELS[node.kind]} ${node.label}，${status.label}`}
      onClick={activate}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        activate();
      }}
      className={`min-w-0 cursor-pointer px-3 py-2.5 transition-colors ${ring}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={`shrink-0 ${kind.chip}`}>
          {NODE_KIND_LABELS[node.kind]}
        </Badge>
        <span className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${status.tone.dot}`} />
          <span className={`truncate text-[11px] font-medium ${status.tone.text}`}>
            {status.label}
          </span>
        </span>
        {runtime && runtime.visits > 0 ? (
          <span className="ml-auto shrink-0 text-[11px] tabular-nums text-subtle-foreground">
            第 {runtime.visits} 次{runtime.attempts > 1 ? ` · ${runtime.attempts} 次尝试` : ""}
          </span>
        ) : null}
      </div>

      <p className="mt-1.5 min-w-0 truncate text-sm font-semibold text-foreground">
        {node.label}
      </p>
      <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 text-[11px] text-subtle-foreground">
        <span className="truncate font-mono">{node.id}</span>
        <span aria-hidden>·</span>
        <span className="truncate">{nodeOperationLabel(node)}</span>
      </p>

      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1">
        {profile ? (
          <Pill variant="outline" size="sm" className="font-mono">
            {profile}
          </Pill>
        ) : null}
        {workspace ? (
          <Pill variant={workspace.startsWith("仓库树只读") ? "secondary" : "outline"} size="sm">
            {workspace}
          </Pill>
        ) : null}
        <Pill
          variant={heterogeneity.degraded ? "destructive" : "emphasis"}
          size="sm"
          className={heterogeneity.degraded ? "border-destructive/30 bg-destructive/10" : undefined}
        >
          {heterogeneity.label}
        </Pill>
      </div>

      {visibleSkills.length > 0 ? (
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1">
          {visibleSkills.map((skill) => (
            <Pill key={skill} variant="outline" size="sm">
              {skill}
            </Pill>
          ))}
          {skills.length > visibleSkills.length ? (
            <Pill variant="secondary" size="sm">
              +{skills.length - visibleSkills.length}
            </Pill>
          ) : null}
        </div>
      ) : null}

      {seats.length > 0 ? (
        <div className="mt-2 min-w-0 rounded-md border border-border/70 bg-muted/20 px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">
              {seats.length} 个席位
            </span>
            {seats.length > 2 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="ml-auto px-2 py-0"
                onClick={(event) => {
                  event.stopPropagation();
                  setSeatsOpen((open) => !open);
                }}
              >
                {seatsOpen ? "收起" : "展开"}
              </Button>
            ) : null}
          </div>
          <div className="mt-1 flex min-w-0 flex-wrap gap-1">
            {(seatsOpen ? seats : seats.slice(0, 2)).map((seat) => (
              <Pill key={seat.key} variant="secondary" size="sm">
                {seat.label}
              </Pill>
            ))}
            {!seatsOpen && seats.length > 2 ? (
              <Pill variant="outline" size="sm">
                +{seats.length - 2}
              </Pill>
            ) : null}
          </div>
        </div>
      ) : null}

      {blockedReason ? (
        <p className="mt-2 min-w-0 text-[11px] leading-4 text-amber-700 dark:text-amber-300">
          不可跳过：{blockedReason}
        </p>
      ) : null}
    </Card>
  );
}
