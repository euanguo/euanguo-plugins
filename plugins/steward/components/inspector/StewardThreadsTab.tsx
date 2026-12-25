import { useEffect, useMemo, useRef, useState } from "react";
import {
  UrlLink,
  experimental_showErrorToast,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import { Textarea } from "@bb-ui/textarea";
import {
  invalidateStewardScopes,
  optimisticUpsertChat,
  useStewardChats,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type { StewardChatRecord, StewardRecord } from "../../lib/domain/types.ts";
import {
  attachWindowEscapeGuard,
  cancelDeferredOverlayOpen,
  scheduleDeferredOverlayOpen,
} from "../../lib/ui/escape-guard.ts";
import { formatRelativeTime } from "../../lib/ui/format.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";

export interface StewardThreadsTabProps {
  readonly steward: StewardRecord;
  readonly enabled: boolean;
  readonly onCloseDrawerForModal?: () => void;
}

function chatKindLabel(
  chat: StewardChatRecord,
  t: ReturnType<typeof useStewardI18n>["t"],
): string {
  if (chat.kind === "home") return t("inspector.threads.home");
  if (chat.kind === "topic") return t("inspector.threads.topic");
  if (chat.kind === "schedule") return t("inspector.threads.schedule");
  return t("inspector.threads.workers");
}

function chatStatusLabel(
  status: StewardChatRecord["status"],
  t: ReturnType<typeof useStewardI18n>["t"],
): string {
  if (status === "idle") return t("inspector.threadStatus.idle");
  if (status === "active") return t("inspector.threadStatus.active");
  if (status === "stopping") return t("inspector.threadStatus.stopping");
  if (status === "error") return t("inspector.threadStatus.error");
  return t("inspector.threadStatus.archived");
}

function chatStatusDotClass(chat: StewardChatRecord): string {
  if (chat.status === "active") {
    return "steward-status-dot-working motion-safe:animate-pulse";
  }
  if (chat.status === "error") return "steward-status-dot-error";
  if (chat.status === "stopping") return "steward-status-dot-needs_you";
  return "steward-status-dot-idle";
}

export function StewardThreadsTab({
  steward,
  enabled,
  onCloseDrawerForModal,
}: StewardThreadsTabProps) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const bbNavigate = useBbNavigate();
  const { chats, loading, error, refresh } = useStewardChats(
    steward.id,
    enabled,
  );

  const [spawnOpen, setSpawnOpen] = useState(false);
  const [workerTitle, setWorkerTitle] = useState("");
  const [workerBranch, setWorkerBranch] = useState("");
  const [workerPrompt, setWorkerPrompt] = useState("");
  const [spawning, setSpawning] = useState(false);
  const [closeTarget, setCloseTarget] = useState<StewardChatRecord | null>(null);
  const [closing, setClosing] = useState(false);
  const spawnDialogRef = useRef<HTMLDivElement | null>(null);
  const closeDialogRef = useRef<HTMLDivElement | null>(null);
  const overlayTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => cancelDeferredOverlayOpen(overlayTimerRef);
  }, []);

  const openSpawnDialog = () => {
    if (onCloseDrawerForModal) {
      onCloseDrawerForModal();
      scheduleDeferredOverlayOpen(overlayTimerRef, () => setSpawnOpen(true));
    } else {
      setSpawnOpen(true);
    }
  };

  const requestCloseWorker = (worker: StewardChatRecord) => {
    if (onCloseDrawerForModal) {
      onCloseDrawerForModal();
      scheduleDeferredOverlayOpen(overlayTimerRef, () =>
        setCloseTarget(worker),
      );
    } else {
      setCloseTarget(worker);
    }
  };

  useEffect(() => {
    if (!spawnOpen) return;
    return attachWindowEscapeGuard(
      () => spawnDialogRef.current,
      () => {
        if (!spawning) setSpawnOpen(false);
      },
    );
  }, [spawnOpen, spawning]);

  useEffect(() => {
    if (!closeTarget) return;
    return attachWindowEscapeGuard(
      () => closeDialogRef.current,
      () => {
        if (!closing) setCloseTarget(null);
      },
    );
  }, [closeTarget, closing]);

  const { hiddenChats, workers, parentTitleById } = useMemo(() => {
    const nonArchived = chats.filter((chat) => chat.status !== "archived");
    const hidden = nonArchived
      .filter(
        (chat) =>
          chat.kind === "home" ||
          chat.kind === "topic" ||
          chat.kind === "schedule",
      )
      .sort((a, b) => {
        if (a.kind === "home" && b.kind !== "home") return -1;
        if (b.kind === "home" && a.kind !== "home") return 1;
        return b.lastActiveAt - a.lastActiveAt;
      });
    const workerList = nonArchived
      .filter((chat) => chat.kind === "worker")
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    const titles = new Map<string, string>();
    for (const chat of nonArchived) {
      titles.set(chat.id, chat.title);
    }
    return {
      hiddenChats: hidden,
      workers: workerList,
      parentTitleById: titles,
    };
  }, [chats]);

  const handleSpawnWorker = async () => {
    const title = workerTitle.trim();
    const prompt = workerPrompt.trim();
    if (!title || !prompt || spawning || !steward.boundProjectId) return;
    setSpawning(true);
    try {
      const { worker } = await rpc.call("spawnWorker", {
        stewardId: steward.id,
        title,
        prompt,
        baseBranch: workerBranch.trim() || undefined,
      });
      optimisticUpsertChat(worker);
      invalidateStewardScopes(steward.id, ["stewards", "chats"]);
      setWorkerTitle("");
      setWorkerBranch("");
      setWorkerPrompt("");
      setSpawnOpen(false);
      if (worker.threadId) {
        bbNavigate.toThread(worker.threadId);
      }
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("common.error"),
      });
    } finally {
      setSpawning(false);
    }
  };

  const handleCloseWorker = async () => {
    if (!closeTarget || closing) return;
    const target = closeTarget;
    setClosing(true);
    optimisticUpsertChat({ ...target, status: "archived" });
    try {
      const { worker: closed } = await rpc.call("closeWorker", {
        stewardId: steward.id,
        workerChatId: target.id,
      });
      optimisticUpsertChat(closed);
      invalidateStewardScopes(steward.id, ["stewards", "chats", "schedules"]);
      setCloseTarget(null);
    } catch (err) {
      optimisticUpsertChat(target);
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("common.error"),
      });
    } finally {
      setClosing(false);
    }
  };

  const openChat = (chat: StewardChatRecord) => {
    navigate.toSteward(steward.slug, chat.kind === "home" ? null : chat.id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3 pb-1">
        <span className="text-xs font-medium text-muted-foreground">
          {t("inspector.tab.workers")}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1 px-2 text-xs"
          onClick={openSpawnDialog}
        >
          <Icon name="GitBranch" className="size-3.5" aria-hidden="true" />
          <span>{t("inspector.threads.spawn")}</span>
        </Button>
      </div>

      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{
          className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
        }}
      >
        <div className="space-y-4 p-3">
          {loading && chats.length === 0 ? (
            <div className="space-y-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : error && chats.length === 0 ? (
            <StewardErrorBanner
              title={t("common.error")}
              message={error}
              onRetry={refresh}
            />
          ) : (
            <>
              <section className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    {t("inspector.threads.hidden")}
                  </h3>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {hiddenChats.length}
                  </span>
                </div>
                {hiddenChats.length === 0 ? (
                  <p className="px-1 text-xs text-muted-foreground">
                    {t("inspector.threads.empty")}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {hiddenChats.map((chat) => (
                      <div
                        key={chat.id}
                        className="steward-card-hover rounded-lg border border-border/70 bg-card p-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-auto min-w-0 flex-1 justify-start gap-2 px-0 py-0 text-left font-normal hover:bg-transparent"
                            onClick={() => openChat(chat)}
                          >
                            <Icon
                              name={
                                chat.kind === "home"
                                  ? "Home"
                                  : chat.kind === "schedule"
                                    ? "Clock"
                                    : "MessageSquare"
                              }
                              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 space-y-0.5">
                              <span className="block truncate text-xs font-medium text-foreground">
                                {chat.title}
                              </span>
                              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span
                                  aria-hidden="true"
                                  className={`size-1.5 shrink-0 rounded-full ${chatStatusDotClass(chat)}`}
                                />
                                <span>{chatKindLabel(chat, t)}</span>
                                <span>·</span>
                                <span>{chatStatusLabel(chat.status, t)}</span>
                                <span>·</span>
                                <span className="tabular-nums">
                                  {formatRelativeTime(chat.lastActiveAt)}
                                </span>
                              </span>
                            </span>
                          </Button>
                          {chat.threadId ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 shrink-0 px-2 text-[11px]"
                              onClick={() => bbNavigate.toThread(chat.threadId ?? "")}
                            >
                              {t("inspector.threads.view")}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    {t("inspector.threads.workers")}
                  </h3>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {workers.length}
                  </span>
                </div>
                {workers.length === 0 ? (
                  <EmptyStatePanel className="py-5">
                    {t("inspector.threads.empty")}
                  </EmptyStatePanel>
                ) : (
                  <div className="space-y-1.5">
                    {workers.map((worker) => (
                      <div
                        key={worker.id}
                        className="steward-card-hover space-y-2 rounded-lg border border-border/70 bg-card p-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-start gap-2">
                            <span
                              aria-hidden="true"
                              className={`mt-1 size-2 shrink-0 rounded-full ${chatStatusDotClass(worker)}`}
                            />
                            <div className="min-w-0 flex-1 space-y-1">
                              <p className="truncate text-xs font-medium text-foreground">
                                {worker.title}
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Pill variant="outline" size="sm">
                                  {t("inspector.threads.managedWorktree")}
                                </Pill>
                                {worker.branchName ? (
                                  <span className="max-w-full truncate rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                    {worker.branchName}
                                  </span>
                                ) : null}
                                {worker.prUrl ? (
                                  <UrlLink
                                    href={worker.prUrl}
                                    className="inline-flex items-center gap-0.5 text-[11px] text-foreground hover:underline"
                                  >
                                    <Icon
                                      name="ExternalLink"
                                      className="size-3"
                                      aria-hidden="true"
                                    />
                                    <span>PR</span>
                                  </UrlLink>
                                ) : null}
                              </div>
                              {worker.parentChatId ? (
                                <p className="truncate text-[11px] text-muted-foreground">
                                  {parentTitleById.get(worker.parentChatId) ?? ""}
                                </p>
                              ) : null}
                            </div>
                          </div>
                          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                            {formatRelativeTime(worker.lastActiveAt)}
                          </span>
                        </div>
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-[11px]"
                            disabled={!worker.threadId}
                            onClick={() => {
                              if (worker.threadId) {
                                bbNavigate.toThread(worker.threadId);
                              }
                            }}
                          >
                            {t("inspector.threads.view")}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-[11px] text-destructive"
                            onClick={() => requestCloseWorker(worker)}
                          >
                            {t("inspector.threads.close")}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </ScrollArea>

      <Dialog
        open={spawnOpen}
        onOpenChange={(next) => {
          if (!spawning) setSpawnOpen(next);
        }}
      >
        <DialogContent
          ref={spawnDialogRef}
          data-bb-plugin="steward"
          className="steward-control-surface max-w-md"
        >
          <DialogHeader>
            <DialogTitle>{t("inspector.threads.spawn")}</DialogTitle>
            <DialogDescription>
              {t("inspector.threads.workers")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {!steward.boundProjectId ? (
              <Alert variant="destructive">
                <AlertDescription>{t("inspector.threads.noRepo")}</AlertDescription>
              </Alert>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="inspector-worker-title">
                {t("inspector.threads.titleLabel")}
              </Label>
              <Input
                id="inspector-worker-title"
                value={workerTitle}
                maxLength={160}
                disabled={spawning}
                onChange={(event) => setWorkerTitle(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="inspector-worker-branch">
                {t("inspector.threads.branchLabel")}
              </Label>
              <Input
                id="inspector-worker-branch"
                value={workerBranch}
                maxLength={160}
                disabled={spawning}
                onChange={(event) => setWorkerBranch(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="inspector-worker-prompt">
                {t("inspector.threads.promptLabel")}
              </Label>
              <Textarea
                id="inspector-worker-prompt"
                value={workerPrompt}
                rows={4}
                disabled={spawning}
                onChange={(event) => setWorkerPrompt(event.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={spawning}
              onClick={() => setSpawnOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={
                spawning ||
                !steward.boundProjectId ||
                !workerTitle.trim() ||
                !workerPrompt.trim()
              }
              onClick={() => void handleSpawnWorker()}
            >
              {spawning
                ? t("inspector.threads.spawning")
                : t("inspector.threads.spawn")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={closeTarget !== null}
        onOpenChange={(next) => {
          if (!next && !closing) setCloseTarget(null);
        }}
      >
        <DialogContent
          ref={closeDialogRef}
          data-bb-plugin="steward"
          className="steward-control-surface max-w-sm"
        >
          <DialogHeader>
            <DialogTitle>
              {t("inspector.threads.closeTitle", {
                title: closeTarget?.title ?? "",
              })}
            </DialogTitle>
            <DialogDescription>{t("inspector.threads.closeDesc")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={closing}
              onClick={() => setCloseTarget(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={closing}
              onClick={() => void handleCloseWorker()}
            >
              {closing ? t("common.saving") : t("inspector.threads.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
