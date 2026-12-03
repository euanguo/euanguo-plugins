import { existsSync } from "node:fs";
import path from "node:path";
import {
  isProjectEnabled,
  type ProjectActivationSettings,
} from "../lib/domain/project-activation.ts";
import {
  computeProjectIdentity,
  normalizeFsPath,
  normalizeRemoteUrl,
} from "../lib/domain/project-identity.ts";
import type {
  MemoryItemDto,
  ProjectSummary,
  RuleOverlayDto,
  WorkflowSessionDto,
  WorktreeRecord,
} from "../lib/schemas/evolve.ts";
import type { createEvolveRepoStore } from "../server/db.ts";
import { readRuleOverlays } from "./overlay-manager.ts";
import type { UpstreamCoreBundle } from "./upstream-loader.ts";

export interface SyncProjectSnapshot {
  readonly projectKey: string;
  readonly displayName: string;
  readonly bbProjectId: string | null;
  readonly normalizedRemote: string | null;
  readonly commonDir: string | null;
  readonly evolveRoot: string;
  readonly overlays: readonly RuleOverlayDto[];
  readonly topConstraints: readonly MemoryItemDto[];
  readonly wikiConstraints: readonly {
    readonly id: string;
    readonly title: string;
    readonly snippet: string;
  }[];
  readonly openSessions: readonly {
    readonly id: string;
    readonly objective: string;
    readonly continuationAction: string | null;
  }[];
  readonly pendingCandidatesCount: number;
  readonly memoryCount: number;
  readonly wikiCount: number;
  readonly worktrees: readonly WorktreeRecord[];
  readonly updatedAt: number;
}

export class ProjectSyncIndexCache {
  private readonly byProjectKey = new Map<string, SyncProjectSnapshot>();
  private readonly projectKeyByEnvPath = new Map<string, string>();
  private readonly projectKeyByBbProject = new Map<string, string>();
  private readonly projectKeyByRemote = new Map<string, string>();
  private readonly projectKeyByCommonDir = new Map<string, string>();
  private readonly worktreeByEnvPath = new Map<string, WorktreeRecord>();

  primeFromStore(store: ReturnType<typeof createEvolveRepoStore>): void {
    const snapshots = store.loadAllSyncSnapshots();
    for (const row of snapshots) {
      try {
        const parsed = JSON.parse(row.snapshotJson) as SyncProjectSnapshot;
        if (parsed?.projectKey) {
          this.setSnapshot(parsed);
        }
      } catch {
        // Ignore corrupt cached JSON row; next project refresh rebuilds it.
      }
    }
    // Also index all known projects & worktrees even before first snapshot save.
    for (const proj of store.listProjects()) {
      if (proj.bb_project_id) {
        this.projectKeyByBbProject.set(proj.bb_project_id, proj.project_key);
      }
      if (proj.normalized_remote) {
        this.projectKeyByRemote.set(proj.normalized_remote, proj.project_key);
      }
      if (proj.common_dir) {
        this.projectKeyByCommonDir.set(
          normalizeFsPath(proj.common_dir),
          proj.project_key,
        );
      }
    }
    for (const wt of store.listWorktrees()) {
      const normalized = normalizeFsPath(wt.path);
      this.projectKeyByEnvPath.set(normalized, wt.projectKey);
      this.worktreeByEnvPath.set(normalized, wt);
    }
  }

  removeProject(projectKey: string): void {
    this.byProjectKey.delete(projectKey);
    for (const [k, v] of this.projectKeyByEnvPath.entries()) {
      if (v === projectKey) {
        this.projectKeyByEnvPath.delete(k);
        this.worktreeByEnvPath.delete(k);
      }
    }
    for (const [k, v] of this.projectKeyByBbProject.entries()) {
      if (v === projectKey) this.projectKeyByBbProject.delete(k);
    }
    for (const [k, v] of this.projectKeyByRemote.entries()) {
      if (v === projectKey) this.projectKeyByRemote.delete(k);
    }
    for (const [k, v] of this.projectKeyByCommonDir.entries()) {
      if (v === projectKey) this.projectKeyByCommonDir.delete(k);
    }
  }

  private setSnapshot(snapshot: SyncProjectSnapshot): void {
    this.byProjectKey.set(snapshot.projectKey, snapshot);
    if (snapshot.bbProjectId) {
      this.projectKeyByBbProject.set(snapshot.bbProjectId, snapshot.projectKey);
    }
    if (snapshot.normalizedRemote) {
      this.projectKeyByRemote.set(snapshot.normalizedRemote, snapshot.projectKey);
    }
    if (snapshot.commonDir) {
      this.projectKeyByCommonDir.set(
        normalizeFsPath(snapshot.commonDir),
        snapshot.projectKey,
      );
    }
    for (const wt of snapshot.worktrees) {
      const normalized = normalizeFsPath(wt.path);
      this.projectKeyByEnvPath.set(normalized, snapshot.projectKey);
      this.worktreeByEnvPath.set(normalized, wt);
    }
  }

  lookupSync(args: {
    readonly bbProjectId?: string | null;
    readonly bbProjectName?: string | null;
    readonly gitRemoteUrl?: string | null;
    readonly environmentPath?: string | null;
  }): {
    readonly snapshot: SyncProjectSnapshot | null;
    readonly worktree: WorktreeRecord | null;
  } {
    const envPath = args.environmentPath
      ? normalizeFsPath(args.environmentPath)
      : null;
    if (envPath) {
      const wt = this.worktreeByEnvPath.get(envPath) ?? null;
      const key = this.projectKeyByEnvPath.get(envPath);
      if (key) {
        return {
          snapshot: this.byProjectKey.get(key) ?? null,
          worktree: wt,
        };
      }
    }

    const remote = normalizeRemoteUrl(args.gitRemoteUrl);
    if (remote) {
      const key = this.projectKeyByRemote.get(remote);
      if (key) {
        return {
          snapshot: this.byProjectKey.get(key) ?? null,
          worktree: null,
        };
      }
    }

    if (args.bbProjectId) {
      const key = this.projectKeyByBbProject.get(args.bbProjectId);
      if (key) {
        return {
          snapshot: this.byProjectKey.get(key) ?? null,
          worktree: null,
        };
      }
    }

    const fallback = computeProjectIdentity({
      bbProjectId: args.bbProjectId ?? null,
      bbProjectName: args.bbProjectName ?? null,
      bbProjectRemote: args.gitRemoteUrl ?? null,
      environmentPath: args.environmentPath ?? null,
    });
    return {
      snapshot: this.byProjectKey.get(fallback.projectKey) ?? null,
      worktree: null,
    };
  }

  getSnapshot(projectKey: string): SyncProjectSnapshot | null {
    return this.byProjectKey.get(projectKey) ?? null;
  }

  listProjectSummaries(
    store: ReturnType<typeof createEvolveRepoStore>,
    activationSettings?: ProjectActivationSettings,
  ): ProjectSummary[] {
    const projects = store.listProjects();
    return projects.map((proj) => {
      const cached = this.byProjectKey.get(proj.project_key);
      const worktrees = store.listWorktrees(proj.project_key);
      const pendingCandidateCount = store.countPendingCandidates(proj.project_key);
      const overlays = cached?.overlays ?? readRuleOverlays(proj.evolve_root);
      return {
        projectKey: proj.project_key,
        displayName: proj.display_name,
        bbProjectId: proj.bb_project_id,
        identitySource: proj.identity_source,
        normalizedRemote: proj.normalized_remote,
        commonDir: proj.common_dir,
        evolveRoot: proj.evolve_root,
        memoryCount: cached?.memoryCount ?? 0,
        wikiCount: cached?.wikiCount ?? 0,
        overlayCount: overlays.length,
        activeOverlayCount: overlays.filter((o) => o.enabled).length,
        pendingCandidateCount,
        openSessionCount: cached?.openSessions.length ?? 0,
        worktrees,
        enabled: activationSettings
          ? isProjectEnabled(proj.project_key, activationSettings)
          : true,
        updatedAt: Math.max(proj.updated_at, cached?.updatedAt ?? 0),
      };
    });
  }

  refreshProject(args: {
    readonly projectKey: string;
    readonly store: ReturnType<typeof createEvolveRepoStore>;
    readonly upstream: UpstreamCoreBundle | null;
  }): SyncProjectSnapshot | null {
    const proj = args.store.getProject(args.projectKey);
    if (!proj) return null;

    const overlays = readRuleOverlays(proj.evolve_root);
    const worktrees = args.store.listWorktrees(proj.project_key);
    const pendingCandidatesCount = args.store.countPendingCandidates(proj.project_key);

    let memoryCount = 0;
    let topConstraints: MemoryItemDto[] = [];
    let wikiCount = 0;
    let wikiConstraints: Array<{ id: string; title: string; snippet: string }> = [];
    let openSessions: Array<{
      id: string;
      objective: string;
      continuationAction: string | null;
    }> = [];

    if (args.upstream && existsSync(proj.evolve_root)) {
      const memPath = args.upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (existsSync(memPath)) {
        const memStore = new args.upstream.memory.MemoryStore(memPath, {
          readOnly: true,
        });
        try {
          const all = memStore.list({ status: "active", limit: 100 });
          memoryCount = all.results.length;
          topConstraints = all.results.slice(0, 15).map((rec) => ({
            id: rec.id,
            content: rec.content,
            type: rec.type,
            scene: rec.scene,
            session: rec.session,
            priority: rec.priority,
            status: rec.status,
            sourceMessageIds: rec.sourceMessageIds,
            createdAt: rec.createdAt,
            updatedAt: rec.updatedAt,
            version: rec.version,
          }));
        } finally {
          memStore.close();
        }
      }

      if (existsSync(path.join(proj.evolve_root, "wiki", "purpose.md"))) {
        const pages = args.upstream.wiki.readWikiPages(proj.evolve_root, true);
        wikiCount = pages.length;
        const wiki = new args.upstream.wiki.Wiki(proj.evolve_root);
        if (wiki.hasWiki()) {
          wikiConstraints = wiki
            .constraints()
            .slice(0, 8)
            .map((p) => ({
              id: p.id,
              title: p.title,
              snippet: p.snippet || p.body.slice(0, 240),
            }));
        }
      }

      const wfDb = args.upstream.workflowRuntime?.workflowDbPath(proj.evolve_root);
      if (wfDb && existsSync(wfDb) && args.upstream.workflowRuntime) {
        const wfStore = new args.upstream.workflowRuntime.WorkflowStore(
          proj.evolve_root,
        );
        try {
          openSessions = wfStore
            .list({ status: "open" })
            .slice(0, 5)
            .map((sess) => ({
              id: sess.id,
              objective: sess.objective,
              continuationAction: sess.continuation?.action ?? null,
            }));
        } finally {
          wfStore.close();
        }
      }
    }

    const snapshot: SyncProjectSnapshot = {
      projectKey: proj.project_key,
      displayName: proj.display_name,
      bbProjectId: proj.bb_project_id,
      normalizedRemote: proj.normalized_remote,
      commonDir: proj.common_dir,
      evolveRoot: proj.evolve_root,
      overlays,
      topConstraints,
      wikiConstraints,
      openSessions,
      pendingCandidatesCount,
      memoryCount,
      wikiCount,
      worktrees,
      updatedAt: Date.now(),
    };

    this.setSnapshot(snapshot);
    args.store.saveSyncSnapshot(proj.project_key, JSON.stringify(snapshot));
    return snapshot;
  }
}

export function mapWorkflowSessionDto(session: {
  readonly id: string;
  readonly objective: string;
  readonly definition_of_done: string;
  readonly status: "open" | "completed" | "failed" | "aborted" | string;
  readonly revision: number;
  readonly created_at: string;
  readonly completed_at?: string | null;
  readonly continuation?: { readonly action?: string | null } | null;
  readonly steps: ReadonlyArray<{
    readonly id: string;
    readonly command: string;
    readonly status: string;
    readonly run_id?: string | null;
  }>;
  readonly runs: ReadonlyArray<unknown>;
}): WorkflowSessionDto {
  return {
    id: session.id,
    objective: session.objective,
    definitionOfDone: session.definition_of_done,
    status: session.status as WorkflowSessionDto["status"],
    revision: session.revision,
    createdAt: session.created_at,
    completedAt: session.completed_at ?? null,
    continuationAction: session.continuation?.action ?? null,
    steps: session.steps.map((step) => ({
      id: step.id,
      command: step.command,
      status: step.status,
      runId: step.run_id ?? null,
    })),
    runCount: session.runs.length,
  };
}
