import type { SkillRouteDecision } from './skill-route.js';
export declare const SKILL_DESIGN_TASK_VERSION = "skill-design-task/1.0";
export declare const SKILL_DESIGN_RECEIPT_VERSION = "skill-design-receipt/1.0";
export interface SkillDesignTask {
    schema_version: typeof SKILL_DESIGN_TASK_VERSION;
    id: string;
    created_at: string;
    route: 'skill-design';
    source: {
        closeout_id: string;
        candidate_id: string;
        evidence: string[];
        content: string;
    };
    target: {
        skill_id?: string;
        skill_version?: string;
        entry?: string;
    };
    design_request: {
        reasons: string[];
        instruction: string;
        acceptance: string[];
    };
}
export interface SkillDesignReceipt {
    schema_version: typeof SKILL_DESIGN_RECEIPT_VERSION;
    id: string;
    task_id: string;
    status: 'designed' | 'reviewed' | 'replayed' | 'applied' | 'rolled_back';
    runner: {
        path: string;
        sha256: string;
    };
    design: {
        schema_version: 'skill-design/1.0';
        task_id: string;
        draft: Record<string, unknown>;
    };
    review?: {
        status: 'passed';
        checks: string[];
    };
    replay_receipt_id?: string;
}
export declare function resolveSkillEntry(root: string, skillId: string): string;
export declare function createSkillDesignTask(root: string, input: {
    closeoutId: string;
    candidateId: string;
    content: string;
    sources: string[];
    decision: SkillRouteDecision;
    skillId?: string;
    skillVersion?: string;
}): {
    id: string;
    path: string;
    task: SkillDesignTask;
    replayed: boolean;
};
export declare function readSkillDesignTask(root: string, id: string): SkillDesignTask;
export declare function runSkillDesign(root: string, taskId: string, runnerPath: string): {
    path: string;
    replayed: boolean;
    schema_version: typeof SKILL_DESIGN_RECEIPT_VERSION;
    id: string;
    task_id: string;
    status: "designed" | "reviewed" | "replayed" | "applied" | "rolled_back";
    runner: {
        path: string;
        sha256: string;
    };
    design: {
        schema_version: "skill-design/1.0";
        task_id: string;
        draft: Record<string, unknown>;
    };
    review?: {
        status: "passed";
        checks: string[];
    };
    replay_receipt_id?: string;
};
export declare function reviewSkillDesign(root: string, designId: string): SkillDesignReceipt;
export declare function replaySkillDesign(root: string, designId: string, options: {
    runner: string;
    scenarios: unknown;
}): SkillDesignReceipt & {
    replay: Record<string, unknown>;
};
export declare function applySkillDesign(root: string, designId: string, rollback?: boolean): {
    design_id: string;
    replay_receipt_id: string;
    id: string;
    commit: string;
    replayed: boolean;
};
