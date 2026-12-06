/**
 * The feature half of the server's assembly, in one place.
 *
 * Features need a store, a host client and the project-source lookup, and the
 * agent tools need the same service the RPC uses. Keeping the assembly here
 * keeps the entry point about what it is for: the order things are created and
 * the one call that registers them.
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type Database from "better-sqlite3";

import { resolveSingleProject } from "../../lib/agent/resolve-projects.ts";
import type {
  FeatureAgentPort,
  FeatureThreadSummaryRow,
} from "../../lib/agent/tools-features.ts";
import type { ThreadSpawnPort } from "../../lib/agent/tools-spawn.ts";
import { buildDispatchBriefPrelude } from "../../lib/domain/feature-meta.ts";
import { normalizeFeaturePath } from "../../lib/domain/features.ts";
import { createFeatureMetaStore } from "../../lib/stores/feature-meta-store.ts";
import { createFeaturePresetStore } from "../../lib/stores/feature-preset-store.ts";
import { createFeatureRepository } from "../../lib/stores/feature-repository.ts";
import { createFeatureStore } from "../../lib/stores/feature-store.ts";
import type { createLifecycleService } from "../lifecycle-service.ts";
import { featureHandlers } from "../rpc/features.ts";
import { registerHarborEnvironmentProvider } from "./environment-provider.ts";
import { createFeatureService } from "./service.ts";
import type { FeatureHost } from "./types.ts";
import { registerStartupPrimeService } from "../startup-prime.ts";

export function wireFeatures(input: {
  readonly db: Database.Database;
  readonly bb: BbPluginApi;
  readonly worktreeHost: FeatureHost;
  readonly projectSource: (
    projectId: string,
  ) => Promise<{ path: string; hostId: string } | null>;
  readonly lifecycle: ReturnType<typeof createLifecycleService>;
}) {
  const { db, bb, worktreeHost, projectSource } = input;
  const store = createFeatureStore(db);
  const metaStore = createFeatureMetaStore(db);
  const presets = createFeaturePresetStore(db);
  const repository = createFeatureRepository(db, metaStore, undefined, store);
  const service = createFeatureService({
    bb,
    store,
    metaStore,
    repository,
    host: worktreeHost,
    projectSource,
  });

  registerHarborEnvironmentProvider({
    bb,
    store,
    createFeature: service.create,
    addRepositories: service.addRepositories,
  });

  registerStartupPrimeService(bb, "prime-features", async (signal) => {
    service.scheduleNextWake();
    await service.prime(5, signal);
  });

  const agentPort: FeatureAgentPort = {
    locate: service.locate,
    features: () => service.snapshot().features,
    membersOf: (featureId) =>
      service.snapshot().members.filter((member) => member.featureId === featureId),
    refLinks: () => service.snapshot().refLinks,
    threadPath: async (threadId) => {
      const thread = await bb.sdk.threads.get({ threadId });
      const environmentId = "environmentId" in thread ? thread.environmentId : null;
      if (typeof environmentId !== "string") return null;
      const environment = await bb.sdk.environments.get({ environmentId });
      return environment.path ?? null;
    },
    threadEnvironmentId: async (threadId) => {
      const thread = await bb.sdk.threads.get({ threadId });
      const environmentId = "environmentId" in thread ? thread.environmentId : null;
      return typeof environmentId === "string" ? environmentId : null;
    },
    projects: async () =>
      (await bb.sdk.projects.list({})).map((project) => ({ id: project.id, name: project.name })),
    refresh: service.refresh,
    create: ({ name, repositories, role }) =>
      service.create({
        ...(name === undefined ? {} : { name }),
        repositories: repositories.map((projectId) => ({
          projectId,
          branch: null,
          ...(role === undefined ? {} : { role }),
        })),
      }),
    addRepositories: service.addRepositories,
    rename: service.rename,
    renameMemberBranch: service.renameMemberBranch,
    upgradeReferenceRepo: service.upgradeReferenceRepo,
    reopen: (featureId) => service.reopen(featureId),
    adopt: async (environmentId, featureId) => service.adopt(environmentId, featureId),
    deleteFeature: (args) => service.remove(args),
    removeRepository: (args) =>
      service.removeRepository({
        featureId: args.featureId,
        directory: args.directory,
        force: args.force,
      }),
    meta: (featureId) => service.meta(featureId),
    setBrief: service.setBrief,
    addDecision: (args) =>
      service.addDecision({
        ...args,
        status: "draft",
        author: "agent",
      }),
    addRef: (args) => service.addRef(args.featureId, args),
    park: service.park,
    unpark: service.unpark,
    promote: (args) => service.promoteToFeature(args),
    addReferenceRepo: service.addReferenceRepo,
    getFeatureGitStatus: service.getFeatureGitStatus,
    linkedFeatureOfThread: (threadId) => {
      const snap = service.snapshot();
      const featureId = snap.threadLinks[threadId];
      if (featureId === undefined) return null;
      const feature = snap.features.find(
        (candidate) => candidate.id === featureId && candidate.state !== "archived",
      );
      return feature === undefined ? null : { featureId: feature.id, name: feature.name };
    },
    linkThread: async (featureId, threadId) => service.linkThread(threadId, featureId, "agent"),
    unlinkThread: async (threadId) => service.unlinkThread(threadId),
    listFeatureThreads: async (featureId) => {
      const snap = service.snapshot();
      const feature = snap.features.find((candidate) => candidate.id === featureId);
      if (feature === undefined) return [];
      const members = snap.members
        .filter((member) => member.featureId === featureId)
        .map((member) => ({
          member,
          normalizedPath: normalizeFeaturePath(member.path),
        }))
        .sort((a, b) => b.normalizedPath.length - a.normalizedPath.length);
      const normalizedRoot =
        feature.rootPath === null ? null : normalizeFeaturePath(feature.rootPath);
      const [liveThreads, environments] = await Promise.all([
        bb.sdk.threads.list({ archived: false, limit: 200 }),
        bb.sdk.environments.list({ limit: 500 }),
      ]);
      const envPathById = new Map(
        environments.map((env) => [
          env.id,
          typeof env.path === "string" && env.path.trim().length > 0
            ? normalizeFeaturePath(env.path)
            : null,
        ]),
      );
      const isWithin = (base: string, candidate: string) =>
        candidate === base || candidate.startsWith(`${base}/`);

      const rows: (FeatureThreadSummaryRow & { readonly rank: number; readonly updatedAt: number })[] = [];
      for (const thread of liveThreads) {
        if ("visibility" in thread && thread.visibility === "hidden") continue;
        const envId = "environmentId" in thread && typeof thread.environmentId === "string"
          ? thread.environmentId
          : null;
        const envPath = envId === null ? null : (envPathById.get(envId) ?? null);

        let origin: FeatureThreadSummaryRow["origin"] | null = null;
        let location = "";
        if (envPath !== null) {
          const matchedMember = members.find((entry) =>
            isWithin(entry.normalizedPath, envPath),
          );
          if (matchedMember !== undefined) {
            origin = "member";
            location = matchedMember.member.directory;
          } else if (normalizedRoot !== null && isWithin(normalizedRoot, envPath)) {
            origin = "root";
            location = "Feature Root";
          }
        }
        if (origin === null && envId !== null && snap.adoptions[envId] === featureId) {
          origin = "adopted";
          location = "Adopted";
        }
        if (origin === null && snap.threadLinks[thread.id] === featureId) {
          origin = "linked";
          location = "Linked";
        }
        if (origin === null) continue;

        const hasPending = Boolean(thread.hasPendingInteraction);
        const status =
          thread.status === "error"
            ? "failed"
            : hasPending
              ? "needs-you"
              : thread.status === "active" ||
                  thread.status === "starting" ||
                  thread.status === "pending"
                ? "working"
                : "idle";
        const rank =
          status === "failed"
            ? 0
            : status === "needs-you"
              ? 1
              : status === "working"
                ? 2
                : 3;
        const title =
          (typeof thread.title === "string" && thread.title.trim()) ||
          (typeof thread.titleFallback === "string" && thread.titleFallback.trim()) ||
          "Untitled";
        rows.push({
          id: thread.id,
          title,
          status,
          location,
          origin,
          parentThreadId:
            typeof thread.parentThreadId === "string" ? thread.parentThreadId : null,
          rank,
          updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt : 0,
        });
      }
      return rows
        .sort((a, b) => a.rank - b.rank || b.updatedAt - a.updatedAt)
        .slice(0, 20)
        .map(({ rank: _rank, updatedAt: _updatedAt, ...row }) => row);
    },
  };

  const spawnPort: ThreadSpawnPort = {
    locate: agentPort.locate,
    locateFeatureById: (featureId) => {
      const snap = service.snapshot();
      const feature = snap.features.find((candidate) => candidate.id === featureId);
      if (feature === undefined) return null;
      return {
        feature,
        members: snap.members.filter((member) => member.featureId === featureId),
      };
    },
    featureDispatchContext: (featureId) => {
      const snap = service.snapshot();
      const feature = snap.features.find((candidate) => candidate.id === featureId);
      if (feature === undefined) return null;
      const meta = service.meta(featureId);
      const policy = service.dispatchPolicy(featureId);
      return {
        policy,
        briefPrelude:
          buildDispatchBriefPrelude({
            featureName: feature.name,
            brief: meta.brief,
            decisions: meta.decisions,
          }) ?? "",
      };
    },
    threadPath: agentPort.threadPath,
    environment: async (environmentId) => {
      const environment = await bb.sdk.environments.get({ environmentId });
      return {
        path: environment.path ?? null,
        projectId: environment.projectId,
        hostId: environment.hostId,
      };
    },
    homeProject: async (containerPath) =>
      service.snapshot().homeProjects[normalizeFeaturePath(containerPath)] ?? null,
    resolveProject: async (nameOrId) => {
      const result = resolveSingleProject(await bb.sdk.projects.list({}), nameOrId);
      return "project" in result
        ? { id: result.project.id, name: result.project.name }
        : null;
    },
    spawn: async (args) => {
      const spawned = await bb.sdk.threads.spawn({
        projectId: args.projectId,
        prompt: args.prompt,
        origin: "plugin",
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.parentThreadId === undefined
          ? {}
          : { parentThreadId: args.parentThreadId }),
        ...(args.environment === undefined ? {} : { environment: args.environment }),
        ...(args.providerId === undefined ? {} : { providerId: args.providerId }),
        ...(args.model === undefined ? {} : { model: args.model }),
        ...(args.reasoningLevel === undefined
          ? {}
          : { reasoningLevel: args.reasoningLevel }),
      } as Parameters<typeof bb.sdk.threads.spawn>[0]);
      return spawned.id ?? null;
    },
  };

  return {
    store,
    presets,
    service,
    agentPort,
    spawnPort,
    handlers: featureHandlers({ bb, service, presets }),
  };
}
