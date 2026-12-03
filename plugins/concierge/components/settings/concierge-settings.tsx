import { useRpc } from "@get-bb/plugin-sdk/app";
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
import { Switch } from "@bb-ui/switch";
import {
  useConciergeWorkspace,
  useProvidersCatalog,
} from "../../hooks/use-concierge-data.ts";
import type { LocaleSetting } from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import {
  ConciergeLocaleProvider,
  useConciergeLocale,
} from "../ui/locale-context.tsx";

const AUTO_VALUE = "__auto__";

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
  const { providers } = useProvidersCatalog();
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();

  const settings = data?.settings;
  if (!settings) {
    return (
      <div className="text-xs text-muted-foreground">Loading settings…</div>
    );
  }

  const fdProvider = providers.find(
    (p) => p.id === settings.defaultFrontDeskProvider,
  );
  const wkProvider = providers.find(
    (p) => p.id === settings.defaultWorkerProvider,
  );

  return (
    <SettingsSection title={t("settingsTitle")} description={t("settingsDesc")}>
      <SettingsRowList>
        <SettingsDetailRow label={t("localeLabel")}>
          <Select
            value={settings.locale}
            onValueChange={(v) =>
              void rpc
                .call("updateSettings", { locale: v as LocaleSetting })
                .then(refresh)
            }
          >
            <SelectTrigger data-bb-plugin="concierge" className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent data-bb-plugin="concierge">
              <SelectItem value="auto">Auto</SelectItem>
              <SelectItem value="zh">简体中文</SelectItem>
              <SelectItem value="en">English</SelectItem>
            </SelectContent>
          </Select>
        </SettingsDetailRow>

        <SettingsDetailRow label={t("frontDeskModelLabel")}>
          <div className="flex flex-wrap gap-2">
            <Select
              value={settings.defaultFrontDeskProvider ?? AUTO_VALUE}
              onValueChange={(v) =>
                void rpc
                  .call("updateSettings", {
                    defaultFrontDeskProvider: v === AUTO_VALUE ? null : v,
                    defaultFrontDeskModel: null,
                  })
                  .then(refresh)
              }
            >
              <SelectTrigger data-bb-plugin="concierge" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="concierge">
                <SelectItem value={AUTO_VALUE}>
                  {locale === "zh" ? "自动选择可用" : "Auto"}
                </SelectItem>
                {providers.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={settings.defaultFrontDeskModel ?? AUTO_VALUE}
              disabled={!fdProvider || fdProvider.models.length === 0}
              onValueChange={(v) =>
                void rpc
                  .call("updateSettings", {
                    defaultFrontDeskModel: v === AUTO_VALUE ? null : v,
                  })
                  .then(refresh)
              }
            >
              <SelectTrigger data-bb-plugin="concierge" className="w-72 [&>span]:truncate">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="concierge">
                <SelectItem value={AUTO_VALUE}>Default Model</SelectItem>
                {(fdProvider?.models ?? []).map((m) => (
                  <SelectItem key={m.id} value={m.model}>
                    {m.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </SettingsDetailRow>

        <SettingsDetailRow label={t("workerModelLabel")}>
          <div className="flex flex-wrap gap-2">
            <Select
              value={settings.defaultWorkerProvider ?? AUTO_VALUE}
              onValueChange={(v) =>
                void rpc
                  .call("updateSettings", {
                    defaultWorkerProvider: v === AUTO_VALUE ? null : v,
                    defaultWorkerModel: null,
                  })
                  .then(refresh)
              }
            >
              <SelectTrigger data-bb-plugin="concierge" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="concierge">
                <SelectItem value={AUTO_VALUE}>
                  {locale === "zh" ? "自动选择可用" : "Auto"}
                </SelectItem>
                {providers.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={settings.defaultWorkerModel ?? AUTO_VALUE}
              disabled={!wkProvider || wkProvider.models.length === 0}
              onValueChange={(v) =>
                void rpc
                  .call("updateSettings", {
                    defaultWorkerModel: v === AUTO_VALUE ? null : v,
                  })
                  .then(refresh)
              }
            >
              <SelectTrigger data-bb-plugin="concierge" className="w-72 [&>span]:truncate">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="concierge">
                <SelectItem value={AUTO_VALUE}>Default Model</SelectItem>
                {(wkProvider?.models ?? []).map((m) => (
                  <SelectItem key={m.id} value={m.model}>
                    {m.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </SettingsDetailRow>

        <SettingsDetailRow label={locale === "zh" ? "你的称呼" : "Owner Name"}>
          <Input
            className="w-48"
            defaultValue={settings.ownerName}
            placeholder={locale === "zh" ? "可选" : "Optional"}
            onBlur={(e) =>
              void rpc
                .call("updateSettings", { ownerName: e.target.value.trim() })
                .then(refresh)
            }
          />
        </SettingsDetailRow>

        <SettingsRow className="flex-wrap justify-between gap-3">
          <div>
            <p className="font-medium">{t("quietHoursLabel")}</p>
            <p className="text-xs text-muted-foreground">
              {locale === "zh"
                ? "在设定时间窗口内暂停 L2/L3 主动后台巡检"
                : "Suppress autonomous L2/L3 runs during this window"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Input
              type="time"
              aria-label={locale === "zh" ? "安静时段开始" : "Quiet start time"}
              className="h-8 w-28 text-xs"
              disabled={!settings.respectQuietHours}
              value={formatMinuteOfDay(settings.quietStartMinute)}
              onChange={(e) => {
                const m = parseTimeToMinutes(e.target.value);
                if (m !== null) {
                  void rpc
                    .call("updateSettings", { quietStartMinute: m })
                    .then(refresh);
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
                  void rpc
                    .call("updateSettings", { quietEndMinute: m })
                    .then(refresh);
                }
              }}
            />
            <Switch
              checked={settings.respectQuietHours}
              onCheckedChange={(checked) =>
                void rpc
                  .call("updateSettings", { respectQuietHours: checked })
                  .then(refresh)
              }
            />
          </div>
        </SettingsRow>

        <SettingsDetailRow label={t("dailyBudgetLabel")}>
          <Input
            type="number"
            min={1}
            max={500}
            className="w-28"
            defaultValue={String(settings.dailyAutonomyBudget)}
            onBlur={(e) => {
              const num = Number(e.target.value);
              if (Number.isFinite(num) && num >= 1 && num <= 500) {
                void rpc
                  .call("updateSettings", {
                    dailyAutonomyBudget: Math.round(num),
                  })
                  .then(refresh);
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
              void rpc.call("setEmergencyPause", { paused }).then(refresh)
            }
          />
        </SettingsRow>
      </SettingsRowList>
    </SettingsSection>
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
