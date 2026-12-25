import { useMemo } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bb-ui/card";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import { useChannelDetail } from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import { useIsCompactViewport } from "../../hooks/use-steward-viewport.ts";
import type {
  ChannelMessage,
  ChannelRunStepStatus,
} from "../../lib/domain/types.ts";
import { formatRelativeTime } from "../../lib/ui/format.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardAvatar } from "../ui/StewardAvatar.tsx";
import { StewardChannelAvatar } from "../ui/StewardChannelAvatar.tsx";

function stepStatusClass(status: ChannelRunStepStatus): string {
  if (status === "running") {
    return "steward-status-pill steward-status-pill-working";
  }
  if (status === "done") {
    return "steward-status-pill steward-status-pill-done";
  }
  if (status === "failed") {
    return "steward-status-pill border-destructive/40 text-destructive";
  }
  if (status === "stopped") {
    return "steward-status-pill steward-status-pill-canceled";
  }
  return "steward-status-pill steward-status-pill-planned";
}

function senderLabel(
  message: ChannelMessage,
  t: ReturnType<typeof useStewardI18n>["t"],
): string {
  if (message.senderName?.trim()) return message.senderName.trim();
  if (message.senderSlug?.trim()) return message.senderSlug.trim();
  if (message.senderKind === "user") return t("channel.you");
  return t("channel.unknownSender");
}

export function ChannelBridgeView({
  channelId,
}: {
  readonly channelId: string;
}) {
  const { t } = useStewardI18n();
  const navigate = useStewardNavigate();
  const isCompact = useIsCompactViewport();
  const { channel, loading, error, refresh } = useChannelDetail(channelId);

  const memberAvatars = useMemo(
    () =>
      (channel?.members ?? []).map((member) => ({
        id: member.stewardId,
        name: member.stewardName,
        slug: member.stewardSlug,
        avatar: member.stewardAvatar,
      })),
    [channel?.members],
  );

  const memberById = useMemo(() => {
    const map = new Map<string, NonNullable<typeof channel>["members"][number]>();
    for (const member of channel?.members ?? []) {
      map.set(member.stewardId, member);
    }
    return map;
  }, [channel?.members]);

  const handleBack = () => {
    if (isCompact) {
      navigate.back({ view: "chats" });
      return;
    }
    navigate.toChats();
  };

  if (loading && !channel) {
    return (
      <div data-bb-plugin="steward" className="space-y-3 p-6">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (error && !channel) {
    return (
      <div data-bb-plugin="steward" className="p-6">
        <StewardErrorBanner
          title={t("channel.loadError")}
          message={error}
          onRetry={refresh}
        />
      </div>
    );
  }

  if (!channel) {
    return (
      <div
        data-bb-plugin="steward"
        className="flex h-full items-center justify-center p-6"
      >
        <EmptyStatePanel className="max-w-md space-y-3 py-8">
          <div className="mx-auto flex size-10 items-center justify-center rounded-xl border border-border bg-card">
            <Icon
              name="steward-channel"
              className="size-5 text-foreground"
              aria-hidden="true"
            />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              {t("channel.notFound")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("channel.notFoundHint")}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            className="gap-1"
            onClick={handleBack}
          >
            <Icon name="ArrowLeft" className="size-3.5" aria-hidden="true" />
            {t("channel.backToChats")}
          </Button>
        </EmptyStatePanel>
      </div>
    );
  }

  const activeRun = channel.activeRun;
  const messages = channel.messages;

  return (
    <ScrollArea
      className="h-full"
      viewportProps={{
        className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
      }}
    >
      <div
        data-bb-plugin="steward"
        className="steward-control-surface mx-auto max-w-4xl space-y-4 px-3.5 py-4 sm:space-y-5 sm:px-6 sm:py-6"
      >
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-9 shrink-0"
            aria-label={t("nav.back")}
            onClick={handleBack}
          >
            <Icon name="ArrowLeft" className="size-4" aria-hidden="true" />
          </Button>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {t("channel.title")}
            </p>
            <h1 className="truncate text-base font-semibold tracking-tight text-foreground sm:text-lg">
              #{channel.name}
            </h1>
          </div>
          <Badge
            variant="outline"
            className="steward-status-pill steward-status-pill-planned text-[10px]"
          >
            {t(`channel.topology.${channel.topology}`)}
          </Badge>
          {channel.paused ? (
            <Badge
              variant="outline"
              className="steward-status-pill steward-status-pill-paused text-[10px]"
            >
              {t("channel.paused")}
            </Badge>
          ) : null}
        </div>

        <Card>
          <CardContent className="space-y-3 p-4">
            <div className="flex items-start gap-3">
              <StewardChannelAvatar
                channelName={channel.name}
                size={56}
                members={memberAvatars}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-semibold text-foreground">
                    #{channel.name}
                  </span>
                  <Pill variant="outline" size="sm">
                    {t("channel.membersCount", {
                      count: channel.members.length,
                    })}
                  </Pill>
                  <Pill variant="outline" size="sm">
                    {t("channel.maxTurns")}: {channel.maxTurns}
                  </Pill>
                </div>
                <p className="text-xs text-muted-foreground">
                  {channel.description || t("channel.descriptionEmpty")}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {t("channel.subtitle")}
                </p>
              </div>
            </div>

            {channel.paused ? (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                {t("channel.pausedNote")}
              </div>
            ) : null}

            {channel.members.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 border-t border-border/60 pt-3">
                {channel.members.map((member) => {
                  const isLead = channel.leadStewardId === member.stewardId;
                  return (
                    <div
                      key={member.stewardId}
                      className="flex items-center gap-1.5 rounded-md border border-border bg-card/60 px-2 py-1"
                    >
                      <StewardAvatar
                        name={member.stewardName}
                        seed={member.stewardSlug}
                        avatar={member.stewardAvatar}
                        size="xs"
                        status="none"
                        motion="reduced"
                      />
                      <span className="text-xs font-medium text-foreground">
                        {member.stewardName}
                      </span>
                      {member.roleLabel ? (
                        <span className="text-[11px] text-muted-foreground">
                          {member.roleLabel}
                        </span>
                      ) : null}
                      {isLead ? (
                        <span className="rounded bg-primary/15 px-1 py-0.5 text-[10px] font-medium text-primary">
                          {t("channel.leadBadge")}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </CardContent>
        </Card>

        {activeRun ? (
          <Card>
            <CardHeader className="pb-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-sm">
                  {t("channel.activeRun")}
                </CardTitle>
                <div className="flex items-center gap-2">
                  <Badge
                    variant="outline"
                    className="steward-status-pill steward-status-pill-working text-[10px]"
                  >
                    {t("routines.lastStatus.running")}
                  </Badge>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {t("channel.stepProgress", {
                      current: activeRun.currentStep + 1,
                      total: Math.max(activeRun.totalSteps, activeRun.steps.length),
                    })}
                  </span>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-2 p-4 pt-0">
              {activeRun.steps.map((step) => (
                <div
                  key={`${activeRun.id}:${step.stewardId}:${step.phase}:${step.startedAt ?? "pending"}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="text-xs font-medium text-foreground">
                      {step.stewardName}
                    </span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {step.instruction}
                    </span>
                  </div>
                  <Badge
                    variant="outline"
                    className={`${stepStatusClass(step.status)} text-[10px]`}
                  >
                    {step.status}
                  </Badge>
                </div>
              ))}
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm">
                {t("channel.latestMessages")}
              </CardTitle>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {messages.length}
              </span>
            </div>
          </CardHeader>
          <CardContent className="space-y-2.5 p-4 pt-0">
            {messages.length === 0 ? (
              <EmptyStatePanel className="py-6">
                {t("channel.emptyMessages")}
              </EmptyStatePanel>
            ) : (
              messages.map((message) => {
                const member = message.senderStewardId
                  ? memberById.get(message.senderStewardId)
                  : undefined;
                return (
                  <div
                    key={message.id}
                    className="flex items-start gap-2.5 rounded-md border border-border/60 bg-card/50 p-2.5"
                  >
                    {member ? (
                      <StewardAvatar
                        name={member.stewardName}
                        seed={member.stewardSlug}
                        avatar={member.stewardAvatar}
                        size="xs"
                        status="none"
                        motion="reduced"
                      />
                    ) : (
                      <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40 text-muted-foreground">
                        <Icon
                          name={
                            message.senderKind === "handoff"
                              ? "steward-handoff"
                              : message.senderKind === "user"
                                ? "UserRound"
                                : "Terminal"
                          }
                          className="size-3"
                          aria-hidden="true"
                        />
                      </span>
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-medium text-foreground">
                          {senderLabel(message, t)}
                        </span>
                        {message.senderKind === "user" ? (
                          <Pill variant="outline" size="sm">
                            {t("channel.you")}
                          </Pill>
                        ) : null}
                        {message.senderKind === "handoff" ? (
                          <Pill variant="outline" size="sm">
                            {t("channel.handoff")}
                          </Pill>
                        ) : null}
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {formatRelativeTime(message.createdAt)}
                        </span>
                      </div>
                      <p className="text-xs whitespace-pre-wrap break-words text-foreground">
                        {message.body}
                      </p>
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        {channel.handoffItems.length > 0 ? (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">
                {t("channel.handoffItems")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 p-4 pt-0">
              {channel.handoffItems.map((item) => (
                <div
                  key={item.uid}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-2"
                >
                  <span className="truncate text-xs font-medium text-foreground">
                    {item.title}
                  </span>
                  <Badge
                    variant="outline"
                    className="steward-status-pill steward-status-pill-planned text-[10px]"
                  >
                    {t(`state.${item.state}`)}
                  </Badge>
                </div>
              ))}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </ScrollArea>
  );
}
