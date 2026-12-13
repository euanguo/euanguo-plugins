import { type KnowledgeReadsReceipt } from './knowledge-reads.js';
interface Sample {
    passed: boolean;
    feedback?: string;
    knowledgeReads?: KnowledgeReadsReceipt;
}
interface Observation extends Sample {
    loaded: Array<{
        path: string;
        sha256: string;
    }>;
    samples?: Sample[];
}
export declare function replaySkillAddition(root: string, data: unknown, options: {
    runner: string;
    scenarios: unknown;
}): {
    mode?: "addition" | "package";
    base: string;
    candidate: string;
    entry: string;
    package_path?: string;
    files: string[];
    sources: string[];
    runnerSha256: string;
    scenarios: Array<{
        id: string;
        inputSha256: string;
        baseline: Observation;
        candidate: Observation;
    }>;
    id: string;
};
export declare function replaySkillPackage(root: string, data: unknown, options: {
    runner: string;
    scenarios: unknown;
}): {
    mode?: "addition" | "package";
    base: string;
    candidate: string;
    entry: string;
    package_path?: string;
    files: string[];
    sources: string[];
    runnerSha256: string;
    scenarios: Array<{
        id: string;
        inputSha256: string;
        baseline: Observation;
        candidate: Observation;
    }>;
    id: string;
};
export declare function changeSkillVersion(root: string, id: string, rollback?: boolean): {
    id: string;
    commit: string;
    replayed: boolean;
};
export {};
