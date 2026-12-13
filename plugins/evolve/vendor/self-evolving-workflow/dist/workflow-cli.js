#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { InputError } from './common.js';
import { knowledgeHelp, knowledgeOptions, readCliPackageVersion } from './cli/options.js';
const string = { type: 'string' };
const strings = { type: 'string', multiple: true };
const bool = { type: 'boolean' };
const options = {
    root: string, db: string, id: string, session: string, run: string, actor: string, participant: string,
    'request-id': string, reason: string, evidence: strings, json: bool, help: { ...bool, short: 'h' }, advance: bool, next: bool,
    'expected-orchestration-revision': string, 'expected-run-revision': string,
    'definition-of-done': string, chain: strings, 'step-id': string, command: string, arg: strings, 'after-step': string,
    'decision-ref': string, 'goal-ref': string, stage: string, gate: strings, from: string, verdict: string, summary: string,
    'boundary-contract': string, goals: string, auto: bool, 'goal-mode': bool, status: string, query: string,
    'retry-max': string, 'decision-only': bool, 'target-step': string, confidence: string,
    to: string, tool: string, role: string, mode: string, model: string, cd: string, 'prompt-file': string, path: string,
    worktree: string, isolate: bool, 'keep-worktree': bool, 'remove-worktree': bool, 'agent-session': string,
    stream: bool, timeout: string, force: bool, 'delete-branch': bool, branch: string, 'base-ref': string,
    project: string, global: bool, apply: bool,
    scope: string, host: string, skill: strings, yes: bool, upgrade: bool, prune: bool, plugin: bool,
    'agent-fallback': string, 'all-worktrees': bool, 'if-configured': bool, 'install-hook': bool, quiet: bool,
    all: bool, 'working-tree': bool, port: string, open: bool, format: string,
};
const usage = [
    'evolve session create <objective> --id <id> [--chain <commands>] [--actor <id>]',
    'evolve session get|update|complete --session <id>',
    'evolve session list|resume-view',
    'evolve session ui [--port <n>] [--host 127.0.0.1] [--open]',
    'evolve session step add|update|delete --session <id> --step-id <id>',
    'evolve run create|get|check|read|update|cancel --session <id>',
    'evolve run complete <run> --summary <text> [--verdict done|done_with_concerns] [--gate <gate>] [--next] --session <id>',
    'evolve run skill-read <run> [<path> --from <from>] --session <id>',
    'evolve run artifact-read <run> <alias> --session <id> [--scope <Wiki scope JSON>]',
    'evolve run decide <decision-id> --verdict proceed|fix|escalate --summary <text> [--confidence <0-100>] [--target-step <step-id>] [--evidence <ref>] --session <id> [--actor <id>]',
    'evolve run task controller|add|update|delete|list --session <id> --run <id>',
    'evolve update [<package>...] [--plugin] [--scope project|user] [--host evolve|codex|claude|agy|all] [--force]',
    'evolve skill install|upgrade|update|sync [<package>...] [--plugin] [--scope project|user] [--host evolve|codex|claude|agy|all] [--path <dir>] [--yes]',
    'evolve skill status [--plugin] [--scope project|user] [--host evolve|codex|claude|agy|all]',
    'evolve skill link [apply|status|remove|hook] [--host codex|claude|agy|all] [--mode entries|dir] [--agent-fallback skip|hardlink] [--all-worktrees] [--install-hook]',
    'evolve skill validate|workflows [show <id>] [--working-tree]',
    'evolve history collect|list|search|show [options]',
    'evolve agent exec <prompt> --to codex|agy|claude --mode analysis|write [--worktree <name> | --isolate] [--agent-session <id>] [--stream]',
    'evolve agent providers|list|get|create|send|delete|worktree [options]',
].join('\n');
const knowledgeCommands = new Set(['code', 'kb', 'search', 'history']);
const skillEvolutionActions = new Set(['review', 'draft', 'replay', 'apply', 'rollback', 'retire', 'learnings', 'design']);
async function needsWasmCodeGraph(group, action, values) {
    if (values.help)
        return false;
    if (group === 'code')
        return action === 'build' || action === 'sync';
    const isSearch = group === 'search';
    const isSessionOpen = group === 'session' && (action === 'open' || action === 'create');
    if (!isSearch && !isSessionOpen)
        return false;
    if (process.env.EVOLVE_SKIP_CODEGRAPH_REFRESH === '1')
        return false;
    const root = resolve(typeof values.root === 'string' ? values.root : '.');
    if (isSessionOpen && !existsSync(join(root, '.git')))
        return false;
    if (isSearch) {
        const scope = typeof values.scope === 'string' ? values.scope : (values.global ? 'global' : 'local');
        if (scope === 'global')
            return false;
        const from = typeof values.from === 'string' ? values.from.split(',').map(item => item.trim()) : ['all'];
        if (!from.some(item => item === 'code' || item === 'all'))
            return false;
    }
    const { CodeGraph } = await import('./code.js');
    const ready = () => {
        try {
            return CodeGraph.hasReadyIndex(root);
        }
        catch {
            return true;
        }
    };
    const skipsAutoBuild = () => {
        try {
            return CodeGraph.hasActiveLock(root) || CodeGraph.shouldDeferInitialAutoBuild(root);
        }
        catch {
            return false;
        }
    };
    // 已有活跃锁占用或达到自动构建阈值时跳过 --liftoff-only 子进程重启。
    return !ready() && !skipsAutoBuild();
}
function relaunchWithLiftoffIfNeeded(argv) {
    if (process.execArgv.includes('--liftoff-only'))
        return;
    if (process.env.EVOLVE_WASM_RELAUNCHED || process.env.CODEGRAPH_NO_RELAUNCH || process.env.EVOLVE_NO_RELAUNCH)
        return;
    if (Number(process.versions.node.split('.')[0] ?? 0) < 22)
        return;
    const entry = process.argv[1];
    if (!entry || !existsSync(entry))
        return;
    const preserved = process.execArgv.filter(arg => arg !== '--liftoff-only');
    const result = spawnSync(process.execPath, ['--liftoff-only', ...preserved, entry, ...argv], {
        stdio: 'inherit',
        env: { ...process.env, EVOLVE_WASM_RELAUNCHED: '1' },
        windowsHide: true,
    });
    if (result.error) {
        console.warn(`Liftoff relaunch skipped (${result.error.message}); continuing in current runtime.`);
        return;
    }
    process.exit(result.status ?? (result.signal ? 1 : 0));
}
async function runWorkflowCli(argv) {
    const { positionals, values } = parseArgs({ options, args: argv, allowPositionals: true });
    let [group, action, ...args] = positionals;
    if (group && !['session', 'run', 'agent', 'skill', 'update'].includes(group)) {
        throw new InputError('Unknown command: ' + group);
    }
    if (group === 'agent' && values.help) {
        const { agentHelp } = await import('./cli/agent-ops.js');
        process.stdout.write(agentHelp + '\n');
        return;
    }
    if (group === 'skill' && (action === 'link' || action === 'unlink') && (values.help || args[0] === 'help')) {
        const { linkHelp } = await import('./install/links.js');
        process.stdout.write(linkHelp + '\n');
        return;
    }
    if (!group || values.help) {
        process.stdout.write(usage + '\n\n' + knowledgeHelp('evolve'));
        return;
    }
    if (group === 'session') {
        action = { create: 'open', get: 'status', update: 'amend' }[action] ?? action;
        if (action === 'step') {
            action = 'chain';
            args[0] = { add: 'insert', update: 'replace', delete: 'skip' }[args[0]] ?? args[0];
        }
    }
    if (group === 'run') {
        action = { get: 'brief', update: 'transition' }[action] ?? action;
        if (action === 'read') {
            const { selectOption } = await import('./cli/context.js');
            const kind = selectOption(args.shift(), ['skill', 'artifact'], 'read kind');
            action = kind === 'skill' ? 'skill-read' : 'artifact-read';
        }
    }
    if (group === 'agent')
        action = { create: 'start', get: 'status', delete: 'close' }[action] ?? action;
    const root = resolve(values.root ?? '.');
    const print = (value) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
    const typedValues = values;
    if (group === 'update') {
        const { handleUpdateCommand } = await import('./cli/skill-ops.js');
        return handleUpdateCommand(root, action, args, typedValues, print);
    }
    if (group === 'skill') {
        const { handleSkillOpsCommand } = await import('./cli/skill-ops.js');
        return handleSkillOpsCommand(root, action, args, typedValues, print);
    }
    if (group === 'agent') {
        const { runAgentSubcommand } = await import('./cli/agent-ops.js');
        return runAgentSubcommand(root, action, args, typedValues, print);
    }
    if (group === 'session' || group === 'run') {
        const { handleSessionOrRunCommand } = await import('./cli/session-run.js');
        if (await handleSessionOrRunCommand(root, group, action, args, typedValues, print))
            return;
    }
    throw new InputError('Unknown workflow command: ' + [group, action].filter(Boolean).join(' '));
}
async function main(argv) {
    if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-V')) {
        process.stdout.write(readCliPackageVersion() + '\n');
        return;
    }
    // 路由保留选项及参数顺序，具体命令仍使用各自的严格参数定义。
    const { positionals: [group, action], values } = parseArgs({
        args: argv, options: { ...knowledgeOptions, ...options }, allowPositionals: true, strict: false, tokens: true,
    });
    if (await needsWasmCodeGraph(group, action, values)) {
        relaunchWithLiftoffIfNeeded(argv);
    }
    if (knowledgeCommands.has(group) || (group === 'session' && action === 'review') || (group === 'skill' && skillEvolutionActions.has(action))) {
        const { runKnowledgeCli } = await import('./knowledge-cli.js');
        return runKnowledgeCli(argv, 'evolve');
    }
    return runWorkflowCli(argv);
}
main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
