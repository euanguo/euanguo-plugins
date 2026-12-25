import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import type { StewardItemRecord } from "../../lib/domain/types.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";

const NEEDS_YOU_VISIBLE_CAP = 5;

export function StewardNeedsYouSection({
  items,
  renderRow,
  sectionRef,
}: {
  readonly items: readonly StewardItemRecord[];
  readonly renderRow: (item: StewardItemRecord) => React.ReactNode;
  readonly sectionRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const [expanded, setExpanded] = useState(false);
  const { t } = useStewardI18n();

  if (items.length === 0) return null;

  const visible = expanded ? items : items.slice(0, NEEDS_YOU_VISIBLE_CAP);
  const hiddenCount = Math.max(0, items.length - visible.length);

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      data-steward-needs-you-section=""
      aria-label={t("items.needsYou")}
      className="space-y-1.5 rounded-lg border border-border bg-card p-2.5 outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-amber-500" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-foreground">{t("items.needsYou")}</h3>
        </div>
        <Badge variant="default" className="tabular-nums">
          {items.length}
        </Badge>
      </div>

      <div className="space-y-0.5">{visible.map((item) => renderRow(item))}</div>

      {hiddenCount > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start text-muted-foreground"
          onClick={() => setExpanded(true)}
        >
          {t("items.showMore", { count: hiddenCount })}
        </Button>
      ) : expanded && items.length > NEEDS_YOU_VISIBLE_CAP ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start text-muted-foreground"
          onClick={() => setExpanded(false)}
        >
          {t("items.showLess")}
        </Button>
      ) : null}
    </section>
  );
}
