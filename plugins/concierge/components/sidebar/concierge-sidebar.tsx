import { useMemo, useState } from "react";
import {
  type PluginNavPanelProps,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_showErrorToast,
  experimental_useThread,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import {
  ActionMenuItem,
  ActionMenuSeparator,
  type ActionMenuSurface,
} from "@bb-ui/action-menu-items";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Avatar, AvatarFallback } from "@bb-ui/avatar";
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
import { useConciergeWorkspace } from "../../hooks/use-concierge-data.ts";
import { stripMarkdownForPreview } from "../../lib/domain/markdown-inline.ts";
import type { AgentSummaryDto } from "../../lib/schemas/concierge.ts";
import {
  CONCIERGE_PANEL_PATH,
  formatConciergeSubPath,
  parseConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import {
  ConciergeLocaleProvider,
  useConciergeLocale,
} from "../ui/locale-context.tsx";
import { Z_MENU } from "../ui/overlay-layers.ts";
import { NewAgentDialog } from "./new-agent-dialog.tsx";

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

function AgentAvatarStatus({ agent }: { agent: AgentSummaryDto }) {
  const liveThread = experimental_useThread(agent.rootThreadId ?? "");
  const isNativeWorking =
    liveThread.status === "ready" &&
    (liveThread.thread.status === "active" ||
      liveThread.thread.status === "starting" ||
      liveThread.thread.status === "stopping");
  const isNativeError =
    liveThread.status === "ready" && liveThread.thread.status === "error";

  const showNativeGlyph =
    !agent.paused &&
    agent.rootThreadId &&
    (isNativeWorking ||
      isNativeError ||
      agent.activity === "working" ||
      agent.activity === "waiting" ||
      agent.pendingApprovals > 0 ||
      agent.activity === "error");

  const indicator =
    agent.activity === "waiting" || agent.pendingApprovals > 0
      ? "waiting-for-input"
      : isNativeError || agent.activity === "error"
        ? "unread-error"
        : isNativeWorking || agent.activity === "working"
          ? "runtime"
          : null;

  return (
    <div className="relative shrink-0">
      <Avatar className="size-7 text-xs">
        <AvatarFallback
          style={{ backgroundColor: agent.avatarColor }}
          className="text-white"
        >
          {agent.avatarEmoji}
        </AvatarFallback>
      </Avatar>
      {showNativeGlyph && indicator ? (
        <span className="absolute -bottom-1 -right-1 flex size-3.5 items-center justify-center rounded-full bg-background ring-1 ring-border">
          <ThreadStatusGlyph indicator={indicator} size="compact" />
        </span>
      ) : (
        <span
          className={`absolute -bottom-0.5 -right-0.5 size-2 rounded-full ring-2 ring-background ${activityDotClass(agent)}`}
        />
      )}
    </div>
  );
}

function SidebarContent({ subPath }: PluginNavPanelProps) {
  const { data, loading, refresh } = useConciergeWorkspace();
  const rpc = useRpc<ConciergeRpcContract>();
  const navigate = useBbNavigate();
  const isCompact = useIsCompactViewport();
  const route = parseConciergeSubPath(subPath);
  const { t } = useConciergeLocale();

  const [newOpen, setNewOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<AgentSummaryDto | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AgentSummaryDto | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const navTo = (target: Parameters<typeof formatConciergeSubPath>[0]) => {
    navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
      subPath: formatConciergeSubPath(target),
    });
  };

  const liveAgents = useMemo(
    () => (data?.agents ?? []).filter((a) => !a.archived),
    [data?.agents],
  );
  const sections = data?.sections ?? [];
  const counts = data?.todayCounts;
  const todayAttention =
    (counts?.pendingApprovals ?? 0) + (counts?.blockingHumanTasks ?? 0);

  async function togglePauseAll() {
    if (!data) return;
    try {
      await rpc.call("setEmergencyPause", {
        paused: !data.settings.globalPaused,
      });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to update pause state",
      });
    }
  }

  async function handleRenameSubmit() {
    if (!renameTarget || !renameValue.trim() || renameBusy) return;
    setRenameBusy(true);
    try {
      await rpc.call("updateAgent", {
        agentId: renameTarget.id,
        name: renameValue.trim(),
      });
      setRenameTarget(null);
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to rename assistant",
      });
    } finally {
      setRenameBusy(false);
    }
  }

  async function handleDeleteConfirm() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await rpc.call("deleteAgent", { agentId: deleteTarget.id });
      if (route.view === "agent" && route.agentId === deleteTarget.id) {
        navTo({ view: "today" });
      }
      setDeleteTarget(null);
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to delete assistant",
      });
    } finally {
      setDeleteBusy(false);
    }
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
        icon="Pencil"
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
          void rpc
            .call("updateAgent", {
              agentId: agent.id,
              pinned: !agent.pinned,
            })
            .then(refresh)
            .catch((error) =>
              experimental_showErrorToast({
                error,
                fallbackMessage: "Failed to update pin state",
              }),
            )
        }
      >
        {agent.pinned ? t("unpin") : t("pin")}
      </ActionMenuItem>
      <ActionMenuItem
        surface={surface}
        icon={agent.paused ? "Play" : "Pause"}
        onSelect={() =>
          void rpc
            .call("updateAgent", {
              agentId: agent.id,
              paused: !agent.paused,
            })
            .then(refresh)
            .catch((error) =>
              experimental_showErrorToast({
                error,
                fallbackMessage: "Failed to update pause state",
              }),
            )
        }
      >
        {agent.paused ? t("resume") : t("pause")}
      </ActionMenuItem>
      <ActionMenuItem
        surface={surface}
        icon="Archive"
        onSelect={() =>
          void rpc
            .call("updateAgent", {
              agentId: agent.id,
              archived: true,
            })
            .then(refresh)
            .catch((error) =>
              experimental_showErrorToast({
                error,
                fallbackMessage: "Failed to archive assistant",
              }),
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
              onClick={() => navTo({ view: "agent", agentId: agent.id })}
            >
              <AgentAvatarStatus agent={agent} />
              <div className="w-0 min-w-0 flex-1 overflow-hidden">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium leading-tight">
                    {agent.name}
                  </span>
                  {agent.pinned ? (
                    <Icon
                      name="Pin"
                      className="size-3 shrink-0 text-muted-foreground"
                    />
                  ) : null}
                </div>
                <p className="truncate text-[11px] text-muted-foreground">
                  {stripMarkdownForPreview(
                    agent.lastMessagePreview || agent.roleTitle,
                  )}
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
        <Button
          type="button"
          variant={route.view === "today" ? "secondary" : "ghost"}
          className="w-full justify-between px-2.5 font-normal"
          onClick={() => navTo({ view: "today" })}
        >
          <span className="flex items-center gap-2 text-[13px] font-medium">
            <Icon name="Sun" className="size-4 text-amber-500" />
            {t("navToday")}
          </span>
          {todayAttention > 0 ? (
            <Badge className="concierge-badge-warning h-5 px-1.5 text-[10px]">
              {todayAttention}
            </Badge>
          ) : null}
        </Button>

        <Button
          type="button"
          variant={route.view === "briefings" ? "secondary" : "ghost"}
          className="w-full justify-between px-2.5 font-normal"
          onClick={() => navTo({ view: "briefings" })}
        >
          <span className="flex items-center gap-2 text-[13px] font-medium">
            <Icon name="Newspaper" className="size-4 text-sky-500" />
            {t("navBriefings")}
          </span>
          {(counts?.nowBriefings ?? 0) > 0 ? (
            <Badge className="concierge-badge-info h-5 px-1.5 text-[10px]">
              {counts?.nowBriefings}
            </Badge>
          ) : null}
        </Button>

        <Button
          type="button"
          variant={route.view === "routines" ? "secondary" : "ghost"}
          className="w-full justify-start gap-2 px-2.5 text-[13px] font-medium"
          onClick={() => navTo({ view: "routines" })}
        >
          <Icon name="Clock" className="size-4 text-muted-foreground" />
          {t("navRoutines")}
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
        </div>
      </ScrollArea>

      <NewAgentDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        sections={sections}
        onCreated={(agentId) => {
          refresh();
          navTo({ view: "agent", agentId });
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
                disabled={renameBusy}
                onClick={() => setRenameTarget(null)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                disabled={renameBusy || !renameValue.trim()}
                onClick={() => void handleRenameSubmit()}
              >
                {renameBusy ? t("saving") : t("save")}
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
          pending={deleteBusy}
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
