import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Skeleton } from "@bb-ui/skeleton";
import { useStewardItems } from "../../hooks/use-steward-data.ts";
import type { StewardSummaryView } from "../../lib/domain/types.ts";

const MAX_ASKS_SHOWN = 3;

export function StewardHoverNeedsYou({
  summary,
  enabled,
  onReview,
}: {
  readonly summary: StewardSummaryView;
  readonly enabled: boolean;
  readonly onReview: () => void;
}) {
  const { items, loading } = useStewardItems(summary.steward.id, enabled);
  const needsYouItems = items.filter((item) => item.state === "needs_you");
  const visible = needsYouItems.slice(0, MAX_ASKS_SHOWN);
  const remaining = Math.max(0, needsYouItems.length - visible.length);
  const total = Math.max(summary.now.needsYouCount, needsYouItems.length);

  if (total === 0) return null;

  return (
    <div
      className="space-y-2"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-foreground">
            {total} {total === 1 ? "thing needs" : "things need"} you
          </div>
          <div className="truncate text-[11px] text-muted-foreground">
            {summary.steward.name}
          </div>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={(event) => {
            event.stopPropagation();
            onReview();
          }}
        >
          <span>Review</span>
          <Icon name="ArrowRight" className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      {loading && visible.length === 0 ? (
        <div className="space-y-1.5">
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-4/5" />
        </div>
      ) : visible.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {summary.now.headline || "Waiting for your review."}
        </p>
      ) : (
        <div className="space-y-1.5">
          {visible.map((item) => {
            const hasDecision = item.decisions.some((d) => !d.resolvedValue?.trim());
            return (
              <div key={item.uid} className="flex items-start gap-2 text-xs">
                <Icon
                  name={hasDecision ? "CircleHelp" : "Inbox"}
                  className="mt-0.5 size-3.5 shrink-0 text-amber-500"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">{item.title}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {hasDecision ? "Waiting for your answer" : "Flagged for you"}
                  </div>
                </div>
              </div>
            );
          })}
          {remaining > 0 ? (
            <div className="pl-5 text-[11px] text-muted-foreground">
              +{remaining} more {remaining === 1 ? "ask" : "asks"}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
