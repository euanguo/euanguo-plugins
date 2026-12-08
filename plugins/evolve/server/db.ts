import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type {
  MemberMountKind,
  WorkspaceMemberRole,
  WorkspaceTopology,
} from "../lib/domain/project-identity.ts";
import type {
  CandidateItemDto,
  CaptureRecordDto,
  ProjectSummary,
  WorktreeRecord,
} from "../lib/schemas/evolve.ts";

export type SqlDatabase = ReturnType<BbPluginApi["storage"]["database"]>;

export const EVOLVE_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS evolve_projects (
     project_key       TEXT PRIMARY KEY,
     display_name      TEXT NOT NULL,
     bb_project_id     TEXT,
     identity_source   TEXT NOT NULL,
     normalized_remote TEXT,
     common_dir        TEXT,
     evolve_root       TEXT NOT NULL,
     updated_at        INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS evolve_worktrees (
     worktree_key          TEXT PRIMARY KEY,
     project_key           TEXT NOT NULL,
     host_id               TEXT NOT NULL,
     environment_id        TEXT,
     path                  TEXT NOT NULL,
     branch                TEXT,
     is_main               INTEGER NOT NULL,
     last_seen_at          INTEGER NOT NULL,
     codegraph_status      TEXT NOT NULL DEFAULT 'unindexed',
     codegraph_node_count  INTEGER NOT NULL DEFAULT 0,
     codegraph_edge_count  INTEGER NOT NULL DEFAULT 0,
     codegraph_file_count  INTEGER NOT NULL DEFAULT 0,
     codegraph_updated_at  INTEGER,
     codegraph_error       TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS evolve_candidates (
     id           TEXT PRIMARY KEY,
     project_key  TEXT NOT NULL,
     worktree_key TEXT,
     thread_id    TEXT,
     source       TEXT NOT NULL,
     kind         TEXT NOT NULL,
     title        TEXT NOT NULL,
     content      TEXT NOT NULL,
     evidence     TEXT,
     status       TEXT NOT NULL DEFAULT 'pending',
     created_at   INTEGER NOT NULL,
     resolved_at  INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS evolve_captures (
     id                   TEXT PRIMARY KEY,
     project_key          TEXT NOT NULL,
     worktree_key         TEXT,
     thread_id            TEXT NOT NULL,
     thread_title         TEXT,
     trigger              TEXT NOT NULL,
     dirty_files_count    INTEGER NOT NULL DEFAULT 0,
     summary              TEXT NOT NULL,
     extracted_with_model INTEGER NOT NULL DEFAULT 0,
     candidate_count      INTEGER NOT NULL DEFAULT 0,
     created_at           INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS evolve_thread_bindings (
     thread_id           TEXT PRIMARY KEY,
     project_key         TEXT NOT NULL,
     worktree_key        TEXT,
     worktree_path       TEXT,
     branch              TEXT,
     session_id          TEXT,
     last_injected_chars INTEGER NOT NULL DEFAULT 0,
     updated_at          INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS evolve_sync_snapshots (
     project_key   TEXT PRIMARY KEY,
     snapshot_json TEXT NOT NULL,
     updated_at    INTEGER NOT NULL
   )`,
  `ALTER TABLE evolve_projects ADD COLUMN workspace_topology TEXT NOT NULL DEFAULT 'single-repo'`,
  `ALTER TABLE evolve_projects ADD COLUMN custom_display_name TEXT`,
  `CREATE TABLE IF NOT EXISTS evolve_workspace_members (
     workspace_project_key TEXT NOT NULL,
     member_project_key    TEXT NOT NULL,
     dir_name              TEXT NOT NULL,
     member_path           TEXT NOT NULL,
     member_worktree_key   TEXT NOT NULL,
     mount_kind            TEXT NOT NULL,
     role_override         TEXT,
     branch                TEXT,
     last_seen_at          INTEGER NOT NULL,
     PRIMARY KEY (workspace_project_key, dir_name)
   )`,
  `ALTER TABLE evolve_candidates ADD COLUMN suggested_target_project_key TEXT`,
  `ALTER TABLE evolve_projects ADD COLUMN is_implicit_member INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE evolve_thread_bindings ADD COLUMN last_harvested_message_id TEXT`,
  `ALTER TABLE evolve_thread_bindings ADD COLUMN last_harvested_message_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE evolve_thread_bindings ADD COLUMN last_harvested_at INTEGER`,
  `ALTER TABLE evolve_projects ADD COLUMN custom_evolve_root TEXT`,
];

export interface StoredProjectRow {
  readonly project_key: string;
  readonly display_name: string;
  readonly custom_display_name?: string | null;
  readonly bb_project_id: string | null;
  readonly identity_source: ProjectSummary["identitySource"];
  readonly workspace_topology?: WorkspaceTopology;
  readonly is_implicit_member?: number;
  readonly normalized_remote: string | null;
  readonly common_dir: string | null;
  readonly evolve_root: string;
  readonly custom_evolve_root?: string | null;
  readonly updated_at: number;
}

export interface StoredWorkspaceMemberRow {
  readonly workspace_project_key: string;
  readonly member_project_key: string;
  readonly dir_name: string;
  readonly member_path: string;
  readonly member_worktree_key: string;
  readonly mount_kind: MemberMountKind;
  readonly role_override: WorkspaceMemberRole | null;
  readonly branch: string | null;
  readonly last_seen_at: number;
}

export interface StoredWorktreeRow {
  readonly worktree_key: string;
  readonly project_key: string;
  readonly host_id: string;
  readonly environment_id: string | null;
  readonly path: string;
  readonly branch: string | null;
  readonly is_main: number;
  readonly last_seen_at: number;
  readonly codegraph_status: WorktreeRecord["codegraphStatus"];
  readonly codegraph_node_count: number;
  readonly codegraph_edge_count: number;
  readonly codegraph_file_count: number;
  readonly codegraph_updated_at: number | null;
  readonly codegraph_error: string | null;
}

export function createEvolveRepoStore(db: SqlDatabase) {
  return {
    upsertProject(input: {
      readonly projectKey: string;
      readonly displayName: string;
      readonly bbProjectId: string | null;
      readonly identitySource: ProjectSummary["identitySource"];
      readonly topology?: WorkspaceTopology;
      readonly isImplicitMember?: boolean;
      readonly normalizedRemote: string | null;
      readonly commonDir: string | null;
      readonly evolveRoot: string;
      readonly updatedAt?: number;
    }): void {
      db.prepare(
        `INSERT INTO evolve_projects (
           project_key, display_name, bb_project_id, identity_source,
           workspace_topology, is_implicit_member, normalized_remote, common_dir, evolve_root, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key) DO UPDATE SET
           display_name = excluded.display_name,
           bb_project_id = COALESCE(excluded.bb_project_id, evolve_projects.bb_project_id),
           identity_source = excluded.identity_source,
           workspace_topology = excluded.workspace_topology,
           is_implicit_member = CASE
             WHEN excluded.is_implicit_member = 0 THEN 0
             WHEN COALESCE(excluded.bb_project_id, evolve_projects.bb_project_id) IS NULL THEN 1
             ELSE evolve_projects.is_implicit_member
           END,
           normalized_remote = COALESCE(excluded.normalized_remote, evolve_projects.normalized_remote),
           common_dir = COALESCE(excluded.common_dir, evolve_projects.common_dir),
           evolve_root = COALESCE(evolve_projects.custom_evolve_root, excluded.evolve_root),
           updated_at = excluded.updated_at`,
      ).run(
        input.projectKey,
        input.displayName,
        input.bbProjectId,
        input.identitySource,
        input.topology ?? "single-repo",
        input.isImplicitMember ? 1 : 0,
        input.normalizedRemote,
        input.commonDir,
        input.evolveRoot,
        input.updatedAt ?? Date.now(),
      );
    },

    setCustomDisplayName(
      projectKey: string,
      customDisplayName: string | null,
    ): void {
      db.prepare(
        "UPDATE evolve_projects SET custom_display_name = ?, updated_at = ? WHERE project_key = ?",
      ).run(customDisplayName, Date.now(), projectKey);
    },

    setProjectStorageRoot(
      projectKey: string,
      customEvolveRoot: string | null,
      effectiveEvolveRoot: string,
    ): void {
      db.prepare(
        "UPDATE evolve_projects SET custom_evolve_root = ?, evolve_root = ?, updated_at = ? WHERE project_key = ?",
      ).run(customEvolveRoot, effectiveEvolveRoot, Date.now(), projectKey);
    },

    listProjects(): StoredProjectRow[] {
      return db
        .prepare("SELECT * FROM evolve_projects ORDER BY updated_at DESC")
        .all() as StoredProjectRow[];
    },

    getProject(projectKey: string): StoredProjectRow | null {
      return (
        (db
          .prepare("SELECT * FROM evolve_projects WHERE project_key = ?")
          .get(projectKey) as StoredProjectRow | undefined) ?? null
      );
    },

    findProjectByBbProjectId(bbProjectId: string): StoredProjectRow | null {
      return (
        (db
          .prepare(
            "SELECT * FROM evolve_projects WHERE bb_project_id = ? ORDER BY updated_at DESC LIMIT 1",
          )
          .get(bbProjectId) as StoredProjectRow | undefined) ?? null
      );
    },

    findBbProjectFallbackRow(bbProjectId: string): StoredProjectRow | null {
      return (
        (db
          .prepare(
            "SELECT * FROM evolve_projects WHERE bb_project_id = ? AND identity_source = 'bb-project' ORDER BY updated_at DESC LIMIT 1",
          )
          .get(bbProjectId) as StoredProjectRow | undefined) ?? null
      );
    },

    countProjectsByBbProjectId(bbProjectId: string): number {
      const row = db
        .prepare(
          "SELECT COUNT(*) AS count FROM evolve_projects WHERE bb_project_id = ?",
        )
        .get(bbProjectId) as { count: number } | undefined;
      return Number(row?.count ?? 0);
    },

    deleteProject(projectKey: string): void {
      db.prepare("DELETE FROM evolve_workspace_members WHERE workspace_project_key = ? OR member_project_key = ?").run(
        projectKey,
        projectKey,
      );
      db.prepare("DELETE FROM evolve_worktrees WHERE project_key = ?").run(
        projectKey,
      );
      db.prepare("DELETE FROM evolve_sync_snapshots WHERE project_key = ?").run(
        projectKey,
      );
      db.prepare("DELETE FROM evolve_projects WHERE project_key = ?").run(
        projectKey,
      );
    },

    reassignProjectBindingsAndCaptures(
      fromProjectKey: string,
      toProjectKey: string,
    ): void {
      if (fromProjectKey === toProjectKey) return;
      db.prepare(
        "UPDATE evolve_captures SET project_key = ?, worktree_key = NULL WHERE project_key = ?",
      ).run(toProjectKey, fromProjectKey);
      db.prepare(
        "UPDATE evolve_thread_bindings SET project_key = ?, worktree_key = NULL WHERE project_key = ?",
      ).run(toProjectKey, fromProjectKey);
    },

    reconcileWorkspaceMembers(
      workspaceProjectKey: string,
      members: readonly {
        readonly memberProjectKey: string;
        readonly dirName: string;
        readonly memberPath: string;
        readonly memberWorktreeKey: string;
        readonly mountKind: MemberMountKind;
        readonly branch: string | null;
        readonly lastSeenAt?: number;
      }[],
    ): void {
      const seenAt = Date.now();
      const upsertStmt = db.prepare(
        `INSERT INTO evolve_workspace_members (
           workspace_project_key, member_project_key, dir_name, member_path,
           member_worktree_key, mount_kind, role_override, branch, last_seen_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(workspace_project_key, dir_name) DO UPDATE SET
           member_project_key = excluded.member_project_key,
           member_path = excluded.member_path,
           member_worktree_key = excluded.member_worktree_key,
           mount_kind = excluded.mount_kind,
           branch = excluded.branch,
           last_seen_at = excluded.last_seen_at`,
      );
      for (const m of members) {
        upsertStmt.run(
          workspaceProjectKey,
          m.memberProjectKey,
          m.dirName,
          m.memberPath,
          m.memberWorktreeKey,
          m.mountKind,
          m.branch,
          m.lastSeenAt ?? seenAt,
        );
      }

      if (members.length === 0) {
        db.prepare(
          "DELETE FROM evolve_workspace_members WHERE workspace_project_key = ?",
        ).run(workspaceProjectKey);
        return;
      }

      const activeDirs = new Set(members.map((m) => m.dirName));
      const existing = db
        .prepare(
          "SELECT dir_name FROM evolve_workspace_members WHERE workspace_project_key = ?",
        )
        .all(workspaceProjectKey) as Array<{ dir_name: string }>;
      const delStmt = db.prepare(
        "DELETE FROM evolve_workspace_members WHERE workspace_project_key = ? AND dir_name = ?",
      );
      for (const row of existing) {
        if (!activeDirs.has(row.dir_name)) {
          delStmt.run(workspaceProjectKey, row.dir_name);
        }
      }
    },

    listWorkspaceMembers(workspaceProjectKey?: string): StoredWorkspaceMemberRow[] {
      return (
        workspaceProjectKey
          ? db
              .prepare(
                "SELECT * FROM evolve_workspace_members WHERE workspace_project_key = ? ORDER BY dir_name ASC",
              )
              .all(workspaceProjectKey)
          : db
              .prepare(
                "SELECT * FROM evolve_workspace_members ORDER BY workspace_project_key ASC, dir_name ASC",
              )
              .all()
      ) as StoredWorkspaceMemberRow[];
    },

    setWorkspaceMemberRole(
      workspaceProjectKey: string,
      dirName: string,
      roleOverride: WorkspaceMemberRole | null,
    ): boolean {
      const result = db
        .prepare(
          "UPDATE evolve_workspace_members SET role_override = ? WHERE workspace_project_key = ? AND dir_name = ?",
        )
        .run(roleOverride, workspaceProjectKey, dirName);
      return Number(result.changes ?? 0) > 0;
    },

    upsertWorktree(input: {
      readonly worktreeKey: string;
      readonly projectKey: string;
      readonly hostId: string;
      readonly environmentId: string | null;
      readonly path: string;
      readonly branch: string | null;
      readonly isMainWorktree: boolean;
      readonly lastSeenAt?: number;
    }): void {
      db.prepare(
        `INSERT INTO evolve_worktrees (
           worktree_key, project_key, host_id, environment_id, path, branch, is_main, last_seen_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(worktree_key) DO UPDATE SET
           project_key = excluded.project_key,
           host_id = excluded.host_id,
           environment_id = COALESCE(excluded.environment_id, evolve_worktrees.environment_id),
           path = excluded.path,
           branch = COALESCE(excluded.branch, evolve_worktrees.branch),
           is_main = excluded.is_main,
           last_seen_at = excluded.last_seen_at`,
      ).run(
        input.worktreeKey,
        input.projectKey,
        input.hostId,
        input.environmentId,
        input.path,
        input.branch,
        input.isMainWorktree ? 1 : 0,
        input.lastSeenAt ?? Date.now(),
      );
    },

    updateWorktreeCodegraph(input: {
      readonly worktreeKey: string;
      readonly status: WorktreeRecord["codegraphStatus"];
      readonly nodeCount: number;
      readonly edgeCount: number;
      readonly fileCount: number;
      readonly updatedAt: number | null;
      readonly error: string | null;
    }): void {
      db.prepare(
        `UPDATE evolve_worktrees
         SET codegraph_status = ?, codegraph_node_count = ?, codegraph_edge_count = ?,
             codegraph_file_count = ?, codegraph_updated_at = ?, codegraph_error = ?
         WHERE worktree_key = ?`,
      ).run(
        input.status,
        input.nodeCount,
        input.edgeCount,
        input.fileCount,
        input.updatedAt,
        input.error,
        input.worktreeKey,
      );
    },

    listWorktrees(projectKey?: string): WorktreeRecord[] {
      const rows = (
        projectKey
          ? db
              .prepare(
                "SELECT * FROM evolve_worktrees WHERE project_key = ? ORDER BY is_main DESC, last_seen_at DESC",
              )
              .all(projectKey)
          : db
              .prepare("SELECT * FROM evolve_worktrees ORDER BY is_main DESC, last_seen_at DESC")
              .all()
      ) as StoredWorktreeRow[];

      return rows.map((row) => ({
        worktreeKey: row.worktree_key,
        projectKey: row.project_key,
        hostId: row.host_id,
        environmentId: row.environment_id,
        path: row.path,
        branch: row.branch,
        isMainWorktree: row.is_main === 1,
        lastSeenAt: row.last_seen_at,
        codegraphStatus: row.codegraph_status,
        codegraphNodeCount: row.codegraph_node_count,
        codegraphEdgeCount: row.codegraph_edge_count,
        codegraphFileCount: row.codegraph_file_count,
        codegraphUpdatedAt: row.codegraph_updated_at,
        codegraphError: row.codegraph_error,
      }));
    },

    findWorktreeByKey(worktreeKey: string): WorktreeRecord | null {
      const row = db
        .prepare("SELECT * FROM evolve_worktrees WHERE worktree_key = ? LIMIT 1")
        .get(worktreeKey) as StoredWorktreeRow | undefined;
      if (!row) return null;
      return {
        worktreeKey: row.worktree_key,
        projectKey: row.project_key,
        hostId: row.host_id,
        environmentId: row.environment_id,
        path: row.path,
        branch: row.branch,
        isMainWorktree: row.is_main === 1,
        lastSeenAt: row.last_seen_at,
        codegraphStatus: row.codegraph_status,
        codegraphNodeCount: row.codegraph_node_count,
        codegraphEdgeCount: row.codegraph_edge_count,
        codegraphFileCount: row.codegraph_file_count,
        codegraphUpdatedAt: row.codegraph_updated_at,
        codegraphError: row.codegraph_error,
      };
    },

    findWorktreeByEnvironmentId(environmentId: string): WorktreeRecord | null {
      const row = db
        .prepare("SELECT * FROM evolve_worktrees WHERE environment_id = ? LIMIT 1")
        .get(environmentId) as StoredWorktreeRow | undefined;
      if (!row) return null;
      return {
        worktreeKey: row.worktree_key,
        projectKey: row.project_key,
        hostId: row.host_id,
        environmentId: row.environment_id,
        path: row.path,
        branch: row.branch,
        isMainWorktree: row.is_main === 1,
        lastSeenAt: row.last_seen_at,
        codegraphStatus: row.codegraph_status,
        codegraphNodeCount: row.codegraph_node_count,
        codegraphEdgeCount: row.codegraph_edge_count,
        codegraphFileCount: row.codegraph_file_count,
        codegraphUpdatedAt: row.codegraph_updated_at,
        codegraphError: row.codegraph_error,
      };
    },

    deleteWorktree(worktreeKey: string): void {
      db.prepare("DELETE FROM evolve_worktrees WHERE worktree_key = ?").run(worktreeKey);
    },

    insertCandidate(
      item: Omit<CandidateItemDto, "suggestedTargetProjectKey"> & {
        readonly suggestedTargetProjectKey?: string | null;
      },
    ): void {
      db.prepare(
        `INSERT INTO evolve_candidates (
           id, project_key, worktree_key, thread_id, source, kind, title, content, evidence, suggested_target_project_key, status, created_at, resolved_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        item.id,
        item.projectKey,
        item.worktreeKey,
        item.threadId,
        item.source,
        item.kind,
        item.title,
        item.content,
        item.evidence,
        item.suggestedTargetProjectKey ?? null,
        item.status,
        item.createdAt,
        item.resolvedAt,
      );
    },

    getCandidate(id: string): CandidateItemDto | null {
      const row = db
        .prepare("SELECT * FROM evolve_candidates WHERE id = ?")
        .get(id) as
        | {
            id: string;
            project_key: string;
            worktree_key: string | null;
            thread_id: string | null;
            source: CandidateItemDto["source"];
            kind: CandidateItemDto["kind"];
            title: string;
            content: string;
            evidence: string | null;
            suggested_target_project_key?: string | null;
            status: CandidateItemDto["status"];
            created_at: number;
            resolved_at: number | null;
          }
        | undefined;
      if (!row) return null;
      return {
        id: row.id,
        projectKey: row.project_key,
        worktreeKey: row.worktree_key,
        threadId: row.thread_id,
        source: row.source,
        kind: row.kind,
        title: row.title,
        content: row.content,
        evidence: row.evidence,
        suggestedTargetProjectKey: row.suggested_target_project_key ?? null,
        status: row.status,
        createdAt: row.created_at,
        resolvedAt: row.resolved_at,
      };
    },

    updateCandidateStatus(
      id: string,
      status: CandidateItemDto["status"],
      resolvedAt: number,
    ): void {
      db.prepare(
        "UPDATE evolve_candidates SET status = ?, resolved_at = ? WHERE id = ?",
      ).run(status, resolvedAt, id);
    },

    hasMatchingCandidate(args: {
      readonly projectKey: string;
      readonly kind: CandidateItemDto["kind"];
      readonly content: string;
      readonly threadId?: string | null;
      readonly dirtySummaryOnly?: boolean;
    }): boolean {
      if (args.dirtySummaryOnly && args.threadId) {
        const dirtyRow = db
          .prepare(
            "SELECT 1 FROM evolve_candidates WHERE project_key = ? AND thread_id = ? AND source = 'deterministic' AND kind = 'fact' AND evidence LIKE 'Worktree dirty snapshot%' LIMIT 1",
          )
          .get(args.projectKey, args.threadId);
        if (dirtyRow) return true;
      }
      const normalized = args.content.trim();
      const row = db
        .prepare(
          "SELECT 1 FROM evolve_candidates WHERE project_key = ? AND kind = ? AND trim(content) = ? LIMIT 1",
        )
        .get(args.projectKey, args.kind, normalized);
      return Boolean(row);
    },

    rejectAllPendingCandidates(projectKey: string): number {
      const result = db
        .prepare(
          "UPDATE evolve_candidates SET status = 'rejected', resolved_at = ? WHERE project_key = ? AND status = 'pending'",
        )
        .run(Date.now(), projectKey);
      return Number(result.changes ?? 0);
    },

    bulkUpdateCandidateStatus(
      ids: readonly string[],
      status: CandidateItemDto["status"],
      resolvedAt: number,
    ): number {
      if (ids.length === 0) return 0;
      const stmt = db.prepare(
        "UPDATE evolve_candidates SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'",
      );
      let updated = 0;
      for (const id of ids) {
        const res = stmt.run(status, resolvedAt, id);
        updated += Number(res.changes ?? 0);
      }
      return updated;
    },

    listArchivedCaptureTimestampsByThread(
      projectKey?: string,
    ): Map<string, number> {
      const rows = (
        projectKey
          ? db
              .prepare(
                "SELECT thread_id, MAX(created_at) AS archived_at FROM evolve_captures WHERE trigger = 'thread.archived' AND project_key = ? GROUP BY thread_id",
              )
              .all(projectKey)
          : db
              .prepare(
                "SELECT thread_id, MAX(created_at) AS archived_at FROM evolve_captures WHERE trigger = 'thread.archived' GROUP BY thread_id",
              )
              .all()
      ) as Array<{ thread_id: string; archived_at: number }>;
      return new Map(rows.map((r) => [r.thread_id, Number(r.archived_at)]));
    },

    listCandidatesForDedup(projectKey: string, limit = 500): CandidateItemDto[] {
      const rows = db
        .prepare(
          `SELECT * FROM evolve_candidates
           WHERE project_key = ?
           ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC
           LIMIT ?`,
        )
        .all(projectKey, limit) as Array<{
        id: string;
        project_key: string;
        worktree_key: string | null;
        thread_id: string | null;
        source: CandidateItemDto["source"];
        kind: CandidateItemDto["kind"];
        title: string;
        content: string;
        evidence: string | null;
        suggested_target_project_key?: string | null;
        status: CandidateItemDto["status"];
        created_at: number;
        resolved_at: number | null;
      }>;
      return rows.map((row) => ({
        id: row.id,
        projectKey: row.project_key,
        worktreeKey: row.worktree_key,
        threadId: row.thread_id,
        source: row.source,
        kind: row.kind,
        title: row.title,
        content: row.content,
        evidence: row.evidence,
        suggestedTargetProjectKey: row.suggested_target_project_key ?? null,
        status: row.status,
        createdAt: row.created_at,
        resolvedAt: row.resolved_at,
      }));
    },

    listCandidates(args?: {
      readonly projectKey?: string;
      readonly status?: CandidateItemDto["status"] | "all" | "resolved";
      readonly limit?: number;
    }): CandidateItemDto[] {
      const clauses: string[] = [];
      const params: Array<string | number> = [];
      if (args?.projectKey) {
        clauses.push("project_key = ?");
        params.push(args.projectKey);
      }
      if (args?.status === "resolved") {
        clauses.push("status != 'pending'");
      } else if (args?.status && args.status !== "all") {
        clauses.push("status = ?");
        params.push(args.status);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const orderBy =
        args?.status === "resolved"
          ? "COALESCE(resolved_at, created_at) DESC"
          : "created_at DESC";
      const limit = args?.limit ?? 100;
      params.push(limit);

      const rows = db
        .prepare(
          `SELECT * FROM evolve_candidates ${where} ORDER BY ${orderBy} LIMIT ?`,
        )
        .all(...params) as Array<{
        id: string;
        project_key: string;
        worktree_key: string | null;
        thread_id: string | null;
        source: CandidateItemDto["source"];
        kind: CandidateItemDto["kind"];
        title: string;
        content: string;
        evidence: string | null;
        suggested_target_project_key?: string | null;
        status: CandidateItemDto["status"];
        created_at: number;
        resolved_at: number | null;
      }>;

      return rows.map((row) => ({
        id: row.id,
        projectKey: row.project_key,
        worktreeKey: row.worktree_key,
        threadId: row.thread_id,
        source: row.source,
        kind: row.kind,
        title: row.title,
        content: row.content,
        evidence: row.evidence,
        suggestedTargetProjectKey: row.suggested_target_project_key ?? null,
        status: row.status,
        createdAt: row.created_at,
        resolvedAt: row.resolved_at,
      }));
    },

    countPendingCandidates(projectKey?: string): number {
      const row = (
        projectKey
          ? db
              .prepare(
                "SELECT COUNT(*) AS count FROM evolve_candidates WHERE project_key = ? AND status = 'pending'",
              )
              .get(projectKey)
          : db
              .prepare(
                "SELECT COUNT(*) AS count FROM evolve_candidates WHERE status = 'pending'",
              )
              .get()
      ) as { count: number } | undefined;
      return Number(row?.count ?? 0);
    },

    insertCapture(item: CaptureRecordDto): void {
      db.prepare(
        `INSERT INTO evolve_captures (
           id, project_key, worktree_key, thread_id, thread_title, trigger,
           dirty_files_count, summary, extracted_with_model, candidate_count, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        item.id,
        item.projectKey,
        item.worktreeKey,
        item.threadId,
        item.threadTitle,
        item.trigger,
        item.dirtyFilesCount,
        item.summary,
        item.extractedWithModel ? 1 : 0,
        item.candidateCount,
        item.createdAt,
      );
    },

    listCaptures(args: {
      readonly projectKey?: string;
      readonly threadId?: string;
      readonly limit?: number;
    }): CaptureRecordDto[] {
      const clauses: string[] = [];
      const params: Array<string | number> = [];
      if (args.projectKey) {
        clauses.push("project_key = ?");
        params.push(args.projectKey);
      }
      if (args.threadId) {
        clauses.push("thread_id = ?");
        params.push(args.threadId);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      params.push(args.limit ?? 30);

      const rows = db
        .prepare(
          `SELECT * FROM evolve_captures ${where} ORDER BY created_at DESC LIMIT ?`,
        )
        .all(...params) as Array<{
        id: string;
        project_key: string;
        worktree_key: string | null;
        thread_id: string;
        thread_title: string | null;
        trigger: CaptureRecordDto["trigger"];
        dirty_files_count: number;
        summary: string;
        extracted_with_model: number;
        candidate_count: number;
        created_at: number;
      }>;

      return rows.map((row) => ({
        id: row.id,
        projectKey: row.project_key,
        worktreeKey: row.worktree_key,
        threadId: row.thread_id,
        threadTitle: row.thread_title,
        trigger: row.trigger,
        dirtyFilesCount: row.dirty_files_count,
        summary: row.summary,
        extractedWithModel: row.extracted_with_model === 1,
        candidateCount: row.candidate_count,
        createdAt: row.created_at,
      }));
    },

    upsertThreadBinding(input: {
      readonly threadId: string;
      readonly projectKey: string;
      readonly worktreeKey: string | null;
      readonly worktreePath: string | null;
      readonly branch: string | null;
      readonly sessionId?: string | null;
      readonly lastInjectedChars?: number;
    }): void {
      db.prepare(
        `INSERT INTO evolve_thread_bindings (
           thread_id, project_key, worktree_key, worktree_path, branch, session_id, last_injected_chars, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           project_key = excluded.project_key,
           worktree_key = COALESCE(excluded.worktree_key, evolve_thread_bindings.worktree_key),
           worktree_path = COALESCE(excluded.worktree_path, evolve_thread_bindings.worktree_path),
           branch = COALESCE(excluded.branch, evolve_thread_bindings.branch),
           session_id = COALESCE(excluded.session_id, evolve_thread_bindings.session_id),
           last_injected_chars = COALESCE(excluded.last_injected_chars, evolve_thread_bindings.last_injected_chars),
           updated_at = excluded.updated_at`,
      ).run(
        input.threadId,
        input.projectKey,
        input.worktreeKey,
        input.worktreePath,
        input.branch,
        input.sessionId ?? null,
        input.lastInjectedChars ?? 0,
        Date.now(),
      );
    },

    getThreadBinding(threadId: string): {
      projectKey: string;
      worktreeKey: string | null;
      worktreePath: string | null;
      branch: string | null;
      sessionId: string | null;
      lastInjectedChars: number;
      lastHarvestedMessageId: string | null;
      lastHarvestedMessageCount: number;
      lastHarvestedAt: number | null;
    } | null {
      const row = db
        .prepare("SELECT * FROM evolve_thread_bindings WHERE thread_id = ?")
        .get(threadId) as
        | {
            project_key: string;
            worktree_key: string | null;
            worktree_path: string | null;
            branch: string | null;
            session_id: string | null;
            last_injected_chars: number;
            last_harvested_message_id?: string | null;
            last_harvested_message_count?: number | null;
            last_harvested_at?: number | null;
          }
        | undefined;
      if (!row) return null;
      return {
        projectKey: row.project_key,
        worktreeKey: row.worktree_key,
        worktreePath: row.worktree_path,
        branch: row.branch,
        sessionId: row.session_id,
        lastInjectedChars: row.last_injected_chars,
        lastHarvestedMessageId: row.last_harvested_message_id ?? null,
        lastHarvestedMessageCount: Number(row.last_harvested_message_count ?? 0),
        lastHarvestedAt: row.last_harvested_at ?? null,
      };
    },

    updateThreadHarvestWatermark(input: {
      readonly threadId: string;
      readonly projectKey: string;
      readonly worktreeKey?: string | null;
      readonly lastHarvestedMessageId: string | null;
      readonly lastHarvestedMessageCount: number;
      readonly lastHarvestedAt: number;
    }): void {
      db.prepare(
        `INSERT INTO evolve_thread_bindings (
           thread_id, project_key, worktree_key, worktree_path, branch, session_id,
           last_injected_chars, last_harvested_message_id, last_harvested_message_count,
           last_harvested_at, updated_at
         ) VALUES (?, ?, ?, NULL, NULL, NULL, 0, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           last_harvested_message_id = excluded.last_harvested_message_id,
           last_harvested_message_count = excluded.last_harvested_message_count,
           last_harvested_at = excluded.last_harvested_at,
           updated_at = excluded.updated_at`,
      ).run(
        input.threadId,
        input.projectKey,
        input.worktreeKey ?? null,
        input.lastHarvestedMessageId,
        input.lastHarvestedMessageCount,
        input.lastHarvestedAt,
        Date.now(),
      );
    },

    saveSyncSnapshot(projectKey: string, snapshotJson: string): void {
      db.prepare(
        `INSERT INTO evolve_sync_snapshots (project_key, snapshot_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(project_key) DO UPDATE SET
           snapshot_json = excluded.snapshot_json,
           updated_at = excluded.updated_at`,
      ).run(projectKey, snapshotJson, Date.now());
    },

    loadAllSyncSnapshots(): Array<{ projectKey: string; snapshotJson: string }> {
      const rows = db
        .prepare("SELECT project_key, snapshot_json FROM evolve_sync_snapshots")
        .all() as Array<{ project_key: string; snapshot_json: string }>;
      return rows.map((row) => ({
        projectKey: row.project_key,
        snapshotJson: row.snapshot_json,
      }));
    },
  };
}
