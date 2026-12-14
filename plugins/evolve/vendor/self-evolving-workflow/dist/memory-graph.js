import { exactMemoryValues } from './memory-evidence.js';
import { STOP_WORDS } from './wiki-tokens.js';
export const MEMORY_GRAPH_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS memory_entities (
  memory_key INTEGER NOT NULL REFERENCES memory_records(key) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  PRIMARY KEY (memory_key, entity_type, entity_key)
);
CREATE INDEX IF NOT EXISTS idx_memory_entities_lookup ON memory_entities (entity_key, entity_type, memory_key);
CREATE TABLE IF NOT EXISTS memory_links (
  from_key INTEGER NOT NULL REFERENCES memory_records(key) ON DELETE CASCADE,
  to_key INTEGER NOT NULL REFERENCES memory_records(key) ON DELETE CASCADE,
  link_type TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1.0,
  via TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (from_key, to_key, link_type)
);
CREATE INDEX IF NOT EXISTS idx_memory_links_from ON memory_links (from_key, link_type);
CREATE INDEX IF NOT EXISTS idx_memory_links_to ON memory_links (to_key, link_type);
`;
export const LINK_TYPE_MULTIPLIERS = {
    causal: 1.0,
    entity: 0.8,
    supersedes: 0.6,
    temporal: 0.45,
};
const ENTITY_BASE_WEIGHTS = {
    path: 0.95,
    symbol: 0.9,
    exact: 0.85,
    module: 0.7,
    anchor: 0.65,
    topic: 0.55,
};
const CAUSE_MEMORY_TYPES = new Set(['error', 'correction', 'workflow_issue', 'retry', 'aborted']);
const EFFECT_MEMORY_TYPES = new Set(['verified_fix', 'work_method', 'constraint', 'work_fact']);
const CODE_PATH_RE = /(?:^|[\s`"'(])((?:src|test|skills|docs|scripts|agents|rules|apps|packages|ui|bin)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)/g;
const QUALIFIED_SYMBOL_RE = /\b([A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*|\.[A-Za-z_][A-Za-z0-9_]*))\b/g;
const CAMEL_OR_SNAKE_RE = /\b([A-Z][a-z]+[A-Z][A-Za-z0-9]*|[a-z][a-z0-9]*_[a-z0-9_]{2,}|[A-Z][A-Z0-9_]{2,})\b/g;
const COMMON_NON_ANCHORS = new Set([
    'the', 'and', 'for', 'not', 'with', 'from', 'into', 'this', 'that', 'when', 'where', 'while',
    'true', 'false', 'null', 'undefined', 'string', 'number', 'boolean', 'object', 'array',
    'http', 'https', 'json', 'yaml', 'utf8', 'todo', 'note', 'info', 'warn', 'error', 'debug',
]);
export function ensureMemoryGraphSchema(db) {
    db.exec(MEMORY_GRAPH_TABLES_SQL);
}
function isUsefulEntityKey(key) {
    if (!key || key.length < 2 || key.length > 160)
        return false;
    if (STOP_WORDS.has(key) || COMMON_NON_ANCHORS.has(key))
        return false;
    if (/^\d{1,3}$/.test(key))
        return false;
    return true;
}
/**
 * 零 LLM 成本确定性抽取代码路径、模块、符号、错误码与机器标识实体。
 */
export function extractMemoryEntities(input) {
    const seen = new Map();
    const add = (type, rawKey, display = rawKey) => {
        const key = rawKey.trim().replaceAll('\\', '/').toLowerCase();
        if (!isUsefulEntityKey(key))
            return;
        const composite = `${type}:${key}`;
        if (!seen.has(composite)) {
            seen.set(composite, { type, key, display: display.trim() || key });
        }
    };
    const text = input.content ?? '';
    for (const match of text.matchAll(CODE_PATH_RE)) {
        const clean = match[1].replace(/[.,;:!?)'"`]+$/, '').replaceAll('\\', '/');
        if (!clean || clean.includes('..'))
            continue;
        add('path', clean, clean);
        const segments = clean.split('/');
        const stem = segments.at(-1)?.replace(/\.[^.]+$/, '') ?? '';
        if (stem.length >= 2)
            add('module', stem, stem);
        if (segments.length >= 3 && segments[1].length >= 2) {
            add('module', segments[1], segments[1]);
        }
    }
    for (const match of text.matchAll(QUALIFIED_SYMBOL_RE)) {
        const sym = match[1];
        if (/\.(?:ts|js|mjs|cjs|tsx|jsx|md|json|yaml|yml|sql|db|py|go|rs)$/i.test(sym))
            continue;
        add('symbol', sym, sym);
        const parts = sym.split(/::|\./).filter(p => p.length >= 3);
        for (const part of parts)
            add('symbol', part, part);
    }
    for (const match of text.matchAll(CAMEL_OR_SNAKE_RE)) {
        const token = match[1];
        if (token.length < 3)
            continue;
        if (/^[A-Z][A-Z0-9_]{2,}$/.test(token)) {
            add('anchor', token, token);
        }
        else {
            add('symbol', token, token);
        }
    }
    const exacts = input.exactValues ?? exactMemoryValues(text);
    for (const val of exacts) {
        const clean = val.trim();
        if (clean.length >= 4 && !clean.includes(' ')) {
            add('exact', clean, clean);
        }
    }
    if (input.topic?.trim()) {
        add('topic', input.topic.trim(), input.topic.trim());
    }
    for (const tag of input.tags ?? []) {
        if (tag.trim().length >= 2)
            add('topic', tag.trim(), tag.trim());
    }
    return [...seen.values()].slice(0, 48);
}
/**
 * 从外部来源（如 CodeGraph 命中的文件路径、限定符号名）规范化实体查询键。
 */
export function normalizeSeedEntities(rawEntities) {
    const seen = new Map();
    const add = (type, rawKey, display = rawKey) => {
        const key = rawKey.trim().replaceAll('\\', '/').toLowerCase();
        if (!isUsefulEntityKey(key))
            return;
        const composite = `${type}:${key}`;
        if (!seen.has(composite))
            seen.set(composite, { type, key, display: display.trim() || key });
    };
    for (const raw of rawEntities) {
        const trimmed = raw.trim().replaceAll('\\', '/');
        if (!trimmed)
            continue;
        if (trimmed.includes('/')) {
            add('path', trimmed, trimmed);
            const segments = trimmed.split('/');
            const stem = segments.at(-1)?.replace(/\.[^.]+$/, '') ?? '';
            if (stem.length >= 2)
                add('module', stem, stem);
            if (segments.length >= 3 && segments[1].length >= 2)
                add('module', segments[1], segments[1]);
        }
        else if (trimmed.includes('::') || trimmed.includes('.')) {
            add('symbol', trimmed, trimmed);
            for (const part of trimmed.split(/::|\./)) {
                if (part.length >= 3)
                    add('symbol', part, part);
            }
        }
        else {
            add('symbol', trimmed, trimmed);
            add('anchor', trimmed, trimmed);
            add('module', trimmed, trimmed);
        }
    }
    return [...seen.values()].slice(0, 48);
}
/**
 * 从查询文本提取高信号实体，用于直接实体召回与图扩散种子。
 */
export function extractQueryEntities(query) {
    const extracted = extractMemoryEntities({ content: query });
    const seen = new Map(extracted.map(item => [`${item.type}:${item.key}`, item]));
    // 补充普通标识符词元作为 module/symbol 匹配候选，提升简短查询命中率。
    for (const raw of query.split(/[\s,.;:!?()[\]{}"'`|\\]+/)) {
        const clean = raw.trim();
        if (clean.length < 3)
            continue;
        const lower = clean.toLowerCase();
        if (!isUsefulEntityKey(lower))
            continue;
        if (/^[a-z0-9_-]+$/i.test(clean) && !seen.has(`module:${lower}`)) {
            seen.set(`module:${lower}`, { type: 'module', key: lower, display: clean });
        }
    }
    return [...seen.values()].slice(0, 32);
}
/**
 * 在单一 SQLite 事务内写入单条记忆的实体索引及四类加权图边（entity / causal / temporal / supersedes）。
 */
export function indexMemoryGraphRecord(db, params) {
    const { namespace, memoryKey, type, session, content, topic, tags, exactValues, occurredAt, supersededBy, now } = params;
    db.prepare('DELETE FROM memory_entities WHERE memory_key = ?').run(memoryKey);
    db.prepare(`DELETE FROM memory_links WHERE (from_key = ? OR to_key = ?) AND link_type = 'entity'`).run(memoryKey, memoryKey);
    const entities = extractMemoryEntities({ content, topic, tags, exactValues });
    const insertEntity = db.prepare(`
    INSERT OR IGNORE INTO memory_entities (memory_key, entity_type, entity_key, display_name)
    VALUES (?, ?, ?, ?)
  `);
    for (const entity of entities) {
        insertEntity.run(memoryKey, entity.type, entity.key, entity.display);
    }
    const upsertLink = db.prepare(`
    INSERT INTO memory_links (from_key, to_key, link_type, weight, via, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (from_key, to_key, link_type) DO UPDATE SET
      weight = MAX(memory_links.weight, excluded.weight),
      via = COALESCE(excluded.via, memory_links.via),
      created_at = excluded.created_at
  `);
    // 1) Entity co-occurrence links（限制每实体文档频次避免超级节点扇出爆炸）
    const highSignalEntities = entities.filter(item => item.type !== 'topic');
    const linkedPeers = new Map();
    for (const entity of highSignalEntities) {
        const dfRow = db.prepare(`
      SELECT count(*) AS cnt
      FROM memory_entities me
      JOIN memory_records m ON m.key = me.memory_key
      WHERE me.entity_key = ? AND me.entity_type = ? AND m.namespace = ? AND m.status = 'active'
    `).get(entity.key, entity.type, namespace);
        const df = Number(dfRow?.cnt ?? 0);
        if (df <= 1 || df > 30)
            continue;
        const peers = db.prepare(`
      SELECT m.key AS peerKey
      FROM memory_entities me
      JOIN memory_records m ON m.key = me.memory_key
      WHERE me.entity_key = ? AND me.entity_type = ? AND m.namespace = ?
        AND m.status = 'active' AND m.key != ?
      ORDER BY m.updated_at DESC, m.key DESC
      LIMIT 10
    `).all(entity.key, entity.type, namespace, memoryKey);
        const edgeWeight = ENTITY_BASE_WEIGHTS[entity.type] * Math.min(1, 1 / Math.log2(1 + df));
        for (const { peerKey } of peers) {
            const prev = linkedPeers.get(peerKey);
            if (!prev || edgeWeight > prev.weight) {
                linkedPeers.set(peerKey, { weight: edgeWeight, via: `${entity.type}:${entity.display}` });
            }
        }
    }
    const topPeers = [...linkedPeers.entries()]
        .sort((a, b) => b[1].weight - a[1].weight || b[0] - a[0])
        .slice(0, 12);
    for (const [peerKey, info] of topPeers) {
        const [fromKey, toKey] = memoryKey < peerKey ? [memoryKey, peerKey] : [peerKey, memoryKey];
        upsertLink.run(fromKey, toKey, 'entity', Number(info.weight.toFixed(4)), info.via, now);
    }
    // 2) Same-session Causal & Temporal links
    if (session.trim()) {
        const prevTemporal = db.prepare(`
      SELECT key AS prevKey
      FROM memory_records
      WHERE namespace = ? AND session = ? AND status = 'active' AND key != ?
        AND COALESCE(occurred_at, created_at) <= ?
      ORDER BY COALESCE(occurred_at, created_at) DESC, key DESC
      LIMIT 1
    `).get(namespace, session, memoryKey, occurredAt);
        if (prevTemporal) {
            upsertLink.run(prevTemporal.prevKey, memoryKey, 'temporal', 0.6, `session:${session}`, now);
        }
        if (EFFECT_MEMORY_TYPES.has(type)) {
            const causes = db.prepare(`
        SELECT key AS causeKey, type AS causeType
        FROM memory_records
        WHERE namespace = ? AND session = ? AND status = 'active' AND key != ?
          AND type IN ('error', 'correction', 'workflow_issue', 'retry', 'aborted')
        ORDER BY COALESCE(occurred_at, created_at) DESC, key DESC
        LIMIT 3
      `).all(namespace, session, memoryKey);
            for (const cause of causes) {
                upsertLink.run(cause.causeKey, memoryKey, 'causal', 1.0, `causal:${cause.causeType}->${type}`, now);
            }
        }
        else if (CAUSE_MEMORY_TYPES.has(type)) {
            const effects = db.prepare(`
        SELECT key AS effectKey, type AS effectType
        FROM memory_records
        WHERE namespace = ? AND session = ? AND status = 'active' AND key != ?
          AND type IN ('verified_fix', 'work_method', 'constraint')
          AND COALESCE(occurred_at, created_at) >= ?
        ORDER BY COALESCE(occurred_at, created_at) ASC, key ASC
        LIMIT 3
      `).all(namespace, session, memoryKey, occurredAt);
            for (const effect of effects) {
                upsertLink.run(memoryKey, effect.effectKey, 'causal', 1.0, `causal:${type}->${effect.effectType}`, now);
            }
        }
    }
    // 3) Supersedes link
    if (supersededBy?.trim()) {
        const successor = db.prepare('SELECT key AS targetKey FROM memory_records WHERE namespace = ? AND id = ?').get(namespace, supersededBy.trim());
        if (successor && successor.targetKey !== memoryKey) {
            upsertLink.run(memoryKey, successor.targetKey, 'supersedes', 0.9, `superseded_by:${supersededBy.trim()}`, now);
        }
    }
}
/**
 * 为尚未建立实体/图索引的存量记忆执行幂等补建。
 */
export function backfillMemoryGraph(db, namespace) {
    ensureMemoryGraphSchema(db);
    const cols = new Set(db.prepare('PRAGMA table_info(memory_records)').all().map(col => col.name));
    const topicExpr = cols.has('topic') ? 'm.topic' : "'' AS topic";
    const tagsExpr = cols.has('tags_json') ? 'm.tags_json' : "'[]' AS tags_json";
    const occurredExpr = cols.has('occurred_at') ? 'COALESCE(m.occurred_at, m.created_at)' : 'm.created_at';
    const supersededExpr = cols.has('superseded_by') ? 'm.superseded_by' : 'NULL AS superseded_by';
    const statusFilter = cols.has('status') ? "AND m.status = 'active'" : '';
    const rows = db.prepare(`
    SELECT m.key, m.id, m.type, m.session, m.content, ${topicExpr}, ${tagsExpr},
      ${occurredExpr} AS occurredAt, ${supersededExpr} AS supersededBy, m.updated_at AS updatedAt
    FROM memory_records m
    WHERE m.namespace = ? ${statusFilter}
      AND NOT EXISTS (SELECT 1 FROM memory_entities me WHERE me.memory_key = m.key)
    ORDER BY ${occurredExpr} ASC, m.key ASC
  `).all(namespace);
    let indexed = 0;
    for (const row of rows) {
        let tags = [];
        if (row.tags_json) {
            try {
                const parsed = JSON.parse(row.tags_json);
                if (Array.isArray(parsed))
                    tags = parsed.filter((v) => typeof v === 'string');
            }
            catch {
                tags = [];
            }
        }
        indexMemoryGraphRecord(db, {
            namespace,
            memoryKey: row.key,
            recordId: row.id,
            type: row.type,
            session: row.session,
            content: row.content,
            topic: row.topic ?? '',
            tags,
            occurredAt: row.occurredAt,
            supersededBy: row.supersededBy,
            now: row.updatedAt,
        });
        indexed++;
    }
    return { indexed };
}
/**
 * 基于实体直接命中 + 有界多跳扩散激活（带边类型乘子）召回关联记忆键。
 */
export function traverseMemoryGraph(db, params) {
    const { namespace, whereSql, whereArgs, seedKeys = [], queryEntities = [], maxHops = 2, hopDecay = 0.65, minScore = 0.14, maxNodes = 40, allowedLinkTypes, } = params;
    const allowedLinkSet = allowedLinkTypes?.length ? new Set(allowedLinkTypes) : undefined;
    const directHits = new Map();
    // 1) Direct entity matching against memory_entities
    if (queryEntities.length > 0) {
        const keys = [...new Set(queryEntities.map(item => item.key))];
        const entityWeightByKey = new Map();
        for (const entity of queryEntities) {
            const weight = ENTITY_BASE_WEIGHTS[entity.type];
            const prev = entityWeightByKey.get(entity.key);
            if (!prev || weight > prev.weight) {
                entityWeightByKey.set(entity.key, { weight, display: `${entity.type}:${entity.display}` });
            }
        }
        const placeholders = keys.map(() => '?').join(',');
        const rows = db.prepare(`
      SELECT m.key AS memKey, me.entity_key AS entityKey, me.entity_type AS entityType, me.display_name AS displayName
      FROM memory_entities me
      JOIN memory_records m ON m.key = me.memory_key
      WHERE me.entity_key IN (${placeholders}) AND ${whereSql}
    `).all(...keys, ...whereArgs);
        // 计算当前命中集合中的实体频次做轻量 IDF 阻尼
        const dfByEntity = new Map();
        for (const row of rows) {
            dfByEntity.set(row.entityKey, (dfByEntity.get(row.entityKey) ?? 0) + 1);
        }
        const accum = new Map();
        for (const row of rows) {
            const df = dfByEntity.get(row.entityKey) ?? 1;
            const base = Math.max(ENTITY_BASE_WEIGHTS[row.entityType] ?? 0.6, entityWeightByKey.get(row.entityKey)?.weight ?? 0.6);
            const termScore = base / Math.log2(1.5 + df);
            const cur = accum.get(row.memKey);
            if (!cur) {
                accum.set(row.memKey, { score: termScore, bestVia: `${row.entityType}:${row.displayName}`, bestTermScore: termScore });
            }
            else {
                cur.score += termScore * 0.5;
                if (termScore > cur.bestTermScore) {
                    cur.bestTermScore = termScore;
                    cur.bestVia = `${row.entityType}:${row.displayName}`;
                }
            }
        }
        for (const [memKey, info] of accum) {
            if (info.score >= minScore) {
                directHits.set(memKey, {
                    key: memKey,
                    score: info.score,
                    hop: 0,
                    via: info.bestVia,
                    linkType: 'direct_entity',
                });
            }
        }
    }
    // 2) Bounded BFS spreading activation over memory_links
    const seedScoreMap = new Map();
    for (const seed of seedKeys) {
        const prev = seedScoreMap.get(seed.key) ?? 0;
        if (seed.score > prev)
            seedScoreMap.set(seed.key, seed.score);
    }
    for (const [key, hit] of directHits) {
        const prev = seedScoreMap.get(key) ?? 0;
        if (hit.score > prev)
            seedScoreMap.set(key, hit.score);
    }
    const bestExpanded = new Map();
    if (maxHops > 0 && seedScoreMap.size > 0) {
        const eligibleRows = db.prepare(`SELECT m.key FROM memory_records m WHERE ${whereSql}`).all(...whereArgs);
        const eligibleKeys = new Set(eligibleRows.map(r => r.key));
        let frontier = [...seedScoreMap.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 12)
            .map(([key, score]) => ({ key, score }));
        const recordCols = new Set(db.prepare('PRAGMA table_info(memory_records)').all().map(col => col.name));
        const activeFilter = recordCols.has('status') ? "AND m.status = 'active'" : '';
        const neighborsStmt = db.prepare(`
      SELECT
        CASE WHEN ml.from_key = ? THEN ml.to_key ELSE ml.from_key END AS peerKey,
        ml.link_type AS linkType,
        ml.weight AS weight,
        ml.via AS via
      FROM memory_links ml
      JOIN memory_records m ON m.key = CASE WHEN ml.from_key = ? THEN ml.to_key ELSE ml.from_key END
      WHERE (ml.from_key = ? OR ml.to_key = ?) AND m.namespace = ? ${activeFilter}
    `);
        for (let hop = 1; hop <= maxHops && frontier.length > 0 && bestExpanded.size < maxNodes; hop++) {
            const nextFrontier = new Map();
            for (const cur of frontier) {
                const edges = neighborsStmt.all(cur.key, cur.key, cur.key, cur.key, namespace);
                for (const edge of edges) {
                    if (allowedLinkSet && !allowedLinkSet.has(edge.linkType))
                        continue;
                    if (seedScoreMap.has(edge.peerKey))
                        continue;
                    if (!eligibleKeys.has(edge.peerKey))
                        continue;
                    const mult = LINK_TYPE_MULTIPLIERS[edge.linkType] ?? 0.5;
                    const score = cur.score * hopDecay * mult * Math.max(0.1, Math.min(1.5, edge.weight));
                    if (score < minScore)
                        continue;
                    const existing = bestExpanded.get(edge.peerKey);
                    if (existing && existing.score >= score)
                        continue;
                    bestExpanded.set(edge.peerKey, {
                        key: edge.peerKey,
                        score,
                        hop: existing?.hop ?? hop,
                        via: edge.via ?? edge.linkType,
                        linkType: edge.linkType,
                    });
                    if (!existing || (nextFrontier.get(edge.peerKey) ?? 0) < score) {
                        nextFrontier.set(edge.peerKey, score);
                    }
                    if (bestExpanded.size >= maxNodes)
                        break;
                }
                if (bestExpanded.size >= maxNodes)
                    break;
            }
            frontier = [...nextFrontier.entries()]
                .sort((a, b) => b[1] - a[1])
                .slice(0, 12)
                .map(([key, score]) => ({ key, score }));
        }
    }
    const combined = new Map();
    for (const [key, hit] of directHits)
        combined.set(key, hit);
    for (const [key, hit] of bestExpanded) {
        const prev = combined.get(key);
        if (!prev || hit.score > prev.score)
            combined.set(key, hit);
    }
    return [...combined.values()].sort((a, b) => b.score - a.score || a.hop - b.hop || a.key - b.key);
}
/**
 * 检测查询中是否包含显式时间线索（ISO 日期、年月或中文年月）；无时间线索时返回 undefined 实现零开销跳过。
 */
export function extractTemporalCue(query) {
    const fullIso = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(query);
    if (fullIso) {
        const year = Number(fullIso[1]);
        const month = Number(fullIso[2]);
        const day = Number(fullIso[3]);
        const targetMs = Date.UTC(year, month - 1, day, 12, 0, 0);
        if (Number.isFinite(targetMs)) {
            const windowMs = 7 * 86_400_000;
            return {
                startIso: new Date(targetMs - windowMs).toISOString(),
                endIso: new Date(targetMs + windowMs).toISOString(),
                targetMs,
            };
        }
    }
    const yearMonth = /\b(20\d{2})-(\d{2})\b/.exec(query) ?? /(20\d{2})年(\d{1,2})月/.exec(query);
    if (yearMonth) {
        const year = Number(yearMonth[1]);
        const month = Number(yearMonth[2]);
        if (month >= 1 && month <= 12) {
            const startMs = Date.UTC(year, month - 1, 1, 0, 0, 0);
            const endMs = Date.UTC(year, month, 0, 23, 59, 59, 999);
            return {
                startIso: new Date(startMs).toISOString(),
                endIso: new Date(endMs).toISOString(),
                targetMs: Math.floor((startMs + endMs) / 2),
            };
        }
    }
    return undefined;
}
