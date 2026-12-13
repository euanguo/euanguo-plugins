import { type WikiContext } from './wiki-entry.js';
import type { Wiki } from './wiki.js';
export type WikiLookupScope = Pick<WikiContext, 'repository' | 'task' | 'paths' | 'categories'>;
export interface WikiPrior {
    id: string;
    title: string;
    mode: 'constraint' | 'reference';
    content: string;
    scope: string[];
    categories?: string[];
    repositories?: string[];
    sources: string[];
    lookup_scope: WikiLookupScope;
    source_search_id: string;
    content_sha256: string;
    storage_scope?: 'project' | 'global';
}
export declare function buildWikiPrior(page: NonNullable<ReturnType<Wiki['getEntry']>>, mode: WikiPrior['mode'], lookupScope: WikiLookupScope, searchId: string): WikiPrior;
export declare function wikiLookupScope(value?: unknown): WikiLookupScope;
