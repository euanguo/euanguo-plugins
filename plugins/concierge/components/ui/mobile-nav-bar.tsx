import { Avatar, AvatarFallback } from "@bb-ui/avatar";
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
import { stripMarkdownForPreview } from "../../lib/domain/markdown-inline.ts";
import type {
  AgentSummaryDto,
  TodaySnapshotDto,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRoute } from "../../lib/ui/subpath.ts";
import { useConciergeLocale } from "./locale-context.tsx";

function activityDotClass(agent: AgentSummaryDto): string {
  if (agent.paused) return "bg-muted-foreground/40";
  switch (agent.activity) {
    case "working":
      return "bg-emerald-500 animate-pulse";
    case "waiting":
      return "bg-amber-500";
    case "error":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}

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
  const todayAttention =
    (counts?.pendingApprovals ?? 0) + (counts?.blockingHumanTasks ?? 0);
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
        {todayAttention > 0 ? (
          <Badge className="concierge-badge-warning absolute right-3 top-1.5 h-4 min-w-4 px-1 text-[10px] leading-none">
            {todayAttention}
          </Badge>
        ) : null}
      </Button>

      <Button
        type="button"
        variant="ghost"
        className={`h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "agent" ? "text-foreground" : "text-muted-foreground"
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

      <Button
        type="button"
        variant="ghost"
        className={`h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          route.view === "routines" ? "text-foreground" : "text-muted-foreground"
        }`}
        onClick={() => onNavigate({ view: "routines" })}
      >
        <Icon name="Clock" className="size-4" />
        <span className="truncate">{t("mobileNavRoutines")}</span>
      </Button>
    </nav>
  );
}

export function MobileAgentsDrawer({
  open,
  onOpenChange,
  agents,
  activeAgentId,
  onSelectAgent,
  onCreateAgent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agents: readonly AgentSummaryDto[];
  activeAgentId?: string | null;
  onSelectAgent: (agentId: string) => void;
  onCreateAgent: () => void;
}) {
  const { locale, t } = useConciergeLocale();
  const liveAgents = agents.filter((a) => !a.archived);

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent
        data-bb-plugin="concierge"
        className="concierge-pb-safe h-auto max-h-[82dvh] px-4 pt-1"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 pb-3 pt-1">
          <div>
            <DrawerTitle className="text-base font-semibold">
              {t("agentsHeading")}
            </DrawerTitle>
            <DrawerDescription className="text-xs text-muted-foreground">
              {locale === "zh"
                ? "选择一位个人助理进入原生对话线程"
                : "Choose an assistant to open its native conversation"}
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
                  className="h-auto min-h-14 w-full justify-start gap-3 px-3 py-2.5 text-left font-normal"
                  onClick={() => {
                    onOpenChange(false);
                    onSelectAgent(agent.id);
                  }}
                >
                  <div className="relative shrink-0">
                    <Avatar className="size-9 text-sm">
                      <AvatarFallback
                        style={{ backgroundColor: agent.avatarColor }}
                        className="text-white"
                      >
                        {agent.avatarEmoji}
                      </AvatarFallback>
                    </Avatar>
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-background ${activityDotClass(agent)}`}
                    />
                  </div>
                  <div className="w-0 min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">
                        {agent.name}
                      </span>
                      <Pill variant="outline" size="sm">
                        {agent.autonomyLevel}
                      </Pill>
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
                    <Badge variant="secondary" className="h-5 shrink-0 px-1.5 text-[11px]">
                      {agent.unreadCount}
                    </Badge>
                  ) : null}
                </Button>
              );
            })}
          </div>
        </ScrollArea>
      </DrawerContent>
    </Drawer>
  );
}
