// Adapts the TencentDB Agent Memory Wiki manager and per-wiki index (MIT).
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { UndirectedGraph } from 'graphology';
import { InputError, NotFoundError, evolvePath, openDb, requireText, searchLimit, transaction } from './common.js';
import { parseFrontmatter, readSources } from './upstream/frontmatter.js';
import { graphMultiHopSearch } from './upstream/graph-search.js';
import { slugify } from './upstream/slug.js';
import { DEFAULT_PURPOSE, DEFAULT_SCHEMA } from './upstream/template.js';
import { tokenizeWiki } from './wiki-tokens.js';
import { appliesToContext, contextSpecificity, readWikiEntryMetadata } from './wiki-entry.js';
import { readWikiPages, structuralPages, } from './wiki-pages.js';
import { computeDecayFactor, computeUsageContentHash, } from './knowledge-decay.js';
export { readWikiPages, structuralPages };
function findEntry(pages, id) {
    const key = requireText(id, 'wiki entry ID').toLowerCase();
    const managedMatches = pages.filter(page => page.entry && (page.id.toLowerCase() === key || page.id.toLowerCase() === `entries/${key}` ||
        page.entry.aliases.some(alias => alias.toLowerCase() === key)));
    if (managedMatches.length > 1)
        throw new InputError(`Ambiguous Wiki entry ID: ${id}`);
    let page = managedMatches[0] ?? pages.find(item => !item.entry && item.id.toLowerCase() === key);
    if (!page && /^(?:entries\/)?legacy-[a-f0-9]{8,}$/i.test(key)) {
        const prefix = key.startsWith('entries/') ? key : `entries/${key}`;
        const prefixMatches = pages.filter(item => item.entry && item.id.toLowerCase().startsWith(prefix));
        if (prefixMatches.length > 1)
            throw new InputError(`Ambiguous Wiki entry ID: ${id}`);
        page = prefixMatches[0];
    }
    if (!page)
        return null;
    const { links: _links, tags: _tags, ...entry } = page;
    return entry;
}
function wikiFingerprint(root) {
    const wikiRoot = join(root, 'wiki');
    if (!existsSync(wikiRoot))
        return '';
    const entries = [];
    const walk = (dir, prefix) => {
        for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const full = join(dir, item.name);
            const rel = `${prefix}/${item.name}`;
            if (item.isDirectory() && item.name !== 'media')
                walk(full, rel);
            else if (item.isFile() && /\.md$/i.test(item.name)) {
                const stat = statSync(full);
                entries.push(`${rel}:${Math.floor(stat.mtimeMs)}:${stat.size}`);
            }
        }
    };
    walk(wikiRoot, 'wiki');
    return createHash('sha256').update(`tok:v2\n${entries.join('\n')}`).digest('hex');
}
export function readWikiPurpose(root, maxChars = 600) {
    const purposePath = join(resolve(root), 'wiki', 'purpose.md');
    if (!existsSync(purposePath))
        return undefined;
    try {
        const raw = readFileSync(purposePath, 'utf8')
            .replace(/^\uFEFF/, '')
            .replace(/^#\s+Wiki Purpose\s*/i, '')
            .trim();
        if (!raw || raw === DEFAULT_PURPOSE.trim())
            return undefined;
        return raw.length > maxChars ? `${raw.slice(0, maxChars).trimEnd()}...` : raw;
    }
    catch {
        return undefined;
    }
}
export function initWiki(root, options = {}) {
    const resolvedRoot = resolve(root);
    const wikiDir = join(resolvedRoot, 'wiki');
    const entriesDir = join(wikiDir, 'entries');
    mkdirSync(entriesDir, { recursive: true });
    const files = [
        { rel: 'wiki/purpose.md', path: join(wikiDir, 'purpose.md'), content: `# Wiki Purpose\n\n${options.purpose?.trim() || DEFAULT_PURPOSE}\n` },
        { rel: 'wiki/schema.md', path: join(wikiDir, 'schema.md'), content: `# Wiki Schema\n\n${options.schema?.trim() || DEFAULT_SCHEMA}\n` },
    ];
    const created = [];
    const kept = [];
    for (const file of files) {
        if (existsSync(file.path) && !options.force) {
            kept.push(file.rel);
            continue;
        }
        writeFileSync(file.path, file.content, 'utf8');
        created.push(file.rel);
    }
    const wiki = new Wiki(resolvedRoot);
    const stats = readWikiPages(resolvedRoot).length > 0 ? wiki.build() : { pages: 0, edges: 0 };
    return { root: resolvedRoot, created, kept, ...stats };
}
function resolveEdges(pages) {
    const visible = pages.filter(page => page.type !== 'query');
    const byId = new Map(visible.map(page => [page.id.toLowerCase(), page.id]));
    const aliases = new Map();
    const stableAliases = new Map();
    for (const page of visible) {
        for (const key of new Set([slugify(page.title), slugify(page.id.split('/').at(-1))])) {
            if (key)
                aliases.set(key, aliases.has(key) ? undefined : page.id);
        }
        for (const alias of page.entry?.aliases ?? []) {
            const key = alias.toLowerCase();
            const previous = byId.get(key) ?? byId.get(`entries/${key}`) ?? stableAliases.get(key);
            if (previous && previous !== page.id)
                throw new InputError(`Duplicate Wiki alias: ${alias}`);
            stableAliases.set(key, page.id);
        }
    }
    return visible.flatMap(page => {
        const targets = new Set();
        for (const link of page.links) {
            const key = link.replaceAll('\\', '/').replace(/^wiki\//i, '').replace(/\.md$/i, '');
            const target = byId.get(key.toLowerCase()) ?? stableAliases.get(key.toLowerCase()) ?? aliases.get(slugify(key));
            if (target && target !== page.id)
                targets.add(target);
        }
        return [...targets].map(target => ({ source: page.id, target }));
    });
}
export class Wiki {
    root;
    indexPath;
    legacyIndexPath;
    constructor(root) {
        this.root = resolve(root);
        this.indexPath = evolvePath(this.root, 'index.db');
        this.legacyIndexPath = join(this.root, 'index.db');
    }
    hasWiki() {
        return lstatSync(join(this.root, 'wiki'), { throwIfNoEntry: false })?.isDirectory() ?? false;
    }
    /**
     * 返回当前可读的 Wiki 索引路径，优先 `.evolve/index.db`，兼容旧版根目录 `index.db`。
     */
    readableIndexPath() {
        if (lstatSync(this.indexPath, { throwIfNoEntry: false })?.isFile())
            return this.indexPath;
        if (lstatSync(this.legacyIndexPath, { throwIfNoEntry: false })?.isFile())
            return this.legacyIndexPath;
        return undefined;
    }
    isIndexStale(indexPath) {
        const expected = wikiFingerprint(this.root);
        const db = openDb(indexPath, true);
        try {
            const hasState = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wiki_state'").get();
            if (!hasState)
                return true;
            const row = db.prepare("SELECT value FROM wiki_state WHERE key = 'fingerprint'").get();
            return row?.value !== expected;
        }
        catch {
            return true;
        }
        finally {
            db.close();
        }
    }
    warnReadonlyFallback(context, error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/readonly|EROFS|EACCES/i.test(message))
            return;
        console.warn(`[evolve:wiki] ${context}: ${message}`);
    }
    ensureIndexPath() {
        const existing = this.readableIndexPath();
        if (!existing) {
            if (!this.hasWiki())
                return undefined;
            try {
                this.build();
                return this.indexPath;
            }
            catch (error) {
                this.warnReadonlyFallback('Failed to initialize index.db; falling back to in-memory search', error);
                return undefined;
            }
        }
        // 仅自动刷新 .evolve/index.db，保留旧版根目录 index.db 兼容读取直到显式 wiki build。
        if (existing === this.indexPath && this.hasWiki() && this.isIndexStale(existing)) {
            try {
                this.build();
            }
            catch (error) {
                // 只读环境保留现有可读索引；非只读异常记录告警。
                this.warnReadonlyFallback('Failed to refresh stale index.db; serving existing snapshot', error);
            }
        }
        return existing;
    }
    async ingest(source, options) {
        const { ingestWiki } = await import('./wiki-ingest.js');
        return ingestWiki(this, source, options);
    }
    constraints(context = {}) {
        if (!existsSync(join(this.root, 'wiki')))
            return [];
        return readWikiPages(this.root).filter(page => page.entry?.mode === 'constraint' && page.entry.status === 'active' && appliesToContext(page.entry, context, page.body)).sort((left, right) => contextSpecificity(right.entry, context) - contextSpecificity(left.entry, context))
            .map(({ links: _links, tags: _tags, ...page }) => page);
    }
    getEntry(id, options = {}) {
        if (!existsSync(join(this.root, 'wiki')))
            return null;
        const entry = findEntry(readWikiPages(this.root), id);
        if (entry && options.knowledgeReads) {
            options.knowledgeReads.recordRead({
                kind: 'wiki', id: entry.id, fromSearchId: options.fromSearchId,
                content: entry.body,
            });
        }
        if (entry && options.trackUsage) {
            this.recordRead(entry.id, entry.body, entry.updatedAt);
        }
        return entry;
    }
    visibleReferences(context) {
        if (!existsSync(join(this.root, 'wiki')))
            return [];
        return readWikiPages(this.root, false).filter(page => page.entry
            ? page.entry.mode === 'reference' && page.entry.status === 'active' && appliesToContext(page.entry, context, page.body)
            : true);
    }
    getReference(id, context = {}, options = {}) {
        const entry = findEntry(this.visibleReferences(context), id);
        if (entry && options.knowledgeReads) {
            options.knowledgeReads.recordRead({
                kind: 'wiki', id: entry.id, fromSearchId: options.fromSearchId,
                content: entry.body,
            });
        }
        if (entry && options.trackUsage) {
            this.recordRead(entry.id, entry.body, entry.updatedAt);
        }
        return entry;
    }
    ensureUsageColumns(db) {
        db.exec(`CREATE TABLE IF NOT EXISTS wiki_usage (
      page_id TEXT PRIMARY KEY,
      content_hash TEXT NOT NULL,
      content_changed_at TEXT NOT NULL,
      search_hits INTEGER NOT NULL DEFAULT 0,
      read_count INTEGER NOT NULL DEFAULT 0,
      helpful_count INTEGER NOT NULL DEFAULT 0,
      ineffective_count INTEGER NOT NULL DEFAULT 0,
      conflict_count INTEGER NOT NULL DEFAULT 0,
      last_hit_at TEXT,
      last_read_at TEXT,
      last_feedback_at TEXT
    )`);
        const cols = new Set(db.prepare('PRAGMA table_info(wiki_usage)').all().map(col => col.name));
        for (const [col, def] of [
            ['helpful_count', 'INTEGER NOT NULL DEFAULT 0'],
            ['ineffective_count', 'INTEGER NOT NULL DEFAULT 0'],
            ['conflict_count', 'INTEGER NOT NULL DEFAULT 0'],
            ['last_feedback_at', 'TEXT'],
        ]) {
            if (!cols.has(col))
                db.exec(`ALTER TABLE wiki_usage ADD COLUMN ${col} ${def}`);
        }
    }
    withUsageWriter(run) {
        const indexPath = this.readableIndexPath();
        if (!indexPath)
            return;
        let db;
        try {
            db = openDb(indexPath);
            this.ensureUsageColumns(db);
            transaction(db, () => run(db));
        }
        catch (error) {
            // 只读索引或锁冲突时降级，其余错误打印告警。
            this.warnReadonlyFallback('Usage tracking write failed', error);
        }
        finally {
            db?.close();
        }
    }
    recordHits(pageIds, now = new Date().toISOString()) {
        const unique = [...new Set(pageIds.filter(Boolean))];
        if (!unique.length)
            return;
        this.withUsageWriter(db => {
            const insert = db.prepare(`INSERT OR IGNORE INTO wiki_usage (page_id, content_hash, content_changed_at) VALUES (?, '', ?)`);
            const update = db.prepare('UPDATE wiki_usage SET search_hits = search_hits + 1, last_hit_at = ? WHERE page_id = ?');
            for (const pageId of unique) {
                insert.run(pageId, now);
                update.run(now, pageId);
            }
        });
    }
    recordRead(pageId, body = '', updatedAt = new Date().toISOString(), now = new Date().toISOString()) {
        if (!pageId)
            return;
        this.withUsageWriter(db => {
            db.prepare(`INSERT OR IGNORE INTO wiki_usage (page_id, content_hash, content_changed_at) VALUES (?, ?, ?)`)
                .run(pageId, computeUsageContentHash(body), updatedAt);
            db.prepare('UPDATE wiki_usage SET read_count = read_count + 1, last_read_at = ? WHERE page_id = ?')
                .run(now, pageId);
        });
    }
    recordFeedback(pageId, outcome, body = '', updatedAt = new Date().toISOString(), now = new Date().toISOString()) {
        if (!pageId)
            return;
        this.withUsageWriter(db => {
            db.prepare(`INSERT OR IGNORE INTO wiki_usage (page_id, content_hash, content_changed_at) VALUES (?, ?, ?)`)
                .run(pageId, computeUsageContentHash(body), updatedAt);
            if (outcome === 'not_applicable') {
                db.prepare('UPDATE wiki_usage SET last_feedback_at = ? WHERE page_id = ?').run(now, pageId);
                return;
            }
            const column = outcome === 'adopted' || outcome === 'helpful'
                ? 'helpful_count'
                : outcome === 'conflict'
                    ? 'conflict_count'
                    : 'ineffective_count';
            db.prepare(`UPDATE wiki_usage SET ${column} = ${column} + 1, last_feedback_at = ? WHERE page_id = ?`)
                .run(now, pageId);
        });
    }
    getUsage(pageId) {
        return this.getUsageMap([pageId]).get(pageId);
    }
    /**
     * 快速读取受管 Wiki 条目的 `constraint`/`reference` 分类映射；优先复用索引库以免重复扫描磁盘。
     */
    readEntryModes() {
        const modes = new Map();
        const indexPath = this.ensureIndexPath();
        if (indexPath) {
            const db = openDb(indexPath, true);
            try {
                const hasEntries = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wiki_entries'").get();
                if (hasEntries) {
                    const rows = db.prepare("SELECT page_id, json_extract(metadata, '$.mode') AS mode FROM wiki_entries").all();
                    for (const row of rows) {
                        modes.set(row.page_id, row.mode === 'constraint' ? 'constraint' : 'reference');
                    }
                    return modes;
                }
            }
            catch {
                // 索引缺少 wiki_entries 时回退读取 entries 目录。
            }
            finally {
                db.close();
            }
        }
        if (!this.hasWiki())
            return modes;
        for (const page of readWikiPages(this.root, true)) {
            if (page.entry)
                modes.set(page.id, page.entry.mode);
        }
        return modes;
    }
    getUsageMap(pageIds) {
        const map = new Map();
        const indexPath = this.readableIndexPath();
        if (!indexPath)
            return map;
        const db = openDb(indexPath, true);
        try {
            const hasUsage = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wiki_usage'").get();
            if (!hasUsage)
                return map;
            const cols = new Set(db.prepare('PRAGMA table_info(wiki_usage)').all().map(col => col.name));
            const feedbackCols = cols.has('helpful_count') && cols.has('ineffective_count') && cols.has('conflict_count')
                ? ', helpful_count, ineffective_count, conflict_count, last_feedback_at'
                : '';
            const where = pageIds?.length ? `WHERE page_id IN (${pageIds.map(() => '?').join(',')})` : '';
            const rows = db.prepare(`SELECT page_id, content_hash, content_changed_at, search_hits, read_count, last_hit_at, last_read_at${feedbackCols}
        FROM wiki_usage ${where}`).all(...(pageIds?.length ? pageIds : []));
            for (const row of rows) {
                map.set(row.page_id, {
                    contentHash: row.content_hash,
                    contentChangedAt: row.content_changed_at,
                    searchHits: row.search_hits,
                    readCount: row.read_count,
                    ...(row.helpful_count ? { helpfulCount: row.helpful_count } : {}),
                    ...(row.ineffective_count ? { ineffectiveCount: row.ineffective_count } : {}),
                    ...(row.conflict_count ? { conflictCount: row.conflict_count } : {}),
                    ...(row.last_hit_at ? { lastHitAt: row.last_hit_at } : {}),
                    ...(row.last_read_at ? { lastReadAt: row.last_read_at } : {}),
                    ...(row.last_feedback_at ? { lastFeedbackAt: row.last_feedback_at } : {}),
                });
            }
            return map;
        }
        finally {
            db.close();
        }
    }
    references(query, context = {}, options = {}) {
        const indexPath = this.ensureIndexPath();
        if (indexPath) {
            const pages = new Map(readWikiPages(this.root, false).map(page => [page.id, page]));
            const db = openDb(indexPath, true);
            let out;
            try {
                db.exec('BEGIN');
                const result = searchIndex(db, query, {
                    ...options,
                    limit: 100,
                    includeHistory: false,
                    entryMode: 'reference',
                });
                const filtered = result.results.filter(hit => {
                    const page = pages.get(hit.id);
                    if (!page)
                        return false;
                    if (!page.entry)
                        return true;
                    return page.entry.mode === 'reference' && page.entry.status === 'active' &&
                        appliesToContext(page.entry, context, page.body);
                });
                const limit = searchLimit(options.limit);
                const results = filtered
                    .map(hit => {
                    const page = pages.get(hit.id);
                    return {
                        ...hit,
                        score: hit.score + (page.entry ? contextSpecificity(page.entry, context) / 100 : 0),
                    };
                })
                    .sort((left, right) => {
                    const leftManaged = Boolean(pages.get(left.id)?.entry);
                    const rightManaged = Boolean(pages.get(right.id)?.entry);
                    return Number(rightManaged) - Number(leftManaged) || right.score - left.score || left.id.localeCompare(right.id);
                })
                    .slice(0, limit);
                const included = new Set(results.map(result => result.id));
                out = {
                    results,
                    links: result.links.filter(link => {
                        const source = link.source.replace(/^wiki\//, '').replace(/\.md$/i, '');
                        const target = link.target.replace(/^wiki\//, '').replace(/\.md$/i, '');
                        return included.has(source) && included.has(target);
                    }),
                };
            }
            finally {
                db.close();
            }
            if (options.trackUsage && out.results.length > 0) {
                this.recordHits(out.results.map(item => item.id));
            }
            return out;
        }
        const db = openDb(':memory:');
        try {
            const visible = this.visibleReferences(context);
            const managedIds = new Set(visible.filter(page => page.entry).map(page => page.id));
            transaction(db, () => indexPages(db, visible));
            const limit = searchLimit(options.limit);
            const raw = searchIndex(db, query, { ...options, limit: 100 });
            const results = raw.results
                .sort((left, right) => Number(managedIds.has(right.id)) - Number(managedIds.has(left.id)) || right.score - left.score || left.id.localeCompare(right.id))
                .slice(0, limit);
            return { results, links: raw.links };
        }
        finally {
            db.close();
        }
    }
    getEntryByExactBody(body) {
        const matches = this.getEntriesByExactBody(body);
        return matches.length === 1 ? matches[0] : null;
    }
    getEntriesByExactBody(body) {
        if (!existsSync(join(this.root, 'wiki')))
            return [];
        const normalized = body.trim().replace(/\s+/g, ' ');
        return readWikiPages(this.root).filter(page => page.entry?.status === 'active' && page.body.trim().replace(/\s+/g, ' ') === normalized);
    }
    build() {
        if (!existsSync(join(this.root, 'wiki')))
            throw new NotFoundError('Missing wiki/ directory');
        mkdirSync(dirname(this.indexPath), { recursive: true });
        const fingerprint = wikiFingerprint(this.root);
        const db = openDb(this.indexPath);
        try {
            return transaction(db, () => indexPages(db, readWikiPages(this.root), fingerprint));
        }
        finally {
            db.close();
        }
    }
    search(query, options = {}) {
        const result = this.searchWithLimit(query, options, false);
        if (options.trackUsage && result.results.length > 0) {
            this.recordHits(result.results.map(item => item.id));
        }
        return result;
    }
    searchAll(query, options = {}) {
        return this.searchWithLimit(query, options, true);
    }
    searchWithLimit(query, options, all) {
        const indexPath = this.ensureIndexPath();
        if (!indexPath)
            throw new NotFoundError('Wiki index missing. Run wiki build first.');
        const db = openDb(indexPath, true);
        try {
            db.exec('BEGIN');
            return searchIndex(db, query, options, all);
        }
        finally {
            db.close();
        }
    }
}
function indexPages(db, pages, fingerprint) {
    const edges = resolveEdges(pages);
    db.exec(`
    DROP TABLE IF EXISTS wiki_fts;
    CREATE VIRTUAL TABLE wiki_fts USING fts5(
      page_id UNINDEXED, title_tok, tags_tok, content_tok, tokenize='unicode61 remove_diacritics 0'
    );
    CREATE TABLE IF NOT EXISTS page_meta (
      page_id TEXT PRIMARY KEY, title TEXT, type TEXT, rel_path TEXT, snippet TEXT
    );
    CREATE TABLE IF NOT EXISTS page_sources (page_id TEXT PRIMARY KEY, sources TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS wiki_entries (
      page_id TEXT PRIMARY KEY, status TEXT NOT NULL, metadata TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS graph_edge (
      source_id TEXT NOT NULL, target_id TEXT NOT NULL, PRIMARY KEY (source_id, target_id)
    );
    CREATE TABLE IF NOT EXISTS wiki_state (
      key TEXT PRIMARY KEY, value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS wiki_usage (
      page_id TEXT PRIMARY KEY,
      content_hash TEXT NOT NULL,
      content_changed_at TEXT NOT NULL,
      search_hits INTEGER NOT NULL DEFAULT 0,
      read_count INTEGER NOT NULL DEFAULT 0,
      last_hit_at TEXT,
      last_read_at TEXT
    );
    DELETE FROM page_meta;
    DELETE FROM page_sources;
    DELETE FROM wiki_entries;
    DELETE FROM graph_edge;
  `);
    if (fingerprint !== undefined) {
        db.prepare("INSERT OR REPLACE INTO wiki_state (key, value) VALUES ('fingerprint', ?)").run(fingerprint);
    }
    const fts = db.prepare('INSERT INTO wiki_fts(page_id, title_tok, tags_tok, content_tok) VALUES (?, ?, ?, ?)');
    const meta = db.prepare('INSERT INTO page_meta(page_id, title, type, rel_path, snippet) VALUES (?, ?, ?, ?, ?)');
    const source = db.prepare('INSERT INTO page_sources(page_id, sources) VALUES (?, ?)');
    const edge = db.prepare('INSERT INTO graph_edge(source_id, target_id) VALUES (?, ?)');
    const entry = db.prepare('INSERT INTO wiki_entries(page_id, status, metadata) VALUES (?, ?, ?)');
    const usage = db.prepare(`INSERT INTO wiki_usage (page_id, content_hash, content_changed_at) VALUES (?, ?, ?)
    ON CONFLICT(page_id) DO UPDATE SET
      content_hash = excluded.content_hash,
      content_changed_at = CASE
        WHEN ? = 1 OR wiki_usage.content_hash != excluded.content_hash THEN excluded.content_changed_at
        ELSE wiki_usage.content_changed_at
      END`);
    for (const page of pages) {
        fts.run(page.id, tokenizeWiki(page.title).join(' '), tokenizeWiki(page.tags.join(' ')).join(' '), tokenizeWiki(page.body).join(' '));
        meta.run(page.id, page.title, page.type, page.path, page.snippet);
        source.run(page.id, JSON.stringify(page.sources));
        if (page.entry)
            entry.run(page.id, page.entry.status, JSON.stringify(page.entry));
        usage.run(page.id, computeUsageContentHash(page.body), page.updatedAt, page.hasExplicitTimestamp ? 1 : 0);
    }
    for (const { source, target } of edges)
        edge.run(source, target);
    if (fingerprint !== undefined) {
        const activeIds = new Set(pages.map(page => page.id));
        const tracked = db.prepare('SELECT page_id FROM wiki_usage').all();
        const remove = db.prepare('DELETE FROM wiki_usage WHERE page_id = ?');
        for (const row of tracked) {
            if (!activeIds.has(row.page_id))
                remove.run(row.page_id);
        }
    }
    return { pages: pages.length, edges: edges.length };
}
function searchIndex(db, query, options, all = false) {
    const tokens = [...new Set(tokenizeWiki(requireText(query, 'query')))];
    const limit = searchLimit(options.limit);
    const { hop = 0, decay = 0.5 } = options;
    const shouldDecay = options.applyDecay !== false;
    const nowMs = options.nowMs ?? Date.now();
    if (!Number.isInteger(hop) || hop < 0 || hop > 5) {
        throw new InputError('hop must be an integer between 0 and 5');
    }
    if (!Number.isFinite(decay) || decay <= 0 || decay > 1) {
        throw new InputError('decay must be greater than 0 and at most 1');
    }
    if (!tokens.length)
        return { results: [], links: [] };
    const expression = tokens.map(token => '"' + token.replaceAll('"', '""') + '"*').join(' OR ');
    const entries = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wiki_entries'").get();
    const visibility = entries && !options.includeHistory
        ? "AND page_id NOT IN (SELECT page_id FROM wiki_entries WHERE status <> 'active')"
        : '';
    const modeVisibility = entries && options.entryMode
        ? (options.entryMode === 'reference'
            ? "AND (page_id NOT IN (SELECT page_id FROM wiki_entries) OR page_id IN (SELECT page_id FROM wiki_entries WHERE json_extract(metadata, '$.mode') = ?))"
            : "AND page_id IN (SELECT page_id FROM wiki_entries WHERE json_extract(metadata, '$.mode') = ?)")
        : '';
    const hasTagsColumn = db.prepare('PRAGMA table_info(wiki_fts)').all()
        .some(column => column.name === 'tags_tok');
    const scoreExpr = hasTagsColumn ? '-bm25(wiki_fts, 0.0, 5.0, 3.0, 1.0)' : '-bm25(wiki_fts, 0.0, 5.0, 1.0)';
    const candidateLimit = all ? -1 : shouldDecay ? Math.max(limit * 3, hop ? limit * 2 : limit) : (hop ? limit * 2 : limit);
    const seedArgs = entries && options.entryMode ? [expression, options.entryMode, candidateLimit] : [expression, candidateLimit];
    const seeds = db.prepare(`
    SELECT page_id AS id, ${scoreExpr} AS score
    FROM wiki_fts WHERE wiki_fts MATCH ? ${visibility} ${modeVisibility} ORDER BY score DESC, page_id LIMIT ?
  `).all(...seedArgs);
    if (!seeds.length)
        return { results: [], links: [] };
    return readHits(db, seeds, all ? Number.MAX_SAFE_INTEGER : limit, hop, decay, Boolean(entries), Boolean(options.includeHistory), options.entryMode, all, shouldDecay, nowMs);
}
function readHits(db, seeds, limit, hop, decay, hasEntries, includeHistory, entryMode, all = false, shouldDecay = true, nowMs = Date.now()) {
    const hasSources = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='page_sources'").get();
    const hasUsage = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wiki_usage'").get();
    const usageCols = hasUsage
        ? new Set(db.prepare('PRAGMA table_info(wiki_usage)').all().map(col => col.name))
        : new Set();
    const hasFeedbackCols = usageCols.has('helpful_count') && usageCols.has('ineffective_count') && usageCols.has('conflict_count');
    const modeVisibility = hasEntries && entryMode
        ? (entryMode === 'reference'
            ? "AND (e.page_id IS NULL OR json_extract(e.metadata, '$.mode') = ?)"
            : "AND json_extract(e.metadata, '$.mode') = ?")
        : '';
    const pageArgs = hasEntries && entryMode ? [entryMode] : [];
    const rows = db.prepare(`SELECT m.page_id AS id, m.title, m.type, m.rel_path AS path, m.snippet,
    ${hasSources ? "COALESCE(s.sources, '[]')" : "'[]'"} AS sources,
    ${hasEntries ? 'e.metadata' : 'NULL'} AS metadata
    FROM page_meta m ${hasSources ? 'LEFT JOIN page_sources s USING(page_id)' : ''}
    ${hasEntries ? 'LEFT JOIN wiki_entries e USING(page_id)' : ''}
    ${hasEntries && !includeHistory ? `WHERE (e.status IS NULL OR e.status = 'active') ${modeVisibility}` : modeVisibility ? `WHERE ${modeVisibility.slice(4)}` : ''}`)
        .all(...pageArgs);
    const pages = new Map(rows.map(({ metadata, ...row }) => [row.id, {
            ...row, path: row.path.replaceAll('\\', '/'), sources: JSON.parse(row.sources),
            ...(metadata ? { entry: JSON.parse(metadata) } : {}),
        }]));
    const usageRows = hasUsage
        ? db.prepare(`SELECT page_id, content_changed_at, read_count${hasFeedbackCols ? ', helpful_count, ineffective_count, conflict_count' : ''} FROM wiki_usage`).all()
        : [];
    const usageById = new Map(usageRows.map(row => [row.page_id, row]));
    const edges = db.prepare('SELECT source_id AS source, target_id AS target FROM graph_edge ORDER BY source_id, target_id')
        .all();
    const scoreAndRank = (candidates) => candidates
        .map(hit => {
        const page = pages.get(hit.id);
        const decayKind = page.entry?.mode ?? 'reference';
        const usage = usageById.get(hit.id);
        const timeFactor = shouldDecay && usage?.content_changed_at
            ? computeDecayFactor({
                kind: decayKind,
                contentChangedAt: usage.content_changed_at,
                readCount: usage.read_count,
                helpfulCount: usage.helpful_count ?? 0,
                ineffectiveCount: usage.ineffective_count ?? 0,
                conflictCount: usage.conflict_count ?? 0,
                nowMs,
            })
            : 1;
        const conflictFactor = page.entry?.confidence === 'contested'
            ? 0.5
            : page.entry?.status === 'needs_review'
                ? 0.6
                : page.entry?.conflictsWith?.length
                    ? 0.7
                    : 1;
        return { ...hit, score: hit.score * timeFactor * conflictFactor };
    })
        .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
        .slice(0, limit);
    if (hop === 0) {
        const uniqueSeeds = new Map();
        for (const seed of seeds) {
            if (!pages.has(seed.id))
                continue;
            const prev = uniqueSeeds.get(seed.id);
            if (!prev || seed.score > prev.score)
                uniqueSeeds.set(seed.id, { id: seed.id, score: seed.score, hop: 0 });
        }
        const expanded = scoreAndRank([...uniqueSeeds.values()]);
        const included = new Set(expanded.map(item => item.id));
        const undirected = new Map();
        const outgoing = new Map();
        for (const { source, target } of edges) {
            if (source === target || !pages.has(source) || !pages.has(target))
                continue;
            let sOut = outgoing.get(source);
            if (!sOut)
                outgoing.set(source, (sOut = new Set()));
            sOut.add(target);
            let sAdj = undirected.get(source);
            if (!sAdj)
                undirected.set(source, (sAdj = new Set()));
            sAdj.add(target);
            let tAdj = undirected.get(target);
            if (!tAdj)
                undirected.set(target, (tAdj = new Set()));
            tAdj.add(source);
        }
        const results = expanded.map(({ id, score, hop: h, via }) => ({
            ...pages.get(id), score, hop: h, via,
            related: [...(undirected.get(id) ?? [])]
                .sort((a, b) => (undirected.get(b)?.size ?? 0) - (undirected.get(a)?.size ?? 0) || a.localeCompare(b))
                .slice(0, 10)
                .map(neighbor => ({
                id: neighbor,
                title: pages.get(neighbor).title,
                path: pages.get(neighbor).path,
                direction: outgoing.get(id)?.has(neighbor) ? (outgoing.get(neighbor)?.has(id) ? 'both' : 'out') : 'in',
            })),
        }));
        const links = edges.filter(({ source, target }) => included.has(source) && included.has(target))
            .map(({ source, target }) => ({ source: pages.get(source).path, target: pages.get(target).path }));
        return { results, links };
    }
    const graph = new UndirectedGraph();
    const outgoing = new Map();
    for (const page of pages.values()) {
        graph.addNode(page.id, { label: page.title });
        outgoing.set(page.id, new Set());
    }
    for (const { source, target } of edges) {
        if (source === target || !graph.hasNode(source) || !graph.hasNode(target))
            continue;
        graph.mergeUndirectedEdge(source, target);
        outgoing.get(source).add(target);
    }
    const expanded = scoreAndRank(graphMultiHopSearch(graph, seeds, { hop, decay, minScore: 0,
        ...(all ? { maxNodes: pages.size } : {}),
    }));
    const results = expanded.map(({ id, score, hop, via }) => ({
        ...pages.get(id), score, hop, via,
        related: graph.neighbors(id).sort((a, b) => graph.degree(b) - graph.degree(a) || a.localeCompare(b)).slice(0, 10)
            .map(neighbor => ({
            id: neighbor,
            title: pages.get(neighbor).title,
            path: pages.get(neighbor).path,
            direction: outgoing.get(id).has(neighbor) ? (outgoing.get(neighbor).has(id) ? 'both' : 'out') : 'in',
        })),
    }));
    const included = new Set(results.map(result => result.id));
    const links = edges.filter(({ source, target }) => included.has(source) && included.has(target))
        .map(({ source, target }) => ({ source: pages.get(source).path, target: pages.get(target).path }));
    return { results, links };
}
