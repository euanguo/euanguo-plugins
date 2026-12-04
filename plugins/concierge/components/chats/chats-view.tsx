import { useMemo, useState } from "react";
import {
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import {
  ActionMenuItem,
  ActionMenuSeparator,
} from "@bb-ui/action-menu-items";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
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
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { RenameDialog } from "@bb-ui/rename-dialog";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import {
  useAsyncAction,
  useConciergeNavigate,
  useConciergePrefetch,
} from "../../hooks/index.ts";
import { stripMarkdownForPreview } from "../../lib/domain/markdown-inline.ts";
import type {
  AgentSummaryDto,
  ChannelSummaryDto,
  TodaySnapshotDto,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { ChannelCover } from "../channels/channel-view.tsx";
import { AgentLiveAvatar } from "../ui/concierge-avatar.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_MENU } from "../ui/overlay-layers.ts";

type ChatsFilter = "all" | "agents" | "channels";

function sortAgentsForChats(
  agents: readonly AgentSummaryDto[],
): AgentSummaryDto[] {
  return [...agents].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aAttention = a.pendingApprovals + a.pendingHumanTasks;
    const bAttention = b.pendingApprovals + b.pendingHumanTasks;
    if (aAttention !== bAttention) return bAttention - aAttention;
    const aWorking = a.activity === "working" && !a.paused ? 1 : 0;
    const bWorking = b.activity === "working" && !b.paused ? 1 : 0;
    if (aWorking !== bWorking) return bWorking - aWorking;
    if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount;
    return b.lastActivityAt - a.lastActivityAt;
  });
}

export function ChatsView({
  agents,
  channels,
  counts,
  globalPaused,
  onNewAgent,
  onNewChannel,
  onRefresh,
}: {
  agents: readonly AgentSummaryDto[];
  channels: readonly ChannelSummaryDto[];
  counts: TodaySnapshotDto["counts"] | undefined;
  globalPaused: boolean;
  onNewAgent: () => void;
  onNewChannel: () => void;
  onRefresh: () => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const nav = useConciergeNavigate();
  const prefetch = useConciergePrefetch();
  const { locale, t } = useConciergeLocale();

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ChatsFilter>("all");
  const [renameTarget, setRenameTarget] = useState<AgentSummaryDto | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<AgentSummaryDto | null>(null);

  const quickAction = useAsyncAction();
  const renameAction = useAsyncAction();
  const deleteAction = useAsyncAction();

  const liveAgents = useMemo(
    () => sortAgentsForChats(agents.filter((a) => !a.archived)),
    [agents],
  );

  const normalizedQuery = query.trim().toLowerCase();
  const filteredAgents = useMemo(() => {
    if (!normalizedQuery) return liveAgents;
    return liveAgents.filter((a) => {
      const hay = `${a.name}\n${a.roleTitle}\n${a.lastMessagePreview ?? ""}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [liveAgents, normalizedQuery]);

  const filteredChannels = useMemo(() => {
    if (!normalizedQuery) return channels;
    return channels.filter((ch) => {
      const hay = `${ch.name}\n${ch.topic ?? ""}\n${ch.lastMessagePreview ?? ""}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [channels, normalizedQuery]);

  const needsYouCount = Math.max(
    counts?.tasksNeedsYouCount ?? 0,
    (counts?.pendingApprovals ?? 0) + (counts?.blockingHumanTasks ?? 0),
  );

  const showAgents = filter === "all" || filter === "agents";
  const showChannels = filter === "all" || filter === "channels";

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
          onRefresh();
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
          setDeleteTarget(null);
          onRefresh();
        },
      },
    );
  }

  return (
    <ScrollArea className="h-full">
      <div className="concierge-control-surface mx-auto max-w-3xl space-y-4 px-3.5 py-4 sm:space-y-5 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
              {t("navChats")}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {locale === "zh"
                ? "点选助理或协同频道立即对话，长按或点击 ⋯ 管理。"
                : "Tap an assistant or #channel to start chatting."}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 gap-1 px-2.5 text-xs sm:h-8"
              onClick={onNewChannel}
            >
              <Icon name="concierge-hash" className="size-3.5" />
              {t("newChannel")}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-9 gap-1 px-2.5 text-xs sm:h-8"
              onClick={onNewAgent}
            >
              <Icon name="Plus" className="size-3.5" />
              {t("newAgent")}
            </Button>
          </div>
        </div>

        {globalPaused ? (
          <Alert variant="destructive" className="py-2.5">
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium">{t("emergencyPauseOn")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0 px-2.5 text-xs"
                onClick={() => nav.toConsole()}
              >
                {t("navConsole")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {needsYouCount > 0 ? (
          <Button
            type="button"
            variant="outline"
            className="flex h-auto min-h-10 w-full items-center justify-between gap-2 border-amber-500/45 bg-amber-500/10 px-3 py-2 text-left text-xs font-medium hover:bg-amber-500/15"
            onClick={() => nav.toInbox("needs_you")}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Icon
                name="concierge-inbox"
                className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
              />
              <span className="truncate">
                {locale === "zh"
                  ? `${needsYouCount} 项待你拍板或跟进 · 点击去收件箱`
                  : `${needsYouCount} item(s) awaiting your decision · Open Inbox`}
              </span>
            </span>
            <Icon name="ChevronRight" className="size-3.5 shrink-0 opacity-70" />
          </Button>
        ) : null}

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Icon
              name="Search"
              className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              placeholder={t("chatsSearchPlaceholder")}
              className="h-9 pl-8 text-xs sm:h-8"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <ToggleGroup
            type="single"
            value={filter}
            onValueChange={(v) => {
              if (v === "all" || v === "agents" || v === "channels") {
                setFilter(v);
              }
            }}
            className="concierge-segmented grid w-full grid-cols-3 rounded-lg border border-border bg-muted/20 p-0.5 sm:inline-flex sm:w-auto"
          >
            <ToggleGroupItem value="all" className="h-8 px-3 text-xs">
              {t("chatsFilterAll")}
            </ToggleGroupItem>
            <ToggleGroupItem value="agents" className="h-8 px-3 text-xs">
              {t("chatsFilterAssistants")}
            </ToggleGroupItem>
            <ToggleGroupItem value="channels" className="h-8 px-3 text-xs">
              {t("chatsFilterChannels")}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        {liveAgents.length === 0 && channels.length === 0 ? (
          <EmptyStatePanel className="py-10">
            <div className="flex flex-col items-center gap-3 text-center">
              <Icon
                name="concierge-messages-square"
                className="size-9 text-muted-foreground/60"
              />
              <p className="text-sm font-medium text-foreground">
                {locale === "zh"
                  ? "还没有个人助理，先雇佣第一位吧"
                  : "No assistants yet — hire your first teammate"}
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                {locale === "zh"
                  ? "支持一句话生成人设与形象，或一键部署多助理协同团队。"
                  : "Describe what you need in plain language or deploy a ready-made team."}
              </p>
              <Button
                type="button"
                size="sm"
                className="mt-1 gap-1.5"
                onClick={onNewAgent}
              >
                <Icon name="Plus" className="size-3.5" />
                {t("newAgent")}
              </Button>
            </div>
          </EmptyStatePanel>
        ) : (
          <div className="space-y-5">
            {showAgents ? (
              <section className="space-y-2">
                <div className="flex items-center justify-between px-0.5">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    {t("agentsHeading")} ({filteredAgents.length})
                  </h2>
                </div>
                {filteredAgents.length === 0 ? (
                  <EmptyStatePanel className="py-6">
                    <span className="text-xs text-muted-foreground">
                      {locale === "zh" ? "没有匹配的助理" : "No matching assistants"}
                    </span>
                  </EmptyStatePanel>
                ) : (
                  <div className="space-y-2">
                    {filteredAgents.map((agent) => {
                      const attention =
                        agent.pendingApprovals + agent.pendingHumanTasks;
                      const preview =
                        stripMarkdownForPreview(agent.lastMessagePreview || "")
                          .replace(/https?:\/\/\S+/giu, "")
                          .trim() || agent.roleTitle;
                      const isWorking =
                        !agent.paused && agent.activity === "working";
                      return (
                        <Card
                          key={agent.id}
                          className="border-border/80 transition-colors hover:border-border"
                        >
                          <CardContent className="flex items-center gap-1 p-1.5">
                            <Button
                              type="button"
                              variant="ghost"
                              className="h-auto min-h-[56px] min-w-0 flex-1 justify-start gap-3 px-2.5 py-2 text-left font-normal hover:bg-muted/35"
                              onMouseEnter={() => prefetch.agentDetail(agent.id)}
                              onFocus={() => prefetch.agentDetail(agent.id)}
                              onClick={() => nav.toAgent(agent.id)}
                            >
                              <AgentLiveAvatar
                                agent={agent}
                                size="md"
                                live={false}
                              />
                              <div className="w-0 min-w-0 flex-1 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate text-sm font-semibold">
                                    {agent.name}
                                  </span>
                                  {isWorking ? (
                                    <ThreadStatusGlyph
                                      indicator="runtime"
                                      size="compact"
                                    />
                                  ) : null}
                                  <Pill variant="outline" size="sm">
                                    {agent.autonomyLevel}
                                  </Pill>
                                  {agent.hostId ? (
                                    <Pill variant="outline" size="sm">
                                      <span
                                        className={`mr-1 inline-block size-1.5 rounded-full ${
                                          agent.hostOnline === false
                                            ? "bg-amber-500"
                                            : "bg-emerald-500"
                                        }`}
                                      />
                                      <span className="max-w-20 truncate">
                                        {agent.hostName ?? t("machinePinned")}
                                      </span>
                                    </Pill>
                                  ) : null}
                                  {agent.pinned ? (
                                    <Icon
                                      name="Pin"
                                      className="size-3 shrink-0 text-muted-foreground"
                                    />
                                  ) : null}
                                </div>
                                <p className="truncate text-xs text-muted-foreground">
                                  {preview}
                                </p>
                              </div>
                              {attention > 0 ? (
                                <Badge className="concierge-badge-warning h-5 shrink-0 px-1.5 text-[11px]">
                                  {attention}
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

                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="size-9 shrink-0"
                                  aria-label={`Actions for ${agent.name}`}
                                >
                                  <Icon name="MoreHorizontal" className="size-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent
                                align="end"
                                data-bb-plugin="concierge"
                                className={Z_MENU}
                              >
                                <ActionMenuItem
                                  surface="dropdown"
                                  icon="Edit"
                                  onSelect={() => {
                                    setRenameTarget(agent);
                                    setRenameValue(agent.name);
                                  }}
                                >
                                  {t("rename")}
                                </ActionMenuItem>
                                <ActionMenuItem
                                  surface="dropdown"
                                  icon="Pin"
                                  onSelect={() =>
                                    void quickAction.run(
                                      () =>
                                        rpc.call("updateAgent", {
                                          agentId: agent.id,
                                          pinned: !agent.pinned,
                                        }),
                                      {
                                        fallbackMessage:
                                          "Failed to update pin state",
                                        onSuccess: onRefresh,
                                      },
                                    )
                                  }
                                >
                                  {agent.pinned ? t("unpin") : t("pin")}
                                </ActionMenuItem>
                                <ActionMenuItem
                                  surface="dropdown"
                                  icon={agent.paused ? "Play" : "Pause"}
                                  onSelect={() =>
                                    void quickAction.run(
                                      () =>
                                        rpc.call("updateAgent", {
                                          agentId: agent.id,
                                          paused: !agent.paused,
                                        }),
                                      {
                                        fallbackMessage:
                                          "Failed to update pause state",
                                        onSuccess: onRefresh,
                                      },
                                    )
                                  }
                                >
                                  {agent.paused ? t("resume") : t("pause")}
                                </ActionMenuItem>
                                <ActionMenuItem
                                  surface="dropdown"
                                  icon="Archive"
                                  onSelect={() =>
                                    void quickAction.run(
                                      () =>
                                        rpc.call("updateAgent", {
                                          agentId: agent.id,
                                          archived: true,
                                        }),
                                      {
                                        fallbackMessage:
                                          "Failed to archive assistant",
                                        onSuccess: onRefresh,
                                      },
                                    )
                                  }
                                >
                                  {t("archive")}
                                </ActionMenuItem>
                                <ActionMenuSeparator surface="dropdown" />
                                <ActionMenuItem
                                  surface="dropdown"
                                  icon="Trash2"
                                  variant="destructive"
                                  onSelect={() => setDeleteTarget(agent)}
                                >
                                  {t("deleteAgent")}
                                </ActionMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </section>
            ) : null}

            {showAgents && showChannels ? <Separator /> : null}

            {showChannels ? (
              <section className="space-y-2">
                <div className="flex items-center justify-between px-0.5">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    # {t("channelsHeading")} ({filteredChannels.length})
                  </h2>
                </div>
                {filteredChannels.length === 0 ? (
                  <EmptyStatePanel className="py-6">
                    <div className="flex flex-col items-center gap-2">
                      <span className="text-xs text-muted-foreground">
                        {locale === "zh"
                          ? "暂无协同频道，点击「新建频道」发起多助理协作"
                          : "No #channels yet — create one for multi-agent teamwork"}
                      </span>
                    </div>
                  </EmptyStatePanel>
                ) : (
                  <div className="space-y-2">
                    {filteredChannels.map((ch) => (
                      <Card
                        key={ch.id}
                        className="border-border/80 transition-colors hover:border-border"
                      >
                        <CardContent className="p-1.5">
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-auto min-h-12 w-full justify-start gap-3 px-2.5 py-2 text-left font-normal hover:bg-muted/35"
                            onMouseEnter={() => prefetch.channelDetail(ch.id)}
                            onFocus={() => prefetch.channelDetail(ch.id)}
                            onClick={() => nav.toChannel(ch.id)}
                          >
                            <ChannelCover seed={ch.coverSeed} size={32} />
                            <div className="w-0 min-w-0 flex-1 space-y-0.5">
                              <p className="truncate text-sm font-semibold">
                                #{ch.name}
                              </p>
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
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}
              </section>
            ) : null}
          </div>
        )}
      </div>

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
    </ScrollArea>
  );
}
