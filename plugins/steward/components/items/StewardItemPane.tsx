import { useEffect, useMemo, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Separator } from "@bb-ui/separator";
import { Skeleton } from "@bb-ui/skeleton";
import { Textarea } from "@bb-ui/textarea";
import {
  invalidateStewardScopes,
  optimisticRemoveItem,
  optimisticUpsertItem,
  useChannelsList,
  useStewardItemDetail,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import {
  STEWARD_ITEM_STATES,
  type StewardItemRecord,
  type StewardItemState,
  type StewardRecord,
} from "../../lib/domain/types.ts";
import {
  attachWindowEscapeGuard,
  interceptPanelEscape,
  parseItemStepChord,
  shouldRedirectTypingToComment,
} from "../../lib/ui/escape-guard.ts";
import {
  STEWARD_STATE_LABELS,
  computeSnoozePreset,
  formatFutureTime,
  formatRelativeTime,
} from "../../lib/ui/format.ts";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardItemDecisionCard } from "./StewardItemDecisionCard.tsx";
import { StewardItemLinksBar } from "./StewardItemLinksBar.tsx";

export interface StewardItemPaneProps {
  readonly steward: StewardRecord;
  readonly uid: string;
  readonly listedItem?: StewardItemRecord;
  readonly orderedUids: readonly string[];
  readonly onStep: (uid: string) => void;
  readonly onBack: () => void;
  readonly backLabel?: string;
}

export function StewardItemPane({
  steward,
  uid,
  listedItem,
  orderedUids,
  onStep,
  onBack,
  backLabel = "Home",
}: StewardItemPaneProps) {
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const { stewards } = useStewardsList();
  const { channels } = useChannelsList();
  const { item: detailItem, events, loading, error, refresh } = useStewardItemDetail(uid, true);
  const item = detailItem ?? listedItem ?? null;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const commentRef = useRef<HTMLTextAreaElement | null>(null);

  const [comment, setComment] = useState("");
  const [commenting, setCommenting] = useState(false);
  const [statusNote, setStatusNote] = useState("");
  const [waitReason, setWaitReason] = useState("");
  const [notesStale, setNotesStale] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const lastNotesRef = useRef<{ statusNote: string; waitReason: string } | null>(null);
  const statusNoteRef = useRef(statusNote);
  const waitReasonRef = useRef(waitReason);
  statusNoteRef.current = statusNote;
  waitReasonRef.current = waitReason;

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  // Preserve unsaved statusNote/waitReason drafts across background realtime refreshes.
  useEffect(() => {
    if (!item) return;
    const nextNote = item.statusNote ?? "";
    const nextWait = item.waitReason ?? "";
    const prev = lastNotesRef.current;
    if (!prev) {
      lastNotesRef.current = { statusNote: nextNote, waitReason: nextWait };
      setStatusNote(nextNote);
      setWaitReason(nextWait);
      setNotesStale(false);
      return;
    }
    if (prev.statusNote === nextNote && prev.waitReason === nextWait) {
      return;
    }
    const dirty =
      statusNoteRef.current !== prev.statusNote ||
      waitReasonRef.current !== prev.waitReason;
    if (dirty) {
      setNotesStale(true);
    } else {
      lastNotesRef.current = { statusNote: nextNote, waitReason: nextWait };
      setStatusNote(nextNote);
      setWaitReason(nextWait);
      setNotesStale(false);
    }
  }, [item]);

  const index = orderedUids.indexOf(uid);
  const prevUid = index > 0 ? orderedUids[index - 1] : null;
  const nextUid = index >= 0 && index < orderedUids.length - 1 ? orderedUids[index + 1] : null;

  const otherStewards = useMemo(
    () => stewards.filter((entry) => entry.steward.id !== steward.id),
    [stewards, steward.id],
  );

  // Intercept Escape at window capture phase before BB's global "Back to app" handler.
  useEffect(() => {
    return attachWindowEscapeGuard(() => rootRef.current, onBack);
  }, [onBack]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (interceptPanelEscape(event, onBack)) return;
    const step = parseItemStepChord(event);
    if (step !== null) {
      event.preventDefault();
      event.stopPropagation();
      const target = step < 0 ? prevUid : nextUid;
      if (target) onStep(target);
      return;
    }
    if (shouldRedirectTypingToComment(event, event.target)) {
      commentRef.current?.focus();
    }
  };

  const handleStateChange = async (nextState: StewardItemState) => {
    if (!item || savingMeta || nextState === item.state) return;
    setSavingMeta(true);
    const prev = item;
    optimisticUpsertItem({ ...item, state: nextState });
    try {
      const { item: updated } = await rpc.call("updateItem", {
        uid: item.uid,
        expectedVersion: item.version,
        state: nextState,
      });
      optimisticUpsertItem(updated);
      invalidateStewardScopes(steward.id, ["items", "stewards", "home"]);
      refresh();
    } catch (err) {
      optimisticUpsertItem(prev);
      experimental_showErrorToast({ error: err, fallbackMessage: "Could not update item state" });
    } finally {
      setSavingMeta(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!item || savingMeta) return;
    setSavingMeta(true);
    try {
      const { item: updated } = await rpc.call("updateItem", {
        uid: item.uid,
        expectedVersion: item.version,
        statusNote,
        waitReason: waitReason.trim() ? waitReason.trim() : null,
      });
      optimisticUpsertItem(updated);
      lastNotesRef.current = {
        statusNote: updated.statusNote ?? "",
        waitReason: updated.waitReason ?? "",
      };
      setStatusNote(updated.statusNote ?? "");
      setWaitReason(updated.waitReason ?? "");
      setNotesStale(false);
      invalidateStewardScopes(steward.id, ["items"]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({ error: err, fallbackMessage: "Could not save item details" });
    } finally {
      setSavingMeta(false);
    }
  };

  const handleComment = async () => {
    if (!item || commenting || !comment.trim()) return;
    setCommenting(true);
    try {
      const result = await rpc.call("commentOnItem", { uid: item.uid, body: comment.trim() });
      setComment("");
      optimisticUpsertItem(result.item);
      invalidateStewardScopes(steward.id, ["items"]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({ error: err, fallbackMessage: "Could not post comment" });
    } finally {
      setCommenting(false);
    }
  };

  const handleSnooze = async (snoozedUntil: number | null) => {
    if (!item) return;
    const prev = item;
    optimisticUpsertItem({ ...item, snoozedUntil });
    try {
      const { item: updated } = await rpc.call("snoozeItem", {
        uid: item.uid,
        expectedVersion: item.version,
        snoozedUntil,
      });
      optimisticUpsertItem(updated);
      invalidateStewardScopes(steward.id, ["items", "stewards"]);
      refresh();
    } catch (err) {
      optimisticUpsertItem(prev);
      experimental_showErrorToast({ error: err, fallbackMessage: "Could not update snooze" });
    }
  };

  const handleReassign = async (
    target:
      | { readonly kind: "owner" }
      | { readonly kind: "steward"; readonly targetStewardId: string },
  ) => {
    if (!item) return;
    try {
      const res = await rpc.call("reassignItem", {
        uid: item.uid,
        expectedVersion: item.version,
        target,
      });
      if (target.kind === "steward" && target.targetStewardId !== steward.id) {
        optimisticRemoveItem(steward.id, item.uid);
        invalidateStewardScopes(undefined, ["stewards", "items"]);
        onBack();
        return;
      }
      optimisticUpsertItem(res.item);
      invalidateStewardScopes(steward.id, ["items", "stewards"]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({ error: err, fallbackMessage: "Could not reassign item" });
    }
  };

  const originChannel = item?.channelId
    ? channels.find((channel) => channel.id === item.channelId) ?? null
    : null;

  return (
    <section
      ref={rootRef}
      aria-label="Steward item details"
      tabIndex={-1}
      data-steward-item-pane=""
      onKeyDown={handleKeyDown}
      className="flex h-full min-h-0 flex-col bg-background outline-none"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
        <Button type="button" variant="ghost" size="sm" onClick={onBack} className="gap-1.5 px-2">
          <Icon name="ArrowLeft" className="size-3.5" aria-hidden="true" />
          <span>{backLabel}</span>
        </Button>
        {index >= 0 ? (
          <div className="flex items-center gap-1">
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {index + 1}/{orderedUids.length}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={!prevUid}
              aria-label="Previous item"
              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
              onClick={() => { if (prevUid) onStep(prevUid); }}
            >
              <Icon name="ChevronUp" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={!nextUid}
              aria-label="Next item"
              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
              onClick={() => { if (nextUid) onStep(nextUid); }}
            >
              <Icon name="ChevronDown" aria-hidden="true" />
            </Button>
          </div>
        ) : null}
      </div>

      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{ className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full" }}
      >
        <div className="space-y-4 p-3.5">
          {loading && !item ? (
            <div className="space-y-2">
              <Skeleton className="h-6 w-3/4" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : error && !item ? (
            <StewardErrorBanner title="Could not load item" message={error} onRetry={refresh} />
          ) : !item ? (
            <p className="text-xs text-muted-foreground">Item not found.</p>
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={item.state === "needs_you" ? "default" : "secondary"}>
                    {STEWARD_STATE_LABELS[item.state]}
                  </Badge>
                  {item.snoozedUntil && item.snoozedUntil > Date.now() ? (
                    <Badge variant="outline">
                      Snoozed {formatFutureTime(item.snoozedUntil)}
                    </Badge>
                  ) : null}
                  {item.channelId ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 gap-1 px-1.5 text-[10px]"
                      onClick={() => navigate.toChannel(item.channelId ?? "")}
                    >
                      <Icon name="steward-channel" className="size-3" aria-hidden="true" />
                      <span>#{originChannel?.name ?? item.channelId}</span>
                    </Button>
                  ) : null}
                </div>
                <h2 className="text-sm font-semibold leading-snug text-foreground">{item.title}</h2>
                {item.description ? (
                  <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                    {item.description}
                  </p>
                ) : null}
              </div>

              {item.state === "needs_you" ? (
                item.decisions.length > 0 ? (
                  <StewardItemDecisionCard
                    stewardId={steward.id}
                    item={item}
                    comment={comment}
                    onAnswered={() => {
                      setComment("");
                      refresh();
                    }}
                  />
                ) : (
                  <div className="space-y-2 rounded-md border border-border bg-muted/40 p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Icon name="AlertCircle" className="size-3.5 text-amber-500" aria-hidden="true" />
                      <span>Needs your review</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      No structured choices are attached. Add a comment below or resume the steward directly.
                    </p>
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      disabled={savingMeta}
                      onClick={() => void handleStateChange("working")}
                    >
                      Resume Steward (Mark Working)
                    </Button>
                  </div>
                )
              ) : null}

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="item-pane-state" className="text-xs">State</Label>
                  <Select
                    value={item.state}
                    disabled={savingMeta}
                    onValueChange={(value) => void handleStateChange(value as StewardItemState)}
                  >
                    <SelectTrigger id="item-pane-state"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {STEWARD_ITEM_STATES.map((st) => (
                        <SelectItem key={st} value={st}>{STEWARD_STATE_LABELS[st]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <span className="text-xs font-medium text-foreground">Actions</span>
                  <div className="flex flex-wrap gap-1.5">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="outline" size="sm">
                          <Icon name="UserRound" className="size-3.5" aria-hidden="true" />
                          <span>{item.assigneeKind === "owner" ? "Owner" : steward.name}</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        <DropdownMenuItem onSelect={() => void handleReassign({ kind: "owner" })}>
                          Owner
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() =>
                            void handleReassign({ kind: "steward", targetStewardId: steward.id })
                          }
                        >
                          {steward.name}
                        </DropdownMenuItem>
                        {otherStewards.length > 0 ? <DropdownMenuSeparator /> : null}
                        {otherStewards.map((entry) => (
                          <DropdownMenuItem
                            key={entry.steward.id}
                            onSelect={() =>
                              void handleReassign({
                                kind: "steward",
                                targetStewardId: entry.steward.id,
                              })
                            }
                          >
                            Move to {entry.steward.name}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="outline" size="sm">
                          <Icon name="Clock" className="size-3.5" aria-hidden="true" />
                          <span>Snooze</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => void handleSnooze(computeSnoozePreset("4h"))}>
                          +4 hours
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void handleSnooze(computeSnoozePreset("tomorrow9"))}>
                          Tomorrow 9:00
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void handleSnooze(computeSnoozePreset("nextWeek"))}>
                          Next week
                        </DropdownMenuItem>
                        {item.snoozedUntil ? (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => void handleSnooze(null)}>
                              Clear snooze
                            </DropdownMenuItem>
                          </>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded-md border border-border bg-muted/25 p-2.5">
                {notesStale ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground">
                    <span>Updated on disk — unsaved edits preserved.</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        const nextNote = item.statusNote ?? "";
                        const nextWait = item.waitReason ?? "";
                        lastNotesRef.current = { statusNote: nextNote, waitReason: nextWait };
                        setStatusNote(nextNote);
                        setWaitReason(nextWait);
                        setNotesStale(false);
                      }}
                    >
                      Reload
                    </Button>
                  </div>
                ) : null}
                <div className="space-y-1">
                  <Label htmlFor="item-pane-note" className="text-xs">Status note</Label>
                  <Input
                    id="item-pane-note"
                    value={statusNote}
                    placeholder="Short status summary…"
                    onChange={(event) => setStatusNote(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="item-pane-wait" className="text-xs">Wait reason</Label>
                  <Input
                    id="item-pane-wait"
                    value={waitReason}
                    placeholder="Waiting on CI, review, or external reply…"
                    onChange={(event) => setWaitReason(event.target.value)}
                  />
                </div>
                <div className="flex justify-end">
                  <Button type="button" variant="outline" size="sm" disabled={savingMeta} onClick={() => void handleSaveNotes()}>
                    {savingMeta ? "Saving..." : "Save details"}
                  </Button>
                </div>
              </div>

              <StewardItemLinksBar steward={steward} item={item} onUpdated={refresh} />

              <Separator />

              <div className="space-y-2">
                <h3 className="text-xs font-medium text-muted-foreground">Activity</h3>
                {events.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No events yet.</p>
                ) : (
                  <div className="space-y-2">
                    {events.map((ev) => (
                      <div key={ev.id} className="rounded-md border border-border bg-card px-2.5 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                          <span className="font-medium text-foreground">{ev.actor} · {ev.kind}</span>
                          <span className="tabular-nums">{formatRelativeTime(ev.createdAt)}</span>
                        </div>
                        {ev.body ? <p className="mt-1 whitespace-pre-wrap text-foreground/90">{ev.body}</p> : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </ScrollArea>

      {item ? (
        <div className="shrink-0 space-y-2 border-t border-border bg-background p-3">
          <Textarea
            ref={commentRef}
            value={comment}
            rows={2}
            maxLength={4000}
            disabled={commenting}
            placeholder="Add a comment… (start typing anywhere)"
            aria-label="Comment on item"
            onChange={(event) => setComment(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void handleComment();
              }
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">Cmd/Ctrl+Enter</span>
            <Button type="button" variant="default" size="sm" disabled={commenting || !comment.trim()} onClick={() => void handleComment()}>
              {commenting ? "Posting..." : "Comment"}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
