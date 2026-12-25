import { hostname } from "node:os";
import {
  experimental_machineIconName,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";

import { MAX_FACTS_PATHS } from "../host/contract.ts";
import type {
  createSidebarIndexCache,
  SidebarIndex,
} from "../lib/agent/index-cache.ts";
import type { FeatureMember } from "../lib/domain/features.ts";
import {
  draftsFolderForFeaturesFolder,
  featureContainerProjectIds,
  featureRootParent,
} from "../lib/domain/feature-root.ts";
import {
  inferRepos,
  type FeatureOwnedPathInput,
  type WorkspaceFacts,
} from "../lib/domain/repo-identity.ts";
import { workspaceDisplayKindOf } from "../lib/domain/workspace.ts";
import { physicalWorkspaceKey } from "../lib/domain/workspace-key.ts";
import { inferWorkspaceOwnership } from "../lib/domain/workspace-ownership.ts";
import type {
  WorkspaceEnvironmentDescriptor,
  WorkspaceHostDescriptor,
  WorkspaceProjectDescriptor,
} from "../lib/domain/workspace.ts";
import type { FeatureStore } from "../lib/stores/feature-store.ts";
import type { createGroupStore } from "../lib/stores/group-store.ts";
import type {
  createRepoFactsCache,
  WorkspaceProbeTarget,
} from "../lib/stores/repo-facts.ts";
import {
  createRateLimitedWarn,
  errorSignature,
  isCallerDisconnectOrAbortError,
  isTransientLoopbackError,
  raceWithSignal,
  retryIdempotentSdkRead,
  type RetryOptions,
} from "./loopback-retry.ts";

const WORKSPACE_PATH_LIMIT = 500;

export interface WorkspaceDescriptorsSnapshot {
  readonly environments: Readonly<Record<string, WorkspaceEnvironmentDescriptor>>;
  readonly projects: Readonly<Record<string, WorkspaceProjectDescriptor>>;
  readonly hosts: Readonly<Record<string, WorkspaceHostDescriptor>>;
  readonly localHostId: string | null;
  readonly truncated: boolean;
}

export interface SidebarRefreshOutcome {
  readonly paths: WorkspaceDescriptorsSnapshot;
  readonly index: SidebarIndex | null;
}

function emptyWorkspaceDescriptors(): WorkspaceDescriptorsSnapshot {
  return {
    environments: {},
    projects: {},
    hosts: {},
    localHostId: null,
    truncated: false,
  };
}

function isDestroyedEnvironment(environment: {
  readonly status?: string | null;
  readonly lifecycle?: {
    readonly phase?: string | null;
    readonly teardown?: {
      readonly needsRecovery?: boolean | null;
      readonly status?: string | null;
    } | null;
  } | null;
  readonly hostLifecycle?: string | null;
}): boolean {
  const isNormalTeardown =
    environment.lifecycle?.phase === "teardown" &&
    environment.lifecycle?.teardown?.needsRecovery !== true &&
    environment.lifecycle?.teardown?.status !== "failed";
  return (
    environment.status === "destroyed" ||
    environment.lifecycle?.phase === "destroyed" ||
    isNormalTeardown ||
    environment.hostLifecycle === "removed"
  );
}

function deduplicateTargets(
  targets: readonly WorkspaceProbeTarget[],
): WorkspaceProbeTarget[] {
  const seen = new Set<string>();
  const unique: WorkspaceProbeTarget[] = [];
  for (const target of targets) {
    const key = `${target.hostId}\0${target.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(target);
  }
  return unique;
}

export function createSidebarIndexService(input: {
  readonly bb: BbPluginApi;
  readonly groups: ReturnType<typeof createGroupStore>;
  readonly repoFacts: ReturnType<typeof createRepoFactsCache>;
  readonly index: ReturnType<typeof createSidebarIndexCache>;
  readonly featureStore?: Pick<
    FeatureStore,
    "list" | "containers" | "featuresRoots"
  >;
  readonly featureMembers?: () => readonly FeatureMember[];
  readonly signal?: AbortSignal;
  readonly retry?: Omit<RetryOptions, "callerSignal" | "disposeSignal">;
  readonly warnWindowMs?: number;
  readonly now?: () => number;
}) {
  const { bb, groups, repoFacts, index, featureStore, featureMembers, signal } =
    input;
  const retryOptions = input.retry ?? {};
  const rateLimitedWarn = createRateLimitedWarn(
    bb.log,
    input.warnWindowMs,
    input.now,
  );
  const danglingByEnvironmentId = new Map<string, boolean>();
  type LoadedDescriptors = {
    readonly descriptors: WorkspaceDescriptorsSnapshot;
    readonly rawProjects: Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["list"]>>;
  };
  let lastKnownDescriptors: LoadedDescriptors | null = null;
  let inFlightDescriptors: Promise<LoadedDescriptors> | null = null;

  const loadWorkspaceDescriptors = (): Promise<LoadedDescriptors> => {
    if (inFlightDescriptors !== null) return inFlightDescriptors;
    const active = (async (): Promise<LoadedDescriptors> => {
      const readOpts: RetryOptions = {
        ...retryOptions,
        disposeSignal: signal,
      };
      const [environments, projects, rawHosts] = await Promise.all([
        // One past the cap, so "exactly at the cap" is not reported as a
        // truncation. The extra row is dropped below.
        retryIdempotentSdkRead(
          () => bb.sdk.environments.list({ limit: WORKSPACE_PATH_LIMIT + 1 }),
          readOpts,
        ),
        retryIdempotentSdkRead(() => bb.sdk.projects.list({}), readOpts),
        bb.sdk.hosts?.list
          ? retryIdempotentSdkRead(() => bb.sdk.hosts.list(), readOpts).catch(
              () => null,
            )
          : Promise.resolve([]),
      ]);
      const hosts: Record<string, WorkspaceHostDescriptor> =
        rawHosts === null && lastKnownDescriptors !== null
          ? { ...lastKnownDescriptors.descriptors.hosts }
          : {};
      if (rawHosts !== null) {
        for (const host of rawHosts) {
          hosts[host.id] = {
            id: host.id,
            name: host.name,
            type: host.type,
            status: host.status,
            machineProviderId: host.machineProviderId ?? null,
            icon: experimental_machineIconName({
              kind: host.kind ?? null,
              os: host.os ?? null,
            }),
          };
        }
      }
      const localHostId =
        rawHosts === null && lastKnownDescriptors !== null
          ? lastKnownDescriptors.descriptors.localHostId
          : detectLocalHostId(rawHosts ?? []);
      const kept = environments
        .filter((environment) => !isDestroyedEnvironment(environment))
        .slice(0, WORKSPACE_PATH_LIMIT);
      const environmentDescriptors: Record<
        string,
        WorkspaceEnvironmentDescriptor
      > = {};
      for (const environment of kept) {
        environmentDescriptors[environment.id] = {
          id: environment.id,
          projectId: environment.projectId,
          hostId: environment.hostId,
          path: environment.path,
          isGitRepo: environment.isGitRepo,
          isWorktree: environment.isWorktree,
          branchName: environment.branchName,
          name: environment.name,
          providerId: environment.environmentProviderId,
          workspaceDisplayKind: workspaceDisplayKindOf(environment),
          managed: environment.managed ?? false,
          createdAt: environment.createdAt ?? null,
          updatedAt: environment.updatedAt ?? null,
          providerInstanceKey: environment.environmentProviderInstanceKey ?? null,
          dangling: danglingByEnvironmentId.get(environment.id) ?? false,
        };
      }
      const projectDescriptors: Record<
        string,
        WorkspaceProjectDescriptor
      > = {};
      for (const project of projects) {
        const source =
          project.sources.find((candidate) => candidate.isDefault) ??
          project.sources[0];
        projectDescriptors[project.id] = {
          projectId: project.id,
          sourcePath: source?.path ?? null,
          sourceHostId: source?.hostId ?? null,
        };
      }
      const bundle: LoadedDescriptors = {
        descriptors: {
          environments: environmentDescriptors,
          projects: projectDescriptors,
          hosts,
          localHostId,
          truncated: environments.length > WORKSPACE_PATH_LIMIT,
        },
        rawProjects: projects,
      };
      lastKnownDescriptors = bundle;
      return bundle;
    })().finally(() => {
      if (inFlightDescriptors === active) inFlightDescriptors = null;
    });
    inFlightDescriptors = active;
    return active;
  };

  const fallbackDescriptors = (): WorkspaceDescriptorsSnapshot =>
    lastKnownDescriptors?.descriptors ?? emptyWorkspaceDescriptors();

  const readWorkspaceDescriptors = async (
    callerSignal?: AbortSignal,
  ): Promise<WorkspaceDescriptorsSnapshot> => {
    if (callerSignal?.aborted || signal?.aborted) {
      bb.log.debug?.("readWorkspaceDescriptors skipped due to aborted context");
      return fallbackDescriptors();
    }
    try {
      return (await raceWithSignal(loadWorkspaceDescriptors(), callerSignal))
        .descriptors;
    } catch (error) {
      if (isCallerDisconnectOrAbortError(error, callerSignal) || signal?.aborted) {
        bb.log.debug?.(
          `workspace descriptors aborted/disconnected: ${error instanceof Error ? error.message : String(error)}`,
        );
        return fallbackDescriptors();
      }
      if (isTransientLoopbackError(error)) {
        rateLimitedWarn.warn(
          `descriptors:${errorSignature(error)}`,
          `could not read workspace descriptors transiently; using cached snapshot: ${error instanceof Error ? error.message : String(error)}`,
        );
        return fallbackDescriptors();
      }
      throw error;
    }
  };

function detectLocalHostId(
  rawHosts: readonly {
    readonly id: string;
    readonly name: string;
    readonly type?: string;
    readonly machineProviderId?: string | null;
  }[],
): string | null {
  if (rawHosts.length === 0) return null;
  const normalizeHost = (value: string) =>
    value.trim().toLowerCase().replace(/\.local$/i, "");
  const serverHostname = normalizeHost(hostname());
  const persistentBuiltin = rawHosts.filter(
    (host) =>
      host.type !== "ephemeral" && (host.machineProviderId ?? null) === null,
  );
  const byHostname = persistentBuiltin.find(
    (host) => normalizeHost(host.name) === serverHostname,
  );
  if (byHostname !== undefined) return byHostname.id;
  if (persistentBuiltin.length === 1) return persistentBuiltin[0]?.id ?? null;
  return null;
}

  let inFlightRefresh: Promise<SidebarRefreshOutcome> | null = null;
  let queuedRefresh: Promise<SidebarRefreshOutcome> | null = null;

  const runRefresh = async (): Promise<SidebarRefreshOutcome> => {
    let loaded: LoadedDescriptors;
    try {
      loaded = await loadWorkspaceDescriptors();
    } catch (error) {
      if (isCallerDisconnectOrAbortError(error) || signal?.aborted) {
        bb.log.debug?.(
          `sidebar index refresh aborted/disconnected: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { paths: fallbackDescriptors(), index: index.read() };
      }
      if (isTransientLoopbackError(error)) {
        rateLimitedWarn.warn(
          `sidebar-index:${errorSignature(error)}`,
          `could not refresh the sidebar index: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { paths: fallbackDescriptors(), index: index.read() };
      }
      throw error;
    }

    try {
      const {
        descriptors,
        rawProjects: list,
      } = loaded;
      const { environments, projects, truncated } = descriptors;
      const additionalProjectSources = list.flatMap((project) =>
        project.sources.flatMap((source) =>
          source.path && source.hostId
            ? [{ hostId: source.hostId, path: source.path }]
            : [],
        ),
      );
      const workspaceTargets = deduplicateTargets([
        ...Object.values(environments).flatMap((environment) =>
          environment.path === null
            ? []
            : [{ hostId: environment.hostId, path: environment.path }],
        ),
        ...Object.values(projects).flatMap((project) =>
          project.sourcePath === null || project.sourceHostId === null
            ? []
            : [{ hostId: project.sourceHostId, path: project.sourcePath }],
        ),
        ...additionalProjectSources,
      ]);
      const featureProbeTargets: WorkspaceProbeTarget[] = [];
      for (const feature of featureStore?.list() ?? []) {
        if (feature.rootPath !== null && feature.hostId !== null) {
          featureProbeTargets.push({
            hostId: feature.hostId,
            path: feature.rootPath,
          });
        }
      }
      for (const root of featureStore?.featuresRoots() ?? []) {
        featureProbeTargets.push({ hostId: root.hostId, path: root.rootPath });
      }
      for (const member of featureMembers?.() ?? []) {
        if (member.role === "ref") continue;
        featureProbeTargets.push({ hostId: member.hostId, path: member.path });
      }

      const targets = deduplicateTargets([
        ...workspaceTargets,
        ...featureProbeTargets,
      ]);
      const facts: WorkspaceFacts[] = [];
      const unavailableSet = new Set<string>();
      for (let start = 0; start < targets.length; start += MAX_FACTS_PATHS) {
        const chunk = targets.slice(start, start + MAX_FACTS_PATHS);
        const batch = await repoFacts.read(chunk);
        facts.push(...batch.facts);
        for (const hostId of batch.unavailableHostIds) {
          unavailableSet.add(hostId);
        }
      }
      const unavailableHostIds = [...unavailableSet];
      if (workspaceTargets.length > 0 && facts.length === 0) {
        return { paths: loaded.descriptors, index: index.read() };
      }

      const factByKey = new Map<string, WorkspaceFacts>();
      const factRealPathByKey = new Map<string, string | null>();
      for (const fact of facts) {
        const key = physicalWorkspaceKey(fact.hostId, fact.path);
        factByKey.set(key, fact);
        factRealPathByKey.set(key, fact.realPath);
        if (fact.realPath !== null) {
          const realKey = physicalWorkspaceKey(fact.hostId, fact.realPath);
          if (!factByKey.has(realKey)) factByKey.set(realKey, fact);
        }
      }

      const enrichedEnvironments: Record<
        string,
        WorkspaceEnvironmentDescriptor
      > = {};
      const nextDangling = new Map<string, boolean>();
      for (const [environmentId, descriptor] of Object.entries(environments)) {
        let dangling = descriptor.dangling ?? false;
        if (!unavailableSet.has(descriptor.hostId)) {
          if (descriptor.path === null) {
            dangling = false;
          } else {
            const fact = factByKey.get(
              physicalWorkspaceKey(descriptor.hostId, descriptor.path),
            );
            if (fact !== undefined) dangling = !fact.isDirectory;
          }
        }
        nextDangling.set(environmentId, dangling);
        enrichedEnvironments[environmentId] = { ...descriptor, dangling };
      }
      danglingByEnvironmentId.clear();
      for (const [environmentId, dangling] of nextDangling) {
        danglingByEnvironmentId.set(environmentId, dangling);
      }

      const featureOwnedPaths: FeatureOwnedPathInput[] = [];
      const pushFeaturePath = (
        hostId: string | null,
        rawPath: string | null,
      ) => {
        if (rawPath === null || rawPath.trim().length === 0) return;
        featureOwnedPaths.push(
          hostId === null ? rawPath : { hostId, path: rawPath },
        );
        if (hostId !== null) {
          const realPath = factRealPathByKey.get(
            physicalWorkspaceKey(hostId, rawPath),
          );
          if (
            realPath !== null &&
            realPath !== undefined &&
            realPath !== rawPath
          ) {
            featureOwnedPaths.push({ hostId, path: realPath });
          }
        }
      };
      const containerPaths = new Set<string>(featureStore?.containers() ?? []);
      for (const feature of featureStore?.list() ?? []) {
        pushFeaturePath(feature.hostId, feature.rootPath);
        if (feature.rootPath !== null) {
          containerPaths.add(featureRootParent(feature.rootPath));
        }
        if (feature.draftRootPath !== null && feature.draftRootPath !== undefined) {
          pushFeaturePath(feature.hostId, feature.draftRootPath);
          containerPaths.add(featureRootParent(feature.draftRootPath));
        }
      }
      for (const root of featureStore?.featuresRoots() ?? []) {
        pushFeaturePath(root.hostId, root.rootPath);
        containerPaths.add(root.rootPath);
        const draftContainer = draftsFolderForFeaturesFolder(root.rootPath);
        pushFeaturePath(root.hostId, draftContainer);
        containerPaths.add(draftContainer);
      }
      for (const container of featureStore?.containers() ?? []) {
        pushFeaturePath(null, container);
      }
      for (const member of featureMembers?.() ?? []) {
        if (member.role === "ref") continue;
        pushFeaturePath(member.hostId, member.path);
      }

      const inferred = inferRepos({
        environments: Object.values(enrichedEnvironments),
        projects: new Map(Object.entries(projects)),
        facts,
        featureOwnedPaths,
        additionalProjectSources,
      });
      const ownership = inferWorkspaceOwnership({
        environments: Object.values(enrichedEnvironments),
        repos: inferred.repos,
        sourceByProject: inferred.sourceByProject,
        sourceRepoKeyByProject: inferred.sourceRepoKeyByProject,
      });
      const ownershipDiagnostics = ownership.diagnostics.map((diagnostic) => {
        const environmentId = diagnostic.environments[0];
        const ownershipRow =
          environmentId === undefined
            ? undefined
            : ownership.byEnvironmentId[environmentId];
        return {
          code: diagnostic.code,
          repoKey: ownershipRow?.repoKey ?? "",
          subjects: [...diagnostic.environments, ...diagnostic.projects],
          message: diagnostic.message,
        };
      });
      const featureProjectIds =
        featureStore === undefined
          ? []
          : featureContainerProjectIds({
              projects: list,
              containerPaths,
            });
      const next: SidebarIndex = {
        projects: list.map((project) => ({
          id: project.id,
          name: project.name,
        })),
        ...(featureProjectIds.length > 0 ? { featureProjectIds } : {}),
        groups: groups.list(),
        assignment: groups.assignments(),
        repoFacts: {
          repos: inferred.repos,
          diagnostics: [...inferred.diagnostics, ...ownershipDiagnostics],
          repoKeyByProject: Object.fromEntries(inferred.repoKeyByProject),
          sourceRepoKeyByProject: Object.fromEntries(
            inferred.sourceRepoKeyByProject,
          ),
          workspaceOwnership: ownership.byEnvironmentId,
          unseenWorkspaces: ownership.unseenByProject,
          unavailableHostIds,
        },
        environments: enrichedEnvironments,
        projectSources: projects,
        truncated,
        updatedAt: Date.now(),
      };
      index.write(next);
      const refreshedPaths: WorkspaceDescriptorsSnapshot = {
        ...loaded.descriptors,
        environments: enrichedEnvironments,
      };
      lastKnownDescriptors = {
        descriptors: refreshedPaths,
        rawProjects: loaded.rawProjects,
      };
      return { paths: refreshedPaths, index: next };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isCallerDisconnectOrAbortError(error) || signal?.aborted) {
        bb.log.debug?.(
          `sidebar index refresh aborted/disconnected: ${message}`,
        );
      } else if (isTransientLoopbackError(error)) {
        rateLimitedWarn.warn(
          `sidebar-index:${errorSignature(error)}`,
          `could not refresh the sidebar index: ${message}`,
        );
      } else {
        bb.log.warn(`could not refresh the sidebar index: ${message}`);
      }
      return { paths: loaded.descriptors, index: index.read() };
    }
  };

  const startRefresh = (): Promise<SidebarRefreshOutcome> => {
    const active = runRefresh().finally(() => {
      if (inFlightRefresh === active) inFlightRefresh = null;
    });
    inFlightRefresh = active;
    return active;
  };

  /**
   * Single-flight index refresh returning both freshly read descriptors and the
   * updated sidebar index so callers avoid issuing duplicate list fan-outs.
   */
  const refreshOutcome = (options?: {
    readonly afterWrite?: boolean;
  }): Promise<SidebarRefreshOutcome> => {
    if (inFlightRefresh === null) return startRefresh();
    if (options?.afterWrite !== true) return inFlightRefresh;
    if (queuedRefresh === null) {
      queuedRefresh = inFlightRefresh
        .catch(() => undefined)
        .then(() => {
          queuedRefresh = null;
          return inFlightRefresh ?? startRefresh();
        });
    }
    return queuedRefresh;
  };

  const refreshAndReadDescriptors = async (
    callerSignal?: AbortSignal,
  ): Promise<SidebarRefreshOutcome> => {
    if (callerSignal?.aborted || signal?.aborted) {
      bb.log.debug?.("refreshAndReadDescriptors skipped due to aborted context");
      return { paths: fallbackDescriptors(), index: index.read() };
    }
    try {
      return await raceWithSignal(refreshOutcome(), callerSignal);
    } catch (error) {
      if (isCallerDisconnectOrAbortError(error, callerSignal) || signal?.aborted) {
        bb.log.debug?.(
          `refreshAndReadDescriptors caller aborted: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { paths: fallbackDescriptors(), index: index.read() };
      }
      if (isTransientLoopbackError(error)) {
        rateLimitedWarn.warn(
          `sidebar-index:${errorSignature(error)}`,
          `could not refresh the sidebar index: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { paths: fallbackDescriptors(), index: index.read() };
      }
      throw error;
    }
  };

  const refresh = (options?: {
    readonly afterWrite?: boolean;
  }): Promise<SidebarIndex | null> =>
    refreshOutcome(options)
      .then((outcome) => outcome.index)
      .catch((error) => {
        bb.log.warn(
          `could not refresh the sidebar index: ${error instanceof Error ? error.message : String(error)}`,
        );
        return index.read();
      });

  const prime = async (attempts: number, primeSignal?: AbortSignal): Promise<void> => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (primeSignal?.aborted || signal?.aborted) return;
      if ((await refresh()) !== null) return;
      if (primeSignal?.aborted || signal?.aborted) return;
      await new Promise<void>((resolve) => {
        const finishWait = () => {
          primeSignal?.removeEventListener("abort", finishWait);
          signal?.removeEventListener("abort", finishWait);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finishWait, 1000 * (attempt + 1));
        primeSignal?.addEventListener("abort", finishWait, { once: true });
        signal?.addEventListener("abort", finishWait, { once: true });
      });
    }
  };

  return {
    readWorkspaceDescriptors,
    refreshAndReadDescriptors,
    refresh,
    prime,
  };
}
