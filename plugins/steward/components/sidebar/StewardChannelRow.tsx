import { useEffect, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@bb-ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type { ChannelDetail } from "../../lib/domain/types.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import {
  attachWindowEscapeGuard,
  resolveTopmostActiveDialog,
} from "../../lib/ui/escape-guard.ts";
import { StewardChannelAvatar } from "../ui/StewardChannelAvatar.tsx";

export interface StewardChannelRowProps {
  readonly channel: ChannelDetail;
  readonly active: boolean;
  readonly onDeleted?: (channelId: string) => void;
}

export function StewardChannelRow({
  channel,
  active,
  onDeleted,
}: StewardChannelRowProps) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pending, setPending] = useState(false);
  const rowAnchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!deleteOpen) return;
    return attachWindowEscapeGuard(
      () => resolveTopmostActiveDialog() ?? rowAnchorRef.current,
      () => {
        if (!deleting) setDeleteOpen(false);
      },
    );
  }, [deleteOpen, deleting]);

  const running = channel.activeRun?.status === "running";

  const openChannel = () => {
    navigate.toChannel(channel.id);
  };

  const handleTogglePause = async () => {
    if (pending) return;
    setPending(true);
    try {
      await rpc.call("updateChannel", {
        channelId: channel.id,
        paused: !channel.paused,
      });
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "console",
      ]);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("common.error"),
      });
    } finally {
      setPending(false);
    }
  };

  const handleDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await rpc.call("deleteChannel", { channelId: channel.id });
      setDeleteOpen(false);
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "console",
      ]);
      onDeleted?.(channel.id);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("common.error"),
      });
    } finally {
      setDeleting(false);
    }
  };

  const menuItems = (surface: "dropdown" | "context") => {
    const Item = surface === "dropdown" ? DropdownMenuItem : ContextMenuItem;
    const Sep = surface === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
    return (
      <>
        <Item onSelect={openChannel}>
          <Icon name="steward-channel" className="size-4" aria-hidden="true" />
          <span>#{channel.name}</span>
        </Item>
        <Item disabled={pending} onSelect={() => void handleTogglePause()}>
          <Icon
            name={channel.paused ? "Play" : "Pause"}
            className="size-4"
            aria-hidden="true"
          />
          <span>
            {channel.paused
              ? t("sidebar.channelResume")
              : t("sidebar.channelPause")}
          </span>
        </Item>
        <Sep />
        <Item
          className="text-destructive focus:text-destructive"
          onSelect={() => setDeleteOpen(true)}
        >
          <Icon name="Trash2" className="size-4" aria-hidden="true" />
          <span>{t("sidebar.delete")}</span>
        </Item>
      </>
    );
  };

  const rowInner = (
    <div
      ref={rowAnchorRef}
      data-steward-channel-row={channel.id}
      className={cn(
        "group/steward-channel-row flex min-h-12 w-full min-w-0 max-w-full items-center gap-0.5 overflow-hidden rounded-md border pr-1 transition-colors",
        active
          ? "border-border bg-accent text-accent-foreground"
          : "border-transparent bg-transparent hover:bg-accent/55",
        channel.paused && !active && "opacity-75",
      )}
    >
      <Button
        type="button"
        variant="ghost"
        aria-current={active ? "page" : undefined}
        onClick={openChannel}
        className="h-auto min-h-12 min-w-0 flex-1 justify-start gap-2.5 overflow-hidden border-0 bg-transparent px-2 py-1.5 text-left font-normal whitespace-normal hover:bg-transparent"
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
        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-sm leading-tight font-medium text-foreground">
              #{channel.name}
            </span>
            {running ? (
              <span
                role="img"
                aria-label={t("sidebar.channelRunning")}
                className="steward-status-dot-working size-1.5 shrink-0 rounded-full motion-safe:animate-pulse"
              />
            ) : null}
            {channel.paused ? (
              <Pill variant="outline" size="sm">
                {t("sidebar.channelPaused")}
              </Pill>
            ) : null}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden">
            <Pill variant="outline" size="sm">
              {t(`channel.topology.${channel.topology}`)}
            </Pill>
            <span className="truncate text-[11px] text-muted-foreground">
              {t("channel.membersCount", {
                count: channel.members.length,
              })}
            </span>
          </div>
        </div>
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("sidebar.actionsFor", { name: `#${channel.name}` })}
            className="size-9 shrink-0 p-0"
            onClick={(event) => event.stopPropagation()}
          >
            <Icon name="MoreHorizontal" className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          data-bb-plugin="steward"
          className="w-48"
        >
          {menuItems("dropdown")}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{rowInner}</ContextMenuTrigger>
        <ContextMenuContent data-bb-plugin="steward" className="w-48">
          {menuItems("context")}
        </ContextMenuContent>
      </ContextMenu>

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={t("sidebar.channelDeleteTitle", { name: channel.name })}
          description={t("sidebar.channelDeleteDesc")}
          confirmLabel={
            deleting
              ? t("sidebar.channelDeleting")
              : t("sidebar.channelDeleteConfirm")
          }
          pending={deleting}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void handleDelete()}
        />
      </ConfirmDeleteDialog>
    </>
  );
}
