import { useMemo, useState } from "react";
import {
  Markdown,
  experimental_Icon as BbIcon,
  experimental_useAppPanel,
  useBbNavigate,
  type PluginTimelineRendererProps,
} from "@get-bb/plugin-sdk/app";
import { formatToolCallForTimeline, type FormattedToolCard } from "./telemetry-format.ts";
import { ANTIGRAVITY_PROVIDER_ID } from "./thread-error-status.ts";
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
        <button
          type="button"
          onClick={onToggleRaw}
          className="shrink-0 rounded border border-border/70 bg-background px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {showRaw ? "摘要视图" : "Raw"}
        </button>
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
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5">
            <span className="min-w-0 truncate text-foreground">{card.summaryLine}</span>
            <button
              type="button"
              onClick={() => setExpandedSteps(!expandedSteps)}
              className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {expandedSteps ? "收起步骤" : `展开 ${card.steps.length} 步`}
            </button>
          </div>
          {expandedSteps ? (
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
          ) : null}
        </div>
      );

    case "planMode":
      return (
        <div className="rounded border border-border/60 bg-background/70 px-2.5 py-2 leading-relaxed text-muted-foreground">
          {card.reason}
        </div>
      );

    case "planDocument":
      return (
        <div className="space-y-1.5 rounded border border-border/60 bg-background/70 px-2.5 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate font-medium text-foreground">
              {card.summary ?? "提交实现方案"}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setExpandedPlanDoc(!expandedPlanDoc)}
                className="rounded px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent"
              >
                {expandedPlanDoc ? "收起方案" : "展开方案"}
              </button>
              <button
                type="button"
                onClick={() => openArtifactsTab(panel, "artifacts", "__plan__")}
                className="rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                Artifacts 打开
              </button>
            </div>
          </div>
          {expandedPlanDoc ? (
            <div className="max-h-64 overflow-y-auto border-t border-border/50 pt-2">
              <Markdown content={card.markdown} className="text-xs leading-relaxed" />
            </div>
          ) : null}
        </div>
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
                  <button
                    type="button"
                    onClick={() => navigate.toThread(targetId)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 font-mono text-foreground hover:bg-accent"
                    title={`打开线程 ${targetId}`}
                  >
                    <BbIcon name="GitBranch" className="h-3 w-3 text-muted-foreground" />
                    {targetId}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate.toThread(targetId, { split: true })}
                    className="border-l border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                    title="分屏打开子线程"
                  >
                    分屏
                  </button>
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
  );
}
