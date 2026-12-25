import { useEffect, useRef, useState } from "react";
import {
  experimental_showErrorToast,
  experimental_useAppPanel,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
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
import type { StewardSummaryView } from "../../lib/domain/types.ts";
import {
  HOME_OPEN_TAB_REF,
  createNeedsYouTarget,
  createSettingsTarget,
  setPendingPanelDeepLink,
} from "../../lib/ui/panel-tabs.ts";
import { buildStewardSubPath } from "../../lib/ui/route.ts";
import { StewardAvatar, resolveAvatarStatus } from "../shared/StewardAvatar.tsx";
import { StewardHoverNeedsYou } from "./StewardHoverNeedsYou.tsx";

export interface StewardSidebarRowProps {
  readonly summary: StewardSummaryView;
  readonly active: boolean;
  readonly onDeleted?: (stewardId: string) => void;
}

export function StewardSidebarRow({
  summary,
  active,
  onDeleted,
}: StewardSidebarRowProps) {
  const { steward, now } = summary;
  const rpc = useStewardRpcClient();
  const navigate = useBbNavigate();
  const appPanel = experimental_useAppPanel();
  const [hoverOpen, setHoverOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(steward.name);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraftName(steward.name);
  }, [steward.name]);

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
    navigate.toPluginPanel("steward", {
      subPath: buildStewardSubPath({ slug: steward.slug }),
    });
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
    openHome();
    appPanel.openTab({
      tab: HOME_OPEN_TAB_REF,
      target: createNeedsYouTarget(),
    });
  };

  const handleOpenSettings = () => {
    setPendingPanelDeepLink({
      stewardId: steward.id,
      stewardSlug: steward.slug,
      focusSection: null,
      itemUid: null,
      openSettings: "runtime",
    });
    openHome();
    appPanel.openTab({
      tab: HOME_OPEN_TAB_REF,
      target: createSettingsTarget("runtime"),
    });
  };

  const handleNewTopicChat = async () => {
    try {
      const { chat } = await rpc.call("createTopicChat", {
        stewardId: steward.id,
        title: "New topic",
      });
      invalidateStewardScopes(steward.id, ["chats", "stewards"]);
      navigate.toPluginPanel("steward", {
        subPath: buildStewardSubPath({ slug: steward.slug, chatId: chat.id }),
      });
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not create topic chat",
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
        fallbackMessage: "Could not update steward status",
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
        fallbackMessage: "Could not rename steward",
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
        fallbackMessage: "Could not delete steward",
      });
    } finally {
      setDeleting(false);
    }
  };

  const rowInner = renaming ? (
    <div
      data-steward-row={steward.slug}
      className={cn(
        "flex min-h-12 w-full items-center gap-2.5 rounded-md border border-border bg-accent px-2 py-1.5 text-left",
      )}
    >
      <StewardAvatar
        name={steward.name}
        avatar={steward.avatar}
        status={avatarStatus}
        size="md"
      />
      <div className="min-w-0 flex-1">
        <Input
          ref={renameInputRef}
          value={draftName}
          maxLength={80}
          aria-label="Rename steward"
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
          status={avatarStatus}
          size="md"
        />
        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight text-foreground">
              {steward.name}
            </span>
            {now.needsYouCount > 0 ? (
              <Badge variant="default" className="shrink-0 tabular-nums">
                {now.needsYouCount}
              </Badge>
            ) : now.unseenCount > 0 ? (
              <span
                role="img"
                aria-label={`${now.unseenCount} unseen updates`}
                className="size-2 shrink-0 rounded-full bg-primary"
              />
            ) : null}
          </div>
          <div className="truncate text-xs leading-tight text-muted-foreground">
            {now.headline}
          </div>
        </div>
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Actions for ${steward.name}`}
            className={cn(
              "shrink-0 opacity-100 md:opacity-0 md:group-hover/steward-row:opacity-100 md:focus-visible:opacity-100",
              COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
            )}
            onClick={(event) => event.stopPropagation()}
          >
            <Icon name="MoreHorizontal" className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onSelect={openHome}>
            <Icon name="MessageSquare" className="size-4" aria-hidden="true" />
            <span>Open Home Chat</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleNewTopicChat()}>
            <Icon name="Plus" className="size-4" aria-hidden="true" />
            <span>New topic chat</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setDraftName(steward.name);
              setRenaming(true);
            }}
          >
            <Icon name="Edit" className="size-4" aria-hidden="true" />
            <span>Rename</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleTogglePause()}>
            <Icon
              name={steward.paused ? "Play" : "Pause"}
              className="size-4"
              aria-hidden="true"
            />
            <span>{steward.paused ? "Resume" : "Pause"}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handleOpenSettings}>
            <Icon name="Settings" className="size-4" aria-hidden="true" />
            <span>Open Settings</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => setDeleteOpen(true)}
          >
            <Icon name="Trash2" className="size-4" aria-hidden="true" />
            <span>Delete…</span>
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
        <ContextMenuContent className="w-48">
          <ContextMenuItem onSelect={openHome}>
            <Icon name="MessageSquare" className="size-4" aria-hidden="true" />
            <span>Open Home Chat</span>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void handleNewTopicChat()}>
            <Icon name="Plus" className="size-4" aria-hidden="true" />
            <span>New topic chat</span>
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              setDraftName(steward.name);
              setRenaming(true);
            }}
          >
            <Icon name="Edit" className="size-4" aria-hidden="true" />
            <span>Rename</span>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void handleTogglePause()}>
            <Icon
              name={steward.paused ? "Play" : "Pause"}
              className="size-4"
              aria-hidden="true"
            />
            <span>{steward.paused ? "Resume" : "Pause"}</span>
          </ContextMenuItem>
          <ContextMenuItem onSelect={handleOpenSettings}>
            <Icon name="Settings" className="size-4" aria-hidden="true" />
            <span>Open Settings</span>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => setDeleteOpen(true)}
          >
            <Icon name="Trash2" className="size-4" aria-hidden="true" />
            <span>Delete…</span>
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={`Delete "${steward.name}"?`}
          description="This permanently removes its Steward Home directory (hold: user) and archives all hidden Home, Topic, and Worker threads."
          confirmLabel={deleting ? "Deleting..." : "Delete steward"}
          pending={deleting}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void handleDelete()}
        />
      </ConfirmDeleteDialog>
    </>
  );
}
