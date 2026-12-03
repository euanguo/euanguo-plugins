import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@bb-ui/table";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import { useConciergeUsage } from "../../hooks/use-concierge-data.ts";
import { resolveAgentAvatarConfig } from "../../lib/domain/avatar.ts";
import { ConciergeAvatar } from "../ui/concierge-avatar.tsx";
import { ConciergeProviderIcon } from "../ui/concierge-model-selector.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";

function RingGauge({
  percent,
  label,
  sublabel,
  tone = "primary",
}: {
  percent: number;
  label: string;
  sublabel?: string;
  tone?: "primary" | "amber" | "emerald";
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 28;
  const c = 2 * Math.PI * r;
  const offset = c - (clamped / 100) * c;
  const strokeClass =
    tone === "amber"
      ? "stroke-amber-500"
      : tone === "emerald"
        ? "stroke-emerald-500"
        : "stroke-primary";

  return (
    <div className="flex items-center gap-3">
      <div className="relative flex size-16 shrink-0 items-center justify-center">
        <svg viewBox="0 0 72 72" className="size-16 -rotate-90" aria-label={label}>
          <circle
            cx="36"
            cy="36"
            r={r}
            fill="none"
            strokeWidth="6"
            className="stroke-muted"
          />
          <circle
            cx="36"
            cy="36"
            r={r}
            fill="none"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={offset}
            className={strokeClass}
          />
        </svg>
        <span className="absolute text-xs font-semibold tabular-nums">
          {clamped}%
        </span>
      </div>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold">{label}</p>
        {sublabel ? (
          <p className="truncate text-xs text-muted-foreground">{sublabel}</p>
        ) : null}
      </div>
    </div>
  );
}

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function UsageView() {
  const { locale, t } = useConciergeLocale();
  const [days, setDays] = useState<7 | 30>(7);
  const { data, loading } = useConciergeUsage(days);

  const series = data?.dailySeries ?? [];
  const maxActivity = Math.max(
    1,
    ...series.map((d) => (d.tokens > 0 ? d.tokens : d.turns * 1000)),
  );

  if (loading && !data) {
    return (
      <ScrollArea className="h-full">
        <div className="mx-auto max-w-4xl space-y-5 px-3.5 py-4 sm:space-y-6 sm:px-6 sm:py-8">
          <Skeleton className="h-9 w-64" />
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-24 w-full rounded-xl" />
          </div>
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      </ScrollArea>
    );
  }

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-4xl space-y-5 px-3.5 py-4 sm:space-y-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
              {t("usageTitle")}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              {locale === "zh"
                ? "统计全部 Concierge 会话、Worker 与协同频道消耗，联动 BB 宿主配额。"
                : "Aggregated token usage across front-desk chats, workers, routines, and #channels."}
            </p>
          </div>

          <ToggleGroup
            type="single"
            value={String(days)}
            onValueChange={(v) => {
              if (v === "7" || v === "30") setDays(Number(v) as 7 | 30);
            }}
            className="rounded-lg border border-border bg-muted/20 p-0.5"
          >
            <ToggleGroupItem value="7" className="h-8 px-3 text-xs">
              7d
            </ToggleGroupItem>
            <ToggleGroupItem value="30" className="h-8 px-3 text-xs">
              30d
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Card>
            <CardContent className="p-4">
              <RingGauge
                percent={data?.autonomyBudget.percent ?? 0}
                tone={
                  (data?.autonomyBudget.percent ?? 0) >= 85 ? "amber" : "emerald"
                }
                label={t("usageDailyBudget")}
                sublabel={`${data?.autonomyBudget.usedToday ?? 0} / ${data?.autonomyBudget.dailyLimit ?? 40} ${locale === "zh" ? "次自主运行" : "runs"}`}
              />
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  {t("usageTotalTokens")} ({days}d)
                </span>
                <Icon name="BarChart3" className="size-4 text-sky-500" />
              </div>
              <p className="mt-2 text-2xl font-semibold tabular-nums">
                {formatTokenCount(data?.totals.tokens ?? 0)}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                {data?.totals.turns ?? 0} {t("usageTotalTurns")}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  {t("usageLiveLimits")}
                </span>
                <Icon name="Activity" className="size-4 text-emerald-500" />
              </div>
              {data && data.providerLimits.length > 0 ? (
                <div className="mt-2 space-y-1.5">
                  {data.providerLimits.slice(0, 3).map((pl) => {
                    const topWin = pl.windows[0];
                    return (
                      <div
                        key={pl.providerId}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ConciergeProviderIcon
                            providerId={pl.providerId}
                            className="size-3.5 shrink-0"
                          />
                          <span className="truncate font-medium">
                            {pl.providerId}
                          </span>
                        </span>
                        {topWin ? (
                          <Pill variant="outline" size="sm">
                            {Math.round(topWin.usedPercent)}%
                          </Pill>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  {locale === "zh"
                    ? "当前 Provider 未报告配额窗口"
                    : "No live quota windows reported"}
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              {locale === "zh" ? `近 ${days} 天活跃分布` : `Last ${days} Days Activity`}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-1">
            {series.every((d) => d.turns === 0 && d.tokens === 0) ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                {t("usageNoEvents")}
              </p>
            ) : (
              <div className="flex h-28 items-end gap-1 pt-2">
                {series.map((d) => {
                  const val = d.tokens > 0 ? d.tokens : d.turns * 1000;
                  const pct = Math.max(
                    d.turns > 0 ? 12 : 4,
                    Math.round((val / maxActivity) * 100),
                  );
                  return (
                    <div
                      key={d.day}
                      title={`${d.day}: ${d.tokens} tokens · ${d.turns} turns`}
                      className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1"
                    >
                      <span className="h-3 truncate text-[9px] font-medium text-muted-foreground tabular-nums">
                        {d.turns > 0
                          ? d.tokens > 0
                            ? formatTokenCount(d.tokens)
                            : `${d.turns}t`
                          : ""}
                      </span>
                      <div className="flex h-16 w-full items-end">
                        <div
                          style={{ height: `${pct}%` }}
                          className={`w-full rounded-t ${
                            d.turns > 0 ? "bg-primary/75" : "bg-muted"
                          }`}
                        />
                      </div>
                      <span className="truncate text-[9px] text-muted-foreground tabular-nums">
                        {d.day.slice(5)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium">
                {t("usageByAssistant")}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-2 pt-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">
                      {locale === "zh" ? "助理" : "Assistant"}
                    </TableHead>
                    <TableHead className="text-right text-xs">
                      Tokens
                    </TableHead>
                    <TableHead className="text-right text-xs">
                      {locale === "zh" ? "轮次" : "Turns"}
                    </TableHead>
                    <TableHead className="text-right text-xs">
                      {locale === "zh" ? "今日额度" : "Budget"}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.byAgent ?? []).map((row) => (
                    <TableRow key={row.agentId}>
                      <TableCell className="py-2">
                        <div className="flex items-center gap-2">
                          <ConciergeAvatar
                            config={resolveAgentAvatarConfig({
                              id: row.agentId,
                              name: row.agentName,
                              avatarConfig: row.avatarConfig,
                              avatarColor: row.avatarColor,
                            })}
                            size="xs"
                            live={false}
                            fallbackEmoji={row.avatarEmoji}
                          />
                          <span className="truncate text-xs font-medium">
                            {row.agentName}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="py-2 text-right text-xs tabular-nums">
                        {formatTokenCount(row.tokens)}
                      </TableCell>
                      <TableCell className="py-2 text-right text-xs tabular-nums">
                        {row.turns}
                      </TableCell>
                      <TableCell className="py-2 text-right text-xs tabular-nums text-muted-foreground">
                        {row.runsToday}/{row.dailyBudget}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium">
                {t("usageByModel")}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-2 pt-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Provider / Model</TableHead>
                    <TableHead className="text-right text-xs">
                      Tokens
                    </TableHead>
                    <TableHead className="text-right text-xs">
                      {locale === "zh" ? "轮次" : "Turns"}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.byProviderModel ?? []).length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={3}
                        className="py-4 text-center text-xs text-muted-foreground"
                      >
                        {t("usageNoEvents")}
                      </TableCell>
                    </TableRow>
                  ) : (
                    (data?.byProviderModel ?? []).map((pm) => (
                      <TableRow key={`${pm.providerId}::${pm.model}`}>
                        <TableCell className="py-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <ConciergeProviderIcon
                              providerId={pm.providerId}
                              className="size-3.5 shrink-0"
                            />
                            <span className="truncate text-xs font-medium">
                              {pm.providerId} · {pm.model}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="py-2 text-right text-xs tabular-nums">
                          {formatTokenCount(pm.tokens)}
                        </TableCell>
                        <TableCell className="py-2 text-right text-xs tabular-nums">
                          {pm.turns}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      </div>
    </ScrollArea>
  );
}
