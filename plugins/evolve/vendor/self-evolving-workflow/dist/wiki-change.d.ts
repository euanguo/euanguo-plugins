import type { WikiIndexTarget } from './wiki-pages.js';
type Operation = 'create' | 'update' | 'promote' | 'retire';
type State = 'pending' | 'applying' | 'applied';
export declare function closeoutDbPath(root: string): string;
export declare function proposeWikiChange(wiki: WikiIndexTarget, value: unknown, evidence: readonly string[], candidate?: {
    closeout: string;
    id: string;
    sources: readonly string[];
    related: string[];
}): {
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
