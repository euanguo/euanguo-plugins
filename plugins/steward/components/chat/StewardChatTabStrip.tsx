import { useEffect, useMemo, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
  COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS,
} from "@bb-ui/coarse-pointer-sizing";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@bb-ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@bb-ui/popover";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  optimisticUpsertChat,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type { StewardChatRecord, StewardRecord } from "../../lib/domain/types.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { attachWindowEscapeGuard } from "../../lib/ui/escape-guard.ts";

export interface StewardChatTabStripProps {
  readonly steward: StewardRecord;
  readonly chats: readonly StewardChatRecord[];
  readonly activeChatId: string | null;
}

export function StewardChatTabStrip({
  steward,
  chats,
  activeChatId,
}: StewardChatTabStripProps) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();

  const [newOpen, setNewOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);

  const [renameTarget, setRenameTarget] = useState<StewardChatRecord | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const renameDialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (renameTarget === null) return;
    return attachWindowEscapeGuard(
      () => renameDialogRef.current,
      () => {
        if (!renaming) setRenameTarget(null);
      },
    );
  }, [renameTarget, renaming]);

  const homeChat = useMemo(
    () => chats.find((chat) => chat.kind === "home") ?? null,
    [chats],
  );
  const tabs = useMemo(
    () =>
      chats
        .filter(
          (chat) =>
            (chat.kind === "topic" || chat.kind === "schedule") &&
            chat.status !== "archived",
        )
        .sort((a, b) => a.createdAt - b.createdAt),
    [chats],
  );

  const openChat = (chat: StewardChatRecord | null) => {
    navigate.toSteward(
      steward.slug,
      chat && chat.kind !== "home" ? chat.id : null,
    );
  };

  const handleCreateTopic = async () => {
    const title = newTitle.trim() || t("chatTab.newTopic");
    if (creating) return;
    setCreating(true);
    try {
      const { chat } = await rpc.call("createTopicChat", {
        stewardId: steward.id,
        title,
      });
      optimisticUpsertChat(chat);
      invalidateStewardScopes(steward.id, ["chats", "stewards"]);
      setNewTitle("");
      setNewOpen(false);
      openChat(chat);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("chatTab.createFailed"),
      });
    } finally {
      setCreating(false);
    }
  };

  const handleRenameSubmit = async () => {
    if (!renameTarget || renaming) return;
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === renameTarget.title) {
      setRenameTarget(null);
      return;
    }
    setRenaming(true);
    try {
      const { chat } = await rpc.call("renameChat", {
        chatId: renameTarget.id,
        title: trimmed,
      });
      optimisticUpsertChat(chat);
      invalidateStewardScopes(steward.id, ["chats"]);
      setRenameTarget(null);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("chatTab.renameFailed"),
      });
    } finally {
      setRenaming(false);
    }
  };

  const handleArchive = async (chat: StewardChatRecord) => {
    try {
      const { chat: archived } = await rpc.call("archiveChat", { chatId: chat.id });
      optimisticUpsertChat(archived);
      invalidateStewardScopes(steward.id, ["chats", "stewards"]);
      if (activeChatId === chat.id) {
        openChat(homeChat);
      }
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("chatTab.archiveFailed"),
      });
    }
  };

  const isHomeActive = !activeChatId || activeChatId === homeChat?.id;

  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border bg-background px-3 py-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        <Button
          type="button"
          variant={isHomeActive ? "secondary" : "ghost"}
          size="sm"
          className={cn(COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS, "shrink-0 gap-1.5")}
          onClick={() => openChat(homeChat)}
        >
          <Icon name="Home" className="size-3.5" aria-hidden="true" />
          <span>{t("chats.home")}</span>
        </Button>

        {tabs.map((chat) => {
          const active = activeChatId === chat.id;
          return (
            <ContextMenu key={chat.id}>
              <ContextMenuTrigger asChild>
                <div className="flex shrink-0 items-center">
                  <Button
                    type="button"
                    variant={active ? "secondary" : "ghost"}
                    size="sm"
                    className={cn(
                      COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS,
                      "max-w-44 gap-1.5 pr-1",
                    )}
                    onClick={() => openChat(chat)}
                  >
                    <Icon
                      name={chat.kind === "schedule" ? "Clock" : "MessageSquare"}
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">{chat.title}</span>
                    {chat.status === "active" ? (
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-sky-500 motion-safe:animate-pulse"
                      />
                    ) : null}
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t("chatTab.actionsFor", { title: chat.title })}
                        className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                      >
                        <Icon name="MoreHorizontal" className="size-3.5" aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-40">
                      <DropdownMenuItem
                        onSelect={() => {
                          setRenameTarget(chat);
                          setRenameDraft(chat.title);
                        }}
                      >
                        <Icon name="Edit" className="size-4" aria-hidden="true" />
                        <span>{t("sidebar.rename")}</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onSelect={() => void handleArchive(chat)}
                      >
                        <Icon name="Archive" className="size-4" aria-hidden="true" />
                        <span>{t("chatTab.archive")}</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent className="w-40">
                <ContextMenuItem
                  onSelect={() => {
                    setRenameTarget(chat);
                    setRenameDraft(chat.title);
                  }}
                >
                  <Icon name="Edit" className="size-4" aria-hidden="true" />
                  <span>{t("sidebar.rename")}</span>
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem
                  className="text-destructive focus:text-destructive"
                  onSelect={() => void handleArchive(chat)}
                >
                  <Icon name="Archive" className="size-4" aria-hidden="true" />
                  <span>{t("chatTab.archive")}</span>
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>

      <Popover open={newOpen} onOpenChange={setNewOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS, "shrink-0 gap-1")}
          >
            <Icon name="Plus" className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{t("chatTab.newTopic")}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-64 space-y-2 p-3">
          <div className="text-xs font-medium text-foreground">{t("sidebar.newTopic")}</div>
          <Input
            value={newTitle}
            placeholder={t("chatTab.titlePlaceholder")}
            maxLength={120}
            disabled={creating}
            onChange={(event) => setNewTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleCreateTopic();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setNewOpen(false);
              }
            }}
          />
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setNewOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={creating}
              onClick={() => void handleCreateTopic()}
            >
              {creating ? t("common.creating") : t("common.create")}
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open && !renaming) setRenameTarget(null);
        }}
      >
        <DialogContent ref={renameDialogRef} className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("chatTab.renameTitle")}</DialogTitle>
          </DialogHeader>
          <Input
            value={renameDraft}
            maxLength={120}
            disabled={renaming}
            onChange={(event) => setRenameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleRenameSubmit();
              }
            }}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={renaming}
              onClick={() => setRenameTarget(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={renaming || !renameDraft.trim()}
              onClick={() => void handleRenameSubmit()}
            >
              {renaming ? t("common.saving") : t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
