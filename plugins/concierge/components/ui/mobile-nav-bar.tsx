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
  onNavigate,
  onOpenAgentsDrawer,
}: {
  route: ConciergeRoute;
  counts: TodaySnapshotDto["counts"] | undefined;
  onNavigate: (target: ConciergeRoute) => void;
  onOpenAgentsDrawer: () => void;
}) {
  const { t } = useConciergeLocale();
  const tasksAttention = counts?.tasksNeedsYouCount ?? 0;
  const nowBriefings = counts?.nowBriefings ?? 0;

  return (
    <nav
      aria-label="Concierge mobile navigation"
      className="concierge-pb-safe grid shrink-0 grid-cols-4 border-t border-border bg-background/95 backdrop-blur-sm"
    >
      <Button
        type="button"
        variant="ghost"
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "today" ? "text-foreground" : "text-muted-foreground"
        }`}
        onClick={() => onNavigate({ view: "today" })}
      >
        <Icon
          name="Sun"
          className={`size-4 ${route.view === "today" ? "text-amber-500" : ""}`}
        />
        <span className="truncate">{t("mobileNavToday")}</span>
      </Button>

      <Button
        type="button"
        variant="ghost"
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "tasks" ? "text-foreground" : "text-muted-foreground"
        }`}
        onClick={() => onNavigate({ view: "tasks" })}
      >
        <Icon
          name="ListChecks"
          className={`size-4 ${route.view === "tasks" ? "text-emerald-500" : ""}`}
        />
        <span className="truncate">{t("mobileNavTasks")}</span>
        {tasksAttention > 0 ? (
          <Badge className="concierge-badge-warning absolute right-3 top-1.5 h-4 min-w-4 px-1 text-[10px] leading-none">
            {tasksAttention}
          </Badge>
        ) : null}
      </Button>

      <Button
        type="button"
        variant="ghost"
        className={`h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "agent" || route.view === "channel"
            ? "text-foreground"
            : "text-muted-foreground"
        }`}
        onClick={onOpenAgentsDrawer}
      >
        <Icon name="MessageSquare" className="size-4" />
        <span className="truncate">{t("mobileNavAssistants")}</span>
      </Button>

      <Button
        type="button"
        variant="ghost"
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "briefings"
            ? "text-foreground"
            : "text-muted-foreground"
        }`}
        onClick={() => onNavigate({ view: "briefings" })}
      >
        <Icon
          name="Newspaper"
          className={`size-4 ${route.view === "briefings" ? "text-sky-500" : ""}`}
        />
        <span className="truncate">{t("mobileNavBriefings")}</span>
        {nowBriefings > 0 ? (
          <Badge className="concierge-badge-info absolute right-3 top-1.5 h-4 min-w-4 px-1 text-[10px] leading-none">
            {nowBriefings}
          </Badge>
        ) : null}
      </Button>
    </nav>
  );
}

export function MobileAgentsDrawer({
  open,
  onOpenChange,
  agents,
  channels = [],
  activeAgentId,
  activeChannelId,
  onSelectAgent,
  onSelectChannel,
  onNavigate,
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
  onNavigate?: (target: ConciergeRoute) => void;
  onCreateAgent: () => void;
  onCreateChannel?: () => void;
}) {
  const { locale, t } = useConciergeLocale();
  const liveAgents = agents.filter((a) => !a.archived);

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent
        data-bb-plugin="concierge"
        className="concierge-pb-safe h-auto max-h-[84dvh] px-4 pt-1"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 pb-3 pt-1">
          <div>
            <DrawerTitle className="text-base font-semibold">
              {t("agentsHeading")}
            </DrawerTitle>
            <DrawerDescription className="text-xs text-muted-foreground">
              {locale === "zh"
                ? "选择助理、协同频道，或进入巡检日历与用量统计"
                : "Choose an assistant, #channel, schedule calendar, or usage stats"}
            </DrawerDescription>
          </div>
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
        </div>

        {onNavigate ? (
          <div className="grid shrink-0 grid-cols-2 gap-2 pt-2.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 justify-start gap-2 text-xs"
              onClick={() => {
                onOpenChange(false);
                onNavigate({ view: "routines" });
              }}
            >
              <Icon name="Calendar" className="size-3.5 text-muted-foreground" />
              {t("navRoutines")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 justify-start gap-2 text-xs"
              onClick={() => {
                onOpenChange(false);
                onNavigate({ view: "usage" });
              }}
            >
              <Icon name="BarChart3" className="size-3.5 text-muted-foreground" />
              {t("navUsage")}
            </Button>
          </div>
        ) : null}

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
                      {stripMarkdownForPreview(
                        agent.lastMessagePreview || agent.roleTitle,
                      )}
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
