import { useState } from "react";
import {
  Markdown,
  experimental_CollapsibleStackCard as CollapsibleStackCard,
  experimental_useAppPanel,
  useComposer,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import { Separator } from "@bb-ui/separator";
import { formatPlanCardHeader, hasPlanCardContent } from "../lib/telemetry-format.ts";
import { openArtifactsTab, useAntigravityThreadTelemetry } from "./ui-telemetry-hooks.ts";
import { PlanStepStatusIcon } from "./ui-telemetry-primitives.tsx";

export function AntigravityPlanBanner() {
  const { scope, isRunning } = useComposer();
  const { values } = useSettings();
  const panel = experimental_useAppPanel();
  const [dismissedByThread, setDismissedByThread] = useState<Record<string, string>>({});
  const [showInlinePlan, setShowInlinePlan] = useState(false);

  const threadId = scope.kind === "thread" ? scope.threadId : null;
  const featureEnabled = values?.showPlanProgressCard !== false;
  const enabled = threadId !== null && featureEnabled;

  const telemetry = useAntigravityThreadTelemetry(threadId, enabled);

  if (!enabled || !threadId || !telemetry.isAntigravity || !telemetry.data) {
    return null;
  }

  const snapshot = telemetry.data;
  const { plan } = snapshot;
  if (!hasPlanCardContent(plan)) {
    return null;
  }

  const effectiveRevision =
    plan.revisionKey ??
    (plan.planUpdatedAt !== null
      ? `plan:${plan.planUpdatedAt}`
      : plan.modeReason
        ? `mode:${plan.modeReason}`
        : null);

  if (effectiveRevision && dismissedByThread[threadId] === effectiveRevision) {
    return null;
  }

  const header = formatPlanCardHeader(plan, telemetry.isActive || isRunning);
  const iconName = header.completedAll
    ? "Check"
    : plan.failedCount > 0
      ? "AlertTriangle"
      : "ListTodo";

  const donePct = plan.total > 0 ? (plan.doneCount / plan.total) * 100 : 0;
  const activePct = plan.total > 0 ? (plan.inProgressCount / plan.total) * 100 : 0;
  const skippedPct = plan.total > 0 ? (plan.skippedCount / plan.total) * 100 : 0;
  const failedPct = plan.total > 0 ? (plan.failedCount / plan.total) * 100 : 0;

  const hasSecondaryChips =
    plan.skippedCount > 0 ||
    plan.failedCount > 0 ||
    snapshot.usage.activeRetry !== null ||
    snapshot.pendingFeedback !== null;

  return (
    <CollapsibleStackCard
      label="执行计划"
      title={header.title}
      icon={iconName}
      isActive={header.isActive}
      dismiss={
        effectiveRevision
          ? {
              label: "收起当前计划卡片",
              failureMessage: "未能收起计划卡片",
              onDismiss: async () => {
                setDismissedByThread((prev) => ({
                  ...prev,
                  [threadId]: effectiveRevision,
                }));
              },
            }
          : undefined
      }
    >
      <div className="space-y-2.5 px-1.5 pt-2.5 pb-1.5 text-xs">
        {plan.total > 0 ? (
          <>
            <div className="px-1.5">
              <div
                className="flex h-1 w-full overflow-hidden rounded-full bg-muted/70"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={plan.total}
                aria-valuenow={plan.doneCount + plan.skippedCount}
                aria-label="计划步骤进度"
              >
                {donePct > 0 ? (
                  <div
                    className="bg-emerald-500 transition-[width] duration-300"
                    style={{ width: `${donePct}%` }}
                  />
                ) : null}
                {activePct > 0 ? (
                  <div
                    className="animate-pulse bg-sky-500 transition-[width] duration-300 dark:bg-sky-400"
                    style={{ width: `${activePct}%` }}
                  />
                ) : null}
                {skippedPct > 0 ? (
                  <div
                    className="bg-muted-foreground/40 transition-[width] duration-300"
                    style={{ width: `${skippedPct}%` }}
                  />
                ) : null}
                {failedPct > 0 ? (
                  <div
                    className="bg-destructive transition-[width] duration-300"
                    style={{ width: `${failedPct}%` }}
                  />
                ) : null}
              </div>
            </div>

            {hasSecondaryChips ? (
              <div className="flex flex-wrap items-center justify-between gap-1.5 px-1.5 text-[11px] text-muted-foreground">
                <div className="flex flex-wrap items-center gap-2">
                  {plan.skippedCount > 0 ? <span>含 {plan.skippedCount} 跳过</span> : null}
                  {plan.failedCount > 0 ? (
                    <span className="font-medium text-destructive">{plan.failedCount} 项失败</span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {snapshot.usage.activeRetry ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openArtifactsTab(panel, "metrics")}
                      className="h-auto min-h-6 gap-1 whitespace-nowrap rounded-md border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-800 shadow-none hover:bg-amber-500/20 hover:text-amber-800 dark:text-amber-300 dark:hover:text-amber-300"
                    >
                      <Icon name="AlertTriangle" className="h-3 w-3 shrink-0" />
                      <span>重试 #{snapshot.usage.activeRetry.attempt}</span>
                    </Button>
                  ) : null}
                  {snapshot.pendingFeedback ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        openArtifactsTab(
                          panel,
                          "artifacts",
                          snapshot.pendingFeedback?.relativePath ?? null,
                        )
                      }
                      className="h-auto min-h-6 max-w-44 gap-1 whitespace-nowrap rounded-md border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-800 shadow-none hover:bg-amber-500/20 hover:text-amber-800 dark:text-amber-300 dark:hover:text-amber-300"
                    >
                      <Icon name="FileText" className="h-3 w-3 shrink-0" />
                      <span className="truncate">待确认: {snapshot.pendingFeedback.name}</span>
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <ol className="max-h-60 space-y-0.5 overflow-x-hidden overflow-y-auto">
              {plan.steps.map((step, index) => {
                const isCurrent = step.status === "in_progress";
                const rowTone = isCurrent
                  ? "bg-sky-500/12 ring-1 ring-inset ring-sky-500/25"
                  : step.status === "failed"
                    ? "bg-destructive/10 ring-1 ring-inset ring-destructive/25"
                    : "hover:bg-accent/40";
                const textTone =
                  step.status === "skipped"
                    ? "text-muted-foreground/60 line-through"
                    : step.status === "failed"
                      ? "font-medium text-destructive"
                      : isCurrent
                        ? "font-medium text-foreground"
                        : step.status === "done"
                          ? "text-foreground/75"
                          : "text-muted-foreground";
                return (
                  <li
                    key={`${index}:${step.title}`}
                    aria-current={isCurrent ? "step" : undefined}
                    className={`flex items-start gap-1.5 rounded-md px-1.5 py-1.5 transition-colors ${rowTone}`}
                  >
                    <PlanStepStatusIcon status={step.status} />
                    <span className="inline-flex h-4 min-w-3.5 shrink-0 items-center justify-end tabular-nums text-[11px] leading-4 text-muted-foreground/65">
                      {index + 1}.
                    </span>
                    <span className={`min-w-0 flex-1 break-words leading-4 ${textTone}`}>
                      {step.title}
                    </span>
                  </li>
                );
              })}
            </ol>
          </>
        ) : null}

        {plan.modeReason && plan.total === 0 ? (
          <div className="mx-1.5 rounded-md bg-muted/40 px-2.5 py-2 text-muted-foreground">
            <span className="leading-relaxed">
              <strong className="font-medium text-foreground">规划说明：</strong>
              {plan.modeReason}
            </span>
          </div>
        ) : null}

        {plan.planMarkdown ? (
          <Collapsible
            open={showInlinePlan}
            onOpenChange={setShowInlinePlan}
            className="mx-1.5 space-y-2 pt-0.5"
          >
            <Separator className="bg-border/50" />
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                方案：{plan.planSummary ?? "已生成实现方案"}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <CollapsibleTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-auto min-h-6 whitespace-nowrap px-2 py-0.5 text-[11px] font-medium text-foreground"
                  >
                    {showInlinePlan ? "收起正文" : "快速预览"}
                  </Button>
                </CollapsibleTrigger>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => openArtifactsTab(panel, "artifacts", "__plan__")}
                  className="h-auto min-h-6 whitespace-nowrap px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                >
                  侧栏打开
                </Button>
              </div>
            </div>
            <CollapsibleContent className="max-h-52 overflow-y-auto rounded-md border border-border/60 bg-background/70 p-2.5">
              <Markdown content={plan.planMarkdown} className="text-xs leading-relaxed" />
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </div>
    </CollapsibleStackCard>
  );
}
