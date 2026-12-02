/**
 * Pure Focus-inbox & Working-section projections over Harbor's project families.
 *
 * Focus mode reuses Harbor's `ThreadFamily` and lifecycle rules so pins, child
 * agents, snooze/settle shelves, drag/split behavior, and group-scope filters
 * remain consistent across all sidebar modes.
 */

import type { PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import { familyStatus, type FamilyStatusKind } from "./family-status.ts";
import type { ProjectThreadGroup, ThreadFamily } from "./inbox.ts";
import { familyUpdatedAt } from "./thread-management.ts";

export type FocusLaneId = "needs-you" | "working" | "unread" | "recent";

export interface FocusEntry {
  readonly family: ThreadFamily;
  readonly project: PluginSidebarProject;
  readonly statusKind: FamilyStatusKind;
  readonly updatedAt: number;
}

export interface FocusLane {
  readonly id: FocusLaneId;
  readonly label: string;
  readonly entries: readonly FocusEntry[];
}

export interface WorkingEntry {
  readonly family: ThreadFamily;
  readonly project: PluginSidebarProject;
  readonly statusKind: FamilyStatusKind;
  readonly updatedAt: number;
}

const URGENCY_RANK: Readonly<Record<FamilyStatusKind, number>> = {
  failed: 0,
  "needs-you": 1,
  working: 2,
  unread: 3,
  inactive: 4,
  stale: 5,
};

function compareEntriesByRecency(left: FocusEntry, right: FocusEntry): number {
  return (
    right.updatedAt - left.updatedAt ||
    left.family.root.id.localeCompare(right.family.root.id)
  );
}

function compareAttentionEntries(left: FocusEntry, right: FocusEntry): number {
  const rankDiff = URGENCY_RANK[left.statusKind] - URGENCY_RANK[right.statusKind];
  if (rankDiff !== 0) return rankDiff;
  return compareEntriesByRecency(left, right);
}

/**
 * Group visible families into four distinct cross-project triage lanes:
 * `Needs you` (failed / needs-you blockers), `Working` (active execution),
 * `Unread` (completed activity awaiting review), and `Recent`.
 * Empty lanes are omitted automatically.
 */
export function buildFocusLanes(input: {
  readonly projectGroups: readonly ProjectThreadGroup[];
  readonly now: number;
  readonly excludeRootIds?: ReadonlySet<string>;
}): FocusLane[] {
  const needsYou: FocusEntry[] = [];
  const working: FocusEntry[] = [];
  const unread: FocusEntry[] = [];
  const recent: FocusEntry[] = [];
  const excluded = input.excludeRootIds;

  for (const group of input.projectGroups) {
    for (const family of group.families) {
      if (excluded?.has(family.root.id)) continue;
      const members = [family.root, ...family.children];
      const statusKind = familyStatus(members, input.now).kind;
      const entry: FocusEntry = {
        family,
        project: group.project,
        statusKind,
        updatedAt: familyUpdatedAt(family),
      };
      if (statusKind === "failed" || statusKind === "needs-you") {
        needsYou.push(entry);
      } else if (statusKind === "working") {
        working.push(entry);
      } else if (statusKind === "unread") {
        unread.push(entry);
      } else {
        recent.push(entry);
      }
    }
  }

  needsYou.sort(compareAttentionEntries);
  working.sort(compareEntriesByRecency);
  unread.sort(compareEntriesByRecency);
  recent.sort(compareEntriesByRecency);

  const lanes: FocusLane[] = [];
  if (needsYou.length > 0) {
    lanes.push({ id: "needs-you", label: "Needs you", entries: needsYou });
  }
  if (working.length > 0) {
    lanes.push({ id: "working", label: "Working", entries: working });
  }
  if (unread.length > 0) {
    lanes.push({ id: "unread", label: "Unread", entries: unread });
  }
  if (recent.length > 0) {
    lanes.push({ id: "recent", label: "Recent", entries: recent });
  }
  return lanes;
}

/**
 * Extract active blocking and running families for the optional `Active` strip
 * above the project tree in Tree mode (`failed > needs-you > working`).
 */
export function buildWorkingEntries(input: {
  readonly projectGroups: readonly ProjectThreadGroup[];
  readonly now: number;
  readonly excludeRootIds?: ReadonlySet<string>;
}): {
  readonly entries: readonly WorkingEntry[];
  readonly extractedRootIds: ReadonlySet<string>;
} {
  const entries: WorkingEntry[] = [];
  const extractedRootIds = new Set<string>();
  const excluded = input.excludeRootIds;

  for (const group of input.projectGroups) {
    for (const family of group.families) {
      if (excluded?.has(family.root.id)) continue;
      const statusKind = familyStatus(
        [family.root, ...family.children],
        input.now,
      ).kind;
      if (statusKind !== "working" && statusKind !== "needs-you" && statusKind !== "failed") {
        continue;
      }
      extractedRootIds.add(family.root.id);
      entries.push({
        family,
        project: group.project,
        statusKind,
        updatedAt: familyUpdatedAt(family),
      });
    }
  }

  entries.sort((left, right) => compareAttentionEntries(left, right));
  return { entries, extractedRootIds };
}
