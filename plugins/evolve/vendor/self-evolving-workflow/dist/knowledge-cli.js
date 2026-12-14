import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cliWikiContext, commandFlags, initTraceTracker, numberOption, resolveHookRoot, } from './cli/context.js';
import { handleHistoryCommand } from './cli/history-ops.js';
import { handleKbCommand } from './cli/kb-ops.js';
import { handleCodeCommand, handleUnifiedSearchCommand } from './cli/search-code.js';
import { handleSkillEvolveOrReviewCommand } from './cli/skill-evolve-ops.js';
import { kbHelp, knowledgeHelp, knowledgeOptions, searchHelp } from './cli/options.js';
import { evolveDir, InputError } from './common.js';
import { KnowledgeStore } from './kb.js';
import { readMemoryHookInput } from './memory-hook-jobs.js';
import { defaultMemoryDbPath, MemoryStore } from './memory.js';
import { createModelClient } from './upstream/llm.js';
import { Wiki } from './wiki.js';
export { knowledgeHelp, knowledgeOptions };
export async function runKnowledgeCli(argv, invocation = 'evolve') {
    const { values, positionals } = parseArgs({ args: argv, options: knowledgeOptions, allowPositionals: true });
    const [command, action, ...args] = positionals;
    if (command && !['kb', 'search', 'code', 'history', 'session', 'skill'].includes(command)) {
        throw new InputError('Unknown command: ' + command);
    }
    if (values.help || !command) {
        if (command === 'kb') {
            process.stdout.write(kbHelp(invocation, Boolean(values.all || values.verbose)));
        }
        else if (command === 'search') {
            process.stdout.write(searchHelp(invocation));
        }
        else {
            process.stdout.write(knowledgeHelp(invocation));
        }
        return;
    }
    const format = (values.format ?? 'json');
    if (format !== 'json' && format !== 'compact')
        throw new InputError('format must be json or compact');
    if (values.json && values.format === 'compact')
        throw new InputError('Use either --json or --format compact, not both');
    const verbose = Boolean(values.verbose);
    const print = (result, pretty = verbose) => {
        process.stdout.write(JSON.stringify(result, null, pretty ? 2 : 0) + '\n');
    };
    const isHookCommand = command === 'kb' && ['codex-hook', 'host-hook', 'session-start-hook'].includes(action ?? '');
    const hookInput = isHookCommand ? await readMemoryHookInput() : undefined;
    const rawRoot = values['root-b64'] !== undefined
        ? Buffer.from(values['root-b64'], 'base64url').toString('utf8') : values.root ?? '.';
    const root = isHookCommand ? resolveHookRoot(rawRoot, hookInput) : resolve(rawRoot);
    if (!root)
        return print(action === 'host-hook' && values.host === 'agy' ? { decision: 'stop' } : {});
    const globalRoot = evolveDir(homedir());
    const explicitIsolation = values.db !== undefined || values['wiki-root'] !== undefined;
    const scope = (values.scope ?? (values.global ? 'global' : (values['no-global'] || explicitIsolation) ? 'project' : 'local'));
    if (scope !== 'project' && scope !== 'global' && scope !== 'local')
        throw new InputError('scope must be project, global or local');
    if (values.global && values.scope && values.scope !== 'global')
        throw new InputError('--global requires --scope global');
    if (values['no-global'] && (values.global || values.scope === 'global'))
        throw new InputError('--no-global cannot be combined with --global or --scope global');
    const writeScope = scope === 'global' ? 'global' : 'project';
    const writeRoot = writeScope === 'global' ? globalRoot : root;
    const wiki = new Wiki(values['wiki-root'] ?? writeRoot);
    const modelClient = () => createModelClient(root);
    const contextValues = cliWikiContext(values, root);
    const limit = numberOption(values.limit, 'limit');
    const page = numberOption(values.page, 'page');
    const hop = numberOption(values.hop, 'hop');
    const kind = values.kind;
    if (kind !== undefined && kind !== 'episodic' && kind !== 'reference' && kind !== 'constraint') {
        throw new InputError('kind must be episodic, reference or constraint');
    }
    const status = values.status;
    const filteringRecords = command === 'search' || (command === 'kb' && ['get', 'list', 'search'].includes(action ?? ''));
    if (filteringRecords && status !== undefined && !['active', 'deprecated', 'needs_review', 'all'].includes(status)) {
        throw new InputError('Invalid knowledge status');
    }
    const tier = values.tier;
    if (tier !== undefined && !['hot', 'warm', 'fuzzy', 'deep', 'top', 'all'].includes(tier)) {
        throw new InputError('tier must be hot, warm, fuzzy, deep, top or all');
    }
    const recordKind = values['record-kind'];
    if (recordKind !== undefined && !['atomic', 'fuzzy', 'all'].includes(recordKind)) {
        throw new InputError('record-kind must be atomic, fuzzy or all');
    }
    const tagList = values.tag;
    if (values.reads && values['trace-file'] && values.reads !== values['trace-file']) {
        throw new InputError('Use either --reads or --trace-file, not both');
    }
    const traceFile = values.reads ?? values['trace-file'];
    const { initialTrace, knowledgeReads, persistTrace, withTrace } = initTraceTracker(traceFile, values.trace);
    const stores = [];
    const openMemory = (layerRoot, readOnly, projectLayer) => {
        const db = projectLayer && values.db !== undefined ? values.db : defaultMemoryDbPath(layerRoot);
        const memory = new MemoryStore(db, { namespace: values.namespace, readOnly });
        stores.push(memory);
        return memory;
    };
    const openKnowledge = (writable = false) => {
        const layers = [];
        const addLayer = (layerScope, layerRoot) => {
            const layerWiki = new Wiki(layerScope === writeScope ? values['wiki-root'] ?? layerRoot : layerRoot);
            layers.push({
                scope: layerScope,
                root: layerRoot,
                wiki: writable || layerWiki.hasWiki() || layerWiki.readableIndexPath() ? layerWiki : undefined,
                memory: openMemory(layerRoot, !writable || layerScope !== writeScope, layerScope === 'project'),
            });
        };
        if (scope !== 'global')
            addLayer('project', root);
        if (scope !== 'project' && (resolve(root) !== resolve(globalRoot) || scope === 'global'))
            addLayer('global', globalRoot);
        return new KnowledgeStore(layers);
    };
    const filters = {
        scope, kind, status: filteringRecords ? status : undefined,
        task: contextValues.task, paths: contextValues.paths, categories: contextValues.categories,
        repository: contextValues.repository, keyword: contextValues.keyword,
        includePathScoped: contextValues.includePathScoped, includeHistory: values.history, resolved: values.resolved,
        type: values.type, scene: values.scene, session: values['memory-session'] ?? values.session,
        tier, recordKind, topic: values.topic, tag: tagList?.[0],
        withinFuzzyId: values.within, expandFuzzy: Boolean(values['expand-fuzzy']),
        includeMembers: Boolean(values.members),
        occurredAfter: typeof values['occurred-after'] === 'string' ? values['occurred-after'] : undefined,
        occurredBefore: typeof values['occurred-before'] === 'string' ? values['occurred-before'] : undefined,
        limit, page, hop, knowledgeReads, fromSearchId: values['from-search'],
        telemetrySession: values.session,
    };
    const prefix = () => [invocation, 'kb', ...commandFlags({
            root, scope, db: values.db, namespace: values.namespace,
        })];
    const env = {
        invocation, command, action, args, values: values,
        root, globalRoot, scope, writeScope, writeRoot, format, verbose,
        limit, page, hop, kind, status, contextValues, filters, wiki, modelClient,
        traceFile, initialTrace, knowledgeReads, hookInput,
        print, persistTrace, withTrace, openMemory, openKnowledge, prefix,
    };
    try {
        if (command === 'search') {
            await handleUnifiedSearchCommand(env);
            return;
        }
        if (command === 'code') {
            await handleCodeCommand(env);
            return;
        }
        if (command === 'history') {
            await handleHistoryCommand(env);
            return;
        }
        if (command === 'kb' && await handleKbCommand(env))
            return;
        if (await handleSkillEvolveOrReviewCommand(env))
            return;
        throw new InputError(`Unknown command. Run ${invocation} --help`);
    }
    finally {
        for (const memory of stores)
            memory.close();
    }
}
