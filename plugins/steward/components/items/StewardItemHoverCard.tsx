import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  optimisticUpsertItem,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import type { StewardItemRecord } from "../../lib/domain/types.ts";
import {
  hasPortaledOverlayAbove,
  isEditableElement,
} from "../../lib/ui/escape-guard.ts";
import {
  advanceHoverAnswer,
  createInitialHoverAnswerState,
  inspectHoverAnswerability,
  sortRecommendedOptions,
  type HoverAnswerState,
} from "../../lib/ui/hover-answer.ts";
import { decisionAllowsFreeText } from "../../lib/ui/inbox-answer.ts";

export interface StewardItemHoverCardProps {
  readonly item: StewardItemRecord;
  readonly onOpenPane: () => void;
  readonly onCloseHover: () => void;
}

export function StewardItemHoverCard({
  item,
  onOpenPane,
  onCloseHover,
}: StewardItemHoverCardProps) {
  const rpc = useStewardRpcClient();
  const [answerState, setAnswerState] = useState<HoverAnswerState>(() =>
    createInitialHoverAnswerState(item.decisions),
  );
  const [sending, setSending] = useState(false);
  const [pickedValue, setPickedValue] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const isNeedsYou = item.state === "needs_you";
  const check = isNeedsYou
    ? inspectHoverAnswerability(item.decisions)
    : null;
  const interactive = Boolean(check?.interactive);
  const total = item.decisions.length;
  const stepIndex = Math.min(answerState.stepIndex, Math.max(0, total - 1));
  const activeDecision = total > 0 ? item.decisions[stepIndex] : undefined;
  const sortedOptions = useMemo(
    () => (activeDecision ? sortRecommendedOptions(activeDecision.options) : []),
    [activeDecision],
  );
  const activeAllowsFreeText = activeDecision
    ? decisionAllowsFreeText(activeDecision)
    : false;

  const handlePick = useCallback(
    async (value: string) => {
      if (sending || !interactive || !activeDecision) return;
      const outcome = advanceHoverAnswer(
        item.decisions,
        answerState,
        activeDecision.id,
        value,
      );
      if (outcome.kind === "open_pane") {
        onCloseHover();
        onOpenPane();
        return;
      }
      if (outcome.kind === "next") {
        setAnswerState(outcome.state);
        return;
      }
      setSending(true);
      setPickedValue(value);
      const previous = item;
      optimisticUpsertItem({
        ...item,
        state: "working",
        decisions: item.decisions.map((decision) => {
          const matched = outcome.answers.find(
            (a) => a.decisionId === decision.id,
          );
          return matched
            ? {
                ...decision,
                resolvedValue: matched.value,
                resolvedBy: "owner",
                resolvedAt: Date.now(),
              }
            : decision;
        }),
      });
      try {
        const result = await rpc.call("answerItem", {
          uid: item.uid,
          expectedVersion: item.version,
          answers: [...outcome.answers],
        });
        optimisticUpsertItem(result.item);
        invalidateStewardScopes(item.stewardId, ["items", "stewards"]);
        onCloseHover();
      } catch (error) {
        optimisticUpsertItem(previous);
        experimental_showErrorToast({
          error,
          fallbackMessage: "Could not submit answer",
        });
      } finally {
        setSending(false);
        setPickedValue(null);
      }
    },
    [
      sending,
      interactive,
      activeDecision,
      item,
      answerState,
      rpc,
      onCloseHover,
      onOpenPane,
    ],
  );

  // Instant 1..N quick-reply shortcuts matching the visible option order.
  useEffect(() => {
    if (!interactive || sending || !activeDecision) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.isComposing ||
        event.keyCode === 229
      ) {
        return;
      }
      if (isEditableElement(event.target)) return;
      if (cardRef.current && hasPortaledOverlayAbove(cardRef.current)) return;
      if (!/^[1-9]$/.test(event.key)) return;
      const optionIndex = Number.parseInt(event.key, 10) - 1;
      const option = sortedOptions[optionIndex];
      if (!option) return;
      event.preventDefault();
      event.stopPropagation();
      void handlePick(option.value);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [interactive, sending, activeDecision, sortedOptions, handlePick]);

  if (isNeedsYou) {
    const hoverCheck = check ?? inspectHoverAnswerability(item.decisions);

    if (!hoverCheck.interactive) {
      const prompt =
        item.decisions.find((d) => !d.resolvedValue?.trim())?.prompt ||
        item.description ||
        item.statusNote ||
        "Open item to respond.";
      return (
        <div ref={cardRef} className="space-y-2">
          <p className="text-xs font-semibold leading-4 text-foreground">{item.title}</p>
          <p className="line-clamp-3 text-xs leading-snug text-muted-foreground">{prompt}</p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full justify-between"
            onClick={(event) => {
              event.stopPropagation();
              onCloseHover();
              onOpenPane();
            }}
          >
            <span>
              {hoverCheck.reason === "requires_free_text" ? "Write answer" : "Open to answer"}
            </span>
            <Icon name="ArrowRight" className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      );
    }

    if (!activeDecision) return null;

    return (
      <div ref={cardRef} className="space-y-2">
        <p className="text-xs font-semibold leading-4 text-foreground">{item.title}</p>
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">
            {activeDecision.prompt}
          </p>
          {total > 1 ? (
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {stepIndex + 1}/{total}
            </span>
          ) : null}
        </div>
        <div className="space-y-1">
          {sortedOptions.map((option, index) => {
            const isSendingThis = sending && pickedValue === option.value;
            return (
              <Button
                key={option.id}
                type="button"
                variant={option.recommended ? "secondary" : "ghost"}
                size="sm"
                disabled={sending}
                className={cn(
                  "h-auto w-full justify-between whitespace-normal px-2 py-1.5 text-left",
                  option.style === "destructive" && "text-destructive",
                )}
                onClick={(event) => {
                  event.stopPropagation();
                  void handlePick(option.value);
                }}
              >
                <span className="min-w-0 flex-1 break-words">{option.label}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {isSendingThis ? (
                    <Icon
                      name="Loading"
                      className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : option.recommended ? (
                    <Icon
                      name="Star"
                      className="size-3.5 shrink-0 text-amber-500"
                      aria-label="Recommended"
                    />
                  ) : null}
                  {sortedOptions.length > 1 && index < 9 ? (
                    <span
                      className="inline-flex size-5 items-center justify-center rounded border border-border/60 bg-background/60 text-[10px] text-muted-foreground tabular-nums"
                      aria-hidden="true"
                    >
                      {index + 1}
                    </span>
                  ) : null}
                </span>
              </Button>
            );
          })}
        </div>
        {activeAllowsFreeText ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto w-full justify-between whitespace-normal px-2 py-1.5 text-left text-muted-foreground"
            onClick={(event) => {
              event.stopPropagation();
              onCloseHover();
              onOpenPane();
            }}
          >
            <span>Write custom answer…</span>
            <Icon name="ArrowRight" className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={cardRef} className="space-y-1.5">
      <p className="text-xs font-semibold leading-4 text-foreground">{item.title}</p>
      {item.waitReason ? (
        <p className="text-xs text-foreground">
          <span className="text-muted-foreground">Waiting: </span>
          {item.waitReason}
        </p>
      ) : null}
      {item.description ? (
        <p className="line-clamp-3 text-xs leading-snug text-muted-foreground">
          {item.description}
        </p>
      ) : null}
      {item.links.length > 0 ? (
        <div className="flex flex-wrap gap-1 pt-1">
          {item.links.slice(0, 3).map((link) => (
            <Badge key={`${link.kind}:${link.target}`} variant="outline">
              {link.kind}: {link.label}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}
