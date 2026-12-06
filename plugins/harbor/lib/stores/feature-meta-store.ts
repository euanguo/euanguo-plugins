/**
 * Where a feature's requirement, references and decision log are stored.
 *
 * One row per feature in `feature_briefs`, one row per reference, one row per
 * decision. The decision log is keyed by `(feature_id, seq)` and never rewrites
 * a confirmed record: superseding one updates its status and `superseded_by`,
 * then writes a new row. That is what keeps the chain readable after the fact.
 *
 * Every read is validated rather than trusted. A row written by an older build,
 * or edited by hand, degrades to an empty field instead of reaching the UI or
 * `AGENTS.md` as something that cannot be rendered.
 */

import type Database from "better-sqlite3";
import { parseJsonStringArray } from "./sqlite-helpers.ts";

import {
  EMPTY_BRIEF,
  EMPTY_DISPATCH_POLICY,
  MAX_DECISIONS,
  MAX_REFS,
  readDispatchPolicyInput,
  summaryOf,
  validDecisionAuthor,
  validDecisionStatus,
  validRefKind,
  validUrl,
  type DecisionAuthor,
  type DecisionInput,
  type DecisionStatus,
  type FeatureBrief,
  type FeatureDecision,
  type FeatureDispatchPolicy,
  type FeatureMeta,
  type FeatureMetaSummary,
  type FeatureRef,
  type RefInput,
} from "../domain/feature-meta.ts";

export const FEATURE_BRIEF_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_briefs (
  feature_id     TEXT PRIMARY KEY,
  goal           TEXT NOT NULL DEFAULT '',
  non_goals      TEXT NOT NULL DEFAULT '',
  acceptance     TEXT NOT NULL DEFAULT '',
  notes          TEXT NOT NULL DEFAULT '',
  open_questions TEXT NOT NULL DEFAULT '[]',
  blockers       TEXT NOT NULL DEFAULT '[]',
  updated_at     INTEGER NOT NULL
)`;

export const FEATURE_REF_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_refs (
  id         TEXT PRIMARY KEY,
  feature_id TEXT NOT NULL,
  kind       TEXT NOT NULL,
  ref_id     TEXT,
  url        TEXT,
  title      TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`;

export const FEATURE_REF_INDEX_MIGRATION = `CREATE INDEX IF NOT EXISTS feature_refs_feature_idx
  ON feature_refs (feature_id, created_at)`;

export const FEATURE_DECISION_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_decisions (
  id             TEXT PRIMARY KEY,
  feature_id     TEXT NOT NULL,
  seq            INTEGER NOT NULL,
  title          TEXT NOT NULL,
  choice         TEXT NOT NULL,
  rationale      TEXT NOT NULL DEFAULT '',
  alternatives   TEXT NOT NULL DEFAULT '[]',
  impact         TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL,
  author         TEXT NOT NULL,
  thread_id      TEXT,
  supersedes     INTEGER,
  superseded_by  INTEGER,
  created_at     INTEGER NOT NULL,
  UNIQUE (feature_id, seq)
)`;

export const FEATURE_DECISION_INDEX_MIGRATION = `CREATE INDEX IF NOT EXISTS feature_decisions_feature_idx
  ON feature_decisions (feature_id, seq)`;

/**
 * Default thread-dispatch preferences per feature (provider/model/reasoning and
 * whether to attach a compact brief prelude). Appended at the end of
 * `HARBOR_MIGRATIONS` so existing migration indices stay immutable.
 */
export const FEATURE_DISPATCH_POLICY_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_dispatch_policies (
  feature_id        TEXT PRIMARY KEY,
  default_provider  TEXT,
  default_model     TEXT,
  default_reasoning TEXT,
  auto_attach_brief INTEGER NOT NULL DEFAULT 1,
  updated_at        INTEGER NOT NULL
)`;

/** The metadata tables keyed by feature id, for callers that own a transaction. */
export const FEATURE_META_TABLES = [
  "feature_briefs",
  "feature_refs",
  "feature_decisions",
] as const;

/** Appended to the feature journal; never inserted above an applied statement. */
export const FEATURE_META_MIGRATIONS = [
  FEATURE_BRIEF_MIGRATION,
  FEATURE_REF_MIGRATION,
  FEATURE_REF_INDEX_MIGRATION,
  FEATURE_DECISION_MIGRATION,
  FEATURE_DECISION_INDEX_MIGRATION,
] as const;

interface BriefRow {
  goal: unknown;
  non_goals: unknown;
  acceptance: unknown;
  notes: unknown;
  open_questions: unknown;
  blockers: unknown;
  updated_at: unknown;
}

interface RefRow {
  id: unknown;
  feature_id: unknown;
  kind: unknown;
  ref_id: unknown;
  url: unknown;
  title: unknown;
  created_at: unknown;
}

interface DecisionRow {
  id: unknown;
  feature_id: unknown;
  seq: unknown;
  title: unknown;
  choice: unknown;
  rationale: unknown;
  alternatives: unknown;
  impact: unknown;
  status: unknown;
  author: unknown;
  thread_id: unknown;
  supersedes: unknown;
  superseded_by: unknown;
  created_at: unknown;
}

interface DispatchPolicyRow {
  default_provider: unknown;
  default_model: unknown;
  default_reasoning: unknown;
  auto_attach_brief: unknown;
  updated_at: unknown;
}

export interface FeatureMetaStore {
  brief(featureId: string): FeatureBrief;
  setBrief(featureId: string, brief: Omit<FeatureBrief, "updatedAt">): boolean;
  dispatchPolicy(featureId: string): FeatureDispatchPolicy;
  dispatchPolicies(featureIds: readonly string[]): Record<string, FeatureDispatchPolicy>;
  setDispatchPolicy(
    featureId: string,
    policy: Omit<FeatureDispatchPolicy, "updatedAt">,
  ): boolean;
  refs(featureId: string): FeatureRef[];
  addRef(featureId: string, input: RefInput): FeatureRef | null;
  removeRef(featureId: string, refId: string): boolean;
  decisions(featureId: string): FeatureDecision[];
  addDecision(input: {
    featureId: string;
    decision: DecisionInput;
    status: DecisionStatus;
    author: DecisionAuthor;
    threadId: string | null;
  }): FeatureDecision | null;
  confirmDecision(featureId: string, decisionId: string): boolean;
  removeDraft(featureId: string, decisionId: string): boolean;
  meta(featureId: string): FeatureMeta;
  summary(featureId: string): FeatureMetaSummary;
  summaries(featureIds: readonly string[]): Record<string, FeatureMetaSummary>;
  /** Deletes this feature's metadata; the caller supplies the transaction. */
  deleteForFeature(featureId: string): void;
}

export function createFeatureMetaStore(db: Database.Database): FeatureMetaStore {
  const hasDispatchPolicyTable = (): boolean => {
    const row = db
      .prepare(
        `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'feature_dispatch_policies'`,
      )
      .get() as { ok?: unknown } | undefined;
    return row !== undefined;
  };

  const dispatchPolicy: FeatureMetaStore["dispatchPolicy"] = (featureId) => {
    if (!hasDispatchPolicyTable()) return EMPTY_DISPATCH_POLICY;
    const row = db
      .prepare(
        `SELECT default_provider, default_model, default_reasoning, auto_attach_brief, updated_at
           FROM feature_dispatch_policies WHERE feature_id = ?`,
      )
      .get(featureId) as DispatchPolicyRow | undefined;
    if (row === undefined) return EMPTY_DISPATCH_POLICY;
    const parsed = readDispatchPolicyInput({
      defaultProvider: row.default_provider,
      defaultModel: row.default_model,
      defaultReasoning: row.default_reasoning,
      autoAttachBrief: row.auto_attach_brief !== 0,
    });
    return {
      ...parsed,
      updatedAt:
        typeof row.updated_at === "number" && Number.isFinite(row.updated_at)
          ? row.updated_at
          : null,
    };
  };

  const dispatchPolicies: FeatureMetaStore["dispatchPolicies"] = (featureIds) => {
    const out: Record<string, FeatureDispatchPolicy> = {};
    if (!hasDispatchPolicyTable()) return out;
    for (const featureId of featureIds) {
      const policy = dispatchPolicy(featureId);
      if (policy.updatedAt !== null) {
        out[featureId] = policy;
      }
    }
    return out;
  };

  const setDispatchPolicy: FeatureMetaStore["setDispatchPolicy"] = (
    featureId,
    input,
  ) => {
    if (featureId.trim().length === 0 || !hasDispatchPolicyTable()) return false;
    const parsed = readDispatchPolicyInput(input);
    db.prepare(
      `INSERT INTO feature_dispatch_policies
         (feature_id, default_provider, default_model, default_reasoning, auto_attach_brief, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(feature_id) DO UPDATE SET
         default_provider  = excluded.default_provider,
         default_model     = excluded.default_model,
         default_reasoning = excluded.default_reasoning,
         auto_attach_brief = excluded.auto_attach_brief,
         updated_at        = excluded.updated_at`,
    ).run(
      featureId,
      parsed.defaultProvider,
      parsed.defaultModel,
      parsed.defaultReasoning,
      parsed.autoAttachBrief ? 1 : 0,
      Date.now(),
    );
    return true;
  };

  const brief = (featureId: string): FeatureBrief => {
    const row = db
      .prepare(
        `SELECT goal, non_goals, acceptance, notes, open_questions, blockers, updated_at
           FROM feature_briefs WHERE feature_id = ?`,
      )
      .get(featureId) as BriefRow | undefined;
    if (row === undefined) return EMPTY_BRIEF;
    return {
      goal: textOf(row.goal),
      nonGoals: textOf(row.non_goals),
      acceptance: textOf(row.acceptance),
      notes: textOf(row.notes),
      openQuestions: listOf(row.open_questions),
      blockers: listOf(row.blockers),
      updatedAt:
        typeof row.updated_at === "number" && Number.isFinite(row.updated_at)
          ? row.updated_at
          : null,
    };
  };

  const setBrief: FeatureMetaStore["setBrief"] = (featureId, input) => {
    if (featureId.trim().length === 0) return false;
    db.prepare(
      `INSERT INTO feature_briefs
         (feature_id, goal, non_goals, acceptance, notes, open_questions, blockers, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(feature_id) DO UPDATE SET
         goal = excluded.goal,
         non_goals = excluded.non_goals,
         acceptance = excluded.acceptance,
         notes = excluded.notes,
         open_questions = excluded.open_questions,
         blockers = excluded.blockers,
         updated_at = excluded.updated_at`,
    ).run(
      featureId,
      input.goal,
      input.nonGoals,
      input.acceptance,
      input.notes,
      JSON.stringify(input.openQuestions),
      JSON.stringify(input.blockers),
      Date.now(),
    );
    return true;
  };

  const refs = (featureId: string): FeatureRef[] => {
    const rows = db
      .prepare(
        `SELECT id, feature_id, kind, ref_id, url, title, created_at
           FROM feature_refs WHERE feature_id = ? ORDER BY created_at ASC`,
      )
      .all(featureId) as RefRow[];
    return rows.flatMap((row) => {
      if (typeof row.id !== "string" || typeof row.title !== "string") return [];
      return [
        {
          id: row.id,
          featureId,
          // A hand-edited or older row keeps its link; only the label degrades.
          kind: validRefKind(row.kind) ? row.kind : "link",
          refId: typeof row.ref_id === "string" ? row.ref_id : null,
          url:
            typeof row.url === "string" && validUrl(row.url) ? row.url : null,
          title: row.title,
          createdAt:
            typeof row.created_at === "number" ? row.created_at : Date.now(),
        },
      ];
    });
  };

  const addRef: FeatureMetaStore["addRef"] = (featureId, input) => {
    if (featureId.trim().length === 0) return null;
    if (refs(featureId).length >= MAX_REFS) return null;
    const id = newId();
    db.prepare(
      `INSERT INTO feature_refs (id, feature_id, kind, ref_id, url, title, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      featureId,
      input.kind,
      input.refId,
      input.url,
      input.title,
      Date.now(),
    );
    return refs(featureId).find((ref) => ref.id === id) ?? null;
  };

  const removeRef: FeatureMetaStore["removeRef"] = (featureId, refId) => {
    const result = db
      .prepare(`DELETE FROM feature_refs WHERE feature_id = ? AND id = ?`)
      .run(featureId, refId);
    return result.changes > 0;
  };

  const decisions = (featureId: string): FeatureDecision[] => {
    const rows = db
      .prepare(
        `SELECT id, feature_id, seq, title, choice, rationale, alternatives, impact,
                status, author, thread_id, supersedes, superseded_by, created_at
           FROM feature_decisions WHERE feature_id = ? ORDER BY seq ASC`,
      )
      .all(featureId) as DecisionRow[];
    return rows.flatMap((row) => {
      if (
        typeof row.id !== "string" ||
        typeof row.seq !== "number" ||
        typeof row.title !== "string" ||
        typeof row.choice !== "string" ||
        !validDecisionStatus(row.status) ||
        !validDecisionAuthor(row.author)
      ) {
        return [];
      }
      return [
        {
          id: row.id,
          featureId,
          seq: row.seq,
          title: row.title,
          choice: row.choice,
          rationale: textOf(row.rationale),
          alternativesRejected: listOf(row.alternatives),
          impact: textOf(row.impact),
          status: row.status,
          author: row.author,
          threadId: typeof row.thread_id === "string" ? row.thread_id : null,
          supersedes:
            typeof row.supersedes === "number" ? row.supersedes : null,
          supersededBy:
            typeof row.superseded_by === "number" ? row.superseded_by : null,
          createdAt:
            typeof row.created_at === "number" ? row.created_at : Date.now(),
        },
      ];
    });
  };

  /**
   * The next free sequence number.
   *
   * Read inside the write transaction, so two writers cannot both see the same
   * "next" and collide on `(feature_id, seq)`.
   */
  const nextSeq = (featureId: string): number => {
    const row = db
      .prepare(
        `SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM feature_decisions WHERE feature_id = ?`,
      )
      .get(featureId) as { next: number } | undefined;
    return row?.next ?? 1;
  };

  const decisionCount = (featureId: string): number => {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count FROM feature_decisions WHERE feature_id = ?`,
      )
      .get(featureId) as { count: number } | undefined;
    return row?.count ?? 0;
  };

  const supersedable = (featureId: string, seq: number): boolean => {
    const row = db
      .prepare(
        `SELECT status, superseded_by FROM feature_decisions
          WHERE feature_id = ? AND seq = ?`,
      )
      .get(featureId, seq) as
      | { status: unknown; superseded_by: unknown }
      | undefined;
    return (
      row !== undefined &&
      row.status === "confirmed" &&
      row.superseded_by === null
    );
  };

  const markSuperseded = (featureId: string, seq: number, by: number): void => {
    db.prepare(
      `UPDATE feature_decisions
          SET status = 'superseded', superseded_by = ?
        WHERE feature_id = ? AND seq = ?`,
    ).run(by, featureId, seq);
  };

  const addDecision: FeatureMetaStore["addDecision"] = (input) => {
    const { featureId, decision, status, author, threadId } = input;
    if (!validDecisionStatus(status) || !validDecisionAuthor(author)) return null;
    if (decisionCount(featureId) >= MAX_DECISIONS) return null;
    const id = newId();
    const write = db.transaction(() => {
      if (
        status === "confirmed" &&
        decision.supersedes !== null &&
        !supersedable(featureId, decision.supersedes)
      ) {
        return false;
      }
      const seq = nextSeq(featureId);
      db.prepare(
        `INSERT INTO feature_decisions
           (id, feature_id, seq, title, choice, rationale, alternatives, impact,
            status, author, thread_id, supersedes, superseded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      ).run(
        id,
        featureId,
        seq,
        decision.title,
        decision.choice,
        decision.rationale,
        JSON.stringify(decision.alternativesRejected),
        decision.impact,
        status,
        author,
        threadId,
        decision.supersedes,
        Date.now(),
      );
      if (status === "confirmed" && decision.supersedes !== null) {
        markSuperseded(featureId, decision.supersedes, seq);
      }
      return true;
    });
    if (!write()) return null;
    return decisions(featureId).find((entry) => entry.id === id) ?? null;
  };

  const confirmDecision: FeatureMetaStore["confirmDecision"] = (
    featureId,
    decisionId,
  ) => {
    const draft = decisions(featureId).find(
      (decision) => decision.id === decisionId,
    );
    if (draft === undefined || draft.status !== "draft") return false;
    const write = db.transaction(() => {
      if (
        draft.supersedes !== null &&
        !supersedable(featureId, draft.supersedes)
      ) {
        return false;
      }
      db.prepare(
        `UPDATE feature_decisions SET status = 'confirmed' WHERE feature_id = ? AND id = ?`,
      ).run(featureId, decisionId);
      if (draft.supersedes !== null) {
        markSuperseded(featureId, draft.supersedes, draft.seq);
      }
      return true;
    });
    return write();
  };

  const removeDraft: FeatureMetaStore["removeDraft"] = (
    featureId,
    decisionId,
  ) => {
    const result = db
      .prepare(
        `DELETE FROM feature_decisions
          WHERE feature_id = ? AND id = ? AND status = 'draft'`,
      )
      .run(featureId, decisionId);
    return result.changes > 0;
  };

  const meta = (featureId: string): FeatureMeta => ({
    brief: brief(featureId),
    refs: refs(featureId),
    decisions: decisions(featureId),
    dispatchPolicy: dispatchPolicy(featureId),
  });

  const summary = (featureId: string): FeatureMetaSummary =>
    summaryOf(meta(featureId));

  const summaries = (
    featureIds: readonly string[],
  ): Record<string, FeatureMetaSummary> => {
    const out: Record<string, FeatureMetaSummary> = {};
    for (const featureId of featureIds) out[featureId] = summary(featureId);
    return out;
  };

  const deleteForFeature: FeatureMetaStore["deleteForFeature"] = (featureId) => {
    for (const table of FEATURE_META_TABLES) {
      db.prepare(`DELETE FROM ${table} WHERE feature_id = ?`).run(featureId);
    }
    if (hasDispatchPolicyTable()) {
      db.prepare(`DELETE FROM feature_dispatch_policies WHERE feature_id = ?`).run(
        featureId,
      );
    }
  };

  return {
    brief,
    setBrief,
    dispatchPolicy,
    dispatchPolicies,
    setDispatchPolicy,
    refs,
    addRef,
    removeRef,
    decisions,
    addDecision,
    confirmDecision,
    removeDraft,
    meta,
    summary,
    summaries,
    deleteForFeature,
  };
}

/** Parsed from `readRefInput`, so the caller never stores an unchecked shape. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function listOf(value: unknown): string[] {
  return parseJsonStringArray(value);
}

function newId(): string {
  return globalThis.crypto.randomUUID();
}
