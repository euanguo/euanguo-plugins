import { useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import type { SessionPhaseView } from "../../lib/domain-types.ts";
import { PHASE_KIND_LABELS, PHASE_STATUS_LABELS } from "../../hooks/cockpit-logic.ts";

/** Vertical (sidebar/mobile) and horizontal (desktop workbench) soft-phase pipeline. */

function StatusDot({ status }: { readonly status: SessionPhaseView["status"] }) {
  if (status === "completed") {
    return (
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
        <Icon name="Check" className="size-3" aria-hidden="true" />
      </span>
    );
  }
  if (status === "active") {
    return (
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-primary bg-primary/10">
        <span className="size-2 animate-pulse rounded-full bg-primary" />
      </span>
    );
  }
  if (status === "skipped") {
    return <span className="flex size-5 shrink-0 rounded-full border border-dashed border-muted-foreground/50 bg-muted/40" />;
  }
  return <span className="flex size-5 shrink-0 rounded-full border border-border bg-background" />;
}

export function PhasePipeline({
  phases, layout = "vertical",
}: {
  readonly phases: readonly SessionPhaseView[];
  readonly layout?: "vertical" | "horizontal";
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  if (phases.length === 0) {
    return <EmptyState message="当前为自由模式会话（未绑定 Playbook 阶段）。" />;
  }

  const isHorizontal = layout === "horizontal";
  const colsClass = phases.length <= 2 ? "lg:grid-cols-2" : phases.length === 3 ? "lg:grid-cols-3" : "lg:grid-cols-4";
  return (
    <div className={isHorizontal ? `grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 ${colsClass}` : "min-w-0 space-y-1.5"}>
      {phases.map((phase, index) => {
        const isExpanded = expandedId === phase.phaseId;
        return (
          <div
            key={phase.phaseId}
            className={`flex min-w-0 items-start gap-2 rounded-md border p-2.5 ${
              phase.status === "active"
                ? "border-primary/50 bg-primary/5"
                : phase.status === "skipped"
                  ? "border-dashed border-border bg-muted/30"
                  : "border-border bg-card"
            }`}
          >
            <div className="flex flex-col items-center gap-1 pt-0.5">
              <StatusDot status={phase.status} />
              {!isHorizontal && index < phases.length - 1 ? <span className="h-4 w-px bg-border" aria-hidden="true" /> : null}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <span className="min-w-0 truncate text-xs font-medium text-foreground" title={phase.title}>{phase.title}</span>
                <Pill variant="outline" size="sm">{PHASE_KIND_LABELS[phase.kind]}</Pill>
                {phase.visitCount > 0 ? <Pill variant="secondary" size="sm">第 {phase.visitCount} 轮</Pill> : null}
                {phase.optional ? <Pill variant="outline" size="sm">可选</Pill> : null}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                <span>{PHASE_STATUS_LABELS[phase.status]}</span>
                {phase.skillPackId ? <Pill variant="outline" size="sm">{phase.skillPackId}</Pill> : null}
                {phase.requireGateTier ? <Pill variant="outline" size="sm">门禁:{phase.requireGateTier}</Pill> : null}
                {phase.requireHumanSignoff ? <Pill variant="outline" size="sm">需签收</Pill> : null}
              </div>
              {phase.note ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-expanded={isExpanded}
                  onClick={() => setExpandedId(isExpanded ? null : phase.phaseId)}
                  className="h-auto w-full justify-start whitespace-normal px-0 py-0.5 text-left text-[11px] font-normal leading-relaxed text-muted-foreground hover:bg-transparent hover:text-foreground"
                >
                  <span className={`min-w-0 [overflow-wrap:anywhere] ${isExpanded ? "" : "line-clamp-2"}`}>{phase.note}</span>
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
