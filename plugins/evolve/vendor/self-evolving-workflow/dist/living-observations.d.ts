import type { DatabaseSync } from 'node:sqlite';
import type { KnowledgeLayerScope } from './kb.js';
import type { MemoryStore, MemorySynthesisMode } from './memory.js';
import { type LlmClient } from './upstream/llm.js';
import type { Wiki } from './wiki.js';
/** 为主题生成稳定的 ASCII 标识符（保留既有英文 slugify 结果，纯中文/非 ASCII 使用确定性短哈希防止 obs:- 碰撞）。 */
export declare function stableObservationTopicSlug(topic: string): string;
export declare function observationIdForTopic(topic: string): string;
export type ObservationConfidence = 'high' | 'medium' | 'low' | 'contested';
export interface LivingObservationRecord {
    id: string;
    topic: string;
    title: string;
    summary: string;
    proofCount: number;
    sourceMemoryIds: string[];
    entities: string[];
    hotQueryScore: number;
    synthesisMode: MemorySynthesisMode;
    confidence: ObservationConfidence;
    hasConflicts: boolean;
    status: 'active' | 'archived';
    updatedAt: string;
}
export interface RefreshObservationsOptions {
    mode?: 'auto' | 'extractive' | 'llm';
    dryRun?: boolean;
    minProofCount?: number;
    maxObservations?: number;
    llm?: LlmClient;
    telemetryRoot?: string;
    globalRoot?: string;
    scope?: KnowledgeLayerScope;
    nowMs?: number;
}
export interface RefreshObservationsReport {
    schema_version: 'evolve-living-observations/1.0';
    mode: 'auto' | 'extractive' | 'llm';
    dry_run: boolean;
    generated_at: string;
    summary: {
        scanned_memories: number;
        candidate_topics: number;
        observations_upserted: number;
        contested_observations: number;
        telemetry_boosted_topics: number;
    };
    observations: LivingObservationRecord[];
}
export declare const MEMORY_OBSERVATIONS_TABLES_SQL = "\nCREATE TABLE IF NOT EXISTS memory_observations (\n  namespace TEXT NOT NULL,\n  id TEXT NOT NULL,\n  topic TEXT NOT NULL,\n  title TEXT NOT NULL,\n  summary TEXT NOT NULL,\n  proof_count INTEGER NOT NULL DEFAULT 0,\n  source_memory_ids_json TEXT NOT NULL DEFAULT '[]',\n  entities_json TEXT NOT NULL DEFAULT '[]',\n  hot_query_score REAL NOT NULL DEFAULT 0,\n  synthesis_mode TEXT NOT NULL DEFAULT 'extractive',\n  confidence TEXT NOT NULL DEFAULT 'medium',\n  has_conflicts INTEGER NOT NULL DEFAULT 0,\n  status TEXT NOT NULL DEFAULT 'active',\n  updated_at TEXT NOT NULL,\n  PRIMARY KEY (namespace, id)\n);\nCREATE INDEX IF NOT EXISTS idx_memory_observations_topic ON memory_observations (namespace, status, topic);\n";
export declare function ensureObservationsSchema(db: DatabaseSync): void;
export declare function upsertObservationInDb(db: DatabaseSync, namespace: string, record: LivingObservationRecord): void;
export declare function listObservationsInDb(db: DatabaseSync, namespace: string, options?: {
    status?: 'active' | 'archived' | 'all';
    topic?: string;
    limit?: number;
}): LivingObservationRecord[];
export declare function getObservationInDb(db: DatabaseSync, namespace: string, idOrTopic: string): LivingObservationRecord | undefined;
export declare function searchObservationsInDb(db: DatabaseSync, namespace: string, query: string, limit?: number): Array<LivingObservationRecord & {
    score: number;
}>;
/**
 * 基于活跃热/温记忆与遥测查询热点，持续刷新高频主题的活观察（Living Observations）。
 */
export declare function refreshLivingObservations(memory: MemoryStore, options?: RefreshObservationsOptions): Promise<RefreshObservationsReport>;
/**
 * 将高置信度活观察提交为受控 Wiki `reference` 提案（严守 kb propose/apply 审批门禁，绝不直接写入 wiki/entries/）。
 */
export declare function proposeObservationToWiki(wiki: Wiki, observation: LivingObservationRecord, options?: {
    scope?: string[];
    categories?: string[];
}): {
    warnings?: string[] | undefined;
    applied_at?: string | undefined;
    review?: {
        relationship: "overlap" | "conflict" | "independent";
        rationale: string;
        related: string[];
    } | undefined;
    candidate?: {
        closeout: string;
        id: string;
    } | undefined;
    id: string;
    entry: string;
    operation: "create" | "update" | "promote" | "retire";
    state: "pending" | "applying" | "applied";
    sources: string[];
    baseline_sha256: string | null;
    result_sha256: string;
    before: string | null;
    after: string;
} | {
    conflicts: import("./knowledge-conflict.js").ConflictMatch[];
    warnings?: string[] | undefined;
    applied_at?: string | undefined;
    review?: {
        relationship: "overlap" | "conflict" | "independent";
        rationale: string;
        related: string[];
    } | undefined;
    candidate?: {
        closeout: string;
        id: string;
    } | undefined;
    id: string;
    entry: string;
    operation: "create" | "update" | "promote" | "retire";
    state: "pending" | "applying" | "applied";
    sources: string[];
    baseline_sha256: string | null;
    result_sha256: string;
    before: string | null;
    after: string;
};
export declare function renderObservationsCompact(observations: readonly LivingObservationRecord[]): string;
