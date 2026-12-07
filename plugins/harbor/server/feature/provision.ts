/**
 * Feature creation, root resolution, and adding worktree members.
 */
import { featureRootParent } from "../../lib/domain/feature-root.ts";
import {
  childDirectoryFor,
  planMaterialize,
  validBranchName,
} from "../../lib/domain/feature-materialize.ts";
import {
  featureBranch,
  generateDraftFeatureName,
  isDraftFeatureName,
  newFeatureId,
  suggestFeatureSlug,
  validFeatureSlug,
  type Feature,
  type FeatureRefLink,
} from "../../lib/domain/features.ts";
import { materializeDraftFeature } from "./materialize-draft.ts";
import {
  CREATE_TIMEOUT_MS,
  FeatureError,
  type HostCall,
  messageOf,
  PROBE_TIMEOUT_MS,
  type FeatureServiceCore,
  type FeatureSnapshot,
  type RepositoryResult,
} from "./types.ts";

const PROVISION_CONCURRENCY = 4;

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const run = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      const item = items[idx];
      if (item === undefined) continue;
      results[idx] = await worker(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

export function createFeatureProvisioner(input: {
  readonly core: FeatureServiceCore;
  readonly refresh: () => Promise<FeatureSnapshot>;
}) {
  const { core, refresh } = input;
  const {
    store,
    repository: repoStore,
    projectSource,
    call,
    publish,
    membersOf,
    requireFeature,
    writeContext,
    ensureDirectory,
    featuresFolderOf,
    draftsFolderOf,
    pickHost,
  } = core;

  /** Give a feature without a recorded directory one on a connected host. */
  const ensureRoot = async (feature: Feature): Promise<Feature> => {
    if (feature.rootPath !== null && feature.hostId !== null) return feature;
    const hostId = feature.hostId ?? (await pickHost([]));
    const rootPath =
      feature.phase === "draft"
        ? `${await draftsFolderOf(hostId)}/${feature.id}`
        : `${await featuresFolderOf(hostId)}/${feature.slug}`;
    await ensureDirectory(rootPath, hostId);
    store.setRoot(feature.id, rootPath, hostId);
    store.recordContainer(featureRootParent(rootPath));
    const next = store.find(feature.id) ?? feature;
    await writeContext(next, []);
    return next;
  };

  const materialize = (args: {
    readonly featureId: string;
    readonly name?: string | null;
    readonly slug?: string | null;
  }) => materializeDraftFeature({ core, refresh, args });

  const isRefLinked = (featureId: string, directory: string): boolean =>
    repoStore.refLinks.list(featureId).some((link) => link.directory === directory);

  /** Read what adding one repository would do, without touching anything. */
  const plan = (args: {
    featureId: string;
    projectId: string;
    branch?: string | null;
    role?: "worktree" | "ref";
    baseBranch?: string | null;
  }) =>
    planFeatureRepository({
      args,
      requireFeature,
      ensureRoot,
      projectSource,
      call,
      timeoutMs: PROBE_TIMEOUT_MS,
      isRefLinked,
    });

  /**
   * Add several repositories in 4-way concurrency.
   *
   * Each is planned and materialized on its own, so one refusal does not stop
   * the others, and the answer reports every repository separately.
   */
  const addRepositories = async (args: {
    featureId: string;
    baseBranch?: string | null;
    repositories: readonly {
      projectId: string;
      branch?: string | null;
      role?: "worktree" | "ref";
      baseBranch?: string | null;
    }[];
  }): Promise<readonly RepositoryResult[]> => {
    const needsMaterialize = args.repositories.some((repo) => repo.role !== "ref");
    let feature = requireFeature(args.featureId);
    if (needsMaterialize && feature.phase === "draft") {
      feature = (await materialize({ featureId: args.featureId })).feature;
    } else {
      feature = await ensureRoot(feature);
    }
    const results = await mapConcurrent(
      args.repositories,
      PROVISION_CONCURRENCY,
      async (repoInput): Promise<RepositoryResult> => {
        const requestedRole: "worktree" | "ref" = repoInput.role === "ref" ? "ref" : "worktree";
        const effectiveBaseBranch = repoInput.baseBranch ?? args.baseBranch ?? null;
        const planned = await plan({
          featureId: args.featureId,
          projectId: repoInput.projectId,
          branch: repoInput.branch ?? null,
          role: requestedRole,
          baseBranch: effectiveBaseBranch,
        }).catch((error: unknown) => ({
          projectId: repoInput.projectId,
          repository: "",
          branch: "",
          path: "",
          outcome: "blocked" as const,
          newBranch: false,
          base: null,
          reason: messageOf(error),
          role: requestedRole,
          mainRepoPath: null,
          hostId: "",
          directory: "",
          baseBranch: effectiveBaseBranch,
        }));

        const matchingRefLink =
          requestedRole === "worktree" && planned.directory.length > 0
            ? repoStore.refLinks
                .list(args.featureId)
                .find((link) => link.directory === planned.directory)
            : undefined;
        if (matchingRefLink !== undefined) {
          return upgradeReferenceRepoCore({
            feature,
            refLink: matchingRefLink,
            projectId: repoInput.projectId,
            branch: repoInput.branch ?? null,
            baseBranch: effectiveBaseBranch,
          });
        }

        if (planned.outcome !== "create" || planned.mainRepoPath === null) {
          return {
            projectId: planned.projectId,
            repository: planned.repository,
            outcome: planned.outcome === "reuse" ? "reused" : "blocked",
            path: planned.outcome === "reuse" ? planned.path : null,
            branch: planned.outcome === "reuse" ? planned.branch : null,
            role: planned.role,
            setup: [],
            reason:
              planned.outcome === "create"
                ? "Could not find the repository's main checkout."
                : planned.reason,
          };
        }

        if (planned.role === "ref") {
          const linkAnswer = await call<
            { status: "ok"; path: string } | { status: "failed"; message: string }
          >(
            "linkFeatureReference",
            {
              featureDirectory: feature.rootPath,
              directory: planned.directory,
              sourcePath: planned.mainRepoPath,
            },
            planned.hostId,
            PROBE_TIMEOUT_MS,
          ).catch((error: unknown) => ({
            status: "failed" as const,
            message: messageOf(error),
          }));
          if (linkAnswer.status === "failed") {
            return {
              projectId: planned.projectId,
              repository: planned.repository,
              outcome: "blocked",
              path: null,
              branch: null,
              role: "ref",
              setup: [],
              reason: linkAnswer.message,
            };
          }
          repoStore.refLinks.add({
            featureId: args.featureId,
            directory: planned.directory,
            repository: planned.repository,
            sourcePath: planned.mainRepoPath,
            hostId: planned.hostId,
          });
          return {
            projectId: planned.projectId,
            repository: planned.repository,
            outcome: "created",
            path: linkAnswer.path,
            branch: null,
            role: "ref",
            setup: ["Linked as read-only reference."],
            reason: null,
          };
        }

        const created = await call<
          | {
              status: "created";
              path: string;
              branch: string;
              base: string | null;
              setup: readonly string[];
            }
          | { status: "failed"; message: string }
        >(
          "createFeatureWorktree",
          {
            mainRepoPath: planned.mainRepoPath,
            path: planned.path,
            branch: planned.branch,
            newBranch: planned.newBranch,
            baseRef: effectiveBaseBranch,
          },
          planned.hostId,
          CREATE_TIMEOUT_MS,
        ).catch((error: unknown) => ({
          status: "failed" as const,
          message: messageOf(error),
        }));
        if (created.status === "created" && planned.newBranch) {
          store.recordBranch({
            featureId: args.featureId,
            repositoryPath: planned.mainRepoPath,
            hostId: planned.hostId,
            branch: created.branch,
          });
        }
        return created.status === "created"
          ? {
              projectId: planned.projectId,
              repository: planned.repository,
              outcome: "created",
              path: created.path,
              branch: created.branch,
              role: "worktree",
              setup: created.setup,
              reason: null,
            }
          : {
              projectId: planned.projectId,
              repository: planned.repository,
              outcome: "blocked",
              path: null,
              branch: null,
              role: "worktree",
              setup: [],
              reason: created.message,
            };
      },
    );

    await refresh();
    const updatedFeature = store.find(args.featureId);
    if (updatedFeature !== undefined) {
      await writeContext(updatedFeature, membersOf(updatedFeature.id));
    }
    publish();
    return results;
  };

  const addReferenceRepo = async (args: { featureId: string; projectId: string }) => {
    const [result] = await addRepositories({
      featureId: args.featureId,
      repositories: [{ projectId: args.projectId, branch: null, role: "ref" }],
    });
    if (result === undefined || result.outcome === "blocked") {
      throw new FeatureError(result?.reason ?? "Could not attach reference repository.", "invalid");
    }
    return result;
  };

  const removeReferenceRepo = async (args: { featureId: string; directory: string }) => {
    const feature = requireFeature(args.featureId);
    if (feature.rootPath === null || feature.hostId === null) {
      throw new FeatureError("Feature has no folder on disk.", "invalid");
    }
    const answer = await call<{
      status: "removed" | "missing" | "failed";
      message?: string;
    }>(
      "unlinkFeatureReference",
      { featureDirectory: feature.rootPath, directory: args.directory },
      feature.hostId,
      PROBE_TIMEOUT_MS,
    );
    if (answer.status === "failed") {
      throw new FeatureError(answer.message ?? "Could not unlink reference repository.", "invalid");
    }
    const removed = repoStore.refLinks.remove(args.featureId, args.directory);
    await refresh();
    await writeContext(feature, membersOf(feature.id));
    publish();
    return { removed: removed || answer.status === "removed" };
  };

  const upgradeReferenceRepoCore = async (options: {
    readonly feature: Feature;
    readonly refLink: FeatureRefLink;
    readonly projectId?: string;
    readonly branch: string | null;
    readonly baseBranch: string | null;
  }): Promise<RepositoryResult> => {
    const { feature, refLink } = options;
    const projectId = options.projectId ?? "";
    const blocked = (reason: string, branch: string | null = null): RepositoryResult => ({
      projectId,
      repository: refLink.repository,
      outcome: "blocked",
      path: null,
      branch,
      role: "worktree",
      setup: [],
      reason,
    });
    if (feature.rootPath === null || feature.hostId === null) {
      return blocked("Feature has no folder on disk.");
    }
    const targetBranch = options.branch?.trim() || featureBranch(feature.slug);
    if (!validBranchName(targetBranch)) {
      return blocked(`${targetBranch} is not a valid branch name.`, targetBranch);
    }
    const targetPath = `${feature.rootPath}/${refLink.directory}`;
    const probe = await call<
      | {
          status: "ok";
          repository: boolean;
          mainWorktree: boolean;
          mainRepoPath: string | null;
          worktrees: readonly { path: string; branch: string | null }[];
          branchExists: boolean;
          targetExists: boolean;
          defaultBase: string;
        }
      | { status: "failed"; message: string }
    >(
      "probeFeatureWorktree",
      { sourcePath: refLink.sourcePath, branch: targetBranch, targetPath },
      refLink.hostId,
      PROBE_TIMEOUT_MS,
    ).catch((error: unknown) => ({
      status: "failed" as const,
      message: messageOf(error),
    }));
    if (probe.status === "failed") {
      return blocked(probe.message, targetBranch);
    }
    if (probe.mainRepoPath === null) {
      return blocked("Could not find the repository's main checkout.", targetBranch);
    }
    const decision = planMaterialize({
      featureDirectory: feature.rootPath,
      repositoryName: refLink.repository,
      branch: targetBranch,
      probe: { ...probe, targetExists: false },
    });
    if (decision.status === "blocked") {
      return blocked(decision.reason, targetBranch);
    }
    if (decision.status === "reuse") {
      return {
        projectId,
        repository: refLink.repository,
        outcome: "reused",
        path: decision.path,
        branch: decision.branch,
        role: "worktree",
        setup: [],
        reason: null,
      };
    }

    const unlinkAnswer = await call<{
      status: "removed" | "missing" | "failed";
      message?: string;
    }>(
      "unlinkFeatureReference",
      { featureDirectory: feature.rootPath, directory: refLink.directory },
      refLink.hostId,
      PROBE_TIMEOUT_MS,
    ).catch((error: unknown) => ({
      status: "failed" as const,
      message: messageOf(error),
    }));
    if (unlinkAnswer.status === "failed") {
      return blocked(
        unlinkAnswer.message ?? "Could not unlink read-only reference folder.",
        targetBranch,
      );
    }
    repoStore.refLinks.remove(feature.id, refLink.directory);

    const created = await call<
      | {
          status: "created";
          path: string;
          branch: string;
          base: string | null;
          setup: readonly string[];
        }
      | { status: "failed"; message: string }
    >(
      "createFeatureWorktree",
      {
        mainRepoPath: probe.mainRepoPath,
        path: decision.path,
        branch: decision.branch,
        newBranch: decision.newBranch,
        baseRef: options.baseBranch,
      },
      refLink.hostId,
      CREATE_TIMEOUT_MS,
    ).catch((error: unknown) => ({
      status: "failed" as const,
      message: messageOf(error),
    }));

    if (created.status !== "created") {
      await call(
        "linkFeatureReference",
        {
          featureDirectory: feature.rootPath,
          directory: refLink.directory,
          sourcePath: refLink.sourcePath,
        },
        refLink.hostId,
        PROBE_TIMEOUT_MS,
      ).catch(() => undefined);
      repoStore.refLinks.add({
        featureId: feature.id,
        directory: refLink.directory,
        repository: refLink.repository,
        sourcePath: refLink.sourcePath,
        hostId: refLink.hostId,
      });
      return blocked(created.message, targetBranch);
    }

    if (decision.newBranch) {
      store.recordBranch({
        featureId: feature.id,
        repositoryPath: probe.mainRepoPath,
        hostId: refLink.hostId,
        branch: created.branch,
      });
    }
    return {
      projectId,
      repository: refLink.repository,
      outcome: "created",
      path: created.path,
      branch: created.branch,
      role: "worktree",
      setup: created.setup,
      reason: null,
    };
  };

  const upgradeReferenceRepo = async (args: {
    featureId: string;
    directory: string;
    branch?: string | null;
    baseBranch?: string | null;
  }): Promise<RepositoryResult> => {
    let feature = requireFeature(args.featureId);
    if (feature.phase === "draft") {
      feature = (await materialize({ featureId: args.featureId })).feature;
    }
    const refLink = repoStore.refLinks
      .list(feature.id)
      .find((link) => link.directory === args.directory);
    if (refLink === undefined) {
      return {
        projectId: "",
        repository: args.directory,
        outcome: "blocked",
        path: null,
        branch: null,
        role: "worktree",
        setup: [],
        reason: `No read-only reference folder ${args.directory} in this feature.`,
      };
    }
    const result = await upgradeReferenceRepoCore({
      feature,
      refLink,
      branch: args.branch ?? null,
      baseBranch: args.baseBranch ?? null,
    });
    if (result.outcome === "created") {
      await refresh();
      const updatedFeature = store.find(feature.id) ?? feature;
      await writeContext(updatedFeature, membersOf(updatedFeature.id));
      publish();
    }
    return result;
  };

  const create = async (args: {
    name?: string;
    slug?: string | null;
    draft?: boolean;
    baseBranch?: string | null;
    repositories?: readonly {
      projectId: string;
      branch: string | null;
      role?: "worktree" | "ref";
    }[];
  }): Promise<{ feature: Feature; repositories: readonly RepositoryResult[] }> => {
    const existing = store.list();
    const takenNames = new Set(existing.map((feature) => feature.name));
    const resolvedName =
      args.name && args.name.trim().length > 0
        ? args.name.trim()
        : generateDraftFeatureName(takenNames);
    const takenSlugs = new Set(existing.map((feature) => feature.slug));
    const requested = args.slug?.trim() ?? "";
    if (requested.length > 0 && !validFeatureSlug(requested)) {
      throw new FeatureError(
        "A slug is lowercase letters, digits and single dashes, up to 40 characters.",
        "invalid",
      );
    }
    if (requested.length > 0 && takenSlugs.has(requested)) {
      throw new FeatureError(`Another feature already uses the slug ${requested}.`, "conflict");
    }
    const slug = requested.length > 0 ? requested : suggestFeatureSlug(resolvedName, takenSlugs);
    const hasWritableRepo = (args.repositories ?? []).some(
      (repo) => (repo.role ?? "worktree") === "worktree",
    );
    const isDraft =
      !hasWritableRepo &&
      (args.draft === true ||
        (requested.length === 0 &&
          ((args.name ?? "").trim().length === 0 ||
            isDraftFeatureName(args.name ?? "") ||
            (args.repositories?.length ?? 0) > 0)));
    const takenIds = new Set(existing.map((feature) => feature.id));
    let id = newFeatureId();
    while (takenIds.has(id)) id = newFeatureId();
    const hostId = await pickHost((args.repositories ?? []).map((repo) => repo.projectId));
    const container = isDraft ? await draftsFolderOf(hostId) : await featuresFolderOf(hostId);
    const rootPath = isDraft ? `${container}/${id}` : `${container}/${slug}`;
    await ensureDirectory(rootPath, hostId);
    store.recordContainer(container);
    const feature = store.create({
      id,
      name: resolvedName,
      slug,
      rootPath,
      hostId,
      phase: isDraft ? "draft" : "materialized",
    });
    if (feature === null) throw new FeatureError("That feature could not be saved.", "unavailable");
    await writeContext(feature, []);
    const repositories =
      args.repositories === undefined || args.repositories.length === 0
        ? []
        : await addRepositories({
            featureId: feature.id,
            baseBranch: args.baseBranch ?? null,
            repositories: args.repositories,
          });
    if (repositories.length === 0) {
      await refresh();
      publish();
    }
    return { feature: store.find(feature.id) ?? feature, repositories };
  };

  return {
    ensureRoot,
    materialize,
    plan,
    addRepositories,
    addReferenceRepo,
    removeReferenceRepo,
    upgradeReferenceRepo,
    create,
  };
}

export interface RepositoryPlan {
  readonly projectId: string;
  readonly repository: string;
  readonly branch: string;
  readonly path: string;
  readonly outcome: "create" | "reuse" | "blocked";
  readonly newBranch: boolean;
  readonly base: string | null;
  readonly reason: string | null;
  readonly role?: "worktree" | "ref";
}

async function planFeatureRepository(input: {
  readonly args: {
    readonly featureId: string;
    readonly projectId: string;
    readonly branch?: string | null;
    readonly role?: "worktree" | "ref";
    readonly baseBranch?: string | null;
  };
  readonly requireFeature: (featureId: string) => Feature;
  readonly ensureRoot: (feature: Feature) => Promise<Feature>;
  readonly projectSource: (projectId: string) => Promise<{ path: string; hostId: string } | null>;
  readonly call: HostCall;
  readonly timeoutMs: number;
  readonly isRefLinked?: (featureId: string, directory: string) => boolean;
}): Promise<
  RepositoryPlan & {
    mainRepoPath: string | null;
    hostId: string;
    role: "worktree" | "ref";
    directory: string;
    baseBranch: string | null;
  }
> {
  const { args, requireFeature, ensureRoot, projectSource, call, timeoutMs, isRefLinked } = input;
  const feature = await ensureRoot(requireFeature(args.featureId));
  const source = await projectSource(args.projectId);
  const role: "worktree" | "ref" = args.role === "ref" ? "ref" : "worktree";
  const branch =
    role === "ref" ? "(read-only ref)" : args.branch?.trim() || featureBranch(feature.slug);
  const blocked = (reason: string, repository = "", path = "", directory = "") => ({
    projectId: args.projectId,
    repository,
    branch,
    path,
    outcome: "blocked" as const,
    newBranch: false,
    base: null,
    reason,
    role,
    mainRepoPath: null,
    hostId: feature.hostId ?? "",
    directory,
    baseBranch: args.baseBranch ?? null,
  });
  if (source === null) return blocked("This project has no folder on a machine.");
  const parts = source.path.replaceAll("\\", "/").split("/").filter(Boolean);
  const repository = parts.at(-1) ?? "repo";
  const directory = childDirectoryFor(repository);
  if (feature.hostId !== source.hostId) {
    return blocked(
      "This repository lives on a different machine from the feature's folder.",
      repository,
      "",
      directory,
    );
  }
  const target = `${feature.rootPath}/${directory}`;
  if (role === "ref") {
    const alreadyLinked = isRefLinked?.(feature.id, directory) === true;
    return {
      projectId: args.projectId,
      repository,
      branch,
      path: target,
      outcome: alreadyLinked ? "reuse" : "create",
      newBranch: false,
      base: null,
      reason: null,
      role: "ref",
      mainRepoPath: source.path,
      hostId: source.hostId,
      directory,
      baseBranch: null,
    };
  }
  if (!validBranchName(branch)) {
    return blocked(`${branch} is not a valid branch name.`, repository, "", directory);
  }
  const probe = await call<
    | {
        status: "ok";
        repository: boolean;
        mainWorktree: boolean;
        mainRepoPath: string | null;
        worktrees: readonly { path: string; branch: string | null }[];
        branchExists: boolean;
        targetExists: boolean;
        defaultBase: string;
      }
    | { status: "failed"; message: string }
  >(
    "probeFeatureWorktree",
    { sourcePath: source.path, branch, targetPath: target },
    source.hostId,
    timeoutMs,
  );
  if (probe.status === "failed") return blocked(probe.message, repository, target, directory);
  const isOwnRef = isRefLinked?.(feature.id, directory) === true;
  const decision = planMaterialize({
    featureDirectory: feature.rootPath ?? "",
    repositoryName: repository,
    branch,
    probe: isOwnRef ? { ...probe, targetExists: false } : probe,
  });
  return {
    projectId: args.projectId,
    repository,
    branch,
    path: decision.path,
    outcome: decision.status,
    newBranch: decision.status === "create" ? decision.newBranch : false,
    base:
      decision.status === "create" && decision.newBranch
        ? (args.baseBranch ?? probe.defaultBase)
        : null,
    reason: decision.status === "blocked" ? decision.reason : null,
    role: "worktree",
    mainRepoPath: probe.mainRepoPath,
    hostId: source.hostId,
    directory,
    baseBranch: args.baseBranch ?? null,
  };
}
