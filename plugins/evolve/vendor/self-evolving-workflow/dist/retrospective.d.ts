import { type ConversationMessage } from './memory.js';
import type { LlmClient } from './upstream/llm.js';
import type { Wiki } from './wiki.js';
import { type KnowledgeReadsReceipt } from './knowledge-reads.js';
export interface SkillSignal {
    id: string;
    kind: 'correction' | 'error' | 'retry' | 'aborted' | 'verified_fix' | 'workflow_issue' | 'unclassified';
    summary: string;
    sources: string[];
    runIds: string[];
}
export interface ReviewedRun {
    id: string;
    command: string;
    skillRef?: ReviewedSkillReference;
    skillReads?: {
        source: string;
        files: Array<{
            path: string;
            sha256: string;
        }>;
    };
    knowledgeReads?: {
        source: string;
        receipt: KnowledgeReadsReceipt;
    };
    retryOf?: string;
    source: string;
}
interface ReviewedSkillReference {
    skill_id: string;
    commit: string;
    tree: string;
    package_path: string;
    entry: string;
}
export declare function reviewSkillExecution(wiki: Wiki, project: string, execution: string, model: () => LlmClient): Promise<{
    execution: string;
    receipt: string;
    skill: {
        id: string;
        version: string;
        status: "cancelled" | "failed" | "succeeded";
    };
    evidence: number;
    signals: SkillSignal[];
}>;
export declare function reviewSession(root: string, session: string, options: {
    model?: () => LlmClient;
    transcript?: ConversationMessage[];
    deterministicOnly?: boolean;
}): Promise<{
    llm_status?: "failed" | undefined;
    warnings?: string[] | undefined;
    session: string;
    evidence: number;
    runs: ReviewedRun[];
    signals: SkillSignal[];
}>;
export {};
