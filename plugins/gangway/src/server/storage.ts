import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import type {
  ErrorCategory,
  HostCapabilities,
  MachineInfo,
  MachineRole,
  PayloadEncoding,
  RepoFingerprint,
  RepoInstance,
  SupportedEncoding,
  ThreadPeerBinding,
  TrafficLedgerEntry,
  TrafficLedgerSummary,
  TransferDestination,
  TransferDirection,
  TransferJobPhase,
  TransferJobRecord,
  TransferMode,
  TransferTransportKind,
  WorktreeInfo,
} from "../shared/types.ts";

/**
 * Append-only SQLite migrations compatible with `bb.storage.migrate(db, statements)`.
 * Never reorder or edit shipped entries; only append new statements at the end.
 */
export const GANGWAY_MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS machines (
    host_id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    role TEXT NOT NULL,
    online INTEGER NOT NULL DEFAULT 0,
    last_seen_at_ms INTEGER,
    rtt_ms REAL,
    capabilities_json TEXT,
    allowed_clone_roots_json TEXT NOT NULL DEFAULT '[]',
    metered INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS repo_instances (
    instance_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    display_name TEXT NOT NULL,
    managed_environment_id TEXT,
    project_id TEXT,
    fingerprint_json TEXT NOT NULL,
    dirty_count INTEGER NOT NULL DEFAULT 0,
    untracked_count INTEGER NOT NULL DEFAULT 0,
    last_scanned_at_ms INTEGER NOT NULL,
    stale INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_repo_instances_host_path ON repo_instances (host_id, repo_path)`,
  `CREATE TABLE IF NOT EXISTS manual_repo_links (
    link_id TEXT PRIMARY KEY,
    repo_key TEXT NOT NULL,
    instance_a_id TEXT NOT NULL,
    instance_b_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    UNIQUE (instance_a_id, instance_b_id)
  )`,
  `CREATE TABLE IF NOT EXISTS thread_peer_bindings (
    thread_id TEXT PRIMARY KEY,
    repo_key TEXT NOT NULL,
    peer_host_id TEXT NOT NULL,
    peer_repo_path TEXT NOT NULL,
    peer_branch TEXT,
    sticky INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sync_jobs (
    job_id TEXT PRIMARY KEY,
    direction TEXT NOT NULL,
    mode TEXT NOT NULL,
    destination TEXT NOT NULL,
    source_host_id TEXT NOT NULL,
    source_repo_path TEXT NOT NULL,
    target_host_id TEXT NOT NULL,
    target_repo_path TEXT NOT NULL,
    source_branch TEXT,
    target_ref TEXT,
    worktree_path TEXT,
    phase TEXT NOT NULL,
    encoding TEXT NOT NULL,
    chunk_size_bytes INTEGER NOT NULL,
    total_chunks INTEGER NOT NULL DEFAULT 0,
    completed_chunks INTEGER NOT NULL DEFAULT 0,
    raw_bytes INTEGER NOT NULL DEFAULT 0,
    wire_bytes_transferred INTEGER NOT NULL DEFAULT 0,
    error_category TEXT,
    error_message TEXT,
    resume_state_json TEXT,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    completed_at_ms INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_jobs_phase_updated ON sync_jobs (phase, updated_at_ms DESC)`,
  `CREATE TABLE IF NOT EXISTS sync_job_chunks (
    job_id TEXT NOT NULL,
    artifact_kind TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    offset_bytes INTEGER NOT NULL,
    length_bytes INTEGER NOT NULL,
    chunk_sha256 TEXT,
    completed INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (job_id, artifact_kind, chunk_index)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_job_chunks_job_kind ON sync_job_chunks (job_id, artifact_kind)`,
  `CREATE TABLE IF NOT EXISTS managed_worktrees (
    worktree_id TEXT PRIMARY KEY,
    job_id TEXT,
    host_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    worktree_path TEXT NOT NULL,
    ref_name TEXT,
    head_sha TEXT,
    created_at_ms INTEGER NOT NULL,
    managed_by_gangway INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE INDEX IF NOT EXISTS idx_managed_worktrees_host_repo ON managed_worktrees (host_id, repo_path)`,
  `CREATE TABLE IF NOT EXISTS traffic_ledger (
    entry_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    source_host_id TEXT NOT NULL,
    target_host_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    encoding TEXT NOT NULL,
    double_hop INTEGER NOT NULL DEFAULT 0,
    raw_bytes INTEGER NOT NULL DEFAULT 0,
    wire_bytes INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    recorded_at_ms INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_traffic_ledger_recorded_at ON traffic_ledger (recorded_at_ms DESC)`,
  `CREATE TABLE IF NOT EXISTS approval_decisions (
    request_id TEXT PRIMARY KEY,
    thread_id TEXT,
    job_id TEXT,
    action TEXT NOT NULL,
    outcome TEXT NOT NULL,
    reason TEXT,
    summary_json TEXT NOT NULL,
    decided_value_json TEXT,
    created_at_ms INTEGER NOT NULL,
    decided_at_ms INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_approval_decisions_thread ON approval_decisions (thread_id, created_at_ms DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_approval_decisions_job ON approval_decisions (job_id)`,
  `ALTER TABLE traffic_ledger ADD COLUMN payload_bytes INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE traffic_ledger ADD COLUMN control_bytes INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE traffic_ledger ADD COLUMN transport_kind TEXT NOT NULL DEFAULT 'bb-host-rpc'`,
  `ALTER TABLE sync_jobs ADD COLUMN transport_kind TEXT NOT NULL DEFAULT 'bb-host-rpc'`,
];

/**
 * Structural SQLite interface satisfied directly by `bb.storage.database()`
 * (`better-sqlite3`) and by `node:sqlite` test adapters, keeping production
 * source free of direct `better-sqlite3` imports.
 */
export interface SqliteStatement {
  run(...params: unknown[]): { readonly changes: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqliteDatabase {
  exec(source: string): unknown;
  prepare(source: string): SqliteStatement;
  transaction<F extends (...params: any[]) => unknown>(
    fn: F,
  ): (...params: Parameters<F>) => ReturnType<F>;
}

export type StorageMigrateFn<Db extends SqliteDatabase = SqliteDatabase> = (
  db: Db,
  statements: string[],
) => void;

export interface ManualRepoLinkRecord {
  readonly linkId: string;
  readonly repoKey: string;
  readonly instanceAId: string;
  readonly instanceBId: string;
  readonly createdAtMs: number;
}

export interface SyncJobChunkRecord {
  readonly jobId: string;
  readonly artifactKind: "bundle" | "delta";
  readonly chunkIndex: number;
  readonly offsetBytes: number;
  readonly lengthBytes: number;
  readonly chunkSha256: string | null;
  readonly completed: boolean;
  readonly updatedAtMs: number;
}

export interface JobResumeRefUpdate {
  readonly sourceRef: string;
  readonly targetRef: string;
  readonly expectedOldSha: string | null;
}

export interface JobResumeState {
  readonly kind: "sync" | "migrate";
  readonly doubleHop: boolean;
  readonly commitPending?: boolean;
  readonly bundleTransferred?: boolean;
  readonly bundleApplied?: boolean;
  readonly bundleRawBytes?: number;
  readonly bundleUncompressedBytes?: number;
  readonly bundleSha256?: string | null;
  readonly refUpdates?: readonly JobResumeRefUpdate[];
  readonly filePending?: boolean;
  readonly deltaTransferred?: boolean;
  readonly deltaApplied?: boolean;
  readonly deltaRawBytes?: number;
  readonly deltaPackedBytes?: number;
  readonly deltaSha256?: string | null;
  readonly deltaEncoding?: SupportedEncoding;
  readonly targetWorktreePath?: string | null;
  readonly expectedTargetHashes?: Readonly<Record<string, string | null>>;
  readonly filePaths?: readonly string[];
  readonly migrateStrategy?: "full" | "shallow" | "code_only";
  readonly allowedCloneRoots?: readonly string[];
  readonly projectId?: string | null;
  readonly initialBranch?: string;
  readonly dietMode?: boolean;
  readonly commitCount?: number;
  readonly fileCount?: number;
  readonly ledgerRecorded?: boolean;
}

export type ApprovalOutcome =
  | "pending"
  | "approved"
  | "rejected"
  | "cancelled"
  | "requires_ui_dialog"
  | "consumed";

export interface ApprovalDecisionRecord {
  readonly requestId: string;
  readonly threadId: string | null;
  readonly jobId: string | null;
  readonly action: "transfer" | "migrate" | "offload_verify" | "direct_apply";
  readonly outcome: ApprovalOutcome;
  readonly reason: string | null;
  readonly summaryJson: string;
  readonly decidedValueJson: string | null;
  readonly createdAtMs: number;
  readonly decidedAtMs: number | null;
}

export interface SpillFileResult {
  readonly filePath: string;
  readonly fileName: string;
  readonly byteLength: number;
  readonly prunedCount: number;
}

export interface GangwayStoreOptions<Db extends SqliteDatabase = SqliteDatabase> {
  readonly migrate?: StorageMigrateFn<Db>;
  readonly now?: () => number;
}

const DEFAULT_SPILL_MAX_FILES = 40;
const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE_OR_PAUSED_PHASES: readonly TransferJobPhase[] = [
  "queued",
  "probing",
  "packing",
  "transferring",
  "applying",
  "paused",
];

function hashStatement(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

/**
 * Local fallback matching BB's `_bb_migrations` append-only contract so unit
 * tests running on `:memory:` better-sqlite3 validate index & hash invariants.
 */
export function applyGangwayMigrations<Db extends SqliteDatabase>(
  db: Db,
  migrateFn?: StorageMigrateFn<Db>,
): void {
  const statements = [...GANGWAY_MIGRATIONS];
  if (migrateFn) {
    migrateFn(db, statements);
    return;
  }

  db.exec(
    `CREATE TABLE IF NOT EXISTS _bb_migrations (
      id INTEGER PRIMARY KEY,
      hash TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    )`,
  );

  const selectStmt = db.prepare(`SELECT id, hash FROM _bb_migrations ORDER BY id ASC`);
  const insertStmt = db.prepare(
    `INSERT INTO _bb_migrations (id, hash, applied_at) VALUES (?, ?, ?)`,
  );

  const runTx = db.transaction(() => {
    const existing = selectStmt.all() as Array<{ id: number; hash: string }>;
    const existingById = new Map<number, string>();
    for (const row of existing) {
      existingById.set(row.id, row.hash);
    }

    for (let i = 0; i < statements.length; i += 1) {
      const sql = statements[i]!;
      const digest = hashStatement(sql);
      const prev = existingById.get(i);
      if (prev !== undefined) {
        if (prev !== digest) {
          throw new Error(
            `Gangway migration #${i} was modified after being applied. Migrations are append-only.`,
          );
        }
        continue;
      }
      db.exec(sql);
      insertStmt.run(i, digest, Date.now());
    }
  });

  runTx();
}

export function buildRepoInstanceId(hostId: string, repoPath: string): string {
  const normalized = repoPath.normalize("NFC").replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return `${hostId}:${normalized}`;
}

function canonicalLinkPair(a: string, b: string): readonly [string, string] {
  return a <= b ? [a, b] : [b, a];
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  return JSON.parse(raw) as T;
}

function safeFileSegment(raw: string): string {
  const cleaned = raw
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : "spill";
}

function safeExtension(raw: string | undefined): string {
  const cleaned = (raw ?? "txt").replace(/^\.+/, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return cleaned.length > 0 && cleaned.length <= 12 ? cleaned : "txt";
}

/**
 * Atomically writes a bounded spill file inside `<pluginFilesDir>/spills/`
 * with mode 0600 and prunes the oldest files to keep at most `maxFiles` (40).
 */
export function writeSpillFile(
  pluginFilesDir: string,
  options: {
    readonly prefix?: string;
    readonly extension?: string;
    readonly content: string | Uint8Array;
    readonly maxFiles?: number;
    readonly nowMs?: number;
  },
): SpillFileResult {
  const spillDir = path.join(pluginFilesDir, "spills");
  mkdirSync(spillDir, { recursive: true, mode: 0o700 });

  const nowMs = options.nowMs ?? Date.now();
  const maxFiles = Math.max(1, Math.floor(options.maxFiles ?? DEFAULT_SPILL_MAX_FILES));
  const prefix = safeFileSegment(options.prefix ?? "output");
  const ext = safeExtension(options.extension);
  const unique = randomUUID().slice(0, 8);
  const fileName = `${String(nowMs).padStart(15, "0")}-${prefix}-${unique}.${ext}`;
  const finalPath = path.join(spillDir, fileName);
  const tempPath = path.join(spillDir, `.tmp-${fileName}`);
  const bytes =
    typeof options.content === "string"
      ? Buffer.from(options.content, "utf8")
      : Buffer.from(options.content);

  let fd: number | null = null;
  try {
    fd = openSync(tempPath, "w", 0o600);
    let written = 0;
    while (written < bytes.byteLength) {
      written += writeSync(fd, bytes, written, bytes.byteLength - written);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tempPath, finalPath);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close failure during unwind
      }
    }
    if (existsSync(tempPath)) {
      try {
        unlinkSync(tempPath);
      } catch {
        // ignore cleanup failure during unwind
      }
    }
    throw err;
  }

  let prunedCount = 0;
  const entries: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
  for (const name of readdirSync(spillDir)) {
    if (name.startsWith(".tmp-")) continue;
    const fullPath = path.join(spillDir, name);
    try {
      const st = statSync(fullPath);
      if (st.isFile()) {
        entries.push({ name, fullPath, mtimeMs: st.mtimeMs });
      }
    } catch {
      // file disappeared concurrently
    }
  }

  entries.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return b.name.localeCompare(a.name);
  });

  for (let i = maxFiles; i < entries.length; i += 1) {
    const victim = entries[i]!;
    try {
      unlinkSync(victim.fullPath);
      prunedCount += 1;
    } catch {
      // ignore concurrent unlink
    }
  }

  return {
    filePath: finalPath,
    fileName,
    byteLength: bytes.byteLength,
    prunedCount,
  };
}

interface MachineRow {
  host_id: string;
  label: string;
  role: string;
  online: number;
  last_seen_at_ms: number | null;
  rtt_ms: number | null;
  capabilities_json: string | null;
  allowed_clone_roots_json: string;
  metered: number;
}

interface RepoInstanceRow {
  instance_id: string;
  host_id: string;
  repo_path: string;
  display_name: string;
  managed_environment_id: string | null;
  project_id: string | null;
  fingerprint_json: string;
  dirty_count: number;
  untracked_count: number;
  last_scanned_at_ms: number;
  stale: number;
}

interface ManualLinkRow {
  link_id: string;
  repo_key: string;
  instance_a_id: string;
  instance_b_id: string;
  created_at_ms: number;
}

interface ThreadBindingRow {
  thread_id: string;
  repo_key: string;
  peer_host_id: string;
  peer_repo_path: string;
  peer_branch: string | null;
  sticky: number;
  updated_at_ms: number;
}

interface SyncJobRow {
  job_id: string;
  direction: string;
  mode: string;
  destination: string;
  source_host_id: string;
  source_repo_path: string;
  target_host_id: string;
  target_repo_path: string;
  source_branch: string | null;
  target_ref: string | null;
  worktree_path: string | null;
  phase: string;
  encoding: string;
  transport_kind?: string | null;
  chunk_size_bytes: number;
  total_chunks: number;
  completed_chunks: number;
  raw_bytes: number;
  wire_bytes_transferred: number;
  error_category: string | null;
  error_message: string | null;
  resume_state_json: string | null;
  created_at_ms: number;
  updated_at_ms: number;
  completed_at_ms: number | null;
}

interface SyncJobChunkRow {
  job_id: string;
  artifact_kind: string;
  chunk_index: number;
  offset_bytes: number;
  length_bytes: number;
  chunk_sha256: string | null;
  completed: number;
  updated_at_ms: number;
}

interface WorktreeRow {
  worktree_id: string;
  job_id: string | null;
  host_id: string;
  repo_path: string;
  worktree_path: string;
  ref_name: string | null;
  head_sha: string | null;
  created_at_ms: number;
  managed_by_gangway: number;
}

interface TrafficRow {
  entry_id: string;
  job_id: string;
  source_host_id: string;
  target_host_id: string;
  mode: string;
  encoding: string;
  transport_kind?: string | null;
  double_hop: number;
  raw_bytes: number;
  payload_bytes?: number | null;
  wire_bytes: number;
  control_bytes?: number | null;
  duration_ms: number;
  recorded_at_ms: number;
}

interface ApprovalRow {
  request_id: string;
  thread_id: string | null;
  job_id: string | null;
  action: string;
  outcome: string;
  reason: string | null;
  summary_json: string;
  decided_value_json: string | null;
  created_at_ms: number;
  decided_at_ms: number | null;
}

function rowToMachine(row: MachineRow): MachineInfo {
  return {
    hostId: row.host_id,
    label: row.label,
    role: row.role as MachineRole,
    online: row.online === 1,
    lastSeenAtMs: row.last_seen_at_ms,
    rttMs: row.rtt_ms,
    capabilities: parseJson<HostCapabilities | null>(row.capabilities_json, null),
    allowedCloneRoots: parseJson<string[]>(row.allowed_clone_roots_json, []),
    metered: row.metered === 1,
  };
}

function rowToRepoInstance(row: RepoInstanceRow): RepoInstance {
  return {
    instanceId: row.instance_id,
    hostId: row.host_id,
    repoPath: row.repo_path,
    displayName: row.display_name,
    managedEnvironmentId: row.managed_environment_id,
    projectId: row.project_id,
    fingerprint: parseJson<RepoFingerprint>(row.fingerprint_json, {
      rootCommitShas: [],
      normalizedRemoteUrl: null,
      isShallow: false,
      dietMode: false,
      headSha: null,
      currentBranch: null,
      defaultBranch: null,
    }),
    dirtyCount: row.dirty_count,
    untrackedCount: row.untracked_count,
    lastScannedAtMs: row.last_scanned_at_ms,
    stale: row.stale === 1,
  };
}

function rowToManualLink(row: ManualLinkRow): ManualRepoLinkRecord {
  return {
    linkId: row.link_id,
    repoKey: row.repo_key,
    instanceAId: row.instance_a_id,
    instanceBId: row.instance_b_id,
    createdAtMs: row.created_at_ms,
  };
}

function rowToThreadBinding(row: ThreadBindingRow): ThreadPeerBinding {
  return {
    threadId: row.thread_id,
    repoKey: row.repo_key,
    peerHostId: row.peer_host_id,
    peerRepoPath: row.peer_repo_path,
    peerBranch: row.peer_branch,
    sticky: row.sticky === 1,
    updatedAtMs: row.updated_at_ms,
  };
}

function rowToSyncJob(row: SyncJobRow): TransferJobRecord {
  return {
    jobId: row.job_id,
    direction: row.direction as TransferDirection,
    mode: row.mode as TransferMode,
    destination: row.destination as TransferDestination,
    sourceHostId: row.source_host_id,
    sourceRepoPath: row.source_repo_path,
    targetHostId: row.target_host_id,
    targetRepoPath: row.target_repo_path,
    sourceBranch: row.source_branch,
    targetRef: row.target_ref,
    worktreePath: row.worktree_path,
    phase: row.phase as TransferJobPhase,
    encoding: row.encoding as PayloadEncoding,
    ...(row.transport_kind
      ? { transportKind: row.transport_kind as TransferTransportKind }
      : {}),
    chunkSizeBytes: row.chunk_size_bytes,
    totalChunks: row.total_chunks,
    completedChunks: row.completed_chunks,
    rawBytes: row.raw_bytes,
    wireBytesTransferred: row.wire_bytes_transferred,
    errorCategory: row.error_category as ErrorCategory | null,
    errorMessage: row.error_message,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    completedAtMs: row.completed_at_ms,
  };
}

function rowToChunk(row: SyncJobChunkRow): SyncJobChunkRecord {
  return {
    jobId: row.job_id,
    artifactKind: row.artifact_kind as "bundle" | "delta",
    chunkIndex: row.chunk_index,
    offsetBytes: row.offset_bytes,
    lengthBytes: row.length_bytes,
    chunkSha256: row.chunk_sha256,
    completed: row.completed === 1,
    updatedAtMs: row.updated_at_ms,
  };
}

function rowToWorktree(row: WorktreeRow): WorktreeInfo {
  return {
    worktreeId: row.worktree_id,
    jobId: row.job_id,
    hostId: row.host_id,
    repoPath: row.repo_path,
    worktreePath: row.worktree_path,
    refName: row.ref_name,
    headSha: row.head_sha,
    createdAtMs: row.created_at_ms,
    managedByGangway: row.managed_by_gangway === 1,
  };
}

function rowToTraffic(row: TrafficRow): TrafficLedgerEntry {
  return {
    entryId: row.entry_id,
    jobId: row.job_id,
    sourceHostId: row.source_host_id,
    targetHostId: row.target_host_id,
    mode: row.mode as TransferMode,
    encoding: row.encoding as PayloadEncoding,
    ...(row.transport_kind
      ? { transportKind: row.transport_kind as TransferTransportKind }
      : {}),
    doubleHop: row.double_hop === 1,
    rawBytes: row.raw_bytes,
    ...(row.payload_bytes !== undefined && row.payload_bytes !== null
      ? { payloadBytes: row.payload_bytes }
      : {}),
    wireBytes: row.wire_bytes,
    ...(row.control_bytes !== undefined && row.control_bytes !== null
      ? { controlBytes: row.control_bytes }
      : {}),
    durationMs: row.duration_ms,
    recordedAtMs: row.recorded_at_ms,
  };
}

function rowToApproval(row: ApprovalRow): ApprovalDecisionRecord {
  return {
    requestId: row.request_id,
    threadId: row.thread_id,
    jobId: row.job_id,
    action: row.action as ApprovalDecisionRecord["action"],
    outcome: row.outcome as ApprovalOutcome,
    reason: row.reason,
    summaryJson: row.summary_json,
    decidedValueJson: row.decided_value_json,
    createdAtMs: row.created_at_ms,
    decidedAtMs: row.decided_at_ms,
  };
}

/**
 * Authoritative SQLite store for Gangway server state.
 * Compatible with `bb.storage.database()` and in-memory `better-sqlite3`.
 */
export class GangwayStore<Db extends SqliteDatabase = SqliteDatabase> {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, options: GangwayStoreOptions<Db> = {}) {
    this.db = db;
    this.now = options.now ?? (() => Date.now());
    applyGangwayMigrations(this.db, options.migrate);
  }

  // ---- Machines ----

  upsertMachine(machine: MachineInfo): MachineInfo {
    const nowMs = this.now();
    this.db
      .prepare(
        `INSERT INTO machines (
          host_id, label, role, online, last_seen_at_ms, rtt_ms,
          capabilities_json, allowed_clone_roots_json, metered, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(host_id) DO UPDATE SET
          label = excluded.label,
          role = excluded.role,
          online = excluded.online,
          last_seen_at_ms = excluded.last_seen_at_ms,
          rtt_ms = excluded.rtt_ms,
          capabilities_json = excluded.capabilities_json,
          allowed_clone_roots_json = excluded.allowed_clone_roots_json,
          metered = excluded.metered,
          updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        machine.hostId,
        machine.label,
        machine.role,
        machine.online ? 1 : 0,
        machine.lastSeenAtMs,
        machine.rttMs,
        machine.capabilities ? JSON.stringify(machine.capabilities) : null,
        JSON.stringify([...machine.allowedCloneRoots]),
        machine.metered ? 1 : 0,
        nowMs,
      );
    return this.getMachine(machine.hostId)!;
  }

  getMachine(hostId: string): MachineInfo | null {
    const row = this.db
      .prepare(`SELECT * FROM machines WHERE host_id = ?`)
      .get(hostId) as MachineRow | undefined;
    return row ? rowToMachine(row) : null;
  }

  listMachines(hostId?: string): MachineInfo[] {
    if (hostId) {
      const one = this.getMachine(hostId);
      return one ? [one] : [];
    }
    const rows = this.db
      .prepare(`SELECT * FROM machines ORDER BY label ASC, host_id ASC`)
      .all() as MachineRow[];
    return rows.map(rowToMachine);
  }

  updateMachineConfig(input: {
    readonly hostId: string;
    readonly label?: string;
    readonly role?: MachineRole;
    readonly allowedCloneRoots?: readonly string[];
    readonly metered?: boolean;
  }): MachineInfo {
    const existing = this.getMachine(input.hostId);
    const next: MachineInfo = {
      hostId: input.hostId,
      label: input.label ?? existing?.label ?? input.hostId,
      role: input.role ?? existing?.role ?? "peer",
      online: existing?.online ?? false,
      lastSeenAtMs: existing?.lastSeenAtMs ?? null,
      rttMs: existing?.rttMs ?? null,
      capabilities: existing?.capabilities ?? null,
      allowedCloneRoots: input.allowedCloneRoots ?? existing?.allowedCloneRoots ?? [],
      metered: input.metered ?? existing?.metered ?? false,
    };
    return this.upsertMachine(next);
  }

  updateMachineRuntime(input: {
    readonly hostId: string;
    readonly label?: string;
    readonly online: boolean;
    readonly lastSeenAtMs?: number | null;
    readonly rttMs?: number | null;
    readonly capabilities?: HostCapabilities | null;
  }): MachineInfo {
    const existing = this.getMachine(input.hostId);
    const next: MachineInfo = {
      hostId: input.hostId,
      label: input.label ?? existing?.label ?? input.hostId,
      role: existing?.role ?? "peer",
      online: input.online,
      lastSeenAtMs:
        input.lastSeenAtMs !== undefined
          ? input.lastSeenAtMs
          : input.online
            ? this.now()
            : (existing?.lastSeenAtMs ?? null),
      rttMs: input.rttMs !== undefined ? input.rttMs : (existing?.rttMs ?? null),
      capabilities:
        input.capabilities !== undefined
          ? input.capabilities
          : (existing?.capabilities ?? null),
      allowedCloneRoots: existing?.allowedCloneRoots ?? [],
      metered: existing?.metered ?? false,
    };
    return this.upsertMachine(next);
  }

  // ---- Repo Instances ----

  upsertRepoInstance(instance: RepoInstance): RepoInstance {
    this.db
      .prepare(
        `INSERT INTO repo_instances (
          instance_id, host_id, repo_path, display_name, managed_environment_id,
          project_id, fingerprint_json, dirty_count, untracked_count,
          last_scanned_at_ms, stale
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(instance_id) DO UPDATE SET
          host_id = excluded.host_id,
          repo_path = excluded.repo_path,
          display_name = excluded.display_name,
          managed_environment_id = excluded.managed_environment_id,
          project_id = excluded.project_id,
          fingerprint_json = excluded.fingerprint_json,
          dirty_count = excluded.dirty_count,
          untracked_count = excluded.untracked_count,
          last_scanned_at_ms = excluded.last_scanned_at_ms,
          stale = excluded.stale`,
      )
      .run(
        instance.instanceId,
        instance.hostId,
        instance.repoPath,
        instance.displayName,
        instance.managedEnvironmentId,
        instance.projectId,
        JSON.stringify(instance.fingerprint),
        instance.dirtyCount,
        instance.untrackedCount,
        instance.lastScannedAtMs,
        instance.stale ? 1 : 0,
      );
    return instance;
  }

  upsertRepoInstances(instances: readonly RepoInstance[]): void {
    const tx = this.db.transaction((rows: readonly RepoInstance[]) => {
      for (const instance of rows) {
        this.upsertRepoInstance(instance);
      }
    });
    tx(instances);
  }

  getRepoInstance(hostId: string, repoPath: string): RepoInstance | null {
    const instanceId = buildRepoInstanceId(hostId, repoPath);
    const row = this.db
      .prepare(`SELECT * FROM repo_instances WHERE instance_id = ?`)
      .get(instanceId) as RepoInstanceRow | undefined;
    if (row) return rowToRepoInstance(row);
    const exact = this.db
      .prepare(`SELECT * FROM repo_instances WHERE host_id = ? AND repo_path = ?`)
      .get(hostId, repoPath) as RepoInstanceRow | undefined;
    return exact ? rowToRepoInstance(exact) : null;
  }

  listRepoInstances(filter: { readonly hostId?: string } = {}): RepoInstance[] {
    if (filter.hostId) {
      const rows = this.db
        .prepare(`SELECT * FROM repo_instances WHERE host_id = ? ORDER BY repo_path ASC`)
        .all(filter.hostId) as RepoInstanceRow[];
      return rows.map(rowToRepoInstance);
    }
    const rows = this.db
      .prepare(`SELECT * FROM repo_instances ORDER BY host_id ASC, repo_path ASC`)
      .all() as RepoInstanceRow[];
    return rows.map(rowToRepoInstance);
  }

  markHostReposStale(hostId: string): number {
    const info = this.db
      .prepare(`UPDATE repo_instances SET stale = 1 WHERE host_id = ?`)
      .run(hostId);
    return Number(info.changes);
  }

  markRepoInstanceStale(hostId: string, repoPath: string): number {
    const instanceId = buildRepoInstanceId(hostId, repoPath);
    const info = this.db
      .prepare(`UPDATE repo_instances SET stale = 1 WHERE instance_id = ?`)
      .run(instanceId);
    return Number(info.changes);
  }

  /**
   * Remove cached `repo_instances` rows for `hostId` that were absent from a
   * completed, error-free full scan so deleted/non-Git directories never stick.
   */
  deleteMissingRepoInstances(
    hostId: string,
    keepInstanceIds: readonly string[],
  ): number {
    if (keepInstanceIds.length === 0) {
      const info = this.db
        .prepare(`DELETE FROM repo_instances WHERE host_id = ?`)
        .run(hostId);
      return Number(info.changes);
    }
    const placeholders = keepInstanceIds.map(() => "?").join(", ");
    const info = this.db
      .prepare(
        `DELETE FROM repo_instances WHERE host_id = ? AND instance_id NOT IN (${placeholders})`,
      )
      .run(hostId, ...keepInstanceIds);
    return Number(info.changes);
  }

  // ---- Manual Repo Links ----

  addManualRepoLink(input: {
    readonly linkId?: string;
    readonly repoKey: string;
    readonly instanceAId: string;
    readonly instanceBId: string;
  }): ManualRepoLinkRecord {
    const [a, b] = canonicalLinkPair(input.instanceAId, input.instanceBId);
    if (a === b) {
      throw new Error("Cannot manually link a repository instance to itself.");
    }
    const existing = this.findManualLinkForPair(a, b);
    if (existing) {
      this.db
        .prepare(`UPDATE manual_repo_links SET repo_key = ? WHERE link_id = ?`)
        .run(input.repoKey, existing.linkId);
      return { ...existing, repoKey: input.repoKey };
    }
    const record: ManualRepoLinkRecord = {
      linkId: input.linkId ?? `link_${randomUUID().slice(0, 12)}`,
      repoKey: input.repoKey,
      instanceAId: a,
      instanceBId: b,
      createdAtMs: this.now(),
    };
    this.db
      .prepare(
        `INSERT INTO manual_repo_links (link_id, repo_key, instance_a_id, instance_b_id, created_at_ms)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(record.linkId, record.repoKey, record.instanceAId, record.instanceBId, record.createdAtMs);
    return record;
  }

  findManualLinkForPair(instanceAId: string, instanceBId: string): ManualRepoLinkRecord | null {
    const [a, b] = canonicalLinkPair(instanceAId, instanceBId);
    const row = this.db
      .prepare(
        `SELECT * FROM manual_repo_links WHERE instance_a_id = ? AND instance_b_id = ?`,
      )
      .get(a, b) as ManualLinkRow | undefined;
    return row ? rowToManualLink(row) : null;
  }

  listManualRepoLinks(): ManualRepoLinkRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM manual_repo_links ORDER BY created_at_ms ASC`)
      .all() as ManualLinkRow[];
    return rows.map(rowToManualLink);
  }

  removeManualRepoLink(linkId: string): boolean {
    const info = this.db
      .prepare(`DELETE FROM manual_repo_links WHERE link_id = ?`)
      .run(linkId);
    return Number(info.changes) > 0;
  }

  // ---- Authoritative Thread Peer Bindings (never trust pluginMetadata) ----

  getThreadPeerBinding(threadId: string): ThreadPeerBinding | null {
    const row = this.db
      .prepare(`SELECT * FROM thread_peer_bindings WHERE thread_id = ?`)
      .get(threadId) as ThreadBindingRow | undefined;
    return row ? rowToThreadBinding(row) : null;
  }

  setThreadPeerBinding(
    binding: Omit<ThreadPeerBinding, "updatedAtMs"> & { readonly updatedAtMs?: number },
  ): ThreadPeerBinding {
    const record: ThreadPeerBinding = {
      ...binding,
      updatedAtMs: binding.updatedAtMs ?? this.now(),
    };
    this.db
      .prepare(
        `INSERT INTO thread_peer_bindings (
          thread_id, repo_key, peer_host_id, peer_repo_path, peer_branch, sticky, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(thread_id) DO UPDATE SET
          repo_key = excluded.repo_key,
          peer_host_id = excluded.peer_host_id,
          peer_repo_path = excluded.peer_repo_path,
          peer_branch = excluded.peer_branch,
          sticky = excluded.sticky,
          updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        record.threadId,
        record.repoKey,
        record.peerHostId,
        record.peerRepoPath,
        record.peerBranch,
        record.sticky ? 1 : 0,
        record.updatedAtMs,
      );
    return record;
  }

  deleteThreadPeerBinding(threadId: string): boolean {
    const info = this.db
      .prepare(`DELETE FROM thread_peer_bindings WHERE thread_id = ?`)
      .run(threadId);
    return Number(info.changes) > 0;
  }

  listThreadPeerBindings(): ThreadPeerBinding[] {
    const rows = this.db
      .prepare(`SELECT * FROM thread_peer_bindings ORDER BY updated_at_ms DESC`)
      .all() as ThreadBindingRow[];
    return rows.map(rowToThreadBinding);
  }

  // ---- Sync Jobs & Chunk Bitmaps ----

  createSyncJob(
    job: TransferJobRecord,
    resumeState?: JobResumeState | null,
  ): TransferJobRecord {
    this.db
      .prepare(
        `INSERT INTO sync_jobs (
          job_id, direction, mode, destination, source_host_id, source_repo_path,
          target_host_id, target_repo_path, source_branch, target_ref, worktree_path,
          phase, encoding, transport_kind, chunk_size_bytes, total_chunks, completed_chunks,
          raw_bytes, wire_bytes_transferred, error_category, error_message,
          resume_state_json, created_at_ms, updated_at_ms, completed_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        job.jobId,
        job.direction,
        job.mode,
        job.destination,
        job.sourceHostId,
        job.sourceRepoPath,
        job.targetHostId,
        job.targetRepoPath,
        job.sourceBranch,
        job.targetRef,
        job.worktreePath,
        job.phase,
        job.encoding,
        job.transportKind ?? "bb-host-rpc",
        job.chunkSizeBytes,
        job.totalChunks,
        job.completedChunks,
        job.rawBytes,
        job.wireBytesTransferred,
        job.errorCategory,
        job.errorMessage,
        resumeState ? JSON.stringify(resumeState) : null,
        job.createdAtMs,
        job.updatedAtMs,
        job.completedAtMs,
      );
    return job;
  }

  updateSyncJob(
    jobId: string,
    patch: Partial<{
      targetRef: string | null;
      worktreePath: string | null;
      phase: TransferJobPhase;
      encoding: PayloadEncoding;
      transportKind: TransferTransportKind;
      chunkSizeBytes: number;
      totalChunks: number;
      completedChunks: number;
      rawBytes: number;
      wireBytesTransferred: number;
      errorCategory: ErrorCategory | null;
      errorMessage: string | null;
      completedAtMs: number | null;
      resumeState: JobResumeState | null;
    }>,
  ): TransferJobRecord | null {
    const existing = this.db
      .prepare(`SELECT * FROM sync_jobs WHERE job_id = ?`)
      .get(jobId) as SyncJobRow | undefined;
    if (!existing) return null;

    const nowMs = this.now();
    this.db
      .prepare(
        `UPDATE sync_jobs SET
          target_ref = ?,
          worktree_path = ?,
          phase = ?,
          encoding = ?,
          transport_kind = ?,
          chunk_size_bytes = ?,
          total_chunks = ?,
          completed_chunks = ?,
          raw_bytes = ?,
          wire_bytes_transferred = ?,
          error_category = ?,
          error_message = ?,
          resume_state_json = ?,
          updated_at_ms = ?,
          completed_at_ms = ?
        WHERE job_id = ?`,
      )
      .run(
        patch.targetRef !== undefined ? patch.targetRef : existing.target_ref,
        patch.worktreePath !== undefined ? patch.worktreePath : existing.worktree_path,
        patch.phase ?? existing.phase,
        patch.encoding ?? existing.encoding,
        patch.transportKind ?? existing.transport_kind ?? "bb-host-rpc",
        patch.chunkSizeBytes ?? existing.chunk_size_bytes,
        patch.totalChunks ?? existing.total_chunks,
        patch.completedChunks ?? existing.completed_chunks,
        patch.rawBytes ?? existing.raw_bytes,
        patch.wireBytesTransferred ?? existing.wire_bytes_transferred,
        patch.errorCategory !== undefined ? patch.errorCategory : existing.error_category,
        patch.errorMessage !== undefined ? patch.errorMessage : existing.error_message,
        patch.resumeState !== undefined
          ? patch.resumeState
            ? JSON.stringify(patch.resumeState)
            : null
          : existing.resume_state_json,
        nowMs,
        patch.completedAtMs !== undefined ? patch.completedAtMs : existing.completed_at_ms,
        jobId,
      );
    return this.getSyncJob(jobId);
  }

  getSyncJob(jobId: string): TransferJobRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM sync_jobs WHERE job_id = ?`)
      .get(jobId) as SyncJobRow | undefined;
    return row ? rowToSyncJob(row) : null;
  }

  getJobResumeState(jobId: string): JobResumeState | null {
    const row = this.db
      .prepare(`SELECT resume_state_json FROM sync_jobs WHERE job_id = ?`)
      .get(jobId) as { resume_state_json: string | null } | undefined;
    if (!row?.resume_state_json) return null;
    return parseJson<JobResumeState | null>(row.resume_state_json, null);
  }

  setJobResumeState(jobId: string, state: JobResumeState | null): void {
    this.db
      .prepare(`UPDATE sync_jobs SET resume_state_json = ?, updated_at_ms = ? WHERE job_id = ?`)
      .run(state ? JSON.stringify(state) : null, this.now(), jobId);
  }

  listSyncJobs(filter: { readonly phase?: TransferJobPhase; readonly limit?: number } = {}): TransferJobRecord[] {
    const limit = Math.min(200, Math.max(1, Math.floor(filter.limit ?? 50)));
    if (filter.phase) {
      const rows = this.db
        .prepare(
          `SELECT * FROM sync_jobs WHERE phase = ? ORDER BY updated_at_ms DESC LIMIT ?`,
        )
        .all(filter.phase, limit) as SyncJobRow[];
      return rows.map(rowToSyncJob);
    }
    const rows = this.db
      .prepare(`SELECT * FROM sync_jobs ORDER BY updated_at_ms DESC LIMIT ?`)
      .all(limit) as SyncJobRow[];
    return rows.map(rowToSyncJob);
  }

  listActiveOrPausedJobIds(extraPreserveIds: readonly string[] = []): string[] {
    const placeholders = ACTIVE_OR_PAUSED_PHASES.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT job_id FROM sync_jobs WHERE phase IN (${placeholders}) ORDER BY updated_at_ms DESC`,
      )
      .all(...ACTIVE_OR_PAUSED_PHASES) as Array<{ job_id: string }>;
    const set = new Set<string>(rows.map((r) => r.job_id));
    for (const id of extraPreserveIds) {
      if (id) set.add(id);
    }
    return [...set];
  }

  upsertJobChunks(
    chunks: readonly Omit<SyncJobChunkRecord, "updatedAtMs">[],
  ): void {
    const nowMs = this.now();
    const stmt = this.db.prepare(
      `INSERT INTO sync_job_chunks (
        job_id, artifact_kind, chunk_index, offset_bytes, length_bytes,
        chunk_sha256, completed, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id, artifact_kind, chunk_index) DO UPDATE SET
        offset_bytes = excluded.offset_bytes,
        length_bytes = excluded.length_bytes,
        chunk_sha256 = COALESCE(excluded.chunk_sha256, sync_job_chunks.chunk_sha256),
        completed = MAX(sync_job_chunks.completed, excluded.completed),
        updated_at_ms = excluded.updated_at_ms`,
    );
    const tx = this.db.transaction((rows: readonly Omit<SyncJobChunkRecord, "updatedAtMs">[]) => {
      for (const chunk of rows) {
        stmt.run(
          chunk.jobId,
          chunk.artifactKind,
          chunk.chunkIndex,
          chunk.offsetBytes,
          chunk.lengthBytes,
          chunk.chunkSha256,
          chunk.completed ? 1 : 0,
          nowMs,
        );
      }
    });
    tx(chunks);
  }

  markJobChunkCompleted(
    jobId: string,
    artifactKind: "bundle" | "delta",
    chunkIndex: number,
    chunkSha256: string,
  ): void {
    this.db
      .prepare(
        `UPDATE sync_job_chunks
         SET completed = 1, chunk_sha256 = ?, updated_at_ms = ?
         WHERE job_id = ? AND artifact_kind = ? AND chunk_index = ?`,
      )
      .run(chunkSha256, this.now(), jobId, artifactKind, chunkIndex);
  }

  getJobChunks(jobId: string, artifactKind: "bundle" | "delta"): SyncJobChunkRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM sync_job_chunks
         WHERE job_id = ? AND artifact_kind = ?
         ORDER BY chunk_index ASC`,
      )
      .all(jobId, artifactKind) as SyncJobChunkRow[];
    return rows.map(rowToChunk);
  }

  getCompletedChunkSet(jobId: string, artifactKind: "bundle" | "delta"): Set<number> {
    const rows = this.db
      .prepare(
        `SELECT chunk_index FROM sync_job_chunks
         WHERE job_id = ? AND artifact_kind = ? AND completed = 1`,
      )
      .all(jobId, artifactKind) as Array<{ chunk_index: number }>;
    return new Set(rows.map((r) => r.chunk_index));
  }

  clearJobChunks(jobId: string): void {
    this.db.prepare(`DELETE FROM sync_job_chunks WHERE job_id = ?`).run(jobId);
  }

  /**
   * Replace uncompleted tail chunk rows starting at `fromChunkIndex` inside a
   * single transaction when congestion control dynamically resizes remaining chunks.
   */
  replaceUncompletedJobChunks(
    jobId: string,
    artifactKind: "bundle" | "delta",
    fromChunkIndex: number,
    chunks: readonly Omit<SyncJobChunkRecord, "updatedAtMs">[],
  ): void {
    const nowMs = this.now();
    const deleteStmt = this.db.prepare(
      `DELETE FROM sync_job_chunks
       WHERE job_id = ? AND artifact_kind = ? AND chunk_index >= ? AND completed = 0`,
    );
    const insertStmt = this.db.prepare(
      `INSERT INTO sync_job_chunks (
        job_id, artifact_kind, chunk_index, offset_bytes, length_bytes,
        chunk_sha256, completed, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const tx = this.db.transaction((rows: readonly Omit<SyncJobChunkRecord, "updatedAtMs">[]) => {
      deleteStmt.run(jobId, artifactKind, fromChunkIndex);
      for (const chunk of rows) {
        insertStmt.run(
          chunk.jobId,
          chunk.artifactKind,
          chunk.chunkIndex,
          chunk.offsetBytes,
          chunk.lengthBytes,
          chunk.chunkSha256,
          chunk.completed ? 1 : 0,
          nowMs,
        );
      }
    });
    tx(chunks);
  }

  // ---- Managed Worktrees ----

  upsertWorktree(worktree: WorktreeInfo): WorktreeInfo {
    this.db
      .prepare(
        `INSERT INTO managed_worktrees (
          worktree_id, job_id, host_id, repo_path, worktree_path,
          ref_name, head_sha, created_at_ms, managed_by_gangway
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(worktree_id) DO UPDATE SET
          job_id = excluded.job_id,
          host_id = excluded.host_id,
          repo_path = excluded.repo_path,
          worktree_path = excluded.worktree_path,
          ref_name = excluded.ref_name,
          head_sha = excluded.head_sha,
          managed_by_gangway = excluded.managed_by_gangway`,
      )
      .run(
        worktree.worktreeId,
        worktree.jobId,
        worktree.hostId,
        worktree.repoPath,
        worktree.worktreePath,
        worktree.refName,
        worktree.headSha,
        worktree.createdAtMs,
        worktree.managedByGangway ? 1 : 0,
      );
    return worktree;
  }

  getWorktree(worktreeId: string): WorktreeInfo | null {
    const row = this.db
      .prepare(`SELECT * FROM managed_worktrees WHERE worktree_id = ?`)
      .get(worktreeId) as WorktreeRow | undefined;
    return row ? rowToWorktree(row) : null;
  }

  listWorktrees(filter: { readonly hostId?: string; readonly repoPath?: string } = {}): WorktreeInfo[] {
    if (filter.hostId && filter.repoPath) {
      const rows = this.db
        .prepare(
          `SELECT * FROM managed_worktrees WHERE host_id = ? AND repo_path = ? ORDER BY created_at_ms DESC`,
        )
        .all(filter.hostId, filter.repoPath) as WorktreeRow[];
      return rows.map(rowToWorktree);
    }
    if (filter.hostId) {
      const rows = this.db
        .prepare(`SELECT * FROM managed_worktrees WHERE host_id = ? ORDER BY created_at_ms DESC`)
        .all(filter.hostId) as WorktreeRow[];
      return rows.map(rowToWorktree);
    }
    if (filter.repoPath) {
      const rows = this.db
        .prepare(`SELECT * FROM managed_worktrees WHERE repo_path = ? ORDER BY created_at_ms DESC`)
        .all(filter.repoPath) as WorktreeRow[];
      return rows.map(rowToWorktree);
    }
    const rows = this.db
      .prepare(`SELECT * FROM managed_worktrees ORDER BY created_at_ms DESC`)
      .all() as WorktreeRow[];
    return rows.map(rowToWorktree);
  }

  deleteWorktree(worktreeId: string): boolean {
    const info = this.db
      .prepare(`DELETE FROM managed_worktrees WHERE worktree_id = ?`)
      .run(worktreeId);
    return Number(info.changes) > 0;
  }

  // ---- Traffic Ledger (rolling window summary) ----

  recordTraffic(
    entry: Omit<TrafficLedgerEntry, "entryId" | "recordedAtMs"> & {
      readonly entryId?: string;
      readonly recordedAtMs?: number;
    },
  ): TrafficLedgerEntry {
    const rawBytes = Math.max(0, Math.floor(entry.rawBytes));
    const payloadBytes = Math.max(0, Math.floor(entry.payloadBytes ?? rawBytes));
    const controlBytes = Math.max(0, Math.floor(entry.controlBytes ?? 0));
    const transportKind: TransferTransportKind = entry.transportKind ?? "bb-host-rpc";
    const record: TrafficLedgerEntry = {
      entryId: entry.entryId ?? `tx_${randomUUID().slice(0, 12)}`,
      jobId: entry.jobId,
      sourceHostId: entry.sourceHostId,
      targetHostId: entry.targetHostId,
      mode: entry.mode,
      encoding: entry.encoding,
      transportKind,
      doubleHop: entry.doubleHop,
      rawBytes,
      payloadBytes,
      wireBytes: Math.max(0, Math.floor(entry.wireBytes)),
      controlBytes,
      durationMs: Math.max(0, Math.floor(entry.durationMs)),
      recordedAtMs: entry.recordedAtMs ?? this.now(),
    };
    this.db
      .prepare(
        `INSERT INTO traffic_ledger (
          entry_id, job_id, source_host_id, target_host_id, mode, encoding,
          transport_kind, double_hop, raw_bytes, payload_bytes, wire_bytes,
          control_bytes, duration_ms, recorded_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.entryId,
        record.jobId,
        record.sourceHostId,
        record.targetHostId,
        record.mode,
        record.encoding,
        transportKind,
        record.doubleHop ? 1 : 0,
        record.rawBytes,
        payloadBytes,
        record.wireBytes,
        controlBytes,
        record.durationMs,
        record.recordedAtMs,
      );
    return record;
  }

  getTrafficLedgerSummary(
    windowDays = 30,
    limit = 50,
    nowMs = this.now(),
  ): TrafficLedgerSummary {
    const safeDays = Math.min(365, Math.max(1, Math.floor(windowDays)));
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    const cutoffMs = nowMs - safeDays * DAY_MS;

    const totals = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total_jobs,
          COALESCE(SUM(raw_bytes), 0) AS total_raw_bytes,
          COALESCE(SUM(CASE WHEN payload_bytes > 0 THEN payload_bytes ELSE raw_bytes END), 0) AS total_payload_bytes,
          COALESCE(SUM(wire_bytes), 0) AS total_wire_bytes,
          COALESCE(SUM(control_bytes), 0) AS total_control_bytes
         FROM traffic_ledger
         WHERE recorded_at_ms >= ?`,
      )
      .get(cutoffMs) as {
        total_jobs: number;
        total_raw_bytes: number;
        total_payload_bytes: number;
        total_wire_bytes: number;
        total_control_bytes: number;
      };

    const pairs = this.db
      .prepare(
        `SELECT
          source_host_id,
          target_host_id,
          COUNT(*) AS job_count,
          COALESCE(SUM(raw_bytes), 0) AS raw_bytes,
          COALESCE(SUM(wire_bytes), 0) AS wire_bytes
         FROM traffic_ledger
         WHERE recorded_at_ms >= ?
         GROUP BY source_host_id, target_host_id
         ORDER BY wire_bytes DESC`,
      )
      .all(cutoffMs) as Array<{
        source_host_id: string;
        target_host_id: string;
        job_count: number;
        raw_bytes: number;
        wire_bytes: number;
      }>;

    const recentRows = this.db
      .prepare(
        `SELECT * FROM traffic_ledger
         WHERE recorded_at_ms >= ?
         ORDER BY recorded_at_ms DESC, entry_id DESC
         LIMIT ?`,
      )
      .all(cutoffMs, safeLimit) as TrafficRow[];

    const totalRawBytes = totals.total_raw_bytes;
    const totalWireBytes = totals.total_wire_bytes;

    return {
      windowDays: safeDays,
      totalJobs: totals.total_jobs,
      totalRawBytes,
      totalPayloadBytes: totals.total_payload_bytes,
      totalWireBytes,
      totalControlBytes: totals.total_control_bytes,
      savedBytes: totalRawBytes - totalWireBytes,
      byHostPair: pairs.map((p) => ({
        sourceHostId: p.source_host_id,
        targetHostId: p.target_host_id,
        jobCount: p.job_count,
        rawBytes: p.raw_bytes,
        wireBytes: p.wire_bytes,
      })),
      recentEntries: recentRows.map(rowToTraffic),
    };
  }

  // ---- Approval Decisions ----

  recordApprovalPending(input: {
    readonly requestId: string;
    readonly threadId: string | null;
    readonly jobId?: string | null;
    readonly action: ApprovalDecisionRecord["action"];
    readonly summaryJson: string;
    readonly decidedValueJson?: string | null;
    readonly outcome?: ApprovalOutcome;
    readonly reason?: string | null;
  }): ApprovalDecisionRecord {
    const createdAtMs = this.now();
    const outcome = input.outcome ?? "pending";
    this.db
      .prepare(
        `INSERT INTO approval_decisions (
          request_id, thread_id, job_id, action, outcome, reason,
          summary_json, decided_value_json, created_at_ms, decided_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(request_id) DO UPDATE SET
          outcome = excluded.outcome,
          reason = excluded.reason,
          summary_json = excluded.summary_json,
          decided_value_json = COALESCE(excluded.decided_value_json, approval_decisions.decided_value_json)`,
      )
      .run(
        input.requestId,
        input.threadId,
        input.jobId ?? null,
        input.action,
        outcome,
        input.reason ?? null,
        input.summaryJson,
        input.decidedValueJson ?? null,
        createdAtMs,
      );
    return this.getApprovalDecision(input.requestId)!;
  }

  /**
   * Atomically transition an approved request to `consumed` exactly once so
   * replay or concurrent duplicate submissions are structurally impossible.
   */
  consumeApprovalDecision(requestId: string, nowMs = this.now()): boolean {
    const info = this.db
      .prepare(
        `UPDATE approval_decisions
         SET outcome = 'consumed', decided_at_ms = ?
         WHERE request_id = ? AND outcome = 'approved'`,
      )
      .run(nowMs, requestId);
    return Number(info.changes) === 1;
  }

  recordApprovalDecision(input: {
    readonly requestId: string;
    readonly threadId: string | null;
    readonly jobId?: string | null;
    readonly action: ApprovalDecisionRecord["action"];
    readonly outcome: ApprovalOutcome;
    readonly reason?: string | null;
    readonly summaryJson: string;
    readonly decidedValueJson?: string | null;
  }): ApprovalDecisionRecord {
    const nowMs = this.now();
    const decidedAtMs = input.outcome === "pending" ? null : nowMs;
    this.db
      .prepare(
        `INSERT INTO approval_decisions (
          request_id, thread_id, job_id, action, outcome, reason,
          summary_json, decided_value_json, created_at_ms, decided_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(request_id) DO UPDATE SET
          outcome = excluded.outcome,
          reason = excluded.reason,
          summary_json = excluded.summary_json,
          decided_value_json = excluded.decided_value_json,
          decided_at_ms = excluded.decided_at_ms`,
      )
      .run(
        input.requestId,
        input.threadId,
        input.jobId ?? null,
        input.action,
        input.outcome,
        input.reason ?? null,
        input.summaryJson,
        input.decidedValueJson ?? null,
        nowMs,
        decidedAtMs,
      );
    return this.getApprovalDecision(input.requestId)!;
  }

  getApprovalDecision(requestId: string): ApprovalDecisionRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM approval_decisions WHERE request_id = ?`)
      .get(requestId) as ApprovalRow | undefined;
    return row ? rowToApproval(row) : null;
  }

  listApprovalDecisions(
    filter: {
      readonly threadId?: string;
      readonly jobId?: string;
      readonly limit?: number;
    } = {},
  ): ApprovalDecisionRecord[] {
    const limit = Math.min(200, Math.max(1, Math.floor(filter.limit ?? 50)));
    if (filter.threadId && filter.jobId) {
      const rows = this.db
        .prepare(
          `SELECT * FROM approval_decisions
           WHERE thread_id = ? AND job_id = ?
           ORDER BY created_at_ms DESC LIMIT ?`,
        )
        .all(filter.threadId, filter.jobId, limit) as ApprovalRow[];
      return rows.map(rowToApproval);
    }
    if (filter.threadId) {
      const rows = this.db
        .prepare(
          `SELECT * FROM approval_decisions
           WHERE thread_id = ?
           ORDER BY created_at_ms DESC LIMIT ?`,
        )
        .all(filter.threadId, limit) as ApprovalRow[];
      return rows.map(rowToApproval);
    }
    if (filter.jobId) {
      const rows = this.db
        .prepare(
          `SELECT * FROM approval_decisions
           WHERE job_id = ?
           ORDER BY created_at_ms DESC LIMIT ?`,
        )
        .all(filter.jobId, limit) as ApprovalRow[];
      return rows.map(rowToApproval);
    }
    const rows = this.db
      .prepare(`SELECT * FROM approval_decisions ORDER BY created_at_ms DESC LIMIT ?`)
      .all(limit) as ApprovalRow[];
    return rows.map(rowToApproval);
  }
}
