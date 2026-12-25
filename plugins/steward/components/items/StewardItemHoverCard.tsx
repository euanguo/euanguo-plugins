import { useState } from "react";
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
  advanceHoverAnswer,
  createInitialHoverAnswerState,
  inspectHoverAnswerability,
  sortRecommendedOptions,
  type HoverAnswerState,
} from "../../lib/ui/hover-answer.ts";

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

  if (item.state === "needs_you") {
    const check = inspectHoverAnswerability(item.decisions);

    if (!check.interactive) {
      const prompt =
        item.decisions.find((d) => !d.resolvedValue?.trim())?.prompt ||
        item.description ||
        item.statusNote ||
        "Open item to respond.";
      return (
        <div className="space-y-2">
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
              {check.reason === "requires_free_text" ? "Write answer" : "Open to answer"}
            </span>
            <Icon name="ArrowRight" className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      );
    }

    const total = item.decisions.length;
    const stepIndex = Math.min(answerState.stepIndex, total - 1);
    const activeDecision = item.decisions[stepIndex];
    const sortedOptions = sortRecommendedOptions(activeDecision.options);

    const handlePick = async (value: string) => {
      if (sending) return;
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
          const matched = outcome.answers.find((a) => a.decisionId === decision.id);
          return matched
            ? { ...decision, resolvedValue: matched.value, resolvedBy: "owner", resolvedAt: Date.now() }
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
    };

    return (
      <div className="space-y-2">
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
          {sortedOptions.map((option) => {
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
                {isSendingThis ? (
                  <Icon
                    name="LoaderCircle"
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
              </Button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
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
