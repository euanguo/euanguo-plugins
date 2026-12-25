import { useEffect, useId, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@bb-ui/tabs";
import {
  invalidateStewardScopes,
  optimisticUpdateInboxItem,
  useGlobalInbox,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type {
  GlobalInboxItem,
  StewardItemDecision,
} from "../../lib/domain/types.ts";
import {
  computeSnoozePreset,
  formatFutureTime,
  formatRelativeTime,
} from "../../lib/ui/format.ts";
import { sortRecommendedOptions } from "../../lib/ui/hover-answer.ts";
import {
  buildInboxAnswerPayload,
  decisionAllowsFreeText,
} from "../../lib/ui/inbox-answer.ts";
import {
  clearPendingPanelDeepLink,
  peekPendingPanelDeepLink,
  setPendingInspectorIntent,
  subscribePendingPanelDeepLink,
} from "../../lib/ui/panel-tabs.ts";
import type { StewardInboxTab } from "../../lib/ui/route.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { NewStewardDialog } from "../create/NewStewardDialog.tsx";
import { NewItemDialog } from "../items/NewItemDialog.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardAvatar } from "../ui/StewardAvatar.tsx";

const ALL_STEWARDS = "__all__";

function stateBadgeClass(state: GlobalInboxItem["state"]): string {
  if (state === "needs_you") {
    return "steward-status-pill steward-status-pill-needs_you";
  }
  if (state === "working") {
    return "steward-status-pill steward-status-pill-working";
  }
  if (state === "waiting") {
    return "steward-status-pill steward-status-pill-waiting";
  }
  if (state === "done") {
    return "steward-status-pill steward-status-pill-done";
  }
  if (state === "canceled") {
    return "steward-status-pill steward-status-pill-canceled";
  }
  return "steward-status-pill steward-status-pill-planned";
}

export function InboxView({
  tab,
}: {
  readonly tab: StewardInboxTab;
}) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const {
    stewards,
    refresh: refreshStewards,
  } = useStewardsList();
  const selectId = useId();
  const optimisticTimersRef = useRef<Set<number>>(new Set());

  const [stewardFilter, setStewardFilter] = useState<string>(ALL_STEWARDS);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [newItemOpen, setNewItemOpen] = useState(false);
  const [newStewardOpen, setNewStewardOpen] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [optimisticLabels, setOptimisticLabels] = useState<Record<string, string>>(
    {},
  );
  const [selectedAnswers, setSelectedAnswers] = useState<
    Record<string, Record<string, string>>
  >({});
  const [decisionDrafts, setDecisionDrafts] = useState<
    Record<string, Record<string, string>>
  >({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    return () => {
      for (const timer of optimisticTimersRef.current) {
        window.clearTimeout(timer);
      }
      optimisticTimersRef.current.clear();
    };
  }, []);

  const scheduleOptimisticClear = (uid: string, label: string) => {
    const timer = window.setTimeout(() => {
      optimisticTimersRef.current.delete(timer);
      setOptimisticLabels((prev) => {
        if (prev[uid] !== label) return prev;
        const next = { ...prev };
        delete next[uid];
        return next;
      });
    }, 1_500);
    optimisticTimersRef.current.add(timer);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const filterSignature = `${tab}:${stewardFilter}:${debouncedQuery}`;
  useEffect(() => {
    if (!filterSignature) return;
    setOptimisticLabels({});
  }, [filterSignature]);

  // Consume sidebar hover-card "Review" inbox deep links reactively, even while
  // InboxView is already mounted on another tab/filter. Ignore inspector-only
  // links (itemUid/openSettings) so they never leak into the steward filter.
  useEffect(() => {
    const applyPending = () => {
      const pending = peekPendingPanelDeepLink();
      if (!pending) return;
      if (!pending.stewardId || pending.itemUid || pending.openSettings) return;
      setStewardFilter(pending.stewardId);
      setQuery("");
      setDebouncedQuery("");
      clearPendingPanelDeepLink();
    };
    applyPending();
    return subscribePendingPanelDeepLink(applyPending);
  }, []);

  const {
    items,
    needsYouCount,
    activeCount,
    closedCount,
    loading,
    error,
    refresh,
  } = useGlobalInbox({
    filter: tab,
    stewardId: stewardFilter === ALL_STEWARDS ? undefined : stewardFilter,
    query: debouncedQuery || undefined,
    pauseWhenHidden: true,
  });

  const selectedStewardId =
    stewardFilter === ALL_STEWARDS
      ? stewards[0]?.steward.id ?? null
      : stewardFilter;

  const handleRefresh = () => {
    setOptimisticLabels({});
    refresh();
    refreshStewards();
  };

  const clearFilters = () => {
    setStewardFilter(ALL_STEWARDS);
    setQuery("");
    setDebouncedQuery("");
  };

  const handleGoToChat = (item: GlobalInboxItem) => {
    setPendingInspectorIntent({
      stewardId: item.stewardId,
      stewardSlug: item.stewardSlug,
      intent: "open-item",
      itemUid: item.uid,
      openSettings: null,
    });
    navigate.toSteward(item.stewardSlug, item.originChatId ?? undefined);
  };

  const handleAnswer = async (
    item: GlobalInboxItem,
    unresolved: readonly StewardItemDecision[],
  ) => {
    if (busyUid || optimisticLabels[item.uid]) return;
    const built = buildInboxAnswerPayload(unresolved, {
      selected: selectedAnswers[item.uid],
      freeText: decisionDrafts[item.uid],
      comment: commentDrafts[item.uid],
    });
    if (!built.ok) {
      experimental_showErrorToast({
        error: new Error(t("inbox.answerRequired")),
        fallbackMessage: t("inbox.answerRequired"),
      });
      return;
    }

    const repliedLabel = t("inbox.replied");
    setBusyUid(item.uid);
    setOptimisticLabels((prev) => ({
      ...prev,
      [item.uid]: repliedLabel,
    }));
    try {
      const result = await rpc.call("answerItem", {
        uid: item.uid,
        expectedVersion: item.version,
        answers: [...built.answers],
        ...(built.comment ? { comment: built.comment } : {}),
      });
      optimisticUpdateInboxItem(result.item);
      invalidateStewardScopes(item.stewardId, ["items", "inbox", "stewards"]);
      scheduleOptimisticClear(item.uid, repliedLabel);
    } catch (err) {
      setOptimisticLabels((prev) => {
        const next = { ...prev };
        delete next[item.uid];
        return next;
      });
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("inbox.answerFailed"),
      });
    } finally {
      setBusyUid(null);
    }
  };

  const handleSnooze = async (item: GlobalInboxItem) => {
    if (busyUid || optimisticLabels[item.uid]) return;
    const snoozedLabel = t("inbox.snoozed");
    setBusyUid(item.uid);
    setOptimisticLabels((prev) => ({
      ...prev,
      [item.uid]: snoozedLabel,
    }));
    try {
      const result = await rpc.call("snoozeItem", {
        uid: item.uid,
        expectedVersion: item.version,
        snoozedUntil: computeSnoozePreset("4h", Date.now()),
      });
      optimisticUpdateInboxItem(result.item);
      invalidateStewardScopes(item.stewardId, ["items", "inbox", "stewards"]);
      scheduleOptimisticClear(item.uid, snoozedLabel);
    } catch (err) {
      setOptimisticLabels((prev) => {
        const next = { ...prev };
        delete next[item.uid];
        return next;
      });
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("inbox.snoozeFailed"),
      });
    } finally {
      setBusyUid(null);
    }
  };

  const handleMarkDone = async (item: GlobalInboxItem) => {
    if (busyUid || optimisticLabels[item.uid]) return;
    const doneLabel = t("inbox.autoMarkedDone");
    setBusyUid(item.uid);
    setOptimisticLabels((prev) => ({
      ...prev,
      [item.uid]: doneLabel,
    }));
    try {
      const result = await rpc.call("updateItem", {
        uid: item.uid,
        expectedVersion: item.version,
        state: "done",
      });
      optimisticUpdateInboxItem(result.item);
      invalidateStewardScopes(item.stewardId, ["items", "inbox", "stewards"]);
      scheduleOptimisticClear(item.uid, doneLabel);
    } catch (err) {
      setOptimisticLabels((prev) => {
        const next = { ...prev };
        delete next[item.uid];
        return next;
      });
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("inbox.doneFailed"),
      });
    } finally {
      setBusyUid(null);
    }
  };

  const renderNeedsYouCard = (item: GlobalInboxItem) => {
    const unresolved = item.decisions.filter(
      (decision) => !decision.resolvedValue?.trim(),
    );
    const selectedForItem = selectedAnswers[item.uid] ?? {};
    const itemDecisionDrafts = decisionDrafts[item.uid] ?? {};
    const commentDraft = commentDrafts[item.uid] ?? "";
    const locked = busyUid === item.uid || Boolean(optimisticLabels[item.uid]);
    const optimisticLabel = optimisticLabels[item.uid];
    const hasDecisionBlocks = unresolved.length > 0;
    const showSingleDecisionAnswerRow =
      unresolved.length === 1 &&
      decisionAllowsFreeText(unresolved[0] as StewardItemDecision);
    const question =
      unresolved.length > 1
        ? (item.waitReason ?? item.statusNote ?? item.title)
        : (unresolved[0]?.prompt ??
          item.waitReason ??
          item.statusNote ??
          item.title);

    return (
      <Card
        key={item.uid}
        className={`steward-card-hover border-amber-500/40 ${
          locked ? "opacity-70" : ""
        }`}
      >
        <CardContent className="space-y-3 p-3.5 sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <StewardAvatar
                name={item.stewardName}
                seed={item.stewardSlug}
                avatar={item.stewardAvatar}
                symbol={item.stewardAvatarSymbol}
                color={item.stewardAvatarColor}
                size="sm"
                motion="reduced"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 max-w-40 min-w-0 px-1.5 text-xs text-muted-foreground"
                onClick={() => handleGoToChat(item)}
              >
                <span className="truncate">{item.stewardName}</span>
              </Button>
              <Badge
                variant="outline"
                className={stateBadgeClass(item.state)}
              >
                {t(`state.${item.state}`)}
              </Badge>
              {optimisticLabel ? (
                <Badge variant="secondary" className="text-[10px]">
                  {optimisticLabel}
                </Badge>
              ) : null}
              {item.snoozedUntil && item.snoozedUntil > Date.now() ? (
                <Badge variant="outline" className="gap-1 text-[10px]">
                  <Icon name="Clock" className="size-3" aria-hidden="true" />
                  {t("inbox.snoozedUntil", {
                    time: formatFutureTime(item.snoozedUntil),
                  })}
                </Badge>
              ) : null}
            </div>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatRelativeTime(item.updatedAt)}
            </span>
          </div>

          <div className="space-y-0.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-auto max-w-full justify-start whitespace-normal px-0 py-0 text-left text-sm font-semibold text-foreground hover:bg-transparent hover:underline"
              onClick={() => handleGoToChat(item)}
            >
              {item.title}
            </Button>
            {item.description ? (
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {item.description}
              </p>
            ) : null}
          </div>

          <div className="space-y-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5">
            <div className="flex items-start gap-1.5">
              <Icon
                name="CircleQuestion"
                className="mt-0.5 size-3.5 shrink-0 text-amber-500"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-[11px] font-medium uppercase tracking-wide text-amber-700 dark:text-amber-300">
                  {t("inbox.blockingQuestion")}
                </p>
                <p className="text-xs font-medium text-foreground">
                  {question}
                </p>
              </div>
            </div>

            {hasDecisionBlocks
              ? unresolved.map((decision) => {
                  const ordered = sortRecommendedOptions(decision.options);
                  const currentValue =
                    selectedForItem[decision.id] ??
                    ordered.find((option) => option.recommended)?.value ??
                    ordered[0]?.value ??
                    "";
                  const allowFreeText = decisionAllowsFreeText(decision);
                  const decisionDraft = itemDecisionDrafts[decision.id] ?? "";
                  return (
                    <div key={decision.id} className="space-y-1.5">
                      {unresolved.length > 1 ? (
                        <p className="text-xs font-medium text-foreground">
                          {decision.prompt}
                        </p>
                      ) : null}
                      {ordered.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {ordered.map((option) => {
                            const active = currentValue === option.value;
                            return (
                              <Button
                                key={option.id}
                                type="button"
                                size="sm"
                                variant={active ? "default" : "outline"}
                                aria-pressed={active}
                                disabled={locked}
                                className="h-8 max-w-full gap-1.5 whitespace-normal px-2.5 text-left text-xs"
                                onClick={() => {
                                  setSelectedAnswers((prev) => ({
                                    ...prev,
                                    [item.uid]: {
                                      ...(prev[item.uid] ?? {}),
                                      [decision.id]: option.value,
                                    },
                                  }));
                                  setDecisionDrafts((prev) => {
                                    const itemMap = { ...(prev[item.uid] ?? {}) };
                                    delete itemMap[decision.id];
                                    return { ...prev, [item.uid]: itemMap };
                                  });
                                }}
                              >
                                {option.recommended ? (
                                  <Icon
                                    name="Star"
                                    className="size-3 shrink-0"
                                    aria-hidden="true"
                                  />
                                ) : null}
                                <span className="truncate">{option.label}</span>
                              </Button>
                            );
                          })}
                        </div>
                      ) : null}
                      {allowFreeText ? (
                        <Input
                          value={decisionDraft}
                          maxLength={4_000}
                          disabled={locked}
                          placeholder={t("inbox.customReplyPlaceholder")}
                          aria-label={
                            unresolved.length > 1
                              ? `${decision.prompt} — ${t("inbox.customReplyPlaceholder")}`
                              : t("inbox.customReplyPlaceholder")
                          }
                          className="h-9 min-w-0 flex-1 text-xs sm:h-8"
                          onChange={(event) => {
                            const nextValue = event.target.value;
                            setDecisionDrafts((prev) => ({
                              ...prev,
                              [item.uid]: {
                                ...(prev[item.uid] ?? {}),
                                [decision.id]: nextValue,
                              },
                            }));
                            if (nextValue.trim()) {
                              setSelectedAnswers((prev) => {
                                const itemMap = { ...(prev[item.uid] ?? {}) };
                                delete itemMap[decision.id];
                                return { ...prev, [item.uid]: itemMap };
                              });
                            }
                          }}
                          onKeyDown={(event) => {
                            if (
                              event.key === "Enter" &&
                              !event.nativeEvent.isComposing
                            ) {
                              event.preventDefault();
                              void handleAnswer(item, unresolved);
                            }
                          }}
                        />
                      ) : null}
                      {showSingleDecisionAnswerRow ? (
                        <div className="flex justify-end">
                          <Button
                            type="button"
                            size="sm"
                            className="h-9 shrink-0 text-xs sm:h-8"
                            disabled={locked}
                            onClick={() => void handleAnswer(item, unresolved)}
                          >
                            <Icon
                              name="ArrowRight"
                              className="size-3.5"
                              aria-hidden="true"
                            />
                            <span>
                              {busyUid === item.uid
                                ? t("inbox.answering")
                                : t("inbox.answerAndUnblock")}
                            </span>
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              : (
                <div className="flex items-center gap-2">
                  <Input
                    value={commentDraft}
                    maxLength={4_000}
                    disabled={locked}
                    placeholder={t("inbox.customReplyPlaceholder")}
                    aria-label={t("inbox.customReplyPlaceholder")}
                    className="h-9 min-w-0 flex-1 text-xs sm:h-8"
                    onChange={(event) =>
                      setCommentDrafts((prev) => ({
                        ...prev,
                        [item.uid]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        void handleAnswer(item, unresolved);
                      }
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    className="h-9 shrink-0 text-xs sm:h-8"
                    disabled={locked}
                    onClick={() => void handleAnswer(item, unresolved)}
                  >
                    <Icon name="ArrowRight" className="size-3.5" aria-hidden="true" />
                    <span>
                      {busyUid === item.uid
                        ? t("inbox.answering")
                        : t("inbox.answerAndUnblock")}
                    </span>
                  </Button>
                </div>
              )}

            {hasDecisionBlocks && !showSingleDecisionAnswerRow ? (
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  className="h-9 shrink-0 text-xs sm:h-8"
                  disabled={locked}
                  onClick={() => void handleAnswer(item, unresolved)}
                >
                  <Icon name="ArrowRight" className="size-3.5" aria-hidden="true" />
                  <span>
                    {busyUid === item.uid
                      ? t("inbox.answering")
                      : t("inbox.answerAndUnblock")}
                  </span>
                </Button>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 gap-1.5 text-xs sm:h-8"
                disabled={locked}
                onClick={() => handleGoToChat(item)}
              >
                <Icon name="FileText" className="size-3.5" aria-hidden="true" />
                <span>{t("inbox.viewItem")}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 gap-1.5 text-xs text-muted-foreground sm:h-8"
                disabled={locked}
                onClick={() => handleGoToChat(item)}
              >
                <Icon name="MessageSquare" className="size-3.5" aria-hidden="true" />
                <span>{t("inbox.goToChat")}</span>
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 gap-1 text-xs sm:h-8"
                disabled={locked}
                onClick={() => void handleSnooze(item)}
              >
                <Icon name="Clock" className="size-3.5" aria-hidden="true" />
                <span>{t("inbox.snooze")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 gap-1 text-xs sm:h-8"
                disabled={locked}
                onClick={() => void handleMarkDone(item)}
              >
                <Icon name="Check" className="size-3.5" aria-hidden="true" />
                <span>{t("inbox.markDone")}</span>
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  };

  const renderCompactCard = (item: GlobalInboxItem) => {
    const optimisticLabel = optimisticLabels[item.uid];
    return (
      <Card key={item.uid} className="steward-card-hover">
        <CardContent className="flex flex-col gap-2.5 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <StewardAvatar
                name={item.stewardName}
                seed={item.stewardSlug}
                avatar={item.stewardAvatar}
                symbol={item.stewardAvatarSymbol}
                color={item.stewardAvatarColor}
                size="xs"
                motion="reduced"
              />
              <span className="text-xs text-muted-foreground">
                {item.stewardName}
              </span>
              <Badge variant="outline" className={stateBadgeClass(item.state)}>
                {t(`state.${item.state}`)}
              </Badge>
              {optimisticLabel ? (
                <Badge variant="secondary" className="text-[10px]">
                  {optimisticLabel}
                </Badge>
              ) : null}
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {formatRelativeTime(item.updatedAt)}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-auto max-w-full justify-start whitespace-normal px-0 py-0 text-left text-sm font-medium text-foreground hover:bg-transparent hover:underline"
              onClick={() => handleGoToChat(item)}
            >
              {item.title}
            </Button>
            {item.description ? (
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {item.description}
              </p>
            ) : null}
            {item.statusNote ? (
              <p className="line-clamp-1 text-[11px] text-muted-foreground">
                {item.statusNote}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/50 pt-2 sm:border-t-0 sm:pt-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 gap-1.5 text-xs sm:h-8"
              onClick={() => handleGoToChat(item)}
            >
              <Icon name="FileText" className="size-3.5" aria-hidden="true" />
              <span>{t("inbox.viewItem")}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 gap-1.5 text-xs sm:h-8"
              onClick={() => handleGoToChat(item)}
            >
              <Icon name="MessageSquare" className="size-3.5" aria-hidden="true" />
              <span>{t("inbox.goToChat")}</span>
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  };

  const visibleItems = items;
  const hasActiveFilters =
    stewardFilter !== ALL_STEWARDS || debouncedQuery.length > 0;
  const emptyHintKey =
    tab === "active"
      ? "inbox.emptyActiveHint"
      : tab === "closed"
        ? "inbox.emptyClosedHint"
        : "inbox.emptyNeedsYouHint";

  return (
    <ScrollArea
      className="h-full"
      viewportProps={{
        className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
      }}
    >
      <div
        data-bb-plugin="steward"
        className="steward-control-surface mx-auto max-w-4xl space-y-4 px-3.5 py-4 sm:space-y-5 sm:px-6 sm:py-8"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
              {t("inbox.title")}
            </h1>
            <p className="mt-0.5 max-w-2xl text-xs text-muted-foreground sm:text-sm">
              {t("inbox.subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 gap-1 px-2.5 sm:h-8"
              onClick={handleRefresh}
            >
              <Icon name="RotateCcw" className="size-3.5" aria-hidden="true" />
              <span>{t("common.refresh")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-9 gap-1 sm:h-8"
              disabled={stewards.length === 0 || !selectedStewardId}
              onClick={() => setNewItemOpen(true)}
            >
              <Icon name="Plus" className="size-3.5" aria-hidden="true" />
              {t("inbox.addItem")}
            </Button>
          </div>
        </div>

        <Tabs
          value={tab}
          onValueChange={(value) => {
            if (value === "needs_you" || value === "active" || value === "closed") {
              navigate.toInbox(value, { replace: true });
            }
          }}
        >
          <TabsList className="steward-segmented grid h-auto w-full grid-cols-3 rounded-lg border border-border bg-muted/20 p-0.5 sm:inline-flex sm:w-auto">
            <TabsTrigger value="needs_you" className="h-8 gap-1.5 px-2.5 text-xs">
              <span>{t("inbox.tab.needsYou")}</span>
              {needsYouCount > 0 ? (
                <Badge
                  variant="outline"
                  className="steward-status-pill steward-status-pill-needs_you h-5 px-1.5 text-[10px] tabular-nums"
                >
                  {needsYouCount}
                </Badge>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="active" className="h-8 gap-1.5 px-2.5 text-xs">
              <span>{t("inbox.tab.active")}</span>
              {activeCount > 0 ? (
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {activeCount}
                </span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="closed" className="h-8 gap-1.5 px-2.5 text-xs">
              <span>{t("inbox.tab.closed")}</span>
              {closedCount > 0 ? (
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {closedCount}
                </span>
              ) : null}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 sm:max-w-64">
            <Icon
              name="Search"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={query}
              maxLength={200}
              aria-label={t("inbox.searchPlaceholder")}
              placeholder={t("inbox.searchPlaceholder")}
              className="h-9 pl-8 text-xs sm:h-8"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery("");
                }
              }}
            />
          </div>
          <label htmlFor={selectId} className="sr-only">
            {t("inbox.filterBySteward")}
          </label>
          <Select value={stewardFilter} onValueChange={setStewardFilter}>
            <SelectTrigger id={selectId} className="h-9 w-40 text-xs sm:h-8">
              <SelectValue placeholder={t("inbox.allStewards")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_STEWARDS}>
                {t("inbox.allStewards")}
              </SelectItem>
              {stewards.map((entry) => (
                <SelectItem key={entry.steward.id} value={entry.steward.id}>
                  {entry.steward.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {hasActiveFilters ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 px-2 text-xs sm:h-8"
              onClick={clearFilters}
            >
              {t("inbox.clearFilters")}
            </Button>
          ) : null}
        </div>

        {loading && items.length === 0 ? (
          <div className="space-y-2">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : error && items.length === 0 ? (
          <StewardErrorBanner
            title={t("inbox.loadError")}
            message={error}
            onRetry={refresh}
          />
        ) : stewards.length === 0 ? (
          <EmptyStatePanel className="space-y-3 py-10">
            <div className="mx-auto flex size-10 items-center justify-center rounded-xl border border-border bg-card">
              <Icon
                name="steward-inbox"
                className="size-5 text-foreground"
                aria-hidden="true"
              />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                {t("inbox.noStewardsTitle")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("inbox.noStewardsHint")}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              className="gap-1"
              onClick={() => setNewStewardOpen(true)}
            >
              <Icon name="Plus" className="size-3.5" aria-hidden="true" />
              {t("inbox.noStewardsCta")}
            </Button>
          </EmptyStatePanel>
        ) : visibleItems.length === 0 ? (
          <EmptyStatePanel className="space-y-2 py-10">
            {hasActiveFilters ? (
              <>
                <p className="text-sm font-medium text-foreground">
                  {t("inbox.noMatch")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("inbox.noMatchHint")}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-1"
                  onClick={clearFilters}
                >
                  {t("inbox.clearFilters")}
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm font-medium text-foreground">
                  {t("inbox.empty")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t(emptyHintKey)}
                </p>
              </>
            )}
          </EmptyStatePanel>
        ) : (
          <div className="space-y-3">
            {visibleItems.map((item) =>
              item.state === "needs_you" && tab === "needs_you"
                ? renderNeedsYouCard(item)
                : renderCompactCard(item),
            )}
          </div>
        )}
      </div>

      {selectedStewardId ? (
        <NewItemDialog
          stewardId={selectedStewardId}
          open={newItemOpen}
          onOpenChange={setNewItemOpen}
          onCreated={() => {
            refresh();
            invalidateStewardScopes(selectedStewardId, ["items", "stewards"]);
          }}
        />
      ) : null}

      <NewStewardDialog
        open={newStewardOpen}
        onOpenChange={setNewStewardOpen}
      />
    </ScrollArea>
  );
}
