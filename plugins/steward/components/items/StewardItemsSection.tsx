import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@bb-ui/hover-card";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { cn } from "../../bb-ui/lib/utils.ts";
import type {
  StewardItemGroup,
  StewardItemRecord,
  StewardItemState,
} from "../../lib/domain/types.ts";
import { useStewardI18n, type StewardMessageKey } from "../../lib/i18n/index.ts";
import { formatRelativeTime } from "../../lib/ui/format.ts";
import {
  buildVisibleItemBuckets,
  type StewardItemFilter,
} from "../../lib/ui/item-filters.ts";
import { StewardItemHoverCard } from "./StewardItemHoverCard.tsx";
import { StewardNeedsYouSection } from "./StewardNeedsYouSection.tsx";

const ITEM_STATE_LABEL_KEYS: Record<StewardItemState, StewardMessageKey> = {
  needs_you: "state.needs_you",
  working: "state.working",
  waiting: "state.waiting",
  planned: "state.planned",
  done: "state.done",
  canceled: "state.canceled",
};

const ITEM_GROUP_LABEL_KEYS: Record<StewardItemGroup, StewardMessageKey> = {
  needs_you: "state.needs_you",
  working: "state.working",
  waiting: "state.waiting",
  planned: "state.planned",
  snoozed: "state.snoozed",
  stale: "state.stale",
  closed: "state.closed",
};

function ItemRow({
  item,
  onOpen,
  registerRef,
}: {
  readonly item: StewardItemRecord;
  readonly onOpen: (uid: string) => void;
  readonly registerRef: (uid: string, node: HTMLElement | null) => void;
}) {
  const [hoverOpen, setHoverOpen] = useState(false);
  const { t } = useStewardI18n();

  return (
    <HoverCard
      open={hoverOpen}
      onOpenChange={setHoverOpen}
      openDelay={260}
      closeDelay={120}
    >
      <HoverCardTrigger asChild>
        <Button
          ref={(node) => registerRef(item.uid, node)}
          type="button"
          variant="ghost"
          data-steward-item-row={item.uid}
          onClick={() => onOpen(item.uid)}
          className={cn(
            "group h-auto w-full items-start justify-start gap-2 rounded-md border border-transparent px-2 py-1.5 text-left font-normal whitespace-normal hover:bg-accent/60",
            item.state === "done" || item.state === "canceled" ? "opacity-75" : "",
          )}
        >
          <span className="mt-1.5 flex size-2 shrink-0 items-center justify-center">
            {item.hasUnseen ? (
              <span
                role="img"
                aria-label={t("items.unseenUpdate")}
                className="size-2 rounded-full bg-primary"
              />
            ) : item.state === "needs_you" ? (
              <span className="size-2 rounded-full bg-amber-500" />
            ) : item.state === "working" ? (
              <span className="size-2 rounded-full bg-sky-500 motion-safe:animate-pulse" />
            ) : item.state === "waiting" ? (
              <span className="size-2 rounded-full bg-muted-foreground/60" />
            ) : (
              <span className="size-1.5 rounded-full bg-muted-foreground/35" />
            )}
          </span>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                {item.title}
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                {formatRelativeTime(item.updatedAt)}
              </span>
            </div>
            {item.waitReason || item.statusNote || item.links.length > 0 || item.snoozedUntil ? (
              <div className="flex flex-wrap items-center gap-1">
                {item.waitReason ? (
                  <span className="max-w-full truncate text-[11px] text-muted-foreground">
                    {item.waitReason}
                  </span>
                ) : item.statusNote ? (
                  <span className="max-w-full truncate text-[11px] text-muted-foreground">
                    {item.statusNote}
                  </span>
                ) : null}
                {item.snoozedUntil && item.snoozedUntil > Date.now() ? (
                  <Pill variant="outline" size="sm">
                    {t("items.snoozed")}
                  </Pill>
                ) : null}
                {item.links.length > 0 ? (
                  <Badge variant="outline" className="text-[10px]">
                    {item.links.length === 1
                      ? t("items.linkCountOne")
                      : t("items.linkCountMany", { count: item.links.length })}
                  </Badge>
                ) : null}
              </div>
            ) : null}
          </div>
        </Button>
      </HoverCardTrigger>
      <HoverCardContent
        side="left"
        align="start"
        sideOffset={8}
        className="w-72 p-3"
        onClick={(event) => event.stopPropagation()}
      >
        {hoverOpen ? (
          <StewardItemHoverCard
            item={item}
            onOpenPane={() => onOpen(item.uid)}
            onCloseHover={() => setHoverOpen(false)}
          />
        ) : null}
      </HoverCardContent>
    </HoverCard>
  );
}

export function StewardItemsSection({
  items,
  filter,
  query,
  nowMs,
  onOpenItem,
  onNewItem,
  onClearSearch,
  needsYouRef,
  registerRowRef,
}: {
  readonly items: readonly StewardItemRecord[];
  readonly filter: StewardItemFilter;
  readonly query: string;
  readonly nowMs: number;
  readonly onOpenItem: (uid: string) => void;
  readonly onNewItem: () => void;
  readonly onClearSearch: () => void;
  readonly needsYouRef?: React.RefObject<HTMLDivElement | null>;
  readonly registerRowRef: (uid: string, node: HTMLElement | null) => void;
}) {
  const { t } = useStewardI18n();
  const { buckets, needsYouItems } = buildVisibleItemBuckets(items, {
    filter,
    query,
    nowMs,
  });

  const nonNeedsYouBuckets = buckets.filter((bucket) => bucket.group !== "needs_you");
  const displaySections: Array<{
    readonly key: string;
    readonly label: string;
    readonly items: readonly StewardItemRecord[];
  }> = [];
  for (const bucket of nonNeedsYouBuckets) {
    if (bucket.group === "closed") {
      const done = bucket.items.filter((item) => item.state === "done");
      const canceled = bucket.items.filter((item) => item.state === "canceled");
      if (done.length > 0) {
        displaySections.push({
          key: "done",
          label: t(ITEM_STATE_LABEL_KEYS.done),
          items: done,
        });
      }
      if (canceled.length > 0) {
        displaySections.push({
          key: "canceled",
          label: t(ITEM_STATE_LABEL_KEYS.canceled),
          items: canceled,
        });
      }
      continue;
    }
    displaySections.push({
      key: bucket.group,
      label: t(ITEM_GROUP_LABEL_KEYS[bucket.group]),
      items: bucket.items,
    });
  }
  const hasWorking = nonNeedsYouBuckets.some(
    (bucket) => bucket.group === "working" && bucket.items.length > 0,
  );
  const allEmpty = needsYouItems.length === 0 && displaySections.length === 0;

  if (allEmpty) {
    if (query.trim()) {
      return (
        <EmptyStatePanel className="space-y-2 py-5">
          <p className="text-xs">{t("items.noMatch", { query: query.trim() })}</p>
          <Button type="button" variant="outline" size="sm" onClick={onClearSearch}>
            {t("sidebar.clearSearch")}
          </Button>
        </EmptyStatePanel>
      );
    }
    return (
      <EmptyStatePanel className="space-y-2 py-5">
        <div className="mx-auto flex size-8 items-center justify-center rounded-full border border-border bg-card">
          <Icon name="Check" className="size-4 text-muted-foreground" aria-hidden="true" />
        </div>
        <div className="space-y-0.5">
          <p className="text-xs font-medium text-foreground">{t("items.allClear")}</p>
          <p className="text-xs text-muted-foreground">
            {t("items.allClearDesc")}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onNewItem}>
          <Icon name="Plus" className="size-3.5" aria-hidden="true" />
          <span>{t("inspector.items.new")}</span>
        </Button>
      </EmptyStatePanel>
    );
  }

  return (
    <div className="space-y-3">
      <StewardNeedsYouSection
        items={needsYouItems}
        sectionRef={needsYouRef}
        renderRow={(item) => (
          <ItemRow
            key={item.uid}
            item={item}
            onOpen={onOpenItem}
            registerRef={registerRowRef}
          />
        )}
      />

      {needsYouItems.length === 0 && !hasWorking && filter === "all" && !query.trim() ? (
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-2 text-xs text-muted-foreground">
          <Icon name="Check" className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{t("items.allClearInline")}</span>
        </div>
      ) : null}

      {displaySections.map((section) => (
        <section key={section.key} className="space-y-1">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-xs font-medium text-muted-foreground">
              {section.label}
            </h3>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {section.items.length}
            </span>
          </div>
          <div className="space-y-0.5">
            {section.items.map((item) => (
              <ItemRow
                key={item.uid}
                item={item}
                onOpen={onOpenItem}
                registerRef={registerRowRef}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
