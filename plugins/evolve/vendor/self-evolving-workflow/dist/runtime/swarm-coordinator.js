import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InputError, requireText, stripBom } from '../common.js';
import { workflowName } from '../workflow-names.js';
import { workflowBlob, workflowHash, workflowPath } from '../workflow-skills.js';
import { findRun, safeFile, workflowId } from './session-queries.js';
export function applySwarmTeamMutation(session, runId, runDir, action, assignment, change) {
    const run = findRun(session, runId);
    if (workflowName(run.skill.skill_id) !== 'ew-swarm' || run.status !== 'running') {
        throw new InputError('Select a running Swarm Run');
    }
    if (action !== 'report' && run.owner !== change.actor) {
        throw new InputError('Use the Swarm coordinator identity');
    }
    const taskId = workflowId(assignment.id, 'assignment ID');
    const roster = run.assignments ??= {};
    if (action === 'assign') {
        if (Object.hasOwn(roster, taskId))
            throw new InputError('Assignment already exists: ' + taskId);
        workflowPath(assignment.path, '.json');
        if (!assignment.path.startsWith('outputs/') && !assignment.path.startsWith('work/team/scores/')) {
            throw new InputError('Assignment output belongs under outputs/ or work/team/scores/');
        }
        if (Object.values(roster).some(item => item.path === assignment.path && !item.cancellation)) {
            throw new InputError('Another assignment owns this output');
        }
        roster[taskId] = assignment;
    }
    else {
        const task = roster[taskId];
        if (!Object.hasOwn(roster, taskId) || task.result || task.cancellation) {
            throw new InputError('Select an outstanding assignment');
        }
        if (action === 'cancel') {
            task.cancellation = requireText(change.reason, 'assignment cancellation reason');
        }
        else {
            if (task.role !== change.actor)
                throw new InputError('Use the assigned worker identity');
            const bytes = safeFile(runDir, task.path);
            if (!bytes)
                throw new InputError('Assignment artifact is required: ' + task.path);
            JSON.parse(stripBom(bytes.toString('utf8')));
            task.result = {
                summary: requireText(assignment.result?.summary, 'assignment summary'),
                sha256: workflowHash(bytes),
            };
        }
    }
    return { run_id: run.id, assignment: roster[taskId] };
}
export function materializeSwarmController(root, run) {
    if (workflowName(run.skill_ref.skill_id) !== 'ew-swarm' || run.status !== 'running') {
        throw new InputError('Select a running Swarm Run');
    }
    const work = join(run.run_dir, 'work');
    const target = join(work, 'controller');
    mkdirSync(target, { recursive: true });
    for (const source of ['scripts/aco.py', 'scripts/pheromone.py', 'scripts/scoring.py', 'specs/swarm-config-template.json']) {
        const bytes = workflowBlob(root, run.skill_ref.commit, run.skill_ref.package_path + '/' + source);
        const name = source.split('/').at(-1);
        const existing = safeFile(run.run_dir, 'work/controller/' + name);
        if (existing && !existing.equals(bytes))
            throw new InputError('Controller file changed: ' + name);
        if (!existing)
            writeFileSync(join(target, name), bytes, { flag: 'wx' });
    }
    return {
        controller_dir: target,
        script: join(target, 'aco.py'),
        config_template: join(target, 'swarm-config-template.json'),
    };
}
