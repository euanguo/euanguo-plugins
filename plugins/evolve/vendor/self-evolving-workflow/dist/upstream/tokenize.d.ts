export declare const ZH_STOP_WORDS: Set<string>;
export declare function buildFtsQuery(text: string): string | null;
export declare function tokenizeForFts(text: string): string;
export declare function bm25RankToScore(rank: number): number;
