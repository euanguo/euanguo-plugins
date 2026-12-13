import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { recordCandidateRoute } from './closeout.js';
import { InputError, LEGACY_AGENT_MEMORY_DIR, requireText, resolveEvolveStorage, stripBom, writeJsonAtomic } from './common.js';
import { draftSkillAddition } from './skill-addition.js';
import { changeSkillVersion, replaySkillAddition, replaySkillPackage } from './skill-replay.js';
import { Wiki } from './wiki.js';
import { projectSkillRoots } from './workflow-skills.js';
export const SKILL_DESIGN_TASK_VERSION = 'skill-design-task/1.0';
export const SKILL_DESIGN_RECEIPT_VERSION = 'skill-design-receipt/1.0';
function hash(value) {
    return createHash('sha256').update(value).digest('hex');
}
function designRoot(root) {
    return resolveEvolveStorage(root, ['skill-design'], join(resolve(root), LEGACY_AGENT_MEMORY_DIR, 'skill-design'));
}
function taskPath(root, id) {
    if (!/^[a-f0-9]{64}$/.test(id))
        throw new InputError('Expected an exact Skill design task ID');
    return join(designRoot(root), 'tasks', `${id}.json`);
}
function receiptPath(root, id) {
    if (!/^[a-f0-9]{64}$/.test(id))
        throw new InputError('Expected an exact Skill design receipt ID');
    return join(designRoot(root), 'receipts', `${id}.json`);
}
function object(value, field) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new InputError(`Invalid ${field}`);
    return value;
}
function stringList(value, field) {
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) {
        throw new InputError(`Invalid ${field}`);
    }
    return [...new Set(value.map(item => item.trim()))];
}
export function resolveSkillEntry(root, skillId) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(skillId) || skillId.includes('..')) {
        throw new InputError('Invalid Skill ID: ' + skillId);
    }
    const candidates = [skillId];
    if (!skillId.startsWith('ew-'))
        candidates.push(`ew-${skillId}`);
    for (const candidate of candidates) {
        for (const skillRoot of projectSkillRoots) {
            for (const entry of [
                `${skillRoot}/${candidate}/SKILL.md`,
                `${skillRoot}/ew-orchestrate/steps/${candidate}/SKILL.md`,
            ]) {
                if (existsSync(resolve(root, entry)))
                    return entry;
            }
        }
    }
    const existingRoot = projectSkillRoots.find(skillRoot => existsSync(resolve(root, skillRoot)));
    return `${existingRoot ?? 'skills'}/${skillId}/SKILL.md`;
}
function writeOnce(path, content) {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) {
        if (readFileSync(path, 'utf8') !== content)
            throw new InputError(`Skill design artifact changed: ${path}`);
        return false;
    }
    writeFileSync(path, content, { flag: 'wx' });
    return true;
}
function readTask(root, id) {
    const path = taskPath(root, id);
    if (!existsSync(path))
        throw new InputError(`Skill design task not found: ${id}`);
    const task = object(JSON.parse(stripBom(readFileSync(path, 'utf8'))), 'Skill design task');
    if (task.schema_version !== SKILL_DESIGN_TASK_VERSION || task.id !== id || task.route !== 'skill-design') {
        throw new InputError(`Invalid Skill design task: ${id}`);
    }
    return task;
}
function readReceipt(root, id) {
    const path = receiptPath(root, id);
    if (!existsSync(path))
        throw new InputError(`Skill design receipt not found: ${id}`);
    const receipt = object(JSON.parse(stripBom(readFileSync(path, 'utf8'))), 'Skill design receipt');
    if (receipt.schema_version !== SKILL_DESIGN_RECEIPT_VERSION || receipt.id !== id ||
        !receipt.design || receipt.design.schema_version !== 'skill-design/1.0') {
        throw new InputError(`Invalid Skill design receipt: ${id}`);
    }
    return receipt;
}
function saveReceipt(root, receipt) {
    writeJsonAtomic(receiptPath(root, receipt.id), receipt);
}
export function createSkillDesignTask(root, input) {
    if (input.decision.route !== 'skill-design' || !input.decision.invoke_meta_skill) {
        throw new InputError('Skill design task requires a skill-design route decision');
    }
    const skillId = input.skillId === undefined ? undefined : requireText(input.skillId, 'Skill ID');
    if (skillId && !/^[a-z0-9][a-z0-9-]*$/i.test(skillId))
        throw new InputError('Invalid Skill ID for design task');
    const content = requireText(input.content, 'Skill design candidate content');
    const sources = stringList(input.sources, 'Skill design evidence');
    if (!sources.length)
        throw new InputError('Skill design task requires evidence');
    const taskBase = {
        schema_version: SKILL_DESIGN_TASK_VERSION,
        route: 'skill-design',
        source: {
            closeout_id: requireText(input.closeoutId, 'closeout ID'),
            candidate_id: requireText(input.candidateId, 'candidate ID'),
            evidence: sources,
            content,
        },
        target: {
            ...(skillId ? { skill_id: skillId } : {}),
            ...(input.skillVersion ? { skill_version: requireText(input.skillVersion, 'Skill version') } : {}),
            ...(skillId ? { entry: resolveSkillEntry(root, skillId) } : {}),
        },
        design_request: {
            reasons: input.decision.reasons,
            instruction: input.decision.meta_skill?.instruction ?? 'Design the smallest Skill package that captures the verified workflow.',
            acceptance: [
                'Preserve the evidence and target Skill identity.',
                'Keep the design in a candidate artifact until review passes.',
                'Return a replayable draft with at least one failing and one passing scenario.',
                'For a new or contract-changing Skill, return mode package with every new Markdown file in changes.',
                'Use Markdown links for conditional procedure documents.',
            ],
        },
    };
    const id = hash(JSON.stringify(taskBase));
    const task = { ...taskBase, id, created_at: new Date().toISOString() };
    const path = taskPath(root, id);
    const replayed = !writeOnce(path, JSON.stringify(task, null, 2) + '\n');
    return { id, path, task, replayed };
}
export function readSkillDesignTask(root, id) {
    return readTask(root, id);
}
export function runSkillDesign(root, taskId, runnerPath) {
    const task = readTask(root, taskId);
    const runner = resolve(requireText(runnerPath, 'design runner'));
    if (!existsSync(runner))
        throw new InputError(`Design runner not found: ${runner}`);
    const output = execFileSync(process.execPath, [runner], {
        cwd: resolve(root), input: JSON.stringify({ task, task_id: task.id, root: resolve(root) }),
        encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: 120_000,
    });
    const design = object(JSON.parse(output), 'Skill design output');
    if (design.schema_version !== 'skill-design/1.0' || design.task_id !== task.id) {
        throw new InputError('Design runner returned an invalid Skill design envelope');
    }
    const draft = object(design.draft, 'Skill design draft');
    const designReceipt = {
        schema_version: SKILL_DESIGN_RECEIPT_VERSION,
        id: hash(JSON.stringify([task.id, design])),
        task_id: task.id,
        status: 'designed',
        runner: { path: runner, sha256: hash(readFileSync(runner)) },
        design: { schema_version: 'skill-design/1.0', task_id: task.id, draft },
    };
    const path = receiptPath(root, designReceipt.id);
    const replayed = !writeOnce(path, JSON.stringify(designReceipt, null, 2) + '\n');
    return { ...designReceipt, path, replayed };
}
export function reviewSkillDesign(root, designId) {
    const receipt = readReceipt(root, designId);
    const task = readTask(root, receipt.task_id);
    const draft = receipt.design.draft;
    if (draft.mode === 'package') {
        const skillId = requireText(draft.skill_id, 'Skill package ID');
        const packagePath = task.target.entry
            ? dirname(task.target.entry).replaceAll('\\', '/')
            : dirname(resolveSkillEntry(root, skillId)).replaceAll('\\', '/');
        const entry = `${packagePath}/SKILL.md`;
        if ((task.target.skill_id && task.target.skill_id !== skillId) ||
            (task.target.entry && task.target.entry !== entry) ||
            draft.package_path !== packagePath ||
            draft.entry !== entry) {
            throw new InputError('Skill package target does not match its task');
        }
        if (!Array.isArray(draft.changes) || !draft.changes.length)
            throw new InputError('Skill package design has no files');
        const paths = draft.changes.map((value, index) => {
            const change = object(value, `Skill package file ${index}`);
            const path = requireText(change.path, `Skill package file ${index} path`).replaceAll('\\', '/');
            // content 为 null 表示删除包内文件，但入口 SKILL.md 必须保留。
            if (!path.startsWith(`${packagePath}/`) || path.split('/').some(part => !part || part === '.' || part === '..') ||
                (typeof change.content !== 'string' && (change.content !== null || path === entry))) {
                throw new InputError(`Invalid Skill package file: ${path}`);
            }
            return path;
        });
        if (new Set(paths).size !== paths.length || !paths.includes(entry)) {
            throw new InputError('Skill package design must contain one unique SKILL.md entry');
        }
        if (!Array.isArray(draft.sources) || !draft.sources.length || draft.sources.some(source => typeof source !== 'string' || !source.trim())) {
            throw new InputError('Skill package design requires evidence sources');
        }
        receipt.status = 'reviewed';
        receipt.review = { status: 'passed', checks: ['package target matches task', 'package files are scoped and unique', 'entry and Markdown links are replayable'] };
        saveReceipt(root, receipt);
        return receipt;
    }
    const baseline = object(draft.baseline, 'Skill design baseline');
    const entry = resolve(requireText(baseline.path, 'Skill design baseline path'));
    if (!task.target.entry || entry.replaceAll('\\', '/') !== resolve(root, task.target.entry).replaceAll('\\', '/')) {
        throw new InputError('Skill design target does not match its task');
    }
    const priority = draft.priority;
    if (priority !== 'high' && priority !== 'normal' && priority !== 'low') {
        throw new InputError('Invalid Skill design priority');
    }
    const regenerated = draftSkillAddition({
        entry,
        priority,
        instruction: requireText(draft.instruction, 'Skill design instruction'),
        sources: stringList(draft.sources, 'Skill design sources'),
        when: draft.when === undefined ? undefined : requireText(draft.when, 'Skill design trigger'),
        supersedes: draft.supersedes === undefined ? undefined : stringList(draft.supersedes, 'Skill design superseded learnings'),
    });
    if (regenerated.id !== draft.id || regenerated.baseline.sha256 !== baseline.sha256 ||
        JSON.stringify(regenerated.changes) !== JSON.stringify(draft.changes)) {
        throw new InputError('Skill design draft does not reproduce from its target baseline');
    }
    receipt.status = 'reviewed';
    receipt.review = { status: 'passed', checks: ['target matches task', 'draft reproduces from baseline', 'evidence is present'] };
    saveReceipt(root, receipt);
    return receipt;
}
export function replaySkillDesign(root, designId, options) {
    const receipt = readReceipt(root, designId);
    if (receipt.status !== 'reviewed' && receipt.status !== 'replayed') {
        throw new InputError('Review the Skill design before replay');
    }
    const replay = (receipt.design.draft.mode === 'package'
        ? replaySkillPackage(root, receipt.design.draft, options)
        : replaySkillAddition(root, receipt.design.draft, options));
    receipt.status = 'replayed';
    receipt.replay_receipt_id = requireText(replay.id, 'replay receipt ID');
    saveReceipt(root, receipt);
    return { ...receipt, replay };
}
export function applySkillDesign(root, designId, rollback = false) {
    const receipt = readReceipt(root, designId);
    if (!receipt.replay_receipt_id)
        throw new InputError('Replay the Skill design before applying it');
    if (!rollback && receipt.status !== 'replayed' && receipt.status !== 'applied') {
        throw new InputError('Skill design is not ready for application');
    }
    const result = changeSkillVersion(root, receipt.replay_receipt_id, rollback);
    receipt.status = rollback ? 'rolled_back' : 'applied';
    saveReceipt(root, receipt);
    const task = readTask(root, receipt.task_id);
    const resolvedSkillId = typeof receipt.design.draft.skill_id === 'string'
        ? receipt.design.draft.skill_id
        : task.target.skill_id;
    recordCandidateRoute(new Wiki(root), {
        closeoutId: task.source.closeout_id,
        candidateId: task.source.candidate_id,
        route: 'skill-design',
        status: rollback ? 'rolled_back' : 'applied',
        ...(resolvedSkillId ? { skillId: resolvedSkillId } : {}),
        designTaskId: task.id,
        designReceiptId: receipt.id,
    });
    return { ...result, design_id: designId, replay_receipt_id: receipt.replay_receipt_id };
}
