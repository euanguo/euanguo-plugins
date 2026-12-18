import { useMemo, useState } from "react";
import { Button } from "@bb-ui/button";
import type { WorkflowGraph, WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";
import { computeStepTimeline, loopJumpsOf, type LoopJump } from "../../hooks/dag-layers.ts";
import { nodeOperationLabel } from "../graph/node-visuals.ts";

/**
 * This thread's run as a vertical step stream, not a squeezed canvas.
 *
 */

/** Just enough of one execution row to render a step without the store. */
export interface StepExecution {
  readonly nodeId: string; readonly status: string;
  readonly visitIndex: number; readonly attempt: number;
  readonly threadId: string | null; readonly error: string | null;
  readonly outputSummary: string | null;
}

export interface WorkflowStepListProps {
  readonly graph: WorkflowGraph; readonly executions: readonly StepExecution[];
  readonly onOpenGate?: (node: WorkflowNodeSpec) => void;
  readonly onRetryNode?: (node: WorkflowNodeSpec) => void; readonly onOpenThread?: (threadId: string) => void;
}

const MARKS: Record<string, { readonly plate: string; readonly d: string }> = {
  passed: { plate: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400", d: "M5 12.5l4.5 4.5L19 7.5" },
  failed: { plate: "bg-destructive/15 text-destructive", d: "M7 7l10 10M17 7L7 17" },
  awaiting_human: { plate: "bg-amber-500/15 text-amber-600 dark:text-amber-400", d: "M12 4.5l7.5 13.5H4.5zM12 10v3.2" },
};

/** One mark per status: a glance down the rail reads the whole run. */
function StepMark({ status }: { readonly status: string | undefined }) {
  const mark = MARKS[status ?? ""];
  if (status === "running") {
    return (
      <span className="grid size-4 place-items-center rounded-full bg-primary/15">
        <span className="size-1.5 animate-pulse rounded-full bg-primary" />
      </span>
    );
  }
  if (status === "skipped") return <span className="size-4 rounded-full border border-dashed border-muted-foreground/50" />;
  if (!mark) return <span className="grid size-4 place-items-center rounded-full border border-border"><span className="size-1 rounded-full bg-muted-foreground/40" /></span>;
  return (
    <span className={`grid size-4 place-items-center rounded-full ${mark.plate}`}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-2.5"><path d={mark.d} /></svg>
    </span>
  );
}

interface StepRowProps {
  readonly node: WorkflowNodeSpec; readonly execution: StepExecution | undefined;
  readonly jumps: readonly LoopJump[]; readonly labels: ReadonlyMap<NodeId, string>;
  readonly connected: boolean;
  readonly onOpenGate: WorkflowStepListProps["onOpenGate"];
  readonly onRetryNode: WorkflowStepListProps["onRetryNode"];
  readonly onOpenThread: WorkflowStepListProps["onOpenThread"];
}

function StepRow({ node, execution, jumps, labels, connected, onOpenGate, onRetryNode, onOpenThread }: StepRowProps) {
  const [expanded, setExpanded] = useState(false);
  const status = execution?.status;
  const threadId = execution?.threadId ?? null;
  const toggle = () => setExpanded((open) => !open);
  const activate = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    toggle();
  };
  const action = threadId !== null || status === "awaiting_human" || status === "failed";

  return (
    <li className="relative flex min-w-0 gap-2 pb-2 last:pb-0">
      <span className="relative grid w-4 shrink-0 justify-items-center">
        <StepMark status={status} />
        {connected ? <span aria-hidden className="absolute top-4 -bottom-2 left-1/2 w-px -translate-x-1/2 bg-border" /> : null}
      </span>

      <div className="min-w-0 flex-1">
        <div role="button" tabIndex={0} aria-expanded={expanded} aria-label={`${node.label}，${status ?? "未执行"}`}
          className="min-w-0 cursor-pointer" onClick={toggle} onKeyDown={activate}>
          <p className="min-w-0 truncate text-xs font-medium text-foreground">{node.label}</p>
          <p className="min-w-0 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{node.description ?? nodeOperationLabel(node)}</p>
        </div>

        {jumps.map((jump) => (
          <p key={`${jump.from}-${jump.to}`} className="min-w-0 truncate text-[10px] text-muted-foreground">↺ 回跳至 {labels.get(jump.to) ?? jump.to} · 最多 {jump.maxVisits} 轮</p>
        ))}

        {action ? (
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1">
            {threadId !== null ? <Button type="button" size="sm" variant="ghost" className="px-2" onClick={() => onOpenThread?.(threadId)}>子线程 ↗</Button> : null}
            {status === "awaiting_human" ? <Button type="button" size="sm" variant="outline" className="px-2" onClick={() => onOpenGate?.(node)}>处理门禁</Button> : null}
            {status === "failed" ? <Button type="button" size="sm" variant="outline" className="px-2" onClick={() => onRetryNode?.(node)}>重试</Button> : null}
          </div>
        ) : null}

        {expanded ? (
          <p className="mt-1 whitespace-pre-wrap break-words rounded-md bg-muted/40 px-2 py-1.5 text-[11px] leading-4 text-muted-foreground">
            {execution?.error ?? execution?.outputSummary ?? "这一步还没有输出。"}
          </p>
        ) : null}
      </div>
    </li>
  );
}

export function WorkflowStepList({ graph, executions, onOpenGate, onRetryNode, onOpenThread }: WorkflowStepListProps) {
  const timeline = useMemo(() => computeStepTimeline(graph), [graph]);
  const jumps = useMemo(() => loopJumpsOf(graph), [graph]);
  const nodes = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const labels = useMemo(() => new Map<NodeId, string>(graph.nodes.map((node) => [node.id, node.label])), [graph]);
  const latest = useMemo(() => {
    const byNode = new Map<string, StepExecution>();
    for (const execution of executions) {
      const current = byNode.get(execution.nodeId);
      const newer = current === undefined || execution.visitIndex > current.visitIndex
        || (execution.visitIndex === current.visitIndex && execution.attempt >= current.attempt);
      if (newer) byNode.set(execution.nodeId, execution);
    }
    return byNode;
  }, [executions]);

  const rows = (nodeIds: readonly string[], connectedTail: boolean) =>
    nodeIds.flatMap((nodeId, index) => {
      const node = nodes.get(nodeId);
      if (!node) return [];
      return [(
        <StepRow key={nodeId} node={node} execution={latest.get(nodeId)}
          jumps={jumps.filter((jump) => jump.from === nodeId)} labels={labels}
          connected={index < nodeIds.length - 1 || connectedTail}
          onOpenGate={onOpenGate} onRetryNode={onRetryNode} onOpenThread={onOpenThread} />
      )];
    });

  return (
    <ol className="min-w-0 space-y-2">
      {timeline.map((row, rowIndex) => {
        const more = rowIndex < timeline.length - 1;
        if (row.kind === "branch") {
          const owner = labels.get(row.routerId) ?? row.routerId;
          return (
            <li key={`branch:${row.routerId}`} className="min-w-0">
              <p className="mb-1 pl-6 text-[10px] font-medium tracking-wide text-amber-600 dark:text-amber-400">
                ↺ 循环修复分支 · 最多 {row.maxVisits} 轮（{owner}）
              </p>
              <ul className="ml-2 space-y-0 border-l border-amber-500/40 pl-2.5">{rows(row.nodeIds, more)}</ul>
            </li>
          );
        }
        const parallel = row.nodeIds.length > 1;
        return (
          <li key={`layer:${row.depth}`} className="min-w-0">
            {parallel ? <p className="mb-1 pl-6 text-[10px] font-medium tracking-wide text-muted-foreground">并行 · {row.nodeIds.length} 步</p> : null}
            <ul className={parallel ? "ml-2 space-y-0 border-l border-border/70 pl-2.5" : "space-y-0"}>
              {rows(row.nodeIds, parallel ? false : more)}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}
