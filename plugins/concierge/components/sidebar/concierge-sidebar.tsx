import { useMemo, useState } from "react";
import {
  type PluginNavPanelProps,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import {
  ActionMenuItem,
  ActionMenuSeparator,
  type ActionMenuSurface,
} from "@bb-ui/action-menu-items";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_ROW_ACTION_SIZE_CLASS } from "@bb-ui/coarse-pointer-sizing";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@bb-ui/context-menu";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import {
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "@bb-ui/hover-reveal";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { RenameDialog } from "@bb-ui/rename-dialog";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { Skeleton } from "@bb-ui/skeleton";
import {
  useAsyncAction,
  useConciergeNavigate,
  useConciergePrefetch,
  useConciergeWorkspace,
} from "../../hooks/index.ts";
import { stripMarkdownForPreview } from "../../lib/domain/markdown-inline.ts";
import type { AgentSummaryDto } from "../../lib/schemas/concierge.ts";
import { parseConciergeSubPath } from "../../lib/ui/subpath.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { ChannelCover } from "../channels/channel-view.tsx";
import { NewChannelDialog } from "../channels/new-channel-dialog.tsx";
import { AgentLiveAvatar } from "../ui/concierge-avatar.tsx";
import {
  ConciergeLocaleProvider,
  useConciergeLocale,
} from "../ui/locale-context.tsx";
import { Z_MENU } from "../ui/overlay-layers.ts";
import { NewAgentDialog } from "./new-agent-dialog.tsx";

function SidebarContent({ subPath }: PluginNavPanelProps) {
  const { data, loading, refresh } = useConciergeWorkspace();
  const prefetch = useConciergePrefetch();
  const rpc = useRpc<ConciergeRpcContract>();
  const nav = useConciergeNavigate();
  const isCompact = useIsCompactViewport();
  const route = parseConciergeSubPath(subPath);
  const { locale, t } = useConciergeLocale();

  const [newOpen, setNewOpen] = useState(false);
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<AgentSummaryDto | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<AgentSummaryDto | null>(null);

  const renameAction = useAsyncAction();
  const deleteAction = useAsyncAction();
  const quickAction = useAsyncAction();

  const liveAgents = useMemo(
    () => (data?.agents ?? []).filter((a) => !a.archived),
    [data?.agents],
  );
  const channels = data?.channels ?? [];
  const sections = data?.sections ?? [];
  const counts = data?.todayCounts;
  const inboxAttention = counts?.tasksNeedsYouCount ?? 0;
  const nowBriefings = counts?.nowBriefings ?? 0;
  const inboxBadgeCount = inboxAttention > 0 ? inboxAttention : nowBriefings;
  const inboxIsUrgent = inboxAttention > 0;
  const consoleAlert =
    Boolean(data?.settings.globalPaused) ||
    liveAgents.some((a) => Boolean(a.hostId) && a.hostOnline === false);

  async function togglePauseAll() {
    if (!data) return;
    await quickAction.run(
      () =>
        rpc.call("setEmergencyPause", {
          paused: !data.settings.globalPaused,
        }),
      {
        fallbackMessage: "Failed to update pause state",
        onSuccess: refresh,
      },
    );
  }

  async function handleRenameSubmit() {
    if (!renameTarget || !renameValue.trim()) return;
    const target = renameTarget;
    await renameAction.run(
      () =>
        rpc.call("updateAgent", {
          agentId: target.id,
          name: renameValue.trim(),
        }),
      {
        fallbackMessage: "Failed to rename assistant",
        onSuccess: () => {
          setRenameTarget(null);
          refresh();
        },
      },
    );
  }

  async function handleDeleteConfirm() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    await deleteAction.run(
      () => rpc.call("deleteAgent", { agentId: target.id }),
      {
        fallbackMessage: "Failed to delete assistant",
        onSuccess: () => {
          if (route.view === "agent" && route.agentId === target.id) {
            if (isCompact) {
              nav.toChats();
            } else {
              nav.toInbox("needs_you");
            }
          }
          setDeleteTarget(null);
          refresh();
        },
      },
    );
  }

  if (loading && !data) {
    return (
      <DelayedLoading>
        <div className="space-y-3 p-3">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Separator />
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </div>
      </DelayedLoading>
    );
  }

  const ungrouped = liveAgents.filter(
    (a) => !a.sectionId || !sections.some((s) => s.id === a.sectionId),
  );

  const renderAgentMenuItems = (
    agent: AgentSummaryDto,
    surface: ActionMenuSurface,
  ) => (
    <>
      <ActionMenuItem
        surface={surface}
        icon="Edit"
        onSelect={() => {
          setRenameTarget(agent);
          setRenameValue(agent.name);
        }}
      >
        {t("rename")}
      </ActionMenuItem>
      <ActionMenuItem
        surface={surface}
        icon="Pin"
        onSelect={() =>
          void quickAction.run(
            () =>
              rpc.call("updateAgent", {
                agentId: agent.id,
                pinned: !agent.pinned,
              }),
            { fallbackMessage: "Failed to update pin state", onSuccess: refresh },
          )
        }
      >
        {agent.pinned ? t("unpin") : t("pin")}
      </ActionMenuItem>
      <ActionMenuItem
        surface={surface}
        icon={agent.paused ? "Play" : "Pause"}
        onSelect={() =>
          void quickAction.run(
            () =>
              rpc.call("updateAgent", {
                agentId: agent.id,
                paused: !agent.paused,
              }),
            {
              fallbackMessage: "Failed to update pause state",
              onSuccess: refresh,
            },
          )
        }
      >
        {agent.paused ? t("resume") : t("pause")}
      </ActionMenuItem>
      <ActionMenuItem
        surface={surface}
        icon="Archive"
        onSelect={() =>
          void quickAction.run(
            () =>
              rpc.call("updateAgent", {
                agentId: agent.id,
                archived: true,
              }),
            {
              fallbackMessage: "Failed to archive assistant",
              onSuccess: refresh,
            },
          )
        }
      >
        {t("archive")}
      </ActionMenuItem>
      <ActionMenuSeparator surface={surface} />
      <ActionMenuItem
        surface={surface}
        icon="Trash2"
        variant="destructive"
        onSelect={() => setDeleteTarget(agent)}
      >
        {t("deleteAgent")}
      </ActionMenuItem>
    </>
  );

  const renderAgentRow = (agent: AgentSummaryDto) => {
    const selected = route.view === "agent" && route.agentId === agent.id;
    const badgeCount = agent.pendingApprovals + agent.pendingHumanTasks;
    const isWorking = !agent.paused && agent.activity === "working";

    return (
      <ContextMenu key={agent.id}>
        <ContextMenuTrigger asChild>
          <div
            className={`group flex min-w-0 items-center gap-1 rounded-md transition-colors ${
              selected ? "bg-secondary text-secondary-foreground" : ""
            }`}
          >
            <Button
              type="button"
              variant="ghost"
              className="h-auto min-h-10 min-w-0 flex-1 justify-start gap-2.5 overflow-hidden px-2.5 py-1.5 text-left font-normal hover:bg-transparent"
              onMouseEnter={() => prefetch.agentDetail(agent.id)}
              onFocus={() => prefetch.agentDetail(agent.id)}
              onClick={() => nav.toAgent(agent.id)}
            >
              <AgentLiveAvatar agent={agent} size="sm" live />
              <div className="w-0 min-w-0 flex-1 overflow-hidden">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium leading-tight">
                    {agent.name}
                  </span>
                  {isWorking ? (
                    <ThreadStatusGlyph indicator="runtime" size="compact" />
                  ) : null}
                  {agent.hostId ? (
                    <span
                      title={agent.hostName ?? agent.hostId}
                      className={`size-1.5 shrink-0 rounded-full ${
                        agent.hostOnline === false
                          ? "bg-amber-500"
                          : "bg-emerald-500"
                      }`}
                    />
                  ) : null}
                  {agent.pinned ? (
                    <Icon
                      name="Pin"
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                  ) : null}
                </div>
                <p className="truncate text-[11px] text-muted-foreground">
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
              {badgeCount > 0 ? (
                <Badge className="concierge-badge-warning h-5 shrink-0 px-1.5 text-[10px]">
                  {badgeCount}
                </Badge>
              ) : agent.unreadCount > 0 ? (
                <Badge
                  variant="secondary"
                  className="h-5 shrink-0 px-1.5 text-[10px]"
                >
                  {agent.unreadCount}
                </Badge>
              ) : null}
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={`${COARSE_POINTER_ROW_ACTION_SIZE_CLASS} ${HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS} shrink-0 overflow-hidden p-0 transition-all ${
                    isCompact
                      ? "opacity-100"
                      : "w-0 opacity-0 group-hover:w-7 group-focus-within:w-7 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:w-7 data-[state=open]:opacity-100 [@media(hover:none)]:w-9 [@media(hover:none)]:opacity-100"
                  }`}
                  aria-label={`Actions for ${agent.name}`}
                >
                  <Icon name="MoreHorizontal" className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                data-bb-plugin="concierge"
                className={Z_MENU}
              >
                {renderAgentMenuItems(agent, "dropdown")}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent data-bb-plugin="concierge" className={Z_MENU}>
          {renderAgentMenuItems(agent, "context")}
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <div
      className="flex h-full min-w-0 flex-col"
      data-bb-plugin="concierge"
      data-concierge-scroll=""
    >
      {data?.settings.globalPaused ? (
        <div className="px-2.5 pt-2">
          <Alert variant="destructive" className="py-2">
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate">{t("pauseAll")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                onClick={() => void togglePauseAll()}
              >
                {t("resumeAll")}
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      <div className="space-y-1 p-2.5">
        {isCompact ? (
          <Button
            type="button"
            variant={route.view === "chats" ? "secondary" : "ghost"}
            className="w-full justify-between px-2.5 font-normal"
            onClick={() => nav.toChats()}
          >
            <span className="flex items-center gap-2 text-[13px] font-medium">
              <Icon name="MessageSquare" className="size-4 text-primary" />
              {t("navChats")}
            </span>
          </Button>
        ) : null}

        <Button
          type="button"
          variant={route.view === "inbox" ? "secondary" : "ghost"}
          className="w-full justify-between px-2.5 font-normal"
          onMouseEnter={() => {
            prefetch.today();
            prefetch.tasksInbox();
            prefetch.briefings();
          }}
          onFocus={() => {
            prefetch.today();
            prefetch.tasksInbox();
            prefetch.briefings();
          }}
          onClick={() => nav.toInbox("needs_you")}
        >
          <span className="flex items-center gap-2 text-[13px] font-medium">
            <Icon name="concierge-inbox" className="size-4 text-amber-500" />
            {t("navInbox")}
          </span>
          {inboxBadgeCount > 0 ? (
            <Badge
              className={`h-5 px-1.5 text-[10px] ${
                inboxIsUrgent
                  ? "concierge-badge-warning"
                  : "concierge-badge-info"
              }`}
            >
              {inboxBadgeCount}
            </Badge>
          ) : null}
        </Button>

        <Button
          type="button"
          variant={route.view === "routines" ? "secondary" : "ghost"}
          className="w-full justify-start gap-2 px-2.5 text-[13px] font-medium"
          onMouseEnter={() => prefetch.routines()}
          onFocus={() => prefetch.routines()}
          onClick={() => nav.toRoutines("schedules")}
        >
          <Icon name="Clock" className="size-4 text-sky-500" />
          {t("navRoutines")}
        </Button>

        <Button
          type="button"
          variant={route.view === "console" ? "secondary" : "ghost"}
          className="w-full justify-between px-2.5 font-normal"
          onMouseEnter={() => {
            prefetch.usage(7);
            prefetch.hosts();
          }}
          onFocus={() => {
            prefetch.usage(7);
            prefetch.hosts();
          }}
          onClick={() => nav.toConsole()}
        >
          <span className="flex items-center gap-2 text-[13px] font-medium">
            <Icon name="concierge-bar-chart-3" className="size-4 text-emerald-500" />
            {t("navConsole")}
          </span>
          {consoleAlert ? (
            <span className="size-2 rounded-full bg-amber-500" />
          ) : null}
        </Button>
      </div>

      <Separator />

      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {t("agentsHeading")}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 gap-1 px-2 text-xs"
          onClick={() => setNewOpen(true)}
        >
          <Icon name="Plus" className="size-3.5" />
          {t("newAgent")}
        </Button>
      </div>

      <ScrollArea className="flex-1 px-2 pb-3">
        <div className="space-y-3">
          {sections.map((section) => {
            const members = liveAgents.filter((a) => a.sectionId === section.id);
            if (members.length === 0) return null;
            return (
              <div key={section.id} className="space-y-1">
                <div className="px-2 text-[11px] font-medium text-muted-foreground/80">
                  {section.name}
                </div>
                <div className="space-y-0.5">{members.map(renderAgentRow)}</div>
              </div>
            );
          })}
          {ungrouped.length > 0 ? (
            <div className="space-y-0.5">{ungrouped.map(renderAgentRow)}</div>
          ) : null}

          <Separator className="my-2" />

          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                # {t("channelsHeading")}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-1.5 text-xs"
                onClick={() => setNewChannelOpen(true)}
              >
                <Icon name="Plus" className="size-3" />
                {t("newChannel")}
              </Button>
            </div>

            {channels.length === 0 ? (
              <p className="px-2 py-1 text-[11px] text-muted-foreground/75">
                {locale === "zh"
                  ? "可新建多助理协作频道"
                  : "Create a team #channel"}
              </p>
            ) : (
              <div className="space-y-0.5">
                {channels.map((ch) => {
                  const selected =
                    route.view === "channel" && route.channelId === ch.id;
                  return (
                    <Button
                      key={ch.id}
                      type="button"
                      variant={selected ? "secondary" : "ghost"}
                      className="h-auto min-h-9 w-full justify-start gap-2 px-2 py-1.5 text-left font-normal"
                      onMouseEnter={() => prefetch.channelDetail(ch.id)}
                      onFocus={() => prefetch.channelDetail(ch.id)}
                      onClick={() => nav.toChannel(ch.id)}
                    >
                      <ChannelCover seed={ch.coverSeed} size={22} />
                      <div className="w-0 min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-[13px] font-medium">
                            #{ch.name}
                          </span>
                          {ch.openTasksCount > 0 ? (
                            <Badge variant="outline" className="h-4 px-1 text-[10px]">
                              {ch.openTasksCount}
                            </Badge>
                          ) : null}
                        </div>
                      </div>
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </ScrollArea>

      <NewAgentDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        sections={sections}
        onCreated={(agentId) => {
          refresh();
          nav.toAgent(agentId);
        }}
        onChannelCreated={(channelId) => {
          refresh();
          nav.toChannel(channelId);
        }}
      />

      <NewChannelDialog
        open={newChannelOpen}
        onOpenChange={setNewChannelOpen}
        agents={liveAgents}
        onCreated={(channelId) => {
          refresh();
          nav.toChannel(channelId);
        }}
      />

      <RenameDialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
        shellClassName="max-w-sm"
      >
        {(inputRef) => (
          <>
            <DialogHeader>
              <DialogTitle>{t("renameAgentTitle")}</DialogTitle>
            </DialogHeader>
            <div className="space-y-1.5 py-2">
              <Label>{t("renameFieldLabel")}</Label>
              <Input
                ref={inputRef}
                value={renameValue}
                maxLength={60}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleRenameSubmit();
                  }
                }}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={renameAction.busy}
                onClick={() => setRenameTarget(null)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                disabled={renameAction.busy || !renameValue.trim()}
                onClick={() => void handleRenameSubmit()}
              >
                {renameAction.busy ? t("saving") : t("save")}
              </Button>
            </DialogFooter>
          </>
        )}
      </RenameDialog>

      <ConfirmDeleteDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title={t("deleteConfirmTitle")}
          description={`${deleteTarget?.name ?? ""}: ${t("deleteConfirmBody")}`}
          confirmLabel={t("deleteAgent")}
          pending={deleteAction.busy}
          onConfirm={() => void handleDeleteConfirm()}
          onCancel={() => setDeleteTarget(null)}
        />
      </ConfirmDeleteDialog>
    </div>
  );
}

export function ConciergeSidebar(props: PluginNavPanelProps) {
  const { data } = useConciergeWorkspace();
  return (
    <ConciergeLocaleProvider setting={data?.settings.locale ?? "auto"}>
      <SidebarContent {...props} />
    </ConciergeLocaleProvider>
  );
}
