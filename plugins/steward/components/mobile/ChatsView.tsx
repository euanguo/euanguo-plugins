import { useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import {
  useChannelsList,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type { ChannelDetail, StewardSummaryView } from "../../lib/domain/types.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { pushNavSource } from "../../lib/ui/nav-history.ts";
import { NewChannelDialog } from "../create/NewChannelDialog.tsx";
import { NewStewardDialog } from "../create/NewStewardDialog.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { resolveAvatarStatus, StewardAvatar } from "../ui/StewardAvatar.tsx";
import { StewardChannelAvatar } from "../ui/StewardChannelAvatar.tsx";
import { QuickSwitchDrawer } from "./QuickSwitchDrawer.tsx";

function sortForChats(entries: readonly StewardSummaryView[]): StewardSummaryView[] {
  return [...entries].sort((a, b) => {
    if (a.now.needsYouCount !== b.now.needsYouCount) {
      return b.now.needsYouCount - a.now.needsYouCount;
    }
    const aWorking = a.now.activeChatCount > 0 && !a.steward.paused ? 1 : 0;
    const bWorking = b.now.activeChatCount > 0 && !b.steward.paused ? 1 : 0;
    if (aWorking !== bWorking) return bWorking - aWorking;
    if (a.now.unseenCount !== b.now.unseenCount) {
      return b.now.unseenCount - a.now.unseenCount;
    }
    return a.steward.name.localeCompare(b.steward.name);
  });
}

function sortChannels(channels: readonly ChannelDetail[]): ChannelDetail[] {
  return [...channels].sort((a, b) => {
    const aRunning = a.activeRun?.status === "running" ? 1 : 0;
    const bRunning = b.activeRun?.status === "running" ? 1 : 0;
    if (aRunning !== bRunning) return bRunning - aRunning;
    const aActive = a.activeRun ? 1 : 0;
    const bActive = b.activeRun ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return a.name.localeCompare(b.name);
  });
}

export function ChatsView({
  needsYouCount: needsYouCountProp,
}: {
  readonly needsYouCount?: number;
}) {
  const { t } = useStewardI18n();
  const navigate = useStewardNavigate();
  const {
    stewards,
    loading: stewardsLoading,
    error: stewardsError,
    refresh: refreshStewards,
  } = useStewardsList();
  const {
    channels,
    loading: channelsLoading,
    error: channelsError,
    refresh: refreshChannels,
  } = useChannelsList();

  const [newStewardOpen, setNewStewardOpen] = useState(false);
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [quickSwitchOpen, setQuickSwitchOpen] = useState(false);

  const needsYouCount =
    needsYouCountProp ??
    stewards.reduce((sum, entry) => sum + entry.now.needsYouCount, 0);

  const sortedStewards = useMemo(() => sortForChats(stewards), [stewards]);
  const sortedChannels = useMemo(() => sortChannels(channels), [channels]);

  const loading =
    (stewardsLoading || channelsLoading) &&
    stewards.length === 0 &&
    channels.length === 0;
  const loadError =
    stewards.length === 0 && channels.length === 0
      ? stewardsError ?? channelsError
      : null;

  const refresh = () => {
    refreshStewards();
    refreshChannels();
  };

  return (
    <div
      data-bb-plugin="steward"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <header className="sticky top-0 z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-background/95 px-3.5 py-2.5 backdrop-blur-sm">
        <div className="min-w-0">
          <h1 className="text-base font-semibold tracking-tight text-foreground">
            Steward
          </h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {t("mobile.chatsSubtitle")}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-9 shrink-0"
            aria-label={t("mobile.quickJump")}
            onClick={() => setQuickSwitchOpen(true)}
          >
            <Icon name="Layers" className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 gap-1 px-2 text-[11px] sm:px-2.5 sm:text-xs"
            onClick={() => setNewChannelOpen(true)}
          >
            <Icon name="steward-hash" className="size-3.5" aria-hidden="true" />
            <span>{t("nav.newChannel")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-9 gap-1 px-2 text-[11px] sm:px-2.5 sm:text-xs"
            onClick={() => setNewStewardOpen(true)}
          >
            <Icon name="Plus" className="size-3.5" aria-hidden="true" />
            <span>{t("nav.newSteward")}</span>
          </Button>
        </div>
      </header>

      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{
          className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
        }}
      >
        <div className="steward-control-surface mx-auto max-w-3xl space-y-4 px-3.5 py-4">
          {needsYouCount > 0 ? (
            <Button
              type="button"
              variant="outline"
              className="h-auto w-full justify-between gap-3 whitespace-normal border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-left font-normal hover:bg-amber-500/15"
              onClick={() => navigate.toInbox("needs_you")}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Icon
                  name="AlertTriangle"
                  className="size-4 shrink-0 text-amber-500"
                  aria-hidden="true"
                />
                <span className="min-w-0 space-y-0.5">
                  <span className="block text-xs font-semibold text-foreground">
                    {t("mobile.needsYouBanner", { count: needsYouCount })}
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    {t("mobile.needsYouBannerHint")}
                  </span>
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <Badge className="steward-status-pill steward-status-pill-needs_you h-5 px-1.5 text-[10px] tabular-nums">
                  {needsYouCount}
                </Badge>
                <Icon
                  name="ArrowRight"
                  className="size-3.5 text-muted-foreground"
                  aria-hidden="true"
                />
              </span>
            </Button>
          ) : null}

          {loading ? (
            <div className="space-y-2">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : loadError ? (
            <StewardErrorBanner
              title={t("common.error")}
              message={loadError}
              onRetry={refresh}
            />
          ) : (
            <>
              <section className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {t("mobile.stewardsSection")}
                  </h2>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {sortedStewards.length}
                  </span>
                </div>
                {sortedStewards.length === 0 ? (
                  <EmptyStatePanel className="space-y-2 py-6">
                    <p className="text-sm font-medium text-foreground">
                      {t("sidebar.noStewards")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("mobile.noStewards")}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      className="gap-1"
                      onClick={() => setNewStewardOpen(true)}
                    >
                      <Icon name="Plus" className="size-3.5" aria-hidden="true" />
                      {t("inbox.noStewardsCta")}
                    </Button>
                  </EmptyStatePanel>
                ) : (
                  <div className="space-y-1.5">
                    {sortedStewards.map(({ steward, now }) => (
                      <Button
                        key={steward.id}
                        type="button"
                        variant="ghost"
                        className="h-auto min-h-14 w-full justify-start gap-3 rounded-lg border border-border/60 bg-card/40 px-3 py-2.5 text-left font-normal hover:bg-accent/50"
                        onClick={() => {
                          pushNavSource({ view: "chats" });
                          navigate.toSteward(steward.slug);
                        }}
                      >
                        <StewardAvatar
                          name={steward.name}
                          seed={steward.slug}
                          avatar={steward.avatar}
                          symbol={steward.avatarSymbol ?? null}
                          color={steward.avatarColor ?? null}
                          size="md"
                          status={resolveAvatarStatus({
                            needsYouCount: now.needsYouCount,
                            activeChatCount: now.activeChatCount,
                            paused: steward.paused,
                          })}
                          motion="reduced"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {steward.name}
                            </span>
                            {steward.paused ? (
                              <Pill variant="outline" size="sm">
                                {t("steward.paused")}
                              </Pill>
                            ) : now.needsYouCount > 0 ? (
                              <Pill variant="outline" size="sm">
                                {t("state.needs_you")}
                              </Pill>
                            ) : now.activeChatCount > 0 ? (
                              <Pill variant="outline" size="sm">
                                {t("state.working")}
                              </Pill>
                            ) : null}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                            {now.headline === "All clear" ? t("items.allClear") : now.headline || steward.tagline}
                          </span>
                        </span>
                        {now.needsYouCount > 0 ? (
                          <Badge className="steward-status-pill steward-status-pill-needs_you h-5 shrink-0 px-1.5 text-[10px] tabular-nums">
                            {now.needsYouCount}
                          </Badge>
                        ) : now.unseenCount > 0 ? (
                          <Badge
                            variant="secondary"
                            className="h-5 shrink-0 px-1.5 text-[10px] tabular-nums"
                          >
                            {now.unseenCount}
                          </Badge>
                        ) : (
                          <Icon
                            name="ChevronRight"
                            className="size-4 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        )}
                      </Button>
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {t("mobile.channelsSection")}
                  </h2>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {sortedChannels.length}
                  </span>
                </div>
                {sortedChannels.length === 0 ? (
                  <EmptyStatePanel className="space-y-2 py-6">
                    <p className="text-sm font-medium text-foreground">
                      {t("sidebar.channelsEmpty")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("mobile.noChannels")}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="gap-1"
                      disabled={stewards.length === 0}
                      onClick={() => setNewChannelOpen(true)}
                    >
                      <Icon
                        name="steward-hash"
                        className="size-3.5"
                        aria-hidden="true"
                      />
                      {t("nav.newChannel")}
                    </Button>
                  </EmptyStatePanel>
                ) : (
                  <div className="space-y-1.5">
                    {sortedChannels.map((channel) => {
                      const running = channel.activeRun?.status === "running";
                      return (
                        <Button
                          key={channel.id}
                          type="button"
                          variant="ghost"
                          className="h-auto min-h-14 w-full justify-start gap-3 rounded-lg border border-border/60 bg-card/40 px-3 py-2.5 text-left font-normal hover:bg-accent/50"
                          onClick={() => {
                            pushNavSource({ view: "chats" });
                            navigate.toChannel(channel.id);
                          }}
                        >
                          <StewardChannelAvatar
                            channelName={channel.name}
                            size={32}
                            members={channel.members.map((member) => ({
                              id: member.stewardId,
                              name: member.stewardName,
                              slug: member.stewardSlug,
                              avatar: member.stewardAvatar,
                            }))}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                #{channel.name}
                              </span>
                              {running ? (
                                <span
                                  className="steward-status-dot-working size-1.5 shrink-0 rounded-full motion-safe:animate-pulse"
                                  aria-hidden="true"
                                />
                              ) : null}
                              {channel.paused ? (
                                <Pill variant="outline" size="sm">
                                  {t("channel.paused")}
                                </Pill>
                              ) : null}
                            </span>
                            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Pill variant="outline" size="sm">
                                {t(`channel.topology.${channel.topology}`)}
                              </Pill>
                              <span className="truncate">
                                {t("channel.membersCount", {
                                  count: channel.members.length,
                                })}
                                {channel.lastMessagePreview
                                  ? ` · ${channel.lastMessagePreview}`
                                  : ""}
                              </span>
                            </span>
                          </span>
                          {running ? (
                            <Badge
                              variant="outline"
                              className="steward-status-pill steward-status-pill-working h-5 shrink-0 px-1.5 text-[10px]"
                            >
                              {t("mobile.running")}
                            </Badge>
                          ) : (
                            <Icon
                              name="ChevronRight"
                              className="size-4 shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                          )}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </ScrollArea>

      <NewStewardDialog
        open={newStewardOpen}
        onOpenChange={setNewStewardOpen}
      />
      <NewChannelDialog
        open={newChannelOpen}
        onOpenChange={setNewChannelOpen}
        stewards={stewards}
        onCreated={(channel) => navigate.toChannel(channel.id)}
      />
      <QuickSwitchDrawer
        open={quickSwitchOpen}
        onOpenChange={setQuickSwitchOpen}
        activeRoute={{ view: "chats" }}
      />
    </div>
  );
}
