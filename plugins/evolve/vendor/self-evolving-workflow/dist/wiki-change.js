import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { evolveDir, InputError, LEGACY_AGENT_MEMORY_DIR, NotFoundError, RM_RETRY_OPTIONS, openDb, renameWithRetry, requireText, resolveEvolveStorage, stripBom, transaction, } from './common.js';
import { normalizeLineageRef, recordLineageEdge, resolveConflictsForTargets, upsertConflict } from './knowledge-telemetry.js';
import { findHeuristicConflicts } from './knowledge-conflict.js';
import { parseFrontmatter } from './upstream/frontmatter.js';
import { unionSources } from './upstream/merge.js';
import { readWikiEntryMetadata } from './wiki-entry.js';
import { readWikiPages } from './wiki-pages.js';
function hash(content) {
    return createHash('sha256').update(content).digest('hex');
}
function object(value, name) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new InputError(`Invalid ${name}`);
    return value;
}
function entryPath(wiki, id) {
    if (!/^entries\/[a-z0-9][a-z0-9_-]*$/.test(id) || /^entries\/(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id)) {
        throw new InputError('Expected an exact portable Wiki entry ID such as entries/preflight');
    }
    const folder = join(wiki.root, 'wiki', 'entries');
    for (const directory of [join(wiki.root, 'wiki'), folder]) {
        const info = lstatSync(directory, { throwIfNoEntry: false });
        if (info && !info.isDirectory())
            throw new InputError(`Invalid Wiki directory: ${directory}`);
    }
    return join(wiki.root, 'wiki', id + '.md');
}
function readEntry(path) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info)
        return null;
    if (!info.isFile())
        throw new InputError(`Invalid Wiki entry file: ${path}`);
    return readFileSync(path, 'utf8');
}
function exactChangeId(id) {
    if (!/^[a-f0-9]{64}$/.test(id))
        throw new InputError('Expected an exact Wiki change ID');
    return id;
}
export function closeoutDbPath(root) {
    return resolveEvolveStorage(root, ['closeout.db'], join(resolve(root), LEGACY_AGENT_MEMORY_DIR, 'closeout.db'));
}
function openChanges(wiki) {
    const path = closeoutDbPath(wiki.root);
    mkdirSync(dirname(path), { recursive: true });
    const db = openDb(path);
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS wiki_changes (
      id TEXT PRIMARY KEY, entry TEXT NOT NULL, payload TEXT NOT NULL,
      state TEXT NOT NULL, created_at TEXT NOT NULL, applied_at TEXT
    )`);
        return db;
    }
    catch (error) {
        db.close();
        throw error;
    }
}
function preview(id, change, state, appliedAt, warnings) {
    return {
        id, entry: change.entry, operation: change.operation, state, sources: change.sources,
        baseline_sha256: change.before === null ? null : hash(change.before),
        result_sha256: hash(change.after), before: change.before, after: change.after,
        ...(change.candidate ? { candidate: change.candidate } : {}),
        ...(change.review ? { review: change.review } : {}),
        ...(typeof appliedAt === 'string' ? { applied_at: appliedAt } : {}),
        ...(warnings?.length ? { warnings } : {}),
    };
}
function unionLineageField(existing, incoming, field, path) {
    if (!Array.isArray(incoming) || incoming.some(item => typeof item !== 'string' || !item.trim())) {
        throw new InputError(`Wiki entry ${path} requires a list of strings in ${field}`);
    }
    const base = Array.isArray(existing)
        ? existing.filter((item) => typeof item === 'string' && Boolean(item.trim())).map(item => item.trim())
        : [];
    return [...new Set([...base, ...incoming.map(item => item.trim())])];
}
function collectPromotionWarnings(operation, sources, metadata) {
    if (operation === 'retire')
        return [];
    const coveredMemoryIds = new Set();
    for (const list of [metadata?.promotedFrom, metadata?.mergedFrom, metadata?.supersedes]) {
        for (const raw of list ?? []) {
            const ref = normalizeLineageRef(raw);
            if (ref.kind === 'memory')
                coveredMemoryIds.add(ref.id);
        }
    }
    const missingMemoryRefs = [];
    const seen = new Set();
    for (const source of sources) {
        const match = /^(?:memory|episodic):(.+)$/.exec(source.trim());
        if (!match)
            continue;
        const memId = match[1].trim().replace(/@\d+$/, '');
        if (!memId || coveredMemoryIds.has(memId) || seen.has(memId))
            continue;
        seen.add(memId);
        missingMemoryRefs.push(`memory:${memId}`);
    }
    if (!missingMemoryRefs.length)
        return [];
    return [
        `Evidence references ${missingMemoryRefs.join(', ')} without promoted_from; if this change absorbs or promotes episodic memory (including updating/merging into an existing Wiki entry), include promoted_from: ${JSON.stringify(missingMemoryRefs)} so promotes_to lineage is recorded and analytics clears promotion_candidates.`,
    ];
}
function readChange(id, row) {
    const payload = requireText(row.payload, 'Wiki change payload');
    if (hash(payload) !== id)
        throw new InputError(`Wiki change payload did not match its ID: ${id}`);
    const change = object(JSON.parse(payload), 'Wiki change');
    if (change.entry !== row.entry || !['create', 'update', 'promote', 'retire'].includes(change.operation) ||
        (change.before !== null && typeof change.before !== 'string') || typeof change.after !== 'string' ||
        !Array.isArray(change.sources) || !change.sources.length ||
        change.sources.some(source => typeof source !== 'string')) {
        throw new InputError(`Invalid stored Wiki change: ${id}`);
    }
    const state = row.state;
    if (state !== 'pending' && state !== 'applying' && state !== 'applied') {
        throw new InputError(`Invalid Wiki change state: ${id}`);
    }
    return { change, state, appliedAt: row.applied_at };
}
function parseDraft(value) {
    const draft = object(value, 'Wiki change request');
    const unknown = Object.keys(draft).filter(key => ![
        'operation', 'entry', 'title', 'mode', 'scope', 'categories', 'repositories',
        'keywords', 'confidence', 'conflicts_with', 'supersedes', 'superseded_by',
        'promoted_from', 'merged_from', 'body', 'review',
    ].includes(key));
    if (unknown.length)
        throw new InputError(`Unknown Wiki change field: ${unknown[0]}`);
    const { operation, mode } = draft;
    if (operation !== 'create' && operation !== 'update' && operation !== 'promote' && operation !== 'retire') {
        throw new InputError('Expected Wiki operation create, update, promote, or retire');
    }
    if (mode !== undefined && mode !== 'constraint' && mode !== 'reference')
        throw new InputError('Invalid Wiki entry mode');
    if (mode !== undefined && operation !== 'create')
        throw new InputError('Use promote to change a reference into a constraint');
    if (operation === 'retire' && ['title', 'scope', 'body', 'categories', 'repositories', 'keywords', 'confidence', 'conflicts_with', 'supersedes', 'promoted_from', 'merged_from'].some(key => draft[key] !== undefined)) {
        throw new InputError('A retirement changes status and evidence only');
    }
    if (draft.scope !== undefined && !Array.isArray(draft.scope))
        throw new InputError('Wiki scope must be a list');
    if (draft.scope?.some(item => typeof item === 'string' && item.trim().startsWith('skill:'))) {
        throw new InputError('Use project, task:<kind>, or path:<glob> for Wiki scope');
    }
    return {
        operation, mode, entry: requireText(draft.entry, 'Wiki entry ID'),
        ...(draft.title !== undefined ? { title: requireText(draft.title, 'Wiki entry title') } : {}),
        ...(draft.body !== undefined ? { body: requireText(draft.body, 'Wiki entry body') } : {}),
        ...(draft.scope !== undefined ? { scope: draft.scope } : {}),
        ...(draft.categories !== undefined ? { categories: draft.categories } : {}),
        ...(draft.repositories !== undefined ? { repositories: draft.repositories } : {}),
        ...(draft.keywords !== undefined ? { keywords: draft.keywords } : {}),
        ...(draft.confidence !== undefined ? { confidence: draft.confidence } : {}),
        ...(draft.conflicts_with !== undefined ? { conflicts_with: draft.conflicts_with } : {}),
        ...(draft.supersedes !== undefined ? { supersedes: draft.supersedes } : {}),
        ...(draft.superseded_by !== undefined ? { superseded_by: requireText(draft.superseded_by, 'superseded_by') } : {}),
        ...(draft.promoted_from !== undefined ? { promoted_from: draft.promoted_from } : {}),
        ...(draft.merged_from !== undefined ? { merged_from: draft.merged_from } : {}),
    };
}
/**
 * 统一对受治理 Wiki 提案（create / update / promote）执行启发式冲突检测并记录到 wiki.root 对应的遥测账本。
 * 自动排除自身、supersedes 与 merged_from 目标，并跳过已 applied 幂等重放与 retire 提案。
 */
export function detectAndRecordWikiProposalConflicts(wiki, proposed, options) {
    if (proposed.state !== 'pending' || proposed.operation === 'retire')
        return [];
    const wikiDir = join(wiki.root, 'wiki');
    if (!existsSync(wikiDir))
        return [];
    const parsed = parseFrontmatter(proposed.after);
    const rel = `wiki/${proposed.entry}.md`;
    let meta;
    try {
        meta = readWikiEntryMetadata(rel, { ...parsed.frontmatter, type: parsed.frontmatter.type ?? 'other' }, parsed.body);
    }
    catch {
        return [];
    }
    if (!meta)
        return [];
    const excludedIds = new Set([proposed.entry]);
    for (const ref of [...(meta.supersedes ?? []), ...(meta.mergedFrom ?? [])]) {
        const normalized = normalizeLineageRef(ref);
        if (normalized.kind === 'wiki')
            excludedIds.add(normalized.id);
    }
    const activeWiki = readWikiPages(wiki.root).filter(page => page.entry?.status === 'active' && !excludedIds.has(page.id));
    if (!activeWiki.length)
        return [];
    const conflicts = findHeuristicConflicts({
        id: proposed.entry,
        title: typeof parsed.frontmatter.title === 'string' ? parsed.frontmatter.title : undefined,
        content: parsed.body,
        scope: meta.scope,
    }, activeWiki.map(page => ({
        id: page.id,
        title: page.title,
        content: page.body,
        scope: page.entry?.scope,
        sources: page.sources,
    })), { maxResults: options.maxResults ?? 5 }).filter(item => item.relation === 'conflict');
    if (!conflicts.length)
        return [];
    const layerScope = options.scope ?? (resolve(wiki.root) === resolve(evolveDir(homedir())) ? 'global' : 'project');
    for (const conflict of conflicts) {
        upsertConflict(wiki.root, {
            leftId: proposed.entry,
            rightId: conflict.id,
            leftKind: 'wiki',
            rightKind: 'wiki',
            scope: layerScope,
            relation: conflict.relation,
            reason: conflict.reason,
            score: conflict.score,
            detectedBy: options.detectedBy,
            evidence: [...proposed.sources, ...(conflict.sources ?? [])],
        });
    }
    return conflicts;
}
export function proposeWikiChange(wiki, value, evidence, candidate) {
    const draft = parseDraft(value);
    const related = candidate?.related ?? [];
    const request = object(value, 'Wiki change request');
    const review = request.review === undefined ? undefined : object(request.review, 'Wiki relationship decision');
    const relationship = review?.relationship;
    if (review && relationship !== 'overlap' && relationship !== 'conflict' && relationship !== 'independent') {
        throw new InputError('Expected Wiki relationship overlap, conflict, or independent');
    }
    if (related.length && !review)
        throw new InputError('A linked candidate with related entries requires a recorded relationship decision');
    if (related.length && relationship !== 'independent' && !related.includes(draft.entry)) {
        throw new InputError('Choose a related entry as the target, or resolve it as independent');
    }
    const decision = relationship === 'overlap' || relationship === 'conflict' || relationship === 'independent' ? {
        relationship,
        rationale: requireText(review?.rationale, 'Wiki relationship rationale'),
        related: [...new Set(related)].sort(),
    } : undefined;
    if (evidence.some(source => source.trim().startsWith('receipt:'))) {
        throw new InputError('Use --closeout and --candidate for completion receipt evidence');
    }
    const sources = [...new Set([...evidence, ...(candidate?.sources ?? [])]
            .map(source => requireText(source, 'evidence reference')))].sort();
    if (!sources.length || sources.some(source => /[\r\n]/.test(source))) {
        throw new InputError('At least one single-line evidence reference is required');
    }
    const db = openChanges(wiki);
    try {
        return transaction(db, () => {
            const path = entryPath(wiki, draft.entry);
            const before = readEntry(path);
            const original = parseFrontmatter((before ?? '').replace(/^\uFEFF/, ''));
            if (draft.operation !== 'create' && before === null)
                throw new NotFoundError(`Wiki entry not found: ${draft.entry}`);
            if (original.frontmatter.locked === true)
                throw new InputError(`Wiki entry is locked: ${draft.entry}`);
            const rel = `wiki/${draft.entry}.md`;
            const current = before === null || draft.operation === 'create' ? undefined : readWikiEntryMetadata(rel, original.frontmatter, original.body);
            if (draft.operation === 'promote' && current?.mode !== 'reference') {
                throw new InputError('Only a reference can be promoted to a constraint');
            }
            if (current?.status === 'deprecated') {
                throw new InputError('A retired entry is immutable');
            }
            const scope = draft.operation === 'retire' ? current?.scope : current?.scope.filter(item => !item.startsWith('skill:'));
            if ((current?.status === 'needs_review' || scope?.length === 0) && draft.operation !== 'retire' && draft.scope === undefined) {
                throw new InputError('Set the reviewed scope explicitly before activating this entry');
            }
            const { operation } = draft;
            const body = draft.body !== undefined || operation === 'create'
                ? `\n${requireText(draft.body, 'Wiki entry body')}\n`
                : original.body;
            const metadata = {
                ...(operation === 'create' ? {} : original.frontmatter),
                title: draft.title ?? (operation === 'create' ? undefined : original.frontmatter.title),
                mode: operation === 'promote' ? 'constraint' : draft.mode ?? current?.mode,
                status: operation === 'retire' ? 'deprecated' : 'active',
                scope: draft.scope ?? scope ?? ['project'],
                ...(draft.categories !== undefined ? { categories: draft.categories } : {}),
                ...(draft.repositories !== undefined ? { repositories: draft.repositories } : {}),
                ...(draft.keywords !== undefined ? { keywords: draft.keywords } : {}),
                ...(draft.confidence !== undefined ? { confidence: draft.confidence } : {}),
                ...(draft.conflicts_with !== undefined ? { conflicts_with: draft.conflicts_with } : {}),
                ...(draft.supersedes !== undefined
                    ? { supersedes: unionLineageField(operation === 'create' ? undefined : original.frontmatter.supersedes, draft.supersedes, 'supersedes', rel) }
                    : {}),
                ...(draft.superseded_by !== undefined ? { superseded_by: draft.superseded_by } : {}),
                ...(draft.promoted_from !== undefined
                    ? { promoted_from: unionLineageField(operation === 'create' ? undefined : original.frontmatter.promoted_from, draft.promoted_from, 'promoted_from', rel) }
                    : {}),
                ...(draft.merged_from !== undefined
                    ? { merged_from: unionLineageField(operation === 'create' ? undefined : original.frontmatter.merged_from, draft.merged_from, 'merged_from', rel) }
                    : {}),
                sources: unionSources(operation === 'create' ? [] : original.frontmatter.sources ?? [], sources),
            };
            const validatedMeta = readWikiEntryMetadata(rel, { type: 'other', ...metadata }, body);
            const warnings = collectPromotionWarnings(operation, sources, validatedMeta);
            const after = `---\n${stringify(metadata)}---\n${body}`;
            const change = {
                operation, entry: draft.entry, before: operation === 'create' ? null : before, after, sources,
                ...(candidate ? { candidate: { closeout: candidate.closeout, id: candidate.id } } : {}),
                ...(decision ? { review: decision } : {}),
            };
            const payload = JSON.stringify(change);
            const id = hash(payload);
            const previous = db.prepare('SELECT * FROM wiki_changes WHERE id = ?').get(id);
            if (previous) {
                const existing = readChange(id, previous);
                return preview(id, existing.change, existing.state, existing.appliedAt, warnings);
            }
            if (operation === 'create' && before !== null && before !== after) {
                throw new InputError(`Wiki entry already exists: ${draft.entry}`);
            }
            if (operation !== 'create' && before === after)
                throw new InputError('Wiki change has no effect');
            if (operation !== 'retire')
                assertUniqueContent(wiki, draft.entry, after);
            db.prepare('INSERT INTO wiki_changes VALUES (?, ?, ?, ?, ?, NULL)').run(id, change.entry, payload, 'pending', new Date().toISOString());
            return preview(id, change, 'pending', undefined, warnings);
        });
    }
    finally {
        db.close();
    }
}
function assertUniqueContent(wiki, entry, after) {
    const matches = wiki.getEntriesByExactBody(parseFrontmatter(after).body).filter(page => page.id !== entry);
    if (matches.length > 0) {
        throw new InputError(`Wiki content already matches ${matches.map(page => page.id).join(', ')}; review the existing entries`);
    }
}
function writeChange(path, change) {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
    try {
        writeFileSync(temporary, change.after, { encoding: 'utf8', flag: 'wx' });
        if (change.before === null)
            linkSync(temporary, path);
        else
            renameWithRetry(temporary, path);
    }
    finally {
        rmSync(temporary, { force: true, ...RM_RETRY_OPTIONS });
    }
}
export function applyWikiChange(wiki, id) {
    exactChangeId(id);
    const db = openChanges(wiki);
    let appliedChange;
    let result;
    try {
        result = transaction(db, () => {
            const row = db.prepare('SELECT * FROM wiki_changes WHERE id = ?').get(id);
            if (!row)
                throw new NotFoundError(`Wiki change not found: ${id}`);
            const { change, state, appliedAt } = readChange(id, row);
            if (state === 'applied')
                return { ...preview(id, change, state, appliedAt), replayed: true };
            const path = entryPath(wiki, change.entry);
            const current = readEntry(path);
            if (change.operation !== 'retire')
                assertUniqueContent(wiki, change.entry, change.after);
            if (current !== change.after) {
                if (current !== change.before)
                    throw new InputError(`Wiki entry changed since review: ${change.entry}`);
                writeChange(path, change);
            }
            wiki.build();
            const time = new Date().toISOString();
            db.prepare("UPDATE wiki_changes SET state = 'applied', applied_at = ? WHERE id = ?").run(time, id);
            appliedChange = { change, time };
            return { ...preview(id, change, 'applied', time), replayed: false };
        });
    }
    finally {
        db.close();
    }
    if (appliedChange) {
        recordAppliedWikiChangeTelemetry(wiki.root, id, appliedChange.change, appliedChange.time);
    }
    return result;
}
function recordAppliedWikiChangeTelemetry(root, changeId, change, time) {
    const scope = resolve(root) === resolve(evolveDir(homedir())) ? 'global' : 'project';
    const parsed = parseFrontmatter(stripBom(change.after));
    const meta = readWikiEntryMetadata(`wiki/${change.entry}.md`, parsed.frontmatter, parsed.body);
    const rationale = change.review?.rationale;
    if (meta?.supersedes?.length) {
        const resolvedTargets = [];
        for (const target of meta.supersedes) {
            const ref = normalizeLineageRef(target);
            resolvedTargets.push(ref.id);
            recordLineageEdge(root, {
                fromId: change.entry,
                fromKind: 'wiki',
                toId: ref.id,
                toKind: ref.kind,
                relation: 'supersedes',
                scope,
                changeId,
                rationale,
                evidence: change.sources,
                now: time,
            });
        }
        resolveConflictsForTargets(root, {
            entryIds: [...meta.supersedes, ...resolvedTargets],
            status: 'resolved_superseded',
            changeId,
            rationale: rationale ?? `Superseded by ${change.entry}`,
            now: time,
        });
    }
    if (meta?.supersededBy) {
        const ref = normalizeLineageRef(meta.supersededBy);
        recordLineageEdge(root, {
            fromId: ref.id,
            fromKind: ref.kind,
            toId: change.entry,
            toKind: 'wiki',
            relation: 'supersedes',
            scope,
            changeId,
            rationale,
            evidence: change.sources,
            now: time,
        });
    }
    if (meta?.mergedFrom?.length) {
        const resolvedTargets = [];
        for (const target of meta.mergedFrom) {
            const ref = normalizeLineageRef(target);
            resolvedTargets.push(ref.id);
            recordLineageEdge(root, {
                fromId: change.entry,
                fromKind: 'wiki',
                toId: ref.id,
                toKind: ref.kind,
                relation: 'merges',
                scope,
                changeId,
                rationale,
                evidence: change.sources,
                now: time,
            });
        }
        resolveConflictsForTargets(root, {
            entryIds: [...meta.mergedFrom, ...resolvedTargets],
            status: 'resolved_merged',
            changeId,
            rationale: rationale ?? `Merged into ${change.entry}`,
            now: time,
        });
    }
    if (meta?.promotedFrom?.length) {
        for (const raw of meta.promotedFrom) {
            const ref = normalizeLineageRef(raw);
            recordLineageEdge(root, {
                fromId: ref.id,
                fromKind: ref.kind,
                toId: change.entry,
                toKind: 'wiki',
                relation: 'promotes_to',
                scope,
                changeId,
                rationale,
                evidence: change.sources,
                now: time,
            });
        }
    }
    if (meta?.confidence === 'contested' || meta?.conflictsWith?.length) {
        const targets = meta.conflictsWith?.length ? meta.conflictsWith : [''];
        for (const target of targets) {
            upsertConflict(root, {
                leftId: change.entry,
                rightId: target,
                leftKind: 'wiki',
                rightKind: target.startsWith('entries/') ? 'wiki' : 'unknown',
                scope,
                relation: 'conflict',
                reason: rationale ?? `Marked contested on ${change.entry}`,
                detectedBy: 'wiki_change',
                status: 'contested',
                evidence: change.sources,
                now: time,
            });
        }
    }
    else if (change.operation === 'retire') {
        resolveConflictsForTargets(root, {
            entryIds: [change.entry],
            status: 'resolved_superseded',
            changeId,
            rationale: rationale ?? (meta?.supersededBy ? `Superseded by ${meta.supersededBy}` : `Retired ${change.entry}`),
            now: time,
        });
    }
    else if (change.operation === 'update') {
        if (change.review?.relationship === 'conflict' && change.review.related.length) {
            for (const rel of change.review.related) {
                resolveConflictsForTargets(root, {
                    entryIds: [rel],
                    counterpartId: change.entry,
                    status: 'resolved_merged',
                    changeId,
                    rationale,
                    now: time,
                });
            }
        }
        else if (meta?.confidence === 'high') {
            resolveConflictsForTargets(root, {
                entryIds: [change.entry],
                status: 'resolved_merged',
                changeId,
                rationale: rationale ?? `Confirmed high confidence on ${change.entry}`,
                now: time,
            });
        }
    }
}
export function listWikiChanges(wiki, selection) {
    if (selection?.id)
        exactChangeId(selection.id);
    if (selection?.entry)
        entryPath(wiki, selection.entry);
    const path = closeoutDbPath(wiki.root);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
        return [];
    const db = openDb(path, true);
    try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'wiki_changes' AND type = 'table'").get())
            return [];
        return db.prepare(`SELECT * FROM wiki_changes
      WHERE (? IS NULL OR id = ?) AND (? IS NULL OR entry = ?) ORDER BY created_at, id`)
            .all(selection?.id ?? null, selection?.id ?? null, selection?.entry ?? null, selection?.entry ?? null).map(row => {
            const id = requireText(row.id, 'Wiki change ID');
            const { change, state, appliedAt } = readChange(id, row);
            return preview(id, change, state, appliedAt);
        });
    }
    finally {
        db.close();
    }
}
/**
 * 删除受管 Wiki 条目文件并刷新索引；受锁保护条目拒绝删除。
 */
export function deleteWikiEntry(wiki, entryId) {
    const path = entryPath(wiki, entryId);
    const content = readEntry(path);
    if (content === null)
        return { deleted: false, id: entryId };
    const parsed = parseFrontmatter(stripBom(content));
    if (parsed.frontmatter.locked === true) {
        throw new InputError(`Wiki entry is locked: ${entryId}`);
    }
    rmSync(path, { force: true, ...RM_RETRY_OPTIONS });
    if (existsSync(join(wiki.root, 'wiki'))) {
        wiki.build();
    }
    return { deleted: true, id: entryId, path: `wiki/${entryId}.md` };
}
