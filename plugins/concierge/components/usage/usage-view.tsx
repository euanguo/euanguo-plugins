import { useEffect, useRef, useState } from "react";
import {
  experimental_Icon as BbIcon,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import { Switch } from "@bb-ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@bb-ui/table";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import {
  useAsyncAction,
  useConciergeUsage,
  useConciergeWorkspace,
  useEffectiveHosts,
  useProvidersCatalog,
} from "../../hooks/index.ts";
import { resolveAgentAvatarConfig } from "../../lib/domain/avatar.ts";
import { isHostOnline } from "../../lib/domain/machines.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { ConciergeAvatar } from "../ui/concierge-avatar.tsx";
import {
  ConciergeProviderIcon,
  formatConciseModelName,
} from "../ui/concierge-model-selector.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";

function MiniRingGauge({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 14;
  const c = 2 * Math.PI * r;
  const offset = c - (clamped / 100) * c;
  const strokeClass = clamped >= 85 ? "stroke-amber-500" : "stroke-primary";
  return (
    <div className="relative flex size-9 shrink-0 items-center justify-center">
      <svg viewBox="0 0 36 36" className="size-9 -rotate-90" aria-hidden="true">
        <circle
          cx="18"
          cy="18"
          r={r}
          fill="none"
          strokeWidth="3.5"
          className="stroke-muted"
        />
        <circle
          cx="18"
          cy="18"
          r={r}
          fill="none"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          className={strokeClass}
        />
      </svg>
      <span className="absolute text-[9px] font-semibold tabular-nums">
        {Math.round(clamped)}%
      </span>
    </div>
  );
}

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

function formatMinuteOfDay(minute: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.round(minute)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function UsageView() {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const [days, setDays] = useState<7 | 30>(7);
  const { data, loading } = useConciergeUsage(days);
  const { data: workspace, refresh: refreshWorkspace } = useConciergeWorkspace();
  const hosts = useEffectiveHosts(workspace?.hosts);
  const { providers } = useProvidersCatalog(null);
  const pauseAction = useAsyncAction();
  const chartScrollRef = useRef<HTMLDivElement | null>(null);

  const series = data?.dailySeries ?? [];
  const seriesLength = series.length;

  useEffect(() => {
    const el = chartScrollRef.current;
    if (!el || days !== 30 || seriesLength <= 12) return;
    el.scrollLeft = el.scrollWidth;
  }, [days, seriesLength]);
  const maxActivity = Math.max(
    1,
    ...series.map((d) => (d.tokens > 0 ? d.tokens : d.turns * 1000)),
  );
  const byAgentRows = data?.byAgent ?? [];
  const agentTokenSum = byAgentRows.reduce((acc, row) => acc + row.tokens, 0);
  const agentTurnSum = byAgentRows.reduce((acc, row) => acc + row.turns, 0);
  const unattributedTokens = Math.max(
    0,
    (data?.totals.tokens ?? 0) - agentTokenSum,
  );
  const unattributedTurns = Math.max(
    0,
    (data?.totals.turns ?? 0) - agentTurnSum,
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
      <div className="concierge-control-surface mx-auto max-w-4xl space-y-5 px-3.5 py-4 sm:space-y-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
              {t("consoleTitle")}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              {locale === "zh"
                ? "统一查看紧急暂停、已接入机器在线状态、配额环与模型消耗。"
                : "Safety pause controls, enrolled machine health, live quotas, and token analytics."}
            </p>
          </div>

          <ToggleGroup
            type="single"
            value={String(days)}
            onValueChange={(v) => {
              if (v === "7" || v === "30") setDays(Number(v) as 7 | 30);
            }}
            className="concierge-segmented rounded-lg border border-border bg-muted/20 p-0.5"
          >
            <ToggleGroupItem value="7" className="h-8 px-3 text-xs">
              7d
            </ToggleGroupItem>
            <ToggleGroupItem value="30" className="h-8 px-3 text-xs">
              30d
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Card
            className={
              workspace?.settings.globalPaused ? "border-destructive/55" : ""
            }
          >
            <CardContent className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <Icon
                      name="concierge-shield-alert"
                      className={`size-4 shrink-0 ${
                        workspace?.settings.globalPaused
                          ? "text-destructive"
                          : "text-amber-500"
                      }`}
                    />
                    <span className="text-sm font-semibold">
                      {t("pauseAll")}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {workspace?.settings.globalPaused
                      ? t("emergencyPauseOn")
                      : t("emergencyPauseOff")}
                  </p>
                </div>
                <Switch
                  checked={workspace?.settings.globalPaused ?? false}
                  disabled={pauseAction.busy || !workspace}
                  aria-label={t("pauseAll")}
                  onCheckedChange={(paused) =>
                    void pauseAction.run(
                      () => rpc.call("setEmergencyPause", { paused }),
                      {
                        fallbackMessage: "Failed to update pause state",
                        onSuccess: refreshWorkspace,
                      },
                    )
                  }
                />
              </div>
              {workspace ? (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5 text-[11px] text-muted-foreground">
                  <Pill variant="outline" size="sm">
                    {t("quietHoursLabel")}:{" "}
                    {workspace.settings.respectQuietHours
                      ? `${formatMinuteOfDay(workspace.settings.quietStartMinute)}–${formatMinuteOfDay(workspace.settings.quietEndMinute)}`
                      : locale === "zh"
                        ? "未启用"
                        : "Off"}
                  </Pill>
                  <Pill variant="outline" size="sm">
                    {t("dailyBudgetLabel")}:{" "}
                    {data?.autonomyBudget.usedToday ?? 0}/
                    {workspace.settings.dailyAutonomyBudget}
                  </Pill>
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-2.5 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon name="concierge-server" className="size-4 text-primary" />
                  <span className="text-sm font-semibold">
                    {t("machineLabel")}
                  </span>
                </div>
                <Badge variant="outline" className="text-[11px]">
                  {hosts.filter(isHostOnline).length}/{hosts.length}{" "}
                  {locale === "zh" ? "在线" : "online"}
                </Badge>
              </div>
              {hosts.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {locale === "zh"
                    ? "当前仅使用本机默认环境"
                    : "Using local host default environment"}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {hosts.map((host) => {
                    const online = isHostOnline(host);
                    const pinnedAgents = (workspace?.agents ?? []).filter(
                      (a) => !a.archived && a.hostId === host.id,
                    ).length;
                    const isDefault =
                      workspace?.settings.defaultHostId === host.id;
                    return (
                      <div
                        key={host.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`size-2 shrink-0 rounded-full ${
                              online ? "bg-emerald-500" : "bg-amber-500"
                            }`}
                          />
                          {host.icon ? (
                            <BbIcon
                              name={host.icon}
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                          ) : null}
                          <span className="truncate font-medium">
                            {host.name}
                          </span>
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            {online
                              ? host.routeLabel
                              : locale === "zh"
                                ? "离线"
                                : "offline"}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {isDefault ? (
                            <Pill variant="secondary" size="sm">
                              {locale === "zh" ? "默认" : "Default"}
                            </Pill>
                          ) : null}
                          {pinnedAgents > 0 ? (
                            <Pill variant="outline" size="sm">
                              {pinnedAgents}{" "}
                              {locale === "zh" ? "助理" : "bot"}
                            </Pill>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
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
                <Icon name="concierge-bar-chart-3" className="size-4 text-sky-500" />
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
                <Icon name="concierge-activity" className="size-4 text-emerald-500" />
              </div>
              {data && data.providerLimits.length > 0 ? (
                <div className="mt-2.5 space-y-2">
                  {data.providerLimits.slice(0, 3).map((pl) => {
                    const topWin = pl.windows[0];
                    return (
                      <div
                        key={pl.providerId}
                        className="flex items-center justify-between gap-2.5 text-xs"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <ConciergeProviderIcon
                            providerId={pl.providerId}
                            className="size-3.5 shrink-0"
                          />
                          <span className="truncate font-medium">
                            {pl.providerId}
                          </span>
                          {topWin ? (
                            <span className="text-[11px] text-muted-foreground">
                              {topWin.label}
                            </span>
                          ) : null}
                        </span>
                        {topWin ? (
                          <MiniRingGauge percent={topWin.usedPercent} />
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
          <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
            <CardTitle className="text-sm font-medium">
              {locale === "zh" ? `近 ${days} 天活跃分布` : `Last ${days} Days Activity`}
            </CardTitle>
            {series.length > 12 ? (
              <span className="text-[11px] text-muted-foreground sm:hidden">
                {locale === "zh" ? "可左右滑动" : "Swipe"}
              </span>
            ) : null}
          </CardHeader>
          <CardContent className="p-4 pt-1">
            {series.every((d) => d.turns === 0 && d.tokens === 0) ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                {t("usageNoEvents")}
              </p>
            ) : (
              <div
                ref={chartScrollRef}
                className="concierge-no-scrollbar overflow-x-auto"
              >
                <div
                  className={`flex h-28 items-end gap-1 px-4 pt-2 ${
                    series.length > 12 ? "min-w-[560px]" : ""
                  }`}
                >
                  {series.map((d, idx) => {
                    const val = d.tokens > 0 ? d.tokens : d.turns * 1000;
                    const pct = Math.max(
                      d.turns > 0 ? 12 : 4,
                      Math.round((val / maxActivity) * 100),
                    );
                    const showDateLabel =
                      series.length <= 10 ||
                      idx === 0 ||
                      idx === series.length - 1 ||
                      idx % 5 === 0;
                    const edgeAlign =
                      idx === 0
                        ? "self-start"
                        : idx === series.length - 1
                          ? "self-end"
                          : "";
                    return (
                      <div
                        key={d.day}
                        title={`${d.day}: ${d.tokens} tokens · ${d.turns} turns`}
                        className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1"
                      >
                        <span
                          className={`h-3 whitespace-nowrap text-[9px] font-medium text-muted-foreground tabular-nums ${edgeAlign}`}
                        >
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
                        <span
                          className={`h-3 whitespace-nowrap text-[9px] text-muted-foreground tabular-nums ${edgeAlign}`}
                        >
                          {showDateLabel ? d.day.slice(5) : ""}
                        </span>
                      </div>
                    );
                  })}
                </div>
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
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="whitespace-nowrap text-xs">
                        {locale === "zh" ? "助理" : "Assistant"}
                      </TableHead>
                      <TableHead className="whitespace-nowrap text-right text-xs">
                        Tokens
                      </TableHead>
                      <TableHead className="whitespace-nowrap text-right text-xs">
                        {locale === "zh" ? "轮次" : "Turns"}
                      </TableHead>
                      <TableHead className="whitespace-nowrap text-right text-xs">
                        {locale === "zh" ? "今日额度" : "Budget"}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {byAgentRows.map((row) => (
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
                            <span className="max-w-[120px] truncate text-xs font-medium sm:max-w-[160px]">
                              {row.agentName}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap py-2 text-right text-xs tabular-nums">
                          {formatTokenCount(row.tokens)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap py-2 text-right text-xs tabular-nums">
                          {row.turns}
                        </TableCell>
                        <TableCell className="whitespace-nowrap py-2 text-right text-xs tabular-nums text-muted-foreground">
                          {row.runsToday}/{row.dailyBudget}
                        </TableCell>
                      </TableRow>
                    ))}
                    {unattributedTokens > 0 || unattributedTurns > 0 ? (
                      <TableRow>
                        <TableCell className="py-2 text-xs text-muted-foreground">
                          {locale === "zh"
                            ? "系统 / 归档与其他线程"
                            : "System / Other threads"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap py-2 text-right text-xs tabular-nums text-muted-foreground">
                          {formatTokenCount(unattributedTokens)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap py-2 text-right text-xs tabular-nums text-muted-foreground">
                          {unattributedTurns}
                        </TableCell>
                        <TableCell className="py-2 text-right text-xs text-muted-foreground">
                          —
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium">
                {t("usageByModel")}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-2 pt-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="whitespace-nowrap text-xs">
                        Provider / Model
                      </TableHead>
                      <TableHead className="whitespace-nowrap text-right text-xs">
                        Tokens
                      </TableHead>
                      <TableHead className="whitespace-nowrap text-right text-xs">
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
                              <span className="max-w-[160px] truncate text-xs font-medium sm:max-w-[240px]">
                                {formatConciseModelName(
                                  providers,
                                  pm.providerId,
                                  pm.model,
                                  pm.model,
                                )}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell className="whitespace-nowrap py-2 text-right text-xs tabular-nums">
                            {formatTokenCount(pm.tokens)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap py-2 text-right text-xs tabular-nums">
                            {pm.turns}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </ScrollArea>
  );
}
