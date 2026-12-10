/**
 * The writes on projects and the level above them.
 *
 * A rename, a deletion and a group change each touch more than one store, and
 * the sidebar must be told to re-read after all of them. Keeping that sequence
 * here means the RPC and the agent tools cannot drift into one path that
 * publishes and another that forgets.
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { mapConcurrent } from "../lib/domain/concurrent.ts";
import { canonicalGroupIcon } from "../lib/domain/group-icons.ts";
import type { ProjectGroup } from "../lib/domain/groups.ts";
import type { createGroupStore } from "../lib/stores/group-store.ts";
import type { createOrderStore } from "../lib/stores/order-store.ts";
import { SIDEBAR_CHANNEL } from "../lib/realtime-channels.ts";

export interface BatchProjectFailure {
  readonly id: string;
  readonly message: string;
}

export function createProjectService(input: {
  readonly bb: BbPluginApi;
  readonly groups: ReturnType<typeof createGroupStore>;
  readonly orders: ReturnType<typeof createOrderStore>;
  /** Recompute the materialized index after a successful write. */
  readonly refreshIndex: (options?: { readonly afterWrite?: boolean }) => Promise<unknown>;
}) {
  const { bb, groups, orders, refreshIndex } = input;

  const tellSidebar = async (scopes: readonly ("groups" | "order")[]): Promise<void> => {
    const tags: string[] = [];
    for (const scope of scopes) {
      if (scope === "groups") tags.push("groups");
      if (scope === "order") tags.push("order");
    }
    bb.realtime.publish(SIDEBAR_CHANNEL, { scopes });
    if (tags.length > 0) bb.rpc?.experimental_invalidate?.(tags);
    await refreshIndex({ afterWrite: true });
  };

  async function renameProject(projectId: string, name: string) {
    const project = await bb.sdk.projects.update({ projectId, name });
    await tellSidebar(["groups"]);
    return project.name;
  }

  async function removeProject(projectId: string, expectedName: string) {
    // Re-read before deleting: the caller confirmed against a name, and a
    // project renamed in the meantime is not the one they agreed to.
    const project = await bb.sdk.projects.get({ projectId });
    if (project.name !== expectedName) return false;

    await bb.sdk.projects.delete({ projectId });
    // A deleted project must not leave a member row pointing at nothing.
    groups.assign(projectId, null);
    orders.removeProject(projectId);
    await tellSidebar(["groups", "order"]);
    return true;
  }

  async function createGroup(name: string, icon: string | undefined) {
    try {
      const created = groups.create(
        `grp_${globalThis.crypto.randomUUID()}`,
        name,
        canonicalGroupIcon(icon),
      );
      await tellSidebar(["groups"]);
      return created;
    } catch (error) {
      bb.log.warn(`could not create group: ${String(error)}`);
      return null;
    }
  }

  async function renameGroup(
    groupId: string,
    name: string,
    icon?: string,
  ) {
    const ok =
      groups.rename(
        groupId,
        name,
        icon === undefined ? undefined : canonicalGroupIcon(icon),
      ) !== null;
    if (ok) await tellSidebar(["groups"]);
    return ok;
  }

  async function deleteGroup(groupId: string) {
    const ok = groups.remove(groupId);
    if (ok) {
      orders.removeGroup(groupId);
      await tellSidebar(["groups", "order"]);
    }
    return ok;
  }

  async function assignProjectToGroup(
    projectId: string,
    groupId: string | null,
  ) {
    // Confirm the project exists before recording a membership for it, so a
    // deleted project cannot leave a member row pointing at nothing.
    await bb.sdk.projects.get({ projectId });
    const ok = groups.assign(projectId, groupId);
    if (ok) await tellSidebar(["groups"]);
    return ok;
  }

  async function assignProjectsToGroups(
    assignments: readonly { readonly projectId: string; readonly groupId: string | null }[],
  ): Promise<{ readonly succeeded: string[]; readonly failed: BatchProjectFailure[] }> {
    const deduped = new Map<string, string | null>();
    for (const item of assignments) deduped.set(item.projectId, item.groupId);
    const entries = [...deduped.entries()];
    const checked = await mapConcurrent(entries, 4, async ([projectId, groupId]) => {
      try {
        await bb.sdk.projects.get({ projectId });
        return { projectId, groupId, ok: true as const };
      } catch (error) {
        return {
          projectId,
          groupId,
          ok: false as const,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    });
    const succeeded: string[] = [];
    const failed: BatchProjectFailure[] = [];
    for (const entry of checked) {
      if (!entry.ok) {
        failed.push({ id: entry.projectId, message: entry.message });
        continue;
      }
      if (groups.assign(entry.projectId, entry.groupId)) succeeded.push(entry.projectId);
      else failed.push({ id: entry.projectId, message: "Group does not exist." });
    }
    if (succeeded.length > 0) await tellSidebar(["groups"]);
    return { succeeded, failed };
  }

  async function createGroups(
    items: readonly { readonly name: string; readonly icon?: string }[],
  ): Promise<{ readonly created: ProjectGroup[]; readonly failed: BatchProjectFailure[] }> {
    const created: ProjectGroup[] = [];
    const failed: BatchProjectFailure[] = [];
    for (const item of items) {
      try {
        created.push(
          groups.create(
            `grp_${globalThis.crypto.randomUUID()}`,
            item.name,
            canonicalGroupIcon(item.icon),
          ),
        );
      } catch (error) {
        bb.log.warn(`could not create group: ${String(error)}`);
        failed.push({
          id: item.name,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (created.length > 0) await tellSidebar(["groups"]);
    return { created, failed };
  }

  async function renameGroups(
    items: readonly { readonly groupId: string; readonly name?: string; readonly icon?: string }[],
  ): Promise<{ readonly succeeded: string[]; readonly failed: BatchProjectFailure[] }> {
    const existingById = new Map(groups.list().map((group) => [group.id, group]));
    const succeeded: string[] = [];
    const failed: BatchProjectFailure[] = [];
    for (const item of items) {
      const current = existingById.get(item.groupId);
      if (current === undefined) {
        failed.push({ id: item.groupId, message: "Group not found." });
        continue;
      }
      const next = groups.rename(
        item.groupId,
        item.name ?? current.name,
        item.icon === undefined ? undefined : canonicalGroupIcon(item.icon),
      );
      if (next === null) {
        failed.push({ id: item.groupId, message: "Invalid group name or icon." });
        continue;
      }
      existingById.set(item.groupId, next);
      succeeded.push(item.groupId);
    }
    if (succeeded.length > 0) await tellSidebar(["groups"]);
    return { succeeded, failed };
  }

  async function deleteGroups(
    groupIds: readonly string[],
  ): Promise<{ readonly deleted: string[]; readonly notFound: string[] }> {
    const uniqueIds = [...new Set(groupIds)];
    const deleted: string[] = [];
    const notFound: string[] = [];
    for (const groupId of uniqueIds) {
      if (groups.remove(groupId)) {
        orders.removeGroup(groupId);
        deleted.push(groupId);
      } else {
        notFound.push(groupId);
      }
    }
    if (deleted.length > 0) await tellSidebar(["groups", "order"]);
    return { deleted, notFound };
  }

  async function renameProjects(
    items: readonly { readonly projectId: string; readonly name: string }[],
  ): Promise<{ readonly renamed: { id: string; name: string }[]; readonly failed: BatchProjectFailure[] }> {
    const deduped = new Map<string, string>();
    for (const item of items) deduped.set(item.projectId, item.name);
    const outcomes = await mapConcurrent([...deduped.entries()], 4, async ([projectId, name]) => {
      try {
        const project = await bb.sdk.projects.update({ projectId, name });
        return { projectId, name: project.name, ok: true as const };
      } catch (error) {
        return {
          projectId,
          ok: false as const,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    });
    const renamed: { id: string; name: string }[] = [];
    const failed: BatchProjectFailure[] = [];
    for (const outcome of outcomes) {
      if (outcome.ok) renamed.push({ id: outcome.projectId, name: outcome.name });
      else failed.push({ id: outcome.projectId, message: outcome.message });
    }
    if (renamed.length > 0) await tellSidebar(["groups"]);
    return { renamed, failed };
  }

  return {
    renameProject,
    renameProjects,
    removeProject,
    createGroup,
    createGroups,
    renameGroup,
    renameGroups,
    deleteGroup,
    deleteGroups,
    assignProjectToGroup,
    assignProjectsToGroups,
  };
}

export type ProjectService = ReturnType<typeof createProjectService>;
