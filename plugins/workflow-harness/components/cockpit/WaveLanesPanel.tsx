import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { WaveLaneSummary } from "../../lib/domain-types.ts";
import { SESSION_STATUS_BADGE, SESSION_STATUS_LABELS } from "../../hooks/cockpit-logic.ts";

/** Collapsible child-wave overview shared by the full cockpit and the thread sidebar. */

export function WaveLanesPanel({
  lanes, currentSessionId, onSelectSession,
}: {
  readonly lanes: readonly WaveLaneSummary[];
  readonly currentSessionId: string;
  readonly onSelectSession?: (sessionId: string) => void;
}) {
  const navigate = useBbNavigate();
  if (lanes.length === 0) return null;
  return (
    <Collapsible className="min-w-0 rounded-lg border border-border bg-card p-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <p className="text-xs font-semibold text-foreground">子泳道总览（{lanes.length}）</p>
        <CollapsibleTrigger asChild>
          <Button type="button" size="sm" variant="ghost" className="gap-1 [&[data-state=open]>svg]:rotate-180">
            <span>明细</span>
            <Icon name="ChevronDown" className="size-3.5 transition-transform" aria-hidden="true" />
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="space-y-1.5 pt-1.5">
        {lanes.map((lane) => (
          <div key={lane.sessionId} className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-md border border-border px-2 py-1.5">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <Badge variant={SESSION_STATUS_BADGE[lane.status]}>{SESSION_STATUS_LABELS[lane.status]}</Badge>
                <span className="truncate text-xs font-medium text-foreground">{lane.waveLabel ?? lane.title}</span>
                {lane.openBlockingCount > 0 ? <Badge variant="destructive">阻断 {lane.openBlockingCount}</Badge> : null}
                {lane.uncleanedWorktrees > 0 ? <Pill variant="outline" size="sm">待清理 WT {lane.uncleanedWorktrees}</Pill> : null}
              </div>
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {lane.sessionId} · audit={lane.auditStatus}
                {lane.runningGates > 0 ? ` · gates=${lane.runningGates}` : ""}
                {lane.runningReviews > 0 ? ` · reviews=${lane.runningReviews}` : ""}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {onSelectSession && lane.sessionId !== currentSessionId ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => onSelectSession(lane.sessionId)}>
                  聚焦
                </Button>
              ) : null}
              {lane.originThreadId ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => navigate.toThread(lane.originThreadId ?? "")}>
                  线程 ↗
                </Button>
              ) : null}
            </div>
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
