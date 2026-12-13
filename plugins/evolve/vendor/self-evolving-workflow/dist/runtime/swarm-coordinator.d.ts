import { type WorkflowSkill } from '../workflow-skills.js';
import { type Assignment, type Mutation, type Session } from './session-queries.js';
export declare function applySwarmTeamMutation(session: Session, runId: string, runDir: string, action: 'assign' | 'report' | 'cancel', assignment: Assignment, change: Mutation): {
    run_id: string;
    assignment: Assignment;
};
export declare function materializeSwarmController(root: string, run: {
    run_dir: string;
    status: string;
    skill_ref: WorkflowSkill;
}): {
    controller_dir: string;
    script: string;
    config_template: string;
};
