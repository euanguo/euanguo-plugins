import { useRpc } from "@get-bb/plugin-sdk/app";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  SettingsDetailRow,
  SettingsRow,
  SettingsRowList,
  SettingsSection,
} from "@bb-ui/settings-section";
import { Skeleton } from "@bb-ui/skeleton";
import { Switch } from "@bb-ui/switch";
import {
  useAsyncAction,
  useConciergeWorkspace,
  useEffectiveHosts,
  useProvidersCatalog,
} from "../../hooks/index.ts";
import { isHostOnline } from "../../lib/domain/machines.ts";
import type { LocaleSetting } from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { ConciergeModelSelector } from "../ui/concierge-model-selector.tsx";
import {
  ConciergeLocaleProvider,
  useConciergeLocale,
} from "../ui/locale-context.tsx";

function formatMinuteOfDay(minute: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.round(minute)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function parseTimeToMinutes(value: string): number | null {
  const match = value.match(/^(\d{2}):(\d{2})$/u);
  if (!match?.[1] || !match[2]) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function SettingsBody() {
  const { data, refresh } = useConciergeWorkspace();
  const { providers } = useProvidersCatalog(data?.settings.defaultHostId ?? null);
  const hosts = useEffectiveHosts(data?.hosts);
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const { run } = useAsyncAction();

  const settings = data?.settings;
  if (!settings) {
    return (
      <DelayedLoading>
        <div className="space-y-3">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-32 w-full" />
        </div>
      </DelayedLoading>
    );
  }

  return (
    <div className="concierge-control-surface" data-bb-plugin="concierge">
      <SettingsSection title={t("settingsTitle")} description={t("settingsDesc")}>
      <SettingsRowList>
        <SettingsDetailRow label={t("localeLabel")}>
          <Select
            value={settings.locale}
            onValueChange={(v) =>
              void run(
                () => rpc.call("updateSettings", { locale: v as LocaleSetting }),
                { fallbackMessage: "Failed to update language", onSuccess: refresh },
              )
            }
          >
            <SelectTrigger
              data-bb-plugin="concierge"
              className="w-full text-foreground sm:w-48"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent data-bb-plugin="concierge">
              <SelectItem value="auto">Auto</SelectItem>
              <SelectItem value="zh">简体中文</SelectItem>
              <SelectItem value="en">English</SelectItem>
            </SelectContent>
          </Select>
        </SettingsDetailRow>

        <SettingsDetailRow label={t("machineLabel")}>
          <Select
            value={settings.defaultHostId ?? "__auto__"}
            onValueChange={(v) =>
              void run(
                () =>
                  rpc.call("updateSettings", {
                    defaultHostId: v === "__auto__" ? null : v,
                  }),
                { fallbackMessage: "Failed to update machine", onSuccess: refresh },
              )
            }
          >
            <SelectTrigger
              data-bb-plugin="concierge"
              className="w-full text-foreground sm:w-56"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent data-bb-plugin="concierge">
              <SelectItem value="__auto__">{t("machineAuto")}</SelectItem>
              {hosts.map((host) => {
                const online = isHostOnline(host);
                return (
                  <SelectItem key={host.id} value={host.id}>
                    <span className="inline-flex items-center gap-1.5">
                      {host.icon ? (
                        <Icon
                          name={host.icon}
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      ) : null}
                      <span>
                        {host.name} · {online ? host.routeLabel : "offline"}
                      </span>
                    </span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </SettingsDetailRow>

        <SettingsDetailRow label={t("frontDeskModelLabel")}>
          <ConciergeModelSelector
            value={{
              providerId: settings.defaultFrontDeskProvider,
              model: settings.defaultFrontDeskModel,
              reasoning: settings.defaultFrontDeskReasoning,
            }}
            hostId={settings.defaultHostId}
            providers={providers}
            costGuardedProviders={settings.costGuardedProviders}
            autoLabel={locale === "zh" ? "自动选择可用" : "Auto"}
            align="end"
            onChange={(next) =>
              void run(
                () =>
                  rpc.call("updateSettings", {
                    defaultFrontDeskProvider: next.providerId,
                    defaultFrontDeskModel: next.model,
                    defaultFrontDeskReasoning: next.reasoning,
                  }),
                {
                  fallbackMessage: "Failed to update default model",
                  onSuccess: refresh,
                },
              )
            }
          />
        </SettingsDetailRow>

        <SettingsDetailRow label={t("workerModelLabel")}>
          <ConciergeModelSelector
            value={{
              providerId: settings.defaultWorkerProvider,
              model: settings.defaultWorkerModel,
              reasoning: settings.defaultWorkerReasoning,
            }}
            hostId={settings.defaultHostId}
            providers={providers}
            costGuardedProviders={settings.costGuardedProviders}
            autoLabel={locale === "zh" ? "自动选择可用" : "Auto"}
            align="end"
            onChange={(next) =>
              void run(
                () =>
                  rpc.call("updateSettings", {
                    defaultWorkerProvider: next.providerId,
                    defaultWorkerModel: next.model,
                    defaultWorkerReasoning: next.reasoning,
                  }),
                {
                  fallbackMessage: "Failed to update worker model",
                  onSuccess: refresh,
                },
              )
            }
          />
        </SettingsDetailRow>

        <SettingsDetailRow label={locale === "zh" ? "你的称呼" : "Owner Name"}>
          <Input
            className="w-full sm:w-48"
            defaultValue={settings.ownerName}
            placeholder={locale === "zh" ? "可选" : "Optional"}
            onBlur={(e) =>
              void run(
                () =>
                  rpc.call("updateSettings", {
                    ownerName: e.target.value.trim(),
                  }),
                { fallbackMessage: "Failed to update owner name", onSuccess: refresh },
              )
            }
          />
        </SettingsDetailRow>

        <SettingsRow className="flex-wrap justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium">{t("quietHoursLabel")}</p>
            <p className="text-xs text-muted-foreground">
              {locale === "zh"
                ? "在设定时间窗口内暂停 L2/L3 主动后台巡检"
                : "Suppress autonomous L2/L3 runs during this window"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="time"
              aria-label={locale === "zh" ? "安静时段开始" : "Quiet start time"}
              className="h-8 w-28 text-xs"
              disabled={!settings.respectQuietHours}
              value={formatMinuteOfDay(settings.quietStartMinute)}
              onChange={(e) => {
                const m = parseTimeToMinutes(e.target.value);
                if (m !== null) {
                  void run(
                    () =>
                      rpc.call("updateSettings", { quietStartMinute: m }),
                    {
                      fallbackMessage: "Failed to update quiet hours",
                      onSuccess: refresh,
                    },
                  );
                }
              }}
            />
            <span className="text-xs text-muted-foreground">–</span>
            <Input
              type="time"
              aria-label={locale === "zh" ? "安静时段结束" : "Quiet end time"}
              className="h-8 w-28 text-xs"
              disabled={!settings.respectQuietHours}
              value={formatMinuteOfDay(settings.quietEndMinute)}
              onChange={(e) => {
                const m = parseTimeToMinutes(e.target.value);
                if (m !== null) {
                  void run(
                    () => rpc.call("updateSettings", { quietEndMinute: m }),
                    {
                      fallbackMessage: "Failed to update quiet hours",
                      onSuccess: refresh,
                    },
                  );
                }
              }}
            />
            <Switch
              checked={settings.respectQuietHours}
              onCheckedChange={(checked) =>
                void run(
                  () =>
                    rpc.call("updateSettings", { respectQuietHours: checked }),
                  {
                    fallbackMessage: "Failed to update quiet hours",
                    onSuccess: refresh,
                  },
                )
              }
            />
          </div>
        </SettingsRow>

        <SettingsDetailRow label={t("dailyBudgetLabel")}>
          <Input
            type="number"
            min={1}
            max={500}
            className="w-full text-foreground sm:w-28"
            defaultValue={String(settings.dailyAutonomyBudget)}
            onBlur={(e) => {
              const num = Number(e.target.value);
              if (Number.isFinite(num) && num >= 1 && num <= 500) {
                void run(
                  () =>
                    rpc.call("updateSettings", {
                      dailyAutonomyBudget: Math.round(num),
                    }),
                  {
                    fallbackMessage: "Failed to update daily budget",
                    onSuccess: refresh,
                  },
                );
              }
            }}
          />
        </SettingsDetailRow>

        <SettingsRow className="justify-between">
          <div>
            <p className="font-medium">{t("pauseAll")}</p>
            <p className="text-xs text-muted-foreground">
              {settings.globalPaused
                ? t("emergencyPauseOn")
                : t("emergencyPauseOff")}
            </p>
          </div>
          <Switch
            checked={settings.globalPaused}
            onCheckedChange={(paused) =>
              void run(
                () => rpc.call("setEmergencyPause", { paused }),
                {
                  fallbackMessage: "Failed to update pause state",
                  onSuccess: refresh,
                },
              )
            }
          />
        </SettingsRow>
      </SettingsRowList>
    </SettingsSection>
    </div>
  );
}

export function ConciergeSettingsSection() {
  const { data } = useConciergeWorkspace();
  return (
    <ConciergeLocaleProvider setting={data?.settings.locale ?? "auto"}>
      <SettingsBody />
    </ConciergeLocaleProvider>
  );
}
