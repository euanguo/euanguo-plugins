import { useEffect, useMemo, useState } from "react";
import { experimental_showErrorToast, useRpc } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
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
import { Separator } from "@bb-ui/separator";
import {
  useConciergeUsage,
  useProvidersCatalog,
} from "../../hooks/use-concierge-data.ts";
import { isHostOnline } from "../../lib/domain/machines.ts";
import type {
  AgentSummaryDto,
  ConciergeSettingsDto,
  HostSummaryDto,
  ProviderCatalogItemDto,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import {
  ConciergeModelSelector,
  ConciergeProviderIcon,
  formatModelFallbackSummary,
} from "./concierge-model-selector.tsx";
import { useConciergeLocale } from "./locale-context.tsx";
import { ResponsiveInspector } from "./responsive-inspector.tsx";

const AUTO_HOST_VALUE = "__auto__";

function formatCompactModelLabel(raw: string): string {
  const withoutProvider = raw.includes("·")
    ? raw.split("·").slice(1).join("·").trim()
    : raw;
  const cleaned = withoutProvider
    .replace(/^(?:[^/]+\/)*(?:group|tokenshop|auto)\//iu, "")
    .replace(/\[1m\]/giu, "")
    .trim();
  return cleaned || withoutProvider || raw;
}

export function AgentRuntimeCapsule({
  agent,
  hosts,
  providers,
  settings,
  onUpdated,
  compact = false,
}: {
  agent: AgentSummaryDto;
  hosts: readonly HostSummaryDto[];
  providers: readonly ProviderCatalogItemDto[];
  settings?: ConciergeSettingsDto;
  onUpdated: () => void;
  compact?: boolean;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const { data: usage } = useConciergeUsage(7);

  const [open, setOpen] = useState(false);
  const [selectedHostValue, setSelectedHostValue] = useState<string>(
    agent.hostId ?? AUTO_HOST_VALUE,
  );
  const [hostBusy, setHostBusy] = useState(false);

  useEffect(() => {
    setSelectedHostValue(agent.hostId ?? AUTO_HOST_VALUE);
  }, [agent.hostId]);

  const targetHostId =
    selectedHostValue === AUTO_HOST_VALUE ? null : selectedHostValue;
  const { providers: hostProviders } = useProvidersCatalog(
    open ? targetHostId : agent.hostId ?? null,
  );
  const activeProviders =
    hostProviders.length > 0 ? hostProviders : providers;

  const pinnedHost = agent.hostId
    ? hosts.find((h) => h.id === agent.hostId) ?? null
    : null;
  const isPinnedOffline = Boolean(agent.hostId && agent.hostOnline === false);

  const activeProviderId =
    agent.frontDeskProvider ?? settings?.defaultFrontDeskProvider ?? null;
  const activeModelSummary =
    agent.frontDeskModel ||
    formatModelFallbackSummary(
      settings?.defaultFrontDeskProvider,
      settings?.defaultFrontDeskModel,
    ) ||
    (locale === "zh" ? "自动模型" : "Auto");

  const machineLabel = pinnedHost?.name ?? agent.hostName ?? t("machineAuto");
  const quotaBadge = useMemo(() => {
    const limits = usage?.providerLimits ?? [];
    if (limits.length === 0) return null;
    const match =
      (activeProviderId
        ? limits.find((l) => l.providerId === activeProviderId)
        : null) ?? limits[0];
    const firstWindow = match?.windows[0];
    if (!firstWindow) return null;
    const used = Math.max(0, Math.min(100, Math.round(firstWindow.usedPercent)));
    return `${used}%`;
  }, [activeProviderId, usage?.providerLimits]);

  const hostChanged = (agent.hostId ?? null) !== targetHostId;

  async function handleSwitchHost(nextHostId: string | null) {
    setHostBusy(true);
    try {
      await rpc.call("switchAgentHost", {
        agentId: agent.id,
        hostId: nextHostId,
        carrySummary: true,
      });
      onUpdated();
      setOpen(false);
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Failed to switch assistant machine",
      });
    } finally {
      setHostBusy(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={`h-8 gap-1 px-2 text-xs font-normal ${
          compact ? "max-w-[96px] shrink-0" : "max-w-full sm:gap-1.5 sm:px-2.5"
        } ${
          isPinnedOffline
            ? "border-amber-500/60 bg-amber-500/5 text-amber-700 dark:text-amber-300"
            : ""
        }`}
        onClick={() => setOpen(true)}
        aria-label={`${t("machineLabel")} & ${t("frontDeskModelLabel")}`}
      >
        <span
          className={`size-2 shrink-0 rounded-full ${
            isPinnedOffline
              ? "bg-amber-500"
              : agent.hostId
                ? "bg-emerald-500"
                : "bg-muted-foreground/50"
          }`}
        />
        <span
          className={
            compact
              ? "hidden max-w-[76px] truncate sm:inline"
              : "max-w-[96px] truncate"
          }
        >
          {machineLabel}
        </span>
        <span className="hidden text-muted-foreground sm:inline">·</span>
        <span className="flex min-w-0 items-center gap-1">
          {activeProviderId ? (
            <ConciergeProviderIcon
              providerId={activeProviderId}
              className="size-3.5 shrink-0"
            />
          ) : (
            <Icon name="Cpu" className="size-3 shrink-0 text-muted-foreground" />
          )}
          <span
            className={
              compact
                ? "max-w-[58px] truncate font-medium"
                : "max-w-[96px] truncate font-medium sm:max-w-[140px]"
            }
          >
            {compact
              ? formatCompactModelLabel(activeModelSummary)
              : activeModelSummary}
          </span>
        </span>
        {quotaBadge ? (
          <Badge
            variant="secondary"
            className="hidden h-4 px-1 text-[10px] font-medium md:inline-flex"
          >
            {quotaBadge}
          </Badge>
        ) : null}
      </Button>

      <ResponsiveInspector
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (nextOpen) {
            setSelectedHostValue(agent.hostId ?? AUTO_HOST_VALUE);
          }
        }}
        size="md"
        height="auto"
        title={
          <span className="flex items-center gap-2">
            <Icon name="Server" className="size-4 text-primary" />
            <span>
              {agent.name} ·{" "}
              {locale === "zh" ? "运行机器与模型" : "Runtime & Machine"}
            </span>
          </span>
        }
        description={
          locale === "zh"
            ? "固定执行机器并在切换时自动延续人设、记忆与近期对话摘要"
            : "Pin execution machine and configure front-desk routing presets"
        }
      >
        <ScrollArea className="min-h-0 flex-1 pr-1">
          <div className="space-y-4 pb-3 pt-1">
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs font-semibold">
                  {t("machineLabel")}
                </Label>
                <Pill variant="outline" size="sm">
                  {agent.hostId ? t("machinePinned") : t("machineAuto")}
                </Pill>
              </div>

              <Select
                value={selectedHostValue}
                onValueChange={setSelectedHostValue}
                disabled={hostBusy}
              >
                <SelectTrigger data-bb-plugin="concierge" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="concierge">
                  <SelectItem value={AUTO_HOST_VALUE}>
                    {t("machineAuto")}
                  </SelectItem>
                  {hosts.map((host) => {
                    const online = isHostOnline(host);
                    return (
                      <SelectItem key={host.id} value={host.id}>
                        <span className="flex items-center gap-2">
                          <span
                            className={`inline-block size-2 rounded-full ${
                              online ? "bg-emerald-500" : "bg-amber-500"
                            }`}
                          />
                          <span>{host.name}</span>
                          <span className="text-xs text-muted-foreground">
                            ({online ? host.routeLabel : "offline"})
                          </span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>

              {hostChanged ? (
                <div className="space-y-2 rounded-md border border-border/70 bg-muted/30 p-2.5">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {locale === "zh"
                      ? "切换机器后会保留当前 Soul 人设、长期记忆与最近对话摘要，并在目标机器无缝开启新主线程，不中断历史记录。"
                      : "Switching machines preserves Soul instructions, memories, and a recent context summary cleanly on a fresh root thread."}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    disabled={hostBusy}
                    className="w-full"
                    onClick={() => void handleSwitchHost(targetHostId)}
                  >
                    <Icon name="Server" className="mr-1.5 size-3.5" />
                    {hostBusy ? t("saving") : t("machineSwitchApply")}
                  </Button>
                </div>
              ) : null}
            </div>

            <Separator />

            <div className="space-y-2 rounded-lg border border-border p-3">
              <Label className="text-xs font-semibold">
                {t("frontDeskModelLabel")}
              </Label>
              <ConciergeModelSelector
                value={{
                  providerId: agent.frontDeskProvider,
                  model: agent.frontDeskModel,
                  reasoning: agent.frontDeskReasoning,
                }}
                providers={activeProviders}
                hostId={targetHostId}
                showPresets
                settings={settings}
                costGuardedProviders={
                  settings?.costGuardedProviders ?? ["antigravity-cli"]
                }
                autoLabel={
                  locale === "zh" ? "跟随全局默认" : "Global Default"
                }
                fallbackSummary={formatModelFallbackSummary(
                  settings?.defaultFrontDeskProvider,
                  settings?.defaultFrontDeskModel,
                )}
                fullWidth
                align="start"
                onChange={(next) =>
                  void rpc
                    .call("updateAgent", {
                      agentId: agent.id,
                      frontDeskProvider: next.providerId,
                      frontDeskModel: next.model,
                      frontDeskReasoning: next.reasoning,
                    })
                    .then(onUpdated)
                    .catch((err) =>
                      experimental_showErrorToast({
                        error: err,
                        fallbackMessage: "Failed to update front-desk model",
                      }),
                    )
                }
              />
            </div>

            {(usage?.providerLimits.length ?? 0) > 0 ? (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <Label className="text-xs font-semibold">
                  {t("usageLiveLimits")}
                </Label>
                <div className="space-y-2">
                  {(usage?.providerLimits ?? []).map((lim) => (
                    <div key={lim.providerId} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="flex items-center gap-1.5 font-medium">
                          <ConciergeProviderIcon
                            providerId={lim.providerId}
                            className="size-3.5"
                          />
                          {lim.providerId}
                        </span>
                        {lim.planLabel && !lim.planLabel.includes("@") ? (
                          <Pill variant="outline" size="sm">
                            {lim.planLabel}
                          </Pill>
                        ) : null}
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {lim.windows.slice(0, 2).map((w) => {
                          const pct = Math.max(
                            0,
                            Math.min(100, Math.round(w.usedPercent)),
                          );
                          return (
                            <div
                              key={`${lim.providerId}-${w.label}`}
                              className="space-y-1 rounded border border-border/60 bg-muted/20 px-2 py-1.5"
                            >
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="text-muted-foreground">
                                  {w.label}
                                </span>
                                <span className="font-medium tabular-nums">
                                  {pct}%
                                </span>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                <div
                                  className={`h-full rounded-full ${
                                    pct >= 85 ? "bg-amber-500" : "bg-primary"
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </ScrollArea>
      </ResponsiveInspector>
    </>
  );
}
