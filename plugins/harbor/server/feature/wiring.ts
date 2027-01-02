/**
 * The feature half of the server's assembly, in one place.
 *
 * Features need stores, a host client and the project-source lookup, and the
 * agent tools need the same service the RPC uses. Keeping the assembly here
 * keeps the entry point about what it is for: the order things are created and
 * the one call that registers them.
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type Database from "better-sqlite3";

import { resolveSingleProject } from "../../lib/agent/resolve-projects.ts";
import type { SidebarIndex } from "../../lib/agent/index-cache.ts";
import type {
  FeatureAgentPort,
  FeatureThreadSummaryRow,
} from "../../lib/agent/tools-features.ts";
import type { ThreadSpawnPort } from "../../lib/agent/tools-spawn.ts";
import { resolveFeatureThreadMemberships } from "../../lib/domain/feature-membership.ts";
import { buildDispatchBriefPrelude } from "../../lib/domain/feature-meta.ts";
import { normalizeFeaturePath } from "../../lib/domain/features.ts";
import { createFeatureDispatchStore } from "../../lib/stores/feature-dispatch-store.ts";
import { createFeatureMetaStore } from "../../lib/stores/feature-meta-store.ts";
import { createFeatureStateStore } from "../../lib/stores/feature-state-store.ts";
import { createFeaturePresetStore } from "../../lib/stores/feature-preset-store.ts";
import { createFeatureRepository } from "../../lib/stores/feature-repository.ts";
import { createFeatureStore } from "../../lib/stores/feature-store.ts";
import type { createLifecycleService } from "../lifecycle-service.ts";
import { featureHandlers } from "../rpc/features.ts";
import {
  resolveSpawnEnvironment,
  type SpawnEnvironmentArg,
} from "../resolve-spawn-environment.ts";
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
  readonly getSidebarIndex?: () => SidebarIndex | null;
  readonly refreshSidebarIndex?: (options?: {
    readonly afterWrite?: boolean;
  }) => Promise<unknown>;
  readonly onFeatureArchived?: (featureId: string) => void;
  readonly onFeatureDeleted?: (featureId: string) => void;
}) {
  const {
    db,
    bb,
    worktreeHost,
    projectSource,
    getSidebarIndex,
    refreshSidebarIndex,
    onFeatureArchived,
    onFeatureDeleted,
  } = input;
  const store = createFeatureStore(db);
  const metaStore = createFeatureMetaStore(db);
  const stateStore = createFeatureStateStore(db);
  const dispatchStore = createFeatureDispatchStore(db);
  const presets = createFeaturePresetStore(db);
  const repository = createFeatureRepository(
    db,
    metaStore,
    undefined,
    store,
    dispatchStore,
  );
  const rawService = createFeatureService({
    bb,
    store,
    metaStore,
    stateStore,
    dispatchStore,
    repository,
    host: worktreeHost,
    projectSource,
  });
  const service: typeof rawService = {
    ...rawService,
    finish: async (...args) => {
      const result = await rawService.finish(...args);
      onFeatureArchived?.(args[0]);
      return result;
    },
    remove: async (args) => {
      const result = await rawService.remove(args);
      if (result.leftovers.length === 0) {
        onFeatureDeleted?.(args.featureId);
      }
      return result;
    },
  };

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

  const threadLocation = async (
    threadId: string,
  ): Promise<{ readonly path: string | null; readonly environmentId: string | null }> => {
    const thread = await bb.sdk.threads.get({ threadId });
    const environmentId =
      "environmentId" in thread && typeof thread.environmentId === "string"
        ? thread.environmentId
        : null;
    if (environmentId === null) return { path: null, environmentId: null };
    const environment = await bb.sdk.environments.get({ environmentId }).catch(() => null);
    return { path: environment?.path ?? null, environmentId };
  };

  const agentPort: FeatureAgentPort = {
    locate: service.locate,
    locateForThread: service.locateForThread,
    features: () => service.snapshot().features,
    membersOf: (featureId) =>
      service.snapshot().members.filter((member) => member.featureId === featureId),
    refLinks: () => service.snapshot().refLinks,
    threadLocation,
    projects: async () =>
      (await bb.sdk.projects.list({})).map((project) => ({ id: project.id, name: project.name })),
    refresh: service.refresh,
    publishChanges: service.publishChanges,
    create: ({ name, slug, draft, repositories, role }) =>
      service.create({
        ...(name === undefined ? {} : { name }),
        ...(slug === undefined ? {} : { slug }),
        ...(draft === undefined ? {} : { draft }),
        repositories: repositories.map((projectId) => ({
          projectId,
          branch: null,
          ...(role === undefined ? {} : { role }),
        })),
      }),
    materialize: service.materialize,
    updateSlug: service.updateSlug,
    addRepositories: service.addRepositories,
    rename: service.rename,
    renameMemberBranch: service.renameMemberBranch,
    upgradeReferenceRepo: service.upgradeReferenceRepo,
    survey: (featureId, options) => service.survey(featureId, options),
    finish: (featureId, acknowledged, options) => service.finish(featureId, acknowledged, options),
    reopen: (featureId, options) => service.reopen(featureId, options),
    adopt: async ({ environmentId, featureId }) =>
      service.adopt({ environmentId, featureId }),
    deleteFeature: (args) => service.remove(args),
    removeRepository: (args) =>
      service.removeRepository({
        featureId: args.featureId,
        directory: args.directory,
        force: args.force,
      }),
    meta: (featureId) => service.meta(featureId),
    dispatchPolicy: (featureId) => service.dispatchPolicy(featureId),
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
    state: {
      notes: (featureId, limit) => service.notes(featureId, limit),
      addNote: (input) => service.addNote({ ...input, actor: "agent" }),
      questions: (featureId) => service.questions(featureId),
      askQuestion: (input) => service.askQuestion({ ...input, actor: "agent" }),
      tasks: (featureId) => service.tasks(featureId),
      proposePlan: (featureId, tasks) => {
        try {
          return service.proposePlan(featureId, tasks, "agent");
        } catch {
          return null;
        }
      },
      stateVersion: (featureId) => service.stateVersion(featureId),
      eventsSince: (featureId, sinceVersion) => service.eventsSince(featureId, sinceVersion),
      intentOf: (threadId) => service.intentOf(threadId),
      recordIntent: (input) => service.recordIntent(input),
      inbox: () => service.inbox(),
    },
    linkThread: async ({ featureId, threadId }, options) =>
      service.linkThread({ featureId, threadId, linkedBy: "agent" }, options),
    unlinkThread: async (threadId, options) => service.unlinkThread(threadId, options),
    listFeatureThreads: async (featureId) => {
      const snap = service.snapshot();
      const feature = snap.features.find((candidate) => candidate.id === featureId);
      if (feature === undefined) return [];
      const [liveThreads, environments] = await Promise.all([
        bb.sdk.threads.list({ archived: false, limit: 200 }),
        bb.sdk.environments.list({ limit: 500 }),
      ]);
      const envPathById = new Map(
        environments.map((env) => [
          env.id,
          typeof env.path === "string" && env.path.trim().length > 0 ? env.path : null,
        ]),
      );

      const memberships = resolveFeatureThreadMemberships({
        feature,
        members: snap.members,
        adoptions: snap.adoptions,
        threadLinks: snap.threadLinks,
        threads: liveThreads.map((thread) => {
          const envId =
            "environmentId" in thread && typeof thread.environmentId === "string"
              ? thread.environmentId
              : null;
          return {
            id: thread.id,
            parentThreadId:
              typeof thread.parentThreadId === "string" ? thread.parentThreadId : null,
            environmentId: envId,
            environmentPath: envId === null ? null : (envPathById.get(envId) ?? null),
            isHidden: "visibility" in thread && thread.visibility === "hidden",
          };
        }),
      });

      const rows: (FeatureThreadSummaryRow & {
        readonly rank: number;
        readonly updatedAt: number;
      })[] = [];
      for (const thread of liveThreads) {
        const membership = memberships.get(thread.id);
        if (membership === undefined) continue;

        const hasPending = Boolean(thread.hasPendingInteraction);
        const isUnread = "isUnread" in thread && Boolean(thread.isUnread);
        const status =
          thread.status === "error"
            ? "failed"
            : hasPending
              ? "needs-you"
              : thread.status === "active" ||
                  thread.status === "starting" ||
                  thread.status === "pending"
                ? "working"
                : isUnread
                  ? "unread"
                  : "idle";
        const rank =
          status === "failed"
            ? 0
            : status === "needs-you"
              ? 1
              : status === "working"
                ? 2
                : status === "unread"
                  ? 3
                  : 4;
        const location =
          membership.origin === "member"
            ? (membership.directory ?? "Repository")
            : membership.origin === "root"
              ? "Feature Root"
              : membership.origin === "adopted"
                ? "Adopted"
                : "Linked";
        const title =
          (typeof thread.title === "string" && thread.title.trim()) ||
          (typeof thread.titleFallback === "string" && thread.titleFallback.trim()) ||
          "Untitled";
        rows.push({
          id: thread.id,
          title,
          status,
          location,
          origin: membership.origin,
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
    locateForThread: agentPort.locateForThread,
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
    dispatchFeatureThread: (args) => service.dispatchThread(args),
    threadLocation,
    environment: async (environmentId) => {
      const environment = await bb.sdk.environments
        .get({ environmentId })
        .catch(() => null);
      if (environment === null) return null;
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
      const resolved = await resolveSpawnEnvironment({
        bb,
        projectId: args.projectId,
        environment: args.environment as SpawnEnvironmentArg | undefined,
        index: getSidebarIndex?.() ?? null,
        ownershipMode: "claimed",
      });
      const spawned = await bb.sdk.threads.spawn({
        projectId: args.projectId,
        prompt: args.prompt,
        origin: "plugin",
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.parentThreadId === undefined
          ? {}
          : { parentThreadId: args.parentThreadId }),
        ...(args.parentNotifications === undefined
          ? {}
          : { parentNotifications: args.parentNotifications }),
        ...(resolved.environment === undefined
          ? {}
          : { environment: resolved.environment }),
        ...(args.providerId === undefined ? {} : { providerId: args.providerId }),
        ...(args.model === undefined ? {} : { model: args.model }),
        ...(args.reasoningLevel === undefined
          ? {}
          : { reasoningLevel: args.reasoningLevel }),
      } as Parameters<typeof bb.sdk.threads.spawn>[0]);
      if (resolved.mayCreateEnvironment) {
        void refreshSidebarIndex?.({ afterWrite: true });
      }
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
