import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { InputError, LEGACY_AGENT_MEMORY_DIR, openDb, pageOffset, pagination, requireText, resolveEvolveStorage, searchLimit, transaction, } from './common.js';
import { exactMemoryValues, extractedMemoryId, groundMemories } from './memory-evidence.js';
import { formatEvidencePrompt, formatExtractionPrompt, getExtractMemoriesAgentPrompt } from './upstream/l1-extraction.js';
import { chatWithFormatRetry, extractJsonArrayDetailed } from './upstream/llm.js';
import { rrfMerge } from './upstream/search-utils.js';
import { bm25RankToScore, buildFtsQuery, tokenizeForFts } from './upstream/tokenize.js';
import { computeDecayFactor, computeTierCooldownUntil, computeTierWeight, computeUsageContentHash, DEFAULT_TIER_CONFIG, } from './knowledge-decay.js';
import { backfillMemoryGraph, ensureMemoryGraphSchema, extractQueryEntities, extractTemporalCue, indexMemoryGraphRecord, normalizeSeedEntities, traverseMemoryGraph, } from './memory-graph.js';
import { ensureObservationsSchema, getObservationInDb, listObservationsInDb, searchObservationsInDb, upsertObservationInDb, } from './living-observations.js';
const baseRecordFields = `m.id, m.content, m.type, m.scene, m.session, m.priority,
  m.source_ids AS sourceMessageIds, m.created_at AS createdAt, m.updated_at AS updatedAt, m.version,
  (SELECT json_group_array(value) FROM (SELECT value FROM memory_literals WHERE memory_key = m.key ORDER BY value)) AS exactValues,
  (SELECT scope FROM memory_sources WHERE memory_key = m.key) AS sourceMessageScope`;
function normalizeLifecycleStatus(value) {
    return value === 'superseded' || value === 'archived' ? value : 'active';
}
function normalizeMemoryTier(value, recordKind = 'atomic') {
    if (value === 'hot' || value === 'warm' || value === 'fuzzy' || value === 'deep')
        return value;
    return recordKind === 'fuzzy' ? 'fuzzy' : 'hot';
}
function normalizeRecordKind(value) {
    return value === 'fuzzy' ? 'fuzzy' : 'atomic';
}
function normalizeSynthesisMode(value) {
    return value === 'extractive' || value === 'llm' ? value : undefined;
}
function normalizeTags(values) {
    if (!values?.length)
        return [];
    const seen = new Set();
    const out = [];
    for (const raw of values) {
        const clean = String(raw).trim().toLowerCase();
        if (!clean || seen.has(clean))
            continue;
        seen.add(clean);
        out.push(clean);
    }
    return out;
}
function parseJsonStringArray(raw) {
    if (!raw)
        return [];
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed))
            return [];
        return parsed.filter((item) => typeof item === 'string' && item.length > 0);
    }
    catch {
        return [];
    }
}
function normalizeIsoTimestamp(value, field) {
    if (value === undefined)
        return null;
    const trimmed = value.trim();
    if (!trimmed)
        return null;
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms))
        throw new InputError(`${field} must be a valid ISO timestamp`);
    return new Date(ms).toISOString();
}
function record(row) {
    const { vector, sourceMessageIds, exactValues, sourceMessageScope, supersededBy, status, tier, recordKind, topic, tagsJson, synthesisMode, tierUpdatedAt, cooldownUntil, occurredAt, validUntil, fuzzyMemberCount, fuzzyTotalMemberCount, parentFuzzyIdsJson, ...fields } = row;
    const values = JSON.parse(exactValues);
    const kind = normalizeRecordKind(recordKind);
    const resolvedTier = normalizeMemoryTier(tier, kind);
    const cleanTopic = typeof topic === 'string' ? topic.trim() : '';
    const tags = parseJsonStringArray(tagsJson);
    const mode = normalizeSynthesisMode(synthesisMode);
    const parentFuzzyIds = parseJsonStringArray(parentFuzzyIdsJson);
    return {
        ...fields,
        status: normalizeLifecycleStatus(status),
        tier: resolvedTier,
        recordKind: kind,
        ...(cleanTopic ? { topic: cleanTopic } : {}),
        ...(tags.length ? { tags } : {}),
        ...(mode ? { synthesisMode: mode } : {}),
        ...(tierUpdatedAt ? { tierUpdatedAt } : {}),
        ...(cooldownUntil ? { cooldownUntil } : {}),
        ...(occurredAt ? { occurredAt } : {}),
        ...(validUntil ? { validUntil } : {}),
        ...(kind === 'fuzzy' ? {
            fuzzyMemberCount: Number(fuzzyMemberCount ?? 0),
            fuzzyTotalMemberCount: Number(fuzzyTotalMemberCount ?? 0),
        } : {}),
        ...(parentFuzzyIds.length ? { parentFuzzyIds } : {}),
        ...(supersededBy ? { supersededBy } : {}),
        sourceMessageIds: JSON.parse(sourceMessageIds),
        ...(values.length ? { exactValues: values } : {}),
        ...(sourceMessageScope ? { sourceMessageScope } : {}),
    };
}
function ensureColumn(db, table, column, definition) {
    const cols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(col => col.name));
    if (cols.has(column))
        return;
    try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
    catch (error) {
        if (!(error instanceof Error) || !/duplicate column name/i.test(error.message))
            throw error;
    }
}
const USAGE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS memory_usage (
  memory_key INTEGER PRIMARY KEY REFERENCES memory_records(key) ON DELETE CASCADE,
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
)`;
const HIERARCHY_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS memory_clusters (
  cluster_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  name TEXT NOT NULL,
  keywords_json TEXT NOT NULL DEFAULT '[]',
  centroid_vector TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (namespace, cluster_id)
);
CREATE TABLE IF NOT EXISTS memory_fuzzy_members (
  fuzzy_key INTEGER NOT NULL REFERENCES memory_records(key) ON DELETE CASCADE,
  member_key INTEGER NOT NULL REFERENCES memory_records(key) ON DELETE CASCADE,
  member_state TEXT NOT NULL DEFAULT 'folded',
  added_at TEXT NOT NULL,
  promoted_at TEXT,
  PRIMARY KEY (fuzzy_key, member_key)
);
CREATE INDEX IF NOT EXISTS idx_fuzzy_members_member ON memory_fuzzy_members (member_key, member_state);
CREATE INDEX IF NOT EXISTS idx_fuzzy_members_fuzzy ON memory_fuzzy_members (fuzzy_key, member_state);
`;
function ensureUsageSchema(db) {
    db.exec(USAGE_TABLE_SQL);
    ensureColumn(db, 'memory_usage', 'helpful_count', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn(db, 'memory_usage', 'ineffective_count', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn(db, 'memory_usage', 'conflict_count', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn(db, 'memory_usage', 'last_feedback_at', 'TEXT');
}
function ensureRecordLifecycleSchema(db) {
    ensureColumn(db, 'memory_records', 'status', "TEXT NOT NULL DEFAULT 'active'");
    ensureColumn(db, 'memory_records', 'superseded_by', 'TEXT');
}
function ensureHierarchySchema(db) {
    ensureColumn(db, 'memory_records', 'tier', "TEXT NOT NULL DEFAULT 'hot'");
    ensureColumn(db, 'memory_records', 'record_kind', "TEXT NOT NULL DEFAULT 'atomic'");
    ensureColumn(db, 'memory_records', 'topic', "TEXT NOT NULL DEFAULT ''");
    ensureColumn(db, 'memory_records', 'tags_json', "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn(db, 'memory_records', 'synthesis_mode', 'TEXT');
    ensureColumn(db, 'memory_records', 'tier_updated_at', 'TEXT');
    ensureColumn(db, 'memory_records', 'cooldown_until', 'TEXT');
    ensureColumn(db, 'memory_records', 'creation_token', 'TEXT');
    db.exec(HIERARCHY_TABLES_SQL);
    db.exec('CREATE INDEX IF NOT EXISTS idx_memory_records_tier_topic ON memory_records (namespace, status, tier, topic)');
}
function ensureTemporalSchema(db) {
    ensureColumn(db, 'memory_records', 'occurred_at', 'TEXT');
    ensureColumn(db, 'memory_records', 'valid_until', 'TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_memory_records_occurred ON memory_records (namespace, status, occurred_at)');
}
function buildFtsText(content, topic, tags) {
    if (!topic && !tags.length)
        return content;
    return [content, topic, ...tags].filter(Boolean).join(' ');
}
function normalized(values) {
    const vector = Array.from(values);
    let scale = 0;
    for (const value of vector) {
        if (!Number.isFinite(value))
            throw new InputError('embedding must contain finite numbers');
        scale = Math.max(scale, Math.abs(value));
    }
    if (scale === 0) {
        throw new InputError('embedding must be a non-zero vector of finite numbers');
    }
    const scaled = vector.map(value => value / scale);
    const norm = Math.sqrt(scaled.reduce((sum, value) => sum + value ** 2, 0));
    return scaled.map(value => value / norm);
}
export function defaultMemoryDbPath(root) {
    return resolveEvolveStorage(root, ['memory.db'], join(resolve(root), LEGACY_AGENT_MEMORY_DIR, 'memory.db'));
}
export class MemoryStore {
    db;
    filePath;
    namespace;
    embed;
    readOnly;
    tableNames;
    columnCache = new Map();
    closed = false;
    constructor(path, options = {}) {
        this.namespace = requireText(options.namespace ?? 'default', 'namespace');
        this.embed = options.embed;
        this.readOnly = Boolean(options.readOnly);
        const file = path === ':memory:' ? path : resolve(path);
        this.filePath = file;
        if (this.readOnly && file !== ':memory:') {
            if (!existsSync(file))
                return;
            this.db = openDb(file, true);
            return;
        }
        if (file !== ':memory:')
            mkdirSync(dirname(file), { recursive: true });
        this.db = openDb(file);
        try {
            this.db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS memory_records (
          key INTEGER PRIMARY KEY,
          namespace TEXT NOT NULL,
          id TEXT NOT NULL,
          content TEXT NOT NULL,
          type TEXT NOT NULL,
          scene TEXT NOT NULL,
          session TEXT NOT NULL,
          priority INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          superseded_by TEXT,
          source_ids TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          version INTEGER NOT NULL,
          vector TEXT,
          dimensions INTEGER,
          UNIQUE (namespace, id)
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(tokens, tokenize='unicode61');
        CREATE TABLE IF NOT EXISTS memory_sources (
          memory_key INTEGER PRIMARY KEY REFERENCES memory_records(key) ON DELETE CASCADE,
          messages TEXT NOT NULL,
          scope TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS memory_literals (
          memory_key INTEGER NOT NULL REFERENCES memory_records(key) ON DELETE CASCADE,
          value TEXT NOT NULL,
          PRIMARY KEY (memory_key, value)
        );
        CREATE INDEX IF NOT EXISTS memory_literals_value ON memory_literals (value, memory_key);
        CREATE TABLE IF NOT EXISTS memory_extraction_offsets (
          namespace TEXT NOT NULL,
          source TEXT NOT NULL,
          session TEXT NOT NULL,
          offset INTEGER NOT NULL,
          PRIMARY KEY (namespace, source, session)
        );
        CREATE TABLE IF NOT EXISTS memory_history (
          key INTEGER PRIMARY KEY,
          namespace TEXT NOT NULL,
          id TEXT NOT NULL,
          version INTEGER NOT NULL,
          content TEXT NOT NULL,
          type TEXT NOT NULL,
          scene TEXT NOT NULL,
          session TEXT NOT NULL,
          priority INTEGER NOT NULL,
          source_ids TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          archived_at TEXT NOT NULL,
          reason TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS memory_history_record ON memory_history (namespace, id, key);
        ${USAGE_TABLE_SQL};
      `);
            ensureRecordLifecycleSchema(this.db);
            ensureUsageSchema(this.db);
            ensureHierarchySchema(this.db);
            ensureTemporalSchema(this.db);
            ensureMemoryGraphSchema(this.db);
            ensureObservationsSchema(this.db);
        }
        catch (error) {
            this.db.close();
            throw error;
        }
    }
    writableDb() {
        if (this.readOnly || !this.db)
            throw new InputError('Memory store is opened read-only');
        return this.db;
    }
    hasTables(...names) {
        if (!this.db)
            return false;
        if (!this.readOnly)
            return true;
        if (!this.tableNames) {
            const rows = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
            this.tableNames = new Set(rows.map(row => row.name));
        }
        return names.every(name => this.tableNames.has(name));
    }
    tableColumns(table) {
        if (!this.db)
            return new Set();
        let cols = this.columnCache.get(table);
        if (!cols) {
            if (!this.hasTables(table)) {
                cols = new Set();
            }
            else {
                const rows = this.db.prepare(`PRAGMA table_info(${table})`).all();
                cols = new Set(rows.map(row => row.name));
            }
            this.columnCache.set(table, cols);
        }
        return cols;
    }
    get selectRecordFields() {
        const cols = this.tableColumns('memory_records');
        const hasMembers = this.hasTables('memory_fuzzy_members');
        const statusExpr = cols.has('status') ? 'm.status AS status' : "'active' AS status";
        const supersededExpr = cols.has('superseded_by') ? 'm.superseded_by AS supersededBy' : 'NULL AS supersededBy';
        const tierExpr = cols.has('tier') ? 'm.tier AS tier' : "'hot' AS tier";
        const recordKindExpr = cols.has('record_kind') ? 'm.record_kind AS recordKind' : "'atomic' AS recordKind";
        const topicExpr = cols.has('topic') ? 'm.topic AS topic' : "'' AS topic";
        const tagsExpr = cols.has('tags_json') ? 'm.tags_json AS tagsJson' : "'[]' AS tagsJson";
        const synthExpr = cols.has('synthesis_mode') ? 'm.synthesis_mode AS synthesisMode' : 'NULL AS synthesisMode';
        const tierUpdatedExpr = cols.has('tier_updated_at') ? 'm.tier_updated_at AS tierUpdatedAt' : 'NULL AS tierUpdatedAt';
        const cooldownExpr = cols.has('cooldown_until') ? 'm.cooldown_until AS cooldownUntil' : 'NULL AS cooldownUntil';
        const occurredExpr = cols.has('occurred_at') ? 'm.occurred_at AS occurredAt' : 'NULL AS occurredAt';
        const validUntilExpr = cols.has('valid_until') ? 'm.valid_until AS validUntil' : 'NULL AS validUntil';
        const fuzzyCountExpr = hasMembers
            ? `(SELECT count(*) FROM memory_fuzzy_members fm JOIN memory_records mr ON mr.key = fm.member_key WHERE fm.fuzzy_key = m.key AND fm.member_state = 'folded' ${cols.has('status') ? "AND mr.status = 'active'" : ''}) AS fuzzyMemberCount`
            : '0 AS fuzzyMemberCount';
        const fuzzyTotalExpr = hasMembers
            ? `(SELECT count(*) FROM memory_fuzzy_members fm WHERE fm.fuzzy_key = m.key AND fm.member_state != 'detached') AS fuzzyTotalMemberCount`
            : '0 AS fuzzyTotalMemberCount';
        const parentFuzzyExpr = hasMembers
            ? `(SELECT json_group_array(fid) FROM (SELECT pf.id AS fid FROM memory_fuzzy_members fm JOIN memory_records pf ON pf.key = fm.fuzzy_key WHERE fm.member_key = m.key AND fm.member_state != 'detached' ${cols.has('status') ? "AND pf.status = 'active'" : ''} ORDER BY pf.id)) AS parentFuzzyIdsJson`
            : "'[]' AS parentFuzzyIdsJson";
        return `${baseRecordFields}, ${statusExpr}, ${supersededExpr}, ${tierExpr}, ${recordKindExpr}, ${topicExpr}, ${tagsExpr}, ${synthExpr}, ${tierUpdatedExpr}, ${cooldownExpr}, ${occurredExpr}, ${validUntilExpr}, ${fuzzyCountExpr}, ${fuzzyTotalExpr}, ${parentFuzzyExpr}`;
    }
    close() {
        if (this.closed)
            return;
        this.closed = true;
        this.db?.close();
    }
    async put(input) {
        return (await this.putMany([input]))[0];
    }
    async create(input) {
        const id = requireText(input.id ?? randomUUID(), 'id');
        const db = this.writableDb();
        return (await this.writeMany([{ ...input, id }], () => {
            if (db.prepare('SELECT 1 FROM memory_records WHERE namespace = ? AND id = ?').get(this.namespace, id)) {
                throw new InputError(`Knowledge record already exists: ${id}`);
            }
            return true;
        }))[0];
    }
    async update(id, patch) {
        id = requireText(id, 'id');
        const db = this.writableDb();
        const select = db.prepare(`SELECT ${this.selectRecordFields}, m.vector, m.key AS memoryKey, s.messages AS sourceMessages
      FROM memory_records m LEFT JOIN memory_sources s ON m.key = s.memory_key WHERE m.namespace = ? AND m.id = ?`);
        const stored = select.get(this.namespace, id);
        if (!stored)
            return undefined;
        const snapshot = JSON.stringify(stored);
        const { memoryKey, sourceMessages, ...row } = stored;
        const current = record(row);
        const preserveSources = patch.sourceMessageIds === undefined;
        const evidence = preserveSources && sourceMessages !== null && current.sourceMessageScope
            ? { messages: JSON.parse(sourceMessages), scope: current.sourceMessageScope }
            : undefined;
        const definedPatch = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
        const contentChanged = definedPatch.content !== undefined && definedPatch.content !== current.content;
        const embedding = definedPatch.embedding ?? (!contentChanged && typeof stored.vector === 'string'
            ? JSON.parse(stored.vector) : undefined);
        const exactValues = contentChanged || !preserveSources
            ? exactMemoryValues(definedPatch.content ?? current.content)
            : current.exactValues ?? exactMemoryValues(current.content);
        const updated = await this.writeMany([{
                ...current, ...definedPatch, id, embedding, exactValues, ...(evidence ? { evidence } : {}),
            }], () => {
            // 异步 embedding 期间，其他连接可能更新、删除或重建这条记录。
            const latest = select.get(this.namespace, id);
            if (!latest)
                return false;
            if (JSON.stringify(latest) !== snapshot)
                throw new InputError(`Memory record changed during update; retry: ${id}`);
            return true;
        });
        return updated?.[0];
    }
    async putMany(inputs) {
        return (await this.writeMany(inputs));
    }
    /**
     * 精确按 ID 读取单条记录（不执行前缀回退、不记录使用轨迹），供并发校验与重读使用。
     */
    getExact(id) {
        if (!this.hasTables('memory_records', 'memory_literals', 'memory_sources'))
            return undefined;
        const row = this.db.prepare(`SELECT ${this.selectRecordFields} FROM memory_records m WHERE namespace = ? AND id = ?`)
            .get(this.namespace, id);
        return row ? record(row) : undefined;
    }
    /**
     * 精确按 ID 读取活跃模糊记录及其提交守卫快照（不做前缀回退），包含创建令牌与当前活跃 folded 成员集合。
     */
    getFuzzyCommitSnapshot(fuzzyId) {
        if (!this.hasTables('memory_records', 'memory_literals', 'memory_sources'))
            return undefined;
        const cols = this.tableColumns('memory_records');
        const tokenExpr = cols.has('creation_token') ? 'm.creation_token AS creationToken' : 'NULL AS creationToken';
        const row = this.db.prepare(`SELECT ${this.selectRecordFields}, m.key AS memoryKey, ${tokenExpr}
       FROM memory_records m WHERE m.namespace = ? AND m.id = ?`).get(this.namespace, fuzzyId);
        if (!row)
            return undefined;
        const { memoryKey, creationToken, ...recordRow } = row;
        const rec = record(recordRow);
        if (rec.status !== 'active' || rec.recordKind !== 'fuzzy')
            return undefined;
        const foldedMemberIds = this.hasTables('memory_fuzzy_members')
            ? this.db.prepare(`
          SELECT m.id AS memberId
          FROM memory_fuzzy_members fm
          JOIN memory_records m ON m.key = fm.member_key
          WHERE fm.fuzzy_key = ? AND fm.member_state = 'folded' ${cols.has('status') ? "AND m.status = 'active'" : ''} AND m.record_kind = 'atomic'
          ORDER BY m.id ASC
        `).all(memoryKey).map(item => item.memberId)
            : [];
        return {
            record: rec,
            foldedMemberIds,
            expectedFuzzy: {
                id: rec.id,
                version: rec.version,
                content: rec.content,
                topic: rec.topic ?? '',
                tags: rec.tags ?? [],
                createdAt: rec.createdAt,
                creationToken: creationToken ?? null,
                foldedMemberIds,
            },
        };
    }
    /**
     * 在单一 SQLite 写事务内完成模糊记忆提交前的乐观并发校验、模糊记录写入、成员折叠与簇元数据更新。
     * 避免异步 LLM/embedding 等待期间的并发删除被复活、同 ID 替换覆盖、分类编辑丢失或成员并发变动导致旧摘要漏成员。
     */
    async commitFuzzyConsolidation(input) {
        let failureReason;
        let changedMemberIds = [];
        const normalizedFuzzyId = typeof input.fuzzyInput.id === 'string'
            ? input.fuzzyInput.id.trim()
            : undefined;
        const saved = await this.writeMany([input.fuzzyInput], (db) => {
            if (input.expectNewFuzzy && normalizedFuzzyId) {
                const existing = db.prepare('SELECT status FROM memory_records WHERE namespace = ? AND id = ?').get(this.namespace, normalizedFuzzyId);
                // 仅拒绝并发创建/已存在的活跃同 ID 记录；已归档的同 ID 模糊壳允许同一簇再次变冷时重新成簇激活。
                if (existing && existing.status === 'active') {
                    failureReason = 'fuzzy_missing_or_changed';
                    return false;
                }
            }
            if (input.expectedFuzzy) {
                const latestFuzzy = db.prepare(`SELECT key, status, record_kind AS recordKind, version, content, topic,
              tags_json AS tagsJson, created_at AS createdAt, creation_token AS creationToken
             FROM memory_records WHERE namespace = ? AND id = ?`).get(this.namespace, input.expectedFuzzy.id);
                const expectedTagsJson = JSON.stringify(normalizeTags(input.expectedFuzzy.tags));
                const latestTagsJson = JSON.stringify(parseJsonStringArray(latestFuzzy?.tagsJson));
                const expectedToken = input.expectedFuzzy.creationToken ?? null;
                const latestToken = latestFuzzy?.creationToken ?? null;
                if (!latestFuzzy
                    || latestFuzzy.status !== 'active'
                    || normalizeRecordKind(latestFuzzy.recordKind) !== 'fuzzy'
                    || latestFuzzy.createdAt !== input.expectedFuzzy.createdAt
                    || latestToken !== expectedToken) {
                    failureReason = 'fuzzy_missing_or_changed';
                    return false;
                }
                if (input.expectedFuzzy.foldedMemberIds !== undefined) {
                    const currentFoldedIds = db.prepare(`
              SELECT m.id AS memberId
              FROM memory_fuzzy_members fm
              JOIN memory_records m ON m.key = fm.member_key
              WHERE fm.fuzzy_key = ? AND fm.member_state = 'folded' AND m.status = 'active' AND m.record_kind = 'atomic'
            `).all(latestFuzzy.key).map(item => item.memberId);
                    const currentFoldedSet = new Set(currentFoldedIds);
                    const expectedFoldedSet = new Set(input.expectedFuzzy.foldedMemberIds);
                    if (currentFoldedSet.size !== expectedFoldedSet.size
                        || [...expectedFoldedSet].some(id => !currentFoldedSet.has(id))) {
                        failureReason = 'fuzzy_membership_changed';
                        return false;
                    }
                }
                if (Number(latestFuzzy.version) !== input.expectedFuzzy.version
                    || latestFuzzy.content !== input.expectedFuzzy.content
                    || (latestFuzzy.topic ?? '').trim() !== input.expectedFuzzy.topic.trim()
                    || latestTagsJson !== expectedTagsJson) {
                    failureReason = 'fuzzy_missing_or_changed';
                    return false;
                }
            }
            const selectMember = db.prepare(`SELECT status, record_kind AS recordKind, tier, topic, cooldown_until AS cooldownUntil, version, content
           FROM memory_records WHERE namespace = ? AND id = ?`);
            const changed = [];
            for (const expected of input.expectedMembers) {
                const latest = selectMember.get(this.namespace, expected.id);
                const latestCooldown = latest?.cooldownUntil ?? undefined;
                const topicMismatch = expected.topic !== undefined
                    && (latest?.topic ?? '').trim() !== expected.topic.trim();
                if (!latest
                    || latest.status !== 'active'
                    || normalizeRecordKind(latest.recordKind) !== 'atomic'
                    || Number(latest.version) !== expected.version
                    || latest.content !== expected.content
                    || normalizeMemoryTier(latest.tier, 'atomic') !== expected.tier
                    || topicMismatch
                    || latestCooldown !== (expected.cooldownUntil ?? undefined)) {
                    changed.push(expected.id);
                }
            }
            if (changed.length > 0) {
                failureReason = 'members_changed';
                changedMemberIds = changed;
                return false;
            }
            return true;
        }, (db, records) => {
            const fuzzyRecord = records[0];
            if (!fuzzyRecord)
                return;
            if (input.linkMemberIds?.length) {
                this.linkFuzzyMembersInDb(db, fuzzyRecord.id, input.linkMemberIds, {
                    foldMembers: input.foldMembers !== false,
                    now: input.now,
                    exactIdsOnly: true,
                });
            }
            if (input.cluster) {
                this.upsertClusterInDb(db, { ...input.cluster, now: input.now });
            }
        });
        if (!saved?.[0]) {
            return {
                committed: false,
                reason: failureReason,
                ...(changedMemberIds.length ? { changedMemberIds } : {}),
            };
        }
        return { committed: true, record: saved[0] };
    }
    async writeMany(inputs, advance, afterWrite) {
        const db = this.writableDb();
        const prepared = await Promise.all(inputs.map(async (input) => {
            const content = requireText(input.content, 'content');
            const priority = input.priority ?? 50;
            if (!Number.isInteger(priority) || priority < -1 || priority > 100) {
                throw new InputError('priority must be an integer between -1 and 100');
            }
            const status = normalizeLifecycleStatus(input.status);
            const recordKind = normalizeRecordKind(input.recordKind);
            const tier = normalizeMemoryTier(input.tier, recordKind);
            const topic = (input.topic ?? '').trim();
            const tags = normalizeTags(input.tags);
            const tagsJson = JSON.stringify(tags);
            const synthesisMode = normalizeSynthesisMode(input.synthesisMode) ?? null;
            const cooldownUntil = input.cooldownUntil?.trim() ? input.cooldownUntil.trim() : null;
            const supersededBy = input.supersededBy ? requireText(input.supersededBy, 'supersededBy') : null;
            const occurredAt = normalizeIsoTimestamp(input.occurredAt, 'occurredAt');
            const hasExplicitOccurredAt = occurredAt !== null;
            const validUntil = normalizeIsoTimestamp(input.validUntil, 'validUntil');
            const hasExplicitValidUntil = validUntil !== null;
            const embedding = input.embedding ?? await this.embed?.(content);
            return {
                id: requireText(input.id ?? randomUUID(), 'id'), content, priority, status, supersededBy,
                recordKind, tier, topic, tags, tagsJson, synthesisMode, cooldownUntil,
                occurredAt, hasExplicitOccurredAt, validUntil, hasExplicitValidUntil,
                type: requireText(input.type ?? (recordKind === 'fuzzy' ? 'fuzzy_summary' : 'episodic'), 'type'),
                scene: input.scene ?? '', session: input.session ?? '',
                sourceIds: JSON.stringify(input.sourceMessageIds ?? []),
                evidence: input.evidence,
                exactValues: new Set(input.exactValues ?? (input.evidence?.messages ?? [{ content }]).flatMap(message => exactMemoryValues(message.content))),
                vector: embedding === undefined ? null : normalized(embedding),
            };
        }));
        const now = new Date().toISOString();
        return transaction(db, () => {
            if (advance && !advance(db))
                return undefined;
            const saved = prepared.map(input => {
                const effectiveOccurredAt = input.occurredAt ?? now;
                const effectiveValidUntil = input.validUntil ?? (input.status === 'superseded' ? now : null);
                // 覆盖前保留旧版本正文，仅在内容性字段变化时归档（重新嵌入不产生历史）。
                this.archive(db, input.id, now, 'update', `AND (content, type, scene, session, priority, source_ids, status, superseded_by) IS NOT (?, ?, ?, ?, ?, ?, ?, ?)`, [input.content, input.type, input.scene, input.session, input.priority, input.sourceIds, input.status, input.supersededBy]);
                const row = db.prepare(`
        INSERT INTO memory_records (
          namespace, id, content, type, scene, session, priority, status, superseded_by,
          tier, record_kind, topic, tags_json, synthesis_mode, tier_updated_at, cooldown_until,
          occurred_at, valid_until,
          creation_token, source_ids, created_at, updated_at, version, vector, dimensions
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT (namespace, id) DO UPDATE SET
          content=excluded.content, type=excluded.type, scene=excluded.scene, session=excluded.session,
          priority=excluded.priority, status=excluded.status, superseded_by=excluded.superseded_by,
          tier=excluded.tier, record_kind=excluded.record_kind, topic=excluded.topic,
          tags_json=excluded.tags_json, synthesis_mode=excluded.synthesis_mode,
          tier_updated_at=CASE WHEN memory_records.tier != excluded.tier THEN excluded.tier_updated_at ELSE COALESCE(memory_records.tier_updated_at, excluded.tier_updated_at) END,
          cooldown_until=excluded.cooldown_until,
          occurred_at=CASE WHEN ? = 1 THEN excluded.occurred_at ELSE COALESCE(memory_records.occurred_at, excluded.occurred_at) END,
          valid_until=CASE WHEN excluded.status = 'active' AND ? = 0 THEN NULL ELSE COALESCE(excluded.valid_until, memory_records.valid_until) END,
          creation_token=CASE WHEN memory_records.status != 'active' AND excluded.status = 'active' THEN excluded.creation_token ELSE memory_records.creation_token END,
          created_at=CASE WHEN memory_records.status != 'active' AND excluded.status = 'active' THEN excluded.created_at ELSE memory_records.created_at END,
          source_ids=excluded.source_ids, updated_at=excluded.updated_at,
          version=memory_records.version+1, vector=excluded.vector, dimensions=excluded.dimensions
        WHERE (memory_records.content, memory_records.type, memory_records.scene, memory_records.session,
          memory_records.priority, memory_records.status, memory_records.superseded_by,
          memory_records.tier, memory_records.record_kind, memory_records.topic, memory_records.tags_json,
          memory_records.synthesis_mode, memory_records.cooldown_until, memory_records.source_ids, memory_records.vector)
          IS NOT (excluded.content, excluded.type, excluded.scene, excluded.session,
          excluded.priority, excluded.status, excluded.superseded_by,
          excluded.tier, excluded.record_kind, excluded.topic, excluded.tags_json,
          excluded.synthesis_mode, excluded.cooldown_until, excluded.source_ids, excluded.vector)
          OR (? = 1 AND memory_records.occurred_at IS NOT excluded.occurred_at)
          OR (? = 1 AND memory_records.valid_until IS NOT excluded.valid_until)
        RETURNING key
      `).get(this.namespace, input.id, input.content, input.type, input.scene, input.session, input.priority, input.status, input.supersededBy, input.tier, input.recordKind, input.topic, input.tagsJson, input.synthesisMode, now, input.cooldownUntil, effectiveOccurredAt, effectiveValidUntil, randomUUID(), input.sourceIds, now, now, input.vector && JSON.stringify(input.vector), input.vector?.length ?? null, input.hasExplicitOccurredAt ? 1 : 0, input.hasExplicitValidUntil ? 1 : 0, input.hasExplicitOccurredAt ? 1 : 0, input.hasExplicitValidUntil ? 1 : 0);
                const key = row?.key ?? db.prepare('SELECT key FROM memory_records WHERE namespace = ? AND id = ?')
                    .get(this.namespace, input.id)?.key;
                if (typeof key === 'number' && input.evidence) {
                    const snapshots = input.evidence.messages.map(({ id, role, timestamp, content, location }) => ({
                        id, role, timestamp, content, ...(location && { location }),
                    }));
                    db.prepare(`INSERT INTO memory_sources (memory_key, messages, scope) VALUES (?, ?, ?)
          ON CONFLICT (memory_key) DO UPDATE SET messages = excluded.messages, scope = excluded.scope`)
                        .run(key, JSON.stringify(snapshots), input.evidence.scope);
                }
                else if (row) {
                    db.prepare('DELETE FROM memory_sources WHERE memory_key = ?').run(Number(row.key));
                }
                if (typeof key === 'number') {
                    db.prepare('DELETE FROM memory_literals WHERE memory_key = ?').run(key);
                    const insert = db.prepare('INSERT INTO memory_literals (memory_key, value) VALUES (?, ?)');
                    for (const value of input.exactValues)
                        insert.run(key, value);
                    db.prepare('DELETE FROM memory_fts WHERE rowid = ?').run(key);
                    db.prepare('INSERT INTO memory_fts(rowid, tokens) VALUES (?, ?)').run(key, tokenizeForFts(buildFtsText(input.content, input.topic, input.tags)));
                    db.prepare(`INSERT INTO memory_usage (memory_key, content_hash, content_changed_at) VALUES (?, ?, ?)
          ON CONFLICT (memory_key) DO UPDATE SET
            content_hash = excluded.content_hash,
            content_changed_at = CASE
              WHEN memory_usage.content_hash != excluded.content_hash THEN excluded.content_changed_at
              ELSE memory_usage.content_changed_at
            END`).run(key, computeUsageContentHash(input.content), now);
                    if (input.status === 'active') {
                        indexMemoryGraphRecord(db, {
                            namespace: this.namespace,
                            memoryKey: key,
                            recordId: input.id,
                            type: input.type,
                            session: input.session,
                            content: input.content,
                            topic: input.topic,
                            tags: input.tags,
                            exactValues: [...input.exactValues],
                            occurredAt: effectiveOccurredAt,
                            supersededBy: input.supersededBy,
                            now,
                        });
                    }
                    else if (input.supersededBy) {
                        indexMemoryGraphRecord(db, {
                            namespace: this.namespace,
                            memoryKey: key,
                            recordId: input.id,
                            type: input.type,
                            session: input.session,
                            content: input.content,
                            topic: input.topic,
                            tags: input.tags,
                            exactValues: [...input.exactValues],
                            occurredAt: effectiveOccurredAt,
                            supersededBy: input.supersededBy,
                            now,
                        });
                    }
                }
                return this.get(input.id, { trackUsage: false });
            });
            afterWrite?.(db, saved);
            return saved;
        });
    }
    warnUsageFailure(error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/readonly|EROFS|EACCES/i.test(message))
            return;
        console.warn(`[evolve:memory] Usage tracking write failed: ${message}`);
    }
    withUsageWriter(run) {
        if (this.filePath === ':memory:') {
            if (this.readOnly || !this.db)
                return;
            try {
                run(this.db);
            }
            catch (error) {
                this.warnUsageFailure(error);
            }
            return;
        }
        if (!this.readOnly && this.db) {
            try {
                run(this.db);
            }
            catch (error) {
                this.warnUsageFailure(error);
            }
            return;
        }
        if (!existsSync(this.filePath))
            return;
        let writer;
        try {
            writer = openDb(this.filePath);
            transaction(writer, () => {
                ensureRecordLifecycleSchema(writer);
                ensureUsageSchema(writer);
                ensureHierarchySchema(writer);
                run(writer);
            });
            // 只读连接可能已缓存旧结构；迁移后重新探测。
            this.columnCache.clear();
            this.tableNames = undefined;
        }
        catch (error) {
            // 只读目录或锁冲突时降级保留检索可用性，其余异常打印告警。
            this.warnUsageFailure(error);
        }
        finally {
            writer?.close();
        }
    }
    ensureUsageRow(db, id, now) {
        const row = db.prepare('SELECT key, content, updated_at FROM memory_records WHERE namespace = ? AND id = ?')
            .get(this.namespace, id);
        if (!row)
            return undefined;
        db.prepare(`INSERT OR IGNORE INTO memory_usage (memory_key, content_hash, content_changed_at) VALUES (?, ?, ?)`)
            .run(row.key, computeUsageContentHash(row.content), row.updated_at || now);
        return row.key;
    }
    reconcileFuzzyShellsInDb(db, fuzzyKeys, now, minClusterSize = 2) {
        const archivedFuzzyIds = [];
        const releasedMemberIds = [];
        const seenKeys = [...new Set(fuzzyKeys)];
        for (const fuzzyKey of seenKeys) {
            const fuzzyRow = db.prepare(`SELECT key, id, status, record_kind FROM memory_records WHERE key = ? AND namespace = ?`).get(fuzzyKey, this.namespace);
            if (!fuzzyRow || fuzzyRow.record_kind !== 'fuzzy' || fuzzyRow.status !== 'active')
                continue;
            const remaining = db.prepare(`
        SELECT fm.member_key AS memberKey, m.id AS memberId
        FROM memory_fuzzy_members fm
        JOIN memory_records m ON m.key = fm.member_key
        WHERE fm.fuzzy_key = ? AND fm.member_state = 'folded' AND m.status = 'active'
      `).all(fuzzyKey);
            if (remaining.length >= minClusterSize)
                continue;
            // 剩余折叠成员不足最小成簇数：归档该模糊壳，并安全检查多归属成员是否仍被其他活跃模糊记忆承载。
            db.prepare(`UPDATE memory_records SET status = 'archived', updated_at = ? WHERE key = ?`).run(now, fuzzyKey);
            archivedFuzzyIds.push(fuzzyRow.id);
            for (const item of remaining) {
                db.prepare(`UPDATE memory_fuzzy_members SET member_state = 'detached' WHERE fuzzy_key = ? AND member_key = ?`)
                    .run(fuzzyKey, item.memberKey);
                const stillFoldedElsewhere = db.prepare(`
          SELECT 1
          FROM memory_fuzzy_members fm
          JOIN memory_records pf ON pf.key = fm.fuzzy_key
          WHERE fm.member_key = ? AND fm.member_state = 'folded' AND pf.status = 'active'
          LIMIT 1
        `).get(item.memberKey);
                if (!stillFoldedElsewhere) {
                    db.prepare(`UPDATE memory_records SET tier = 'warm', tier_updated_at = ? WHERE key = ? AND tier = 'deep'`)
                        .run(now, item.memberKey);
                    releasedMemberIds.push(item.memberId);
                }
            }
        }
        return { archivedFuzzyIds, releasedMemberIds };
    }
    applyPromotionInDb(db, id, reason, now, minClusterSize = 2) {
        const row = db.prepare(`
      SELECT m.key, m.id, m.tier, m.record_kind AS recordKind, m.status,
        COALESCE(u.read_count, 0) AS readCount,
        COALESCE(u.helpful_count, 0) AS helpfulCount
      FROM memory_records m
      LEFT JOIN memory_usage u ON u.memory_key = m.key
      WHERE m.namespace = ? AND m.id = ?
    `).get(this.namespace, id);
        if (!row || row.recordKind !== 'atomic' || row.status !== 'active')
            return undefined;
        const fromTier = normalizeMemoryTier(row.tier, 'atomic');
        const nowMs = Date.parse(now);
        const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
        const cooldownUntil = computeTierCooldownUntil(effectiveNowMs);
        if (fromTier === 'deep') {
            const parentRows = db.prepare(`
        SELECT fm.fuzzy_key AS fuzzyKey, pf.id AS fuzzyId
        FROM memory_fuzzy_members fm
        JOIN memory_records pf ON pf.key = fm.fuzzy_key
        WHERE fm.member_key = ? AND fm.member_state = 'folded'
      `).all(row.key);
            db.prepare(`UPDATE memory_records SET tier = 'warm', tier_updated_at = ?, cooldown_until = ? WHERE key = ?`)
                .run(now, cooldownUntil, row.key);
            db.prepare(`UPDATE memory_fuzzy_members SET member_state = 'promoted', promoted_at = ? WHERE member_key = ? AND member_state = 'folded'`)
                .run(now, row.key);
            const { archivedFuzzyIds, releasedMemberIds } = this.reconcileFuzzyShellsInDb(db, parentRows.map(item => item.fuzzyKey), now, minClusterSize);
            return {
                id: row.id,
                fromTier: 'deep',
                toTier: 'warm',
                reason,
                parentFuzzyIds: parentRows.map(item => item.fuzzyId),
                archivedFuzzyIds,
                releasedMemberIds,
            };
        }
        if (fromTier === 'warm' && (reason === 'feedback' || row.readCount >= DEFAULT_TIER_CONFIG.hotReadThreshold || row.helpfulCount > 0)) {
            db.prepare(`UPDATE memory_records SET tier = 'hot', tier_updated_at = ?, cooldown_until = ? WHERE key = ?`)
                .run(now, cooldownUntil, row.key);
            return {
                id: row.id,
                fromTier: 'warm',
                toTier: 'hot',
                reason,
                parentFuzzyIds: [],
                archivedFuzzyIds: [],
                releasedMemberIds: [],
            };
        }
        if (fromTier === 'hot') {
            // 活跃热记忆在被显式读取或收到正向反馈时续期冷却保护，避免刚使用就被降温，且不缩短已有更晚保护期。
            db.prepare(`UPDATE memory_records SET cooldown_until = MAX(COALESCE(cooldown_until, ''), ?) WHERE key = ?`)
                .run(cooldownUntil, row.key);
        }
        return undefined;
    }
    recordHits(ids, now = new Date().toISOString()) {
        const unique = [...new Set(ids.filter(Boolean))];
        if (!unique.length)
            return;
        this.withUsageWriter(db => {
            const update = db.prepare('UPDATE memory_usage SET search_hits = search_hits + 1, last_hit_at = ? WHERE memory_key = ?');
            for (const id of unique) {
                const key = this.ensureUsageRow(db, id, now);
                if (key !== undefined)
                    update.run(now, key);
            }
        });
    }
    recordRead(id, now = new Date().toISOString()) {
        if (!id)
            return undefined;
        let promotion;
        this.withUsageWriter(db => {
            const key = this.ensureUsageRow(db, id, now);
            if (key !== undefined) {
                db.prepare('UPDATE memory_usage SET read_count = read_count + 1, last_read_at = ? WHERE memory_key = ?').run(now, key);
                promotion = this.applyPromotionInDb(db, id, 'read', now);
            }
        });
        return promotion;
    }
    recordFeedback(id, outcome, now = new Date().toISOString()) {
        if (!id)
            return undefined;
        let promotion;
        this.withUsageWriter(db => {
            const key = this.ensureUsageRow(db, id, now);
            if (key === undefined)
                return;
            if (outcome === 'not_applicable') {
                db.prepare('UPDATE memory_usage SET last_feedback_at = ? WHERE memory_key = ?').run(now, key);
                return;
            }
            const column = outcome === 'adopted' || outcome === 'helpful'
                ? 'helpful_count'
                : outcome === 'conflict'
                    ? 'conflict_count'
                    : 'ineffective_count';
            db.prepare(`UPDATE memory_usage SET ${column} = ${column} + 1, last_feedback_at = ? WHERE memory_key = ?`).run(now, key);
            if (outcome === 'adopted' || outcome === 'helpful') {
                promotion = this.applyPromotionInDb(db, id, 'feedback', now);
            }
        });
        return promotion;
    }
    getUsage(id) {
        return this.getUsageMap([id]).get(id);
    }
    getUsageMap(ids) {
        const map = new Map();
        if (!this.hasTables('memory_records'))
            return map;
        const hasUsage = this.hasTables('memory_usage');
        const usageCols = hasUsage ? this.tableColumns('memory_usage') : new Set();
        const hasFeedbackCols = usageCols.has('helpful_count') && usageCols.has('ineffective_count') && usageCols.has('conflict_count');
        const feedbackSelect = hasFeedbackCols
            ? ', u.helpful_count AS helpfulCount, u.ineffective_count AS ineffectiveCount, u.conflict_count AS conflictCount, u.last_feedback_at AS lastFeedbackAt'
            : '';
        const filter = ids?.length
            ? ` AND m.id IN (${ids.map(() => '?').join(',')})`
            : '';
        const params = ids?.length ? [this.namespace, ...ids] : [this.namespace];
        const rows = hasUsage
            ? this.db.prepare(`
          SELECT m.id, m.content, m.updated_at AS updatedAt,
            u.content_hash AS contentHash, u.content_changed_at AS contentChangedAt,
            u.search_hits AS searchHits, u.read_count AS readCount,
            u.last_hit_at AS lastHitAt, u.last_read_at AS lastReadAt${feedbackSelect}
          FROM memory_records m
          LEFT JOIN memory_usage u ON u.memory_key = m.key
          WHERE m.namespace = ?${filter}
        `).all(...params)
            : this.db.prepare(`SELECT m.id, m.content, m.updated_at AS updatedAt FROM memory_records m WHERE m.namespace = ?${filter}`)
                .all(...params);
        for (const row of rows) {
            const r = row;
            map.set(r.id, {
                contentHash: r.contentHash ?? computeUsageContentHash(r.content),
                contentChangedAt: r.contentChangedAt ?? r.updatedAt,
                searchHits: r.searchHits ?? 0,
                readCount: r.readCount ?? 0,
                ...(r.helpfulCount ? { helpfulCount: r.helpfulCount } : {}),
                ...(r.ineffectiveCount ? { ineffectiveCount: r.ineffectiveCount } : {}),
                ...(r.conflictCount ? { conflictCount: r.conflictCount } : {}),
                ...(r.lastHitAt ? { lastHitAt: r.lastHitAt } : {}),
                ...(r.lastReadAt ? { lastReadAt: r.lastReadAt } : {}),
                ...(r.lastFeedbackAt ? { lastFeedbackAt: r.lastFeedbackAt } : {}),
            });
        }
        return map;
    }
    resolveRecordKey(idOrPrefix) {
        if (!this.hasTables('memory_records'))
            return undefined;
        const cols = this.tableColumns('memory_records');
        const kindExpr = cols.has('record_kind') ? 'record_kind AS recordKind' : "'atomic' AS recordKind";
        let row = this.db.prepare(`SELECT key, id, ${kindExpr} FROM memory_records WHERE namespace = ? AND id = ?`)
            .get(this.namespace, idOrPrefix);
        if (!row && /^(?:[a-f0-9]{8,}|[0-9a-f-]{8,}|fuzzy-[a-f0-9]{6,})$/i.test(idOrPrefix)) {
            const matches = this.db.prepare(`SELECT key, id, ${kindExpr} FROM memory_records WHERE namespace = ? AND lower(id) LIKE ? ORDER BY id LIMIT 2`).all(this.namespace, `${idOrPrefix.toLowerCase()}%`);
            if (matches.length > 1)
                throw new InputError(`Ambiguous memory ID prefix: ${idOrPrefix}`);
            row = matches[0];
        }
        if (!row)
            return undefined;
        return { key: Number(row.key), id: String(row.id), recordKind: normalizeRecordKind(row.recordKind) };
    }
    get(id, options = {}) {
        if (!this.hasTables('memory_records', 'memory_literals', 'memory_sources'))
            return undefined;
        const fields = this.selectRecordFields;
        let row = this.db.prepare(`SELECT ${fields} FROM memory_records m WHERE namespace = ? AND id = ?`)
            .get(this.namespace, id);
        if (!row && /^(?:[a-f0-9]{8,}|[0-9a-f-]{8,}|fuzzy-[a-f0-9]{6,})$/i.test(id)) {
            const matches = this.db.prepare(`SELECT ${fields} FROM memory_records m WHERE namespace = ? AND lower(id) LIKE ? ORDER BY id LIMIT 2`).all(this.namespace, `${id.toLowerCase()}%`);
            if (matches.length > 1)
                throw new InputError(`Ambiguous memory ID prefix: ${id}`);
            row = matches[0];
        }
        let result = row && record(row);
        if (result && options.knowledgeReads) {
            options.knowledgeReads.recordRead({
                kind: 'memory', id: result.id, fromSearchId: options.fromSearchId,
                content: result.content, version: result.version,
            });
        }
        const shouldTrack = options.trackUsage ?? !this.readOnly;
        if (result && shouldTrack) {
            const nowIso = options.nowMs !== undefined ? new Date(options.nowMs).toISOString() : new Date().toISOString();
            const promotion = this.recordRead(result.id, nowIso);
            if (promotion) {
                options.onPromote?.(promotion);
                result = {
                    ...result,
                    tier: promotion.toTier,
                    tierUpdatedAt: nowIso,
                    cooldownUntil: computeTierCooldownUntil(options.nowMs ?? Date.parse(nowIso)),
                };
            }
        }
        return result;
    }
    getFuzzyMembers(fuzzyId, options = {}) {
        if (!this.hasTables('memory_records', 'memory_fuzzy_members'))
            return [];
        const target = this.resolveRecordKey(fuzzyId);
        if (!target)
            return [];
        const stateFilter = options.state ?? 'all';
        const stateSql = stateFilter === 'all' ? "AND fm.member_state != 'detached'" : 'AND fm.member_state = ?';
        const args = stateFilter === 'all' ? [target.key] : [target.key, stateFilter];
        const includeRecords = options.includeRecords !== false;
        const rows = this.db.prepare(`
      SELECT ${includeRecords ? `${this.selectRecordFields}, ` : ''}
        m.id AS memberId, fm.member_state AS memberState, fm.added_at AS addedAt, fm.promoted_at AS promotedAt
      FROM memory_fuzzy_members fm
      JOIN memory_records m ON m.key = fm.member_key
      WHERE fm.fuzzy_key = ? ${stateSql}
      ORDER BY CASE fm.member_state WHEN 'folded' THEN 0 WHEN 'promoted' THEN 1 ELSE 2 END, m.priority DESC, m.updated_at DESC, m.id ASC
    `).all(...args);
        return rows.map(row => {
            const { memberId, memberState, addedAt, promotedAt, ...rest } = row;
            const state = memberState === 'promoted' || memberState === 'detached' ? memberState : 'folded';
            return {
                fuzzyId: target.id,
                memberId,
                state,
                addedAt,
                ...(promotedAt ? { promotedAt } : {}),
                ...(includeRecords ? { member: record(rest) } : {}),
            };
        });
    }
    getParentFuzzyIds(memberId, state = 'all') {
        if (!this.hasTables('memory_records', 'memory_fuzzy_members'))
            return [];
        const target = this.resolveRecordKey(memberId);
        if (!target)
            return [];
        const stateSql = state === 'all' ? "AND fm.member_state != 'detached'" : 'AND fm.member_state = ?';
        const args = state === 'all' ? [target.key] : [target.key, state];
        const rows = this.db.prepare(`
      SELECT pf.id AS fuzzyId
      FROM memory_fuzzy_members fm
      JOIN memory_records pf ON pf.key = fm.fuzzy_key
      WHERE fm.member_key = ? ${stateSql} ${this.tableColumns('memory_records').has('status') ? "AND pf.status = 'active'" : ''}
      ORDER BY pf.id ASC
    `).all(...args);
        return rows.map(row => row.fuzzyId);
    }
    linkFuzzyMembersInDb(db, fuzzyId, memberIds, options = {}) {
        const resolveTarget = (idOrPrefix) => {
            const resolved = this.resolveRecordKey(idOrPrefix);
            if (!resolved)
                return undefined;
            if (options.exactIdsOnly && resolved.id !== idOrPrefix)
                return undefined;
            return resolved;
        };
        const fuzzy = resolveTarget(fuzzyId);
        if (!fuzzy)
            throw new InputError(`Fuzzy memory not found: ${fuzzyId}`);
        const now = options.now ?? new Date().toISOString();
        const foldMembers = options.foldMembers !== false;
        let linked = 0;
        const upsertEdge = db.prepare(`
      INSERT INTO memory_fuzzy_members (fuzzy_key, member_key, member_state, added_at, promoted_at)
      VALUES (?, ?, 'folded', ?, NULL)
      ON CONFLICT (fuzzy_key, member_key) DO UPDATE SET
        member_state = 'folded',
        added_at = excluded.added_at,
        promoted_at = NULL
    `);
        const foldMember = db.prepare(`
      UPDATE memory_records SET tier = 'deep', tier_updated_at = ?
      WHERE key = ? AND record_kind = 'atomic' AND status = 'active'
    `);
        for (const memberId of [...new Set(memberIds)]) {
            const member = resolveTarget(memberId);
            if (!member || member.key === fuzzy.key || member.recordKind !== 'atomic')
                continue;
            upsertEdge.run(fuzzy.key, member.key, now);
            if (foldMembers)
                foldMember.run(now, member.key);
            linked++;
        }
        return linked;
    }
    /**
     * 建立模糊记忆与底层成员的多对多关联，按需将成员下沉到 deep 层。
     */
    linkFuzzyMembers(fuzzyId, memberIds, options = {}) {
        const db = this.writableDb();
        return transaction(db, () => this.linkFuzzyMembersInDb(db, fuzzyId, memberIds, options));
    }
    setTier(id, tier, options = {}) {
        const db = this.writableDb();
        const target = this.resolveRecordKey(id);
        if (!target)
            return undefined;
        const now = options.now ?? new Date().toISOString();
        const cooldownUntil = options.cooldownDays !== undefined
            ? computeTierCooldownUntil(Date.parse(now) || Date.now(), options.cooldownDays)
            : null;
        transaction(db, () => {
            if (options.cooldownDays !== undefined) {
                db.prepare(`UPDATE memory_records SET tier = ?, tier_updated_at = ?, cooldown_until = ? WHERE key = ?`)
                    .run(tier, now, cooldownUntil, target.key);
            }
            else {
                db.prepare(`UPDATE memory_records SET tier = ?, tier_updated_at = ? WHERE key = ?`)
                    .run(tier, now, target.key);
            }
        });
        return this.get(target.id, { trackUsage: false });
    }
    updateClassification(id, input) {
        const db = this.writableDb();
        const target = this.resolveRecordKey(id);
        if (!target)
            return undefined;
        const current = db.prepare('SELECT content, topic, tags_json FROM memory_records WHERE key = ?')
            .get(target.key);
        if (!current)
            return undefined;
        const nextTopic = input.topic !== undefined ? input.topic.trim() : current.topic;
        const nextTags = input.tags !== undefined ? normalizeTags(input.tags) : parseJsonStringArray(current.tags_json);
        const nextTagsJson = JSON.stringify(nextTags);
        if (nextTopic === current.topic && nextTagsJson === current.tags_json) {
            return this.get(target.id, { trackUsage: false });
        }
        transaction(db, () => {
            db.prepare('UPDATE memory_records SET topic = ?, tags_json = ? WHERE key = ?')
                .run(nextTopic, nextTagsJson, target.key);
            db.prepare('DELETE FROM memory_fts WHERE rowid = ?').run(target.key);
            db.prepare('INSERT INTO memory_fts(rowid, tokens) VALUES (?, ?)').run(target.key, tokenizeForFts(buildFtsText(current.content, nextTopic, nextTags)));
        });
        return this.get(target.id, { trackUsage: false });
    }
    upsertClusterInDb(db, input) {
        const now = input.now ?? new Date().toISOString();
        const keywords = normalizeTags(input.keywords);
        db.prepare(`
      INSERT INTO memory_clusters (cluster_id, namespace, name, keywords_json, centroid_vector, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (namespace, cluster_id) DO UPDATE SET
        name = excluded.name,
        keywords_json = excluded.keywords_json,
        centroid_vector = COALESCE(excluded.centroid_vector, memory_clusters.centroid_vector),
        status = excluded.status,
        updated_at = excluded.updated_at
    `).run(input.id, this.namespace, input.name.trim() || input.id, JSON.stringify(keywords), input.centroidVector?.length ? JSON.stringify(normalized(input.centroidVector)) : null, input.status ?? 'active', now, now);
    }
    upsertCluster(input) {
        this.upsertClusterInDb(this.writableDb(), input);
    }
    listClusters(status = 'active') {
        if (!this.hasTables('memory_clusters'))
            return [];
        const where = status === 'all' ? 'namespace = ?' : 'namespace = ? AND status = ?';
        const args = status === 'all' ? [this.namespace] : [this.namespace, status];
        const rows = this.db.prepare(`
      SELECT cluster_id AS id, name, keywords_json AS keywordsJson, status, created_at AS createdAt, updated_at AS updatedAt
      FROM memory_clusters WHERE ${where} ORDER BY updated_at DESC, cluster_id ASC
    `).all(...args);
        return rows.map(row => ({
            id: row.id,
            name: row.name,
            keywords: parseJsonStringArray(row.keywordsJson),
            status: row.status === 'archived' ? 'archived' : 'active',
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        }));
    }
    listTopics() {
        if (!this.hasTables('memory_records'))
            return [];
        const cols = this.tableColumns('memory_records');
        if (!cols.has('topic'))
            return [];
        const rows = this.db.prepare(`
      SELECT id, tier, record_kind AS recordKind, topic, tags_json AS tagsJson
      FROM memory_records
      WHERE namespace = ? ${cols.has('status') ? "AND status = 'active'" : ''} AND topic != ''
      ORDER BY topic ASC, id ASC
    `).all(this.namespace);
        const clustersByName = new Map(this.listClusters('active').map(c => [c.name.toLowerCase(), c.keywords]));
        const buckets = new Map();
        for (const row of rows) {
            const key = row.topic.trim().toLowerCase();
            if (!key)
                continue;
            let bucket = buckets.get(key);
            if (!bucket) {
                bucket = {
                    topic: row.topic.trim(),
                    total: 0, hot: 0, warm: 0, fuzzy: 0, deep: 0,
                    tagCounts: new Map(), fuzzyIds: [],
                };
                buckets.set(key, bucket);
            }
            bucket.total++;
            const tier = normalizeMemoryTier(row.tier, normalizeRecordKind(row.recordKind));
            bucket[tier]++;
            if (row.recordKind === 'fuzzy')
                bucket.fuzzyIds.push(row.id);
            for (const tag of parseJsonStringArray(row.tagsJson)) {
                bucket.tagCounts.set(tag, (bucket.tagCounts.get(tag) ?? 0) + 1);
            }
        }
        return [...buckets.values()]
            .map(bucket => {
            const clusterKeywords = clustersByName.get(bucket.topic.toLowerCase()) ?? [];
            const topTags = [...bucket.tagCounts.entries()]
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                .map(([tag]) => tag);
            return {
                topic: bucket.topic,
                total: bucket.total,
                hot: bucket.hot,
                warm: bucket.warm,
                fuzzy: bucket.fuzzy,
                deep: bucket.deep,
                keywords: [...new Set([...clusterKeywords, ...topTags])].slice(0, 8),
                fuzzyIds: bucket.fuzzyIds,
            };
        })
            .sort((a, b) => b.total - a.total || a.topic.localeCompare(b.topic));
    }
    getVectorsByIds(ids) {
        const map = new Map();
        if (!ids.length || !this.hasTables('memory_records'))
            return map;
        const placeholders = ids.map(() => '?').join(',');
        const rows = this.db.prepare(`SELECT id, vector FROM memory_records WHERE namespace = ? AND vector IS NOT NULL AND id IN (${placeholders})`).all(this.namespace, ...ids);
        for (const row of rows) {
            try {
                const parsed = JSON.parse(row.vector);
                if (Array.isArray(parsed) && parsed.length)
                    map.set(row.id, parsed);
            }
            catch {
                // 忽略损坏的向量字段
            }
        }
        return map;
    }
    sources(id) {
        if (!this.hasTables('memory_records', 'memory_sources'))
            return [];
        const row = this.db.prepare(`SELECT m.session, s.messages FROM memory_records m
      JOIN memory_sources s ON m.key = s.memory_key WHERE m.namespace = ? AND m.id = ?`).get(this.namespace, id);
        if (!row)
            return [];
        return JSON.parse(String(row.messages)).map(message => ({ ...message, session: String(row.session) }));
    }
    delete(id) {
        const db = this.writableDb();
        return transaction(db, () => {
            const now = new Date().toISOString();
            const target = this.resolveRecordKey(id);
            const affectedFuzzyKeys = target && this.hasTables('memory_fuzzy_members')
                ? db.prepare(`SELECT fuzzy_key AS fuzzyKey FROM memory_fuzzy_members WHERE member_key = ? AND member_state = 'folded'`)
                    .all(target.key).map(item => item.fuzzyKey)
                : [];
            this.archive(db, id, now, 'delete');
            const row = db.prepare('DELETE FROM memory_records WHERE namespace = ? AND id = ? RETURNING key')
                .get(this.namespace, id);
            if (!row)
                return false;
            db.prepare('DELETE FROM memory_fts WHERE rowid = ?').run(Number(row.key));
            if (affectedFuzzyKeys.length) {
                this.reconcileFuzzyShellsInDb(db, affectedFuzzyKeys, now);
            }
            return true;
        });
    }
    /** 把当前版本复制到 memory_history（自增键，重建后的同号版本也不会互相覆盖）。 */
    archive(db, id, archivedAt, reason, condition = '', args = []) {
        db.prepare(`INSERT INTO memory_history (
        namespace, id, version, content, type, scene, session, priority, source_ids, updated_at, archived_at, reason
      ) SELECT namespace, id, version, content, type, scene, session, priority, source_ids, updated_at, ?, ?
      FROM memory_records WHERE namespace = ? AND id = ? ${condition}`)
            .run(archivedAt, reason, this.namespace, id, ...args);
    }
    /** 按归档时间倒序返回旧版本（含已删除记录）。 */
    history(id) {
        if (!this.hasTables('memory_history'))
            return [];
        const rows = this.db.prepare(`SELECT id, version, content, type, scene, session, priority, source_ids, updated_at, archived_at, reason
      FROM memory_history WHERE namespace = ? AND id = ? ORDER BY key DESC`).all(this.namespace, id);
        return rows.map(row => ({
            id: String(row.id), version: Number(row.version), content: String(row.content), type: String(row.type),
            scene: String(row.scene), session: String(row.session), priority: Number(row.priority),
            sourceMessageIds: JSON.parse(String(row.source_ids)), updatedAt: String(row.updated_at),
            archivedAt: String(row.archived_at), reason: row.reason === 'delete' ? 'delete' : 'update',
        }));
    }
    filterWhere(options) {
        const clauses = ['m.namespace = ?'];
        const args = [this.namespace];
        const cols = this.tableColumns('memory_records');
        for (const field of ['type', 'scene', 'session']) {
            if (options[field] !== undefined) {
                clauses.push(`m.${field} = ?`);
                args.push(options[field]);
            }
        }
        if (cols.has('status')) {
            const status = options.status ?? 'active';
            if (status === 'non_active') {
                clauses.push("m.status != 'active'");
            }
            else if (status !== 'all') {
                clauses.push('m.status = ?');
                args.push(status);
            }
        }
        if (options.withinFuzzyId !== undefined) {
            if (!this.hasTables('memory_fuzzy_members')) {
                clauses.push('1 = 0');
            }
            else {
                const fuzzy = this.resolveRecordKey(options.withinFuzzyId);
                if (!fuzzy) {
                    clauses.push('1 = 0');
                }
                else {
                    clauses.push(`EXISTS (SELECT 1 FROM memory_fuzzy_members fm WHERE fm.fuzzy_key = ? AND fm.member_key = m.key AND fm.member_state != 'detached')`);
                    args.push(fuzzy.key);
                }
            }
        }
        if (cols.has('tier')) {
            if (options.tiers?.length) {
                clauses.push(`m.tier IN (${options.tiers.map(() => '?').join(',')})`);
                args.push(...options.tiers);
            }
            else if (options.tier !== undefined) {
                if (options.tier === 'top') {
                    clauses.push("m.tier != 'deep'");
                }
                else if (options.tier !== 'all') {
                    clauses.push('m.tier = ?');
                    args.push(options.tier);
                }
            }
            else if (options.withinFuzzyId === undefined) {
                // 默认顶层检索自动隐藏已折叠到模糊记忆下的 deep 层成员，避免噪音。
                clauses.push("m.tier != 'deep'");
            }
        }
        if (cols.has('record_kind') && options.recordKind && options.recordKind !== 'all') {
            clauses.push('m.record_kind = ?');
            args.push(options.recordKind);
        }
        if (cols.has('topic') && options.topic !== undefined) {
            clauses.push('lower(m.topic) = lower(?)');
            args.push(options.topic.trim());
        }
        if (cols.has('tags_json') && options.tag !== undefined) {
            clauses.push(`EXISTS (SELECT 1 FROM json_each(m.tags_json) WHERE lower(value) = lower(?))`);
            args.push(options.tag.trim());
        }
        const occurredCol = cols.has('occurred_at') ? 'COALESCE(m.occurred_at, m.created_at)' : 'm.created_at';
        if (options.occurredAfter !== undefined) {
            const afterIso = normalizeIsoTimestamp(options.occurredAfter, 'occurredAfter');
            if (afterIso) {
                clauses.push(`${occurredCol} >= ?`);
                args.push(afterIso);
            }
        }
        if (options.occurredBefore !== undefined) {
            const beforeIso = normalizeIsoTimestamp(options.occurredBefore, 'occurredBefore');
            if (beforeIso) {
                clauses.push(`${occurredCol} <= ?`);
                args.push(beforeIso);
            }
        }
        return { where: clauses.join(' AND '), args };
    }
    /**
     * 列出当前命名空间下满足过滤条件的工作记忆，按优先级和更新时间倒序排列。
     */
    list(options = {}) {
        const limit = searchLimit(options.limit);
        const page = options.page ?? 1;
        const offset = pageOffset(page, limit);
        const take = options.page === undefined ? limit : limit + 1;
        if (!this.hasTables('memory_records', 'memory_literals', 'memory_sources')) {
            return {
                results: [],
                ...(options.page !== undefined && { pagination: pagination(page, limit, false) }),
            };
        }
        const { where, args } = this.filterWhere(options);
        const rows = this.db.prepare(`SELECT ${this.selectRecordFields} FROM memory_records m WHERE ${where}
      ORDER BY m.priority DESC, m.updated_at DESC, m.id ASC LIMIT ? OFFSET ?`)
            .all(...args, take, offset);
        return {
            results: rows.slice(0, limit).map(record),
            ...(options.page !== undefined && { pagination: pagination(page, limit, rows.length > limit) }),
        };
    }
    async search(query, options = {}) {
        const text = requireText(query, 'query');
        const limit = searchLimit(options.limit);
        const page = options.page ?? 1;
        const offset = pageOffset(page, limit);
        const take = options.page === undefined ? limit : limit + 1;
        const shouldTrack = options.trackUsage ?? !this.readOnly;
        const shouldDecay = options.applyDecay !== false;
        const nowMs = options.nowMs ?? Date.now();
        const isWithinFuzzy = options.withinFuzzyId !== undefined;
        const finalize = async (strategy, hits) => {
            let pageHits = hits.slice(0, limit);
            if (options.expandFuzzy && !isWithinFuzzy && pageHits.some(item => item.recordKind === 'fuzzy')) {
                const expandLimit = options.expandLimit ?? 3;
                pageHits = await Promise.all(pageHits.map(async (item) => {
                    if (item.recordKind !== 'fuzzy')
                        return item;
                    const sub = await this.search(text, {
                        withinFuzzyId: item.id,
                        limit: expandLimit,
                        trackUsage: false,
                        applyDecay: options.applyDecay,
                        nowMs,
                    });
                    return sub.results.length ? { ...item, expandedMembers: sub.results } : item;
                }));
            }
            if (shouldTrack && pageHits.length > 0) {
                this.recordHits(pageHits.map(item => item.id));
            }
            return {
                strategy, results: pageHits,
                ...(options.page !== undefined && { pagination: pagination(page, limit, hits.length > limit) }),
            };
        };
        const isExact = exactMemoryValues(text).includes(text);
        if (!this.hasTables('memory_records', 'memory_literals', 'memory_sources', 'memory_fts')) {
            return finalize(isExact ? 'exact' : 'fts', []);
        }
        const db = this.db;
        const fields = this.selectRecordFields;
        const { where, args } = this.filterWhere(options);
        const factorFor = (usageMap) => (item) => {
            if (!shouldDecay)
                return 1;
            const usage = usageMap.get(item.id);
            const decay = computeDecayFactor({
                kind: item.recordKind === 'fuzzy' ? 'fuzzy' : 'episodic',
                contentChangedAt: usage?.contentChangedAt ?? item.updatedAt,
                readCount: usage?.readCount ?? 0,
                helpfulCount: usage?.helpfulCount ?? 0,
                ineffectiveCount: usage?.ineffectiveCount ?? 0,
                conflictCount: usage?.conflictCount ?? 0,
                nowMs,
            });
            return isWithinFuzzy ? decay : decay * computeTierWeight(item.tier);
        };
        if (isExact) {
            const indexed = `FROM memory_literals l JOIN memory_records m ON m.key = l.memory_key WHERE l.value = ? AND ${where}`;
            const candidateLimit = shouldDecay ? (options.page === undefined ? Math.max(limit * 3, 50) : -1) : take;
            const candidateOffset = shouldDecay ? 0 : offset;
            const rows = db.prepare(`SELECT ${fields} ${indexed} ORDER BY m.priority DESC, m.updated_at DESC, m.id ASC LIMIT ? OFFSET ?`)
                .all(text, ...args, candidateLimit, candidateOffset);
            const rawResults = rows.map(row => ({ ...record(row), score: 1 }));
            // 旧条目仍可按其实际存储内容精确检索。
            if (candidateLimit < 0 || rawResults.length < candidateLimit) {
                const indexedCount = candidateOffset && !rows.length
                    ? Number(db.prepare(`SELECT count(*) AS count ${indexed}`).get(text, ...args)?.count) : candidateOffset;
                let skip = Math.max(0, candidateOffset - indexedCount);
                const legacy = db.prepare(`SELECT ${fields} FROM memory_records m
          WHERE ${where} AND instr(m.content, ?) > 0 AND NOT EXISTS
          (SELECT 1 FROM memory_sources WHERE memory_key = m.key) AND NOT EXISTS
          (SELECT 1 FROM memory_literals WHERE memory_key = m.key AND value = ?) ORDER BY m.priority DESC, m.updated_at DESC, m.id ASC`).iterate(...args, text, text);
                for (const row of legacy) {
                    if (!exactMemoryValues(row.content).includes(text))
                        continue;
                    if (skip) {
                        skip--;
                        continue;
                    }
                    rawResults.push({ ...record(row), score: 1 });
                    if (candidateLimit >= 0 && rawResults.length === candidateLimit)
                        break;
                }
            }
            const expandExactGraph = options.enableGraph !== false && !isWithinFuzzy && (options.graphHops ?? 2) > 0
                && rawResults.length > 0 && this.hasTables('memory_entities', 'memory_links');
            const exactExpanded = [];
            if (expandExactGraph) {
                const seedIds = [...new Set(rawResults.slice(0, 8).map(item => item.id))];
                const placeholders = seedIds.map(() => '?').join(',');
                const keyRows = db.prepare(`SELECT id, key FROM memory_records WHERE namespace = ? AND id IN (${placeholders})`).all(this.namespace, ...seedIds);
                const seedKeys = keyRows.map(row => ({ key: row.key, score: 1 }));
                if (seedKeys.length) {
                    const graphHits = traverseMemoryGraph(db, {
                        namespace: this.namespace,
                        whereSql: where,
                        whereArgs: args,
                        seedKeys,
                        maxHops: options.graphHops ?? 2,
                        allowedLinkTypes: ['causal', 'entity'],
                    });
                    if (graphHits.length) {
                        const existingIds = new Set(rawResults.map(item => item.id));
                        const hitByKey = new Map(graphHits.map(item => [item.key, item]));
                        const keys = graphHits.map(item => item.key);
                        const gPlaceholders = keys.map(() => '?').join(',');
                        const gRows = db.prepare(`SELECT ${fields}, m.key AS _memKey FROM memory_records m WHERE m.key IN (${gPlaceholders})`).all(...keys);
                        for (const { _memKey, ...row } of gRows) {
                            const rec = record(row);
                            if (existingIds.has(rec.id))
                                continue;
                            const gHit = hitByKey.get(_memKey);
                            if (!gHit)
                                continue;
                            exactExpanded.push({
                                ...rec,
                                score: Math.min(0.85, gHit.score * 0.85),
                                hop: gHit.hop,
                                via: gHit.via,
                                linkType: gHit.linkType,
                            });
                        }
                        exactExpanded.sort((a, b) => b.score - a.score || (a.hop ?? 0) - (b.hop ?? 0) || a.id.localeCompare(b.id));
                    }
                }
            }
            const combinedExact = exactExpanded.length ? [...rawResults, ...exactExpanded] : rawResults;
            if (!shouldDecay || !combinedExact.length) {
                return finalize('exact', exactExpanded.length ? combinedExact.slice(offset, offset + take) : combinedExact);
            }
            const usageMap = this.getUsageMap(combinedExact.map(item => item.id));
            const factorOf = factorFor(usageMap);
            const exactIdSet = new Set(rawResults.map(item => item.id));
            const ranked = combinedExact
                .map(item => ({ ...item, score: item.score * factorOf(item) }))
                .sort((a, b) => Number(exactIdSet.has(b.id)) - Number(exactIdSet.has(a.id)) ||
                b.score - a.score || b.priority - a.priority || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
            return finalize('exact', ranked.slice(offset, offset + take));
        }
        const embedding = options.embedding ?? await this.embed?.(text);
        const vector = embedding === undefined ? undefined : normalized(embedding);
        const expression = buildFtsQuery(text);
        const hasGraphTables = options.enableGraph !== false && !isWithinFuzzy && this.hasTables('memory_entities', 'memory_links');
        const temporalCue = !isWithinFuzzy ? extractTemporalCue(text) : undefined;
        const hasExplicitTemporalFilter = options.occurredAfter !== undefined || options.occurredBefore !== undefined;
        const useTemporalArm = !isWithinFuzzy && (Boolean(temporalCue) || hasExplicitTemporalFilter);
        const rerankInJs = Boolean(vector) || shouldDecay || hasGraphTables || useTemporalArm;
        // 分页或启用时间衰减/多路重排时先读取足够候选，再统一排序切片。
        const candidates = rerankInJs ? (options.page === undefined ? Math.max(limit * 3, 24) : -1) : take;
        const rawKeyword = expression ? db.prepare(`
      SELECT ${fields}, bm25(memory_fts) AS rank FROM memory_fts
      JOIN memory_records m ON m.key = memory_fts.rowid
      WHERE memory_fts MATCH ? AND ${where} ORDER BY rank, m.id LIMIT ? OFFSET ?
    `).all(expression, ...args, candidates, rerankInJs ? 0 : offset).map(({ rank, ...row }) => ({
            ...record(row), score: bm25RankToScore(rank),
        })) : [];
        const rawSemantic = [];
        if (vector) {
            const statement = db.prepare(`
        SELECT ${fields}, m.vector FROM memory_records m WHERE ${where} AND m.dimensions = ? ORDER BY m.id
      `);
            for (const row of statement.iterate(...args, vector.length)) {
                const other = JSON.parse(row.vector);
                const score = vector.reduce((sum, value, i) => sum + value * other[i], 0);
                if (score > 0)
                    rawSemantic.push({ ...record(row), score });
            }
            rawSemantic.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
            if (candidates >= 0)
                rawSemantic.length = Math.min(candidates, rawSemantic.length);
        }
        // 3) Graph arm: 实体锚点 + 因果/实体/时序边有界扩散
        const rawGraph = [];
        if (hasGraphTables) {
            const queryEntities = [
                ...extractQueryEntities(text),
                ...(options.seedEntities?.length ? normalizeSeedEntities(options.seedEntities) : []),
            ];
            const seedIds = [...new Set([...rawKeyword.slice(0, 8), ...rawSemantic.slice(0, 8)].map(item => item.id))];
            const seedScoreById = new Map();
            for (const item of [...rawKeyword.slice(0, 8), ...rawSemantic.slice(0, 8)]) {
                seedScoreById.set(item.id, Math.max(seedScoreById.get(item.id) ?? 0, item.score));
            }
            const seedKeys = [];
            if (seedIds.length) {
                const placeholders = seedIds.map(() => '?').join(',');
                const keyRows = db.prepare(`SELECT id, key FROM memory_records WHERE namespace = ? AND id IN (${placeholders})`).all(this.namespace, ...seedIds);
                for (const row of keyRows) {
                    seedKeys.push({ key: row.key, score: Math.min(1, Math.max(0.3, seedScoreById.get(row.id) ?? 0.6)) });
                }
            }
            if (queryEntities.length || seedKeys.length) {
                const graphHits = traverseMemoryGraph(db, {
                    namespace: this.namespace,
                    whereSql: where,
                    whereArgs: args,
                    seedKeys,
                    queryEntities,
                    maxHops: options.graphHops ?? 2,
                });
                if (graphHits.length) {
                    const hitByKey = new Map(graphHits.map(item => [item.key, item]));
                    const keys = graphHits.map(item => item.key);
                    const placeholders = keys.map(() => '?').join(',');
                    const rows = db.prepare(`SELECT ${fields}, m.key AS _memKey FROM memory_records m WHERE m.key IN (${placeholders})`).all(...keys);
                    for (const { _memKey, ...row } of rows) {
                        const gHit = hitByKey.get(_memKey);
                        if (!gHit)
                            continue;
                        rawGraph.push({
                            ...record(row),
                            score: gHit.score,
                            hop: gHit.hop,
                            via: gHit.via,
                            linkType: gHit.linkType,
                        });
                    }
                    rawGraph.sort((a, b) => b.score - a.score || (a.hop ?? 0) - (b.hop ?? 0) || a.id.localeCompare(b.id));
                    if (candidates >= 0)
                        rawGraph.length = Math.min(candidates, rawGraph.length);
                }
            }
        }
        // 4) Temporal arm: 仅在查询含显式日期或时间窗过滤时动态启用
        const rawTemporal = [];
        if (useTemporalArm) {
            const cols = this.tableColumns('memory_records');
            const occurredExpr = cols.has('occurred_at') ? 'COALESCE(m.occurred_at, m.created_at)' : 'm.created_at';
            const timeWhere = temporalCue
                ? `${where} AND ${occurredExpr} >= ? AND ${occurredExpr} <= ?`
                : where;
            const timeArgs = temporalCue ? [...args, temporalCue.startIso, temporalCue.endIso] : [...args];
            const rows = db.prepare(`SELECT ${fields} FROM memory_records m WHERE ${timeWhere} ORDER BY ${occurredExpr} DESC, m.id ASC LIMIT ?`).all(...timeArgs, candidates >= 0 ? candidates : 100);
            const targetMs = temporalCue?.targetMs ?? nowMs;
            for (const row of rows) {
                const rec = record(row);
                const recMs = Date.parse(rec.occurredAt ?? rec.createdAt);
                const distDays = Number.isFinite(recMs) ? Math.abs(recMs - targetMs) / 86_400_000 : 30;
                const score = 1 / (1 + distDays / 7);
                rawTemporal.push({ ...rec, score });
            }
            rawTemporal.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
        }
        const keywordIdSet = new Set(rawKeyword.map(item => item.id));
        const graphAddsNovelty = rawGraph.some(item => !keywordIdSet.has(item.id) || (item.hop ?? 0) > 0);
        const effectiveGraph = graphAddsNovelty || !rawKeyword.length ? rawGraph : [];
        const usageIds = [...new Set([...rawKeyword, ...rawSemantic, ...effectiveGraph, ...rawTemporal].map(item => item.id))];
        const usageMap = shouldDecay && usageIds.length ? this.getUsageMap(usageIds) : new Map();
        const factorOf = factorFor(usageMap);
        const applyDecay = (hits) => shouldDecay
            ? hits.map(item => ({ ...item, score: item.score * factorOf(item) }))
                .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
            : hits;
        const keyword = applyDecay(rawKeyword);
        const semantic = applyDecay(rawSemantic);
        const graph = applyDecay(effectiveGraph);
        const temporal = applyDecay(rawTemporal);
        const activeArms = [
            { name: 'fts', hits: keyword },
            { name: 'embedding', hits: semantic },
            { name: 'graph', hits: graph },
            { name: 'temporal', hits: temporal },
        ].filter(arm => arm.hits.length > 0);
        if (activeArms.length >= 2) {
            const graphMetaById = new Map(graph.map(item => [item.id, { hop: item.hop, via: item.via, linkType: item.linkType }]));
            const merged = rrfMerge(activeArms.map(arm => arm.hits), item => item.id)
                .map(({ rrfScore, ...item }) => {
                const gMeta = !keywordIdSet.has(item.id) ? graphMetaById.get(item.id) : undefined;
                return {
                    ...item,
                    ...(gMeta?.hop !== undefined ? { hop: gMeta.hop } : {}),
                    ...(gMeta?.via ? { via: gMeta.via } : {}),
                    ...(gMeta?.linkType ? { linkType: gMeta.linkType } : {}),
                    score: rrfScore * factorOf(item),
                };
            })
                .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
            return finalize('hybrid', merged.slice(offset, offset + take));
        }
        if (semantic.length)
            return finalize('embedding', semantic.slice(offset, offset + take));
        if (graph.length && !keyword.length)
            return finalize('graph', graph.slice(offset, offset + take));
        if (temporal.length && !keyword.length)
            return finalize('temporal', temporal.slice(offset, offset + take));
        return finalize('fts', rerankInJs ? keyword.slice(offset, offset + take) : keyword);
    }
    /**
     * 幂等补建存量记忆的实体与图边索引。
     */
    backfillGraph() {
        const db = this.writableDb();
        return transaction(db, () => backfillMemoryGraph(db, this.namespace));
    }
    /**
     * 读取单条记忆在内存图中的直接关联邻居（因果、实体、时序、替代边）。
     */
    getGraphNeighbors(id) {
        if (!this.hasTables('memory_records', 'memory_links'))
            return [];
        const target = this.resolveRecordKey(id);
        if (!target)
            return [];
        const cols = this.tableColumns('memory_records');
        const rows = this.db.prepare(`
      SELECT m.id, m.type, m.content, ml.link_type AS linkType, ml.weight, ml.via
      FROM memory_links ml
      JOIN memory_records m ON m.key = CASE WHEN ml.from_key = ? THEN ml.to_key ELSE ml.from_key END
      WHERE (ml.from_key = ? OR ml.to_key = ?) AND m.namespace = ? ${cols.has('status') ? "AND m.status = 'active'" : ''}
      ORDER BY ml.weight DESC, m.updated_at DESC
      LIMIT 20
    `).all(target.key, target.key, target.key, this.namespace);
        return rows.map(row => ({
            id: row.id,
            type: row.type,
            linkType: row.linkType,
            weight: row.weight,
            ...(row.via ? { via: row.via } : {}),
            content: row.content,
        }));
    }
    /**
     * 通过外部实体锚点（如 CodeGraph 命中的文件路径或符号名）直接检索关联记忆并支持 1–2 跳扩散。
     */
    searchByEntities(rawEntities, options = {}) {
        if (!rawEntities.length || !this.hasTables('memory_records', 'memory_entities', 'memory_links', 'memory_literals', 'memory_sources')) {
            return [];
        }
        const queryEntities = normalizeSeedEntities(rawEntities);
        if (!queryEntities.length)
            return [];
        const db = this.db;
        const { where, args } = this.filterWhere(options);
        const graphHits = traverseMemoryGraph(db, {
            namespace: this.namespace,
            whereSql: where,
            whereArgs: args,
            queryEntities,
            maxHops: options.graphHops ?? 1,
        });
        if (!graphHits.length)
            return [];
        const limit = searchLimit(options.limit);
        const hitByKey = new Map(graphHits.map(item => [item.key, item]));
        const keys = graphHits.map(item => item.key);
        const placeholders = keys.map(() => '?').join(',');
        const rows = db.prepare(`SELECT ${this.selectRecordFields}, m.key AS _memKey FROM memory_records m WHERE m.key IN (${placeholders})`).all(...keys);
        const shouldDecay = options.applyDecay !== false;
        const nowMs = options.nowMs ?? Date.now();
        const rawHits = [];
        for (const { _memKey, ...row } of rows) {
            const gHit = hitByKey.get(_memKey);
            if (!gHit)
                continue;
            rawHits.push({
                ...record(row),
                score: gHit.score,
                hop: gHit.hop,
                via: gHit.via,
                linkType: gHit.linkType,
            });
        }
        const usageMap = shouldDecay && rawHits.length ? this.getUsageMap(rawHits.map(item => item.id)) : new Map();
        const ranked = rawHits.map(item => {
            if (!shouldDecay)
                return item;
            const usage = usageMap.get(item.id);
            const decay = computeDecayFactor({
                kind: item.recordKind === 'fuzzy' ? 'fuzzy' : 'episodic',
                contentChangedAt: usage?.contentChangedAt ?? item.updatedAt,
                readCount: usage?.readCount ?? 0,
                helpfulCount: usage?.helpfulCount ?? 0,
                ineffectiveCount: usage?.ineffectiveCount ?? 0,
                conflictCount: usage?.conflictCount ?? 0,
                nowMs,
            });
            return { ...item, score: item.score * decay * computeTierWeight(item.tier) };
        }).sort((a, b) => b.score - a.score || (a.hop ?? 0) - (b.hop ?? 0) || a.id.localeCompare(b.id));
        return ranked.slice(0, limit);
    }
    upsertObservation(record) {
        const db = this.writableDb();
        transaction(db, () => upsertObservationInDb(db, this.namespace, record));
    }
    listObservations(options = {}) {
        if (!this.db)
            return [];
        return listObservationsInDb(this.db, this.namespace, options);
    }
    getObservation(idOrTopic) {
        if (!this.db)
            return undefined;
        return getObservationInDb(this.db, this.namespace, idOrTopic);
    }
    searchObservations(query, limit = 5) {
        if (!this.db)
            return [];
        return searchObservationsInDb(this.db, this.namespace, query, limit);
    }
    async extract(messages, options) {
        return (await this.writeMany(groundMemories(await extractMemoryInputs(messages, options), messages)));
    }
    extractionOffset(source, session) {
        if (!this.hasTables('memory_extraction_offsets'))
            return 0;
        const row = this.db.prepare(`SELECT offset FROM memory_extraction_offsets
      WHERE namespace = ? AND source = ? AND session = ?`).get(this.namespace, source, session);
        return Number(row?.offset ?? 0);
    }
    async extractIncremental(messages, options) {
        const db = this.writableDb();
        const { source, session, from, to } = options;
        if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from) {
            throw new InputError('Invalid memory extraction offsets');
        }
        if (this.extractionOffset(source, session) !== from)
            return;
        const inputs = groundMemories(await extractMemoryInputs(messages, options), messages);
        return this.writeMany(inputs, () => {
            if (this.extractionOffset(source, session) !== from)
                return false;
            db.prepare(`INSERT INTO memory_extraction_offsets (namespace, source, session, offset) VALUES (?, ?, ?, ?)
        ON CONFLICT (namespace, source, session) DO UPDATE SET offset = excluded.offset`)
                .run(this.namespace, source, session, to);
            return true;
        });
    }
}
function clipExtractionContent(content, maxChars) {
    if (content.length <= maxChars)
        return content;
    const head = Math.floor(maxChars * 0.65);
    const tail = Math.max(200, maxChars - head - 32);
    return `${content.slice(0, head)}\n...[truncated ${content.length - head - tail} chars]...\n${content.slice(-tail)}`;
}
function batchExtractionMessages(messages, maxChars) {
    const perMessageMax = Math.max(1000, maxChars - 1500);
    const clipped = messages.map(message => message.content.length > perMessageMax
        ? { ...message, content: clipExtractionContent(message.content, perMessageMax) }
        : message);
    const total = clipped.reduce((sum, item) => sum + item.content.length + 80, 0);
    if (total <= maxChars)
        return [clipped];
    const batches = [];
    let current = [];
    let chars = 0;
    for (const message of clipped) {
        const cost = message.content.length + 80;
        if (current.length > 0 && chars + cost > maxChars) {
            batches.push(current);
            current = [];
            chars = 0;
        }
        current.push(message);
        chars += cost;
    }
    if (current.length)
        batches.push(current);
    return batches;
}
export async function extractMemoryInputs(messages, options) {
    const session = requireText(options.session, 'session');
    if (!messages.length)
        return [];
    const ids = validateConversationMessages(messages);
    const agentMemoryPrompt = options.agentMemoryPrompt ?? getExtractMemoriesAgentPrompt(options.mode, {
        ...(options.mission ? { mission: options.mission } : {}),
    });
    const useL1Prompt = !options.systemPrompt && agentMemoryPrompt.kind === 'memory-extract';
    const formatHint = agentMemoryPrompt.kind === 'closeout-harvest'
        ? 'Return ONLY a JSON array shaped like [{"memories":[{"type":"work_method","content":"...","source_message_ids":["exact supplied ID"]}]}] or []. Allowed types: work_method, constraint, workflow_issue, deterministic_check.'
        : agentMemoryPrompt.kind === 'session-signal'
            ? 'Return ONLY a JSON array shaped like [{"memories":[{"type":"correction","content":"...","source_message_ids":["exact supplied ID"]}]}] or [].'
            : 'Return ONLY a JSON array shaped like [{"scene_name":"...","message_ids":["..."],"memories":[{"content":"...","type":"work_fact","source_message_ids":["..."]}]}].';
    const maxPromptChars = Number(process.env.AGENT_MEMORY_MAX_PROMPT_CHARS) || 18_000;
    const batches = batchExtractionMessages(messages, maxPromptChars);
    const collected = [];
    const seenIds = new Set();
    for (let index = 0; index < batches.length; index++) {
        const batch = batches[index];
        const prompt = useL1Prompt ? formatExtractionPrompt({ newMessages: batch }) : formatEvidencePrompt(batch);
        const batchNumber = index + 1;
        const startedAt = Date.now();
        options.onProgress?.({
            phase: 'extract',
            batch: batchNumber,
            totalBatches: batches.length,
            messages: batch.length,
            promptChars: prompt.length,
            status: 'start',
        });
        const items = await chatWithFormatRetry(options.llm, { system: options.systemPrompt ?? agentMemoryPrompt.system, prompt, label: agentMemoryPrompt.label }, raw => parseExtraction(raw, session, ids), formatHint);
        options.onProgress?.({
            phase: 'extract',
            batch: batchNumber,
            totalBatches: batches.length,
            messages: batch.length,
            promptChars: prompt.length,
            status: 'done',
            extracted: items.length,
            durationMs: Date.now() - startedAt,
        });
        for (const item of items) {
            if (item.id && seenIds.has(item.id))
                continue;
            if (item.id)
                seenIds.add(item.id);
            collected.push(item);
        }
    }
    return collected;
}
export function validateConversationMessages(messages) {
    const ids = new Set();
    for (const message of messages) {
        const id = requireText(message?.id, 'message id');
        if (ids.has(id))
            throw new InputError(`Duplicate message id: ${id}`);
        if (!['user', 'assistant', 'system', 'tool'].includes(message.role) ||
            (typeof message.timestamp !== 'number' && typeof message.timestamp !== 'string') ||
            !Number.isFinite(new Date(message.timestamp).getTime())) {
            throw new InputError(`Invalid role or timestamp for message: ${id}`);
        }
        requireText(message.content, 'message content');
        if (id !== message.id)
            throw new InputError('message id cannot have surrounding whitespace');
        ids.add(id);
    }
    return ids;
}
function object(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Invalid ${label} in memory extraction response`);
    }
    return value;
}
function parseExtraction(raw, session, messageIds) {
    const extracted = extractJsonArrayDetailed(raw, ['scenes', 'memories', 'items', 'results', 'data']);
    if (!extracted.items) {
        if (extracted.errorKind === 'syntax') {
            throw new Error(`Memory extraction response has JSON syntax error (${extracted.syntaxError ?? 'invalid JSON'}); expected a JSON array`);
        }
        throw new Error('Memory extraction response must contain a JSON array');
    }
    const items = extracted.items;
    // 小模型在 closeout/signal 场景可能省略外层 scene 包装而直接返回扁平记忆数组，这里统一归一。
    const scenes = items.length > 0 && items.every(item => {
        const record = object(item, 'scene');
        return record.memories === undefined && typeof record.content === 'string';
    }) ? [{ memories: items }] : items;
    const knownIds = (ids) => Array.isArray(ids)
        ? [...new Set(ids.map(String).filter(id => messageIds.has(id)))].sort()
        : [];
    return scenes.flatMap(value => {
        const scene = object(value, 'scene');
        if (!Array.isArray(scene.memories))
            throw new Error('Memory extraction scene requires a memories array');
        return scene.memories.map(value => {
            const memory = object(value, 'memory');
            const content = requireText(memory.content, 'memory content');
            const type = requireText(memory.type ?? 'episodic', 'memory type');
            const cited = knownIds(memory.source_message_ids);
            const sourceMessageIds = cited.length ? cited : knownIds(scene.message_ids);
            const id = extractedMemoryId(session, type, content, sourceMessageIds);
            const topic = typeof memory.topic === 'string' && memory.topic.trim() ? memory.topic.trim() : undefined;
            const tags = Array.isArray(memory.tags)
                ? normalizeTags(memory.tags.filter((item) => typeof item === 'string'))
                : undefined;
            const meta = memory.metadata && typeof memory.metadata === 'object' && !Array.isArray(memory.metadata)
                ? memory.metadata
                : undefined;
            const tryIso = (rawVal) => {
                if (typeof rawVal !== 'string' || !rawVal.trim())
                    return undefined;
                const ms = Date.parse(rawVal.trim());
                return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
            };
            const occurredAt = tryIso(memory.occurred_at) ?? tryIso(meta?.activity_start_time);
            const validUntil = tryIso(memory.valid_until) ?? tryIso(meta?.activity_end_time);
            return {
                id, content, type, session, sourceMessageIds,
                scene: typeof scene.scene_name === 'string' ? scene.scene_name : '',
                priority: typeof memory.priority === 'number' ? memory.priority : undefined,
                ...(topic ? { topic } : {}),
                ...(tags?.length ? { tags } : {}),
                ...(occurredAt ? { occurredAt } : {}),
                ...(validUntil ? { validUntil } : {}),
            };
        });
    });
}
