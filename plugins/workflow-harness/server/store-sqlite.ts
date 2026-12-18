import type {
  ArtifactStatus, NodeExecStatus, PresetScope, RunStatus, TreeFingerprint,
  WorkspaceMode, WorktreeState,
} from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import type { GlobalPolicy } from "../lib/policy.ts";
import type {
  WorkflowArtifactRecord, WorkflowEventRecord, WorkflowNodeExecutionRecord,
  WorkflowRunRecord, WorkflowStorePort, WorkflowWorktreeRecord,
} from "../kernel/ports.ts";
/** Narrow structural view shared by better-sqlite3 and node:sqlite. */
export interface SqlStatementLike {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}
export interface SqlDatabaseLike {
  prepare(sql: string): SqlStatementLike;
  exec(sql: string): unknown;
}
export interface WorkflowSqliteStore extends WorkflowStorePort {
  getRunSync(runId: string): WorkflowRunRecord | null;
  listRunsSync(): readonly WorkflowRunRecord[];
  listNodeExecutionsSync(runId: string): readonly WorkflowNodeExecutionRecord[];
  getConfigSync(key: string): unknown;
  setConfigSync(key: string, value: unknown): void;
}
type Row = Record<string, unknown>;
function row(value: unknown): Row | undefined {
  return typeof value === "object" && value !== null ? (value as Row) : undefined;
}
function nullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}
function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}
function parseRequired<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}
function parseNullable<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return null;
  }
}
function jsonText(value: unknown): string {
  return JSON.stringify(value ?? null);
}
function mapRun(source: Row): WorkflowRunRecord {
  return {
    id: String(source["id"]),
    projectId: String(source["project_id"]),
    projectKey: String(source["project_key"]),
    hostId: String(source["host_id"]),
    environmentId: String(source["environment_id"]),
    environmentPath: String(source["environment_path"]),
    baseBranch: String(source["base_branch"]),
    originThreadId: nullableString(source["origin_thread_id"]),
    title: String(source["title"]),
    presetId: nullableString(source["preset_id"]),
    presetScope: nullableString(source["preset_scope"]) as PresetScope | null,
    graphVersion: Number(source["graph_version"]),
    graphHash: String(source["graph_hash"]),
    graph: parseRequired<WorkflowGraph>(source["graph_json"]),
    policy: parseRequired<GlobalPolicy>(source["policy_snapshot_json"]),
    runInput: parseRequired<Readonly<Record<string, unknown>>>(source["run_input_json"]),
    status: String(source["status"]) as RunStatus,
    baseSha: nullableString(source["base_sha"]),
    activeCheckpointSha: nullableString(source["active_checkpoint_sha"]),
    activeDurationMs: Number(source["active_duration_ms"]),
    activeSince: nullableNumber(source["active_since"]),
    spentUsd: Number(source["spent_usd"]),
    approvedGraphHash: nullableString(source["approved_graph_hash"]),
    createdAt: Number(source["created_at"]),
    updatedAt: Number(source["updated_at"]),
  };
}
function mapExecution(source: Row): WorkflowNodeExecutionRecord {
  return {
    id: String(source["id"]),
    runId: String(source["run_id"]),
    nodeId: String(source["node_id"]),
    parentExecId: nullableString(source["parent_exec_id"]),
    itemKey: nullableString(source["item_key"]),
    visitIndex: Number(source["visit_index"]),
    attempt: Number(source["attempt"]),
    fence: Number(source["fence"]),
    status: String(source["status"]) as NodeExecStatus,
    routeTo: nullableString(source["route_to"]),
    threadId: nullableString(source["thread_id"]),
    spawnNonce: nullableString(source["spawn_nonce"]),
    providerId: nullableString(source["provider_id"]),
    model: nullableString(source["model"]),
    vendorFamily: nullableString(source["vendor_family"]),
    quotaPoolKey: nullableString(source["quota_pool_key"]),
    workspaceMode: nullableString(source["workspace_mode"]) as WorkspaceMode | null,
    workspacePath: nullableString(source["workspace_path"]),
    allowedScope: parseRequired<readonly string[]>(source["allowed_scope_json"]),
    beforeFingerprint: parseNullable<TreeFingerprint>(source["before_fingerprint_json"]),
    afterFingerprint: parseNullable<TreeFingerprint>(source["after_fingerprint_json"]),
    postSubmitHashes: parseNullable<Readonly<Record<string, string>>>(source["post_submit_hashes_json"]),
    snapshotSha: nullableString(source["snapshot_sha"]),
    reuseCount: Number(source["reuse_count"]),
    output: parseNullable<unknown>(source["output_json"]),
    error: parseNullable<string>(source["error_json"]),
    startedAt: nullableNumber(source["started_at"]),
    finishedAt: nullableNumber(source["finished_at"]),
  };
}
function mapArtifact(source: Row): WorkflowArtifactRecord {
  return {
    id: String(source["id"]),
    runId: String(source["run_id"]),
    nodeExecId: nullableString(source["node_exec_id"]),
    kind: String(source["kind"]),
    artifactKey: String(source["artifact_key"]),
    status: String(source["status"]) as ArtifactStatus,
    payload: parseRequired<unknown>(source["payload_json"]),
    createdAt: Number(source["created_at"]),
    updatedAt: Number(source["updated_at"]),
  };
}
function mapEvent(source: Row): WorkflowEventRecord {
  return {
    runId: String(source["run_id"]),
    nodeExecId: nullableString(source["node_exec_id"]),
    eventKey: String(source["event_key"]),
    eventType: String(source["event_type"]),
    actor: String(source["actor"]),
    payload: parseRequired<unknown>(source["payload_json"]),
    createdAt: Number(source["created_at"]),
  };
}
function mapWorktree(source: Row): WorkflowWorktreeRecord {
  return {
    id: String(source["id"]),
    runId: String(source["run_id"]),
    nodeExecId: nullableString(source["node_exec_id"]),
    itemKey: nullableString(source["item_key"]),
    path: String(source["path"]),
    branch: String(source["branch"]),
    state: String(source["state"]) as WorktreeState,
    headSha: nullableString(source["head_sha"]),
    createdAt: Number(source["created_at"]),
    updatedAt: Number(source["updated_at"]),
  };
}
const RUN_COLUMNS = [
  "id", "project_id", "project_key", "host_id", "environment_id",
  "environment_path", "base_branch", "origin_thread_id", "title", "preset_id",
  "preset_scope", "graph_version", "graph_hash", "graph_json",
  "policy_snapshot_json", "run_input_json", "status", "base_sha",
  "active_checkpoint_sha", "active_duration_ms", "active_since", "spent_usd",
  "approved_graph_hash", "created_at", "updated_at",
] as const;
const RUN_UPSERT = `INSERT INTO wh_runs (${RUN_COLUMNS.join(", ")})
VALUES (${RUN_COLUMNS.map(() => "?").join(", ")})
ON CONFLICT(id) DO UPDATE SET ${RUN_COLUMNS.filter((column) => column !== "id")
  .map((column) => `${column} = excluded.${column}`).join(", ")}`;
const EXEC_COLUMNS = [
  "id", "run_id", "node_id", "parent_exec_id", "item_key", "visit_index",
  "attempt", "fence", "status", "route_to", "thread_id", "spawn_nonce",
  "provider_id", "model", "vendor_family", "quota_pool_key", "workspace_mode",
  "workspace_path", "allowed_scope_json", "before_fingerprint_json",
  "after_fingerprint_json", "post_submit_hashes_json", "snapshot_sha",
  "reuse_count", "output_json", "error_json", "started_at", "finished_at",
] as const;
const EXEC_INSERT = `INSERT INTO wh_node_executions (${EXEC_COLUMNS.join(", ")})
VALUES (${EXEC_COLUMNS.map(() => "?").join(", ")})`;
const EXEC_UPSERT = `${EXEC_INSERT}
ON CONFLICT(id) DO UPDATE SET ${EXEC_COLUMNS.filter((column) => column !== "id")
  .map((column) => `${column} = excluded.${column}`).join(", ")}`;
function runParams(record: WorkflowRunRecord): unknown[] {
  return [
    record.id, record.projectId, record.projectKey, record.hostId,
    record.environmentId, record.environmentPath, record.baseBranch,
    record.originThreadId, record.title, record.presetId, record.presetScope,
    record.graphVersion, record.graphHash, jsonText(record.graph),
    jsonText(record.policy), jsonText(record.runInput), record.status,
    record.baseSha, record.activeCheckpointSha, record.activeDurationMs,
    record.activeSince, record.spentUsd, record.approvedGraphHash,
    record.createdAt, record.updatedAt,
  ];
}
function executionParams(record: WorkflowNodeExecutionRecord): unknown[] {
  return [
    record.id, record.runId, record.nodeId, record.parentExecId, record.itemKey,
    record.visitIndex, record.attempt, record.fence, record.status, record.routeTo,
    record.threadId, record.spawnNonce, record.providerId, record.model,
    record.vendorFamily, record.quotaPoolKey, record.workspaceMode,
    record.workspacePath, jsonText(record.allowedScope),
    jsonText(record.beforeFingerprint), jsonText(record.afterFingerprint),
    jsonText(record.postSubmitHashes), record.snapshotSha, record.reuseCount,
    jsonText(record.output), jsonText(record.error), record.startedAt,
    record.finishedAt,
  ];
}
export function createWorkflowSqliteStore(db: SqlDatabaseLike): WorkflowSqliteStore {
  const getRunSync = (runId: string): WorkflowRunRecord | null => {
    const found = row(db.prepare("SELECT * FROM wh_runs WHERE id = ?").get(runId));
    return found ? mapRun(found) : null;
  };
  const listRunsSync = (): readonly WorkflowRunRecord[] =>
    db.prepare("SELECT * FROM wh_runs ORDER BY created_at ASC, rowid ASC").all()
      .map((entry) => mapRun(row(entry) ?? {}));
  const listNodeExecutionsSync = (runId: string): readonly WorkflowNodeExecutionRecord[] =>
    db.prepare("SELECT * FROM wh_node_executions WHERE run_id = ? ORDER BY rowid ASC").all(runId)
      .map((entry) => mapExecution(row(entry) ?? {}));
  const getConfigSync = (key: string): unknown => {
    const found = row(db.prepare("SELECT value_json FROM wh_config WHERE key = ?").get(key));
    return parseNullable<unknown>(found?.["value_json"]);
  };
  const listConfigKeysSync = (): readonly string[] =>
    db.prepare("SELECT key FROM wh_config ORDER BY key ASC").all()
      .map((entry) => String(row(entry)?.["key"] ?? ""))
      .filter((key) => key.length > 0);
  const nativeTransaction = (db as { transaction?: <T>(fn: () => T) => () => T }).transaction;
  const transaction = <T>(fn: () => T): T => {
    if (typeof nativeTransaction === "function" && fn.constructor?.name !== "AsyncFunction") {
      return nativeTransaction.call(db, fn) as T;
    }
    db.exec("BEGIN");
    let result: T;
    try {
      result = fn();
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (
      typeof result === "object" && result !== null &&
      typeof (result as { then?: unknown }).then === "function"
    ) {
      return (result as unknown as Promise<unknown>).then(
        (value) => {
          db.exec("COMMIT");
          return value;
        },
        (error: unknown) => {
          db.exec("ROLLBACK");
          throw error;
        },
      ) as T;
    }
    db.exec("COMMIT");
    return result;
  };
  const setConfigSync = (key: string, value: unknown): void => {
    if (value === null || value === undefined) {
      db.prepare("DELETE FROM wh_config WHERE key = ?").run(key);
      return;
    }
    db.prepare(
      `INSERT INTO wh_config (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    ).run(key, jsonText(value), Date.now());
  };
  return {
    getRunSync,
    listRunsSync,
    listNodeExecutionsSync,
    getConfigSync,
    setConfigSync,
    listConfigKeys: async () => listConfigKeysSync(),
    transaction,
    async getRun(runId) {
      return getRunSync(runId);
    },
    async listRuns() {
      return listRunsSync();
    },
    async putRun(record) {
      db.prepare(RUN_UPSERT).run(...runParams(record));
    },
    async listNodeExecutions(runId) {
      return listNodeExecutionsSync(runId);
    },
    async insertNodeExecution(record) {
      db.prepare(EXEC_INSERT).run(...executionParams(record));
    },
    async putNodeExecution(record) {
      db.prepare(EXEC_UPSERT).run(...executionParams(record));
    },
    async listArtifacts(runId) {
      return db.prepare("SELECT * FROM wh_artifacts WHERE run_id = ? ORDER BY rowid ASC").all(runId)
        .map((entry) => mapArtifact(row(entry) ?? {}));
    },
    async putArtifact(record) {
      db.prepare(
        `INSERT INTO wh_artifacts
           (id, run_id, node_exec_id, kind, artifact_key, status, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           node_exec_id = excluded.node_exec_id, kind = excluded.kind,
           artifact_key = excluded.artifact_key, status = excluded.status,
           payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      ).run(
        record.id, record.runId, record.nodeExecId, record.kind, record.artifactKey,
        record.status, jsonText(record.payload), record.createdAt, record.updatedAt,
      );
    },
    async appendEvent(event) {
      const result = db.prepare(
        `INSERT OR IGNORE INTO wh_events
           (run_id, node_exec_id, event_key, event_type, actor, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        event.runId, event.nodeExecId, event.eventKey, event.eventType, event.actor,
        jsonText(event.payload), event.createdAt,
      );
      const changes = (result as { changes?: number | bigint } | undefined)?.changes;
      return Number(changes ?? 0) > 0;
    },
    async listEvents(runId) {
      return db.prepare("SELECT * FROM wh_events WHERE run_id = ? ORDER BY seq ASC").all(runId)
        .map((entry) => mapEvent(row(entry) ?? {}));
    },
    async listWorktrees(runId) {
      return db.prepare("SELECT * FROM wh_run_worktrees WHERE run_id = ? ORDER BY rowid ASC").all(runId)
        .map((entry) => mapWorktree(row(entry) ?? {}));
    },
    async putWorktree(record) {
      db.prepare(
        `INSERT INTO wh_run_worktrees
           (id, run_id, node_exec_id, item_key, path, branch, state, head_sha, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           node_exec_id = excluded.node_exec_id, item_key = excluded.item_key,
           path = excluded.path, branch = excluded.branch, state = excluded.state,
           head_sha = excluded.head_sha, updated_at = excluded.updated_at`,
      ).run(
        record.id, record.runId, record.nodeExecId, record.itemKey, record.path,
        record.branch, record.state, record.headSha, record.createdAt, record.updatedAt,
      );
    },
    async getConfig(key) {
      return getConfigSync(key);
    },
    async setConfig(key, value) {
      setConfigSync(key, value);
    },
  };
}
