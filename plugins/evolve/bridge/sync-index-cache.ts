import { existsSync } from "node:fs";
import path from "node:path";
import {
  isProjectEnabled,
  resolveProjectActivation,
  type ProjectActivationSettings,
} from "../lib/domain/project-activation.ts";
import {
  computeProjectIdentity,
  effectiveMemberRole,
  normalizeFsPath,
  normalizeRemoteUrl,
  type WorkspaceTopology,
} from "../lib/domain/project-identity.ts";
import {
  mapMemoryRecordToDto,
  paginatedMemoryList,
  selectTopInjectionMemories,
  summarizeEpisodicTiers,
} from "../lib/domain/memory-helpers.ts";
import type {
  EpisodicByTierDto,
  MemoryItemDto,
  ProjectSummary,
  RuleOverlayDto,
  WorkspaceMemberRecord,
  WorkflowSessionDto,
  WorktreeRecord,
} from "../lib/schemas/evolve.ts";
import type {
  createEvolveRepoStore,
  StoredProjectRow,
  StoredWorkspaceMemberRow,
} from "../server/db.ts";
import {
  inspectProjectExternalStorage,
  resolveExternalProjectRoot,
} from "./external-root.ts";
import { readRuleOverlays } from "./overlay-manager.ts";
import type { UpstreamCoreBundle } from "./upstream-loader.ts";

export interface SyncProjectSnapshot {
  readonly projectKey: string;
  readonly displayName: string;
  readonly customDisplayName: string | null;
  readonly bbProjectId: string | null;
  readonly identitySource?: ProjectSummary["identitySource"];
  readonly topology: WorkspaceTopology;
  readonly normalizedRemote: string | null;
  readonly commonDir: string | null;
  readonly evolveRoot: string;
  readonly customEvolveRoot?: string | null;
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
  readonly topicsCount?: number;
  readonly episodicByTier?: EpisodicByTierDto;
  readonly wikiCount: number;
  readonly worktrees: readonly WorktreeRecord[];
  readonly members: readonly WorkspaceMemberRecord[];
  readonly updatedAt: number;
}

export class ProjectSyncIndexCache {
  private readonly defaultStorageRoot: string | undefined;

  constructor(defaultStorageRoot?: string) {
    this.defaultStorageRoot = defaultStorageRoot;
  }

  private readonly byProjectKey = new Map<string, SyncProjectSnapshot>();
  private readonly projectKeyByEnvPath = new Map<string, string>();
  private readonly projectKeyByBbProject = new Map<string, string>();
  private readonly personalKeyByBbProject = new Map<string, string>();
  private readonly containerBbProjectIds = new Set<string>();
  private readonly projectKeyByRemote = new Map<string, string>();
  private readonly projectKeyByCommonDir = new Map<string, string>();
  private readonly worktreeByEnvPath = new Map<string, WorktreeRecord>();

  primeFromStore(store: ReturnType<typeof createEvolveRepoStore>): void {
    const projects = store.listProjects();
    const projectByKey = new Map(projects.map((p) => [p.project_key, p]));
    const countByBbProject = new Map<string, number>();
    for (const proj of projects) {
      if (!proj.bb_project_id) continue;
      countByBbProject.set(
        proj.bb_project_id,
        (countByBbProject.get(proj.bb_project_id) ?? 0) + 1,
      );
      if (
        proj.identity_source === "directory" ||
        (proj.workspace_topology ?? "single-repo") === "composite-workspace"
      ) {
        this.containerBbProjectIds.add(proj.bb_project_id);
      }
      if (
        proj.identity_source === "bb-project" &&
        (proj.workspace_topology ?? "single-repo") === "plain-directory"
      ) {
        this.personalKeyByBbProject.set(proj.bb_project_id, proj.project_key);
      }
    }
    for (const [bbId, count] of countByBbProject.entries()) {
      if (count > 1) {
        this.containerBbProjectIds.add(bbId);
      }
    }

    const snapshots = store.loadAllSyncSnapshots();
    for (const row of snapshots) {
      try {
        const parsed = JSON.parse(row.snapshotJson) as SyncProjectSnapshot;
        if (parsed?.projectKey) {
          const projRow = projectByKey.get(parsed.projectKey);
          this.setSnapshot({
            ...parsed,
            displayName: projRow?.custom_display_name || parsed.displayName,
            customDisplayName:
              projRow?.custom_display_name ?? parsed.customDisplayName ?? null,
            identitySource:
              projRow?.identity_source ?? parsed.identitySource ?? "directory",
            topology:
              projRow?.workspace_topology ?? parsed.topology ?? "single-repo",
            members: parsed.members ?? [],
          });
        }
      } catch {
        // Ignore corrupt cached JSON row; next project refresh rebuilds it.
      }
    }
    // Also index all known projects & worktrees even before first snapshot save.
    for (const proj of projects) {
      const topology = proj.workspace_topology ?? "single-repo";
      if (
        proj.bb_project_id &&
        topology === "single-repo" &&
        (proj.identity_source === "git-remote" ||
          proj.identity_source === "git-common-dir") &&
        !this.containerBbProjectIds.has(proj.bb_project_id)
      ) {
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
    for (const [k, v] of this.personalKeyByBbProject.entries()) {
      if (v === projectKey) this.personalKeyByBbProject.delete(k);
    }
    for (const [k, v] of this.projectKeyByRemote.entries()) {
      if (v === projectKey) this.projectKeyByRemote.delete(k);
    }
    for (const [k, v] of this.projectKeyByCommonDir.entries()) {
      if (v === projectKey) this.projectKeyByCommonDir.delete(k);
    }
  }

  markContainerBbProject(bbProjectId: string | null | undefined): void {
    if (!bbProjectId) return;
    this.containerBbProjectIds.add(bbProjectId);
    this.projectKeyByBbProject.delete(bbProjectId);
  }

  clearContainerBbProject(bbProjectId: string | null | undefined): void {
    if (!bbProjectId) return;
    this.containerBbProjectIds.delete(bbProjectId);
  }

  private setSnapshot(snapshot: SyncProjectSnapshot): void {
    this.byProjectKey.set(snapshot.projectKey, snapshot);
    const isPureSingleGitRepo =
      snapshot.topology === "single-repo" &&
      (snapshot.identitySource === "git-remote" ||
        snapshot.identitySource === "git-common-dir");
    const isPersonalPlainSpace =
      snapshot.topology === "plain-directory" &&
      snapshot.identitySource === "bb-project";

    if (snapshot.bbProjectId) {
      if (isPersonalPlainSpace) {
        this.personalKeyByBbProject.set(
          snapshot.bbProjectId,
          snapshot.projectKey,
        );
      } else if (
        snapshot.topology === "composite-workspace" ||
        snapshot.identitySource === "directory"
      ) {
        this.markContainerBbProject(snapshot.bbProjectId);
      } else if (
        isPureSingleGitRepo &&
        !this.containerBbProjectIds.has(snapshot.bbProjectId)
      ) {
        this.projectKeyByBbProject.set(
          snapshot.bbProjectId,
          snapshot.projectKey,
        );
      }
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
    readonly bbProjectKind?: "personal" | "standard" | null;
    readonly workspaceProvisionType?:
      | "managed-worktree"
      | "personal"
      | "unmanaged"
      | null;
    readonly bbProjectSourcePath?: string | null;
    readonly gitRemoteUrl?: string | null;
    readonly environmentPath?: string | null;
  }): {
    readonly snapshot: SyncProjectSnapshot | null;
    readonly worktree: WorktreeRecord | null;
  } {
    const isPersonalSpace =
      args.bbProjectKind === "personal" ||
      args.workspaceProvisionType === "personal";
    if (isPersonalSpace) {
      const mappedKey = args.bbProjectId
        ? (this.personalKeyByBbProject.get(args.bbProjectId) ??
          this.projectKeyByBbProject.get(args.bbProjectId))
        : undefined;
      if (mappedKey) {
        return {
          snapshot: this.byProjectKey.get(mappedKey) ?? null,
          worktree: null,
        };
      }
      const fallback = computeProjectIdentity({
        bbProjectId: args.bbProjectId ?? null,
        bbProjectName: args.bbProjectName ?? null,
        bbProjectKind: args.bbProjectKind ?? null,
        workspaceProvisionType: args.workspaceProvisionType ?? null,
      });
      return {
        snapshot: this.byProjectKey.get(fallback.projectKey) ?? null,
        worktree: null,
      };
    }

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

    const isKnownContainer = Boolean(
      args.bbProjectId && this.containerBbProjectIds.has(args.bbProjectId),
    );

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

    if (args.bbProjectId && !isKnownContainer) {
      const key = this.projectKeyByBbProject.get(args.bbProjectId);
      if (key) {
        const snap = this.byProjectKey.get(key) ?? null;
        if (!snap || snap.topology === "single-repo") {
          return {
            snapshot: snap,
            worktree: null,
          };
        }
      }
    }

    const fallback = computeProjectIdentity({
      bbProjectId: isKnownContainer && envPath ? null : (args.bbProjectId ?? null),
      bbProjectName: args.bbProjectName ?? null,
      bbProjectRemote: args.gitRemoteUrl ?? null,
      bbProjectSourcePath: args.bbProjectSourcePath ?? null,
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

  patchWorktreeMetadata(worktree: WorktreeRecord): void {
    const normalized = normalizeFsPath(worktree.path);
    this.projectKeyByEnvPath.set(normalized, worktree.projectKey);
    this.worktreeByEnvPath.set(normalized, worktree);
    const snapshot = this.byProjectKey.get(worktree.projectKey);
    if (!snapshot) return;
    const idx = snapshot.worktrees.findIndex(
      (w) => w.worktreeKey === worktree.worktreeKey,
    );
    const nextWorktrees =
      idx >= 0
        ? snapshot.worktrees.map((w, i) => (i === idx ? worktree : w))
        : [...snapshot.worktrees, worktree];
    this.byProjectKey.set(worktree.projectKey, {
      ...snapshot,
      worktrees: nextWorktrees,
      updatedAt: Date.now(),
    });
  }

  enrichMembers(
    memberRows: readonly StoredWorkspaceMemberRow[],
    projectByKey: ReadonlyMap<string, StoredProjectRow>,
    worktreeByKey: ReadonlyMap<string, WorktreeRecord>,
    activationSettings?: ProjectActivationSettings,
  ): WorkspaceMemberRecord[] {
    return memberRows.map((m) => {
      const memberProj = projectByKey.get(m.member_project_key);
      const memberWt = worktreeByKey.get(m.member_worktree_key);
      const effectiveRole = effectiveMemberRole(m.mount_kind, m.role_override);
      return {
        workspaceProjectKey: m.workspace_project_key,
        memberProjectKey: m.member_project_key,
        memberDisplayName:
          memberProj?.custom_display_name ||
          memberProj?.display_name ||
          m.dir_name,
        dirName: m.dir_name,
        memberPath: m.member_path,
        memberWorktreeKey: m.member_worktree_key,
        mountKind: m.mount_kind,
        roleOverride: m.role_override,
        effectiveRole,
        branch: m.branch,
        enabled: activationSettings
          ? isProjectEnabled(m.member_project_key, activationSettings)
          : true,
        isImplicitMember: memberProj?.is_implicit_member === 1,
        codegraphStatus: memberWt?.codegraphStatus ?? "unindexed",
        lastSeenAt: m.last_seen_at,
      };
    });
  }

  listProjectSummaries(
    store: ReturnType<typeof createEvolveRepoStore>,
    activationSettings?: ProjectActivationSettings,
    storageRoot?: string,
  ): ProjectSummary[] {
    const projects = store.listProjects();
    const projectByKey = new Map(projects.map((p) => [p.project_key, p]));
    const allWorktrees = store.listWorktrees();
    const worktreeByKey = new Map(allWorktrees.map((w) => [w.worktreeKey, w]));
    const worktreesByProject = new Map<string, WorktreeRecord[]>();
    for (const wt of allWorktrees) {
      const list = worktreesByProject.get(wt.projectKey) ?? [];
      list.push(wt);
      worktreesByProject.set(wt.projectKey, list);
    }
    const allMembers = store.listWorkspaceMembers();
    const membersByWorkspace = new Map<string, StoredWorkspaceMemberRow[]>();
    for (const m of allMembers) {
      const list = membersByWorkspace.get(m.workspace_project_key) ?? [];
      list.push(m);
      membersByWorkspace.set(m.workspace_project_key, list);
    }

    return projects.map((proj) => {
      const cached = this.byProjectKey.get(proj.project_key);
      const worktrees = worktreesByProject.get(proj.project_key) ?? [];
      const pendingCandidateCount = store.countPendingCandidates(proj.project_key);
      const overlays = cached?.overlays ?? readRuleOverlays(proj.evolve_root);
      const topology = proj.workspace_topology ?? cached?.topology ?? "single-repo";
      const customDisplayName = proj.custom_display_name ?? null;
      const displayName = customDisplayName || proj.display_name;
      const rawMembers = this.enrichMembers(
        membersByWorkspace.get(proj.project_key) ?? [],
        projectByKey,
        worktreeByKey,
        activationSettings,
      );
      const nonMutedExplicitMemberKeys = rawMembers
        .filter((m) => m.effectiveRole !== "muted" && !m.isImplicitMember)
        .map((m) => m.memberProjectKey);
      const activation = activationSettings
        ? resolveProjectActivation(proj.project_key, activationSettings, {
            topology,
            memberProjectKeys: nonMutedExplicitMemberKeys,
          })
        : { enabled: true, reason: "default-mode" as const };
      const members = rawMembers.map((m) =>
        m.isImplicitMember ? { ...m, enabled: activation.enabled } : m,
      );

      const customEvolveRoot = proj.custom_evolve_root ?? null;
      const effectiveStorageRoot = storageRoot ?? this.defaultStorageRoot;
      const defaultEvolveRoot = effectiveStorageRoot
        ? resolveExternalProjectRoot(effectiveStorageRoot, proj.project_key)
        : proj.evolve_root;
      const storageStatus = inspectProjectExternalStorage({
        evolveRoot: proj.evolve_root,
        defaultEvolveRoot,
        customEvolveRoot,
      });

      return {
        projectKey: proj.project_key,
        displayName,
        customDisplayName,
        bbProjectId: proj.bb_project_id,
        identitySource: proj.identity_source,
        topology,
        normalizedRemote: proj.normalized_remote,
        commonDir: proj.common_dir,
        evolveRoot: proj.evolve_root,
        customEvolveRoot,
        defaultEvolveRoot,
        storageStatus,
        memoryCount: cached?.memoryCount ?? 0,
        topicsCount: cached?.topicsCount ?? 0,
        ...(cached?.episodicByTier
          ? { episodicByTier: cached.episodicByTier }
          : {}),
        wikiCount: cached?.wikiCount ?? 0,
        overlayCount: overlays.length,
        activeOverlayCount: overlays.filter((o) => o.enabled).length,
        pendingCandidateCount,
        openSessionCount: cached?.openSessions.length ?? 0,
        worktrees,
        members,
        enabled: activation.enabled,
        isImplicitMember: proj.is_implicit_member === 1,
        activationReason: activation.reason,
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
    const memberRows = args.store.listWorkspaceMembers(proj.project_key);
    const allProjects = args.store.listProjects();
    const projectByKey = new Map(allProjects.map((p) => [p.project_key, p]));
    const worktreeByKey = new Map(
      args.store.listWorktrees().map((w) => [w.worktreeKey, w]),
    );
    const members = this.enrichMembers(memberRows, projectByKey, worktreeByKey);
    const pendingCandidatesCount = args.store.countPendingCandidates(proj.project_key);

    let memoryCount = 0;
    let topicsCount = 0;
    let episodicByTier: EpisodicByTierDto | undefined;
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
          const allActive = paginatedMemoryList(memStore, {
            status: "active",
            tier: "all",
          });
          memoryCount = allActive.length;
          episodicByTier = summarizeEpisodicTiers(allActive);
          topicsCount =
            typeof memStore.listTopics === "function"
              ? memStore.listTopics().length
              : 0;
          const mappedDtos = allActive.map((rec) => mapMemoryRecordToDto(rec));
          topConstraints = selectTopInjectionMemories(mappedDtos, 15);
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
      displayName: proj.custom_display_name || proj.display_name,
      customDisplayName: proj.custom_display_name ?? null,
      bbProjectId: proj.bb_project_id,
      identitySource: proj.identity_source,
      topology: proj.workspace_topology ?? "single-repo",
      normalizedRemote: proj.normalized_remote,
      commonDir: proj.common_dir,
      evolveRoot: proj.evolve_root,
      customEvolveRoot: proj.custom_evolve_root ?? null,
      overlays,
      topConstraints,
      wikiConstraints,
      openSessions,
      pendingCandidatesCount,
      memoryCount,
      topicsCount,
      ...(episodicByTier ? { episodicByTier } : {}),
      wikiCount,
      worktrees,
      members,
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
