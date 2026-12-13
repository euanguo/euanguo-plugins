import type { PageFrontmatter } from './upstream/frontmatter.js';
export declare const wikiCategories: readonly ["coding", "arch", "debug", "test", "review", "learning", "ui"];
export type WikiCategory = typeof wikiCategories[number];
export declare const wikiConfidenceLevels: readonly ["high", "medium", "low", "contested"];
export type WikiConfidence = typeof wikiConfidenceLevels[number];
export interface WikiEntryMetadata {
    mode: 'constraint' | 'reference';
    status: 'active' | 'deprecated' | 'needs_review';
    scope: string[];
    aliases: string[];
    categories?: WikiCategory[];
    repositories?: string[];
    keywords?: string[];
    confidence?: WikiConfidence;
    conflictsWith?: string[];
    supersedes?: string[];
    supersededBy?: string;
    promotedFrom?: string[];
    mergedFrom?: string[];
}
export interface WikiContext {
    task?: string;
    paths?: string[];
    categories?: WikiCategory[];
    repository?: string;
    keyword?: string;
    includePathScoped?: boolean;
}
export declare function isWikiCategory(value: unknown): value is WikiCategory;
export declare function isRepositoryId(value: unknown): value is string;
export declare function readWikiEntryMetadata(path: string, frontmatter: PageFrontmatter, body: string): WikiEntryMetadata | undefined;
export declare function splitLegacyKeywords(value: unknown): string[];
export declare function appliesToContext(entry: WikiEntryMetadata, context: WikiContext, body: string): boolean;
export declare function contextSpecificity(entry: WikiEntryMetadata, context: WikiContext): number;
