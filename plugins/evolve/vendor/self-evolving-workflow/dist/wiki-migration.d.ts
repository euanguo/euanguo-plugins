import type { Wiki } from './wiki.js';
interface LegacyWikiLayer {
    scope: 'project' | 'global' | 'team' | 'personal';
    uid?: string;
    knowhowOnly?: boolean;
}
export declare function validateWikiMemberUid(uid: string | undefined): string;
export declare function migrateLegacyWiki(wiki: Wiki, sourceRoot: string, project: string, apply?: boolean, layer?: LegacyWikiLayer): {
    issues?: string[] | undefined;
    id: string;
    origin: string;
    alias: string;
    status: "active" | "deprecated" | "needs_review";
    existing: boolean;
}[];
export {};
