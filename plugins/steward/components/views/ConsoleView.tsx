import { useEffect, useId, useMemo, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bb-ui/card";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@bb-ui/tabs";
import {
  invalidateStewardScopes,
  optimisticPatchSettings,
  useBbHosts,
  useConsoleOverview,
  useStewardRpcClient,
  useStewardSettings,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import type {
  ConsoleProviderUsage,
  StewardLocale,
  StewardSettings,
} from "../../lib/domain/types.ts";
import { formatRelativeTime } from "../../lib/ui/format.ts";
import {
  setStewardLocalePreference,
  useStewardI18n,
} from "../../lib/i18n/index.ts";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardAvatar } from "../ui/StewardAvatar.tsx";
import { RingGauge } from "./RingGauge.tsx";

const QUIET_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function quotaStatusKey(
  status: ConsoleProviderUsage["status"],
): "console.quotaStatus.not_installed" | "console.quotaStatus.unauthenticated" | "console.quotaStatus.expired" | "console.quotaStatus.error" | null {
  if (status === "ok") return null;
  if (status === "not_installed") return "console.quotaStatus.not_installed";
  if (status === "unauthenticated") return "console.quotaStatus.unauthenticated";
  if (status === "expired") return "console.quotaStatus.expired";
  return "console.quotaStatus.error";
}

export function ConsoleView() {
  const { t, locale } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const [rangeDays, setRangeDays] = useState<7 | 30>(7);
  const {
    overview,
    loading: overviewLoading,
    error: overviewError,
    refresh: refreshOverview,
  } = useConsoleOverview(rangeDays, { pauseWhenHidden: true });
  const {
    settings,
    loading: settingsLoading,
    error: settingsError,
    refresh: refreshSettings,
  } = useStewardSettings();
  const { stewards } = useStewardsList();
  const { hosts: sdkHosts } = useBbHosts();
  const hostSelectId = useId();

  const effectiveSettings: StewardSettings | null =
    settings ?? overview?.settings ?? null;

  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietStart, setQuietStart] = useState("22:00");
  const [quietEnd, setQuietEnd] = useState("08:00");
  const [quietDirty, setQuietDirty] = useState(false);
  const [quietError, setQuietError] = useState<string | null>(null);
  const [quietSaved, setQuietSaved] = useState(false);
  const [savingQuiet, setSavingQuiet] = useState(false);
  const [savingSetting, setSavingSetting] = useState<string | null>(null);

  useEffect(() => {
    if (!effectiveSettings || quietDirty) return;
    const hasQuiet = Boolean(
      effectiveSettings.quietHoursStart && effectiveSettings.quietHoursEnd,
    );
    setQuietEnabled(hasQuiet);
    setQuietStart(effectiveSettings.quietHoursStart ?? "22:00");
    setQuietEnd(effectiveSettings.quietHoursEnd ?? "08:00");
    setQuietError(null);
  }, [effectiveSettings, quietDirty]);

  const patchSettings = async (
    patch: {
      readonly locale?: StewardLocale;
      readonly globalPaused?: boolean;
      readonly quietHoursStart?: string | null;
      readonly quietHoursEnd?: string | null;
      readonly defaultHostId?: string | null;
    },
    actionKey: string,
    optimistic: Partial<StewardSettings>,
  ): Promise<boolean> => {
    if (savingSetting) return false;
    setSavingSetting(actionKey);
    optimisticPatchSettings(optimistic);
    try {
      const result = await rpc.call("updateSettings", patch);
      optimisticPatchSettings(result.settings);
      setStewardLocalePreference(result.settings.locale);
      invalidateStewardScopes(undefined, ["settings", "console"]);
      return true;
    } catch (err) {
      invalidateStewardScopes(undefined, ["settings", "console"]);
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("console.saveFailed"),
      });
      return false;
    } finally {
      setSavingSetting(null);
    }
  };

  const handleTogglePause = async () => {
    if (!effectiveSettings) return;
    const next = !effectiveSettings.globalPaused;
    await patchSettings(
      { globalPaused: next },
      "globalPaused",
      { globalPaused: next },
    );
  };

  const handleLocaleChange = async (next: StewardLocale) => {
    if (!effectiveSettings || next === effectiveSettings.locale) return;
    const previous = effectiveSettings.locale;
    setStewardLocalePreference(next);
    const ok = await patchSettings(
      { locale: next },
      "locale",
      { locale: next },
    );
    if (!ok) {
      setStewardLocalePreference(previous);
      optimisticPatchSettings({ locale: previous });
    }
  };

  const handleDefaultHostChange = async (value: string) => {
    if (!effectiveSettings) return;
    const nextHostId = value === "__auto__" ? null : value;
    await patchSettings(
      { defaultHostId: nextHostId },
      "defaultHostId",
      { defaultHostId: nextHostId },
    );
  };

  const saveQuietHours = async (
    nextEnabled: boolean,
    startValue: string,
    endValue: string,
  ) => {
    if (savingQuiet) return;
    setQuietError(null);
    setQuietSaved(false);
    if (!nextEnabled) {
      setSavingQuiet(true);
      const ok = await patchSettings(
        { quietHoursStart: null, quietHoursEnd: null },
        "quietHours",
        { quietHoursStart: null, quietHoursEnd: null },
      );
      setSavingQuiet(false);
      if (ok) {
        setQuietEnabled(false);
        setQuietDirty(false);
      }
      return;
    }
    const start = startValue.trim();
    const end = endValue.trim();
    const bothEmpty = !start && !end;
    if (bothEmpty) {
      setSavingQuiet(true);
      const ok = await patchSettings(
        { quietHoursStart: null, quietHoursEnd: null },
        "quietHours",
        { quietHoursStart: null, quietHoursEnd: null },
      );
      setSavingQuiet(false);
      if (ok) {
        setQuietEnabled(false);
        setQuietDirty(false);
      }
      return;
    }
    if (!QUIET_TIME_RE.test(start) || !QUIET_TIME_RE.test(end)) {
      setQuietError(t("console.quietHoursInvalid"));
      return;
    }
    setSavingQuiet(true);
    const ok = await patchSettings(
      { quietHoursStart: start, quietHoursEnd: end },
      "quietHours",
      { quietHoursStart: start, quietHoursEnd: end },
    );
    setSavingQuiet(false);
    if (ok) {
      setQuietEnabled(true);
      setQuietDirty(false);
      setQuietSaved(true);
      window.setTimeout(() => setQuietSaved(false), 2_400);
    }
  };

  const handleToggleQuiet = (nextEnabled: boolean) => {
    setQuietSaved(false);
    if (!nextEnabled) {
      void saveQuietHours(false, quietStart, quietEnd);
      return;
    }
    setQuietEnabled(true);
    setQuietDirty(true);
    setQuietError(null);
    const start = quickValid(quietStart) ? quietStart : "22:00";
    const end = quickValid(quietEnd) ? quietEnd : "08:00";
    setQuietStart(start);
    setQuietEnd(end);
    void saveQuietHours(true, start, end);
  };

  const hostOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const host of overview?.hosts ?? []) {
      map.set(host.id, host.name);
    }
    for (const host of sdkHosts) {
      if (!map.has(host.id)) map.set(host.id, host.name);
    }
    const currentId = effectiveSettings?.defaultHostId;
    if (currentId && !map.has(currentId)) {
      map.set(currentId, currentId);
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [overview?.hosts, sdkHosts, effectiveSettings?.defaultHostId]);

  const handleRefresh = () => {
    refreshOverview();
    refreshSettings();
  };

  const loading = (overviewLoading || settingsLoading) && !overview && !effectiveSettings;
  const overviewPending = overviewLoading && !overview;
  const loadError = !overview && !effectiveSettings ? overviewError ?? settingsError : null;

  return (
    <ScrollArea
      className="h-full"
      viewportProps={{
        className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
      }}
    >
      <div
        data-bb-plugin="steward"
        className="steward-control-surface mx-auto max-w-4xl space-y-4 px-3.5 py-4 sm:space-y-5 sm:px-6 sm:py-8"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
              {t("console.title")}
            </h1>
            <p className="mt-0.5 max-w-2xl text-xs text-muted-foreground sm:text-sm">
              {t("console.subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {overview?.generatedAt ? (
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {t("console.updatedAt", {
                  time: new Date(overview.generatedAt).toLocaleTimeString(
                    locale === "zh" ? "zh-CN" : "en-US",
                    { hour: "2-digit", minute: "2-digit" },
                  ),
                })}
              </span>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 gap-1 px-2.5 sm:h-8"
              onClick={handleRefresh}
            >
              <Icon name="RotateCcw" className="size-3.5" aria-hidden="true" />
              <span>{t("common.refresh")}</span>
            </Button>
          </div>
        </div>

        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : loadError ? (
          <StewardErrorBanner
            title={t("console.loadError")}
            message={loadError}
            onRetry={handleRefresh}
          />
        ) : (
          <>
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-2">
                  <Icon
                    name="ShieldCheck"
                    className="size-4 text-foreground"
                    aria-hidden="true"
                  />
                  <CardTitle className="text-sm">
                    {t("console.safetyRail")}
                  </CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-4 p-4 pt-0 sm:p-5 sm:pt-0">
                {effectiveSettings?.globalPaused ? (
                  <Alert variant="destructive" className="py-2.5">
                    <AlertTitle className="flex items-center gap-1.5 text-xs font-semibold">
                      <Icon name="AlertTriangle" className="size-4" aria-hidden="true" />
                      {t("console.globalPausedWarning")}
                    </AlertTitle>
                    <AlertDescription className="text-xs">
                      {t("console.globalPausedWarningDesc")}
                    </AlertDescription>
                  </Alert>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-medium text-foreground">
                      {t("console.globalPause")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("console.globalPauseDesc")}
                    </p>
                  </div>
                  <Switch
                    checked={Boolean(effectiveSettings?.globalPaused)}
                    disabled={!effectiveSettings || savingSetting === "globalPaused"}
                    aria-label={t("console.globalPause")}
                    onCheckedChange={() => void handleTogglePause()}
                  />
                </div>

                <div className="space-y-3 border-t border-border/60 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium text-foreground">
                        {t("console.quietHours")}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t("console.quietHoursDesc")}
                      </p>
                    </div>
                    <Switch
                      checked={quietEnabled}
                      disabled={!effectiveSettings || savingQuiet}
                      aria-label={t("console.quietHours")}
                      onCheckedChange={handleToggleQuiet}
                    />
                  </div>
                  {quietEnabled ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-end gap-2">
                        <div className="space-y-1">
                          <Label
                            htmlFor={`${hostSelectId}-quiet-start`}
                            className="text-[11px] text-muted-foreground"
                          >
                            {t("console.quietHoursStart")}
                          </Label>
                          <Input
                            id={`${hostSelectId}-quiet-start`}
                            type="time"
                            value={quietStart}
                            disabled={savingQuiet}
                            className="h-9 w-32 text-xs"
                            onChange={(event) => {
                              setQuietStart(event.target.value);
                              setQuietDirty(true);
                              setQuietError(null);
                              setQuietSaved(false);
                            }}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label
                            htmlFor={`${hostSelectId}-quiet-end`}
                            className="text-[11px] text-muted-foreground"
                          >
                            {t("console.quietHoursEnd")}
                          </Label>
                          <Input
                            id={`${hostSelectId}-quiet-end`}
                            type="time"
                            value={quietEnd}
                            disabled={savingQuiet}
                            className="h-9 w-32 text-xs"
                            onChange={(event) => {
                              setQuietEnd(event.target.value);
                              setQuietDirty(true);
                              setQuietError(null);
                              setQuietSaved(false);
                            }}
                          />
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-9 text-xs"
                          disabled={savingQuiet || !quietDirty}
                          onClick={() =>
                            void saveQuietHours(true, quietStart, quietEnd)
                          }
                        >
                          {savingQuiet
                            ? t("common.saving")
                            : t("console.quietHoursSave")}
                        </Button>
                      </div>
                      {quietError ? (
                        <p role="alert" className="text-xs text-destructive">
                          {quietError}
                        </p>
                      ) : quietSaved ? (
                        <p role="status" className="text-xs text-muted-foreground">
                          {t("console.quietHoursSaved")}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="space-y-3 border-t border-border/60 pt-3">
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-foreground">
                      {t("console.language")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("console.languageDesc")}
                    </p>
                  </div>
                  <Tabs
                    value={effectiveSettings?.locale ?? "auto"}
                    onValueChange={(value) => {
                      if (value === "auto" || value === "zh" || value === "en") {
                        void handleLocaleChange(value);
                      }
                    }}
                  >
                    <TabsList className="steward-segmented grid w-full grid-cols-3 rounded-lg border border-border bg-muted/20 p-0.5 sm:inline-flex sm:w-auto">
                      <TabsTrigger value="auto" className="h-8 px-3 text-xs">
                        {t("settings.locale.auto")}
                      </TabsTrigger>
                      <TabsTrigger value="zh" className="h-8 px-3 text-xs">
                        {t("settings.locale.zh")}
                      </TabsTrigger>
                      <TabsTrigger value="en" className="h-8 px-3 text-xs">
                        {t("settings.locale.en")}
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>

                  <div className="space-y-1.5 border-t border-border/60 pt-3">
                    <Label
                      htmlFor={hostSelectId}
                      className="text-sm font-medium text-foreground"
                    >
                      {t("console.defaultHost")}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {t("console.defaultHostDesc")}
                    </p>
                    <Select
                      value={effectiveSettings?.defaultHostId ?? "__auto__"}
                      disabled={!effectiveSettings}
                      onValueChange={(value) =>
                        void handleDefaultHostChange(value)
                      }
                    >
                      <SelectTrigger
                        id={hostSelectId}
                        className="mt-1 h-9 w-full max-w-xs text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__auto__">
                          {t("console.defaultHostAuto")}
                        </SelectItem>
                        {hostOptions.map((host) => (
                          <SelectItem key={host.id} value={host.id}>
                            {host.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-2">
                  <Icon
                    name="Monitor"
                    className="size-4 text-foreground"
                    aria-hidden="true"
                  />
                  <CardTitle className="text-sm">
                    {t("console.hostHealth")}
                  </CardTitle>
                </div>
              </CardHeader>
              <CardContent className="p-4 pt-0 sm:p-5 sm:pt-0">
                {overviewPending ? (
                  <Skeleton className="h-20 w-full" />
                ) : (
                  <>
                {overview?.hostsUnavailableReason ? (
                  <p className="mb-2 text-xs text-muted-foreground">
                    {t("console.hostsUnavailable", {
                      reason: overview.hostsUnavailableReason,
                    })}
                  </p>
                ) : null}
                {(overview?.hosts ?? []).length === 0 ? (
                  <EmptyStatePanel className="py-6">
                    {t("console.hostsEmpty")}
                  </EmptyStatePanel>
                ) : (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {(overview?.hosts ?? []).map((host) => {
                      const activeStewards = stewards.filter(
                        (entry) => entry.steward.hostId === host.id,
                      ).length;
                      return (
                        <div
                          key={host.id}
                          className="rounded-lg border border-border bg-card/60 p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <Icon
                                name="Laptop"
                                className="size-4 shrink-0 text-muted-foreground"
                                aria-hidden="true"
                              />
                              <span className="truncate text-sm font-medium text-foreground">
                                {host.name}
                              </span>
                              {host.isPrimary ? (
                                <Pill variant="outline" size="sm">
                                  {t("console.hostPrimary")}
                                </Pill>
                              ) : null}
                            </div>
                            <Badge
                              variant="outline"
                              className={`gap-1.5 text-[10px] ${
                                host.connected
                                  ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-300"
                                  : "border-amber-500/40 text-amber-700 dark:text-amber-300"
                              }`}
                            >
                              <span
                                className={`size-1.5 rounded-full ${
                                  host.connected
                                    ? "bg-emerald-500"
                                    : "bg-amber-500"
                                }`}
                                aria-hidden="true"
                              />
                              {host.connected
                                ? t("console.hostOnline")
                                : t("console.hostOffline")}
                            </Badge>
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                            <span>
                              {t("console.hostActiveStewards", {
                                count: activeStewards,
                              })}
                            </span>
                            {host.kind ? <span>{host.kind}</span> : null}
                            <span>
                              {t("console.hostLastSeen")}:{" "}
                              {host.lastSeenAt
                                ? formatRelativeTime(host.lastSeenAt)
                                : t("console.hostNeverSeen")}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-2">
                  <Icon
                    name="Activity"
                    className="size-4 text-foreground"
                    aria-hidden="true"
                  />
                  <CardTitle className="text-sm">
                    {t("console.quota")}
                  </CardTitle>
                </div>
              </CardHeader>
              <CardContent className="p-4 pt-0 sm:p-5 sm:pt-0">
                {overviewPending ? (
                  <Skeleton className="h-20 w-full" />
                ) : (overview?.providerUsage ?? []).length === 0 ? (
                  <EmptyStatePanel className="py-6">
                    <p className="text-xs text-muted-foreground">
                      {overview?.quotaUnavailableReason === "unsupported"
                        ? t("console.quotaUnavailableUnsupported")
                        : t("console.quotaUnavailable")}
                    </p>
                  </EmptyStatePanel>
                ) : (
                  <div className="space-y-2.5">
                    {(overview?.providerUsage ?? []).map((provider) => {
                      const statusKey = quotaStatusKey(provider.status);
                      return (
                        <div
                          key={provider.providerId}
                          className="rounded-lg border border-border bg-card/60 p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-sm font-medium text-foreground">
                                {provider.providerId}
                              </span>
                              {provider.planLabel ? (
                                <Pill variant="outline" size="sm">
                                  {provider.planLabel}
                                </Pill>
                              ) : null}
                            </div>
                            {statusKey ? (
                              <Badge
                                variant="outline"
                                className="border-amber-500/40 text-[10px] text-amber-700 dark:text-amber-300"
                              >
                                {t(statusKey)}
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="border-emerald-500/40 text-[10px] text-emerald-600 dark:text-emerald-300"
                              >
                                {t("routines.lastStatus.ok")}
                              </Badge>
                            )}
                          </div>
                          {provider.windows.length > 0 ? (
                            <div className="mt-3 flex flex-wrap gap-4">
                              {provider.windows.map((window) => {
                                const percent = Math.round(window.usedPercent);
                                return (
                                  <div
                                    key={`${provider.providerId}-${window.label}`}
                                    className="flex min-w-0 items-center gap-2.5"
                                  >
                                    <RingGauge
                                      percent={window.usedPercent}
                                      size={54}
                                      ariaLabel={t("console.quotaRingAria", {
                                        label: `${provider.providerId} ${window.label}`,
                                        percent,
                                      })}
                                    />
                                    <div className="min-w-0 space-y-0.5">
                                      <p className="truncate text-xs font-medium text-foreground">
                                        {window.label}
                                      </p>
                                      <p className="text-[11px] text-muted-foreground tabular-nums">
                                        {t("console.quotaUsed", { percent })}
                                      </p>
                                      {window.cost ? (
                                        <p className="text-[11px] text-muted-foreground tabular-nums">
                                          ${(window.cost.usedUsdCents / 100).toFixed(2)} / $
                                          {(window.cost.limitUsdCents / 100).toFixed(2)}
                                        </p>
                                      ) : null}
                                      {window.resetsAt ? (
                                        <p className="text-[11px] text-muted-foreground">
                                          {t("console.quotaReset")}: {window.resetsAt}
                                        </p>
                                      ) : null}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : provider.message ? (
                            <p className="mt-2 text-xs text-muted-foreground">
                              {provider.message}
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon
                      name="steward-console"
                      className="size-4 text-foreground"
                      aria-hidden="true"
                    />
                    <CardTitle className="text-sm">
                      {t("console.activity")}
                    </CardTitle>
                  </div>
                  <Tabs
                    value={String(rangeDays)}
                    onValueChange={(value) => {
                      if (value === "7") setRangeDays(7);
                      if (value === "30") setRangeDays(30);
                    }}
                  >
                    <TabsList className="steward-segmented h-auto rounded-lg border border-border bg-muted/20 p-0.5">
                      <TabsTrigger value="7" className="h-7 px-2.5 text-xs">
                        {t("console.range7d")}
                      </TabsTrigger>
                      <TabsTrigger value="30" className="h-7 px-2.5 text-xs">
                        {t("console.range30d")}
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("console.activitySubtitle")}
                </p>
              </CardHeader>
              <CardContent className="space-y-3 p-4 pt-0 sm:p-5 sm:pt-0">
                {overviewPending ? (
                  <Skeleton className="h-24 w-full" />
                ) : (
                  <>
                {overview ? (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                    {[
                      {
                        label: t("console.totalStewards"),
                        value: overview.totals.stewards,
                      },
                      {
                        label: t("console.activeStewards"),
                        value: overview.totals.activeStewards,
                      },
                      {
                        label: t("console.needsYou"),
                        value: overview.totals.needsYouCount,
                      },
                      {
                        label: t("console.activeWorkers"),
                        value: overview.totals.activeWorkers,
                      },
                      {
                        label: t("console.channels"),
                        value: overview.totals.channels,
                      },
                      {
                        label: t("console.enabledSchedules"),
                        value: overview.totals.enabledSchedules,
                      },
                    ].map((metric) => (
                      <div
                        key={metric.label}
                        className="rounded-lg border border-border bg-muted/20 p-2.5"
                      >
                        <p className="text-[11px] text-muted-foreground">
                          {metric.label}
                        </p>
                        <p className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                          {metric.value}
                        </p>
                      </div>
                    ))}
                  </div>
                ) : null}

                {(overview?.perSteward ?? []).length === 0 ? (
                  <EmptyStatePanel className="py-6">
                    {t("console.noActivity")}
                  </EmptyStatePanel>
                ) : (
                  <div className="space-y-2">
                    {(overview?.perSteward ?? []).map((row) => (
                      <div
                        key={row.stewardId}
                        className="flex flex-col gap-2.5 rounded-lg border border-border bg-card/60 p-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <StewardAvatar
                            name={row.stewardName}
                            seed={row.stewardSlug}
                            avatar={row.stewardAvatar}
                            symbol={row.stewardAvatarSymbol}
                            color={row.stewardAvatarColor}
                            size="sm"
                            motion="reduced"
                          />
                          <span className="truncate text-sm font-medium text-foreground">
                            {row.stewardName}
                          </span>
                          {row.paused ? (
                            <Badge
                              variant="outline"
                              className="steward-status-pill steward-status-pill-paused text-[10px]"
                            >
                              {t("steward.paused")}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                          <span className="tabular-nums">
                            {t("console.itemsCreated")}:{" "}
                            <strong className="font-medium text-foreground">
                              {row.itemsCreated}
                            </strong>
                          </span>
                          <span className="tabular-nums">
                            {t("console.itemsDone")}:{" "}
                            <strong className="font-medium text-foreground">
                              {row.itemsDone}
                            </strong>
                          </span>
                          <span className="tabular-nums">
                            {t("console.itemsNeedsYou")}:{" "}
                            <strong className="font-medium text-foreground">
                              {row.itemsNeedsYou}
                            </strong>
                          </span>
                          <span className="tabular-nums">
                            {t("console.messages")}:{" "}
                            <strong className="font-medium text-foreground">
                              {row.messages}
                            </strong>
                          </span>
                          <span className="tabular-nums">
                            {t("console.runs")}:{" "}
                            <strong className="font-medium text-foreground">
                              {row.runs}
                            </strong>
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                  </>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </ScrollArea>
  );
}

function quickValid(value: string): boolean {
  return QUIET_TIME_RE.test(value.trim());
}
