import { useMemo, useState } from "react";
import {
  Markdown,
  experimental_useAppPanel,
  useBbNavigate,
  type PluginTimelineRendererProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import { Separator } from "@bb-ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import { formatToolCallForTimeline, type FormattedToolCard } from "../lib/telemetry-format.ts";
import { ANTIGRAVITY_PROVIDER_ID } from "../lib/thread-error-status.ts";
import { openArtifactsTab } from "./ui-telemetry-hooks.ts";
import { PlanStepStatusIcon, TelemetryToneBadge } from "./ui-telemetry-primitives.tsx";

function ToolCardShell({
  label,
  badge,
  showRaw,
  onToggleRaw,
  children,
  Original,
}: {
  label: string;
  badge?: { text: string; tone?: "neutral" | "active" | "good" | "warn" | "error" } | null;
  showRaw: boolean;
  onToggleRaw: () => void;
  children: React.ReactNode;
  Original: PluginTimelineRendererProps["Original"];
}) {
  return (
    <div className="space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="font-medium text-foreground">{label}</span>
          {badge ? <TelemetryToneBadge text={badge.text} tone={badge.tone ?? "neutral"} /> : null}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onToggleRaw}
          className="h-auto shrink-0 border-border/70 bg-background px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
        >
          {showRaw ? "摘要视图" : "Raw"}
        </Button>
      </div>
      {showRaw ? <Original /> : children}
    </div>
  );
}

function renderCardBody(
  card: FormattedToolCard,
  navigate: ReturnType<typeof useBbNavigate>,
  panel: ReturnType<typeof experimental_useAppPanel>,
  expandedSteps: boolean,
  setExpandedSteps: (next: boolean) => void,
  expandedPlanDoc: boolean,
  setExpandedPlanDoc: (next: boolean) => void,
) {
  switch (card.kind) {
    case "planSteps":
      return (
        <Collapsible open={expandedSteps} onOpenChange={setExpandedSteps} className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5">
            <span className="min-w-0 truncate text-foreground">{card.summaryLine}</span>
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-auto shrink-0 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
              >
                {expandedSteps ? "收起步骤" : `展开 ${card.steps.length} 步`}
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent>
            <ol className="space-y-0.5 pt-0.5">
              {card.steps.map((step, idx) => (
                <li
                  key={`${idx}:${step.title}`}
                  className={`flex items-start gap-2 rounded px-2 py-1 ${
                    step.status === "in_progress" ? "bg-sky-500/10" : ""
                  }`}
                >
                  <PlanStepStatusIcon status={step.status} />
                  <span className="inline-flex h-4 min-w-3.5 shrink-0 items-center justify-end tabular-nums text-[11px] leading-4 text-muted-foreground/70">
                    {idx + 1}.
                  </span>
                  <span className="min-w-0 flex-1 break-words leading-4 text-foreground/90">
                    {step.title}
                  </span>
                </li>
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      );

    case "planMode":
      return (
        <div className="rounded border border-border/60 bg-background/70 px-2.5 py-2 leading-relaxed text-muted-foreground">
          {card.reason}
        </div>
      );

    case "planDocument":
      return (
        <Collapsible
          open={expandedPlanDoc}
          onOpenChange={setExpandedPlanDoc}
          className="space-y-1.5 rounded border border-border/60 bg-background/70 px-2.5 py-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate font-medium text-foreground">
              {card.summary ?? "提交实现方案"}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto px-1.5 py-0.5 text-[11px] font-medium text-foreground"
                >
                  {expandedPlanDoc ? "收起方案" : "展开方案"}
                </Button>
              </CollapsibleTrigger>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => openArtifactsTab(panel, "artifacts", "__plan__")}
                className="h-auto px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
              >
                Artifacts 打开
              </Button>
            </div>
          </div>
          <CollapsibleContent className="space-y-2 pt-0.5">
            <Separator className="bg-border/50" />
            <div className="max-h-64 overflow-y-auto">
              <Markdown content={card.markdown} className="text-xs leading-relaxed" />
            </div>
          </CollapsibleContent>
        </Collapsible>
      );

    case "bbThread":
      return (
        <div className="space-y-1.5 rounded border border-border/60 bg-background/70 px-2.5 py-2">
          {card.toolSummary ? (
            <div className="font-medium text-foreground">{card.toolSummary}</div>
          ) : null}
          {card.targetThreadIds.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {card.targetThreadIds.map((targetId) => (
                <span
                  key={targetId}
                  className="inline-flex items-center overflow-hidden rounded border border-border bg-card text-[11px]"
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate.toThread(targetId)}
                        className="h-auto gap-1 rounded-none px-2 py-0.5 font-mono text-[11px] font-normal text-foreground"
                      >
                        <Icon name="GitBranch" className="h-3 w-3 text-muted-foreground" />
                        <span>{targetId}</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>打开线程 {targetId}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate.toThread(targetId, { split: true })}
                        className="h-auto rounded-none border-l border-border px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground hover:text-foreground"
                      >
                        分屏
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>分屏打开子线程</TooltipContent>
                  </Tooltip>
                </span>
              ))}
            </div>
          ) : null}
          {card.detail ? (
            <p className="line-clamp-3 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">
              {card.detail}
            </p>
          ) : null}
        </div>
      );

    case "schedule":
      return (
        <div className="space-y-1 rounded border border-border/60 bg-background/70 px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {card.condition ? (
              <TelemetryToneBadge text={`触发条件: ${card.condition}`} tone="neutral" />
            ) : null}
            {card.taskId ? (
              <span className="font-mono text-[11px] text-muted-foreground">{card.taskId}</span>
            ) : null}
          </div>
          {card.prompt ? (
            <p className="line-clamp-3 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">
              {card.prompt}
            </p>
          ) : null}
        </div>
      );

    case "subagent":
      return (
        <div className="space-y-1 rounded border border-border/60 bg-background/70 px-2.5 py-2">
          {card.subtitle ? (
            <div className="text-[11px] text-muted-foreground">{card.subtitle}</div>
          ) : null}
          {card.body ? (
            <p className="line-clamp-3 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">
              {card.body}
            </p>
          ) : null}
        </div>
      );

    case "genui":
      return card.summary ? (
        <div className="rounded border border-border/60 bg-background/70 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
          {card.summary}
        </div>
      ) : null;

    case "evolve":
      return (
        <div className="space-y-1 rounded border border-border/60 bg-background/70 px-2.5 py-2">
          {card.title ? (
            <div className="font-medium text-foreground">{card.title}</div>
          ) : null}
          {card.detail ? (
            <p className="line-clamp-3 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">
              {card.detail}
            </p>
          ) : null}
        </div>
      );

    case "envTool":
      return (
        <div className="space-y-1 rounded border border-border/60 bg-background/70 px-2.5 py-2">
          <div className="break-all font-medium text-foreground">{card.title}</div>
          {card.detail ? (
            <div className="break-all font-mono text-[11px] text-muted-foreground">
              {card.detail}
            </div>
          ) : null}
        </div>
      );

    default: {
      const _exhaustive: never = card;
      return _exhaustive;
    }
  }
}

function getToolCardHeader(card: FormattedToolCard): {
  label: string;
  badge: { text: string; tone?: "neutral" | "active" | "good" | "warn" | "error" } | null;
} {
  switch (card.kind) {
    case "planSteps":
      return { label: "更新计划进度", badge: { text: `${card.steps.length} 步`, tone: "active" } };
    case "planMode":
      return { label: "进入规划模式", badge: { text: "Plan", tone: "neutral" } };
    case "planDocument":
      return { label: "完成实现方案", badge: { text: "方案已生成", tone: "good" } };
    case "bbThread":
      return {
        label: card.actionLabel,
        badge: card.isWaitTimeout ? { text: "等待超时", tone: "warn" } : null,
      };
    case "schedule":
      return { label: "定时 / 后台调度", badge: { text: card.scheduleKind, tone: "active" } };
    case "subagent":
      return { label: "子代理协同", badge: { text: card.title, tone: "neutral" } };
    case "genui":
      return {
        label: `GenUI (${card.language})`,
        badge: card.passed
          ? { text: "校验通过", tone: "good" }
          : { text: "发现问题", tone: "warn" },
      };
    case "evolve":
      return {
        label: card.action,
        badge: card.entryKind ? { text: card.entryKind, tone: "neutral" } : null,
      };
    case "envTool":
      return { label: card.category, badge: null };
    default: {
      const _exhaustive: never = card;
      return _exhaustive;
    }
  }
}

export function AntigravityToolRenderer({
  row,
  payload,
  thread,
  Original,
}: PluginTimelineRendererProps) {
  const navigate = useBbNavigate();
  const panel = experimental_useAppPanel();
  const [showRaw, setShowRaw] = useState(false);
  const [expandedSteps, setExpandedSteps] = useState(false);
  const [expandedPlanDoc, setExpandedPlanDoc] = useState(false);

  const card = useMemo(
    () =>
      thread.providerId === ANTIGRAVITY_PROVIDER_ID
        ? formatToolCallForTimeline(row.toolName, payload, row.status)
        : null,
    [thread.providerId, row.toolName, payload, row.status],
  );

  if (thread.providerId !== ANTIGRAVITY_PROVIDER_ID || !card) {
    return <Original />;
  }

  const header = getToolCardHeader(card);

  return (
    <TooltipProvider delayDuration={350}>
      <ToolCardShell
        label={header.label}
        badge={header.badge}
        showRaw={showRaw}
        onToggleRaw={() => setShowRaw((prev) => !prev)}
        Original={Original}
      >
        {renderCardBody(
          card,
          navigate,
          panel,
          expandedSteps,
          setExpandedSteps,
          expandedPlanDoc,
          setExpandedPlanDoc,
        )}
      </ToolCardShell>
    </TooltipProvider>
  );
}
