import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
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

interface SvgConnectorPath {
  readonly id: string;
  readonly d: string;
  readonly kind: "active-down" | "active-return" | "ghost";
}

function nodeToneClasses(
  tone: SimulatedFlowNode["tone"],
  selected: boolean,
): string {
  const ring = selected
    ? "border-primary ring-2 ring-primary/30"
    : "hover:border-primary/60";
  switch (tone) {
    case "active":
      return `border-primary/55 bg-primary/10 text-foreground ${ring}`;
    case "success":
      return `sh-surface-success text-foreground ${ring}`;
    case "warning":
      return `sh-surface-warning text-foreground ${ring}`;
    case "danger":
      return `sh-surface-danger text-foreground ${ring}`;
    case "muted":
      return `border-border/70 bg-muted/25 text-muted-foreground ${ring}`;
    default:
      return `border-border bg-card text-foreground ${ring}`;
  }
}

function nodeDotClasses(tone: SimulatedFlowNode["tone"]): string {
  switch (tone) {
    case "active":
      return "bg-primary";
    case "success":
      return "bg-emerald-600 dark:bg-emerald-400";
    case "warning":
      return "bg-amber-500 dark:bg-amber-400";
    case "danger":
      return "bg-destructive";
    case "muted":
      return "bg-muted-foreground/60";
    default:
      return "bg-muted-foreground";
  }
}

function pickDefaultNodeIdForScenario(
  scenario: SimulationScenarioId,
  nodes: readonly SimulatedFlowNode[],
): string | null {
  if (scenario === "gate_fail") {
    return nodes.find((n) => n.id === "gate_recovery")?.id ?? null;
  }
  if (scenario === "dispute") {
    return (
      nodes.find((n) => n.id === "split_arb")?.id ??
      nodes.find((n) => n.id === "parent_arb")?.id ??
      nodes.find((n) => n.id === "no_arb")?.id ??
      null
    );
  }
  if (scenario === "p0_waiver") {
    return nodes.find((n) => n.id === "p0_guard")?.id ?? null;
  }
  return (
    nodes.find((n) => n.id === "host_gate")?.id ??
    nodes.find((n) => !n.skipped)?.id ??
    null
  );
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
  const [connectors, setConnectors] = useState<readonly SvgConnectorPath[]>([]);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const spineRef = useRef<HTMLDivElement | null>(null);
  const branchLaneRef = useRef<HTMLDivElement | null>(null);

  const arrowMarkerId = `sh-flow-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const arrowReturnMarkerId = `${arrowMarkerId}-ret`;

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

  const spineNodes = useMemo(
    () => sim.nodes.filter((n) => n.lane === "spine"),
    [sim.nodes],
  );

  const branchGroups = useMemo(() => {
    const groups: Array<{
      readonly anchorId: string;
      readonly tag: string;
      readonly nodes: SimulatedFlowNode[];
    }> = [];
    for (const node of sim.nodes) {
      if (node.lane !== "branch" || !node.anchorId) continue;
      const existing = groups.find((g) => g.anchorId === node.anchorId);
      if (existing) {
        existing.nodes.push(node);
      } else {
        groups.push({
          anchorId: node.anchorId,
          tag: node.branchTag ?? "分支",
          nodes: [node],
        });
      }
    }
    return groups;
  }, [sim.nodes]);

  const selectedNode = useMemo(() => {
    if (selectedNodeId) {
      const explicit = sim.nodes.find((n) => n.id === selectedNodeId);
      if (explicit) return explicit;
    }
    const fallbackId = pickDefaultNodeIdForScenario(scenario, sim.nodes);
    return (
      sim.nodes.find((n) => n.id === fallbackId) ??
      sim.nodes.find((n) => !n.skipped) ??
      null
    );
  }, [scenario, selectedNodeId, sim.nodes]);

  const recomputeConnectors = useCallback(() => {
    const canvasEl = canvasRef.current;
    const spineEl = spineRef.current;
    const laneEl = branchLaneRef.current;
    if (!canvasEl || !spineEl || !laneEl) {
      setConnectors([]);
      return;
    }

    const canvasRect = canvasEl.getBoundingClientRect();
    if (canvasRect.width <= 0 || canvasRect.height <= 0) {
      setConnectors([]);
      return;
    }

    const nextPaths: SvgConnectorPath[] = [];

    for (const group of branchGroups) {
      const anchorEl = spineEl.querySelector<HTMLElement>(
        `[data-flow-node="${group.anchorId}"]`,
      );
      const firstNode = group.nodes[0];
      const lastNode = group.nodes[group.nodes.length - 1];
      if (!anchorEl || !firstNode || !lastNode) continue;

      const firstEl = laneEl.querySelector<HTMLElement>(
        `[data-flow-node="${firstNode.id}"]`,
      );
      const lastEl = laneEl.querySelector<HTMLElement>(
        `[data-flow-node="${lastNode.id}"]`,
      );
      if (!firstEl || !lastEl) continue;

      const aRect = anchorEl.getBoundingClientRect();
      const fRect = firstEl.getBoundingClientRect();
      const lRect = lastEl.getBoundingClientRect();

      const ax = aRect.left - canvasRect.left + aRect.width / 2;
      const ay = aRect.bottom - canvasRect.top;
      const fx = fRect.left - canvasRect.left + fRect.width * 0.32;
      const fy = fRect.top - canvasRect.top;
      const lx = lRect.left - canvasRect.left + lRect.width * 0.7;
      const ly = lRect.top - canvasRect.top;

      const midY1 = (ay + fy) / 2;
      nextPaths.push({
        id: `${group.anchorId}-down`,
        kind: "active-down",
        d: `M ${ax - 10} ${ay} C ${ax - 10} ${midY1}, ${fx} ${midY1}, ${fx} ${fy - 3}`,
      });

      const midY2 = (ay + ly) / 2;
      nextPaths.push({
        id: `${group.anchorId}-return`,
        kind: "active-return",
        d: `M ${lx} ${ly} C ${lx} ${midY2}, ${ax + 12} ${midY2}, ${ax + 12} ${ay + 3}`,
      });
    }

    for (const ghost of sim.ghostBranches) {
      const anchorEl = spineEl.querySelector<HTMLElement>(
        `[data-flow-node="${ghost.anchorId}"]`,
      );
      const ghostEl = laneEl.querySelector<HTMLElement>(
        `[data-ghost-anchor="${ghost.anchorId}"]`,
      );
      if (!anchorEl || !ghostEl) continue;

      const aRect = anchorEl.getBoundingClientRect();
      const gRect = ghostEl.getBoundingClientRect();
      const ax = aRect.left - canvasRect.left + aRect.width / 2;
      const ay = aRect.bottom - canvasRect.top;
      const gx = gRect.left - canvasRect.left + gRect.width / 2;
      const gy = gRect.top - canvasRect.top;
      const midY = (ay + gy) / 2;

      nextPaths.push({
        id: `ghost-${ghost.anchorId}`,
        kind: "ghost",
        d: `M ${ax} ${ay} C ${ax} ${midY}, ${gx} ${midY}, ${gx} ${gy - 2}`,
      });
    }

    setConnectors(nextPaths);
  }, [branchGroups, sim.ghostBranches]);

  useLayoutEffect(() => {
    const raf = requestAnimationFrame(recomputeConnectors);
    const canvasEl = canvasRef.current;
    const spineEl = spineRef.current;
    const laneEl = branchLaneRef.current;
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => recomputeConnectors())
        : null;
    if (canvasEl) observer?.observe(canvasEl);
    if (spineEl) observer?.observe(spineEl);
    if (laneEl) observer?.observe(laneEl);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [recomputeConnectors]);

  const handleSelectScenario = (nextScenario: SimulationScenarioId) => {
    setScenario(nextScenario);
    const nextSim = buildSimulatedFlow({
      efficiency: eff,
      track: effectiveTrack,
      scenario: nextScenario,
      p0WaiverPolicy,
      parallelReviewers,
      parallelIsolation,
      autoApprovePlan,
    });
    setSelectedNodeId(pickDefaultNodeIdForScenario(nextScenario, nextSim.nodes));
  };

  const flowBody = (
    <div className="space-y-3">
      {/* Grouped Scenario & Track Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-1 rounded-lg border border-border/70 bg-muted/35 p-1">
          <legend className="sr-only">模拟场景</legend>
          <span className="px-1.5 text-xs font-medium text-muted-foreground">
            场景
          </span>
          {SIMULATION_SCENARIOS.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              variant={scenario === item.id ? "secondary" : "ghost"}
              aria-pressed={scenario === item.id}
              onClick={() => handleSelectScenario(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </fieldset>

        {!lockTrack ? (
          <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-1 rounded-lg border border-border/70 bg-muted/35 p-1">
            <legend className="sr-only">交付轨道</legend>
            <span className="px-1.5 text-xs font-medium text-muted-foreground">
              轨道
            </span>
            {TRACKS.map((t) => (
              <Button
                key={t}
                type="button"
                size="sm"
                variant={previewTrack === t ? "default" : "ghost"}
                aria-pressed={previewTrack === t}
                onClick={() => {
                  setPreviewTrack(t);
                  setSelectedNodeId(null);
                }}
              >
                {t === "lite" ? "Lite" : t === "standard" ? "Standard" : "Strict"}
              </Button>
            ))}
          </fieldset>
        ) : null}
      </div>

      {/* Main Spine + Hanging Branch Canvas (all visible at once, zero horizontal scroll) */}
      <div
        ref={canvasRef}
        className="relative space-y-4 rounded-lg border border-border/80 bg-background/85 px-3 py-3.5"
      >
        <svg
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
          aria-hidden="true"
        >
          <defs>
            <marker
              id={arrowMarkerId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1 L 9 5 L 1 9 z" className="fill-primary" />
            </marker>
            <marker
              id={arrowReturnMarkerId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1 L 9 5 L 1 9 z" className="fill-muted-foreground" />
            </marker>
          </defs>
          {connectors.map((c) => (
            <path
              key={c.id}
              d={c.d}
              fill="none"
              className={
                c.kind === "active-down"
                  ? "stroke-primary"
                  : c.kind === "active-return"
                    ? "stroke-muted-foreground"
                    : "stroke-border"
              }
              strokeWidth={c.kind === "active-down" ? 1.6 : 1.3}
              strokeDasharray={
                c.kind === "active-return"
                  ? "4 3"
                  : c.kind === "ghost"
                    ? "3 3"
                    : undefined
              }
              markerEnd={
                c.kind === "active-down"
                  ? `url(#${arrowMarkerId})`
                  : c.kind === "active-return"
                    ? `url(#${arrowReturnMarkerId})`
                    : undefined
              }
            />
          ))}
        </svg>

        {/* Main Spine */}
        <div
          ref={spineRef}
          className="relative z-10 flex flex-wrap items-center justify-center gap-x-2 gap-y-2.5"
        >
          {spineNodes.map((node, idx) => {
            const isSelected = selectedNode?.id === node.id;
            return (
              <div key={node.id} className="flex items-center gap-2">
                {node.skipped ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-flow-node={node.id}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedNodeId(node.id)}
                    className={`border-dashed bg-muted/30 text-muted-foreground ${
                      isSelected ? "border-primary ring-2 ring-primary/30 text-foreground" : ""
                    }`}
                  >
                    <span>{node.label}</span>
                  </Button>
                ) : (
                  <button
                    type="button"
                    data-flow-node={node.id}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedNodeId(node.id)}
                    className={`flex flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${nodeToneClasses(
                      node.tone,
                      isSelected,
                    )}`}
                  >
                    <span className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold">
                      <span
                        className={`size-2 shrink-0 rounded-full ${nodeDotClasses(node.tone)}`}
                      />
                      <span>{node.label}</span>
                      {node.badge ? (
                        <Badge variant="secondary" className="shrink-0">
                          {node.badge}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="sh-wrap-safe pl-3.5 text-xs leading-snug text-muted-foreground">
                      {node.sublabel}
                    </span>
                  </button>
                )}

                {idx < spineNodes.length - 1 ? (
                  <Icon
                    name="ChevronRight"
                    className="size-3.5 shrink-0 text-muted-foreground/70"
                  />
                ) : null}
              </div>
            );
          })}
        </div>

        {/* Hanging Branch Lane */}
        <div
          ref={branchLaneRef}
          className="relative z-10 flex min-h-10 flex-wrap items-center justify-center gap-x-6 gap-y-2.5 pt-1"
        >
          {branchGroups.map((group) => (
            <div
              key={group.anchorId}
              className="flex flex-wrap items-center justify-center gap-2"
            >
              <Pill variant="secondary" size="sm">
                {group.tag}
              </Pill>
              {group.nodes.map((node, idx) => {
                const isSelected = selectedNode?.id === node.id;
                return (
                  <div key={node.id} className="flex items-center gap-2">
                    <button
                      type="button"
                      data-flow-node={node.id}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedNodeId(node.id)}
                      className={`flex flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${nodeToneClasses(
                        node.tone,
                        isSelected,
                      )}`}
                    >
                      <span className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold">
                        <span
                          className={`size-2 shrink-0 rounded-full ${nodeDotClasses(node.tone)}`}
                        />
                        <span>{node.label}</span>
                        {node.badge ? (
                          <Badge variant="secondary" className="shrink-0">
                            {node.badge}
                          </Badge>
                        ) : null}
                      </span>
                      <span className="sh-wrap-safe pl-3.5 text-xs leading-snug text-muted-foreground">
                        {node.sublabel}
                      </span>
                    </button>
                    {idx < group.nodes.length - 1 ? (
                      <Icon
                        name="ChevronRight"
                        className="size-3.5 shrink-0 text-muted-foreground/70"
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          ))}

          {sim.ghostBranches.map((ghost) => (
            <Button
              key={ghost.anchorId}
              type="button"
              size="sm"
              variant="outline"
              data-ghost-anchor={ghost.anchorId}
              onClick={() => handleSelectScenario(ghost.targetScenario)}
              className="border-dashed bg-transparent text-muted-foreground hover:border-primary/60 hover:text-foreground"
            >
              <span>{ghost.label}</span>
            </Button>
          ))}
        </div>
      </div>

      {/* Compact Footer: Node Plain-Language Explanation + Inline Reference Telemetry */}
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-[1fr_auto]">
        {selectedNode ? (
          <div className="rounded-lg border border-border/80 bg-background/85 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="font-semibold text-foreground">{selectedNode.label}</span>
              <Pill variant="outline" size="sm">
                受控于：{selectedNode.controlledBy}
              </Pill>
            </div>
            <p className="mt-1 leading-relaxed text-muted-foreground">
              {selectedNode.explanation}
            </p>
          </div>
        ) : null}

        <div className="flex flex-col justify-center gap-1.5 rounded-lg border border-border/80 bg-background/85 px-3 py-2 text-xs md:min-w-[196px]">
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">模拟子线程（参考）</span>
            <span className="sh-tabular font-semibold text-foreground">
              约 {sim.estimatedThreads} 个
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">人工必停拍板</span>
            <span className="sh-tabular font-semibold text-foreground">
              {sim.humanStops} 次
              {scenario === "p0_waiver" ? "（含 P0 锁）" : ""}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">上下文 / Token 档位</span>
            <span className="font-semibold text-foreground">{sim.tokenTier}</span>
          </div>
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
    <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Icon name="GitBranch" className="size-3.5 text-primary" />
          <span>动态执行流模拟（主干 + 下挂分支 · 点击节点或虚线分支查看）</span>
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
