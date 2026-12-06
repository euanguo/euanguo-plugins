/**
 * Per-feature default thread-dispatch preferences (provider/model/reasoning and
 * whether to attach a compact brief prelude).
 *
 * Stored separately from `FeatureMetaStore` because dispatch preferences belong
 * to thread orchestration and do not rewrite `AGENTS.md`.
 */
import type Database from "better-sqlite3";

import {
  EMPTY_DISPATCH_POLICY,
  readDispatchPolicyInput,
  type FeatureDispatchPolicy,
} from "../domain/feature-meta.ts";

/** Appended at the end of `HARBOR_MIGRATIONS` so existing migration indices stay immutable. */
export const FEATURE_DISPATCH_POLICY_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_dispatch_policies (
  feature_id        TEXT PRIMARY KEY,
  default_provider  TEXT,
  default_model     TEXT,
  default_reasoning TEXT,
  auto_attach_brief INTEGER NOT NULL DEFAULT 1,
  updated_at        INTEGER NOT NULL
)`;

interface DispatchPolicyRow {
  default_provider: unknown;
  default_model: unknown;
  default_reasoning: unknown;
  auto_attach_brief: unknown;
  updated_at: unknown;
}

export interface FeatureDispatchStore {
  get(featureId: string): FeatureDispatchPolicy;
  getMany(featureIds: readonly string[]): Record<string, FeatureDispatchPolicy>;
  set(
    featureId: string,
    policy: Omit<FeatureDispatchPolicy, "updatedAt">,
  ): boolean;
  /** Deletes this feature's dispatch policy; caller supplies the transaction. */
  deleteForFeature(featureId: string): void;
}

function tableExists(db: Database.Database, tableName: string): boolean {
  const row = db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { ok?: unknown } | undefined;
  return row !== undefined;
}

export function createFeatureDispatchStore(
  db: Database.Database,
): FeatureDispatchStore {
  const hasTable = tableExists(db, "feature_dispatch_policies");

  const get: FeatureDispatchStore["get"] = (featureId) => {
    if (!hasTable) return EMPTY_DISPATCH_POLICY;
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

  const getMany: FeatureDispatchStore["getMany"] = (featureIds) => {
    const out: Record<string, FeatureDispatchPolicy> = {};
    if (!hasTable || featureIds.length === 0) return out;
    for (const featureId of featureIds) {
      const policy = get(featureId);
      if (policy.updatedAt !== null) {
        out[featureId] = policy;
      }
    }
    return out;
  };

  const set: FeatureDispatchStore["set"] = (featureId, input) => {
    if (featureId.trim().length === 0 || !hasTable) return false;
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

  const deleteForFeature: FeatureDispatchStore["deleteForFeature"] = (featureId) => {
    if (!hasTable) return;
    db.prepare(`DELETE FROM feature_dispatch_policies WHERE feature_id = ?`).run(
      featureId,
    );
  };

  return {
    get,
    getMany,
    set,
    deleteForFeature,
  };
}
