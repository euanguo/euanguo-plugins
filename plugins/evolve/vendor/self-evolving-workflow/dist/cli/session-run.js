import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { InputError, requireText } from '../common.js';
import { revisionOption, selectOption } from './context.js';
export async function handleSessionOrRunCommand(root, group, action, args, values, print) {
    if (group === 'session' && action === 'ui') {
        const { homedir } = await import('node:os');
        const { join } = await import('node:path');
        const { EVOLVE_DIR } = await import('../common.js');
        const { launchPanelCli } = await import('../panel/cli-launch.js');
        await launchPanelCli(root, join(homedir(), EVOLVE_DIR), values, value => print(value));
        return true;
    }
    const { WorkflowStore, workflowId } = await import('../workflow-runtime.js');
    const store = new WorkflowStore(root);
    const id = () => workflowId(values.session ?? values.id, 'Session ID');
    const runId = () => workflowId(values.run ?? args[0], 'Run ID');
    const mutation = () => {
        if (values.actor !== undefined && values.participant !== undefined && values.actor !== values.participant) {
            throw new InputError('Participant must match the actor');
        }
        const actor = workflowId(values.actor ?? values.participant ?? process.env.EVOLVE_ACTOR ?? 'agent', 'actor');
        return {
            actor,
            requestId: values['request-id'],
            revision: revisionOption(values['expected-orchestration-revision']),
            runRevision: revisionOption(values['expected-run-revision']),
            evidence: values.evidence,
            reason: values.reason,
        };
    };
    const parseJsonOption = (raw, label) => {
        if (raw === undefined)
            return undefined;
        try {
            return JSON.parse(String(raw));
        }
        catch {
            throw new InputError('Invalid JSON for ' + label);
        }
    };
    const makeStep = (command, step) => ({
        id: step,
        command,
        args: values.arg ?? [],
        ...(values['decision-only'] ? { kind: 'decision' } : {}),
        ...(values['retry-max'] === undefined ? {} : { retry_max: revisionOption(values['retry-max']) }),
        decision_ref: values['decision-ref'],
        goal_ref: values['goal-ref'],
        stage: values.stage,
    });
    try {
        if (group === 'session') {
            if (action === 'list' || action === 'resume-view') {
                const status = values.status === undefined
                    ? undefined
                    : selectOption(values.status, ['open', 'completed'], 'Session status');
                print(store.list({ status, query: values.query }));
                return true;
            }
            if (action === 'status') {
                print(store.status(id()));
                return true;
            }
            if (action === 'amend') {
                print(store.amend(id(), requireText(args[0], 'amended objective'), values['definition-of-done'], mutation()));
                return true;
            }
            if (action === 'open') {
                const chain = [...(values.chain ?? []), ...args.slice(1)]
                    .flatMap(value => value.split(/[\s,]+/)).filter(Boolean);
                const steps = chain.map((command, index) => ({ id: command + '-' + (index + 1), command, args: [] }));
                const boundaryContract = parseJsonOption(values['boundary-contract'], '--boundary-contract');
                const goals = parseJsonOption(values.goals, '--goals');
                const policy = values.auto || values['goal-mode']
                    ? { auto_mode: Boolean(values.auto), goal_mode: Boolean(values['goal-mode']) }
                    : undefined;
                const session = store.open(id(), requireText(args[0], 'objective'), values['definition-of-done'] ?? '', steps, mutation(), { boundaryContract, goals, policy });
                if (process.env.EVOLVE_SKIP_CODEGRAPH_REFRESH !== '1' && existsSync(join(root, '.git'))) {
                    try {
                        const { CodeGraph } = await import('../code.js');
                        await new CodeGraph(root).refresh();
                    }
                    catch (error) {
                        console.warn('Code graph refresh failed: ' + (error instanceof Error ? error.message : String(error)));
                    }
                }
                print(session);
                return true;
            }
            if (action === 'chain') {
                const change = selectOption(args[0], ['insert', 'replace', 'skip'], 'chain action');
                const cmd = change === 'skip' || values['decision-only'] ? '' : requireText(values.command, 'command');
                print(store.chain(id(), change, makeStep(cmd, workflowId(values['step-id'], 'step ID')), values['after-step'], mutation()));
                return true;
            }
            if (action === 'complete') {
                const completed = store.completeSession(id(), mutation(), values.project);
                // Completion and the immutable outbox commit before any model work.
                // Failure to dispatch cannot roll back a completed task.
                try {
                    const { memoryModelSettings } = await import('../memory-config.js');
                    const { startMemoryHookWorker } = await import('../memory-hook-jobs.js');
                    const settings = memoryModelSettings(root);
                    if (settings.baseUrl && settings.model)
                        await startMemoryHookWorker(root, true);
                }
                catch (error) {
                    console.warn('Knowledge closeout queued; worker dispatch failed: ' + (error instanceof Error ? error.message : String(error)));
                }
                print(completed);
                return true;
            }
            return false;
        }
        const gates = values.gate ?? [];
        if (action === 'next' || action === 'create') {
            print(store.next(id(), mutation(), gates, values['step-id']));
            return true;
        }
        if (action === 'brief') {
            print(store.brief(id(), runId()));
            return true;
        }
        if (action === 'check') {
            print(store.check(id(), runId(), gates));
            return true;
        }
        const target = values.run === undefined ? args[1] : args[0];
        if (action === 'skill-read') {
            print(store.readSkill(id(), runId(), values.from, target));
            return true;
        }
        if (action === 'artifact-read') {
            const { wikiLookupScope } = await import('../workflow-knowledge.js');
            print(store.readArtifact(id(), runId(), requireText(target, 'artifact ID or alias'), wikiLookupScope(values.scope === undefined ? undefined : JSON.parse(String(values.scope)))));
            return true;
        }
        if (action === 'complete') {
            const completed = store.completeRun(id(), runId(), requireText(values.summary, 'Run summary'), selectOption(values.verdict ?? 'done', ['done', 'done_with_concerns'], 'verdict'), gates, mutation());
            if (values.next && completed.continuation.action === 'next') {
                const nextRun = store.next(id(), { actor: completed.receipt.actor }, gates);
                print({ ...completed, next_run: nextRun });
                return true;
            }
            print(completed);
            return true;
        }
        if (action === 'transition' || action === 'cancel') {
            print(store.transition(id(), runId(), action === 'cancel' ? 'cancelled' : selectOption(args[1], ['running', 'blocked', 'failed'], 'Run status'), requireText(values.reason ?? values.summary, 'transition reason'), mutation()));
            return true;
        }
        if (action === 'decide') {
            print(store.decide(id(), workflowId(args[0], 'decision ID'), selectOption(values.verdict, ['proceed', 'fix', 'escalate'], 'decision'), requireText(values.summary, 'decision summary'), mutation(), {
                targetStepId: values['target-step'] === undefined ? undefined : workflowId(values['target-step'], 'target step ID'),
                confidence: values.confidence === undefined ? undefined : Number(values.confidence),
            }));
            return true;
        }
        if (action === 'task') {
            const taskAction = requireText(args.shift(), 'task action');
            const operationName = { add: 'assign', update: 'report', delete: 'cancel' }[taskAction] ?? taskAction;
            if (operationName === 'list') {
                print(store.teamList(id(), runId()));
                return true;
            }
            if (operationName === 'controller') {
                print(store.swarmController(id(), runId()));
                return true;
            }
            const operation = selectOption(operationName, ['assign', 'report', 'cancel'], 'task operation');
            print(store.team(id(), workflowId(values.run, 'Run ID'), operation, {
                id: workflowId(values.id ?? args[0], 'assignment ID'),
                role: operation === 'assign' ? workflowId(values.role, 'worker role') : '',
                path: operation === 'assign' ? requireText(values.path, 'artifact path') : '',
                ...(operation === 'report' ? { result: { summary: requireText(values.summary, 'assignment summary'), sha256: '' } } : {}),
            }, mutation()));
            return true;
        }
        return false;
    }
    finally {
        store.close();
    }
}
