import { type ConflictMatch } from './knowledge-conflict.js';
import { type WikiIndexTarget } from './wiki-pages.js';
type Operation = 'create' | 'update' | 'promote' | 'retire';
type State = 'pending' | 'applying' | 'applied';
export declare function closeoutDbPath(root: string): string;
export interface WikiChangeCandidate {
    closeout: string;
    id: string;
    sources: readonly string[];
    related: string[];
}
/**
 * 统一对受治理 Wiki 提案（create / update / promote）执行启发式冲突检测并记录到 wiki.root 对应的遥测账本。
 * 自动排除自身、supersedes 与 merged_from 目标，并跳过已 applied 幂等重放与 retire 提案。
 */
export declare function detectAndRecordWikiProposalConflicts(wiki: WikiIndexTarget, proposed: {
    operation: Operation;
    entry: string;
    state: State;
    sources: readonly string[];
    after: string;
}, options: {
    detectedBy: 'kb_add' | 'wiki_change';
    scope?: 'project' | 'global';
    maxResults?: number;
}): ConflictMatch[];
export declare function proposeWikiChange(wiki: WikiIndexTarget, value: unknown, evidence: readonly string[], candidate?: WikiChangeCandidate): {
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
    operation: Operation;
    state: State;
    sources: string[];
    baseline_sha256: string | null;
    result_sha256: string;
    before: string | null;
    after: string;
};
export declare function applyWikiChange(wiki: WikiIndexTarget, id: string): {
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
    operation: Operation;
    state: State;
    sources: string[];
    baseline_sha256: string | null;
    result_sha256: string;
    before: string | null;
    after: string;
} & {
    replayed: boolean;
};
export declare function listWikiChanges(wiki: WikiIndexTarget, selection?: {
    id?: string;
    entry?: string;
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
    operation: Operation;
    state: State;
    sources: string[];
    baseline_sha256: string | null;
    result_sha256: string;
    before: string | null;
    after: string;
}[];
/**
 * 删除受管 Wiki 条目文件并刷新索引；受锁保护条目拒绝删除。
 */
export declare function deleteWikiEntry(wiki: WikiIndexTarget, entryId: string): {
    deleted: boolean;
    id: string;
    path?: string;
};
export {};
