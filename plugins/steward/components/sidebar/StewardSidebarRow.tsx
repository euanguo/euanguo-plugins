import { useEffect, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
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
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@bb-ui/hover-card";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  optimisticPatchSteward,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type { StewardSummaryView } from "../../lib/domain/types.ts";
import {
  attachWindowEscapeGuard,
  resolveTopmostActiveDialog,
} from "../../lib/ui/escape-guard.ts";
import { setPendingPanelDeepLink } from "../../lib/ui/panel-tabs.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { StewardAvatar, resolveAvatarStatus } from "../shared/StewardAvatar.tsx";
import { StewardHoverNeedsYou } from "./StewardHoverNeedsYou.tsx";

export interface StewardSidebarRowProps {
  readonly summary: StewardSummaryView;
  readonly active: boolean;
  readonly hostOnline?: boolean | null;
  readonly onDeleted?: (stewardId: string) => void;
}

export function StewardSidebarRow({
  summary,
  active,
  hostOnline,
  onDeleted,
}: StewardSidebarRowProps) {
  const { steward, now } = summary;
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const [hoverOpen, setHoverOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(steward.name);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const rowAnchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraftName(steward.name);
  }, [steward.name]);

  useEffect(() => {
    if (!deleteOpen) return;
    return attachWindowEscapeGuard(
      () => resolveTopmostActiveDialog() ?? rowAnchorRef.current,
      () => {
        if (!deleting) setDeleteOpen(false);
      },
    );
  }, [deleteOpen, deleting]);

  useEffect(() => {
    if (renaming) {
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [renaming]);

  const avatarStatus = resolveAvatarStatus({
    needsYouCount: now.needsYouCount,
    activeChatCount: now.activeChatCount,
    paused: steward.paused,
  });

  const openHome = () => {
    navigate.toSteward(steward.slug);
  };

  const handleReviewNeedsYou = () => {
    setHoverOpen(false);
    setPendingPanelDeepLink({
      stewardId: steward.id,
      stewardSlug: steward.slug,
      focusSection: "needs-you",
      itemUid: null,
      openSettings: null,
    });
    navigate.toInbox("needs_you");
  };

  const handleNewTopicChat = async () => {
    try {
      const { chat } = await rpc.call("createTopicChat", {
        stewardId: steward.id,
        title: t("sidebar.newTopic"),
      });
      invalidateStewardScopes(steward.id, ["chats", "stewards"]);
      navigate.toSteward(steward.slug, chat.id);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("common.error"),
      });
    }
  };

  const handleTogglePause = async () => {
    const nextPaused = !steward.paused;
    optimisticPatchSteward(steward.id, { paused: nextPaused });
    try {
      await rpc.call("updateSteward", {
        stewardId: steward.id,
        paused: nextPaused,
      });
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { paused: steward.paused });
      experimental_showErrorToast({
        error,
        fallbackMessage: t("common.error"),
      });
    }
  };

  const commitRename = async () => {
    const trimmed = draftName.trim();
    setRenaming(false);
    if (!trimmed || trimmed === steward.name) {
      setDraftName(steward.name);
      return;
    }
    const previousName = steward.name;
    optimisticPatchSteward(steward.id, { name: trimmed });
    try {
      await rpc.call("updateSteward", {
        stewardId: steward.id,
        name: trimmed,
      });
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { name: previousName });
      setDraftName(previousName);
      experimental_showErrorToast({
        error,
        fallbackMessage: t("common.error"),
      });
    }
  };

  const handleDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await rpc.call("deleteSteward", { stewardId: steward.id });
      setDeleteOpen(false);
      invalidateStewardScopes(undefined, ["stewards"]);
      onDeleted?.(steward.id);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("common.error"),
      });
    } finally {
      setDeleting(false);
    }
  };

  const hostDot =
    steward.hostId && hostOnline !== null && hostOnline !== undefined ? (
      <span
        role="img"
        aria-label={
          hostOnline ? t("console.hostOnline") : t("console.hostOffline")
        }
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          hostOnline ? "bg-emerald-500" : "bg-amber-500",
        )}
      />
    ) : null;

  const rowInner = renaming ? (
    <div
      ref={rowAnchorRef}
      data-steward-row={steward.slug}
      className="flex min-h-12 w-full items-center gap-2.5 rounded-md border border-border bg-accent px-2 py-1.5 text-left"
    >
      <StewardAvatar
        name={steward.name}
        avatar={steward.avatar}
        symbol={steward.avatarSymbol ?? null}
        color={steward.avatarColor ?? null}
        status={avatarStatus}
        size="md"
      />
      <div className="min-w-0 flex-1">
        <Input
          ref={renameInputRef}
          value={draftName}
          maxLength={80}
          aria-label={t("sidebar.renameAria")}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => setDraftName(event.target.value)}
          onBlur={() => void commitRename()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              void commitRename();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setDraftName(steward.name);
              setRenaming(false);
            }
          }}
        />
      </div>
    </div>
  ) : (
    <div
      ref={rowAnchorRef}
      data-steward-row={steward.slug}
      className={cn(
        "group/steward-row flex min-h-12 w-full min-w-0 max-w-full items-center gap-0.5 overflow-hidden rounded-md border pr-1 transition-colors",
        active
          ? "border-border bg-accent text-accent-foreground"
          : "border-transparent bg-transparent hover:bg-accent/55",
        steward.paused && !active && "opacity-70",
      )}
    >
      <Button
        type="button"
        variant="ghost"
        aria-current={active ? "page" : undefined}
        onClick={openHome}
        onContextMenu={() => setHoverOpen(false)}
        className="h-auto min-h-12 min-w-0 flex-1 justify-start gap-2.5 overflow-hidden border-0 bg-transparent px-2 py-1.5 text-left font-normal whitespace-normal hover:bg-transparent"
      >
        <StewardAvatar
          name={steward.name}
          avatar={steward.avatar}
          symbol={steward.avatarSymbol ?? null}
          color={steward.avatarColor ?? null}
          status={avatarStatus}
          size="md"
        />
        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-sm leading-tight font-medium text-foreground">
              {steward.name}
            </span>
            {hostDot}
            {now.needsYouCount > 0 ? (
              <Badge className="steward-status-pill steward-status-pill-needs_you h-5 shrink-0 px-1.5 text-[10px] tabular-nums">
                {now.needsYouCount}
              </Badge>
            ) : now.unseenCount > 0 ? (
              <span
                role="img"
                aria-label={t("sidebar.unseen", { count: now.unseenCount })}
                className="size-2 shrink-0 rounded-full bg-primary"
              />
            ) : null}
          </div>
          <div className="truncate text-xs leading-tight text-muted-foreground">
            {now.headline === "All clear" ? t("items.allClear") : now.headline || steward.tagline}
          </div>
        </div>
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("sidebar.actionsFor", { name: steward.name })}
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
          <DropdownMenuItem onSelect={openHome}>
            <Icon name="MessageSquare" className="size-4" aria-hidden="true" />
            <span>{t("sidebar.openHome")}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleNewTopicChat()}>
            <Icon name="Plus" className="size-4" aria-hidden="true" />
            <span>{t("sidebar.newTopic")}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setDraftName(steward.name);
              setRenaming(true);
            }}
          >
            <Icon name="Edit" className="size-4" aria-hidden="true" />
            <span>{t("sidebar.rename")}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleTogglePause()}>
            <Icon
              name={steward.paused ? "Play" : "Pause"}
              className="size-4"
              aria-hidden="true"
            />
            <span>
              {steward.paused ? t("sidebar.resume") : t("sidebar.pause")}
            </span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => setDeleteOpen(true)}
          >
            <Icon name="Trash2" className="size-4" aria-hidden="true" />
            <span>{t("sidebar.delete")}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          {now.needsYouCount > 0 && !renaming ? (
            <HoverCard
              open={hoverOpen}
              onOpenChange={setHoverOpen}
              openDelay={320}
              closeDelay={120}
            >
              <HoverCardTrigger asChild>{rowInner}</HoverCardTrigger>
              <HoverCardContent
                side="right"
                align="start"
                sideOffset={8}
                className="w-72 p-3"
                data-bb-plugin="steward"
                onClick={(event) => event.stopPropagation()}
              >
                {hoverOpen ? (
                  <StewardHoverNeedsYou
                    summary={summary}
                    enabled={hoverOpen}
                    onReview={handleReviewNeedsYou}
                  />
                ) : null}
              </HoverCardContent>
            </HoverCard>
          ) : (
            rowInner
          )}
        </ContextMenuTrigger>
        <ContextMenuContent data-bb-plugin="steward" className="w-48">
          <ContextMenuItem onSelect={openHome}>
            <Icon name="MessageSquare" className="size-4" aria-hidden="true" />
            <span>{t("sidebar.openHome")}</span>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void handleNewTopicChat()}>
            <Icon name="Plus" className="size-4" aria-hidden="true" />
            <span>{t("sidebar.newTopic")}</span>
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              setDraftName(steward.name);
              setRenaming(true);
            }}
          >
            <Icon name="Edit" className="size-4" aria-hidden="true" />
            <span>{t("sidebar.rename")}</span>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void handleTogglePause()}>
            <Icon
              name={steward.paused ? "Play" : "Pause"}
              className="size-4"
              aria-hidden="true"
            />
            <span>
              {steward.paused ? t("sidebar.resume") : t("sidebar.pause")}
            </span>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => setDeleteOpen(true)}
          >
            <Icon name="Trash2" className="size-4" aria-hidden="true" />
            <span>{t("sidebar.delete")}</span>
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={t("sidebar.deleteTitle", { name: steward.name })}
          description={t("sidebar.deleteDesc")}
          confirmLabel={
            deleting ? t("sidebar.deleting") : t("sidebar.deleteConfirm")
          }
          pending={deleting}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void handleDelete()}
        />
      </ConfirmDeleteDialog>
    </>
  );
}
