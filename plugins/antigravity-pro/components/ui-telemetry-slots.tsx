import { useMemo } from "react";
import {
  experimental_DetailRow as DetailRow,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel,
  experimental_useConversationOutline,
  experimental_useTimelineViewport,
  useBbNavigate,
  useSettings,
  type ExperimentalMessageMetadataProps,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadContextSegmentInput,
  type ExperimentalThreadContextSegmentProps,
  type ExperimentalThreadInfoProps,
  type ExperimentalThreadRailProps,
  type ExperimentalThreadRowMetadataDataInput,
  type ExperimentalThreadRowMetadataProps,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Separator } from "@bb-ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import type {
  MilestoneEntry,
  ThreadBadgeSummary,
  ThreadTelemetrySnapshot,
} from "../lib/telemetry-contract.ts";
import {
  isNativeSubagentActive,
  isNativeSubagentKilled,
} from "./ui-rpc-contracts.ts";
import {
  alignMilestonesToOutline,
  buildSidebarBadgePills,
  countActiveBackgroundItems,
  formatCacheRate,
  formatCompactNumber,
  formatShortModelName,
} from "../lib/telemetry-format.ts";
import { ANTIGRAVITY_PROVIDER_ID } from "../lib/thread-error-status.ts";
import {
  openArtifactsTab,
  useAntigravityBadgeBatch,
  useAntigravityThreadTelemetry,
} from "./ui-telemetry-hooks.ts";
import { TelemetryToneBadge } from "./ui-telemetry-primitives.tsx";

export function AntigravityInfoRows({ threadId }: ExperimentalThreadInfoProps) {
  const panel = experimental_useAppPanel();
  const telemetry = useAntigravityThreadTelemetry(threadId);
  const snapshot = telemetry.data;

  if (!telemetry.isAntigravity || !snapshot) {
    return null;
  }

  const { usage, artifacts, skills } = snapshot;
  const hitRate = formatCacheRate(usage.lastCacheHitRate ?? usage.overallCacheHitRate);
  const modelLabel = formatShortModelName(usage.model) ?? usage.model;
  const deliverablesCount = artifacts.filter(
    (item) => item.userFacing || item.kind === "plan" || item.kind === "image",
  ).length;

  return (
    <>
      {modelLabel || usage.stepsCount > 0 ? (
        <DetailRow label="Agy 会话" icon="Workflow">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {modelLabel ? <span className="font-medium text-foreground">{modelLabel}</span> : null}
            <span className="text-muted-foreground">{usage.stepsCount} 步</span>
          </div>
        </DetailRow>
      ) : null}

      {usage.totalInputTokens > 0 || hitRate !== null ? (
        <DetailRow label="缓存命中" icon="SlidersHorizontal">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {hitRate ? <TelemetryToneBadge text={`命中 ${hitRate}`} tone="good" /> : null}
            <span className="tabular-nums text-muted-foreground">
              {formatCompactNumber(usage.totalInputTokens)} 输入 ·{" "}
              {formatCompactNumber(usage.totalCacheReadTokens)} 缓存
            </span>
            {usage.compactionCount > 0 ? (
              <span className="text-muted-foreground">· 压缩 {usage.compactionCount} 次</span>
            ) : null}
          </div>
        </DetailRow>
      ) : null}

      {deliverablesCount > 0 || usage.activeRetry || usage.recentCrashPath ? (
        <DetailRow label="交付与诊断" icon="FileText">
          <div className="flex flex-wrap items-center gap-1.5">
            {deliverablesCount > 0 ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => openArtifactsTab(panel, "artifacts")}
                className="h-auto p-0 text-xs font-medium text-foreground underline-offset-2"
              >
                {deliverablesCount} 项交付物
              </Button>
            ) : null}
            {usage.activeRetry ? (
              <TelemetryToneBadge text={`重试 #${usage.activeRetry.attempt}`} tone="warn" />
            ) : null}
            {usage.recentCrashPath ? (
              <TelemetryToneBadge text="关联崩溃" tone="error" />
            ) : null}
          </div>
        </DetailRow>
      ) : null}

      {skills.length > 0 ? (
        <DetailRow label="已加载 Skills" icon="Layers" align="start">
          <div className="flex flex-wrap gap-1">
            {skills.slice(0, 4).map((skill) => (
              <TelemetryToneBadge key={skill.path} text={skill.name} tone="neutral" />
            ))}
            {skills.length > 4 ? (
              <TelemetryToneBadge text={`+${skills.length - 4}`} tone="neutral" />
            ) : null}
          </div>
        </DetailRow>
      ) : null}
    </>
  );
}

export function AntigravityContextCardRows({ threadId }: ExperimentalThreadContextCardProps) {
  const panel = experimental_useAppPanel();
  const telemetry = useAntigravityThreadTelemetry(threadId);
  const snapshot = telemetry.data;

  if (!telemetry.isAntigravity || !snapshot) {
    return null;
  }

  const { usage, artifacts, pendingFeedback, skills } = snapshot;
  const hitRate = formatCacheRate(usage.lastCacheHitRate ?? usage.overallCacheHitRate);
  const deliverablesCount = artifacts.filter(
    (item) => item.userFacing || item.kind === "plan" || item.kind === "image",
  ).length;

  const hasMetricsOrDeliverables =
    usage.totalInputTokens > 0 || deliverablesCount > 0 || usage.compactionCount > 0;

  if (
    !usage.activeRetry &&
    !pendingFeedback &&
    !hasMetricsOrDeliverables &&
    skills.length === 0
  ) {
    return null;
  }

  return (
    <>
      {usage.activeRetry ? (
        <ThreadContextCardRow
          icon="AlertTriangle"
          label="API 自动重试中"
          trailing={`第 #${usage.activeRetry.attempt} 次`}
          title={usage.activeRetry.error}
          onClick={() => openArtifactsTab(panel, "metrics")}
        />
      ) : null}

      {pendingFeedback ? (
        <ThreadContextCardRow
          icon="FileText"
          label={pendingFeedback.name}
          trailing="待确认"
          title={pendingFeedback.summary ?? undefined}
          onClick={() =>
            openArtifactsTab(panel, "artifacts", pendingFeedback.relativePath ?? null)
          }
        />
      ) : null}

      {hasMetricsOrDeliverables ? (
        <ThreadContextCardRow
          icon="Layers"
          label="交付物 & 缓存"
          trailing={[
            hitRate ? `缓存 ${hitRate}` : null,
            deliverablesCount > 0 ? `${deliverablesCount} 项` : null,
          ]
            .filter(Boolean)
            .join(" · ") || `${usage.stepsCount} 步`}
          onClick={() => openArtifactsTab(panel, "artifacts")}
        />
      ) : null}

      {skills.length > 0 ? (
        <ThreadContextCardRow
          icon="Code"
          label="已加载 Skills"
          trailing={`${skills.length} 个`}
          title={skills.map((skill) => skill.name).join(", ")}
          onClick={() => openArtifactsTab(panel, "metrics")}
        />
      ) : null}
    </>
  );
}

function deriveAttentionSignals(snapshot: ThreadTelemetrySnapshot) {
  const { usage, pendingFeedback } = snapshot;
  const retry = usage.activeRetry;
  const contextPct =
    usage.contextUsedTokens !== null &&
    usage.contextWindowTokens !== null &&
    usage.contextWindowTokens > 0
      ? Math.round((usage.contextUsedTokens / usage.contextWindowTokens) * 100)
      : null;
  const highContextPct = contextPct !== null && contextPct >= 80 ? contextPct : null;
  const lowCacheWarn =
    usage.cacheDrops.length > 0 &&
    usage.lastCacheHitRate !== null &&
    usage.lastCacheHitRate < 0.35;
  return { retry, feedback: pendingFeedback, highContextPct, lowCacheWarn };
}

export function useAttentionSegmentVisible({
  threadId,
}: ExperimentalThreadContextSegmentInput): boolean {
  const telemetry = useAntigravityThreadTelemetry(threadId);
  const snapshot = telemetry.data;
  if (!telemetry.isAntigravity || !snapshot) return false;
  const sig = deriveAttentionSignals(snapshot);
  return (
    sig.retry !== null ||
    sig.feedback !== null ||
    sig.highContextPct !== null ||
    sig.lowCacheWarn
  );
}

export function AntigravityAttentionSummary({
  threadId,
  isExpanded,
  onToggle,
  toggleRef,
}: ExperimentalThreadContextSegmentProps) {
  const telemetry = useAntigravityThreadTelemetry(threadId);
  const snapshot = telemetry.data;
  if (!snapshot) return null;

  const { retry, feedback, highContextPct, lowCacheWarn } = deriveAttentionSignals(snapshot);
  const items: string[] = [];
  if (retry) items.push(`API 重试 #${retry.attempt}`);
  if (feedback) items.push(`待确认: ${feedback.name}`);
  if (highContextPct !== null) items.push(`上下文 ${highContextPct}%`);
  else if (lowCacheWarn) items.push("缓存命中骤降");
  if (items.length === 0) return null;

  return (
    <Button
      ref={toggleRef}
      type="button"
      variant="outline"
      size="sm"
      onClick={onToggle}
      aria-expanded={isExpanded}
      className="h-auto min-h-6 min-w-0 max-w-44 gap-1.5 rounded border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-800 shadow-none hover:bg-amber-500/20 hover:text-amber-800 dark:text-amber-300 dark:hover:text-amber-300 sm:max-w-72"
    >
      <Icon name="AlertTriangle" className="h-3 w-3 shrink-0" />
      <span className="truncate">{items.join(" · ")}</span>
    </Button>
  );
}

export function AntigravityAttentionDetails({
  threadId,
  isExpanded,
  onToggle,
  collapseRef,
}: ExperimentalThreadContextSegmentProps) {
  const panel = experimental_useAppPanel();
  const telemetry = useAntigravityThreadTelemetry(threadId);
  const snapshot = telemetry.data;

  if (!isExpanded || !snapshot) return null;

  const { retry, feedback, highContextPct, lowCacheWarn } = deriveAttentionSignals(snapshot);

  return (
    <Alert className="space-y-2 rounded-md border-amber-500/30 bg-amber-500/8 p-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <AlertTitle className="mb-0 text-xs font-medium text-amber-900 dark:text-amber-200">
          Antigravity 当前需要关注的事项
        </AlertTitle>
        <Button
          ref={collapseRef}
          type="button"
          variant="ghost"
          size="sm"
          onClick={onToggle}
          className="h-auto px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground hover:bg-background/60 hover:text-foreground"
        >
          收起
        </Button>
      </div>

      {retry ? (
        <div className="flex items-start justify-between gap-2 rounded border border-amber-500/25 bg-background/80 p-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="font-medium text-foreground">
              第 #{retry.attempt} 次 API 自动重试（Step #{retry.stepIndex}）
            </div>
            <AlertDescription className="break-words text-[11px] text-muted-foreground">
              {retry.error}
            </AlertDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openArtifactsTab(panel, "metrics")}
            className="h-auto shrink-0 bg-card px-2 py-0.5 text-[11px] font-normal shadow-none"
          >
            指标详情
          </Button>
        </div>
      ) : null}

      {feedback ? (
        <div className="flex items-start justify-between gap-2 rounded border border-amber-500/25 bg-background/80 p-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="font-medium text-foreground">待确认交付物：{feedback.name}</div>
            {feedback.summary ? (
              <p className="text-[11px] text-muted-foreground">{feedback.summary}</p>
            ) : null}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openArtifactsTab(panel, "artifacts", feedback.relativePath ?? null)}
            className="h-auto shrink-0 bg-card px-2 py-0.5 text-[11px] font-normal shadow-none"
          >
            打开预览
          </Button>
        </div>
      ) : null}

      {highContextPct !== null || lowCacheWarn ? (
        <div className="flex items-start justify-between gap-2 rounded border border-amber-500/25 bg-background/80 p-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="font-medium text-foreground">
              {highContextPct !== null
                ? `上下文水位已达 ${highContextPct}%（建议 /compact 释放上下文）`
                : "检测到 Prompt Cache 命中骤降"}
            </div>
            <p className="text-[11px] text-muted-foreground">
              可在指标面板查看缓存与压缩台账细节。
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openArtifactsTab(panel, "metrics")}
            className="h-auto shrink-0 bg-card px-2 py-0.5 text-[11px] font-normal shadow-none"
          >
            指标详情
          </Button>
        </div>
      ) : null}
    </Alert>
  );
}

export function useRuntimeSegmentVisible({
  threadId,
}: ExperimentalThreadContextSegmentInput): boolean {
  const telemetry = useAntigravityThreadTelemetry(threadId);
  const snapshot = telemetry.data;
  if (!telemetry.isAntigravity || !snapshot) return false;
  return (
    snapshot.subagents.length > 0 ||
    snapshot.timers.length > 0 ||
    snapshot.childThreads.length > 0
  );
}

export function AntigravityRuntimeSummary({
  threadId,
  isExpanded,
  onToggle,
  toggleRef,
}: ExperimentalThreadContextSegmentProps) {
  const telemetry = useAntigravityThreadTelemetry(threadId);
  const snapshot = telemetry.data;
  if (!snapshot) return null;

  const counts = countActiveBackgroundItems(snapshot);
  const totalCount =
    snapshot.subagents.length + snapshot.timers.length + snapshot.childThreads.length;
  if (totalCount === 0) return null;

  const hasTimeout = snapshot.childThreads.some((child) => child.waitTimeoutCount > 0);
  const parts: string[] = [];
  if (snapshot.subagents.length > 0) parts.push(`${snapshot.subagents.length} 子代理`);
  if (snapshot.timers.length > 0) parts.push(`${snapshot.timers.length} 定时`);
  if (snapshot.childThreads.length > 0) parts.push(`${snapshot.childThreads.length} 子线程`);

  return (
    <Button
      ref={toggleRef}
      type="button"
      variant="outline"
      size="sm"
      onClick={onToggle}
      aria-expanded={isExpanded}
      className={`h-auto min-h-6 min-w-0 max-w-44 gap-1.5 rounded px-2 py-0.5 text-[11px] font-medium shadow-none sm:max-w-72 ${
        hasTimeout
          ? "border-amber-500/35 bg-amber-500/12 text-amber-800 hover:bg-amber-500/20 hover:text-amber-800 dark:text-amber-300 dark:hover:text-amber-300"
          : counts.totalActive > 0
            ? "border-sky-500/30 bg-sky-500/10 text-sky-700 hover:bg-sky-500/20 hover:text-sky-700 dark:text-sky-300 dark:hover:text-sky-300"
            : "border-border bg-muted/60 text-muted-foreground hover:bg-accent hover:text-foreground"
      }`}
    >
      <Icon name="Users" className="h-3 w-3 shrink-0" />
      <span className="truncate">
        {parts.join(" · ")}
        {counts.totalActive > 0 ? ` (${counts.totalActive} 活跃)` : ""}
      </span>
    </Button>
  );
}

export function AntigravityRuntimeDetails({
  threadId,
  isExpanded,
  onToggle,
  collapseRef,
}: ExperimentalThreadContextSegmentProps) {
  const navigate = useBbNavigate();
  const panel = experimental_useAppPanel();
  const telemetry = useAntigravityThreadTelemetry(threadId);
  const snapshot = telemetry.data;
  if (!isExpanded || !snapshot) return null;

  return (
    <Card className="max-h-56 space-y-2 overflow-y-auto rounded-md border-border/70 bg-card/90 p-2.5 text-xs shadow-none">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-medium text-foreground">
          后台子代理、定时器与 BB 子线程
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openArtifactsTab(panel, "coop")}
            className="h-auto min-h-6 whitespace-nowrap bg-background px-2 py-0.5 text-[11px] font-normal shadow-none"
          >
            协同看板
          </Button>
          <Button
            ref={collapseRef}
            type="button"
            variant="ghost"
            size="sm"
            onClick={onToggle}
            className="h-auto min-h-6 whitespace-nowrap px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
          >
            收起
          </Button>
        </div>
      </div>

      {snapshot.subagents.length > 0 ? (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">原生 Subagents</div>
          <div className="flex flex-wrap gap-1.5">
            {snapshot.subagents.map((sub) => {
              const killed = isNativeSubagentKilled(sub);
              const alive = isNativeSubagentActive(sub);
              return (
                <TelemetryToneBadge
                  key={sub.conversationId}
                  text={sub.role ?? sub.typeName ?? sub.conversationId.slice(0, 8)}
                  tone={killed ? "neutral" : alive ? "active" : "good"}
                  title={`状态: ${sub.state}${sub.stepCount !== null ? ` · ${sub.stepCount} 步` : ""}`}
                />
              );
            })}
          </div>
        </div>
      ) : null}

      {snapshot.timers.length > 0 ? (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">定时器 / 计划任务</div>
          <div className="flex flex-wrap gap-1.5">
            {snapshot.timers.map((timer) => (
              <TelemetryToneBadge
                key={timer.id}
                text={`${timer.label} (${timer.status === "completed" ? "已触发" : timer.status === "active" ? "等待" : timer.status})`}
                tone={timer.status === "completed" ? "good" : timer.status === "active" ? "active" : "neutral"}
                title={timer.prompt ?? undefined}
              />
            ))}
          </div>
        </div>
      ) : null}

      {snapshot.childThreads.length > 0 ? (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">BB 子线程</div>
          <div className="space-y-1">
            {snapshot.childThreads.map((child) => (
              <div
                key={child.threadId}
                className="flex items-center justify-between gap-2 rounded border border-border/60 bg-background/70 px-2 py-1"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium text-foreground">
                    {child.title ?? child.threadId}
                  </span>
                  {child.status ? <TelemetryToneBadge text={child.status} tone="neutral" /> : null}
                  {child.waitTimeoutCount > 0 ? (
                    <TelemetryToneBadge text={`超时 ×${child.waitTimeoutCount}`} tone="warn" />
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => navigate.toThread(child.threadId)}
                    className="h-auto bg-card px-1.5 py-0.5 text-[10px] font-normal shadow-none"
                  >
                    打开
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => navigate.toThread(child.threadId, { split: true })}
                    className="h-auto bg-card px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground shadow-none"
                  >
                    分屏
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </Card>
  );
}

const EMPTY_BADGE_MAP: Record<string, ThreadBadgeSummary> = {};

export function useAntigravityRowMetadata({
  threads,
}: ExperimentalThreadRowMetadataDataInput): Record<string, ThreadBadgeSummary> {
  const { values } = useSettings();
  const enabled = values?.showSidebarTelemetryBadges !== false;
  const query = useAntigravityBadgeBatch(threads, enabled);
  if (!enabled) return EMPTY_BADGE_MAP;
  return query.data ?? EMPTY_BADGE_MAP;
}

export function AntigravityThreadRowBadge({
  thread,
  data,
}: ExperimentalThreadRowMetadataProps<Record<string, ThreadBadgeSummary>>) {
  if (thread.providerId !== ANTIGRAVITY_PROVIDER_ID || !data) return null;
  const badge = data[thread.id];
  if (!badge) return null;

  const pills = buildSidebarBadgePills(badge);
  if (pills.length === 0) return null;

  return (
    <span className="inline-flex items-center gap-1 overflow-hidden">
      {pills.map((pill) => (
        <TelemetryToneBadge
          key={pill.text}
          text={pill.text}
          tone={pill.tone}
          title={pill.tooltip}
          className="px-1 py-0 text-[10px]"
        />
      ))}
    </span>
  );
}

export function AntigravityMessageMeta({ message }: ExperimentalMessageMetadataProps) {
  const isTrackable = message.role === "assistant" && message.turnId !== null;
  const telemetry = useAntigravityThreadTelemetry(message.threadId, isTrackable);

  if (!isTrackable || !telemetry.isAntigravity || !telemetry.data || !message.turnId) {
    return null;
  }

  const rawModel = telemetry.data.turnModels[message.turnId];
  if (!rawModel) return null;
  const shortModel = formatShortModelName(rawModel) ?? rawModel;

  return (
    <span
      title={`Antigravity 模型: ${rawModel}`}
      className="inline-flex items-center text-[11px] font-medium leading-none text-muted-foreground/75"
    >
      {shortModel}
    </span>
  );
}

function milestoneDotColor(kind: MilestoneEntry["kind"]): string {
  switch (kind) {
    case "plan":
      return "bg-sky-500";
    case "compaction":
      return "bg-purple-500";
    case "artifact":
      return "bg-emerald-500";
    case "retry":
      return "bg-amber-500";
    case "subagent":
      return "bg-muted-foreground";
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function AntigravityMilestonesRail({
  threadId,
  visible,
}: ExperimentalThreadRailProps) {
  const telemetry = useAntigravityThreadTelemetry(threadId, visible);
  const canReadOutline = visible && telemetry.isAntigravity;
  const userOutline = experimental_useConversationOutline(threadId, "user", {
    enabled: canReadOutline,
  });
  const assistantOutline = experimental_useConversationOutline(threadId, "assistant", {
    enabled: canReadOutline,
  });
  const viewport = experimental_useTimelineViewport();
  const navigate = useBbNavigate();

  const aligned = useMemo(
    () =>
      alignMilestonesToOutline(
        telemetry.data?.milestones ?? [],
        userOutline.items,
        assistantOutline.items,
      ),
    [telemetry.data?.milestones, userOutline.items, assistantOutline.items],
  );

  const visibleSeqs = useMemo(() => {
    const seqs = new Set<number>();
    if (!viewport || viewport.visibleMessageIds.length === 0) return seqs;
    const idSet = new Set(viewport.visibleMessageIds);
    for (const item of userOutline.items) {
      if (idSet.has(item.id)) seqs.add(item.messageSeq);
    }
    for (const item of assistantOutline.items) {
      if (idSet.has(item.id)) seqs.add(item.messageSeq);
    }
    return seqs;
  }, [viewport, userOutline.items, assistantOutline.items]);

  if (!visible || !telemetry.isAntigravity || aligned.length === 0) {
    return null;
  }

  const recentMilestones = aligned.slice(-14);

  return (
    <TooltipProvider delayDuration={350}>
      <div className="w-28 max-w-28 space-y-1 overflow-hidden pt-1 text-[10px]">
        <Separator className="mb-1.5 bg-border/60" />
        <div className="flex items-center justify-between px-1 text-[10px] font-medium text-muted-foreground">
          <span>关键里程碑</span>
          <span className="tabular-nums">{aligned.length}</span>
        </div>
        <div className="max-h-56 space-y-0.5 overflow-y-auto pr-0.5">
          {recentMilestones.map(({ milestone, messageSeq }) => {
            const inView = visibleSeqs.has(messageSeq);
            const labelText =
              milestone.detail && milestone.kind === "plan"
                ? `${milestone.title} · ${milestone.detail}`
                : milestone.title;
            return (
              <Tooltip key={milestone.id}>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate.toThread(threadId, { messageSeq })}
                    className={`flex h-auto w-full justify-start gap-1.5 rounded px-1.5 py-1 text-left text-[10px] transition-colors ${
                      inView
                        ? "bg-accent font-medium text-foreground hover:bg-accent"
                        : "font-normal text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${milestoneDotColor(milestone.kind)}`}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate">{labelText}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="left">
                  {milestone.detail ? `${milestone.title} — ${milestone.detail}` : milestone.title}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </div>
    </TooltipProvider>
  );
}
