import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { Skeleton } from "@bb-ui/skeleton";
import {
  useChannelsList,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import { resolveAvatarStatus, StewardAvatar } from "../ui/StewardAvatar.tsx";
import { StewardChannelAvatar } from "../ui/StewardChannelAvatar.tsx";
import {
  isStewardTopLevelRoute,
  type StewardAppRoute,
} from "../../lib/ui/route.ts";
import { attachWindowEscapeGuard } from "../../lib/ui/escape-guard.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";

export interface QuickSwitchDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly activeRoute: StewardAppRoute;
}

export function QuickSwitchDrawer({
  open,
  onOpenChange,
  activeRoute,
}: QuickSwitchDrawerProps) {
  const { t } = useStewardI18n();
  const navigate = useStewardNavigate();
  const { stewards, loading: stewardsLoading } = useStewardsList();
  const { channels, loading: channelsLoading } = useChannelsList({
    pauseWhenHidden: false,
  });
  const [query, setQuery] = useState("");
  const dialogContentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return attachWindowEscapeGuard(
      () => dialogContentRef.current,
      () => onOpenChange(false),
    );
  }, [open, onOpenChange]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredStewards = useMemo(() => {
    if (!normalizedQuery) return stewards;
    return stewards.filter(({ steward, now }) => {
      const hay = `${steward.name}\n${steward.tagline}\n${steward.folderName ?? ""}\n${now.headline}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [stewards, normalizedQuery]);

  const filteredChannels = useMemo(() => {
    if (!normalizedQuery) return channels;
    return channels.filter((channel) => {
      const hay = `${channel.name}\n${channel.description}\n${channel.lastMessagePreview ?? ""}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [channels, normalizedQuery]);

  const globalViews: readonly {
    readonly id: "chats" | "inbox" | "routines" | "console";
    readonly label: string;
    readonly icon: "MessageSquare" | "steward-inbox" | "steward-routines" | "steward-console";
    readonly active: boolean;
    readonly go: () => void;
  }[] = [
    {
      id: "chats",
      label: t("nav.chats"),
      icon: "MessageSquare",
      active: activeRoute.view === "chats",
      go: () => navigate.toChats(),
    },
    {
      id: "inbox",
      label: t("nav.inbox"),
      icon: "steward-inbox",
      active: activeRoute.view === "inbox",
      go: () => navigate.toInbox("needs_you"),
    },
    {
      id: "routines",
      label: t("nav.routines"),
      icon: "steward-routines",
      active: activeRoute.view === "routines",
      go: () => navigate.toRoutines("list"),
    },
    {
      id: "console",
      label: t("nav.console"),
      icon: "steward-console",
      active: activeRoute.view === "console",
      go: () => navigate.toConsole(),
    },
  ];

  const activeStewardSlug =
    activeRoute.view === "steward" ? activeRoute.slug : null;
  const activeChannelId =
    activeRoute.view === "channel" ? activeRoute.channelId : null;
  const hasTopLevelActive = isStewardTopLevelRoute(activeRoute);

  const viewActive = (view: StewardAppRoute["view"]) =>
    hasTopLevelActive && activeRoute.view === view;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
    >
      <DialogContent
        ref={dialogContentRef}
        data-bb-plugin="steward"
        className="steward-control-surface steward-solid-sheet flex max-h-[85dvh] max-w-md flex-col overflow-hidden p-0"
      >
        <div className="shrink-0 space-y-3 border-b border-border/70 px-4 pt-4 pb-3">
          <DialogHeader className="space-y-1 text-left">
            <DialogTitle className="text-base font-semibold">
              {t("mobile.quickSwitchTitle")}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {t("mobile.quickSwitchDesc")}
            </DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Icon
              name="Search"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={query}
              maxLength={200}
              aria-label={t("mobile.quickSwitchSearch")}
              placeholder={t("mobile.quickSwitchSearch")}
              className="h-9 pl-8 text-xs"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>

        <ScrollArea
          className="min-h-0 flex-1"
          viewportProps={{
            className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
          }}
        >
          <div className="steward-pb-safe space-y-3 px-3 pt-3">
            <div className="space-y-1.5">
              <p className="px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {t("mobile.quickSwitchGlobal")}
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {globalViews.map((view) => (
                  <Button
                    key={view.id}
                    type="button"
                    variant={viewActive(view.id) ? "secondary" : "ghost"}
                    className="h-10 justify-start gap-2 px-2.5 text-xs font-medium"
                    onClick={() => {
                      onOpenChange(false);
                      view.go();
                    }}
                  >
                    <Icon
                      name={view.icon}
                      className="size-4 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="truncate">{view.label}</span>
                  </Button>
                ))}
              </div>
            </div>

            <Separator />

            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-1">
                <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  {t("mobile.stewardsSection")}
                </p>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {filteredStewards.length}
                </span>
              </div>
              {stewardsLoading && stewards.length === 0 ? (
                <div className="space-y-1.5">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : filteredStewards.length === 0 ? (
                <p className="px-2 py-2 text-xs text-muted-foreground">
                  {normalizedQuery
                    ? t("mobile.quickSwitchEmpty")
                    : t("mobile.noStewards")}
                </p>
              ) : (
                <div className="space-y-1">
                  {filteredStewards.map(({ steward, now }) => {
                    const selected = activeStewardSlug === steward.slug;
                    return (
                      <Button
                        key={steward.id}
                        type="button"
                        variant={selected ? "secondary" : "ghost"}
                        className="h-auto min-h-12 w-full justify-start gap-2.5 px-2.5 py-2 text-left font-normal"
                        onClick={() => {
                          onOpenChange(false);
                          navigate.toSteward(steward.slug);
                        }}
                      >
                        <StewardAvatar
                          name={steward.name}
                          seed={steward.slug}
                          avatar={steward.avatar}
                          symbol={steward.avatarSymbol ?? null}
                          color={steward.avatarColor ?? null}
                          size="sm"
                          status={resolveAvatarStatus({
                            needsYouCount: now.needsYouCount,
                            activeChatCount: now.activeChatCount,
                            paused: steward.paused,
                          })}
                          motion="reduced"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">
                            {steward.name}
                          </span>
                          <span className="block truncate text-[11px] text-muted-foreground">
                            {now.headline || steward.tagline}
                          </span>
                        </span>
                        {now.needsYouCount > 0 ? (
                          <Badge className="steward-status-pill steward-status-pill-needs_you h-5 shrink-0 px-1.5 text-[10px] tabular-nums">
                            {now.needsYouCount}
                          </Badge>
                        ) : null}
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>

            <Separator />

            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-1">
                <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  {t("mobile.channelsSection")}
                </p>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {filteredChannels.length}
                </span>
              </div>
              {channelsLoading && channels.length === 0 ? (
                <div className="space-y-1.5">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : filteredChannels.length === 0 ? (
                <p className="px-2 py-2 text-xs text-muted-foreground">
                  {normalizedQuery
                    ? t("mobile.quickSwitchEmpty")
                    : t("mobile.noChannels")}
                </p>
              ) : (
                <div className="space-y-1">
                  {filteredChannels.map((channel) => {
                    const selected = activeChannelId === channel.id;
                    const running = channel.activeRun?.status === "running";
                    return (
                      <Button
                        key={channel.id}
                        type="button"
                        variant={selected ? "secondary" : "ghost"}
                        className="h-auto min-h-12 w-full justify-start gap-2.5 px-2.5 py-2 text-left font-normal"
                        onClick={() => {
                          onOpenChange(false);
                          navigate.toChannel(channel.id);
                        }}
                      >
                        <StewardChannelAvatar
                          channelName={channel.name}
                          size={28}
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
                          </span>
                          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <Pill variant="outline" size="sm">
                              {t(`channel.topology.${channel.topology}`)}
                            </Pill>
                            <span className="truncate">
                              {channel.lastMessagePreview ||
                                t("channel.membersCount", {
                                  count: channel.members.length,
                                })}
                            </span>
                          </span>
                        </span>
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
