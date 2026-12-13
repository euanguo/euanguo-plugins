import type { DatabaseSync } from 'node:sqlite';
import { type Session } from './session-queries.js';
export declare function boundedEvidence(content: string, max?: number): string;
/** 在同一事务内冻结完成状态、密封产出与原生结案任务。 */
export declare function buildAndQueueSessionCloseout(db: DatabaseSync, root: string, session: Session, project: string): {
    recommended_actions: string[];
    evolve_signals?: string[] | undefined;
    review_command?: string | undefined;
    status: "completed";
    completed_at: string;
    completion_id: string;
    closeout_state: "pending";
    closeout_project: string;
    closeout_command: string;
    evolve_reminder: boolean;
};
