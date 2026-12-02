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

export type FocusLaneId = "attention" | "working" | "recent";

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

const ATTENTION_KINDS: ReadonlySet<FamilyStatusKind> = new Set([
  "failed",
  "needs-you",
  "unread",
]);

const URGENCY_RANK: Readonly<Record<FamilyStatusKind, number>> = {
  failed: 0,
  "needs-you": 1,
  unread: 2,
  working: 3,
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
 * Group visible families into three cross-project triage lanes:
 * `Needs attention` (failed / needs-you / unread), `Working`, and `Recent`.
 */
export function buildFocusLanes(input: {
  readonly projectGroups: readonly ProjectThreadGroup[];
  readonly now: number;
  readonly excludeRootIds?: ReadonlySet<string>;
}): FocusLane[] {
  const attention: FocusEntry[] = [];
  const working: FocusEntry[] = [];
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
      if (ATTENTION_KINDS.has(statusKind)) attention.push(entry);
      else if (statusKind === "working") working.push(entry);
      else recent.push(entry);
    }
  }

  attention.sort(compareAttentionEntries);
  working.sort(compareEntriesByRecency);
  recent.sort(compareEntriesByRecency);

  const lanes: FocusLane[] = [];
  if (attention.length > 0) {
    lanes.push({ id: "attention", label: "Needs attention", entries: attention });
  }
  if (working.length > 0) {
    lanes.push({ id: "working", label: "Working", entries: working });
  }
  if (recent.length > 0) {
    lanes.push({ id: "recent", label: "Recent", entries: recent });
  }
  return lanes;
}

/**
 * Extract active working / attention families for the optional `Working` strip
 * above the project tree in Tree mode.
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
