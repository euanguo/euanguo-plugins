import type { KnowledgeLayer, KnowledgeScope } from './kb.js';
import { type UsageConcentration } from './knowledge-decay.js';
export type LintSeverity = 'P0' | 'P1' | 'P2';
export interface KnowledgeLintFinding {
    id: string;
    severity: LintSeverity;
    category: 'potential_conflict' | 'exact_duplicate' | 'subset_duplicate' | 'needs_review' | 'stale_knowledge' | 'consolidation_candidate' | 'bloated_memory' | 'broken_wikilink' | 'orphan_page' | 'stale_code_anchor' | 'exposure_concentration';
    storageKind: 'wiki' | 'memory' | 'usage';
    scope: 'project' | 'global';
    targets: string[];
    evidence: string;
    suggested_action: string;
}
export interface KnowledgeLintReport {
    schema_version: 'evolve-kb-lint/1.0';
    scope: KnowledgeScope;
    generated_at: string;
    summary: {
        wiki_total: number;
        wiki_active: number;
        wiki_deprecated: number;
        wiki_needs_review: number;
        wiki_contested: number;
        wiki_stale: number;
        episodic_total: number;
        episodic_hot: number;
        episodic_warm: number;
        episodic_fuzzy: number;
        episodic_deep: number;
        episodic_stale: number;
        episodic_superseded: number;
        episodic_bloated: number;
        findings_total: number;
        p0: number;
        p1: number;
        p2: number;
    };
    freshness: {
        wiki_avg: number;
        episodic_avg: number;
    };
    usage: {
        search_hits_total: number;
        read_count_total: number;
        helpful_feedback_total: number;
        ineffective_feedback_total: number;
        conflict_feedback_total: number;
        exposure_concentration: UsageConcentration;
    };
    findings: KnowledgeLintFinding[];
}
export declare function lintKnowledge(options: {
    root: string;
    scope?: KnowledgeScope;
    layers: readonly KnowledgeLayer[];
    nowMs?: number;
}): KnowledgeLintReport;
export declare function renderKbLintCompact(report: KnowledgeLintReport): string;
