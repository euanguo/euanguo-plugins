import "./workbench.css";
import { useEffect, type ReactNode } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Pill } from "@bb-ui/pill";
import { Switch } from "@bb-ui/switch";
import type { WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { PolicyViolation } from "../../lib/policy.ts";
import type { CatalogSkillView, ProfileRecord } from "../../hooks/use-workflow-data.ts";
import { NodeEditor } from "../graph/NodeEditor.tsx";
import type { NodePatch } from "../../hooks/graph-draft.ts";

/**
 * The on-demand right-hand drawer, and the editor that fills it before approval.
 *
 */
export function WorkbenchDrawer({ title, subtitle, onClose, children }: {
  readonly title: string;
  readonly subtitle: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="fixed inset-0 z-30 bg-black/40 md:hidden" aria-hidden onClick={onClose} />
      <aside aria-label="节点详情"
        className="wh-workbench-drawer fixed inset-x-0 bottom-0 z-40 flex max-h-[62dvh] min-w-0 flex-col rounded-t-xl border-t border-border bg-card shadow-2xl md:static md:inset-auto md:z-auto md:max-h-none md:w-[22rem] md:shrink-0 md:rounded-none md:border-t-0 md:border-l md:shadow-none">
        <div className="flex shrink-0 justify-center pt-2 pb-0.5 md:hidden" aria-hidden>
          <span className="h-1 w-10 rounded-full bg-muted-foreground/25" />
        </div>
        <div className="flex shrink-0 min-w-0 items-start gap-1.5 border-b border-border/70 px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="min-w-0 truncate text-xs font-semibold text-foreground">{title}</p>
            <p className="min-w-0 truncate text-[11px] text-subtle-foreground">{subtitle}</p>
          </div>
          <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="关闭节点详情" onClick={onClose}>×</Button>
        </div>
        <div className="wh-scroll min-h-0 flex-1 overflow-y-auto px-3 py-2.5 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">{children}</div>
      </aside>
    </>
  );
}

export interface NodeEditDrawerProps {
  readonly node: WorkflowNodeSpec;
  readonly skipped: boolean;
  /** Why this node may not be skipped, or `null` when it may. */
  readonly blocker: string | null;
  readonly onToggleSkip: () => void;
  readonly profiles: readonly ProfileRecord[];
  readonly skills: readonly CatalogSkillView[];
  readonly onPatch: (patch: NodePatch) => void;
  readonly seats: readonly Record<string, unknown>[] | null;
  readonly onSeats: (entries: readonly Record<string, unknown>[]) => void;
  readonly violations: readonly PolicyViolation[];
  readonly editError: string | null;
  /** Save this node as a standalone Single-Node Skill Pack. */
  readonly onExtractPack?: (() => void) | undefined;
  readonly extracting?: boolean;
}

export function NodeEditDrawer({
  node, skipped, blocker, onToggleSkip, profiles, skills, onPatch, seats, onSeats,
  violations, editError, onExtractPack, extracting = false,
}: NodeEditDrawerProps) {
  return (
    <div className="min-w-0 space-y-2.5">
      <div className="flex min-w-0 items-center gap-1.5 rounded-md border border-border/70 px-2 py-1.5">
        <Switch checked={!skipped} disabled={!skipped && blocker !== null}
          onCheckedChange={onToggleSkip} aria-label={`启用节点 ${node.id}`} />
        <span className="min-w-0 flex-1 truncate text-[11px] text-foreground"> {skipped ? "已跳过：前后步骤直接相连" : "保留这一步"}
        </span> {skipped ? <Pill variant="outline" size="sm">已跳过</Pill>
          : blocker ? <Badge variant="outline" className="shrink-0">锁定</Badge> : null}
        </div>
      {blocker && !skipped ? <p className="text-[11px] leading-4 text-subtle-foreground">{blocker}</p> : null}

      <NodeEditor node={node} profiles={profiles} availableSkills={skills}
        onPatch={onPatch} seats={seats} onSeats={onSeats} />

      {editError ? <p className="text-[11px] text-destructive">{editError}</p> : null}

      <div className="min-w-0 space-y-1 border-t border-border pt-2">
        <p className={`text-[11px] font-semibold ${violations.length === 0 ? "text-emerald-700 dark:text-emerald-300" : "text-destructive"}`}>
          策略校验 · {violations.length === 0 ? "通过" : `${violations.length} 条违规`}
        </p>
      <ul className="min-w-0 space-y-0.5">
          {violations.slice(0, 6).map((violation) => (
            <li key={`${violation.code}:${violation.message}`} className="break-words text-[11px] text-destructive">
              <span className="font-mono">{violation.code}</span>
              {violation.message}
            </li>
          ))}
        </ul>
      </div>

      {onExtractPack && (node.kind === "agent" || node.kind === "fanout") ? (
        <Button type="button" size="sm" variant="outline" className="w-full" disabled={extracting} onClick={onExtractPack}>
          提取为独立单节点 </Button>
      ) : null}
    </div>
  );
}
