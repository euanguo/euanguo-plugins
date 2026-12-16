import { useEffect, useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import {
  SIMULATION_SCENARIOS,
  type SimulatedFlowNode,
  type SimulationScenarioId,
  buildSimulatedFlow,
} from "../../lib/pipeline-simulator.ts";
import {
  DEFAULT_EFFICIENCY_CONFIG,
  type EfficiencyConfig,
  type P0WaiverPolicy,
  type ParallelIsolationMode,
  type RunDetail,
  type RunStage,
  TRACKS,
  type Track,
} from "../../lib/schemas.ts";
import { HorizontalFadeStrip } from "./horizontal-fade-strip.tsx";
import { RUN_STAGE_LABELS } from "./status-badges.tsx";

export { buildSimulatedFlow, SIMULATION_SCENARIOS, type SimulationScenarioId };

function nodeToneClasses(
  tone: SimulatedFlowNode["tone"],
  selected: boolean,
  skipped?: boolean,
): string {
  const ring = selected
    ? "ring-2 ring-primary ring-offset-1 ring-offset-background"
    : "";
  if (skipped) {
    return `border-dashed border-border/70 bg-muted/20 text-muted-foreground opacity-75 ${ring}`;
  }
  switch (tone) {
    case "active":
      return `border-primary/60 bg-primary/10 text-foreground ${ring}`;
    case "success":
      return `sh-surface-success text-foreground ${ring}`;
    case "warning":
      return `sh-surface-warning text-foreground ${ring}`;
    case "danger":
      return `border-destructive/50 bg-destructive/10 text-foreground ${ring}`;
    case "muted":
      return `border-border/70 bg-muted/25 text-muted-foreground ${ring}`;
    default:
      return `border-border bg-card text-foreground ${ring}`;
  }
}

export interface PipelineFlowPreviewProps {
  readonly efficiency?: EfficiencyConfig | null;
  readonly p0WaiverPolicy?: P0WaiverPolicy;
  readonly defaultTrack?: Track;
  readonly parallelReviewers?: number;
  readonly parallelIsolation?: ParallelIsolationMode;
  readonly autoApprovePlan?: boolean;
  readonly compact?: boolean;
  readonly lockTrack?: boolean;
}

export function PipelineFlowPreview({
  efficiency,
  p0WaiverPolicy = "human_ui_only",
  defaultTrack = "standard",
  parallelReviewers = 2,
  parallelIsolation = "auto",
  autoApprovePlan = false,
  compact = false,
  lockTrack = false,
}: PipelineFlowPreviewProps) {
  const eff = efficiency ?? DEFAULT_EFFICIENCY_CONFIG;
  const [previewTrack, setPreviewTrack] = useState<Track>(defaultTrack);
  const [scenario, setScenario] = useState<SimulationScenarioId>("happy");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  useEffect(() => {
    setPreviewTrack(defaultTrack);
    setSelectedNodeId(null);
  }, [defaultTrack]);

  const effectiveTrack = lockTrack ? defaultTrack : previewTrack;
  const sim = useMemo(
    () =>
      buildSimulatedFlow({
        efficiency: eff,
        track: effectiveTrack,
        scenario,
        p0WaiverPolicy,
        parallelReviewers,
        parallelIsolation,
        autoApprovePlan,
      }),
    [
      autoApprovePlan,
      eff,
      effectiveTrack,
      p0WaiverPolicy,
      parallelIsolation,
      parallelReviewers,
      scenario,
    ],
  );

  const selectedNode = useMemo(
    () =>
      sim.nodes.find((n) => n.id === selectedNodeId) ??
      sim.nodes.find((n) => !n.skipped) ??
      null,
    [selectedNodeId, sim.nodes],
  );

  const flowBody = (
    <div className="space-y-3">
      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {SIMULATION_SCENARIOS.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              variant={scenario === item.id ? "secondary" : "ghost"}
              onClick={() => {
                setScenario(item.id);
                setSelectedNodeId(null);
              }}
            >
              {item.label}
            </Button>
          ))}
        </div>
        {!lockTrack ? (
          <div className="flex flex-wrap items-center gap-1">
            {TRACKS.map((t) => (
              <Button
                key={t}
                type="button"
                size="sm"
                variant={previewTrack === t ? "default" : "outline"}
                onClick={() => {
                  setPreviewTrack(t);
                  setSelectedNodeId(null);
                }}
              >
                {t === "lite" ? "Lite" : t === "standard" ? "Standard" : "Strict"}
              </Button>
            ))}
          </div>
        ) : null}
      </div>

      {/* Connected Interactive Pipeline Nodes */}
      <HorizontalFadeStrip tone="surface-raised">
        <div className="flex w-max items-stretch gap-1.5 py-1">
          {sim.nodes.map((node, idx) => {
            const isSelected = selectedNode?.id === node.id;
            return (
              <div key={node.id} className="flex items-center gap-1.5">
                <Card
                  className={`flex min-w-[144px] max-w-[188px] flex-col justify-between gap-1.5 p-2 transition-colors ${nodeToneClasses(
                    node.tone,
                    isSelected,
                    node.skipped,
                  )}`}
                >
                  <Button
                    type="button"
                    size="sm"
                    variant={isSelected ? "secondary" : "ghost"}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedNodeId(node.id)}
                    className="w-full justify-between"
                  >
                    <span className="truncate font-semibold">{node.label}</span>
                    {node.badge ? (
                      <Badge
                        variant={node.skipped ? "outline" : "secondary"}
                        className="shrink-0"
                      >
                        {node.badge}
                      </Badge>
                    ) : null}
                  </Button>
                  <span className="line-clamp-2 px-1 text-xs leading-snug text-muted-foreground">
                    {node.sublabel}
                  </span>
                </Card>
                {idx < sim.nodes.length - 1 ? (
                  <Icon
                    name="ChevronRight"
                    className="size-3.5 shrink-0 text-muted-foreground/70"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      </HorizontalFadeStrip>

      {/* Node Plain-Language Explanation */}
      {selectedNode ? (
        <div className="rounded-md border border-border/80 bg-background/85 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="font-medium text-foreground">{selectedNode.label}</span>
            <Pill variant="outline" size="sm">
              受控于：{selectedNode.controlledBy}
            </Pill>
          </div>
          <p className="mt-1 leading-relaxed text-muted-foreground">
            {selectedNode.explanation}
          </p>
        </div>
      ) : null}

      {/* Mock Summary Strip */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5 text-xs">
          <div className="text-muted-foreground">模拟子线程数（参考）</div>
          <div className="sh-tabular mt-0.5 font-semibold text-foreground">
            约 {sim.estimatedThreads} 个
          </div>
        </div>
        <div className="rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5 text-xs">
          <div className="text-muted-foreground">人工必停拍板</div>
          <div className="sh-tabular mt-0.5 font-semibold text-foreground">
            {sim.humanStops} 次
            {scenario === "p0_waiver" ? "（含 P0 人类锁）" : ""}
          </div>
        </div>
        <div className="rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5 text-xs">
          <div className="text-muted-foreground">上下文 / Token 档位</div>
          <div className="mt-0.5 font-semibold text-foreground">{sim.tokenTier}</div>
        </div>
      </div>
    </div>
  );

  if (compact) {
    return (
      <Collapsible defaultOpen={false}>
        <div className="rounded-lg border border-border bg-muted/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-foreground">
                <Icon name="GitBranch" className="size-3.5 text-primary" />
                <span>生效执行路径预览</span>
                <Pill variant="outline" size="sm" className="sh-tabular">
                  约 {sim.estimatedThreads} 线程 · {sim.humanStops} 次必停 · {sim.tokenTier}
                </Pill>
              </div>
              <p className="truncate text-xs text-muted-foreground">
                {sim.summaryLine}
              </p>
            </div>
            <CollapsibleTrigger asChild>
              <Button type="button" size="sm" variant="ghost">
                展开模拟流程图
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className="pt-3">{flowBody}</CollapsibleContent>
        </div>
      </Collapsible>
    );
  }

  return (
    <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Icon name="GitBranch" className="size-3.5 text-primary" />
          <span>动态执行流模拟（改任意配置立即预览路径，点击节点看白话解释）</span>
        </div>
        <Pill variant="outline" size="sm">
          模拟预估 · 非真实消耗
        </Pill>
      </div>
      {flowBody}
    </div>
  );
}

export interface LiveRunPipelineStripProps {
  readonly detail: RunDetail;
  readonly stages: readonly RunStage[];
  readonly onSelectStage?: (stage: RunStage) => void;
}

export function LiveRunPipelineStrip({
  detail,
  stages,
  onSelectStage,
}: LiveRunPipelineStripProps) {
  const { run, waves, findings, reviewVotes } = detail;
  const currentIdx = Math.max(0, stages.indexOf(run.stage));
  const runningWavesCount = waves.filter((w) => w.status === "running").length;
  const passedWavesCount = waves.filter((w) => w.status === "passed").length;
  const pendingP0Count = findings.filter(
    (f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver",
  ).length;
  const pendingDisputeCount = findings.filter(
    (f) => f.status === "open" && f.disputeStatus === "disputed",
  ).length;
  const reusedVotes = reviewVotes.filter((v) => v.reusedFromThreadId).length;

  return (
    <HorizontalFadeStrip tone="surface-raised">
      <div className="flex w-max items-center gap-1.5 py-1">
        {stages.map((st, idx) => {
          const isDone = idx < currentIdx || run.stage === "completed";
          const isCurrent = idx === currentIdx && run.stage !== "completed";
          const isBlockedHere =
            isCurrent && (run.status === "blocked" || run.status === "failed");
          const isWaitingHere = isCurrent && run.status === "waiting_approval";

          let extraHint: string | null = null;
          if (st === "waves" && waves.length > 0) {
            extraHint =
              runningWavesCount > 1
                ? `并行 ×${runningWavesCount}`
                : `${passedWavesCount}/${waves.length}`;
          } else if (st === "review") {
            if (pendingP0Count > 0) extraHint = "P0 待确认";
            else if (pendingDisputeCount > 0) extraHint = "仲裁中";
            else if (run.reviewRound > 0) {
              extraHint = reusedVotes > 0 ? `R${run.reviewRound} 增量` : `R${run.reviewRound}`;
            }
          } else if (st === "remediation") {
            if (pendingP0Count > 0) extraHint = "P0 待确认";
            else if (pendingDisputeCount > 0) extraHint = "仲裁中";
          } else if (st === "plan" && run.planStatus === "draft" && isWaitingHere) {
            extraHint = "待审 DAG";
          }

          const toneClass = isBlockedHere
            ? "border-destructive/60 bg-destructive/10 text-foreground"
            : isWaitingHere
              ? "sh-surface-warning text-foreground"
              : isCurrent
                ? "border-primary bg-primary/10 text-foreground"
                : isDone
                  ? "sh-surface-success text-foreground"
                  : "border-border/70 bg-muted/20 text-muted-foreground";

          return (
            <div key={st} className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onSelectStage?.(st)}
                className={`gap-1.5 hover:border-primary/50 ${toneClass}`}
              >
                {isDone ? (
                  <Icon name="Check" className="size-3.5 shrink-0" />
                ) : isBlockedHere ? (
                  <Icon name="AlertTriangle" className="size-3.5 shrink-0" />
                ) : isCurrent ? (
                  <span className="inline-block size-2 shrink-0 rounded-full bg-primary" />
                ) : (
                  <span className="sh-tabular opacity-70">{idx + 1}</span>
                )}
                <span className={isCurrent ? "font-semibold" : "font-medium"}>
                  {RUN_STAGE_LABELS[st]}
                </span>
                {extraHint ? (
                  <Badge variant="outline" className="sh-tabular">
                    {extraHint}
                  </Badge>
                ) : null}
              </Button>
              {idx < stages.length - 1 ? (
                <Icon
                  name="ChevronRight"
                  className="size-3 shrink-0 text-muted-foreground/60"
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </HorizontalFadeStrip>
  );
}
