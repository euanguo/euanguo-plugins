/**
 * Personal Bots (`bb--bots`) domain helpers.
 *
 * Unlike workspace-bound coding threads, BB's built-in Bots run server-side with
 * `environment === null` and carry persistent memory / follow-up schedules.
 * Grouping them into a dedicated, optional sidebar section keeps every active
 * bot immediately reachable in both Tree and Workspaces modes without splitting
 * single-checkout projects into artificial multi-workspace trees.
 */

import type { PluginSidebarProject, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { familyStatus, type FamilyStatusKind } from "./family-status.ts";
import { projectInScope, type GroupScope } from "./groups.ts";
import type { ProjectThreadGroup, ThreadFamily } from "./inbox.ts";
import { rollupThreads, type StatusRollup } from "./rollup.ts";
import type { BotsSectionScope } from "./sidebar-section-layout.ts";

export const BOT_PROVIDER_ID = "bb--bots";

export function isBotThread(
  thread: Pick<PluginSidebarThread, "providerId">,
): boolean {
  return thread.providerId === BOT_PROVIDER_ID;
}

export function isBotFamily(family: Pick<ThreadFamily, "root">): boolean {
  return isBotThread(family.root);
}

export interface BotEntry {
  readonly project: PluginSidebarProject;
  readonly projectId: string;
  readonly projectName: string;
  readonly family: ThreadFamily;
  readonly statusKind: FamilyStatusKind;
  readonly updatedAt: number;
}

export interface BotExtractionResult {
  readonly entries: BotEntry[];
  readonly extractedRootIds: ReadonlySet<string>;
  readonly rollup: StatusRollup;
}

const BOT_STATUS_PRIORITY: Readonly<Record<FamilyStatusKind, number>> = {
  failed: 0,
  "needs-you": 1,
  working: 2,
  unread: 3,
  inactive: 4,
  stale: 5,
};

function latestActivityOf(family: ThreadFamily): number {
  let latest = family.root.updatedAt;
  for (const child of family.children) {
    if (child.updatedAt > latest) latest = child.updatedAt;
  }
  return latest;
}

/**
 * Extracts active Bot families from project groups into a flat, attention-sorted
 * list and reports their root IDs so the project/workspace tree can omit them
 * without rendering duplicate `FamilyRow` instances.
 */
export function extractBotFamilies(input: {
  readonly projectGroups: readonly ProjectThreadGroup[];
  readonly scope: Exclude<BotsSectionScope, "off">;
  readonly groupScope: GroupScope;
  readonly assignment: Readonly<Record<string, string>>;
  readonly organizationIds: ReadonlySet<string>;
  readonly containerProjectIds: ReadonlySet<string>;
  readonly now: number;
}): BotExtractionResult {
  const {
    projectGroups,
    scope,
    groupScope,
    assignment,
    organizationIds,
    containerProjectIds,
    now,
  } = input;

  const entries: BotEntry[] = [];
  const extractedRootIds = new Set<string>();
  const allThreads: PluginSidebarThread[] = [];

  for (const group of projectGroups) {
    if (containerProjectIds.has(group.project.id)) continue;
    if (
      scope === "active-group" &&
      groupScope.kind !== "all" &&
      !projectInScope(groupScope, assignment, organizationIds, group.project.id)
    ) {
      continue;
    }
    for (const family of group.families) {
      if (!isBotFamily(family)) continue;
      const members = [family.root, ...family.children];
      const statusKind = familyStatus(members, now).kind;
      entries.push({
        project: group.project,
        projectId: group.project.id,
        projectName: group.project.name,
        family,
        statusKind,
        updatedAt: latestActivityOf(family),
      });
      extractedRootIds.add(family.root.id);
      allThreads.push(...members);
    }
  }

  entries.sort(
    (left, right) =>
      BOT_STATUS_PRIORITY[left.statusKind] - BOT_STATUS_PRIORITY[right.statusKind] ||
      Number(right.family.root.isPinned) - Number(left.family.root.isPinned) ||
      right.updatedAt - left.updatedAt ||
      left.family.root.id.localeCompare(right.family.root.id),
  );

  return {
    entries,
    extractedRootIds,
    rollup: rollupThreads(allThreads, now),
  };
}
