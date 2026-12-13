import { useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import {
  useAsyncAction,
  useConciergeUsage,
  useProvidersCatalog,
  useSwitchAgentHost,
} from "../../hooks/index.ts";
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
  formatConciseModelName,
  formatModelFallbackSummary,
} from "./concierge-model-selector.tsx";
import { useConciergeLocale } from "./locale-context.tsx";
import { ResponsiveInspector } from "./responsive-inspector.tsx";

const AUTO_HOST_VALUE = "__auto__";

export function AgentRuntimeCapsule({
  agent,
  hosts,
  providers,
  settings,
  onUpdated,
  onOpenFullConfig,
  compact = false,
  wideCompact = false,
  ultraCompact = false,
}: {
  agent: AgentSummaryDto;
  hosts: readonly HostSummaryDto[];
  providers: readonly ProviderCatalogItemDto[];
  settings?: ConciergeSettingsDto;
  onUpdated: () => void;
  onOpenFullConfig?: () => void;
  compact?: boolean;
  wideCompact?: boolean;
  ultraCompact?: boolean;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const { data: usage } = useConciergeUsage(7);

  const [open, setOpen] = useState(false);
  const jumpTimerRef = useRef<number | null>(null);
  const [selectedHostValue, setSelectedHostValue] = useState<string>(
    agent.hostId ?? AUTO_HOST_VALUE,
  );
  const { switchingHost: hostBusy, switchHost } = useSwitchAgentHost(
    agent.id,
    onUpdated,
  );
  const modelAction = useAsyncAction();

  useEffect(() => {
    setSelectedHostValue(agent.hostId ?? AUTO_HOST_VALUE);
  }, [agent.hostId]);

  useEffect(
    () => () => {
      if (jumpTimerRef.current !== null) {
        window.clearTimeout(jumpTimerRef.current);
      }
    },
    [],
  );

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
  const effectiveModel =
    agent.frontDeskModel ?? settings?.defaultFrontDeskModel ?? null;
  const conciseModelName = formatConciseModelName(
    activeProviders,
    activeProviderId,
    effectiveModel,
    locale === "zh" ? "自动" : "Auto",
  );

  const machineLabel = pinnedHost?.name ?? agent.hostName ?? t("machineAuto");
  const compactDesktopMachineLabel = agent.hostId
    ? machineLabel
    : locale === "zh"
      ? "自动"
      : "Auto";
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
    await switchHost(nextHostId, {
      carrySummary: true,
      onSuccess: () => setOpen(false),
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={`gap-1.5 text-xs font-normal ${
          ultraCompact
            ? "h-9 max-w-[110px] shrink-0 gap-1 px-2"
            : wideCompact
              ? "h-9 max-w-[208px] shrink-0 px-2.5"
              : compact
                ? "h-9 max-w-[168px] shrink-0 px-2"
                : "h-8 max-w-[290px] px-2.5"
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
                : "bg-sky-500"
          }`}
        />
        {!compact ? (
          <>
            {pinnedHost?.icon ? (
              <Icon
                name={pinnedHost.icon}
                className="size-3 shrink-0 text-muted-foreground"
              />
            ) : null}
            <span className="max-w-[76px] shrink-0 truncate text-muted-foreground">
              {compactDesktopMachineLabel}
            </span>
            <span className="text-muted-foreground/60">·</span>
          </>
        ) : null}
        <span className="flex min-w-0 items-center gap-1.5">
          {activeProviderId ? (
            <ConciergeProviderIcon
              providerId={activeProviderId}
              className="size-3.5 shrink-0"
            />
          ) : (
            <Icon name="concierge-cpu" className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 truncate font-medium">
            {conciseModelName}
          </span>
        </span>
        {!compact && quotaBadge ? (
          <Badge
            variant="secondary"
            className="hidden h-4 px-1 text-[10px] font-medium xl:inline-flex"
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
            <Icon name="concierge-server" className="size-4 text-primary" />
            <span>
              {agent.name} ·{" "}
              {locale === "zh" ? "运行机器与模型" : "Runtime & Machine"}
            </span>
          </span>
        }
        description={
          locale === "zh"
            ? "固定执行机器、切换模型预设，换机时自动延续人设与记忆"
            : "Pin execution machine, switch model presets, or migrate context cleanly"
        }
      >
        <ScrollArea className="min-h-0 flex-1">
          <div className="concierge-control-surface space-y-4 px-1.5 pb-4 pt-1">
            <div className="space-y-2.5 rounded-lg border border-border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs font-semibold">
                  {t("machineLabel")}
                </Label>
                {agent.hostId ? (
                  <Pill variant="outline" size="sm">
                    {isPinnedOffline
                      ? locale === "zh"
                        ? "已固定 · 离线"
                        : "Pinned · Offline"
                      : t("machinePinned")}
                  </Pill>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Button
                  type="button"
                  variant={
                    selectedHostValue === AUTO_HOST_VALUE
                      ? "secondary"
                      : "outline"
                  }
                  disabled={hostBusy}
                  className={`h-9 w-full justify-between px-2.5 text-xs ${
                    selectedHostValue === AUTO_HOST_VALUE
                      ? "border-primary/60"
                      : ""
                  }`}
                  onClick={() => setSelectedHostValue(AUTO_HOST_VALUE)}
                >
                  <span className="flex items-center gap-2">
                    <span className="size-2 rounded-full bg-sky-500" />
                    <span>{t("machineAuto")}</span>
                  </span>
                  {selectedHostValue === AUTO_HOST_VALUE ? (
                    <Icon name="Check" className="size-3.5 text-primary" />
                  ) : null}
                </Button>
                {hosts.map((host) => {
                  const online = isHostOnline(host);
                  const selected = selectedHostValue === host.id;
                  return (
                    <Button
                      key={host.id}
                      type="button"
                      variant={selected ? "secondary" : "outline"}
                      disabled={hostBusy}
                      className={`h-9 w-full justify-between px-2.5 text-xs ${
                        selected ? "border-primary/60" : ""
                      }`}
                      onClick={() => setSelectedHostValue(host.id)}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={`size-2 shrink-0 rounded-full ${
                            online ? "bg-emerald-500" : "bg-amber-500"
                          }`}
                        />
                        {host.icon ? (
                          <Icon
                            name={host.icon}
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        ) : null}
                        <span className="truncate">{host.name}</span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          ({online ? host.routeLabel : "offline"})
                        </span>
                      </span>
                      {selected ? (
                        <Icon
                          name="Check"
                          className="size-3.5 shrink-0 text-primary"
                        />
                      ) : null}
                    </Button>
                  );
                })}
              </div>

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
                    <Icon name="concierge-server" className="mr-1.5 size-3.5" />
                    {hostBusy ? t("saving") : t("machineSwitchApply")}
                  </Button>
                </div>
              ) : null}
            </div>

            <Separator />

            <div className="space-y-2.5 rounded-lg border border-border bg-card p-3">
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
                  settings?.costGuardedProviders ?? ["antigravity-cli", "antigravity-pro"]
                }
                autoLabel={
                  locale === "zh" ? "跟随全局默认" : "Global Default"
                }
                fallbackProviderId={settings?.defaultFrontDeskProvider}
                fallbackModel={settings?.defaultFrontDeskModel}
                fallbackSummary={formatModelFallbackSummary(
                  settings?.defaultFrontDeskProvider,
                  settings?.defaultFrontDeskModel,
                )}
                fullWidth
                align="start"
                onChange={(next) =>
                  void modelAction.run(
                    () =>
                      rpc.call("updateAgent", {
                        agentId: agent.id,
                        frontDeskProvider: next.providerId,
                        frontDeskModel: next.model,
                        frontDeskReasoning: next.reasoning,
                      }),
                    {
                      fallbackMessage: "Failed to update front-desk model",
                      onSuccess: onUpdated,
                    },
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

            {onOpenFullConfig ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full justify-between text-xs"
                onClick={() => {
                  setOpen(false);
                  if (compact || wideCompact) {
                    if (jumpTimerRef.current !== null) {
                      window.clearTimeout(jumpTimerRef.current);
                    }
                    jumpTimerRef.current = window.setTimeout(() => {
                      jumpTimerRef.current = null;
                      onOpenFullConfig();
                    }, 240);
                  } else {
                    onOpenFullConfig();
                  }
                }}
              >
                <span>{t("openFullConfig")}</span>
                <Icon name="ChevronRight" className="size-3.5 opacity-70" />
              </Button>
            ) : null}
          </div>
        </ScrollArea>
      </ResponsiveInspector>
    </>
  );
}
