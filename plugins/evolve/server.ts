import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { listSkillsFromDirectories } from "./bridge/overlay-manager.ts";
import {
  buildEvolveDynamicInstructions,
  EVOLVE_TOOL_NAMES,
  isInternalEvolveThread,
} from "./bridge/runtime-context.ts";
import type { UpstreamCoreBundle } from "./bridge/upstream-loader.ts";
import { computeProjectIdentity } from "./lib/domain/project-identity.ts";
import {
  EVOLVE_CODEGRAPH_CHANNEL,
  EVOLVE_STATE_CHANNEL,
} from "./lib/realtime-channels.ts";
import { evolveRpcContract } from "./server/contract.ts";
import { EVOLVE_MIGRATIONS } from "./server/db.ts";
import { createEvolveService } from "./server/evolve-service.ts";
import { registerEvolveToolsAndCli } from "./server/tools-and-cli.ts";

export default function register(bb: BbPluginApi): void {
  const db = bb.storage.database();
  bb.storage.migrate(db, EVOLVE_MIGRATIONS);

  const service = createEvolveService({ bb, db });
  void service.loadSettings();

  let cachedSkillNames: string[] = [
    "evolve",
    "ew-orchestrate",
    "ew-knowledge",
    "ew-knowledge-curate",
    "ew-odyssey",
    "ew-swarm",
    "ew-impeccable",
    "ew-prototype",
    "ew-skill-design",
    "workflow-evolve",
  ];

  void service.getUpstream().then((upstream) => {
    if (!upstream) return;
    const discovered = listSkillsFromDirectories({
      pluginRoot: service.pluginRoot,
      evolveRoot: null,
      upstream,
    });
    if (discovered.length > 0) {
      cachedSkillNames = discovered.map((item) => item.name);
    }
  });

  // Forward host CodeGraph progress signals into frontend realtime channel.
  service.hostClient.experimental_onSignal("codegraphProgress", ({ payload }) => {
    bb.realtime.publish(EVOLVE_CODEGRAPH_CHANNEL, payload);
  });

  bb.agents.configure((ctx) => {
    if (isInternalEvolveThread(ctx)) {
      return {
        tools: [],
        skills: [],
      };
    }

    const match = service.syncCache.lookupSync({
      bbProjectId: ctx.project.id,
      bbProjectName: ctx.project.name,
      bbProjectKind: ctx.project.kind,
      workspaceProvisionType: ctx.environment.workspaceProvisionType,
      gitRemoteUrl: ctx.project.gitRemoteUrl,
      environmentPath: ctx.environment.path,
    });

    const settings = service.getSettings();
    const candidateKey =
      match.snapshot?.projectKey ??
      computeProjectIdentity({
        bbProjectId: ctx.project.id,
        bbProjectName: ctx.project.name,
        bbProjectKind: ctx.project.kind,
        workspaceProvisionType: ctx.environment.workspaceProvisionType,
        bbProjectRemote: ctx.project.gitRemoteUrl,
        environmentPath: ctx.environment.path,
      }).projectKey;

    const envAlias = ctx.environment.name?.trim() || null;
    if (!service.isEffectiveProjectEnabled(candidateKey, settings)) {
      if (!match.snapshot) {
        queueMicrotask(() => {
          void service
            .ensureProjectRegistered({
              bbProjectId: ctx.project.id,
              bbProjectName: ctx.project.name,
              bbProjectKind: ctx.project.kind,
              workspaceProvisionType: ctx.environment.workspaceProvisionType,
              bbProjectRemote: ctx.project.gitRemoteUrl,
              environmentId: ctx.environment.id,
              environmentPath: ctx.environment.path,
              branchName: ctx.environment.branchName,
              worktreeAlias: envAlias,
              hostId: ctx.host.id,
            })
            .catch(() => {});
        });
      }
      return {
        tools: [],
        skills: [],
      };
    }

    const federatedMembers =
      match.snapshot?.topology === "composite-workspace"
        ? service.getFederatedContextInputs(match.snapshot.projectKey, settings)
        : [];
    const { instructions } = buildEvolveDynamicInstructions({
      snapshot: match.snapshot,
      projectName: ctx.project.name,
      environmentPath: ctx.environment.path,
      branchName: ctx.environment.branchName ?? match.worktree?.branch ?? null,
      worktreeAlias: envAlias ?? match.worktree?.alias ?? null,
      budgetChars: settings.contextBudgetChars,
      maxMemories: settings.maxInjectedMemories,
      federatedMembers,
    });

    // Record lightweight binding asynchronously without blocking configure().
    const matchedSnapshot = match.snapshot;
    if (matchedSnapshot) {
      queueMicrotask(() => {
        try {
          if (
            match.worktree &&
            ((match.worktree.alias ?? null) !== envAlias ||
              (ctx.environment.branchName &&
                ctx.environment.branchName !== match.worktree.branch) ||
              (!match.worktree.environmentId && ctx.environment.id))
          ) {
            const nextBranch =
              ctx.environment.branchName ?? match.worktree.branch;
            const nextEnvId =
              match.worktree.environmentId ?? ctx.environment.id;
            service.store.upsertWorktree({
              worktreeKey: match.worktree.worktreeKey,
              projectKey: match.worktree.projectKey,
              hostId: match.worktree.hostId,
              environmentId: nextEnvId,
              alias: envAlias,
              path: match.worktree.path,
              branch: nextBranch,
              isMainWorktree: match.worktree.isMainWorktree,
            });
            service.syncCache.patchWorktreeMetadata({
              ...match.worktree,
              environmentId: nextEnvId,
              alias: envAlias,
              branch: nextBranch,
            });
          }
          service.store.upsertThreadBinding({
            threadId: ctx.thread.id,
            projectKey: matchedSnapshot.projectKey,
            worktreeKey: match.worktree?.worktreeKey ?? null,
            worktreePath: ctx.environment.path,
            branch: ctx.environment.branchName ?? match.worktree?.branch ?? null,
            lastInjectedChars: instructions.length,
          });
        } catch {
          // Ignore DB close on plugin unload
        }
      });
    } else {
      // Cold-start background project registration for next turn / UI view.
      queueMicrotask(() => {
        void service
          .ensureProjectRegistered({
            bbProjectId: ctx.project.id,
            bbProjectName: ctx.project.name,
            bbProjectKind: ctx.project.kind,
            workspaceProvisionType: ctx.environment.workspaceProvisionType,
            bbProjectRemote: ctx.project.gitRemoteUrl,
            environmentId: ctx.environment.id,
            environmentPath: ctx.environment.path,
            branchName: ctx.environment.branchName,
            worktreeAlias: envAlias,
            hostId: ctx.host.id,
          })
          .catch(() => {});
      });
    }

    return {
      tools: [...EVOLVE_TOOL_NAMES],
      skills: cachedSkillNames,
      instructions,
    };
  });

  bb.rpc.register(evolveRpcContract, {
    async getDashboard() {
      const [diagnostics, settings] = await Promise.all([
        service.getDiagnostics(),
        service.loadSettings(),
        service.syncWorktreeAliasesFromBb({ maxAgeMs: 5_000 }).catch(() => 0),
      ]);
      const projects = service.syncCache.listProjectSummaries(service.store, settings);
      const totalPendingCandidates = projects.reduce(
        (sum, p) => sum + (p.enabled ? p.pendingCandidateCount : 0),
        0,
      );
      return {
        diagnostics,
        settings,
        projects,
        totalPendingCandidates,
      };
    },
    async syncBbProjects() {
      return service.syncBbProjects();
    },
    async getProjectDetail(input) {
      return service.getProjectDetail(input.projectKey);
    },
    async searchMemory(input) {
      return service.searchMemory(input);
    },
    async getMemoryDetail(input) {
      return service.getMemoryDetail(input);
    },
    async listMemoryTopics(input) {
      const topics = await service.listMemoryTopics(input.projectKey);
      return { topics };
    },
    async consolidateMemories(input) {
      return service.consolidateMemories(input);
    },
    async addMemory(input) {
      const record = await service.addMemory(input);
      return { record };
    },
    async updateMemoryStatus(input) {
      const ok = await service.updateMemoryStatus(input);
      return { ok };
    },
    async updateMemory(input) {
      const record = await service.updateMemory(input);
      return { record };
    },
    async updateMemoryClassification(input) {
      const record = await service.updateMemoryClassification(input);
      return { record };
    },
    async setMemoryTier(input) {
      const record = await service.setMemoryTier(input);
      return { record };
    },
    async recordMemoryFeedback(input) {
      return service.recordMemoryFeedback(input);
    },
    async promoteMemory(input) {
      return service.promoteMemory(input);
    },
    async resolveCandidate(input) {
      const candidate = await service.resolveCandidate(input);
      return { candidate };
    },
    async batchResolveCandidates(input) {
      return service.batchResolveCandidates(input);
    },
    async setWorkspaceMemberRole(input) {
      const members = await service.setWorkspaceMemberRole(input);
      return { members };
    },
    async renameProjectDisplayName(input) {
      const project = await service.renameProjectDisplayName(input);
      return { project };
    },
    async clearPendingCandidates(input) {
      const clearedCount = await service.clearPendingCandidates(input.projectKey);
      return { clearedCount };
    },
    async cleanupPendingBacklog(input) {
      return service.cleanupPendingBacklog(input);
    },
    async getWikiPage(input) {
      const page = await service.getWikiPage(input.projectKey, input.id);
      return { page };
    },
    async upsertWikiPage(input) {
      const pages = await service.upsertWikiPage(input);
      return { ok: true, pages };
    },
    async rebuildWikiIndex(input) {
      return service.rebuildAndLintWiki(input.projectKey);
    },
    async proposeWikiChange(input) {
      const change = await service.proposeWikiChange(input);
      return { change };
    },
    async applyWikiChange(input) {
      return service.applyWikiChange(input);
    },
    async getKnowledgeHealth(input) {
      return service.getKnowledgeHealth(input);
    },
    async resolveConflict(input) {
      const conflict = await service.resolveConflict(input);
      return { conflict };
    },
    async exportKnowledge(input) {
      return service.exportKnowledge(input);
    },
    async upsertOverlay(input) {
      return service.upsertRuleOverlay(input);
    },
    async deleteOverlay(input) {
      return service.deleteRuleOverlay(input.projectKey, input.id);
    },
    async createSession(input) {
      const session = await service.createWorkflowSession(input);
      return { session };
    },
    async completeSession(input) {
      const session = await service.completeWorkflowSession(input);
      return { session };
    },
    async quickRecallUnified(input) {
      return service.quickRecallUnified(input);
    },
    async indexCodegraph(input) {
      return service.indexCodegraph(input);
    },
    async searchCodegraph(input) {
      const hits = await service.searchCodegraph(input);
      return { hits };
    },
    async inspectCodeSymbol(input) {
      return service.inspectCodeSymbol(input);
    },
    async getCodegraphOverview(input) {
      return service.getCodegraphOverview(input);
    },
    async cleanCodegraph(input) {
      const removedCount = await service.cleanCodegraph(input);
      return { removedCount };
    },
    async getThreadContext(input) {
      return service.getThreadContextSnapshot(input);
    },
    async triggerCloseout(input) {
      const res = await service.handleThreadIdleOrArchived({
        threadId: input.threadId,
        trigger: "manual",
        forceModel: input.forceModel,
      });
      if (!res) {
        throw new Error(`Unable to run Closeout capture on thread ${input.threadId}`);
      }
      return res;
    },
    async updateSettings(input) {
      return service.updateSettings(input);
    },
    async setProjectActivation(input) {
      return service.setProjectActivation(input);
    },
    async batchSetProjectActivation(input) {
      return service.batchSetProjectActivation(input);
    },
    async setupNativeRuntime(input) {
      return service.setupNativeRuntime(input.hostId);
    },
    async setProjectStorageRoot(input) {
      return service.setProjectStorageRoot(input);
    },
    async spawnGovernanceThread(input) {
      return service.spawnGovernanceThread(input);
    },
    async testExtractorModel(input) {
      return service.testExtractorModel(input);
    },
    async getWorkflowSessionDetail(input) {
      return service.getWorkflowSessionDetail(input);
    },
    async readWorkflowArtifact(input) {
      return service.readWorkflowArtifact(input);
    },
    async translateArtifactText(input) {
      return service.translateArtifactText(input);
    },
    async inspectSkillLearnings(input) {
      return service.inspectSkillLearnings(input);
    },
    async simulateContextGate(input) {
      return service.simulateContextGate(input);
    },
  });

  const handleThreadStart = async ({
    thread,
  }: {
    thread: { id: string; projectId: string; environmentId: string | null };
  }) => {
    try {
      const [project, env] = await Promise.all([
        bb.sdk.projects.get({ projectId: thread.projectId }).catch(() => null),
        thread.environmentId
          ? bb.sdk.environments.get({ environmentId: thread.environmentId }).catch(() => null)
          : Promise.resolve(null),
      ]);
      const sourceMatch =
        project?.sources?.find((s) => s.hostId === env?.hostId) ??
        project?.sources?.find((s) => s.isDefault) ??
        project?.sources?.[0];
      const cached = service.syncCache.lookupSync({
        bbProjectId: project?.id ?? thread.projectId,
        bbProjectName: project?.name ?? null,
        bbProjectKind: project?.kind ?? null,
        workspaceProvisionType: env?.workspaceProvisionType ?? null,
        bbProjectSourcePath: sourceMatch?.path ?? null,
        gitRemoteUrl: project?.gitRemoteUrl ?? null,
        environmentPath: env?.path ?? null,
      });
      const isPersonalEnv =
        project?.kind === "personal" || env?.workspaceProvisionType === "personal";
      const envAlias = env ? env.name?.trim() || null : undefined;
      const envBranch = env?.branchName ?? null;
      if (cached.snapshot && (isPersonalEnv || !env?.path || cached.worktree)) {
        if (
          cached.worktree &&
          env &&
          ((cached.worktree.alias ?? null) !== (envAlias ?? null) ||
            (envBranch && envBranch !== cached.worktree.branch) ||
            (!cached.worktree.environmentId && env.id))
        ) {
          const nextBranch = envBranch ?? cached.worktree.branch;
          const nextEnvId = cached.worktree.environmentId ?? env.id;
          service.store.upsertWorktree({
            worktreeKey: cached.worktree.worktreeKey,
            projectKey: cached.worktree.projectKey,
            hostId: cached.worktree.hostId,
            environmentId: nextEnvId,
            alias: envAlias,
            path: cached.worktree.path,
            branch: nextBranch,
            isMainWorktree: cached.worktree.isMainWorktree,
          });
          service.syncCache.patchWorktreeMetadata({
            ...cached.worktree,
            environmentId: nextEnvId,
            alias: envAlias ?? null,
            branch: nextBranch,
          });
        }
        service.store.upsertThreadBinding({
          threadId: thread.id,
          projectKey: cached.snapshot.projectKey,
          worktreeKey: cached.worktree?.worktreeKey ?? null,
          worktreePath: env?.path ?? null,
          branch: envBranch ?? cached.worktree?.branch ?? null,
        });
        return;
      }
      const reg = await service.ensureProjectRegistered({
        bbProjectId: project?.id ?? thread.projectId,
        bbProjectName: project?.name ?? null,
        bbProjectKind: project?.kind ?? null,
        workspaceProvisionType: env?.workspaceProvisionType ?? null,
        bbProjectRemote: project?.gitRemoteUrl ?? null,
        bbProjectSourcePath: sourceMatch?.path ?? null,
        environmentId: env?.id ?? thread.environmentId,
        environmentPath: env?.path ?? null,
        branchName: envBranch,
        worktreeAlias: envAlias,
        hostId: env?.hostId ?? null,
      });
      const refreshed = service.syncCache.lookupSync({
        bbProjectId: project?.id ?? thread.projectId,
        bbProjectName: project?.name ?? null,
        bbProjectKind: project?.kind ?? null,
        workspaceProvisionType: env?.workspaceProvisionType ?? null,
        bbProjectSourcePath: sourceMatch?.path ?? null,
        gitRemoteUrl: project?.gitRemoteUrl ?? null,
        environmentPath: env?.path ?? null,
      });
      service.store.upsertThreadBinding({
        threadId: thread.id,
        projectKey: reg.projectKey,
        worktreeKey: reg.worktreeKey,
        worktreePath: env?.path ?? null,
        branch: refreshed.worktree?.branch ?? envBranch,
      });
      bb.realtime.publish(EVOLVE_STATE_CHANNEL, { projectKey: reg.projectKey });
    } catch {
      // Non-fatal lifecycle tracking
    }
  };

  bb.events.on("thread.created", ({ thread }) => {
    void handleThreadStart({ thread });
  });
  bb.events.on("thread.active", ({ thread }) => {
    void handleThreadStart({ thread });
  });
  bb.events.on("thread.idle", ({ thread }) => {
    void service
      .handleThreadIdleOrArchived({ threadId: thread.id, trigger: "thread.idle" })
      .catch(() => {});
  });
  bb.events.on("thread.archived", ({ thread }) => {
    void service
      .handleThreadIdleOrArchived({
        threadId: thread.id,
        trigger: "thread.archived",
      })
      .catch(() => {});
  });
  bb.events.on("experimental_environment.removed", ({ removal }) => {
    void service.handleEnvironmentRemoved(removal.environmentId).catch(() => {});
  });

  registerEvolveToolsAndCli(bb, service);

  // Initial background sync once server starts so left panel & agent context are warm.
  setTimeout(() => {
    void service.syncBbProjects().catch((error) => {
      bb.log.warn(
        `Initial Evolve BB project sync deferred: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }, 1500).unref?.();
}

export type { UpstreamCoreBundle };
