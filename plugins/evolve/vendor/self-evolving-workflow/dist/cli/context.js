import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evolvePath, InputError, stripBom } from '../common.js';
import { KnowledgeReads, validateKnowledgeReads } from '../knowledge-reads.js';
import { isRepositoryId, isWikiCategory } from '../wiki-entry.js';
export function readJsonWithBom(path) {
    return JSON.parse(stripBom(readFileSync(path, 'utf8')));
}
export function readContextFile(path) {
    const value = readJsonWithBom(path);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new InputError('Context file must contain a JSON object');
    }
    const input = value;
    const list = (field) => {
        if (input[field] === undefined)
            return undefined;
        if (!Array.isArray(input[field]) || input[field].some(item => typeof item !== 'string' || !item.trim())) {
            throw new InputError(`Context file ${field} must be a list of non-empty strings`);
        }
        return [...new Set(input[field].map(item => item.trim()))];
    };
    const text = (field) => {
        if (input[field] === undefined)
            return undefined;
        if (typeof input[field] !== 'string' || !input[field].trim())
            throw new InputError(`Context file ${field} must be a non-empty string`);
        return input[field].trim();
    };
    if (input.includePathScoped !== undefined && typeof input.includePathScoped !== 'boolean') {
        throw new InputError('Context file includePathScoped must be boolean');
    }
    return {
        task: text('task'),
        paths: list('paths'),
        categories: list('categories'),
        repository: text('repository'),
        keyword: text('keyword'),
        ...(input.includePathScoped === undefined ? {} : { includePathScoped: input.includePathScoped }),
    };
}
function detectRepositoryId(root) {
    for (const candidate of [evolvePath(root, 'repository.json'), join(resolve(root), '.workflow', 'repository.json')]) {
        if (!existsSync(candidate))
            continue;
        try {
            const parsed = readJsonWithBom(candidate);
            if (isRepositoryId(parsed?.repo_id))
                return parsed.repo_id;
        }
        catch {
            // 忽略无法解析的仓储元数据，保留显式参数控制。
        }
    }
    return undefined;
}
export function cliWikiContext(values, root) {
    const file = typeof values['context-file'] === 'string' ? readContextFile(values['context-file']) : {};
    const paths = Array.isArray(values.path) ? values.path : file.paths;
    const rawCategories = Array.isArray(values.category) ? values.category : file.categories;
    if (rawCategories && !rawCategories.every(isWikiCategory))
        throw new InputError('Unknown knowledge category');
    const explicitRepository = typeof values.repository === 'string' ? values.repository : file.repository;
    const repository = explicitRepository ?? detectRepositoryId(root);
    if (repository && !isRepositoryId(repository))
        throw new InputError('Expected a persisted repository UUID');
    return {
        task: typeof values.task === 'string' ? values.task : file.task,
        paths,
        categories: rawCategories,
        repository,
        repositoryExplicit: explicitRepository !== undefined,
        keyword: typeof values.keyword === 'string' ? values.keyword : file.keyword,
        includePathScoped: typeof values['include-path-scoped'] === 'boolean'
            ? values['include-path-scoped'] : file.includePathScoped,
    };
}
function decodeWorkspaceCandidate(value) {
    if (typeof value !== 'string' || !value.trim())
        return undefined;
    if (value.startsWith('file:')) {
        try {
            return fileURLToPath(value);
        }
        catch {
            return undefined;
        }
    }
    return value;
}
export function resolveHookRoot(rawRoot, input) {
    if (rawRoot !== 'auto')
        return resolve(rawRoot);
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return undefined;
    const event = input;
    const candidate = decodeWorkspaceCandidate(event.cwd)
        ?? (Array.isArray(event.workspacePaths) ? decodeWorkspaceCandidate(event.workspacePaths[0]) : undefined);
    return candidate && existsSync(candidate) ? resolve(candidate) : undefined;
}
export function commandFlags(flags) {
    return Object.entries(flags).flatMap(([key, value]) => {
        if (value === undefined || value === false)
            return [];
        if (value === true)
            return [`--${key}`];
        if (String(value).startsWith('-'))
            return [`--${key}=${value}`];
        return [`--${key}`, String(value)];
    });
}
export function hasOtherPage(pagination) {
    return pagination.previousPage !== null || pagination.nextPage !== null;
}
export function numberOption(value, label) {
    if (value === undefined)
        return undefined;
    const text = typeof value === 'string' ? value : String(value);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
        throw new InputError(label + ' must be a non-negative integer');
    }
    return Number(text);
}
export function floatOption(value, label) {
    if (value === undefined)
        return undefined;
    const trimmed = String(value).trim();
    const parsed = trimmed ? Number(trimmed) : Number.NaN;
    if (!Number.isFinite(parsed))
        throw new InputError(label + ' must be a finite number');
    return parsed;
}
export function revisionOption(value) {
    if (value === undefined)
        return undefined;
    const result = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(result))
        throw new InputError('Invalid revision: ' + value);
    return result;
}
export function selectOption(value, choices, label) {
    if (choices.some(item => item === value))
        return value;
    throw new InputError(label + ' must be one of: ' + choices.join(', '));
}
export function initTraceTracker(traceFile, traceFlag) {
    const initialTrace = traceFile && existsSync(traceFile)
        ? validateKnowledgeReads(readJsonWithBom(traceFile)) : undefined;
    const knowledgeReads = traceFlag || traceFile ? new KnowledgeReads(initialTrace) : undefined;
    const persistTrace = () => {
        if (!knowledgeReads || !traceFile)
            return;
        mkdirSync(dirname(resolve(traceFile)), { recursive: true });
        writeFileSync(traceFile, JSON.stringify(knowledgeReads.toJSON(), null, 2) + '\n');
    };
    const withTrace = (result) => {
        if (!knowledgeReads)
            return result;
        persistTrace();
        return result && typeof result === 'object' && !Array.isArray(result)
            ? { ...result, knowledge_reads: knowledgeReads.toJSON() } : { result, knowledge_reads: knowledgeReads.toJSON() };
    };
    return { initialTrace, knowledgeReads, persistTrace, withTrace };
}
