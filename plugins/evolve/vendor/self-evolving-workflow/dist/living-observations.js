import { createHash } from 'node:crypto';
import { buildLivingObservationPrompt } from './agent-memory-prompts.js';
import { findCorpusConflicts } from './knowledge-conflict.js';
import { computeKnowledgeAnalytics } from './knowledge-telemetry.js';
import { classifyMemoryDynamic, loadKnownTaxonomy } from './memory-consolidate.js';
import { extractMemoryEntities } from './memory-graph.js';
import { chatWithFormatRetry, extractJsonObjectDetailed } from './upstream/llm.js';
import { slugify } from './upstream/slug.js';
import { tokenizeForFts } from './upstream/tokenize.js';
import { detectAndRecordWikiProposalConflicts, proposeWikiChange } from './wiki-change.js';
import { STOP_WORDS, tokenizeWiki } from './wiki-tokens.js';
/** 为主题生成稳定的 ASCII 标识符（保留既有英文 slugify 结果，纯中文/非 ASCII 使用确定性短哈希防止 obs:- 碰撞）。 */
export function stableObservationTopicSlug(topic) {
    const ascii = slugify(topic).replace(/^-+|-+$/g, '');
    if (ascii && /[a-z0-9]/i.test(ascii))
        return ascii;
    const digest = createHash('sha256').update(topic.trim().toLowerCase()).digest('hex').slice(0, 10);
    return `cjk-${digest}`;
}
export function observationIdForTopic(topic) {
    return `obs:${stableObservationTopicSlug(topic)}`;
}
export const MEMORY_OBSERVATIONS_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS memory_observations (
  namespace TEXT NOT NULL,
  id TEXT NOT NULL,
  topic TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  proof_count INTEGER NOT NULL DEFAULT 0,
  source_memory_ids_json TEXT NOT NULL DEFAULT '[]',
  entities_json TEXT NOT NULL DEFAULT '[]',
  hot_query_score REAL NOT NULL DEFAULT 0,
  synthesis_mode TEXT NOT NULL DEFAULT 'extractive',
  confidence TEXT NOT NULL DEFAULT 'medium',
  has_conflicts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (namespace, id)
);
CREATE INDEX IF NOT EXISTS idx_memory_observations_topic ON memory_observations (namespace, status, topic);
`;
export function ensureObservationsSchema(db) {
    db.exec(MEMORY_OBSERVATIONS_TABLES_SQL);
}
function parseJsonStrings(raw) {
    if (!raw)
        return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string' && item.length > 0) : [];
    }
    catch {
        return [];
    }
}
function rowToObservation(row) {
    const confidence = row.confidence === 'high' || row.confidence === 'medium' || row.confidence === 'low' || row.confidence === 'contested'
        ? row.confidence
        : 'medium';
    return {
        id: row.id,
        topic: row.topic,
        title: row.title,
        summary: row.summary,
        proofCount: Number(row.proofCount ?? 0),
        sourceMemoryIds: parseJsonStrings(row.sourceMemoryIdsJson),
        entities: parseJsonStrings(row.entitiesJson),
        hotQueryScore: Number(row.hotQueryScore ?? 0),
        synthesisMode: row.synthesisMode === 'llm' ? 'llm' : 'extractive',
        confidence,
        hasConflicts: Boolean(row.hasConflicts),
        status: row.status === 'archived' ? 'archived' : 'active',
        updatedAt: row.updatedAt,
    };
}
export function upsertObservationInDb(db, namespace, record) {
    ensureObservationsSchema(db);
    db.prepare(`
    INSERT INTO memory_observations (
      namespace, id, topic, title, summary, proof_count, source_memory_ids_json, entities_json,
      hot_query_score, synthesis_mode, confidence, has_conflicts, status, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (namespace, id) DO UPDATE SET
      topic = excluded.topic,
      title = excluded.title,
      summary = excluded.summary,
      proof_count = excluded.proof_count,
      source_memory_ids_json = excluded.source_memory_ids_json,
      entities_json = excluded.entities_json,
      hot_query_score = excluded.hot_query_score,
      synthesis_mode = excluded.synthesis_mode,
      confidence = excluded.confidence,
      has_conflicts = excluded.has_conflicts,
      status = excluded.status,
      updated_at = excluded.updated_at
  `).run(namespace, record.id, record.topic, record.title, record.summary, record.proofCount, JSON.stringify(record.sourceMemoryIds), JSON.stringify(record.entities), record.hotQueryScore, record.synthesisMode, record.confidence, record.hasConflicts ? 1 : 0, record.status, record.updatedAt);
}
export function listObservationsInDb(db, namespace, options = {}) {
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_observations'").get();
    if (!hasTable)
        return [];
    const clauses = ['namespace = ?'];
    const args = [namespace];
    const status = options.status ?? 'active';
    if (status !== 'all') {
        clauses.push('status = ?');
        args.push(status);
    }
    if (options.topic?.trim()) {
        clauses.push('lower(topic) = lower(?)');
        args.push(options.topic.trim());
    }
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));
    const rows = db.prepare(`
    SELECT id, topic, title, summary, proof_count AS proofCount,
      source_memory_ids_json AS sourceMemoryIdsJson, entities_json AS entitiesJson,
      hot_query_score AS hotQueryScore, synthesis_mode AS synthesisMode,
      confidence, has_conflicts AS hasConflicts, status, updated_at AS updatedAt
    FROM memory_observations
    WHERE ${clauses.join(' AND ')}
    ORDER BY hot_query_score DESC, proof_count DESC, updated_at DESC, id ASC
    LIMIT ?
  `).all(...args, limit);
    return rows.map(rowToObservation);
}
export function getObservationInDb(db, namespace, idOrTopic) {
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_observations'").get();
    if (!hasTable)
        return undefined;
    const key = idOrTopic.trim();
    if (!key)
        return undefined;
    const row = db.prepare(`
    SELECT id, topic, title, summary, proof_count AS proofCount,
      source_memory_ids_json AS sourceMemoryIdsJson, entities_json AS entitiesJson,
      hot_query_score AS hotQueryScore, synthesis_mode AS synthesisMode,
      confidence, has_conflicts AS hasConflicts, status, updated_at AS updatedAt
    FROM memory_observations
    WHERE namespace = ? AND (lower(id) = lower(?) OR lower(topic) = lower(?) OR lower(id) = lower(?))
    LIMIT 1
  `).get(namespace, key, key, observationIdForTopic(key));
    return row ? rowToObservation(row) : undefined;
}
export function searchObservationsInDb(db, namespace, query, limit = 5) {
    const all = listObservationsInDb(db, namespace, { status: 'active', limit: 200 });
    if (!all.length)
        return [];
    const queryTokens = new Set(tokenizeWiki(query)
        .concat(tokenizeForFts(query).split(/\s+/))
        .map(t => t.trim().toLowerCase())
        .filter(t => t.length >= 2 && !STOP_WORDS.has(t)));
    if (!queryTokens.size)
        return [];
    const scored = [];
    for (const obs of all) {
        const haystack = [obs.topic, obs.title, obs.summary, ...obs.entities].join(' ').toLowerCase();
        let matched = 0;
        for (const token of queryTokens) {
            if (haystack.includes(token))
                matched++;
        }
        if (matched === 0)
            continue;
        const coverage = matched / queryTokens.size;
        const proofBoost = 1 + 0.15 * Math.log1p(obs.proofCount);
        const hotBoost = 1 + 0.1 * Math.log1p(Math.max(0, obs.hotQueryScore));
        const conflictPenalty = obs.hasConflicts ? 0.85 : 1;
        const score = coverage * proofBoost * hotBoost * conflictPenalty;
        if (score >= 0.3)
            scored.push({ ...obs, score });
    }
    return scored
        .sort((a, b) => b.score - a.score || b.proofCount - a.proofCount || a.id.localeCompare(b.id))
        .slice(0, limit);
}
function loadHotQueryTokens(root, globalRoot, scope = 'project') {
    const weights = new Map();
    if (!root)
        return weights;
    try {
        const report = computeKnowledgeAnalytics({
            root,
            globalRoot: globalRoot ?? root,
            scope,
            layers: [],
            limit: 30,
        });
        const addQuery = (query, weight) => {
            for (const token of tokenizeWiki(query)) {
                const clean = token.trim().toLowerCase();
                if (clean.length < 2 || STOP_WORDS.has(clean))
                    continue;
                weights.set(clean, (weights.get(clean) ?? 0) + weight);
            }
        };
        for (const item of report.queries.top_queries) {
            addQuery(item.query, item.count * (item.zero_hits > 0 ? 1.5 : 1));
        }
        for (const item of report.queries.zero_hit_queries) {
            addQuery(item.query, item.count * 2);
        }
    }
    catch {
        // 遥测库不存在或只读时静默降级为无热查询加权。
    }
    return weights;
}
function buildExtractiveObservationSummary(topic, members, conflictPairs) {
    const sorted = [...members].sort((a, b) => {
        const typeRank = (t) => t === 'verified_fix' ? 4 : t === 'work_method' ? 3 : t === 'work_fact' ? 2 : t === 'correction' ? 2 : 1;
        const diff = typeRank(b.type) - typeRank(a.type);
        if (diff !== 0)
            return diff;
        return (b.occurredAt ?? b.updatedAt).localeCompare(a.occurredAt ?? a.updatedAt);
    });
    const lines = [];
    const seenSnippet = new Set();
    let usedChars = 0;
    for (const item of sorted) {
        const clean = item.content.replace(/\s+/g, ' ').trim();
        const key = clean.toLowerCase().slice(0, 80);
        if (!clean || seenSnippet.has(key))
            continue;
        seenSnippet.add(key);
        const dateTag = (item.occurredAt ?? item.createdAt).slice(0, 10);
        const clipped = clean.length > 160 ? `${clean.slice(0, 157)}...` : clean;
        const line = `[${item.type} ${dateTag}] ${clipped}`;
        if (lines.length > 0 && usedChars + line.length > 560)
            break;
        lines.push(line);
        usedChars += line.length + 3;
        if (lines.length >= 4)
            break;
    }
    if (conflictPairs.length > 0) {
        const chronological = [...members].sort((a, b) => (a.occurredAt ?? a.createdAt).localeCompare(b.occurredAt ?? b.createdAt));
        const oldest = chronological[0];
        const newest = chronological.at(-1);
        const note = oldest && newest && oldest.id !== newest.id
            ? `[Conflict/Evolution] ${conflictPairs.length} conflicting claim(s) detected between ${(oldest.occurredAt ?? oldest.createdAt).slice(0, 10)} and ${(newest.occurredAt ?? newest.createdAt).slice(0, 10)}; verify latest state.`
            : `[Conflict/Evolution] ${conflictPairs.length} conflicting claim(s) detected across evidence.`;
        lines.push(note);
    }
    const title = topic
        .split(/[-_\s/]+/)
        .filter(Boolean)
        .map(part => part[0] ? part[0].toUpperCase() + part.slice(1) : part)
        .join(' ');
    return {
        title: title || topic,
        summary: lines.join(' ; '),
    };
}
/**
 * 基于活跃热/温记忆与遥测查询热点，持续刷新高频主题的活观察（Living Observations）。
 */
export async function refreshLivingObservations(memory, options = {}) {
    const mode = options.mode ?? 'auto';
    const dryRun = Boolean(options.dryRun);
    const minProofCount = Math.max(2, options.minProofCount ?? 2);
    const maxObservations = Math.max(1, options.maxObservations ?? 20);
    const nowIso = new Date(options.nowMs ?? Date.now()).toISOString();
    // 读取全部活跃原子记忆（top = hot + warm）
    const activeMemories = [];
    for (let page = 1;; page++) {
        const batch = memory.list({
            status: 'active',
            recordKind: 'atomic',
            tier: 'top',
            limit: 100,
            page,
        });
        activeMemories.push(...batch.results);
        if (!batch.pagination || batch.pagination.nextPage === null)
            break;
    }
    const hotQueryWeights = loadHotQueryTokens(options.telemetryRoot, options.globalRoot, options.scope ?? 'project');
    const existingTopics = loadKnownTaxonomy(memory);
    // 按动态 topic 分组
    const groups = new Map();
    for (const item of activeMemories) {
        let topic = item.topic?.trim().toLowerCase() ?? '';
        if (!topic) {
            const classified = classifyMemoryDynamic({ content: item.content, scene: item.scene, type: item.type, exactValues: item.exactValues }, existingTopics);
            topic = classified.topic.trim().toLowerCase();
        }
        if (!topic || topic === 'general' || topic === 'misc')
            continue;
        const bucket = groups.get(topic) ?? [];
        bucket.push(item);
        groups.set(topic, bucket);
    }
    const candidates = [];
    for (const [topic, members] of groups) {
        if (members.length < minProofCount)
            continue;
        const entityCounts = new Map();
        const topicTokens = new Set([
            ...topic.split(/[-_\s/]+/).filter(t => t.length >= 2),
            ...tokenizeWiki(topic).map(t => t.trim().toLowerCase()).filter(t => t.length >= 2 && !STOP_WORDS.has(t)),
        ]);
        for (const mem of members) {
            for (const tag of mem.tags ?? [])
                topicTokens.add(tag.toLowerCase());
            for (const ent of extractMemoryEntities({ content: mem.content, topic: mem.topic, tags: mem.tags, exactValues: mem.exactValues })) {
                if (ent.type === 'topic')
                    continue;
                topicTokens.add(ent.key);
                const prev = entityCounts.get(ent.key);
                if (prev)
                    prev.count++;
                else
                    entityCounts.set(ent.key, { display: ent.display, count: 1 });
            }
        }
        let hotQueryScore = 0;
        for (const tok of topicTokens) {
            hotQueryScore += hotQueryWeights.get(tok) ?? 0;
        }
        const uniqueSessions = new Set(members.map(m => m.session).filter(Boolean)).size;
        const entities = [...entityCounts.values()]
            .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
            .slice(0, 8)
            .map(item => item.display);
        const rankScore = hotQueryScore * 2 + uniqueSessions * 1.5 + members.length;
        candidates.push({ topic, members, entities, hotQueryScore: Number(hotQueryScore.toFixed(2)), rankScore });
    }
    candidates.sort((a, b) => b.rankScore - a.rankScore || b.members.length - a.members.length || a.topic.localeCompare(b.topic));
    const selected = candidates.slice(0, maxObservations);
    const observations = [];
    let contestedCount = 0;
    let telemetryBoosted = 0;
    for (const cand of selected) {
        if (cand.hotQueryScore > 0)
            telemetryBoosted++;
        const corpusConflicts = findCorpusConflicts(cand.members.map(m => ({ id: m.id, content: m.content, sources: m.sourceMessageIds }))).filter(pair => pair.relation === 'conflict');
        const hasConflicts = corpusConflicts.length > 0;
        if (hasConflicts)
            contestedCount++;
        const uniqueSessions = new Set(cand.members.map(m => m.session).filter(Boolean)).size;
        const confidence = hasConflicts
            ? 'contested'
            : cand.members.length >= 4 || (cand.members.length >= 3 && uniqueSessions >= 2)
                ? 'high'
                : 'medium';
        let synthesisMode = 'extractive';
        let { title, summary } = buildExtractiveObservationSummary(cand.topic, cand.members, corpusConflicts);
        if (options.llm && (mode === 'llm' || mode === 'auto')) {
            try {
                const promptSpec = buildLivingObservationPrompt();
                const evidenceLines = cand.members.slice(0, 10).map(m => `- [${m.id}] (${m.type}, occurred=${(m.occurredAt ?? m.createdAt).slice(0, 10)}): ${m.content}`).join('\n');
                const parsed = await chatWithFormatRetry(options.llm, {
                    system: promptSpec.system,
                    prompt: `Topic: ${cand.topic}\nKey entities: ${cand.entities.join(', ') || 'none'}\nMemories:\n${evidenceLines}`,
                    label: promptSpec.label,
                }, raw => {
                    const res = extractJsonObjectDetailed(raw);
                    if (!res.object || typeof res.object.summary !== 'string' || !res.object.summary.trim()) {
                        throw new Error('Living observation response must contain a JSON object with non-empty summary');
                    }
                    return {
                        title: typeof res.object.title === 'string' && res.object.title.trim() ? res.object.title.trim() : title,
                        summary: res.object.summary.trim().slice(0, 750),
                    };
                }, 'Return ONLY JSON: {"title":"...","summary":"..."}');
                title = parsed.title;
                summary = parsed.summary;
                synthesisMode = 'llm';
            }
            catch (error) {
                if (mode === 'llm')
                    throw error;
            }
        }
        const obsId = observationIdForTopic(cand.topic);
        const record = {
            id: obsId,
            topic: cand.topic,
            title,
            summary,
            proofCount: cand.members.length,
            sourceMemoryIds: cand.members.map(m => m.id),
            entities: cand.entities,
            hotQueryScore: cand.hotQueryScore,
            synthesisMode,
            confidence,
            hasConflicts,
            status: 'active',
            updatedAt: nowIso,
        };
        if (!dryRun) {
            memory.upsertObservation(record);
        }
        observations.push(record);
    }
    return {
        schema_version: 'evolve-living-observations/1.0',
        mode,
        dry_run: dryRun,
        generated_at: nowIso,
        summary: {
            scanned_memories: activeMemories.length,
            candidate_topics: candidates.length,
            observations_upserted: observations.length,
            contested_observations: contestedCount,
            telemetry_boosted_topics: telemetryBoosted,
        },
        observations,
    };
}
/**
 * 将高置信度活观察提交为受控 Wiki `reference` 提案（严守 kb propose/apply 审批门禁，绝不直接写入 wiki/entries/）。
 */
export function proposeObservationToWiki(wiki, observation, options = {}) {
    const slug = stableObservationTopicSlug(observation.topic);
    const entry = `entries/obs-${slug}`;
    const promotedFrom = observation.sourceMemoryIds.map(id => `memory:${id}`);
    const evidence = [...promotedFrom];
    const bodyLines = [
        observation.summary,
        '',
        `> Observation ID: \`${observation.id}\` | Proof count: ${observation.proofCount} | Confidence: ${observation.confidence}`,
        ...(observation.entities.length ? [`> Anchors: ${observation.entities.map(e => `\`${e}\``).join(', ')}`] : []),
    ];
    const proposed = proposeWikiChange(wiki, {
        operation: 'create',
        entry,
        title: observation.title,
        mode: 'reference',
        scope: options.scope?.length ? options.scope : ['project'],
        ...(options.categories?.length ? { categories: options.categories } : {}),
        keywords: [observation.topic, ...observation.entities.slice(0, 6)],
        promoted_from: promotedFrom,
        body: bodyLines.join('\n'),
    }, evidence);
    const conflicts = detectAndRecordWikiProposalConflicts(wiki, proposed, { detectedBy: 'wiki_change' });
    return conflicts.length ? { ...proposed, conflicts } : proposed;
}
export function renderObservationsCompact(observations) {
    if (!observations.length)
        return '(no observations)\n';
    return observations.map(obs => {
        const badge = obs.hasConflicts ? '[CONTESTED]' : `[PROOF:${obs.proofCount} · ${obs.confidence}]`;
        const hot = obs.hotQueryScore > 0 ? ` | hot=${obs.hotQueryScore}` : '';
        return `- ${badge} ${obs.id} | topic: ${obs.topic}${hot}\n    ${obs.summary.replace(/\s+/g, ' ').trim()}`;
    }).join('\n') + '\n';
}
