import type {
  FindingSeverity, FindingState, FindingStatus, GateCommandResult, GateLedgerRecord,
  GateLedgerStatus, GateTier, PhaseKind, PhaseStatus, ReviewSeatRecord,
  ReviewSeatStatus, ReviewVerdictOutput, SessionCommitRecord, SessionEventRecord,
  SessionPhaseView, SessionStatus, SessionSummary, SessionWorktreeRecord,
  TierScope, TreeFingerprint, WorktreeState,
} from "../lib/domain-types.ts";
/** Row mappers extracted from `store-sqlite.ts` to keep repository modules compact. */
export type SqlRow = Readonly<Record<string, unknown>>;
export const str = (r: SqlRow, k: string): string => String(r[k] ?? "");
export const nstr = (r: SqlRow, k: string): string | null => (r[k] === null || r[k] === undefined ? null : String(r[k]));
export const num = (r: SqlRow, k: string): number => Number(r[k] ?? 0);
export const nnum = (r: SqlRow, k: string): number | null => (r[k] === null || r[k] === undefined ? null : Number(r[k]));
export const bool = (r: SqlRow, k: string): boolean => Number(r[k] ?? 0) !== 0;
export function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || raw.length === 0) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}
export interface SessionRecord extends SessionSummary {
  readonly checkpointSha: string | null;
}
export function mapSession(r: SqlRow): SessionRecord {
  return {
    sessionId: str(r, "id"), projectId: str(r, "project_id"), projectKey: str(r, "project_key"),
    hostId: str(r, "host_id"), environmentId: str(r, "environment_id"), repoPath: str(r, "repo_path"),
    baseBranch: str(r, "base_branch"), baseSha: nstr(r, "base_sha"), originThreadId: nstr(r, "origin_thread_id"),
    title: str(r, "title"), task: str(r, "task"), playbookId: nstr(r, "playbook_id"),
    playbookScope: nstr(r, "playbook_scope") as TierScope | null, activePhaseId: nstr(r, "active_phase_id"),
    status: str(r, "status") as SessionStatus, checkpointSha: nstr(r, "checkpoint_sha"),
    signoffApprovedAt: nnum(r, "signoff_approved_at"), signoffNote: nstr(r, "signoff_note"),
    decisions: parseJson<SessionSummary["decisions"]>(r["decisions_json"], []),
    parentSessionId: nstr(r, "lineage_parent_session_id"),
    waveLabel: nstr(r, "lineage_wave_label"),
    scopeGlobs: parseJson<string[]>(r["lineage_scope_globs_json"], []),
    createdAt: num(r, "created_at"), updatedAt: num(r, "updated_at"),
  };
}
export function mapPhase(r: SqlRow): SessionPhaseView {
  return {
    phaseId: str(r, "phase_id"), title: str(r, "title"), kind: str(r, "kind") as PhaseKind,
    status: str(r, "status") as PhaseStatus, visitCount: num(r, "visit_count"), note: nstr(r, "note"),
    optional: bool(r, "optional"), skillPackId: nstr(r, "skill_pack_id"),
    requireGateTier: nstr(r, "require_gate_tier") as GateTier | null,
    requireZeroBlockingFindings: bool(r, "require_zero_blocking"),
    requireHumanSignoff: bool(r, "require_human_signoff"), allowMultiCommit: bool(r, "allow_multi_commit"),
    updatedAt: num(r, "updated_at"),
  };
}
export function mapGate(r: SqlRow): GateLedgerRecord {
  const callerThreadId = nstr(r, "meta_caller_thread_id");
  const commandResultsJson = nstr(r, "evidence_command_results_json");
  const reusedFromLedgerId = nstr(r, "evidence_reused_from_ledger_id");
  return {
    id: str(r, "id"), sessionId: str(r, "session_id"), tier: str(r, "tier") as GateTier,
    status: str(r, "status") as GateLedgerStatus, commands: parseJson<string[]>(r["commands_json"], []),
    commandSetHash: nstr(r, "command_set_hash"),
    treeFingerprint: parseJson<TreeFingerprint | null>(r["tree_fingerprint_json"], null),
    headSha: nstr(r, "head_sha"), exitCode: nnum(r, "exit_code"), timedOut: bool(r, "timed_out"),
    durationMs: num(r, "duration_ms"), outputTail: str(r, "output_tail"),
    spillPath: nstr(r, "spill_path") ?? nstr(r, "meta_log_path"), jobId: nstr(r, "job_id"),
    ...(commandResultsJson !== null
      ? { commandResults: parseJson<GateCommandResult[]>(commandResultsJson, []) }
      : {}),
    ...(reusedFromLedgerId !== null ? { reusedFromLedgerId } : {}),
    ...(callerThreadId !== null ? { callerThreadId } : {}),
    createdAt: num(r, "created_at"), finishedAt: nnum(r, "finished_at"),
  };
}
export function mapSeat(r: SqlRow): ReviewSeatRecord {
  return {
    id: str(r, "id"), roundId: str(r, "round_id"), sessionId: str(r, "session_id"),
    seatKey: str(r, "seat_key"), angle: str(r, "angle"), fence: num(r, "fence"),
    status: str(r, "status") as ReviewSeatStatus, threadId: nstr(r, "thread_id"),
    providerId: nstr(r, "provider_id"), model: nstr(r, "model"), vendorFamily: nstr(r, "vendor_family"),
    degraded: bool(r, "degraded"), verdict: parseJson<ReviewVerdictOutput | null>(r["verdict_json"], null),
    error: nstr(r, "error"), startedAt: num(r, "started_at"), finishedAt: nnum(r, "finished_at"),
    softDeadlineAt: nnum(r, "meta_soft_deadline_at"),
    hardDeadlineAt: nnum(r, "meta_hard_deadline_at"),
    nudgedAt: nnum(r, "meta_nudged_at"),
    cascadeReason: nstr(r, "meta_cascade_reason"),
  };
}
export function mapFinding(r: SqlRow): FindingState {
  return {
    findingKey: str(r, "finding_key"), chainKey: str(r, "chain_key"),
    severity: str(r, "severity") as FindingSeverity, status: str(r, "status") as FindingStatus,
    title: str(r, "title"), detail: str(r, "detail"), file: nstr(r, "file"), line: nnum(r, "line"),
    proof: nstr(r, "proof"), symbolAnchor: nstr(r, "meta_symbol_anchor"),
    raisedBy: parseJson<string[]>(r["raised_by_json"], []),
    disputeCount: num(r, "dispute_count"), disputeReason: nstr(r, "dispute_reason"),
    waiveReason: nstr(r, "waive_reason"), closedBy: nstr(r, "closed_by"), updatedAt: num(r, "updated_at"),
  };
}
export function mapWorktree(r: SqlRow): SessionWorktreeRecord {
  const backing = nstr(r, "meta_backing");
  return {
    id: str(r, "id"), sessionId: str(r, "session_id"), label: str(r, "label"),
    path: str(r, "path"), branch: str(r, "branch"), state: str(r, "state") as WorktreeState,
    headSha: nstr(r, "head_sha"),
    environmentId: nstr(r, "meta_environment_id"),
    ...(backing === "bb_environment" || backing === "legacy_host" ? { backing } : {}),
    createdAt: num(r, "created_at"), updatedAt: num(r, "updated_at"),
  };
}
export function mapCommit(r: SqlRow): SessionCommitRecord {
  return {
    id: str(r, "id"), sessionId: str(r, "session_id"), sha: str(r, "sha"), message: str(r, "message"),
    paths: parseJson<string[]>(r["paths_json"], []), gateLedgerId: nstr(r, "gate_ledger_id"),
    createdAt: num(r, "created_at"),
  };
}
export function mapEvent(r: SqlRow): SessionEventRecord {
  return {
    seq: num(r, "seq"), sessionId: str(r, "session_id"), eventType: str(r, "event_type"),
    actor: str(r, "actor"), payload: parseJson<Record<string, unknown>>(r["payload_json"], {}),
    createdAt: num(r, "created_at"),
  };
}
