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
import type { StewardItemRecord } from "../../lib/domain/types.ts";
import { formatRelativeTime } from "../../lib/ui/format.ts";
import {
  STEWARD_GROUP_LABELS,
  buildVisibleItemBuckets,
  type StewardItemFilter,
} from "../../lib/ui/item-filters.ts";
import { StewardItemHoverCard } from "./StewardItemHoverCard.tsx";
import { StewardNeedsYouSection } from "./StewardNeedsYouSection.tsx";

function ItemRow({
  item,
  onOpen,
  registerRef,
}: {
  readonly item: StewardItemRecord;
  readonly onOpen: (uid: string) => void;
  readonly registerRef: (uid: string, node: HTMLDivElement | null) => void;
}) {
  const [hoverOpen, setHoverOpen] = useState(false);

  return (
    <HoverCard
      open={hoverOpen}
      onOpenChange={setHoverOpen}
      openDelay={260}
      closeDelay={120}
    >
      <HoverCardTrigger asChild>
        <div
          ref={(node) => registerRef(item.uid, node)}
          role="button"
          tabIndex={0}
          data-steward-item-row={item.uid}
          onClick={() => onOpen(item.uid)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onOpen(item.uid);
            }
          }}
          className={cn(
            "group flex w-full cursor-pointer items-start gap-2 rounded-md border border-transparent px-2 py-1.5 text-left transition-colors outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-ring",
            item.state === "done" || item.state === "canceled" ? "opacity-75" : "",
          )}
        >
          <span className="mt-1.5 flex size-2 shrink-0 items-center justify-center">
            {item.hasUnseen ? (
              <span
                role="img"
                aria-label="Unseen update"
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
                    Snoozed
                  </Pill>
                ) : null}
                {item.links.length > 0 ? (
                  <Badge variant="outline" className="text-[10px]">
                    {item.links.length} link{item.links.length === 1 ? "" : "s"}
                  </Badge>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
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
  readonly registerRowRef: (uid: string, node: HTMLDivElement | null) => void;
}) {
  const { buckets, needsYouItems } = buildVisibleItemBuckets(items, {
    filter,
    query,
    nowMs,
  });

  const nonNeedsYouBuckets = buckets.filter((bucket) => bucket.group !== "needs_you");
  const hasWorking = nonNeedsYouBuckets.some(
    (bucket) => bucket.group === "working" && bucket.items.length > 0,
  );
  const allEmpty = needsYouItems.length === 0 && nonNeedsYouBuckets.length === 0;

  if (allEmpty) {
    if (query.trim()) {
      return (
        <EmptyStatePanel className="space-y-2 py-5">
          <p className="text-xs">No items match “{query.trim()}”.</p>
          <Button type="button" variant="outline" size="sm" onClick={onClearSearch}>
            Clear search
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
          <p className="text-xs font-medium text-foreground">All clear</p>
          <p className="text-xs text-muted-foreground">
            Nothing needs you or is actively running right now.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onNewItem}>
          <Icon name="Plus" className="size-3.5" aria-hidden="true" />
          <span>New item</span>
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
          <Icon name="CheckCircle2" className="size-3.5 shrink-0" aria-hidden="true" />
          <span>All clear — no open asks or active work.</span>
        </div>
      ) : null}

      {nonNeedsYouBuckets.map((bucket) => (
        <section key={bucket.group} className="space-y-1">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-xs font-medium text-muted-foreground">
              {STEWARD_GROUP_LABELS[bucket.group]}
            </h3>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {bucket.items.length}
            </span>
          </div>
          <div className="space-y-0.5">
            {bucket.items.map((item) => (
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
