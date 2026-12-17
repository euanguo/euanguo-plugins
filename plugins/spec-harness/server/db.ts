import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  type AmendmentRecord,
  type AmendmentStatus,
  type AntiGoodhartReport,
  type AuditEventRecord,
  type CheckLedger,
  type CheckpointRecord,
  type ClarificationOption,
  type ClarificationRecord,
  type ClarificationStatus,
  DEFAULT_GLOBAL_SETTINGS,
  type DecisionClass,
  type EntryMode,
  type EphemeralRunProfile,
  type FindingRecord,
  type FindingStatus,
  type GateObligation,
  type GateRunSummary,
  type GlobalSettings,
  type ModelHealthRecord,
  type ModelStage,
  type OutOfScopeJustification,
  type ParallelIsolationMode,
  type PlanStatus,
  type PreflightReport,
  type ProjectConfig,
  type ReviewLens,
  type ReviewSnapshot,
  type ReviewVoteRecord,
  type ReviewVoteStatus,
  type RunOptionsOverride,
  type RunRecord,
  type RunStage,
  type RunStatus,
  type RunThreadRecord,
  type ScopeJudgeStatus,
  type SettledDecisionRecord,
  type SettledDecisionSource,
  type TreeFingerprint,
  type WaveExecutionMode,
  type WaveIsolationMode,
  type WaveMergeStatus,
  type WaveRecord,
  type WaveStatus,
  type WaveWorkerTier,
  globalSettingsSchema,
  projectConfigSchema,
} from "../lib/schemas.ts";
import type { StructuredReviewVerdict } from "./findings.ts";

export type SqlDatabase = Pick<
  ReturnType<BbPluginApi["storage"]["database"]>,
  "prepare"
>;

export const SPEC_HARNESS_MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS sh_settings (
     id            INTEGER PRIMARY KEY CHECK (id = 1),
     settings_json TEXT NOT NULL,
     updated_at    INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sh_projects (
     project_key       TEXT PRIMARY KEY,
     display_name      TEXT NOT NULL,
     bb_project_id     TEXT,
     identity_source   TEXT NOT NULL,
     normalized_remote TEXT,
     common_dir        TEXT,
     workspace_path    TEXT,
     host_id           TEXT,
     config_json       TEXT NOT NULL,
     updated_at        INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sh_runs (
     id                      TEXT PRIMARY KEY,
     project_key             TEXT NOT NULL,
     project_name            TEXT NOT NULL,
     bb_project_id           TEXT NOT NULL,
     environment_id          TEXT,
     environment_path        TEXT NOT NULL,
     host_id                 TEXT NOT NULL,
     change_id               TEXT NOT NULL,
     title                   TEXT NOT NULL,
     track                   TEXT NOT NULL,
     stage                   TEXT NOT NULL,
     status                  TEXT NOT NULL,
     base_sha                TEXT,
     current_wave_index      INTEGER NOT NULL DEFAULT 0,
     active_thread_id        TEXT,
     active_model_stage      TEXT,
     active_candidate_id     TEXT,
     active_provider_id      TEXT,
     active_model            TEXT,
     last_worker_provider_id TEXT,
     last_worker_model       TEXT,
     review_pre_fp_json      TEXT,
     review_round            INTEGER NOT NULL DEFAULT 0,
     premise_strikes         INTEGER NOT NULL DEFAULT 0,
     last_premise_hash       TEXT,
     tokens_used             INTEGER NOT NULL DEFAULT 0,
     preflight_json          TEXT,
     holdout_gate_json       TEXT,
     milestone_gate_json     TEXT,
     commit_sha              TEXT,
     blocked_reason          TEXT,
     started_at              INTEGER NOT NULL,
     updated_at              INTEGER NOT NULL,
     completed_at            INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sh_runs_project_updated
     ON sh_runs(project_key, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_sh_runs_active_thread
     ON sh_runs(active_thread_id)`,
  `CREATE TABLE IF NOT EXISTS sh_waves (
     id                  TEXT PRIMARY KEY,
     run_id              TEXT NOT NULL,
     seq                 INTEGER NOT NULL,
     title               TEXT NOT NULL,
     task_items_json     TEXT NOT NULL,
     allowed_scope_json  TEXT NOT NULL,
     exemplars_json      TEXT NOT NULL,
     negative_cases_json TEXT NOT NULL,
     status              TEXT NOT NULL,
     thread_id           TEXT,
     checkpoint_id       TEXT,
     fast_gate_json      TEXT,
     diff_guard_json     TEXT,
     summary             TEXT,
     created_at          INTEGER NOT NULL,
     updated_at          INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sh_waves_run_seq
     ON sh_waves(run_id, seq ASC)`,
  `CREATE TABLE IF NOT EXISTS sh_checkpoints (
     id             TEXT PRIMARY KEY,
     run_id         TEXT NOT NULL,
     wave_id        TEXT,
     head_sha       TEXT NOT NULL,
     stash_tree_sha TEXT,
     branch_name    TEXT,
     created_at     INTEGER NOT NULL,
     restored_at    INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sh_checkpoints_run
     ON sh_checkpoints(run_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sh_findings (
     id            TEXT PRIMARY KEY,
     run_id        TEXT NOT NULL,
     chain_key     TEXT NOT NULL,
     severity      TEXT NOT NULL,
     max_severity  TEXT NOT NULL,
     dimension     TEXT NOT NULL,
     file          TEXT,
     line          INTEGER,
     title         TEXT NOT NULL,
     detail        TEXT NOT NULL,
     fix           TEXT NOT NULL DEFAULT '',
     status        TEXT NOT NULL,
     closure_proof TEXT,
     review_round  INTEGER NOT NULL DEFAULT 0,
     created_at    INTEGER NOT NULL,
     updated_at    INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sh_findings_run
     ON sh_findings(run_id, status, severity)`,
  `CREATE TABLE IF NOT EXISTS sh_amendments (
     id              TEXT PRIMARY KEY,
     run_id          TEXT NOT NULL,
     wave_id         TEXT,
     target_file     TEXT NOT NULL,
     reason          TEXT NOT NULL,
     proposed_change TEXT NOT NULL,
     impact          TEXT NOT NULL DEFAULT '',
     status          TEXT NOT NULL,
     decision_note   TEXT,
     created_at      INTEGER NOT NULL,
     decided_at      INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sh_amendments_run
     ON sh_amendments(run_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sh_model_health (
     key                  TEXT PRIMARY KEY,
     host_id              TEXT NOT NULL,
     provider_id          TEXT NOT NULL,
     model                TEXT NOT NULL,
     quota_pool_key       TEXT,
     consecutive_failures INTEGER NOT NULL DEFAULT 0,
     cooldown_until       INTEGER,
     last_error           TEXT,
     updated_at           INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sh_events (
     id           TEXT PRIMARY KEY,
     run_id       TEXT NOT NULL,
     kind         TEXT NOT NULL,
     stage        TEXT,
     message      TEXT NOT NULL,
     payload_json TEXT NOT NULL DEFAULT '{}',
     created_at   INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sh_events_run_time
     ON sh_events(run_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sh_run_threads (
     thread_id   TEXT PRIMARY KEY,
     run_id      TEXT NOT NULL,
     stage       TEXT NOT NULL,
     provider_id TEXT NOT NULL,
     model       TEXT NOT NULL,
     created_at  INTEGER NOT NULL
   )`,
  `ALTER TABLE sh_runs ADD COLUMN attempted_candidates_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_runs ADD COLUMN compacted_threads_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_checkpoints ADD COLUMN untracked_files_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_runs ADD COLUMN auto_approve_plan INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE sh_runs ADD COLUMN plan_status TEXT NOT NULL DEFAULT 'none'`,
  `ALTER TABLE sh_runs ADD COLUMN plan_summary TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN wave_key TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE sh_waves ADD COLUMN depends_on_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_waves ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'serial'`,
  `ALTER TABLE sh_waves ADD COLUMN max_concurrency INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE sh_waves ADD COLUMN verify_commands_json TEXT NOT NULL DEFAULT '[]'`,
  `CREATE TABLE IF NOT EXISTS sh_clarifications (
     id                 TEXT PRIMARY KEY,
     run_id             TEXT NOT NULL,
     stage              TEXT NOT NULL,
     question           TEXT NOT NULL,
     context            TEXT NOT NULL DEFAULT '',
     options_json       TEXT NOT NULL DEFAULT '[]',
     recommended_option TEXT,
     status             TEXT NOT NULL,
     answer             TEXT,
     decision_class     TEXT,
     created_at         INTEGER NOT NULL,
     answered_at        INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sh_clarifications_run
     ON sh_clarifications(run_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sh_settled_decisions (
     id             TEXT PRIMARY KEY,
     run_id         TEXT NOT NULL,
     topic          TEXT NOT NULL,
     decision       TEXT NOT NULL,
     rationale      TEXT NOT NULL DEFAULT '',
     source         TEXT NOT NULL,
     source_id      TEXT,
     decision_class TEXT NOT NULL,
     created_at     INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sh_settled_decisions_run
     ON sh_settled_decisions(run_id, created_at ASC)`,
  `CREATE TABLE IF NOT EXISTS sh_review_votes (
     id             TEXT PRIMARY KEY,
     run_id         TEXT NOT NULL,
     review_round   INTEGER NOT NULL,
     slot_index     INTEGER NOT NULL,
     thread_id      TEXT NOT NULL,
     candidate_id   TEXT NOT NULL,
     provider_id    TEXT NOT NULL,
     model          TEXT NOT NULL,
     vendor_family  TEXT NOT NULL,
     lens           TEXT NOT NULL,
     status         TEXT NOT NULL,
     verdict        TEXT,
     summary        TEXT,
     findings_count INTEGER NOT NULL DEFAULT 0,
     verdict_json   TEXT,
     error          TEXT,
     created_at     INTEGER NOT NULL,
     completed_at   INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_sh_review_votes_run_round
     ON sh_review_votes(run_id, review_round DESC, slot_index ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_sh_review_votes_thread
     ON sh_review_votes(thread_id)`,
  `ALTER TABLE sh_runs ADD COLUMN max_wave_concurrency INTEGER NOT NULL DEFAULT 4`,
  `ALTER TABLE sh_runs ADD COLUMN effective_concurrency INTEGER NOT NULL DEFAULT 4`,
  `ALTER TABLE sh_waves ADD COLUMN worktree_path TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN branch_name TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN base_sha TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN merged_sha TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN merge_status TEXT NOT NULL DEFAULT 'none'`,
  `ALTER TABLE sh_waves ADD COLUMN active_candidate_id TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN active_provider_id TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN active_model TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN attempted_candidates_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_waves ADD COLUMN last_activity_at INTEGER`,
  `ALTER TABLE sh_waves ADD COLUMN last_side_effect_hash TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN stalled_at INTEGER`,
  `CREATE INDEX IF NOT EXISTS idx_sh_waves_thread
     ON sh_waves(thread_id)`,
  // Permanent tombstone registry of every Spec Harness managed thread and detected descendant.
  // Intentionally NEVER purged by deleteRun() so historical managed threads remain read-only forever.
  `CREATE TABLE IF NOT EXISTS sh_managed_threads (
     thread_id  TEXT PRIMARY KEY,
     run_id     TEXT,
     stage      TEXT,
     created_at INTEGER NOT NULL
   )`,
  `INSERT OR IGNORE INTO sh_managed_threads (thread_id, run_id, stage, created_at)
     SELECT thread_id, run_id, stage, created_at FROM sh_run_threads`,
  `ALTER TABLE sh_runs ADD COLUMN openspec_root TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN spec_location TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN origin_thread_id TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN last_parent_notice_key TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN last_parent_progress_at INTEGER`,
  `ALTER TABLE sh_runs ADD COLUMN active_duration_ms INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE sh_runs ADD COLUMN active_since INTEGER`,
  `ALTER TABLE sh_runs ADD COLUMN options_override_json TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN wip_commit_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE sh_waves ADD COLUMN isolation_hint TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN isolation_mode TEXT`,
  `ALTER TABLE sh_amendments ADD COLUMN scope_additions_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_amendments ADD COLUMN target_wave_key TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN base_branch TEXT`,
  `ALTER TABLE sh_checkpoints ADD COLUMN untracked_hashes_json TEXT NOT NULL DEFAULT '{}'`,
  `UPDATE sh_runs SET active_since = COALESCE(updated_at, started_at)
     WHERE active_since IS NULL AND status IN ('running', 'waiting_agent')`,
  `ALTER TABLE sh_runs ADD COLUMN openspec_archived_at INTEGER`,
  `UPDATE sh_runs SET openspec_archived_at = (
     SELECT MAX(created_at) FROM sh_events
     WHERE sh_events.run_id = sh_runs.id AND sh_events.kind = 'archive.openspec_archived'
   ) WHERE openspec_archived_at IS NULL`,
  `ALTER TABLE sh_waves ADD COLUMN post_submit_hashes_json TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN last_review_snapshot_json TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN warm_fix_attempts INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE sh_review_votes ADD COLUMN reused_from_thread_id TEXT`,
  `ALTER TABLE sh_review_votes ADD COLUMN reuse_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE sh_review_votes ADD COLUMN incremental_delta INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE sh_review_votes ADD COLUMN pre_send_updated_at INTEGER`,
  `ALTER TABLE sh_review_votes ADD COLUMN prior_output_hash TEXT`,
  `UPDATE sh_waves SET status = 'failed'
     WHERE status = 'running'
       AND run_id IN (SELECT id FROM sh_runs WHERE stage = 'remediation')`,
  `ALTER TABLE sh_findings ADD COLUMN dispute_status TEXT NOT NULL DEFAULT 'none'`,
  `ALTER TABLE sh_findings ADD COLUMN dispute_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE sh_findings ADD COLUMN dispute_category TEXT`,
  `ALTER TABLE sh_findings ADD COLUMN dispute_evidence TEXT`,
  `ALTER TABLE sh_findings ADD COLUMN dispute_rebuttal TEXT`,
  `ALTER TABLE sh_findings ADD COLUMN dispute_by_thread_id TEXT`,
  `ALTER TABLE sh_findings ADD COLUMN disputed_at INTEGER`,
  `ALTER TABLE sh_findings ADD COLUMN arbitration_note TEXT`,
  `ALTER TABLE sh_findings ADD COLUMN pending_waiver_reason TEXT`,
  `ALTER TABLE sh_findings ADD COLUMN pending_waiver_by_thread_id TEXT`,
  `ALTER TABLE sh_findings ADD COLUMN pending_waiver_at INTEGER`,
  `ALTER TABLE sh_waves ADD COLUMN out_of_scope_justifications_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_waves ADD COLUMN scope_judge_thread_id TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN scope_judge_status TEXT NOT NULL DEFAULT 'none'`,
  `ALTER TABLE sh_waves ADD COLUMN scope_judge_pre_fp_json TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN scope_judge_summary TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN parent_oversight_status TEXT NOT NULL DEFAULT 'none'`,
  `ALTER TABLE sh_runs ADD COLUMN parent_review_focus_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_runs ADD COLUMN parent_oversight_note TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN parent_oversight_updated_at INTEGER`,
  `ALTER TABLE sh_runs ADD COLUMN entry_mode TEXT NOT NULL DEFAULT 'explicit'`,
  `ALTER TABLE sh_runs ADD COLUMN ephemeral_profile_json TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN handoff_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE sh_runs ADD COLUMN skipped_stages_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_waves ADD COLUMN worker_tier TEXT NOT NULL DEFAULT 'standard'`,
  `ALTER TABLE sh_waves ADD COLUMN shape_reason TEXT`,
  `ALTER TABLE sh_waves ADD COLUMN replan_count INTEGER NOT NULL DEFAULT 0`,
  // Route-B append-only migrations (never modify/insert before index 106).
  `ALTER TABLE sh_runs ADD COLUMN verified_fingerprint_json TEXT`,
  `ALTER TABLE sh_runs ADD COLUMN gate_obligations_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sh_runs ADD COLUMN check_ledger_json TEXT NOT NULL DEFAULT '{"entries":[]}'`,
  `ALTER TABLE sh_run_threads ADD COLUMN review_round INTEGER`,
];

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface RawRunRow {
  id: string;
  project_key: string;
  project_name: string;
  bb_project_id: string;
  environment_id: string | null;
  environment_path: string;
  host_id: string;
  openspec_root?: string | null;
  spec_location?: RunRecord["specLocation"];
  change_id: string;
  title: string;
  track: RunRecord["track"];
  stage: RunStage;
  status: RunStatus;
  base_sha: string | null;
  base_branch?: string | null;
  current_wave_index: number;
  active_thread_id: string | null;
  origin_thread_id?: string | null;
  last_parent_notice_key?: string | null;
  last_parent_progress_at?: number | null;
  parent_oversight_status?: RunRecord["parentOversightStatus"];
  parent_review_focus_json?: string | null;
  parent_oversight_note?: string | null;
  parent_oversight_updated_at?: number | null;
  active_model_stage: ModelStage | null;
  active_candidate_id: string | null;
  active_provider_id: string | null;
  active_model: string | null;
  last_worker_provider_id: string | null;
  last_worker_model: string | null;
  review_pre_fp_json: string | null;
  last_review_snapshot_json?: string | null;
  review_round: number;
  premise_strikes: number;
  last_premise_hash: string | null;
  tokens_used: number;
  attempted_candidates_json?: string;
  compacted_threads_json?: string;
  auto_approve_plan?: number;
  plan_status?: PlanStatus;
  plan_summary?: string | null;
  max_wave_concurrency?: number;
  effective_concurrency?: number;
  preflight_json: string | null;
  verified_fingerprint_json?: string | null;
  gate_obligations_json?: string | null;
  check_ledger_json?: string | null;
  holdout_gate_json: string | null;
  milestone_gate_json: string | null;
  commit_sha: string | null;
  blocked_reason: string | null;
  active_duration_ms?: number | null;
  active_since?: number | null;
  options_override_json?: string | null;
  entry_mode?: EntryMode | null;
  ephemeral_profile_json?: string | null;
  handoff_count?: number | null;
  skipped_stages_json?: string | null;
  wip_commit_count?: number | null;
  openspec_archived_at?: number | null;
  started_at: number;
  updated_at: number;
  completed_at: number | null;
}

function mapRunRow(row: RawRunRow): RunRecord {
  return {
    id: row.id,
    projectKey: row.project_key,
    projectName: row.project_name,
    bbProjectId: row.bb_project_id,
    environmentId: row.environment_id,
    environmentPath: row.environment_path,
    hostId: row.host_id,
    openspecRoot: row.openspec_root ?? null,
    specLocation: row.spec_location ?? null,
    changeId: row.change_id,
    title: row.title,
    track: row.track,
    stage: row.stage,
    status: row.status,
    baseSha: row.base_sha,
    baseBranch: row.base_branch ?? null,
    currentWaveIndex: row.current_wave_index,
    activeThreadId: row.active_thread_id,
    originThreadId: row.origin_thread_id ?? null,
    lastParentNoticeKey: row.last_parent_notice_key ?? null,
    lastParentProgressAt: row.last_parent_progress_at ?? null,
    parentOversightStatus: row.parent_oversight_status ?? "none",
    parentReviewFocus: safeParseJson<string[]>(row.parent_review_focus_json, []),
    parentOversightNote: row.parent_oversight_note ?? null,
    parentOversightUpdatedAt: row.parent_oversight_updated_at ?? null,
    activeModelStage: row.active_model_stage,
    activeCandidateId: row.active_candidate_id,
    activeProviderId: row.active_provider_id,
    activeModel: row.active_model,
    lastWorkerProviderId: row.last_worker_provider_id,
    lastWorkerModel: row.last_worker_model,
    reviewPreFingerprint: safeParseJson<TreeFingerprint | null>(row.review_pre_fp_json, null),
    lastReviewSnapshot: safeParseJson<ReviewSnapshot | null>(
      row.last_review_snapshot_json,
      null,
    ),
    reviewRound: row.review_round,
    premiseStrikes: row.premise_strikes,
    lastPremiseHash: row.last_premise_hash,
    tokensUsed: row.tokens_used,
    attemptedCandidateIds: safeParseJson<string[]>(row.attempted_candidates_json, []),
    compactedThreadIds: safeParseJson<string[]>(row.compacted_threads_json, []),
    autoApprovePlan: Boolean(row.auto_approve_plan),
    planStatus: row.plan_status ?? "none",
    planSummary: row.plan_summary ?? null,
    maxWaveConcurrency: row.max_wave_concurrency ?? 4,
    effectiveConcurrency: row.effective_concurrency ?? 4,
    preflight: safeParseJson<PreflightReport | null>(row.preflight_json, null),
    verifiedFingerprint: safeParseJson<TreeFingerprint | null>(
      row.verified_fingerprint_json,
      null,
    ),
    gateObligations: safeParseJson<GateObligation[]>(row.gate_obligations_json, []),
    checkLedger: safeParseJson<CheckLedger>(row.check_ledger_json, { entries: [] }),
    holdoutGate: safeParseJson<GateRunSummary | null>(row.holdout_gate_json, null),
    milestoneGate: safeParseJson<GateRunSummary | null>(row.milestone_gate_json, null),
    commitSha: row.commit_sha,
    blockedReason: row.blocked_reason,
    activeDurationMs: row.active_duration_ms ?? 0,
    activeSince: row.active_since ?? null,
    optionsOverride: safeParseJson<RunOptionsOverride | null>(row.options_override_json, null),
    entryMode: row.entry_mode ?? "explicit",
    ephemeralProfile: safeParseJson<EphemeralRunProfile | null>(row.ephemeral_profile_json, null),
    handoffCount: row.handoff_count ?? 0,
    skippedStages: safeParseJson<RunStage[]>(row.skipped_stages_json, []),
    wipCommitCount: row.wip_commit_count ?? 0,
    openspecArchivedAt: row.openspec_archived_at ?? null,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

interface RawWaveRow {
  id: string;
  run_id: string;
  seq: number;
  wave_key?: string;
  title: string;
  depends_on_json?: string;
  execution_mode?: WaveExecutionMode;
  isolation_hint?: ParallelIsolationMode | null;
  isolation_mode?: WaveIsolationMode | null;
  max_concurrency?: number;
  task_items_json: string;
  allowed_scope_json: string;
  exemplars_json: string;
  negative_cases_json: string;
  verify_commands_json?: string;
  worker_tier?: WaveWorkerTier | null;
  shape_reason?: string | null;
  replan_count?: number | null;
  status: WaveStatus;
  thread_id: string | null;
  checkpoint_id: string | null;
  worktree_path?: string | null;
  branch_name?: string | null;
  base_sha?: string | null;
  merged_sha?: string | null;
  merge_status?: WaveMergeStatus;
  active_candidate_id?: string | null;
  active_provider_id?: string | null;
  active_model?: string | null;
  attempted_candidates_json?: string;
  last_activity_at?: number | null;
  last_side_effect_hash?: string | null;
  stalled_at?: number | null;
  warm_fix_attempts?: number | null;
  post_submit_hashes_json?: string | null;
  out_of_scope_justifications_json?: string | null;
  scope_judge_thread_id?: string | null;
  scope_judge_status?: ScopeJudgeStatus | null;
  scope_judge_pre_fp_json?: string | null;
  scope_judge_summary?: string | null;
  fast_gate_json: string | null;
  diff_guard_json: string | null;
  summary: string | null;
  created_at: number;
  updated_at: number;
}

function mapWaveRow(row: RawWaveRow): WaveRecord {
  return {
    id: row.id,
    runId: row.run_id,
    seq: row.seq,
    waveKey: row.wave_key || `w${row.seq}`,
    title: row.title,
    dependsOn: safeParseJson<string[]>(row.depends_on_json, []),
    executionMode: row.execution_mode ?? "serial",
    ...(row.isolation_hint ? { isolationHint: row.isolation_hint } : {}),
    isolationMode: row.isolation_mode ?? null,
    maxConcurrency: row.max_concurrency ?? 1,
    taskItems: safeParseJson<string[]>(row.task_items_json, []),
    allowedScope: safeParseJson<string[]>(row.allowed_scope_json, []),
    exemplars: safeParseJson<string[]>(row.exemplars_json, []),
    negativeCases: safeParseJson<string[]>(row.negative_cases_json, []),
    verifyCommands: safeParseJson<string[]>(row.verify_commands_json, []),
    workerTier: row.worker_tier ?? "standard",
    shapeReason: row.shape_reason ?? null,
    replanCount: row.replan_count ?? 0,
    status: row.status,
    threadId: row.thread_id,
    checkpointId: row.checkpoint_id,
    worktreePath: row.worktree_path ?? null,
    branchName: row.branch_name ?? null,
    baseSha: row.base_sha ?? null,
    mergedSha: row.merged_sha ?? null,
    mergeStatus: row.merge_status ?? "none",
    activeCandidateId: row.active_candidate_id ?? null,
    activeProviderId: row.active_provider_id ?? null,
    activeModel: row.active_model ?? null,
    attemptedCandidateIds: safeParseJson<string[]>(row.attempted_candidates_json, []),
    lastActivityAt: row.last_activity_at ?? null,
    lastSideEffectHash: row.last_side_effect_hash ?? null,
    stalledAt: row.stalled_at ?? null,
    warmFixAttempts: row.warm_fix_attempts ?? 0,
    postSubmitFileHashes: safeParseJson<Record<string, string> | null>(
      row.post_submit_hashes_json,
      null,
    ),
    outOfScopeJustifications: safeParseJson<OutOfScopeJustification[]>(
      row.out_of_scope_justifications_json,
      [],
    ),
    scopeJudgeThreadId: row.scope_judge_thread_id ?? null,
    scopeJudgeStatus: row.scope_judge_status ?? "none",
    scopeJudgePreFingerprint: safeParseJson<TreeFingerprint | null>(
      row.scope_judge_pre_fp_json,
      null,
    ),
    scopeJudgeSummary: row.scope_judge_summary ?? null,
    fastGate: safeParseJson<GateRunSummary | null>(row.fast_gate_json, null),
    diffGuard: safeParseJson<AntiGoodhartReport | null>(row.diff_guard_json, null),
    summary: row.summary,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface RawFindingRow {
  id: string;
  run_id: string;
  chain_key: string;
  severity: FindingRecord["severity"];
  max_severity: FindingRecord["maxSeverity"];
  dimension: FindingRecord["dimension"];
  file: string | null;
  line: number | null;
  title: string;
  detail: string;
  fix: string;
  status: FindingStatus;
  closure_proof: string | null;
  dispute_status?: FindingRecord["disputeStatus"] | null;
  dispute_count?: number | null;
  dispute_category?: FindingRecord["disputeCategory"] | null;
  dispute_evidence?: string | null;
  dispute_rebuttal?: string | null;
  dispute_by_thread_id?: string | null;
  disputed_at?: number | null;
  arbitration_note?: string | null;
  pending_waiver_reason?: string | null;
  pending_waiver_by_thread_id?: string | null;
  pending_waiver_at?: number | null;
  review_round: number;
  created_at: number;
  updated_at: number;
}

function mapFindingRow(row: RawFindingRow): FindingRecord {
  return {
    id: row.id,
    runId: row.run_id,
    chainKey: row.chain_key,
    severity: row.severity,
    maxSeverity: row.max_severity,
    dimension: row.dimension,
    file: row.file,
    line: row.line,
    title: row.title,
    detail: row.detail,
    fix: row.fix,
    status: row.status,
    closureProof: row.closure_proof,
    disputeStatus: row.dispute_status ?? "none",
    disputeCount: row.dispute_count ?? 0,
    disputeCategory: row.dispute_category ?? null,
    disputeEvidence: row.dispute_evidence ?? null,
    disputeRebuttal: row.dispute_rebuttal ?? null,
    disputeByThreadId: row.dispute_by_thread_id ?? null,
    disputedAt: row.disputed_at ?? null,
    arbitrationNote: row.arbitration_note ?? null,
    pendingWaiverReason: row.pending_waiver_reason ?? null,
    pendingWaiverByThreadId: row.pending_waiver_by_thread_id ?? null,
    pendingWaiverAt: row.pending_waiver_at ?? null,
    reviewRound: row.review_round,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface RawAmendmentRow {
  id: string;
  run_id: string;
  wave_id: string | null;
  target_file: string;
  reason: string;
  proposed_change: string;
  impact: string;
  scope_additions_json?: string | null;
  target_wave_key?: string | null;
  status: AmendmentStatus;
  decision_note: string | null;
  created_at: number;
  decided_at: number | null;
}

function mapAmendmentRow(row: RawAmendmentRow): AmendmentRecord {
  return {
    id: row.id,
    runId: row.run_id,
    waveId: row.wave_id,
    targetFile: row.target_file,
    reason: row.reason,
    proposedChange: row.proposed_change,
    impact: row.impact,
    scopeAdditions: safeParseJson<string[]>(row.scope_additions_json, []),
    targetWaveKey: row.target_wave_key ?? null,
    status: row.status,
    decisionNote: row.decision_note,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  };
}

interface RawCheckpointRow {
  id: string;
  run_id: string;
  wave_id: string | null;
  head_sha: string;
  stash_tree_sha: string | null;
  branch_name: string | null;
  untracked_files_json?: string;
  untracked_hashes_json?: string;
  created_at: number;
  restored_at: number | null;
}

function mapCheckpointRow(row: RawCheckpointRow): CheckpointRecord {
  return {
    id: row.id,
    runId: row.run_id,
    waveId: row.wave_id,
    headSha: row.head_sha,
    stashTreeSha: row.stash_tree_sha,
    branchName: row.branch_name,
    untrackedFiles: safeParseJson<string[]>(row.untracked_files_json, []),
    untrackedHashes: safeParseJson<Record<string, string>>(row.untracked_hashes_json, {}),
    createdAt: row.created_at,
    restoredAt: row.restored_at,
  };
}

interface RawHealthRow {
  key: string;
  host_id: string;
  provider_id: string;
  model: string;
  quota_pool_key: string | null;
  consecutive_failures: number;
  cooldown_until: number | null;
  last_error: string | null;
  updated_at: number;
}

function mapHealthRow(row: RawHealthRow): ModelHealthRecord {
  return {
    key: row.key,
    hostId: row.host_id,
    providerId: row.provider_id,
    model: row.model,
    quotaPoolKey: row.quota_pool_key,
    consecutiveFailures: row.consecutive_failures,
    cooldownUntil: row.cooldown_until,
    lastError: row.last_error,
    updatedAt: row.updated_at,
  };
}

interface RawEventRow {
  id: string;
  run_id: string;
  kind: string;
  stage: RunStage | null;
  message: string;
  payload_json: string;
  created_at: number;
}

function mapEventRow(row: RawEventRow): AuditEventRecord {
  return {
    id: row.id,
    runId: row.run_id,
    kind: row.kind,
    stage: row.stage,
    message: row.message,
    payload: safeParseJson<Record<string, unknown>>(row.payload_json, {}),
    createdAt: row.created_at,
  };
}

interface RawClarificationRow {
  id: string;
  run_id: string;
  stage: RunStage;
  question: string;
  context: string;
  options_json: string;
  recommended_option: string | null;
  status: ClarificationStatus;
  answer: string | null;
  decision_class: DecisionClass | null;
  created_at: number;
  answered_at: number | null;
}

function mapClarificationRow(row: RawClarificationRow): ClarificationRecord {
  return {
    id: row.id,
    runId: row.run_id,
    stage: row.stage,
    question: row.question,
    context: row.context,
    options: safeParseJson<ClarificationOption[]>(row.options_json, []),
    recommendedOption: row.recommended_option,
    status: row.status,
    answer: row.answer,
    decisionClass: row.decision_class,
    createdAt: row.created_at,
    answeredAt: row.answered_at,
  };
}

interface RawSettledDecisionRow {
  id: string;
  run_id: string;
  topic: string;
  decision: string;
  rationale: string;
  source: SettledDecisionSource;
  source_id: string | null;
  decision_class: DecisionClass;
  created_at: number;
}

function mapSettledDecisionRow(row: RawSettledDecisionRow): SettledDecisionRecord {
  return {
    id: row.id,
    runId: row.run_id,
    topic: row.topic,
    decision: row.decision,
    rationale: row.rationale,
    source: row.source,
    sourceId: row.source_id,
    decisionClass: row.decision_class,
    createdAt: row.created_at,
  };
}

interface RawReviewVoteRow {
  id: string;
  run_id: string;
  review_round: number;
  slot_index: number;
  thread_id: string;
  candidate_id: string;
  provider_id: string;
  model: string;
  vendor_family: string;
  lens: ReviewLens;
  status: ReviewVoteStatus;
  verdict: "pass" | "fail" | null;
  summary: string | null;
  findings_count: number;
  reused_from_thread_id?: string | null;
  reuse_count?: number | null;
  incremental_delta?: number | null;
  pre_send_updated_at?: number | null;
  prior_output_hash?: string | null;
  verdict_json: string | null;
  error: string | null;
  created_at: number;
  completed_at: number | null;
}

function mapReviewVoteRow(row: RawReviewVoteRow): ReviewVoteRecord {
  return {
    id: row.id,
    runId: row.run_id,
    reviewRound: row.review_round,
    slotIndex: row.slot_index,
    threadId: row.thread_id,
    candidateId: row.candidate_id,
    providerId: row.provider_id,
    model: row.model,
    vendorFamily: row.vendor_family,
    lens: row.lens,
    status: row.status,
    verdict: row.verdict,
    summary: row.summary,
    findingsCount: row.findings_count,
    reusedFromThreadId: row.reused_from_thread_id ?? null,
    reuseCount: row.reuse_count ?? 0,
    incrementalDelta: Boolean(row.incremental_delta),
    preSendUpdatedAt: row.pre_send_updated_at ?? null,
    priorOutputHash: row.prior_output_hash ?? null,
    error: row.error,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

export function createSpecHarnessStore(db: SqlDatabase) {
  return {
    getSettings(): GlobalSettings {
      const row = db
        .prepare("SELECT settings_json FROM sh_settings WHERE id = 1")
        .get() as { settings_json: string } | undefined;
      if (!row) return DEFAULT_GLOBAL_SETTINGS;
      const parsed = globalSettingsSchema.safeParse(
        safeParseJson<unknown>(row.settings_json, DEFAULT_GLOBAL_SETTINGS),
      );
      return parsed.success ? parsed.data : DEFAULT_GLOBAL_SETTINGS;
    },

    saveSettings(settings: GlobalSettings): GlobalSettings {
      const validated = globalSettingsSchema.parse(settings);
      db.prepare(
        `INSERT INTO sh_settings (id, settings_json, updated_at)
         VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           settings_json = excluded.settings_json,
           updated_at = excluded.updated_at`,
      ).run(JSON.stringify(validated), Date.now());
      return validated;
    },

    upsertProject(config: ProjectConfig): ProjectConfig {
      const validated = projectConfigSchema.parse(config);
      db.prepare(
        `INSERT INTO sh_projects (
           project_key, display_name, bb_project_id, identity_source,
           normalized_remote, common_dir, workspace_path, host_id, config_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key) DO UPDATE SET
           display_name = excluded.display_name,
           bb_project_id = COALESCE(excluded.bb_project_id, sh_projects.bb_project_id),
           identity_source = excluded.identity_source,
           normalized_remote = COALESCE(excluded.normalized_remote, sh_projects.normalized_remote),
           common_dir = COALESCE(excluded.common_dir, sh_projects.common_dir),
           workspace_path = COALESCE(excluded.workspace_path, sh_projects.workspace_path),
           host_id = COALESCE(excluded.host_id, sh_projects.host_id),
           config_json = excluded.config_json,
           updated_at = excluded.updated_at`,
      ).run(
        validated.projectKey,
        validated.displayName,
        validated.bbProjectId,
        validated.identitySource,
        validated.normalizedRemote,
        validated.commonDir,
        validated.workspacePath,
        validated.hostId,
        JSON.stringify(validated),
        validated.updatedAt,
      );
      return validated;
    },

    getProject(projectKey: string): ProjectConfig | null {
      const row = db
        .prepare("SELECT config_json FROM sh_projects WHERE project_key = ?")
        .get(projectKey) as { config_json: string } | undefined;
      if (!row) return null;
      const parsed = projectConfigSchema.safeParse(safeParseJson<unknown>(row.config_json, null));
      return parsed.success ? parsed.data : null;
    },

    findProjectByBbProjectId(bbProjectId: string): ProjectConfig | null {
      const row = db
        .prepare(
          "SELECT config_json FROM sh_projects WHERE bb_project_id = ? ORDER BY updated_at DESC LIMIT 1",
        )
        .get(bbProjectId) as { config_json: string } | undefined;
      if (!row) return null;
      const parsed = projectConfigSchema.safeParse(safeParseJson<unknown>(row.config_json, null));
      return parsed.success ? parsed.data : null;
    },

    listProjects(): ProjectConfig[] {
      const rows = db
        .prepare("SELECT config_json FROM sh_projects ORDER BY updated_at DESC")
        .all() as Array<{ config_json: string }>;
      const out: ProjectConfig[] = [];
      for (const row of rows) {
        const parsed = projectConfigSchema.safeParse(safeParseJson<unknown>(row.config_json, null));
        if (parsed.success) out.push(parsed.data);
      }
      return out;
    },

    insertRun(run: RunRecord): void {
      const isActive = run.status === "running" || run.status === "waiting_agent";
      const initialActiveDurationMs = Math.max(0, run.activeDurationMs ?? 0);
      const initialActiveSince =
        run.activeSince !== undefined
          ? run.activeSince
          : isActive
            ? run.startedAt
            : null;
      db.prepare(
        `INSERT INTO sh_runs (
           id, project_key, project_name, bb_project_id, environment_id, environment_path,
           host_id, openspec_root, spec_location, change_id, title, track, stage, status, base_sha, base_branch, current_wave_index,
           active_thread_id, origin_thread_id, last_parent_notice_key, last_parent_progress_at,
           parent_oversight_status, parent_review_focus_json, parent_oversight_note, parent_oversight_updated_at,
           active_model_stage, active_candidate_id, active_provider_id,
           active_model, last_worker_provider_id, last_worker_model, review_pre_fp_json,
           last_review_snapshot_json,
           review_round, premise_strikes, last_premise_hash, tokens_used,
           attempted_candidates_json, compacted_threads_json,
           auto_approve_plan, plan_status, plan_summary,
           max_wave_concurrency, effective_concurrency,
           preflight_json, verified_fingerprint_json, gate_obligations_json, check_ledger_json,
           holdout_gate_json, milestone_gate_json, commit_sha, blocked_reason,
           active_duration_ms, active_since, options_override_json, entry_mode, ephemeral_profile_json, handoff_count, skipped_stages_json, wip_commit_count,
           openspec_archived_at,
           started_at, updated_at, completed_at
         ) VALUES (
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         )`,
      ).run(
        run.id,
        run.projectKey,
        run.projectName,
        run.bbProjectId,
        run.environmentId,
        run.environmentPath,
        run.hostId,
        run.openspecRoot ?? null,
        run.specLocation ?? null,
        run.changeId,
        run.title,
        run.track,
        run.stage,
        run.status,
        run.baseSha,
        run.baseBranch ?? null,
        run.currentWaveIndex,
        run.activeThreadId,
        run.originThreadId ?? null,
        run.lastParentNoticeKey ?? null,
        run.lastParentProgressAt ?? null,
        run.parentOversightStatus ?? "none",
        JSON.stringify(run.parentReviewFocus ?? []),
        run.parentOversightNote ?? null,
        run.parentOversightUpdatedAt ?? null,
        run.activeModelStage,
        run.activeCandidateId,
        run.activeProviderId,
        run.activeModel,
        run.lastWorkerProviderId,
        run.lastWorkerModel,
        run.reviewPreFingerprint ? JSON.stringify(run.reviewPreFingerprint) : null,
        run.lastReviewSnapshot ? JSON.stringify(run.lastReviewSnapshot) : null,
        run.reviewRound,
        run.premiseStrikes,
        run.lastPremiseHash,
        run.tokensUsed,
        JSON.stringify(run.attemptedCandidateIds ?? []),
        JSON.stringify(run.compactedThreadIds ?? []),
        run.autoApprovePlan ? 1 : 0,
        run.planStatus ?? "none",
        run.planSummary ?? null,
        run.maxWaveConcurrency ?? 4,
        run.effectiveConcurrency ?? 4,
        run.preflight ? JSON.stringify(run.preflight) : null,
        run.verifiedFingerprint ? JSON.stringify(run.verifiedFingerprint) : null,
        JSON.stringify(run.gateObligations ?? []),
        JSON.stringify(run.checkLedger ?? { entries: [] }),
        run.holdoutGate ? JSON.stringify(run.holdoutGate) : null,
        run.milestoneGate ? JSON.stringify(run.milestoneGate) : null,
        run.commitSha,
        run.blockedReason,
        initialActiveDurationMs,
        initialActiveSince,
        run.optionsOverride ? JSON.stringify(run.optionsOverride) : null,
        run.entryMode ?? "explicit",
        run.ephemeralProfile ? JSON.stringify(run.ephemeralProfile) : null,
        run.handoffCount ?? 0,
        JSON.stringify(run.skippedStages ?? []),
        run.wipCommitCount ?? 0,
        run.openspecArchivedAt ?? null,
        run.startedAt,
        run.updatedAt,
        run.completedAt,
      );
    },

    updateRun(run: RunRecord): void {
      const prev = db
        .prepare(
          "SELECT status, active_duration_ms, active_since, started_at, updated_at, base_branch, verified_fingerprint_json, gate_obligations_json, check_ledger_json, options_override_json, entry_mode, ephemeral_profile_json, handoff_count, skipped_stages_json, wip_commit_count, openspec_archived_at, last_review_snapshot_json, parent_oversight_status, parent_review_focus_json, parent_oversight_note, parent_oversight_updated_at FROM sh_runs WHERE id = ?",
        )
        .get(run.id) as
        | {
            status: RunStatus;
            active_duration_ms?: number | null;
            active_since?: number | null;
            started_at: number;
            updated_at: number;
            base_branch?: string | null;
            verified_fingerprint_json?: string | null;
            gate_obligations_json?: string | null;
            check_ledger_json?: string | null;
            options_override_json?: string | null;
            entry_mode?: EntryMode | null;
            ephemeral_profile_json?: string | null;
            handoff_count?: number | null;
            skipped_stages_json?: string | null;
            wip_commit_count?: number | null;
            openspec_archived_at?: number | null;
            last_review_snapshot_json?: string | null;
            parent_oversight_status?: RunRecord["parentOversightStatus"];
            parent_review_focus_json?: string | null;
            parent_oversight_note?: string | null;
            parent_oversight_updated_at?: number | null;
          }
        | undefined;
      const nowTs = run.updatedAt || Date.now();
      const prevActive = prev
        ? prev.status === "running" || prev.status === "waiting_agent"
        : false;
      const nextActive = run.status === "running" || run.status === "waiting_agent";
      let nextActiveDurationMs = Math.max(0, prev?.active_duration_ms ?? run.activeDurationMs ?? 0);
      let nextActiveSince: number | null = prev?.active_since ?? null;
      if (prev) {
        const legacyFallbackSince = prev.updated_at || prev.started_at;
        if (prevActive && !nextActive) {
          const since = prev.active_since ?? legacyFallbackSince;
          nextActiveDurationMs += Math.max(0, nowTs - since);
          nextActiveSince = null;
        } else if (!prevActive && nextActive) {
          nextActiveSince = nowTs;
        } else if (prevActive && nextActive) {
          nextActiveSince = prev.active_since ?? legacyFallbackSince;
        } else {
          nextActiveSince = null;
        }
      } else {
        nextActiveSince = nextActive ? nowTs : null;
      }
      const nextBaseBranch =
        run.baseBranch !== undefined ? run.baseBranch : (prev?.base_branch ?? null);
      const nextOptionsOverrideJson =
        run.optionsOverride !== undefined
          ? run.optionsOverride
            ? JSON.stringify(run.optionsOverride)
            : null
          : (prev?.options_override_json ?? null);
      const nextEntryMode: EntryMode =
        run.entryMode !== undefined ? run.entryMode : (prev?.entry_mode ?? "explicit");
      const nextEphemeralProfileJson =
        run.ephemeralProfile !== undefined
          ? run.ephemeralProfile
            ? JSON.stringify(run.ephemeralProfile)
            : null
          : (prev?.ephemeral_profile_json ?? null);
      const nextHandoffCount =
        run.handoffCount !== undefined
          ? Math.max(0, run.handoffCount)
          : Math.max(0, prev?.handoff_count ?? 0);
      const nextSkippedStagesJson =
        run.skippedStages !== undefined
          ? JSON.stringify(Array.from(new Set(run.skippedStages)))
          : (prev?.skipped_stages_json ?? "[]");
      const nextWipCommitCount =
        run.wipCommitCount !== undefined
          ? Math.max(0, run.wipCommitCount)
          : Math.max(0, prev?.wip_commit_count ?? 0);
      const nextOpenspecArchivedAt =
        run.openspecArchivedAt !== undefined
          ? run.openspecArchivedAt
          : (prev?.openspec_archived_at ?? null);
      const nextLastReviewSnapshotJson =
        run.lastReviewSnapshot !== undefined
          ? run.lastReviewSnapshot
            ? JSON.stringify(run.lastReviewSnapshot)
            : null
          : (prev?.last_review_snapshot_json ?? null);
      const nextParentOversightStatus =
        run.parentOversightStatus !== undefined
          ? run.parentOversightStatus
          : (prev?.parent_oversight_status ?? "none");
      const nextParentReviewFocusJson =
        run.parentReviewFocus !== undefined
          ? JSON.stringify(run.parentReviewFocus)
          : (prev?.parent_review_focus_json ?? "[]");
      const nextParentOversightNote =
        run.parentOversightNote !== undefined
          ? run.parentOversightNote
          : (prev?.parent_oversight_note ?? null);
      const nextParentOversightUpdatedAt =
        run.parentOversightUpdatedAt !== undefined
          ? run.parentOversightUpdatedAt
          : (prev?.parent_oversight_updated_at ?? null);
      const nextVerifiedFingerprintJson =
        run.verifiedFingerprint !== undefined
          ? run.verifiedFingerprint
            ? JSON.stringify(run.verifiedFingerprint)
            : null
          : (prev?.verified_fingerprint_json ?? null);
      const nextGateObligationsJson =
        run.gateObligations !== undefined
          ? JSON.stringify(run.gateObligations)
          : (prev?.gate_obligations_json ?? "[]");
      const nextCheckLedgerJson =
        run.checkLedger !== undefined
          ? JSON.stringify(run.checkLedger ?? { entries: [] })
          : (prev?.check_ledger_json ?? '{"entries":[]}');

      db.prepare(
        `UPDATE sh_runs SET
           openspec_root = ?,
           spec_location = ?,
           track = ?,
           stage = ?,
           status = ?,
           base_sha = ?,
           base_branch = ?,
           current_wave_index = ?,
           active_thread_id = ?,
           parent_oversight_status = ?,
           parent_review_focus_json = ?,
           parent_oversight_note = ?,
           parent_oversight_updated_at = ?,
           active_model_stage = ?,
           active_candidate_id = ?,
           active_provider_id = ?,
           active_model = ?,
           last_worker_provider_id = ?,
           last_worker_model = ?,
           review_pre_fp_json = ?,
           last_review_snapshot_json = ?,
           review_round = ?,
           premise_strikes = ?,
           last_premise_hash = ?,
           tokens_used = ?,
           attempted_candidates_json = ?,
           compacted_threads_json = ?,
           auto_approve_plan = ?,
           plan_status = ?,
           plan_summary = ?,
           max_wave_concurrency = ?,
           effective_concurrency = ?,
           preflight_json = ?,
           verified_fingerprint_json = ?,
           gate_obligations_json = ?,
           check_ledger_json = ?,
           holdout_gate_json = ?,
           milestone_gate_json = ?,
           commit_sha = ?,
           blocked_reason = ?,
           active_duration_ms = ?,
           active_since = ?,
           options_override_json = ?,
           entry_mode = ?,
           ephemeral_profile_json = ?,
           handoff_count = ?,
           skipped_stages_json = ?,
           wip_commit_count = ?,
           openspec_archived_at = ?,
           updated_at = ?,
           completed_at = ?
         WHERE id = ?`,
      ).run(
        run.openspecRoot ?? null,
        run.specLocation ?? null,
        run.track,
        run.stage,
        run.status,
        run.baseSha,
        nextBaseBranch,
        run.currentWaveIndex,
        run.activeThreadId,
        nextParentOversightStatus,
        nextParentReviewFocusJson,
        nextParentOversightNote,
        nextParentOversightUpdatedAt,
        run.activeModelStage,
        run.activeCandidateId,
        run.activeProviderId,
        run.activeModel,
        run.lastWorkerProviderId,
        run.lastWorkerModel,
        run.reviewPreFingerprint ? JSON.stringify(run.reviewPreFingerprint) : null,
        nextLastReviewSnapshotJson,
        run.reviewRound,
        run.premiseStrikes,
        run.lastPremiseHash,
        run.tokensUsed,
        JSON.stringify(run.attemptedCandidateIds ?? []),
        JSON.stringify(run.compactedThreadIds ?? []),
        run.autoApprovePlan ? 1 : 0,
        run.planStatus ?? "none",
        run.planSummary ?? null,
        run.maxWaveConcurrency ?? 4,
        run.effectiveConcurrency ?? 4,
        run.preflight ? JSON.stringify(run.preflight) : null,
        nextVerifiedFingerprintJson,
        nextGateObligationsJson,
        nextCheckLedgerJson,
        run.holdoutGate ? JSON.stringify(run.holdoutGate) : null,
        run.milestoneGate ? JSON.stringify(run.milestoneGate) : null,
        run.commitSha,
        run.blockedReason,
        nextActiveDurationMs,
        nextActiveSince,
        nextOptionsOverrideJson,
        nextEntryMode,
        nextEphemeralProfileJson,
        nextHandoffCount,
        nextSkippedStagesJson,
        nextWipCommitCount,
        nextOpenspecArchivedAt,
        run.updatedAt,
        run.completedAt,
        run.id,
      );
    },

    getRun(runId: string): RunRecord | null {
      const row = db
        .prepare("SELECT * FROM sh_runs WHERE id = ?")
        .get(runId) as RawRunRow | undefined;
      return row ? mapRunRow(row) : null;
    },

    listRuns(limit = 50): RunRecord[] {
      const rows = db
        .prepare("SELECT * FROM sh_runs ORDER BY updated_at DESC LIMIT ?")
        .all(limit) as RawRunRow[];
      return rows.map(mapRunRow);
    },

    listActiveRuns(limit = 100): RunRecord[] {
      const rows = db
        .prepare(
          "SELECT * FROM sh_runs WHERE status != 'completed' ORDER BY updated_at DESC LIMIT ?",
        )
        .all(limit) as RawRunRow[];
      return rows.map(mapRunRow);
    },

    listRunsByBbProject(
      bbProjectId: string,
      options?: { readonly activeOnly?: boolean; readonly limit?: number },
    ): RunRecord[] {
      const limit = options?.limit ?? 100;
      const sql = options?.activeOnly
        ? "SELECT * FROM sh_runs WHERE bb_project_id = ? AND status != 'completed' ORDER BY updated_at DESC LIMIT ?"
        : "SELECT * FROM sh_runs WHERE bb_project_id = ? ORDER BY updated_at DESC LIMIT ?";
      const rows = db.prepare(sql).all(bbProjectId, limit) as RawRunRow[];
      return rows.map(mapRunRow);
    },

    countRunsByBbProject(bbProjectId: string, activeOnly = false): number {
      const sql = activeOnly
        ? "SELECT COUNT(*) AS cnt FROM sh_runs WHERE bb_project_id = ? AND status != 'completed'"
        : "SELECT COUNT(*) AS cnt FROM sh_runs WHERE bb_project_id = ?";
      const row = db.prepare(sql).get(bbProjectId) as { cnt: number } | undefined;
      return Number(row?.cnt ?? 0);
    },

    listRunsByProject(projectKey: string, limit = 20): RunRecord[] {
      const rows = db
        .prepare(
          "SELECT * FROM sh_runs WHERE project_key = ? ORDER BY updated_at DESC LIMIT ?",
        )
        .all(projectKey, limit) as RawRunRow[];
      return rows.map(mapRunRow);
    },

    setRunLastParentNoticeKey(runId: string, noticeKey: string | null): void {
      db.prepare("UPDATE sh_runs SET last_parent_notice_key = ? WHERE id = ?").run(
        noticeKey,
        runId,
      );
    },

    setRunLastParentProgressAt(runId: string, ts: number | null): void {
      db.prepare("UPDATE sh_runs SET last_parent_progress_at = ? WHERE id = ?").run(ts, runId);
    },

    getLatestRunThread(runId: string): RunThreadRecord | null {
      const r = db
        .prepare(
          `SELECT thread_id, run_id, stage, provider_id, model, review_round, created_at
           FROM sh_run_threads
           WHERE run_id = ?
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(runId) as
        | {
            thread_id: string;
            run_id: string;
            stage: RunStage;
            provider_id: string;
            model: string;
            review_round?: number | null;
            created_at: number;
          }
        | undefined;
      return r
        ? {
            threadId: r.thread_id,
            runId: r.run_id,
            stage: r.stage,
            providerId: r.provider_id,
            model: r.model,
            reviewRound: r.review_round ?? null,
            createdAt: r.created_at,
          }
        : null;
    },

    clearRunOriginThread(runId: string): void {
      db.prepare("UPDATE sh_runs SET origin_thread_id = NULL WHERE id = ?").run(runId);
    },

    findRunByOriginThread(threadId: string): RunRecord | null {
      const active = db
        .prepare(
          `SELECT * FROM sh_runs
           WHERE origin_thread_id = ? AND status != 'completed'
           ORDER BY updated_at DESC LIMIT 1`,
        )
        .get(threadId) as RawRunRow | undefined;
      if (active) return mapRunRow(active);
      const latest = db
        .prepare(
          `SELECT * FROM sh_runs
           WHERE origin_thread_id = ?
           ORDER BY updated_at DESC LIMIT 1`,
        )
        .get(threadId) as RawRunRow | undefined;
      return latest ? mapRunRow(latest) : null;
    },

    findRunByCurrentActiveThread(threadId: string): RunRecord | null {
      const direct = db
        .prepare("SELECT * FROM sh_runs WHERE active_thread_id = ? LIMIT 1")
        .get(threadId) as RawRunRow | undefined;
      if (direct) return mapRunRow(direct);
      const parallelReview = db
        .prepare(
          `SELECT r.* FROM sh_runs r
           INNER JOIN sh_review_votes v ON v.run_id = r.id
           WHERE v.thread_id = ? AND v.status = 'running'
             AND r.stage = 'review' AND r.status = 'waiting_agent'
           LIMIT 1`,
        )
        .get(threadId) as RawRunRow | undefined;
      if (parallelReview) return mapRunRow(parallelReview);
      const parallelWave = db
        .prepare(
          `SELECT r.* FROM sh_runs r
           INNER JOIN sh_waves w ON w.run_id = r.id
           WHERE (w.thread_id = ? OR (w.scope_judge_thread_id = ? AND w.scope_judge_status = 'running'))
             AND w.status = 'running'
             AND r.stage = 'waves' AND r.status = 'waiting_agent'
           LIMIT 1`,
        )
        .get(threadId, threadId) as RawRunRow | undefined;
      return parallelWave ? mapRunRow(parallelWave) : null;
    },

    findRunningWaveByThread(threadId: string): WaveRecord | null {
      const row = db
        .prepare("SELECT * FROM sh_waves WHERE thread_id = ? AND status = 'running' LIMIT 1")
        .get(threadId) as RawWaveRow | undefined;
      return row ? mapWaveRow(row) : null;
    },

    findRunningScopeJudgeWaveByThread(threadId: string): WaveRecord | null {
      const row = db
        .prepare(
          "SELECT * FROM sh_waves WHERE scope_judge_thread_id = ? AND scope_judge_status = 'running' AND status = 'running' LIMIT 1",
        )
        .get(threadId) as RawWaveRow | undefined;
      return row ? mapWaveRow(row) : null;
    },

    findRunByActiveThread(threadId: string): RunRecord | null {
      const direct = db
        .prepare("SELECT * FROM sh_runs WHERE active_thread_id = ? LIMIT 1")
        .get(threadId) as RawRunRow | undefined;
      if (direct) return mapRunRow(direct);
      const linked = db
        .prepare(
          `SELECT r.* FROM sh_runs r
           INNER JOIN sh_run_threads t ON t.run_id = r.id
           WHERE t.thread_id = ?
           ORDER BY r.updated_at DESC
           LIMIT 1`,
        )
        .get(threadId) as RawRunRow | undefined;
      return linked ? mapRunRow(linked) : null;
    },

    recordRunThread(input: {
      readonly threadId: string;
      readonly runId: string;
      readonly stage: RunStage;
      readonly providerId: string;
      readonly model: string;
      readonly reviewRound?: number | null;
    }): void {
      const now = Date.now();
      db.prepare(
        `INSERT INTO sh_run_threads (thread_id, run_id, stage, provider_id, model, review_round, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           stage = excluded.stage,
           provider_id = excluded.provider_id,
           model = excluded.model,
           review_round = COALESCE(excluded.review_round, sh_run_threads.review_round)`,
      ).run(
        input.threadId,
        input.runId,
        input.stage,
        input.providerId,
        input.model,
        input.reviewRound ?? null,
        now,
      );
      db.prepare(
        `INSERT INTO sh_managed_threads (thread_id, run_id, stage, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           run_id = COALESCE(excluded.run_id, sh_managed_threads.run_id),
           stage = COALESCE(excluded.stage, sh_managed_threads.stage)`,
      ).run(input.threadId, input.runId, input.stage, now);
    },

    recordManagedThreadTombstone(
      threadId: string,
      runId: string | null = null,
      stage: string | null = null,
    ): void {
      const tid = threadId.trim();
      if (!tid) return;
      db.prepare(
        `INSERT OR IGNORE INTO sh_managed_threads (thread_id, run_id, stage, created_at)
         VALUES (?, ?, ?, ?)`,
      ).run(tid, runId, stage, Date.now());
    },

    isManagedThread(threadId: string): boolean {
      const permanent = db
        .prepare("SELECT 1 AS ok FROM sh_managed_threads WHERE thread_id = ? LIMIT 1")
        .get(threadId) as { ok: number } | undefined;
      if (permanent?.ok === 1) return true;
      const row = db
        .prepare("SELECT 1 AS ok FROM sh_run_threads WHERE thread_id = ? LIMIT 1")
        .get(threadId) as { ok: number } | undefined;
      return row?.ok === 1;
    },

    listRunThreads(runId: string): RunThreadRecord[] {
      const rows = db
        .prepare(
          `SELECT thread_id, run_id, stage, provider_id, model, review_round, created_at
           FROM sh_run_threads
           WHERE run_id = ?
           ORDER BY created_at ASC`,
        )
        .all(runId) as Array<{
        thread_id: string;
        run_id: string;
        stage: RunStage;
        provider_id: string;
        model: string;
        review_round?: number | null;
        created_at: number;
      }>;
      return rows.map((r) => ({
        threadId: r.thread_id,
        runId: r.run_id,
        stage: r.stage,
        providerId: r.provider_id,
        model: r.model,
        reviewRound: r.review_round ?? null,
        createdAt: r.created_at,
      }));
    },

    deleteRun(runId: string): boolean {
      db.prepare("DELETE FROM sh_waves WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM sh_checkpoints WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM sh_findings WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM sh_amendments WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM sh_clarifications WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM sh_settled_decisions WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM sh_review_votes WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM sh_events WHERE run_id = ?").run(runId);
      db.prepare("DELETE FROM sh_run_threads WHERE run_id = ?").run(runId);
      const res = db.prepare("DELETE FROM sh_runs WHERE id = ?").run(runId);
      return Number(res.changes ?? 0) > 0;
    },

    upsertWave(wave: WaveRecord): void {
      db.prepare(
        `INSERT INTO sh_waves (
           id, run_id, seq, wave_key, title, depends_on_json, execution_mode,
           isolation_hint, isolation_mode, max_concurrency,
           task_items_json, allowed_scope_json,
           exemplars_json, negative_cases_json, verify_commands_json,
           worker_tier, shape_reason, replan_count,
           status, thread_id, checkpoint_id,
           worktree_path, branch_name, base_sha, merged_sha, merge_status,
           active_candidate_id, active_provider_id, active_model, attempted_candidates_json,
           last_activity_at, last_side_effect_hash, stalled_at, warm_fix_attempts, post_submit_hashes_json,
           out_of_scope_justifications_json, scope_judge_thread_id, scope_judge_status, scope_judge_pre_fp_json, scope_judge_summary,
           fast_gate_json, diff_guard_json, summary, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           seq = excluded.seq,
           wave_key = excluded.wave_key,
           title = excluded.title,
           depends_on_json = excluded.depends_on_json,
           execution_mode = excluded.execution_mode,
           isolation_hint = excluded.isolation_hint,
           isolation_mode = excluded.isolation_mode,
           max_concurrency = excluded.max_concurrency,
           task_items_json = excluded.task_items_json,
           allowed_scope_json = excluded.allowed_scope_json,
           exemplars_json = excluded.exemplars_json,
           negative_cases_json = excluded.negative_cases_json,
           verify_commands_json = excluded.verify_commands_json,
           worker_tier = excluded.worker_tier,
           shape_reason = excluded.shape_reason,
           replan_count = excluded.replan_count,
           status = excluded.status,
           thread_id = excluded.thread_id,
           checkpoint_id = excluded.checkpoint_id,
           worktree_path = excluded.worktree_path,
           branch_name = excluded.branch_name,
           base_sha = excluded.base_sha,
           merged_sha = excluded.merged_sha,
           merge_status = excluded.merge_status,
           active_candidate_id = excluded.active_candidate_id,
           active_provider_id = excluded.active_provider_id,
           active_model = excluded.active_model,
           attempted_candidates_json = excluded.attempted_candidates_json,
           last_activity_at = excluded.last_activity_at,
           last_side_effect_hash = excluded.last_side_effect_hash,
           stalled_at = excluded.stalled_at,
           warm_fix_attempts = excluded.warm_fix_attempts,
           post_submit_hashes_json = excluded.post_submit_hashes_json,
           out_of_scope_justifications_json = excluded.out_of_scope_justifications_json,
           scope_judge_thread_id = excluded.scope_judge_thread_id,
           scope_judge_status = excluded.scope_judge_status,
           scope_judge_pre_fp_json = excluded.scope_judge_pre_fp_json,
           scope_judge_summary = excluded.scope_judge_summary,
           fast_gate_json = excluded.fast_gate_json,
           diff_guard_json = excluded.diff_guard_json,
           summary = excluded.summary,
           updated_at = excluded.updated_at`,
      ).run(
        wave.id,
        wave.runId,
        wave.seq,
        wave.waveKey || `w${wave.seq}`,
        wave.title,
        JSON.stringify(wave.dependsOn ?? []),
        wave.executionMode ?? "serial",
        wave.isolationHint ?? null,
        wave.isolationMode ?? null,
        wave.maxConcurrency ?? 1,
        JSON.stringify(wave.taskItems),
        JSON.stringify(wave.allowedScope),
        JSON.stringify(wave.exemplars),
        JSON.stringify(wave.negativeCases),
        JSON.stringify(wave.verifyCommands ?? []),
        wave.workerTier ?? "standard",
        wave.shapeReason ?? null,
        wave.replanCount ?? 0,
        wave.status,
        wave.threadId,
        wave.checkpointId,
        wave.worktreePath ?? null,
        wave.branchName ?? null,
        wave.baseSha ?? null,
        wave.mergedSha ?? null,
        wave.mergeStatus ?? "none",
        wave.activeCandidateId ?? null,
        wave.activeProviderId ?? null,
        wave.activeModel ?? null,
        JSON.stringify(wave.attemptedCandidateIds ?? []),
        wave.lastActivityAt ?? null,
        wave.lastSideEffectHash ?? null,
        wave.stalledAt ?? null,
        wave.warmFixAttempts ?? 0,
        wave.postSubmitFileHashes ? JSON.stringify(wave.postSubmitFileHashes) : null,
        JSON.stringify(wave.outOfScopeJustifications ?? []),
        wave.scopeJudgeThreadId ?? null,
        wave.scopeJudgeStatus ?? "none",
        wave.scopeJudgePreFingerprint ? JSON.stringify(wave.scopeJudgePreFingerprint) : null,
        wave.scopeJudgeSummary ?? null,
        wave.fastGate ? JSON.stringify(wave.fastGate) : null,
        wave.diffGuard ? JSON.stringify(wave.diffGuard) : null,
        wave.summary,
        wave.createdAt,
        wave.updatedAt,
      );
    },

    replaceRunWaves(runId: string, waves: readonly WaveRecord[]): void {
      db.prepare("SAVEPOINT sh_replace_waves").run();
      try {
        db.prepare("DELETE FROM sh_waves WHERE run_id = ?").run(runId);
        for (const wave of waves) {
          this.upsertWave(wave);
        }
        db.prepare("RELEASE SAVEPOINT sh_replace_waves").run();
      } catch (err) {
        try {
          db.prepare("ROLLBACK TO SAVEPOINT sh_replace_waves").run();
          db.prepare("RELEASE SAVEPOINT sh_replace_waves").run();
        } catch {
          // Best-effort savepoint cleanup
        }
        throw err;
      }
    },

    listWaves(runId: string): WaveRecord[] {
      const rows = db
        .prepare("SELECT * FROM sh_waves WHERE run_id = ? ORDER BY seq ASC")
        .all(runId) as RawWaveRow[];
      return rows.map(mapWaveRow);
    },

    insertCheckpoint(cp: CheckpointRecord): void {
      db.prepare(
        `INSERT INTO sh_checkpoints (
           id, run_id, wave_id, head_sha, stash_tree_sha, branch_name, untracked_files_json, untracked_hashes_json, created_at, restored_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        cp.id,
        cp.runId,
        cp.waveId,
        cp.headSha,
        cp.stashTreeSha,
        cp.branchName,
        JSON.stringify(cp.untrackedFiles ?? []),
        JSON.stringify(cp.untrackedHashes ?? {}),
        cp.createdAt,
        cp.restoredAt,
      );
    },

    markCheckpointRestored(checkpointId: string, restoredAt: number): void {
      db.prepare("UPDATE sh_checkpoints SET restored_at = ? WHERE id = ?").run(
        restoredAt,
        checkpointId,
      );
    },

    getCheckpoint(checkpointId: string): CheckpointRecord | null {
      const row = db
        .prepare("SELECT * FROM sh_checkpoints WHERE id = ?")
        .get(checkpointId) as RawCheckpointRow | undefined;
      return row ? mapCheckpointRow(row) : null;
    },

    listCheckpoints(runId: string): CheckpointRecord[] {
      const rows = db
        .prepare("SELECT * FROM sh_checkpoints WHERE run_id = ? ORDER BY created_at DESC")
        .all(runId) as RawCheckpointRow[];
      return rows.map(mapCheckpointRow);
    },

    upsertFindings(findings: readonly FindingRecord[]): void {
      const stmt = db.prepare(
        `INSERT INTO sh_findings (
           id, run_id, chain_key, severity, max_severity, dimension, file, line,
           title, detail, fix, status, closure_proof,
           dispute_status, dispute_count, dispute_category, dispute_evidence, dispute_rebuttal,
           dispute_by_thread_id, disputed_at, arbitration_note,
           pending_waiver_reason, pending_waiver_by_thread_id, pending_waiver_at,
           review_round, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           severity = excluded.severity,
           max_severity = excluded.max_severity,
           dimension = excluded.dimension,
           file = excluded.file,
           line = excluded.line,
           title = excluded.title,
           detail = excluded.detail,
           fix = excluded.fix,
           status = excluded.status,
           closure_proof = excluded.closure_proof,
           dispute_status = excluded.dispute_status,
           dispute_count = excluded.dispute_count,
           dispute_category = excluded.dispute_category,
           dispute_evidence = excluded.dispute_evidence,
           dispute_rebuttal = excluded.dispute_rebuttal,
           dispute_by_thread_id = excluded.dispute_by_thread_id,
           disputed_at = excluded.disputed_at,
           arbitration_note = excluded.arbitration_note,
           pending_waiver_reason = excluded.pending_waiver_reason,
           pending_waiver_by_thread_id = excluded.pending_waiver_by_thread_id,
           pending_waiver_at = excluded.pending_waiver_at,
           review_round = excluded.review_round,
           updated_at = excluded.updated_at`,
      );
      for (const f of findings) {
        stmt.run(
          f.id,
          f.runId,
          f.chainKey,
          f.severity,
          f.maxSeverity,
          f.dimension,
          f.file,
          f.line,
          f.title,
          f.detail,
          f.fix,
          f.status,
          f.closureProof,
          f.disputeStatus ?? "none",
          f.disputeCount ?? 0,
          f.disputeCategory ?? null,
          f.disputeEvidence ?? null,
          f.disputeRebuttal ?? null,
          f.disputeByThreadId ?? null,
          f.disputedAt ?? null,
          f.arbitrationNote ?? null,
          f.pendingWaiverReason ?? null,
          f.pendingWaiverByThreadId ?? null,
          f.pendingWaiverAt ?? null,
          f.reviewRound,
          f.createdAt,
          f.updatedAt,
        );
      }
    },

    listFindings(runId: string): FindingRecord[] {
      const rows = db
        .prepare(
          `SELECT * FROM sh_findings
           WHERE run_id = ?
           ORDER BY
             CASE status WHEN 'open' THEN 0 WHEN 'fixed' THEN 1 ELSE 2 END,
             CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END,
             updated_at DESC`,
        )
        .all(runId) as RawFindingRow[];
      return rows.map(mapFindingRow);
    },

    insertAmendment(amendment: AmendmentRecord): void {
      db.prepare(
        `INSERT INTO sh_amendments (
           id, run_id, wave_id, target_file, reason, proposed_change, impact,
           scope_additions_json, target_wave_key,
           status, decision_note, created_at, decided_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        amendment.id,
        amendment.runId,
        amendment.waveId,
        amendment.targetFile,
        amendment.reason,
        amendment.proposedChange,
        amendment.impact,
        JSON.stringify(amendment.scopeAdditions ?? []),
        amendment.targetWaveKey ?? null,
        amendment.status,
        amendment.decisionNote,
        amendment.createdAt,
        amendment.decidedAt,
      );
    },

    updateAmendmentDecision(input: {
      readonly runId: string;
      readonly id: string;
      readonly status: "approved" | "rejected";
      readonly decisionNote: string | null;
      readonly decidedAt: number;
    }): number {
      const res = db
        .prepare(
          `UPDATE sh_amendments SET status = ?, decision_note = ?, decided_at = ?
           WHERE id = ? AND run_id = ? AND status = 'pending'`,
        )
        .run(
          input.status,
          input.decisionNote,
          input.decidedAt,
          input.id,
          input.runId,
        );
      return Number(res.changes ?? 0);
    },

    listAmendments(runId: string): AmendmentRecord[] {
      const rows = db
        .prepare("SELECT * FROM sh_amendments WHERE run_id = ? ORDER BY created_at DESC")
        .all(runId) as RawAmendmentRow[];
      return rows.map(mapAmendmentRow);
    },

    insertClarification(item: ClarificationRecord): void {
      db.prepare(
        `INSERT INTO sh_clarifications (
           id, run_id, stage, question, context, options_json, recommended_option,
           status, answer, decision_class, created_at, answered_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        item.id,
        item.runId,
        item.stage,
        item.question,
        item.context,
        JSON.stringify(item.options ?? []),
        item.recommendedOption,
        item.status,
        item.answer,
        item.decisionClass,
        item.createdAt,
        item.answeredAt,
      );
    },

    getClarification(id: string): ClarificationRecord | null {
      const row = db
        .prepare("SELECT * FROM sh_clarifications WHERE id = ?")
        .get(id) as RawClarificationRow | undefined;
      return row ? mapClarificationRow(row) : null;
    },

    updateClarificationDecision(input: {
      readonly runId: string;
      readonly id: string;
      readonly status: "answered" | "dismissed";
      readonly answer: string | null;
      readonly decisionClass: DecisionClass | null;
      readonly answeredAt: number;
    }): number {
      const res = db
        .prepare(
          `UPDATE sh_clarifications
           SET status = ?, answer = ?, decision_class = ?, answered_at = ?
           WHERE id = ? AND run_id = ? AND status = 'pending'`,
        )
        .run(
          input.status,
          input.answer,
          input.decisionClass,
          input.answeredAt,
          input.id,
          input.runId,
        );
      return Number(res.changes ?? 0);
    },

    listClarifications(runId: string): ClarificationRecord[] {
      const rows = db
        .prepare("SELECT * FROM sh_clarifications WHERE run_id = ? ORDER BY created_at DESC")
        .all(runId) as RawClarificationRow[];
      return rows.map(mapClarificationRow);
    },

    insertSettledDecision(item: SettledDecisionRecord): void {
      db.prepare(
        `INSERT INTO sh_settled_decisions (
           id, run_id, topic, decision, rationale, source, source_id, decision_class, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        item.id,
        item.runId,
        item.topic,
        item.decision,
        item.rationale,
        item.source,
        item.sourceId,
        item.decisionClass,
        item.createdAt,
      );
    },

    listSettledDecisions(runId: string): SettledDecisionRecord[] {
      const rows = db
        .prepare("SELECT * FROM sh_settled_decisions WHERE run_id = ? ORDER BY created_at ASC")
        .all(runId) as RawSettledDecisionRow[];
      return rows.map(mapSettledDecisionRow);
    },

    deleteSettledDecisionBySourceId(runId: string, sourceId: string): void {
      db.prepare(
        "DELETE FROM sh_settled_decisions WHERE run_id = ? AND source_id = ? AND source = 'arbitration'",
      ).run(runId, sourceId);
    },

    upsertReviewVote(
      vote: ReviewVoteRecord,
      verdictPayload?: StructuredReviewVerdict | null,
    ): void {
      db.prepare(
        `INSERT INTO sh_review_votes (
           id, run_id, review_round, slot_index, thread_id, candidate_id,
           provider_id, model, vendor_family, lens, status, verdict, summary,
           findings_count, reused_from_thread_id, reuse_count, incremental_delta,
           pre_send_updated_at, prior_output_hash,
           verdict_json, error, created_at, completed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           thread_id = excluded.thread_id,
           candidate_id = excluded.candidate_id,
           provider_id = excluded.provider_id,
           model = excluded.model,
           vendor_family = excluded.vendor_family,
           status = excluded.status,
           verdict = excluded.verdict,
           summary = excluded.summary,
           findings_count = excluded.findings_count,
           reused_from_thread_id = excluded.reused_from_thread_id,
           reuse_count = excluded.reuse_count,
           incremental_delta = excluded.incremental_delta,
           pre_send_updated_at = excluded.pre_send_updated_at,
           prior_output_hash = excluded.prior_output_hash,
           verdict_json = COALESCE(excluded.verdict_json, sh_review_votes.verdict_json),
           error = excluded.error,
           completed_at = excluded.completed_at`,
      ).run(
        vote.id,
        vote.runId,
        vote.reviewRound,
        vote.slotIndex,
        vote.threadId,
        vote.candidateId,
        vote.providerId,
        vote.model,
        vote.vendorFamily,
        vote.lens,
        vote.status,
        vote.verdict,
        vote.summary,
        vote.findingsCount,
        vote.reusedFromThreadId ?? null,
        vote.reuseCount ?? 0,
        vote.incrementalDelta ? 1 : 0,
        vote.preSendUpdatedAt ?? null,
        vote.priorOutputHash ?? null,
        verdictPayload !== undefined
          ? verdictPayload
            ? JSON.stringify(verdictPayload)
            : null
          : null,
        vote.error,
        vote.createdAt,
        vote.completedAt,
      );
    },

    listReviewVotes(runId: string): ReviewVoteRecord[] {
      const rows = db
        .prepare(
          "SELECT * FROM sh_review_votes WHERE run_id = ? ORDER BY review_round DESC, slot_index ASC",
        )
        .all(runId) as RawReviewVoteRow[];
      return rows.map(mapReviewVoteRow);
    },

    deleteReviewVotesForRound(runId: string, reviewRound: number): number {
      const res = db
        .prepare("DELETE FROM sh_review_votes WHERE run_id = ? AND review_round = ?")
        .run(runId, reviewRound);
      return Number(res.changes ?? 0);
    },

    listReviewVotesForRound(
      runId: string,
      reviewRound: number,
    ): Array<{ readonly vote: ReviewVoteRecord; readonly payload: StructuredReviewVerdict | null }> {
      const rows = db
        .prepare(
          "SELECT * FROM sh_review_votes WHERE run_id = ? AND review_round = ? ORDER BY slot_index ASC",
        )
        .all(runId, reviewRound) as RawReviewVoteRow[];
      return rows.map((row) => ({
        vote: mapReviewVoteRow(row),
        payload: safeParseJson<StructuredReviewVerdict | null>(row.verdict_json, null),
      }));
    },

    findRunningReviewVoteByThread(threadId: string): ReviewVoteRecord | null {
      const row = db
        .prepare(
          "SELECT * FROM sh_review_votes WHERE thread_id = ? AND status = 'running' LIMIT 1",
        )
        .get(threadId) as RawReviewVoteRow | undefined;
      return row ? mapReviewVoteRow(row) : null;
    },

    upsertModelHealth(record: ModelHealthRecord): void {
      db.prepare(
        `INSERT INTO sh_model_health (
           key, host_id, provider_id, model, quota_pool_key,
           consecutive_failures, cooldown_until, last_error, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           quota_pool_key = COALESCE(excluded.quota_pool_key, sh_model_health.quota_pool_key),
           consecutive_failures = excluded.consecutive_failures,
           cooldown_until = excluded.cooldown_until,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      ).run(
        record.key,
        record.hostId,
        record.providerId,
        record.model,
        record.quotaPoolKey,
        record.consecutiveFailures,
        record.cooldownUntil,
        record.lastError,
        record.updatedAt,
      );
    },

    getModelHealth(key: string): ModelHealthRecord | null {
      const row = db
        .prepare("SELECT * FROM sh_model_health WHERE key = ?")
        .get(key) as RawHealthRow | undefined;
      return row ? mapHealthRow(row) : null;
    },

    listModelHealth(): ModelHealthRecord[] {
      const rows = db
        .prepare("SELECT * FROM sh_model_health ORDER BY updated_at DESC")
        .all() as RawHealthRow[];
      return rows.map(mapHealthRow);
    },

    clearModelCooldown(key?: string | null): number {
      if (key) {
        const res = db
          .prepare(
            "UPDATE sh_model_health SET cooldown_until = NULL, consecutive_failures = 0, updated_at = ? WHERE key = ?",
          )
          .run(Date.now(), key);
        return Number(res.changes ?? 0);
      }
      const res = db
        .prepare(
          "UPDATE sh_model_health SET cooldown_until = NULL, consecutive_failures = 0, updated_at = ? WHERE cooldown_until IS NOT NULL OR consecutive_failures > 0",
        )
        .run(Date.now());
      return Number(res.changes ?? 0);
    },

    appendEvent(input: {
      readonly runId: string;
      readonly kind: string;
      readonly stage: RunStage | null;
      readonly message: string;
      readonly payload?: Record<string, unknown>;
      readonly createdAt?: number;
    }): AuditEventRecord {
      const record: AuditEventRecord = {
        id: `evt_${randomUUID().slice(0, 10)}`,
        runId: input.runId,
        kind: input.kind,
        stage: input.stage,
        message: input.message,
        payload: input.payload ?? {},
        createdAt: input.createdAt ?? Date.now(),
      };
      db.prepare(
        `INSERT INTO sh_events (id, run_id, kind, stage, message, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.id,
        record.runId,
        record.kind,
        record.stage,
        record.message,
        JSON.stringify(record.payload),
        record.createdAt,
      );
      return record;
    },

    listEvents(runId: string, limit = 100): AuditEventRecord[] {
      const rows = db
        .prepare(
          "SELECT * FROM sh_events WHERE run_id = ? ORDER BY created_at DESC LIMIT ?",
        )
        .all(runId, limit) as RawEventRow[];
      return rows.map(mapEventRow);
    },

    hasEventKind(runId: string, kind: string): boolean {
      const row = db
        .prepare("SELECT 1 AS found FROM sh_events WHERE run_id = ? AND kind = ? LIMIT 1")
        .get(runId, kind) as { found?: number } | undefined;
      return row?.found === 1;
    },

    getLatestEventByKind(runId: string, kind: string): AuditEventRecord | null {
      const row = db
        .prepare(
          "SELECT * FROM sh_events WHERE run_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1",
        )
        .get(runId, kind) as RawEventRow | undefined;
      return row ? mapEventRow(row) : null;
    },

    countEventKind(runId: string, kind: string): number {
      const row = db
        .prepare("SELECT COUNT(*) AS cnt FROM sh_events WHERE run_id = ? AND kind = ?")
        .get(runId, kind) as { cnt?: number } | undefined;
      return Number(row?.cnt ?? 0);
    },
  };
}

export type SpecHarnessStore = ReturnType<typeof createSpecHarnessStore>;
