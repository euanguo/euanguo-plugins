import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@bb-ui/drawer";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { stripMarkdownForPreview } from "../../lib/domain/markdown-inline.ts";
import type {
  AgentSummaryDto,
  ChannelSummaryDto,
  TodaySnapshotDto,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRoute } from "../../lib/ui/subpath.ts";
import { ChannelCover } from "../channels/channel-view.tsx";
import { AgentLiveAvatar } from "./concierge-avatar.tsx";
import { useConciergeLocale } from "./locale-context.tsx";

export function MobileNavBar({
  route,
  counts,
  unreadChatsCount = 0,
  consoleAlert = false,
  onNavigate,
}: {
  route: ConciergeRoute;
  counts: TodaySnapshotDto["counts"] | undefined;
  unreadChatsCount?: number;
  consoleAlert?: boolean;
  onNavigate: (target: ConciergeRoute) => void;
}) {
  const { t } = useConciergeLocale();
  const needsYouCount = counts?.tasksNeedsYouCount ?? 0;
  const nowBriefings = counts?.nowBriefings ?? 0;
  const inboxBadgeCount = needsYouCount > 0 ? needsYouCount : nowBriefings;
  const inboxIsUrgent = needsYouCount > 0;

  return (
    <nav
      aria-label="Concierge mobile navigation"
      className="concierge-pb-safe grid shrink-0 grid-cols-4 border-t border-border bg-background/95 backdrop-blur-sm"
    >
      <Button
        type="button"
        variant="ghost"
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "chats" ? "text-foreground" : "text-muted-foreground"
        }`}
        onClick={() => onNavigate({ view: "chats" })}
      >
        <span className="relative inline-flex items-center justify-center">
          <Icon
            name="MessageSquare"
            className={`size-4 ${route.view === "chats" ? "text-primary" : ""}`}
          />
          {unreadChatsCount > 0 ? (
            <Badge
              variant="secondary"
              className="absolute -right-3 -top-1.5 h-4 min-w-4 px-1 text-[10px] leading-none"
            >
              {unreadChatsCount}
            </Badge>
          ) : null}
        </span>
        <span className="truncate">{t("navChats")}</span>
      </Button>

      <Button
        type="button"
        variant="ghost"
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "inbox" ? "text-foreground" : "text-muted-foreground"
        }`}
        onClick={() => onNavigate({ view: "inbox", tab: "needs_you" })}
      >
        <span className="relative inline-flex items-center justify-center">
          <Icon
            name="concierge-inbox"
            className={`size-4 ${route.view === "inbox" ? "text-amber-500" : ""}`}
          />
          {inboxBadgeCount > 0 ? (
            <Badge
              className={`absolute -right-3 -top-1.5 h-4 min-w-4 px-1 text-[10px] leading-none ${
                inboxIsUrgent
                  ? "concierge-badge-warning"
                  : "concierge-badge-info"
              }`}
            >
              {inboxBadgeCount}
            </Badge>
          ) : null}
        </span>
        <span className="truncate">{t("navInbox")}</span>
      </Button>

      <Button
        type="button"
        variant="ghost"
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "routines"
            ? "text-foreground"
            : "text-muted-foreground"
        }`}
        onClick={() => onNavigate({ view: "routines", tab: "schedules" })}
      >
        <Icon
          name="Clock"
          className={`size-4 ${route.view === "routines" ? "text-sky-500" : ""}`}
        />
        <span className="truncate">{t("navRoutines")}</span>
      </Button>

      <Button
        type="button"
        variant="ghost"
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "console"
            ? "text-foreground"
            : "text-muted-foreground"
        }`}
        onClick={() => onNavigate({ view: "console" })}
      >
        <span className="relative inline-flex items-center justify-center">
          <Icon
            name="concierge-bar-chart-3"
            className={`size-4 ${route.view === "console" ? "text-emerald-500" : ""}`}
          />
          {consoleAlert ? (
            <span className="absolute -right-1.5 -top-0.5 size-2 rounded-full bg-amber-500" />
          ) : null}
        </span>
        <span className="truncate">{t("navConsole")}</span>
      </Button>
    </nav>
  );
}

export function QuickSwitchDrawer({
  open,
  onOpenChange,
  agents,
  channels = [],
  activeAgentId,
  activeChannelId,
  onSelectAgent,
  onSelectChannel,
  onCreateAgent,
  onCreateChannel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agents: readonly AgentSummaryDto[];
  channels?: readonly ChannelSummaryDto[];
  activeAgentId?: string | null;
  activeChannelId?: string | null;
  onSelectAgent: (agentId: string) => void;
  onSelectChannel?: (channelId: string) => void;
  onCreateAgent: () => void;
  onCreateChannel?: () => void;
}) {
  const { locale, t } = useConciergeLocale();
  const liveAgents = agents.filter((a) => !a.archived);

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent
        data-bb-plugin="concierge"
        className="concierge-solid-sheet concierge-pb-safe h-auto max-h-[82dvh] px-4 pt-1"
      >
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border/70 pb-3 pt-1">
          <div className="min-w-0 flex-1 space-y-0.5">
            <DrawerTitle className="text-base font-semibold">
              {t("switchAssistant")}
            </DrawerTitle>
            <DrawerDescription className="text-xs text-muted-foreground">
              {locale === "zh"
                ? "切换当前对话的助理或协同频道"
                : "Jump directly to another assistant or #channel"}
            </DrawerDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-9 gap-1.5"
              onClick={() => {
                onOpenChange(false);
                onCreateAgent();
              }}
            >
              <Icon name="Plus" className="size-3.5" />
              {t("newAgent")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 rounded-full"
              aria-label="Close"
              onClick={() => onOpenChange(false)}
            >
              <Icon name="X" className="size-4" />
            </Button>
          </div>
        </div>

        <ScrollArea className="mt-2 min-h-0 flex-1">
          <div className="space-y-1.5 pb-4">
            {liveAgents.map((agent) => {
              const selected = activeAgentId === agent.id;
              const urgent = agent.pendingApprovals + agent.pendingHumanTasks;
              return (
                <Button
                  key={agent.id}
                  type="button"
                  variant={selected ? "secondary" : "ghost"}
                  className="h-auto min-h-14 w-full justify-start gap-3 px-3 py-2 text-left font-normal"
                  onClick={() => {
                    onOpenChange(false);
                    onSelectAgent(agent.id);
                  }}
                >
                  <AgentLiveAvatar agent={agent} size="md" live={false} />
                  <div className="w-0 min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">
                        {agent.name}
                      </span>
                      <Pill variant="outline" size="sm">
                        {agent.autonomyLevel}
                      </Pill>
                      {agent.hostId ? (
                        <Pill
                          variant="outline"
                          size="sm"
                          className={
                            agent.hostOnline === false
                              ? "border-amber-500/50 text-amber-600 dark:text-amber-300"
                              : "text-muted-foreground"
                          }
                        >
                          <span
                            className={`mr-1 inline-block size-1.5 rounded-full ${
                              agent.hostOnline === false
                                ? "bg-amber-500"
                                : "bg-emerald-500"
                            }`}
                          />
                          {agent.hostName ?? t("machinePinned")}
                        </Pill>
                      ) : null}
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {(() => {
                        const cleaned = stripMarkdownForPreview(
                          agent.lastMessagePreview || "",
                        )
                          .replace(/https?:\/\/\S+/giu, "")
                          .trim();
                        return cleaned || agent.roleTitle;
                      })()}
                    </p>
                  </div>
                  {urgent > 0 ? (
                    <Badge className="concierge-badge-warning h-5 shrink-0 px-1.5 text-[11px]">
                      {urgent}
                    </Badge>
                  ) : agent.unreadCount > 0 ? (
                    <Badge
                      variant="secondary"
                      className="h-5 shrink-0 px-1.5 text-[11px]"
                    >
                      {agent.unreadCount}
                    </Badge>
                  ) : null}
                </Button>
              );
            })}

            {onSelectChannel ? (
              <>
                <Separator className="my-2" />
                <div className="flex items-center justify-between px-1 pb-1">
                  <span className="text-xs font-semibold text-muted-foreground">
                    # {t("channelsHeading")}
                  </span>
                  {onCreateChannel ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs"
                      onClick={() => {
                        onOpenChange(false);
                        onCreateChannel();
                      }}
                    >
                      <Icon name="Plus" className="size-3" />
                      {t("newChannel")}
                    </Button>
                  ) : null}
                </div>
                {channels.length === 0 ? (
                  <p className="px-2 py-2 text-xs text-muted-foreground">
                    {locale === "zh"
                      ? "暂无协同频道，点击「新建频道」发起群组协作"
                      : "No #channels yet — click New Channel to collaborate"}
                  </p>
                ) : null}
                {channels.map((ch) => (
                  <Button
                    key={ch.id}
                    type="button"
                    variant={activeChannelId === ch.id ? "secondary" : "ghost"}
                    className="h-auto min-h-12 w-full justify-start gap-3 px-3 py-2 text-left font-normal"
                    onClick={() => {
                      onOpenChange(false);
                      onSelectChannel(ch.id);
                    }}
                  >
                    <ChannelCover seed={ch.coverSeed} size={28} />
                    <div className="w-0 min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">#{ch.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {ch.lastMessagePreview ||
                          `${ch.memberCount} ${locale === "zh" ? "成员" : "members"}`}
                      </p>
                    </div>
                    {ch.openTasksCount > 0 ? (
                      <Badge variant="outline" className="h-5 text-[10px]">
                        {ch.openTasksCount}
                      </Badge>
                    ) : null}
                  </Button>
                ))}
              </>
            ) : null}
          </div>
        </ScrollArea>
      </DrawerContent>
    </Drawer>
  );
}
