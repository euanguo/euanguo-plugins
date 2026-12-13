import type { KnowledgeAuthority, KnowledgeKind, KnowledgeLayer, KnowledgeLayerScope, KnowledgeScope, KnowledgeStatus, KnowledgeStorageKind } from './kb.js';
import { type ConflictRecord, type KnowledgeAnalyticsReport, type LineageRecord } from './knowledge-telemetry.js';
export declare const KNOWLEDGE_EXPORT_IR_VERSION = "evolve-kb-export/1.0";
export declare const KNOWLEDGE_EXPORT_REPORT_VERSION = "evolve-kb-export-report/1.0";
export interface ExportKnowledgeUsage {
    search_hits: number;
    read_count: number;
    helpful_count: number;
    adopted_count: number;
    ineffective_count: number;
    not_applicable_count: number;
    conflict_count: number;
    window_hits: number;
    window_reads: number;
    last_hit_at?: string;
    last_read_at?: string;
    last_feedback_at?: string;
    freshness: number;
    top_queries: Array<{
        query: string;
        count: number;
    }>;
}
export interface ExportKnowledgeEntry {
    local_id: string;
    id: string;
    raw_id: string;
    storage_kind: KnowledgeStorageKind;
    kind: KnowledgeKind;
    scope: KnowledgeLayerScope;
    status: KnowledgeStatus;
    authority: KnowledgeAuthority;
    title: string;
    snippet: string;
    content: string;
    sources: string[];
    categories: string[];
    entry_scope: string[];
    keywords: string[];
    repositories: string[];
    confidence?: string;
    conflicts_with: string[];
    supersedes: string[];
    superseded_by?: string;
    promoted_from: string[];
    merged_from: string[];
    type?: string;
    scene?: string;
    session?: string;
    priority?: number;
    created_at?: string;
    updated_at?: string;
    version?: number;
    content_sha256: string;
    metadata_sha256: string;
    telemetry_sha256: string;
    usage: ExportKnowledgeUsage;
    lineage: {
        supersedes: LineageRecord[];
        superseded_by: LineageRecord[];
        merges: LineageRecord[];
        merged_into: LineageRecord[];
        promotes_to: LineageRecord[];
        promoted_from: LineageRecord[];
    };
    conflicts: ConflictRecord[];
    wikilinks: string[];
}
export interface KnowledgeExportBundle {
    schema_version: typeof KNOWLEDGE_EXPORT_IR_VERSION;
    exported_at: string;
    scope: KnowledgeScope;
    filters: {
        kind?: KnowledgeKind;
        categories?: string[];
        since?: string;
        include_deprecated: boolean;
    };
    analytics: KnowledgeAnalyticsReport;
    entries: ExportKnowledgeEntry[];
}
export interface ExportEntryAction {
    local_id: string;
    id: string;
    title: string;
    action: 'create' | 'update_content' | 'update_props' | 'archive' | 'skip' | 'error';
    external_id?: string;
    external_url?: string;
    reason?: string;
}
export interface ExportRunReport {
    schema_version: typeof KNOWLEDGE_EXPORT_REPORT_VERSION;
    target: string;
    target_profile: string;
    dry_run: boolean;
    exported_at: string;
    summary: {
        total: number;
        created: number;
        updated_content: number;
        updated_props: number;
        archived: number;
        skipped: number;
        errors: number;
    };
    target_location?: string;
    actions: ExportEntryAction[];
    bundle?: KnowledgeExportBundle;
}
export interface KnowledgeExportContext {
    root: string;
    globalRoot?: string;
    target: string;
    targetProfile: string;
    out?: string;
    databaseId?: string;
    parentPageId?: string;
    dryRun: boolean;
    force: boolean;
    includeDeprecated: boolean;
    fetchImpl?: typeof fetch;
    config?: Record<string, unknown>;
}
export interface KnowledgeExporterAdapter {
    readonly name: string;
    readonly description?: string;
    readonly source?: 'builtin' | 'plugin';
    export(bundle: KnowledgeExportBundle, context: KnowledgeExportContext): Promise<ExportRunReport>;
}
/** 构造规范化导出中间表示（Export IR），聚合正文、元数据、遥测热点、冲突与血缘关系。 */
export declare function buildKnowledgeExportBundle(options: {
    root: string;
    globalRoot?: string;
    scope?: KnowledgeScope;
    layers: readonly KnowledgeLayer[];
    kind?: KnowledgeKind;
    categories?: string[];
    since?: string;
    includeDeprecated?: boolean;
    nowMs?: number;
}): KnowledgeExportBundle;
export declare const jsonExporterAdapter: KnowledgeExporterAdapter;
export declare const markdownExporterAdapter: KnowledgeExporterAdapter;
/** 将条目正文及遥测/血缘元数据转换为符合 Notion API 长度限制的 Block 列表。 */
export declare function markdownToNotionBlocks(entry: ExportKnowledgeEntry): Array<Record<string, unknown>>;
export declare const notionExporterAdapter: KnowledgeExporterAdapter;
/** 发现并合并内置适配器与项目/全局 `.evolve/exporters/*.mjs` 插件适配器。 */
export declare function discoverExporterAdapters(root: string, globalRoot?: string, explicitExporterPath?: string): Promise<Map<string, KnowledgeExporterAdapter>>;
export declare function runKnowledgeExport(bundle: KnowledgeExportBundle, context: KnowledgeExportContext & {
    exporterPath?: string;
}): Promise<ExportRunReport>;
