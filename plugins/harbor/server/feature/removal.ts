/**
 * Finishing, reopening, deleting features, and removing single repository members.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { mapConcurrent } from "../../lib/domain/concurrent.ts";
import { isWithinPath } from "../../lib/domain/feature-root.ts";
import {
  featureForPath,
  normalizeFeaturePath,
  planFeatureRemoval,
  type Feature,
  type FeatureMember,
  type FeatureRemovalSurvey,
} from "../../lib/domain/features.ts";
import {
  FeatureError,
  type HostCall,
  messageOf,
  PROBE_TIMEOUT_MS,
  type FeatureServiceCore,
  type FeatureSnapshot,
} from "./types.ts";

export function createFeatureRemoval(input: {
  readonly core: FeatureServiceCore;
  readonly refresh: () => Promise<FeatureSnapshot>;
  readonly onFeatureArchived?: (featureId: string) => void;
  readonly onFeatureDeleted?: (featureId: string) => void;
}) {
  const { core, refresh, onFeatureArchived, onFeatureDeleted } = input;
  const {
    bb,
    store,
    repository,
    call,
    publish,
    getCached,
    membersOf,
    requireFeature,
    writeContext,
  } = core;

  /** Every bb environment inside a feature's folder: its root and its members. */
  const environmentsOf = async (feature: Feature) => {
    if (feature.rootPath === null || feature.hostId === null) return [];
    const environments = await bb.sdk.environments.list({
      hostId: feature.hostId,
      limit: 1_000,
    });
    const cached = getCached();
    return environments.filter(
      (environment) =>
        featureForPath([feature], environment.path) !== null ||
        (feature.draftRootPath !== null &&
          feature.draftRootPath !== undefined &&
          typeof environment.path === "string" &&
          isWithinPath(feature.draftRootPath, environment.path)) ||
        cached.adoptions[environment.id] === feature.id,
    );
  };

  const adoptedEnvByTargetPath = (
    feature: Feature,
    environments: readonly { readonly id: string; readonly path: string | null }[],
  ): ReadonlyMap<string, string> => {
    const adoptions = store.adoptions();
    const byTarget = new Map<string, string>();
    for (const environment of environments) {
      if (adoptions[environment.id] !== feature.id) continue;
      if (environment.path === null) continue;
      if (featureForPath([feature], environment.path) !== null) continue;
      byTarget.set(normalizeFeaturePath(environment.path), environment.id);
    }
    return byTarget;
  };

  const survey = async (
    featureId: string,
    options: { readonly deletesBranches: boolean; readonly skipRefresh?: boolean },
  ) => {
    if (options.skipRefresh !== true) {
      await refresh();
    }
    const feature = requireFeature(featureId);
    if (feature.hostId !== null && getCached().memberScanFailures.includes(feature.hostId)) {
      throw new FeatureError(
        `Could not read the repositories of ${feature.name}. Nothing was removed.`,
        "unavailable",
      );
    }
    const allMembers = membersOf(featureId);
    const environments = await environmentsOf(feature);
    const adoptedTargets = adoptedEnvByTargetPath(feature, environments);
    const worktreeMembers = allMembers.filter(
      (member) =>
        member.role !== "ref" && !adoptedTargets.has(normalizeFeaturePath(member.repositoryPath)),
    );
    const worktrees =
      worktreeMembers.length === 0 || feature.hostId === null
        ? ([] as FeatureRemovalSurvey["worktrees"])
        : await call<{ worktrees: FeatureRemovalSurvey["worktrees"] }>(
            "inspectFeatureWorktrees",
            { paths: worktreeMembers.map((member) => member.path) },
            feature.hostId,
            PROBE_TIMEOUT_MS,
          ).then((answer) => answer.worktrees);
    const threadLists = await Promise.all(
      environments.map((environment) =>
        bb.sdk.threads.list({ environmentId: environment.id, archived: false, limit: 200 }),
      ),
    );
    const threadCount = threadLists.reduce((total, list) => total + list.length, 0);
    const result = planFeatureRemoval({ worktrees, threadCount }, options);
    return {
      feature,
      members: worktreeMembers,
      allMembers,
      environments,
      adoptedTargets,
      worktrees,
      threadCount,
      warnings: result.warnings,
      requiresConfirmation: result.requiresConfirmation,
    };
  };

  const unlinkRefMembers = async (
    feature: Feature,
    members: readonly FeatureMember[],
    adoptedTargets: ReadonlyMap<string, string>,
  ) => {
    const rootPath = feature.rootPath;
    const hostId = feature.hostId;
    if (rootPath === null || hostId === null) return;
    const refTargets = members.filter(
      (member) =>
        member.role === "ref" ||
        adoptedTargets.has(normalizeFeaturePath(member.repositoryPath)),
    );
    await mapConcurrent(refTargets, 4, async (member) => {
      await call(
        "unlinkFeatureReference",
        { featureDirectory: rootPath, directory: member.directory },
        hostId,
        PROBE_TIMEOUT_MS,
      ).catch(() => undefined);
    });
  };

  /**
   * Finish: the work is done, so its worktrees go and its record stays.
   *
   * Branches and the feature folder (`AGENTS.md`) stay so reopening finds them.
   */
  const finish = async (
    featureId: string,
    acknowledged: boolean,
    options?: { readonly skipRefresh?: boolean; readonly skipPublish?: boolean },
  ) => {
    const surveyed = await survey(featureId, {
      deletesBranches: false,
      ...(options?.skipRefresh === undefined ? {} : { skipRefresh: options.skipRefresh }),
    });
    if (surveyed.requiresConfirmation && !acknowledged) {
      throw new FeatureError(
        `This feature still holds work: ${surveyed.warnings.join("; ")}.`,
        "blocked",
      );
    }
    const archived = await archiveFeatureThreads(
      bb,
      surveyed.environments.map((environment) => environment.id),
    );
    if (archived.failedEnvironmentIds.length > 0) {
      throw new FeatureError(
        `Could not archive threads: ${archived.message ?? "bb did not say why"}. The feature was not changed.`,
        "unavailable",
      );
    }
    const { removed, leftovers } = await removeFeatureMembers({
      members: surveyed.members,
      call,
    });
    await unlinkRefMembers(surveyed.feature, surveyed.allMembers, surveyed.adoptedTargets);
    repository.refLinks.deleteForFeature(featureId);
    store.setState(featureId, "archived");
    if (options?.skipRefresh !== true) {
      await refresh();
    }
    const feature = store.find(featureId);
    if (feature !== undefined) await writeContext(feature, membersOf(featureId));
    if (options?.skipPublish !== true) {
      publish();
    }
    onFeatureArchived?.(featureId);
    return {
      archivedThreads: archived.archived,
      removedWorktrees: removed,
      leftovers,
    };
  };

  const reopen = async (
    featureId: string,
    options?: { readonly skipRefresh?: boolean; readonly skipPublish?: boolean },
  ) => {
    requireFeature(featureId);
    store.setState(featureId, "active");
    if (options?.skipRefresh !== true) {
      await refresh();
    }
    if (options?.skipPublish !== true) {
      publish();
    }
  };

  /** Delete: everything finish does, then the folder, and recorded branches if asked. */
  const remove = async (args: {
    featureId: string;
    acknowledged: boolean;
    deleteBranches: boolean;
    skipRefresh?: boolean;
    skipPublish?: boolean;
  }) => {
    const surveyed = await survey(args.featureId, {
      deletesBranches: args.deleteBranches,
      ...(args.skipRefresh === undefined ? {} : { skipRefresh: args.skipRefresh }),
    });
    if (surveyed.requiresConfirmation && !args.acknowledged) {
      throw new FeatureError(
        `This feature still holds work: ${surveyed.warnings.join("; ")}.`,
        "blocked",
      );
    }
    const { feature } = surveyed;
    const archived = await archiveFeatureThreads(
      bb,
      surveyed.environments.map((environment) => environment.id),
    );
    if (archived.failedEnvironmentIds.length > 0) {
      throw new FeatureError(
        `Could not archive threads: ${archived.message ?? "bb did not say why"}. Nothing was removed.`,
        "unavailable",
      );
    }
    const { removed, leftovers } = await removeFeatureMembers({
      members: surveyed.members,
      call,
    });
    if (leftovers.length > 0) {
      if (args.skipRefresh !== true) {
        await refresh();
      }
      await writeContext(feature, membersOf(feature.id));
      if (args.skipPublish !== true) {
        publish();
      }
      return {
        archivedThreads: archived.archived,
        removedWorktrees: removed,
        leftovers,
        deletedBranches: 0,
        removedFolder: false,
      };
    }
    await unlinkRefMembers(feature, surveyed.allMembers, surveyed.adoptedTargets);
    let deletedBranches = 0;
    if (args.deleteBranches) {
      const branchOutcomes = await mapConcurrent(store.branches(feature.id), 4, async (target) => {
        const answer = await call<{ status: string }>(
          "deleteFeatureBranch",
          { mainRepoPath: target.repositoryPath, branch: target.branch },
          target.hostId,
          PROBE_TIMEOUT_MS,
        ).catch(() => ({ status: "kept" }));
        return answer.status === "deleted" ? 1 : 0;
      });
      deletedBranches = branchOutcomes.reduce((sum: number, n) => sum + n, 0);
    }
    let removedFolder = false;
    if (feature.rootPath !== null && feature.hostId !== null) {
      const answer = await call<{ status: string }>(
        "removeFeatureDirectory",
        { featureDirectory: feature.rootPath },
        feature.hostId,
        PROBE_TIMEOUT_MS,
      ).catch(() => ({ status: "kept" }));
      removedFolder = answer.status === "removed";
    }
    if (
      feature.draftRootPath !== null &&
      feature.draftRootPath !== undefined &&
      feature.hostId !== null &&
      feature.draftRootPath !== feature.rootPath
    ) {
      await call<{ status: string }>(
        "removeFeatureDirectory",
        { featureDirectory: feature.draftRootPath },
        feature.hostId,
        PROBE_TIMEOUT_MS,
      ).catch(() => ({ status: "kept" }));
    }
    repository.remove(args.featureId);
    onFeatureDeleted?.(args.featureId);
    if (args.skipRefresh !== true) {
      await refresh();
    }
    if (args.skipPublish !== true) {
      publish();
    }
    return {
      archivedThreads: archived.archived,
      removedWorktrees: removed,
      leftovers,
      deletedBranches,
      removedFolder,
    };
  };

  /** Take one repository out of a feature. Refused while it holds work, unless forced. */
  const removeRepository = async (args: {
    featureId: string;
    directory: string;
    force: boolean;
  }) => {
    await refresh();
    const feature = requireFeature(args.featureId);
    if (feature.hostId !== null && getCached().memberScanFailures.includes(feature.hostId)) {
      throw new FeatureError(
        `Could not read the repositories of ${feature.name}. ${args.directory} was not removed.`,
        "unavailable",
      );
    }
    const member = membersOf(args.featureId).find(
      (candidate) => candidate.directory === args.directory,
    );
    if (member === undefined) {
      throw new FeatureError(
        `No repository folder ${args.directory} in this feature.`,
        "not-found",
      );
    }
    if (member.role === "ref" && feature.rootPath !== null && feature.hostId !== null) {
      await call(
        "unlinkFeatureReference",
        { featureDirectory: feature.rootPath, directory: member.directory },
        feature.hostId,
        PROBE_TIMEOUT_MS,
      );
      repository.refLinks.remove(args.featureId, args.directory);
      await refresh();
      await writeContext(feature, membersOf(feature.id));
      publish();
      return { removed: true };
    }
    const environments = await environmentsOf(feature);
    const adoptedTargets = adoptedEnvByTargetPath(feature, environments);
    const adoptedEnvId = adoptedTargets.get(normalizeFeaturePath(member.repositoryPath));
    if (adoptedEnvId !== undefined && feature.rootPath !== null && feature.hostId !== null) {
      await call(
        "unlinkFeatureReference",
        { featureDirectory: feature.rootPath, directory: member.directory },
        feature.hostId,
        PROBE_TIMEOUT_MS,
      );
      store.adopt({ environmentId: adoptedEnvId, featureId: null });
      await refresh();
      await writeContext(feature, membersOf(feature.id));
      publish();
      return { removed: true };
    }
    const [state] = await call<{ worktrees: FeatureRemovalSurvey["worktrees"] }>(
      "inspectFeatureWorktrees",
      { paths: [member.path] },
      member.hostId,
      PROBE_TIMEOUT_MS,
    ).then((answer) => answer.worktrees);
    const statusFailed = state === undefined || Boolean(state.error);
    const loses = statusFailed || state.changedFiles > 0 || state.untrackedFiles > 0;
    if (loses && !args.force) {
      const detail =
        state === undefined
          ? "unreadable worktree state"
          : state.error
            ? `git status error (${state.error})`
            : `${state.changedFiles} changed and ${state.untrackedFiles} untracked files`;
      throw new FeatureError(
        `${args.directory} has ${detail}. Commit them first, or remove with force.`,
        statusFailed ? "unavailable" : "blocked",
      );
    }
    const matchedEnvs = environments.filter(
      (environment) => environment.path !== null && isWithinPath(member.path, environment.path),
    );
    const archived = await archiveFeatureThreads(
      bb,
      matchedEnvs.map((environment) => environment.id),
    );
    if (archived.failedEnvironmentIds.length > 0) {
      throw new FeatureError(
        `Could not archive threads: ${archived.message ?? "bb did not say why"}. ${args.directory} was not removed.`,
        "unavailable",
      );
    }
    const { removed } = await removeFeatureMembers({ members: [member], call });
    if (removed !== 1) return { removed: false };
    await refresh();
    await writeContext(feature, membersOf(feature.id));
    publish();
    return { removed: true };
  };

  return { survey, finish, reopen, remove, removeRepository };
}

export interface ArchiveThreadsResult {
  readonly archived: number;
  readonly failedEnvironmentIds: readonly string[];
  readonly message: string | null;
}

async function archiveFeatureThreads(
  bb: BbPluginApi,
  environmentIds: readonly string[],
): Promise<ArchiveThreadsResult> {
  const outcomes = await mapConcurrent(environmentIds, 4, async (environmentId) => {
    const answer = await bb.sdk.environments
      .archiveThreads({ environmentId })
      .catch((error: unknown) => ({ failure: messageOf(error) }));
    return { environmentId, answer };
  });
  let archived = 0;
  const failedEnvironmentIds: string[] = [];
  const messages: string[] = [];
  for (const { environmentId, answer } of outcomes) {
    if ("failure" in answer) {
      bb.log.warn(`could not archive threads in ${environmentId}: ${answer.failure}`);
      failedEnvironmentIds.push(environmentId);
      messages.push(`${environmentId}: ${answer.failure}`);
      continue;
    }
    archived += answer.archivedThreadIds.length;
  }
  return {
    archived,
    failedEnvironmentIds,
    message: messages.length === 0 ? null : messages.join("; "),
  };
}

async function removeFeatureMembers(input: {
  readonly members: readonly FeatureMember[];
  readonly call: HostCall;
}): Promise<{ removed: number; leftovers: string[] }> {
  const { members, call } = input;
  const outcomes = await mapConcurrent(members, 4, async (member) => {
    const answer = await call<{ status: string }>(
      "removeWorktree",
      { path: member.path, mainRepoPath: member.repositoryPath },
      member.hostId,
      60_000,
    ).catch(() => ({ status: "failed" }));
    return { path: member.path, removed: answer.status === "removed" };
  });
  let removed = 0;
  const leftovers: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.removed) removed += 1;
    else leftovers.push(outcome.path);
  }
  return { removed, leftovers };
}
