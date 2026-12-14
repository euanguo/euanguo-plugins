import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
export type MemoryEntityType = 'path' | 'module' | 'symbol' | 'anchor' | 'exact' | 'topic';
export type MemoryLinkType = 'entity' | 'causal' | 'temporal' | 'supersedes';
export interface ExtractedMemoryEntity {
    type: MemoryEntityType;
    key: string;
    display: string;
}
export interface MemoryGraphHit {
    key: number;
    score: number;
    hop: number;
    via: string;
    linkType: MemoryLinkType | 'direct_entity';
}
export interface TemporalCue {
    startIso: string;
    endIso: string;
    targetMs: number;
}
export declare const MEMORY_GRAPH_TABLES_SQL = "\nCREATE TABLE IF NOT EXISTS memory_entities (\n  memory_key INTEGER NOT NULL REFERENCES memory_records(key) ON DELETE CASCADE,\n  entity_type TEXT NOT NULL,\n  entity_key TEXT NOT NULL,\n  display_name TEXT NOT NULL,\n  PRIMARY KEY (memory_key, entity_type, entity_key)\n);\nCREATE INDEX IF NOT EXISTS idx_memory_entities_lookup ON memory_entities (entity_key, entity_type, memory_key);\nCREATE TABLE IF NOT EXISTS memory_links (\n  from_key INTEGER NOT NULL REFERENCES memory_records(key) ON DELETE CASCADE,\n  to_key INTEGER NOT NULL REFERENCES memory_records(key) ON DELETE CASCADE,\n  link_type TEXT NOT NULL,\n  weight REAL NOT NULL DEFAULT 1.0,\n  via TEXT,\n  created_at TEXT NOT NULL,\n  PRIMARY KEY (from_key, to_key, link_type)\n);\nCREATE INDEX IF NOT EXISTS idx_memory_links_from ON memory_links (from_key, link_type);\nCREATE INDEX IF NOT EXISTS idx_memory_links_to ON memory_links (to_key, link_type);\n";
export declare const LINK_TYPE_MULTIPLIERS: Record<MemoryLinkType, number>;
export declare function ensureMemoryGraphSchema(db: DatabaseSync): void;
/**
 * 零 LLM 成本确定性抽取代码路径、模块、符号、错误码与机器标识实体。
 */
export declare function extractMemoryEntities(input: {
    content: string;
    topic?: string;
    tags?: readonly string[];
    exactValues?: readonly string[];
}): ExtractedMemoryEntity[];
/**
 * 从外部来源（如 CodeGraph 命中的文件路径、限定符号名）规范化实体查询键。
 */
export declare function normalizeSeedEntities(rawEntities: readonly string[]): ExtractedMemoryEntity[];
/**
 * 从查询文本提取高信号实体，用于直接实体召回与图扩散种子。
 */
export declare function extractQueryEntities(query: string): ExtractedMemoryEntity[];
/**
 * 在单一 SQLite 事务内写入单条记忆的实体索引及四类加权图边（entity / causal / temporal / supersedes）。
 */
export declare function indexMemoryGraphRecord(db: DatabaseSync, params: {
    namespace: string;
    memoryKey: number;
    recordId: string;
    type: string;
    session: string;
    content: string;
    topic?: string;
    tags?: readonly string[];
    exactValues?: readonly string[];
    occurredAt: string;
    supersededBy?: string | null;
    now: string;
}): void;
/**
 * 为尚未建立实体/图索引的存量记忆执行幂等补建。
 */
export declare function backfillMemoryGraph(db: DatabaseSync, namespace: string): {
    indexed: number;
};
/**
 * 基于实体直接命中 + 有界多跳扩散激活（带边类型乘子）召回关联记忆键。
 */
export declare function traverseMemoryGraph(db: DatabaseSync, params: {
    namespace: string;
    whereSql: string;
    whereArgs: readonly SQLInputValue[];
    seedKeys?: ReadonlyArray<{
        key: number;
        score: number;
    }>;
    queryEntities?: readonly ExtractedMemoryEntity[];
    maxHops?: number;
    hopDecay?: number;
    minScore?: number;
    maxNodes?: number;
    allowedLinkTypes?: readonly MemoryLinkType[];
}): MemoryGraphHit[];
/**
 * 检测查询中是否包含显式时间线索（ISO 日期、年月或中文年月）；无时间线索时返回 undefined 实现零开销跳过。
 */
export declare function extractTemporalCue(query: string): TemporalCue | undefined;
