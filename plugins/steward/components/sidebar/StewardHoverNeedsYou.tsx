import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Skeleton } from "@bb-ui/skeleton";
import { useStewardItems } from "../../hooks/use-steward-data.ts";
import type { StewardSummaryView } from "../../lib/domain/types.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";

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
  const { t } = useStewardI18n();
  const { items, loading } = useStewardItems(summary.steward.id, enabled);
  const needsYouItems = items.filter((item) => item.state === "needs_you");
  const visible = needsYouItems.slice(0, MAX_ASKS_SHOWN);
  const remaining = Math.max(0, needsYouItems.length - visible.length);
  const total = Math.max(summary.now.needsYouCount, needsYouItems.length);

  if (total === 0) return null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-foreground">
            {t("sidebar.hover.needsYou", { count: total })}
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
          <span>{t("sidebar.hover.review")}</span>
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
          {summary.now.headline || t("sidebar.hover.fallback")}
        </p>
      ) : (
        <div className="space-y-1.5">
          {visible.map((item) => {
            const hasDecision = item.decisions.some((d) => !d.resolvedValue?.trim());
            return (
              <div key={item.uid} className="flex items-start gap-2 text-xs">
                <Icon
                  name={hasDecision ? "CircleQuestion" : "AlertCircle"}
                  className="mt-0.5 size-3.5 shrink-0 text-amber-500"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">{item.title}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {hasDecision
                      ? t("sidebar.hover.waitingAnswer")
                      : t("sidebar.hover.flagged")}
                  </div>
                </div>
              </div>
            );
          })}
          {remaining > 0 ? (
            <div className="pl-5 text-[11px] text-muted-foreground">
              {t("sidebar.hover.moreAsks", { count: remaining })}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
