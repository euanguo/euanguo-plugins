import {
  classifyItemGroup,
  groupStewardItems,
  type StewardItemGroupedBucket,
} from "../domain/items.ts";
import type { StewardItemGroup, StewardItemRecord } from "../domain/types.ts";

export type StewardItemFilter = "all" | "needs_you" | "working" | "waiting" | "closed";

export const STEWARD_GROUP_LABELS: Record<StewardItemGroup, string> = {
  needs_you: "Needs you",
  working: "Working",
  waiting: "Waiting",
  planned: "Planned",
  snoozed: "Snoozed",
  stale: "Stale",
  closed: "Closed",
};

export const STEWARD_FILTER_LABELS: Record<StewardItemFilter, string> = {
  all: "All",
  needs_you: "Needs you",
  working: "Working",
  waiting: "Waiting",
  closed: "Closed",
};

export function matchesItemFilter(
  item: StewardItemRecord,
  filter: StewardItemFilter,
  nowMs: number,
): boolean {
  if (filter === "all") return true;
  const group = classifyItemGroup(item, nowMs);
  if (filter === "needs_you") return group === "needs_you";
  if (filter === "working") return group === "working";
  if (filter === "waiting") return group === "waiting" || group === "snoozed";
  return group === "closed";
}

export function matchesItemQuery(item: StewardItemRecord, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (item.title.toLowerCase().includes(q)) return true;
  if (item.description.toLowerCase().includes(q)) return true;
  if (item.statusNote.toLowerCase().includes(q)) return true;
  if (item.waitReason?.toLowerCase().includes(q)) return true;
  if (item.links.some((link) => link.label.toLowerCase().includes(q) || link.target.toLowerCase().includes(q))) {
    return true;
  }
  return false;
}

export function buildVisibleItemBuckets(
  items: readonly StewardItemRecord[],
  options: {
    readonly filter: StewardItemFilter;
    readonly query: string;
    readonly nowMs: number;
  },
): {
  readonly buckets: readonly StewardItemGroupedBucket[];
  readonly orderedItems: readonly StewardItemRecord[];
  readonly needsYouItems: readonly StewardItemRecord[];
} {
  const searched = items.filter((item) => matchesItemQuery(item, options.query));
  const grouped = groupStewardItems(searched, options.nowMs);
  // Needs you always leads and is never hidden by non-matching filters.
  const needsYouItems = grouped.find((b) => b.group === "needs_you")?.items ?? [];
  const filteredBuckets = grouped
    .map((bucket) => {
      if (bucket.group === "needs_you") {
        return bucket;
      }
      if (options.filter === "needs_you") {
        return { ...bucket, items: [] as readonly StewardItemRecord[] };
      }
      return {
        ...bucket,
        items: bucket.items.filter((item) =>
          matchesItemFilter(item, options.filter, options.nowMs),
        ),
      };
    })
    .filter((bucket) => bucket.items.length > 0);
  const orderedItems = filteredBuckets.flatMap((bucket) => bucket.items);
  return {
    buckets: filteredBuckets,
    orderedItems,
    needsYouItems,
  };
}
