/**
 * Features on the server: thin composition over refresh, provision, removal,
 * metadata, and branch-rename helpers.
 */
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import {
  HOME_FEATURES_FOLDER,
  daemonDataRoot,
  draftsFolderForFeaturesFolder,
  featureRootParent,
  featuresFolderIn,
  isWithinPath,
  normalizePath,
  reservedWorkspaceReason,
} from "../../lib/domain/feature-root.ts";
import {
  buildDispatchBriefPrelude,
  readDispatchPolicyInput,
  type FeatureDispatchPolicy,
} from "../../lib/domain/feature-meta.ts";
import { resolveThreadFeatureMembership } from "../../lib/domain/feature-membership.ts";
import {
  isFeatureRoot,
  normalizeFeaturePath,
  resolveUpdatedSlug,
  validFeatureSlug,
  type Feature,
} from "../../lib/domain/features.ts";
import { FEATURES_CHANNEL } from "../../lib/realtime-channels.ts";
import type { FeatureDispatchStore } from "../../lib/stores/feature-dispatch-store.ts";
import type { FeatureMetaStore } from "../../lib/stores/feature-meta-store.ts";
import {
  createFeatureStateStore,
  FEATURE_STATE_MIGRATIONS,
  type FeatureStateStore,
} from "../../lib/stores/feature-state-store.ts";
import type { FeatureRepository } from "../../lib/stores/feature-repository.ts";
import type { FeatureStore } from "../../lib/stores/feature-store.ts";
import { renameFeatureMemberBranch } from "./branch-rename.ts";
import { createFeatureContextWriter } from "./context-writer.ts";
import { createFeatureGitOps } from "./git-ops.ts";
import { createFeatureMetaService } from "./meta-service.ts";
import { createFeatureInbox } from "./inbox.ts";
import { createFeatureStateService } from "./state-service.ts";
import { createFeatureParkController } from "./park.ts";
import { createFeaturePromoter } from "./promote.ts";
import { createFeatureProvisioner } from "./provision.ts";
import { createFeatureRefresher } from "./refresh.ts";
import { createFeatureRemoval } from "./removal.ts";
import {
  FEATURES_PROJECT_NAME,
  FEATURE_ROOT_SCHEME,
  FeatureError,
  type HostCall,
  PROBE_TIMEOUT_MS,
  type FeatureHost,
  type FeatureServiceCore,
  type FeatureSnapshot,
} from "./types.ts";

export type {
  FeatureHost,
  FeatureSnapshot,
  RepositoryResult,
} from "./types.ts";
export { FeatureError } from "./types.ts";

export function createFeatureService(input: {
  readonly bb: BbPluginApi;
  readonly store: FeatureStore;
  readonly metaStore: FeatureMetaStore;
  readonly stateStore?: FeatureStateStore;
  readonly dispatchStore?: FeatureDispatchStore;
  readonly repository: FeatureRepository;
  readonly host: FeatureHost;
  readonly projectSource: (projectId: string) => Promise<{ path: string; hostId: string } | null>;
}) {
  const { bb, store, metaStore, repository, host, projectSource } = input;
  const dispatchStore = input.dispatchStore ?? repository.dispatch;
  // Tests that compose the service without a state store get an in-memory one;
  // production always passes the shared store from `wiring.ts`.
  const stateStore =
    input.stateStore ??
    (() => {
      const memory = new Database(":memory:");
      for (const statement of FEATURE_STATE_MIGRATIONS) memory.exec(statement);
      return createFeatureStateStore(memory);
    })();
  const invalidate = (tags: readonly string[]) => {
    if (tags.length > 0) bb.rpc?.experimental_invalidate?.(tags);
  };
  const publish = () => {
    bb.realtime.publish(FEATURES_CHANNEL, {});
    invalidate(["features"]);
  };

  const initialFeatures = store.list();
  let cached: FeatureSnapshot = {
    features: initialFeatures,
    adoptions: store.adoptions(),
    threadLinks: store.threadLinks(),
    dispatchPolicies: dispatchStore.getMany(initialFeatures.map((f) => f.id)),
    members: [],
    refLinks: repository.refLinks.list(),
    homeProjects: {},
    featureProjectIds: [],
    memberScanFailures: [],
    meta: {},
  };

  const homes = new Map<string, string>();
  const contextWritten = new Set<string>();

  const call: HostCall = async (method, payload, hostId, timeoutMs) =>
    (await host.call(method, payload, { hostId, timeoutMs })) as never;

  const homeOf = async (hostId: string): Promise<string> => {
    const known = homes.get(hostId);
    if (known !== undefined) return known;
    const answer = await call<{ home: string }>("readHomeDirectory", {}, hostId, PROBE_TIMEOUT_MS);
    const home = answer.home.replace(/[\\/]+$/u, "");
    homes.set(hostId, home);
    return home;
  };

  const ensureDirectory = async (path: string, hostId: string) => {
    const answer = await call<{ status: "ok" } | { status: "failed"; message: string }>(
      "ensureFeatureDirectory",
      { path },
      hostId,
      PROBE_TIMEOUT_MS,
    );
    if (answer.status === "failed") throw new FeatureError(answer.message, "unavailable");
  };

  const { featuresFolderOf, homeProjectOf } = createFeatureContainers({
    bb,
    store,
    call,
    homeOf,
    ensureDirectory,
    timeoutMs: PROBE_TIMEOUT_MS,
  });

  const draftsFolderOf = async (hostId: string): Promise<string> => {
    const folder = draftsFolderForFeaturesFolder(await featuresFolderOf(hostId));
    store.recordContainer(folder);
    return folder;
  };

  const pickHost = async (projectIds: readonly string[]): Promise<string> => {
    for (const projectId of projectIds) {
      const source = await projectSource(projectId).catch(() => null);
      if (source !== null) return source.hostId;
    }
    const existing = store.list().find((feature) => feature.hostId !== null)?.hostId;
    if (existing !== undefined && existing !== null) return existing;
    const connected = (await bb.sdk.hosts.list()).find(
      (candidate) => candidate.status === "connected",
    );
    if (connected === undefined) throw new FeatureError("No machine is connected.", "unavailable");
    return connected.id;
  };

  const { writeContext } = createFeatureContextWriter({
    bb,
    metaStore,
    call,
    contextWritten,
  });

  const membersOf = (featureId: string) =>
    cached.members.filter((member) => member.featureId === featureId);

  const requireFeature = (featureId: string): Feature => {
    const feature = store.find(featureId);
    if (feature === undefined) {
      throw new FeatureError("That feature no longer exists.", "not-found");
    }
    return feature;
  };

  const core: FeatureServiceCore = {
    bb,
    store,
    metaStore,
    dispatchStore,
    repository,
    projectSource,
    call,
    publish,
    invalidate,
    getCached: () => cached,
    setCached: (next) => {
      cached = next;
    },
    membersOf,
    requireFeature,
    writeContext,
    homeOf,
    ensureDirectory,
    featuresFolderOf,
    draftsFolderOf,
    homeProjectOf,
    pickHost,
  };

  const { refresh, syncContextFiles: syncBaseContextFiles } = createFeatureRefresher({
    core,
    contextWritten,
  });

  let disposed = false;
  let cleanupInFlight: Promise<void> | null = null;

  const runCleanupRetiredDraftRoots = async (): Promise<void> => {
    if (disposed) return;
    const retired = store
      .list()
      .filter(
        (feature) =>
          feature.phase === "materialized" &&
          feature.draftRootPath !== null &&
          feature.draftRootPath !== undefined &&
          feature.hostId !== null,
      );
    if (retired.length === 0) return;
    const envsByHost = new Map<
      string,
      readonly { readonly id: string; readonly path: string | null }[]
    >();
    for (const feature of retired) {
      if (disposed) return;
      if (feature.hostId === null || feature.draftRootPath === null || feature.draftRootPath === undefined) {
        continue;
      }
      if (feature.draftRootPath === feature.rootPath) {
        store.clearDraftRoot(feature.id);
        continue;
      }
      let envs = envsByHost.get(feature.hostId);
      if (envs === undefined) {
        try {
          envs = await bb.sdk.environments.list({ hostId: feature.hostId, limit: 1_000 });
          envsByHost.set(feature.hostId, envs);
        } catch {
          continue;
        }
      }
      const matchingEnvs = envs.filter(
        (env) =>
          typeof env.path === "string" &&
          isWithinPath(feature.draftRootPath as string, env.path),
      );
      let stillHasThread = false;
      let threadProbeFailed = false;
      for (const env of matchingEnvs) {
        try {
          const [live, archived] = await Promise.all([
            bb.sdk.threads.list({ environmentId: env.id, archived: false, limit: 1 }),
            bb.sdk.threads.list({ environmentId: env.id, archived: true, limit: 1 }),
          ]);
          if (live.length > 0 || archived.length > 0) {
            stillHasThread = true;
            break;
          }
        } catch {
          threadProbeFailed = true;
          break;
        }
      }
      if (stillHasThread || threadProbeFailed || disposed) continue;
      const answer = await call<{ status: string }>(
        "removeFeatureDirectory",
        { featureDirectory: feature.draftRootPath },
        feature.hostId,
        PROBE_TIMEOUT_MS,
      ).catch(() => ({ status: "kept" }));
      if (answer.status === "removed") {
        for (const env of matchingEnvs) {
          await bb.sdk.environments.delete?.({ environmentId: env.id }).catch(() => undefined);
        }
        if (!disposed) {
          store.clearDraftRoot(feature.id);
        }
      }
    }
  };

  const cleanupRetiredDraftRoots = (): Promise<void> => {
    if (cleanupInFlight === null) {
      cleanupInFlight = runCleanupRetiredDraftRoots().finally(() => {
        cleanupInFlight = null;
      });
    }
    return cleanupInFlight;
  };

  const syncContextFiles = async () => {
    await syncBaseContextFiles();
    await cleanupRetiredDraftRoots();
  };
  const provisioner = createFeatureProvisioner({ core, refresh });
  const removal = createFeatureRemoval({ core, refresh });
  const createdBranchCount = (featureId: string) => store.branches(featureId).length;
  const parkController = createFeatureParkController({
    bb,
    store,
    getCached: () => cached,
    refresh,
    publish,
    invalidate,
  });
  const promoter = createFeaturePromoter({
    bb,
    store,
    refLinks: repository.refLinks,
    call,
    ensureDirectory,
    featuresFolderOf,
    addRepositories: provisioner.addRepositories,
    refresh,
    writeContext,
    membersOf,
    publish,
    invalidate,
  });
  const gitOps = createFeatureGitOps({
    bb,
    store,
    refLinks: repository.refLinks,
    call,
    getCached: () => cached,
    requireFeature,
    membersOf,
    createdBranchCount,
    invalidate,
  });
  const stateService = createFeatureStateService({
    stateStore,
    metaStore,
    findFeature: (featureId) => store.find(featureId),
    publish,
    invalidate,
  });
  const metaService = createFeatureMetaService({
    metaStore,
    findFeature: (featureId) => store.find(featureId),
    membersOf,
    writeContext,
    publish,
    setSummary: (featureId, summary) => {
      cached = { ...cached, meta: { ...cached.meta, [featureId]: summary } };
      invalidate(["features", `feature:${featureId}`]);
    },
    recordEvent: (event) => stateService.recordEvent(event),
  });

  const dispatchPolicy = (featureId: string): FeatureDispatchPolicy => {
    requireFeature(featureId);
    return dispatchStore.get(featureId);
  };

  const setDispatchPolicy = async (
    featureId: string,
    policyInput: Parameters<typeof readDispatchPolicyInput>[0],
  ): Promise<FeatureDispatchPolicy> => {
    requireFeature(featureId);
    const parsed = readDispatchPolicyInput(policyInput);
    if (!dispatchStore.set(featureId, parsed)) {
      throw new FeatureError("That dispatch policy could not be saved.", "unavailable");
    }
    const saved = dispatchStore.get(featureId);
    cached = {
      ...cached,
      dispatchPolicies: { ...cached.dispatchPolicies, [featureId]: saved },
    };
    invalidate(["features", `feature:${featureId}`]);
    publish();
    return saved;
  };

  let primeTimer: ReturnType<typeof setTimeout> | undefined;
  let resolvePrimeWait: (() => void) | undefined;

  const prime = async (attempts: number, signal?: AbortSignal): Promise<void> => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (disposed || signal?.aborted) return;
      await new Promise<void>((resolve) => {
        const finishWait = () => {
          signal?.removeEventListener("abort", finishWait);
          if (primeTimer !== undefined) {
            clearTimeout(primeTimer);
            primeTimer = undefined;
          }
          resolvePrimeWait = undefined;
          resolve();
        };
        resolvePrimeWait = finishWait;
        primeTimer = setTimeout(finishWait, 1000 * (attempt + 1));
        signal?.addEventListener("abort", finishWait, { once: true });
      });
      if (disposed || signal?.aborted) return;
      const snapshot = await refresh().catch(() => null);
      if (snapshot === null || disposed || signal?.aborted) continue;
      await syncContextFiles();
      if (snapshot.features.every((f) => f.state === "archived" || contextWritten.has(f.id))) {
        return;
      }
    }
  };

  return {
    snapshot: () => cached,
    refresh,
    syncContextFiles,
    prime,
    create: provisioner.create,
    materialize: provisioner.materialize,
    plan: provisioner.plan,
    addRepositories: provisioner.addRepositories,
    addReferenceRepo: provisioner.addReferenceRepo,
    removeReferenceRepo: provisioner.removeReferenceRepo,
    upgradeReferenceRepo: provisioner.upgradeReferenceRepo,
    survey: removal.survey,
    finish: removal.finish,
    reopen: removal.reopen,
    remove: removal.remove,
    removeRepository: removal.removeRepository,
    renameMemberBranch: (args: { featureId: string; directory: string; branch: string }) =>
      renameFeatureMemberBranch(
        {
          store,
          call,
          requireFeature,
          membersOf,
          refresh,
          writeContext,
          publish,
          timeoutMs: PROBE_TIMEOUT_MS,
        },
        args,
      ),
    createdBranchCount,
    rename: async (featureId: string, name: string) => {
      const existing = store.find(featureId);
      if (existing === undefined) return false;
      if (!store.rename(featureId, name)) return false;
      const takenSlugs = new Set(
        store
          .list()
          .filter((candidate) => candidate.id !== featureId)
          .map((candidate) => candidate.slug),
      );
      const slugResult = resolveUpdatedSlug({
        currentSlug: existing.slug,
        nextName: name,
        takenSlugs,
      });
      if (slugResult.ok && slugResult.slug !== existing.slug) {
        store.updateSlug(featureId, slugResult.slug);
      }
      await refresh();
      const feature = store.find(featureId);
      if (feature !== undefined) await writeContext(feature, membersOf(featureId));
      publish();
      invalidate(["features", `feature:${featureId}`]);
      return true;
    },
    updateSlug: async (featureId: string, slug: string) => {
      const existing = requireFeature(featureId);
      const trimmed = slug.trim();
      if (!validFeatureSlug(trimmed)) {
        throw new FeatureError(
          "A slug is lowercase letters, digits and single dashes, up to 40 characters.",
          "invalid",
        );
      }
      const conflict = store
        .list()
        .some((candidate) => candidate.id !== featureId && candidate.slug === trimmed);
      if (conflict) {
        throw new FeatureError(`Another feature already uses the slug ${trimmed}.`, "conflict");
      }
      if (existing.slug === trimmed) return existing;
      if (!store.updateSlug(featureId, trimmed)) {
        throw new FeatureError("Could not update the feature slug.", "unavailable");
      }
      await refresh();
      const updated = store.find(featureId) ?? existing;
      await writeContext(updated, membersOf(featureId));
      publish();
      invalidate(["features", `feature:${featureId}`]);
      return updated;
    },
    adopt: (input: {
      readonly featureId: string | null;
      readonly environmentId: string;
    }) => {
      const ok = store.adopt(input);
      if (ok) {
        cached = { ...cached, adoptions: store.adoptions() };
        publish();
      }
      return ok;
    },
    linkThread: (
      input: {
        readonly featureId: string;
        readonly threadId: string;
        readonly linkedBy?: "user" | "agent";
      },
      options?: { readonly skipPublish?: boolean },
    ) => {
      const ok = store.linkThread(input);
      if (ok) {
        cached = { ...cached, threadLinks: store.threadLinks() };
        if (options?.skipPublish !== true) publish();
      }
      return ok;
    },
    unlinkThread: (threadId: string, options?: { readonly skipPublish?: boolean }) => {
      const ok = store.unlinkThread(threadId);
      if (ok) {
        cached = { ...cached, threadLinks: store.threadLinks() };
        if (options?.skipPublish !== true) publish();
      }
      return ok;
    },
    publishChanges: (featureIds?: readonly string[]) => {
      publish();
      if (featureIds !== undefined && featureIds.length > 0) {
        invalidate(["features", ...featureIds.map((id) => `feature:${id}`)]);
      } else {
        invalidate(["features"]);
      }
    },
    dispatchPolicy,
    setDispatchPolicy,
    dispatchThread: async (args: {
      readonly featureId: string;
      readonly directory?: string | null;
      readonly prompt: string;
      readonly title?: string | null;
      readonly parentThreadId?: string | null;
      readonly providerId?: string | null;
      readonly model?: string | null;
      readonly reasoningLevel?: string | null;
      readonly attachBrief?: boolean;
      readonly projectIdOverride?: string | null;
      readonly taskId?: string | null;
    }): Promise<{ readonly threadId: string; readonly targetPath: string }> => {
      const feature = requireFeature(args.featureId);
      if (feature.state === "archived") {
        throw new FeatureError("Cannot dispatch a thread into an archived feature.", "invalid");
      }
      if (feature.rootPath === null || feature.hostId === null) {
        throw new FeatureError("That feature has no folder or machine yet.", "unavailable");
      }
      const trimmedPrompt = args.prompt.trim();
      if (trimmedPrompt.length === 0) {
        throw new FeatureError("A prompt is required to dispatch a thread.", "invalid");
      }

      let targetPath = feature.rootPath;
      const directory = args.directory?.trim() ?? "";
      if (directory.length > 0) {
        let members = membersOf(feature.id);
        if (members.length === 0) {
          await refresh().catch(() => undefined);
          members = membersOf(feature.id);
        }
        const member = members.find((candidate) => candidate.directory === directory);
        if (member === undefined) {
          throw new FeatureError(
            members.length === 0
              ? `"${feature.name}" has no repositories yet. Add one first, or omit directory to start in the feature folder.`
              : `Repository folder "${directory}" was not found in "${feature.name}".`,
            "not-found",
          );
        }
        if (member.role === "ref") {
          throw new FeatureError(
            `"${directory}" is a read-only reference repository. Dispatch into the Feature Root or a writable worktree instead.`,
            "invalid",
          );
        }
        targetPath = member.path;
      }

      let projectId: string | null = args.projectIdOverride?.trim() || null;
      if (projectId === null) {
        const containerPath =
          feature.phase === "draft"
            ? await featuresFolderOf(feature.hostId)
            : featureRootParent(feature.rootPath);
        const containerKey = normalizeFeaturePath(containerPath);
        projectId = cached.homeProjects[containerKey] ?? null;
        if (projectId === null) {
          projectId = await homeProjectOf(feature.hostId, containerPath);
          if (projectId !== null) {
            cached = {
              ...cached,
              homeProjects: { ...cached.homeProjects, [containerKey]: projectId },
            };
          }
        }
      }
      if (projectId === null) {
        throw new FeatureError(
          "The Features project for this machine is not ready yet. Try again in a moment.",
          "unavailable",
        );
      }

      const policy = dispatchStore.get(feature.id);
      const providerId =
        args.providerId?.trim() || policy.defaultProvider || undefined;
      const model = args.model?.trim() || policy.defaultModel || undefined;
      const reasoningLevel =
        args.reasoningLevel?.trim() || policy.defaultReasoning || undefined;
      const shouldAttachBrief = args.attachBrief ?? policy.autoAttachBrief;

      let finalPrompt = trimmedPrompt;
      if (shouldAttachBrief) {
        const prelude = buildDispatchBriefPrelude({
          featureName: feature.name,
          brief: metaStore.brief(feature.id),
          decisions: metaStore.decisions(feature.id),
        });
        if (prelude !== null) {
          finalPrompt = `${prelude}\n\n${trimmedPrompt}`;
        }
      }

      const cleanTitle = args.title?.trim() || undefined;
      const parentThreadId = args.parentThreadId?.trim() || undefined;

      const spawned = await bb.sdk.threads.spawn({
        projectId,
        prompt: finalPrompt,
        origin: "plugin",
        ...(cleanTitle === undefined ? {} : { title: cleanTitle }),
        ...(parentThreadId === undefined ? {} : { parentThreadId }),
        ...(providerId === undefined ? {} : { providerId }),
        ...(model === undefined ? {} : { model }),
        ...(reasoningLevel === undefined ? {} : { reasoningLevel }),
        environment: {
          type: "host",
          hostId: feature.hostId,
          workspace: { type: "unmanaged", path: targetPath },
        },
      } as Parameters<typeof bb.sdk.threads.spawn>[0]);
      if (!spawned.id) {
        throw new FeatureError("bb did not return a thread id.", "unavailable");
      }
      const intentTitle = cleanTitle ?? trimmedPrompt.slice(0, 120);
      const taskId = args.taskId?.trim() || null;
      stateService.recordIntent({
        threadId: spawned.id,
        featureId: feature.id,
        taskId,
        title: intentTitle,
        prompt: trimmedPrompt,
        directory: directory.length > 0 ? directory : null,
      });
      if (taskId !== null) {
        try {
          stateService.setTaskStatus({
            featureId: feature.id,
            taskId,
            status: "dispatched",
            threadId: spawned.id,
          });
        } catch {
          // A task id that no longer exists must not fail the dispatch.
        }
      }
      stateService.recordEvent({
        featureId: feature.id,
        kind: "thread_dispatched",
        actor: "system",
        threadId: spawned.id,
        summary: intentTitle,
      });
      return { threadId: spawned.id, targetPath };
    },
    ...metaService,
    ...stateService,
    ...createFeatureInbox({ bb, store, metaStore, stateStore, stateService, membersOf }),
    park: parkController.park,
    unpark: parkController.unpark,
    handleThreadActivity: async (threadId: string) => {
      await parkController.handleThreadActivity(threadId);
      await cleanupRetiredDraftRoots();
    },
    cleanupRetiredDraftRoots,
    scheduleNextWake: parkController.scheduleNextWake,
    dispose: () => {
      disposed = true;
      if (primeTimer !== undefined) {
        clearTimeout(primeTimer);
        primeTimer = undefined;
      }
      resolvePrimeWait?.();
      resolvePrimeWait = undefined;
      parkController.dispose();
    },
    promoteToFeature: promoter.promoteToFeature,
    ...gitOps,
    locateForThread: (context: {
      readonly threadId?: string | null;
      readonly environmentId?: string | null;
      readonly path?: string | null;
    }) => {
      const match = resolveThreadFeatureMembership({
        threadId: context.threadId ?? null,
        environmentId: context.environmentId ?? null,
        environmentPath: context.path ?? null,
        features: cached.features,
        members: cached.members,
        adoptions: cached.adoptions,
        threadLinks: cached.threadLinks,
      });
      if (match === null) return null;
      return {
        feature: match.feature,
        members: membersOf(match.feature.id),
        inRoot: match.origin === "root" || isFeatureRoot(match.feature, context.path ?? null),
        origin: match.origin,
      };
    },
    locate: (path: string | null) => {
      const match = resolveThreadFeatureMembership({
        environmentPath: path,
        features: cached.features,
        members: cached.members,
        adoptions: cached.adoptions,
        threadLinks: cached.threadLinks,
      });
      if (match === null) return null;
      return {
        feature: match.feature,
        members: membersOf(match.feature.id),
        inRoot: isFeatureRoot(match.feature, path),
      };
    },
  };
}

export type FeatureService = ReturnType<typeof createFeatureService>;

function createFeatureContainers(input: {
  readonly bb: BbPluginApi;
  readonly store: FeatureStore;
  readonly call: HostCall;
  readonly homeOf: (hostId: string) => Promise<string>;
  readonly timeoutMs: number;
  readonly ensureDirectory: (path: string, hostId: string) => Promise<void>;
}) {
  const { bb, store, call, homeOf, ensureDirectory, timeoutMs } = input;

  const readDataDirectory = async (
    hostId: string,
  ): Promise<{ dataDir: string; failure: string | null }> => {
    try {
      const answer = await call<{ dataDir: string }>("readDataDirectory", {}, hostId, timeoutMs);
      return { dataDir: normalizePath(answer.dataDir), failure: null };
    } catch (error) {
      return { dataDir: "", failure: error instanceof Error ? error.message : String(error) };
    }
  };

  const chooseFeaturesFolder = async (
    hostId: string,
    dataDir: string,
    failure: string | null,
  ): Promise<string> => {
    if (failure === null && dataDir.length > 0) {
      const dataRoot = daemonDataRoot(dataDir);
      if (dataRoot === null) {
        bb.log.warn(
          `feature folders cannot be placed under ${dataDir}: it is plugin storage, not bb's data directory. Using the home folder instead.`,
        );
      } else {
        const candidate = featuresFolderIn(dataRoot);
        if (reservedWorkspaceReason({ dataDir: dataRoot, path: candidate }) === null) {
          return candidate;
        }
        bb.log.warn(
          `feature folders cannot live at ${candidate}: bb treats it as its own storage. Using the home folder instead.`,
        );
      }
    }
    return `${normalizePath(await homeOf(hostId))}/${HOME_FEATURES_FOLDER}`;
  };

  const featuresFolderOf = async (hostId: string): Promise<string> => {
    const { dataDir, failure } = await readDataDirectory(hostId);
    const stored = store.featuresRoot(hostId);
    if (stored !== null) {
      const root = normalizePath(stored.rootPath);
      const dataRoot = daemonDataRoot(dataDir);
      const inUse = store
        .list()
        .some((feature) => feature.rootPath !== null && isWithinPath(root, feature.rootPath));
      const current =
        stored.scheme === FEATURE_ROOT_SCHEME &&
        failure === null &&
        dataRoot !== null &&
        !isWithinPath(dataDir, root) &&
        reservedWorkspaceReason({ dataDir: dataRoot, path: root }) === null;
      if (inUse || current) {
        store.recordContainer(stored.rootPath);
        return stored.rootPath;
      }
    }
    const rootPath = await chooseFeaturesFolder(hostId, dataDir, failure);
    store.setFeaturesRoot(hostId, rootPath, FEATURE_ROOT_SCHEME);
    store.recordContainer(rootPath);
    return rootPath;
  };

  const homeProjectOf = async (hostId: string, folder: string): Promise<string | null> => {
    try {
      const projects = await bb.sdk.projects.list({});
      const existing = projects.find((project) =>
        project.sources.some(
          (source) =>
            source.hostId === hostId &&
            typeof source.path === "string" &&
            normalizePath(source.path) === normalizePath(folder),
        ),
      );
      if (existing !== undefined) return existing.id;
      await ensureDirectory(folder, hostId);
      const created = await bb.sdk.projects.create({
        name: FEATURES_PROJECT_NAME,
        source: { type: "local_path", hostId, path: folder },
      });
      return created.id;
    } catch {
      return null;
    }
  };

  return { featuresFolderOf, homeProjectOf };
}
