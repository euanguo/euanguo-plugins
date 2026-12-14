import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { evolvePath, InputError, openDb, requireText, transaction } from './common.js';
import { computeDecayFactor } from './knowledge-decay.js';
import { readWikiPages } from './wiki.js';
/** 统一规范化血缘目标引用：区分 Wiki `entries/*` 与 Episodic（去除 `memory:`/`episodic:` 前缀与 `@version` 后缀）。 */
export function normalizeLineageRef(raw) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('entries/'))
        return { id: trimmed, kind: 'wiki' };
    const prefixed = /^(?:memory|episodic):(.+)$/.exec(trimmed);
    if (prefixed) {
        const stripped = prefixed[1].trim().replace(/@\d+$/, '');
        return { id: stripped || trimmed, kind: 'memory' };
    }
    return { id: trimmed, kind: 'memory' };
}
export function telemetryDbPath(root) {
    return evolvePath(resolve(root), 'telemetry.db');
}
function warnTelemetryFallback(context, error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/readonly|EROFS|EACCES/i.test(message))
        return;
    console.warn(`[evolve:telemetry] ${context}: ${message}`);
}
function ensureTelemetrySchema(db) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS query_events (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      command TEXT NOT NULL,
      scope TEXT NOT NULL,
      query_raw TEXT NOT NULL,
      query_norm TEXT NOT NULL,
      filters_json TEXT NOT NULL,
      total_hits INTEGER NOT NULL,
      returned_ids_json TEXT NOT NULL,
      omitted_constraint_ids_json TEXT NOT NULL,
      zero_hit INTEGER NOT NULL,
      session_id TEXT,
      run_id TEXT,
      host TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_query_events_ts ON query_events (timestamp);
    CREATE INDEX IF NOT EXISTS idx_query_events_norm ON query_events (query_norm, timestamp);
    CREATE INDEX IF NOT EXISTS idx_query_events_zero ON query_events (zero_hit, timestamp);

    CREATE TABLE IF NOT EXISTS usage_events (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      event_type TEXT NOT NULL,
      knowledge_id TEXT NOT NULL,
      storage_kind TEXT NOT NULL,
      storage_scope TEXT NOT NULL,
      knowledge_kind TEXT,
      content_sha256 TEXT,
      query_event_id TEXT,
      from_search_id TEXT,
      outcome TEXT,
      evidence_json TEXT,
      session_id TEXT,
      run_id TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_usage_events_item ON usage_events (knowledge_id, event_type, timestamp);
    CREATE INDEX IF NOT EXISTS idx_usage_events_ts ON usage_events (timestamp);

    CREATE TABLE IF NOT EXISTS knowledge_conflicts (
      conflict_id TEXT PRIMARY KEY,
      left_id TEXT NOT NULL,
      right_id TEXT NOT NULL,
      left_kind TEXT NOT NULL,
      right_kind TEXT NOT NULL,
      scope TEXT NOT NULL,
      relation TEXT NOT NULL,
      reason TEXT NOT NULL,
      score REAL NOT NULL,
      detected_by TEXT NOT NULL,
      status TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      resolution_change_id TEXT,
      resolution_rationale TEXT,
      detected_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_conflicts_status ON knowledge_conflicts (status, updated_at);
    CREATE INDEX IF NOT EXISTS idx_conflicts_left ON knowledge_conflicts (left_id);
    CREATE INDEX IF NOT EXISTS idx_conflicts_right ON knowledge_conflicts (right_id);

    CREATE TABLE IF NOT EXISTS knowledge_lineage (
      id TEXT PRIMARY KEY,
      from_id TEXT NOT NULL,
      from_kind TEXT NOT NULL,
      to_id TEXT NOT NULL,
      to_kind TEXT NOT NULL,
      relation TEXT NOT NULL,
      scope TEXT NOT NULL,
      change_id TEXT,
      rationale TEXT,
      evidence_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_lineage_from ON knowledge_lineage (from_id);
    CREATE INDEX IF NOT EXISTS idx_lineage_to ON knowledge_lineage (to_id);

    CREATE TABLE IF NOT EXISTS export_sync_state (
      target_profile TEXT NOT NULL,
      adapter TEXT NOT NULL,
      local_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      external_url TEXT,
      content_sha256 TEXT NOT NULL,
      telemetry_sha256 TEXT NOT NULL,
      metadata_sha256 TEXT NOT NULL,
      remote_revision TEXT,
      sync_status TEXT NOT NULL,
      last_error TEXT,
      last_synced_at TEXT NOT NULL,
      PRIMARY KEY (target_profile, local_id)
    ) STRICT;
  `);
}
function withTelemetryWriter(root, fallback, run) {
    const resolvedRoot = resolve(root);
    if (!existsSync(resolvedRoot))
        return fallback;
    const path = telemetryDbPath(resolvedRoot);
    let db;
    try {
        mkdirSync(dirname(path), { recursive: true });
        db = openDb(path);
        ensureTelemetrySchema(db);
        return transaction(db, () => run(db));
    }
    catch (error) {
        warnTelemetryFallback('Write failed', error);
        return fallback;
    }
    finally {
        db?.close();
    }
}
function withTelemetryReader(root, fallback, run) {
    const path = telemetryDbPath(root);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
        return fallback;
    let db;
    try {
        db = openDb(path, true);
        const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
        return run(db, new Set(rows.map(row => row.name)));
    }
    catch (error) {
        warnTelemetryFallback('Read failed', error);
        return fallback;
    }
    finally {
        db?.close();
    }
}
function normalizeQuery(query) {
    return query.toLowerCase().replace(/\s+/g, ' ').trim();
}
function stableHash(parts) {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
function canonicalConflictPair(leftId, rightId, leftKind = 'unknown', rightKind = 'unknown') {
    if (!rightId) {
        return { leftId, rightId: '', leftKind, rightKind };
    }
    if (leftId.localeCompare(rightId) <= 0) {
        return { leftId, rightId, leftKind, rightKind };
    }
    return { leftId: rightId, rightId: leftId, leftKind: rightKind, rightKind: leftKind };
}
export function stableConflictId(scope, leftId, rightId, relation) {
    const pair = canonicalConflictPair(leftId, rightId);
    return `conflict-${stableHash([scope, pair.leftId, pair.rightId, relation]).slice(0, 16)}`;
}
/** 记录单次检索事件及其命中的条目事件流水。 */
export function recordQueryAndHits(root, input) {
    const now = input.now ?? new Date().toISOString();
    const queryNorm = normalizeQuery(input.query);
    if (!queryNorm)
        return undefined;
    const queryId = `qe-${randomUUID()}`;
    const omitted = input.omittedConstraints ?? [];
    return withTelemetryWriter(root, undefined, db => {
        db.prepare(`
      INSERT INTO query_events (
        id, timestamp, command, scope, query_raw, query_norm, filters_json,
        total_hits, returned_ids_json, omitted_constraint_ids_json, zero_hit,
        session_id, run_id, host
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(queryId, now, input.command, input.scope, input.query, queryNorm, JSON.stringify(input.filters ?? {}), input.returnedItems.length, JSON.stringify(input.returnedItems), JSON.stringify(omitted), input.returnedItems.length === 0 ? 1 : 0, input.sessionId ?? null, input.runId ?? null, input.host ?? null);
        const insertHit = db.prepare(`
      INSERT INTO usage_events (
        id, timestamp, event_type, knowledge_id, storage_kind, storage_scope,
        knowledge_kind, content_sha256, query_event_id, from_search_id, outcome,
        evidence_json, session_id, run_id
      ) VALUES (?, ?, 'hit', ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?)
    `);
        const seen = new Set();
        for (const item of input.returnedItems) {
            if (item.storage_kind === 'code')
                continue;
            const key = `${item.storage_kind}:${item.scope}:${item.raw_id}`;
            if (seen.has(key))
                continue;
            seen.add(key);
            insertHit.run(`ue-${randomUUID()}`, now, item.raw_id, item.storage_kind, item.scope === 'global' ? 'global' : 'project', item.kind, queryId, input.sessionId ?? null, input.runId ?? null);
        }
        return queryId;
    });
}
/** 记录单条知识的读取或反馈事件。 */
export function recordUsageEvent(root, input) {
    if (!input.knowledgeId)
        return;
    const now = input.now ?? new Date().toISOString();
    withTelemetryWriter(root, undefined, db => {
        db.prepare(`
      INSERT INTO usage_events (
        id, timestamp, event_type, knowledge_id, storage_kind, storage_scope,
        knowledge_kind, content_sha256, query_event_id, from_search_id, outcome,
        evidence_json, session_id, run_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(`ue-${randomUUID()}`, now, input.eventType, input.knowledgeId, input.storageKind, input.storageScope, input.knowledgeKind ?? null, input.contentSha256 ?? null, input.queryEventId ?? null, input.fromSearchId ?? null, input.outcome ?? null, input.evidence?.length ? JSON.stringify([...new Set(input.evidence)]) : null, input.sessionId ?? null, input.runId ?? null);
    });
}
function upsertConflictInDb(db, input) {
    const now = input.now ?? new Date().toISOString();
    const pair = canonicalConflictPair(input.leftId, input.rightId, input.leftKind ?? 'unknown', input.rightKind ?? 'unknown');
    const conflictId = stableConflictId(input.scope, pair.leftId, pair.rightId, input.relation);
    const status = input.status ?? 'open';
    const evidence = [...new Set((input.evidence ?? []).filter(Boolean))];
    const existing = db.prepare('SELECT status, evidence_json FROM knowledge_conflicts WHERE conflict_id = ?')
        .get(conflictId);
    if (existing) {
        const prevEvidence = JSON.parse(existing.evidence_json);
        const mergedEvidence = [...new Set([...prevEvidence, ...evidence])];
        const nextStatus = existing.status.startsWith('resolved_') || existing.status === 'dismissed'
            ? (input.detectedBy === 'manual' ? status : existing.status)
            : status === 'contested' ? 'contested' : existing.status;
        db.prepare(`
      UPDATE knowledge_conflicts
      SET score = MAX(score, ?), evidence_json = ?, status = ?, updated_at = ?
      WHERE conflict_id = ?
    `).run(input.score ?? 1, JSON.stringify(mergedEvidence), nextStatus, now, conflictId);
        return conflictId;
    }
    db.prepare(`
    INSERT INTO knowledge_conflicts (
      conflict_id, left_id, right_id, left_kind, right_kind, scope, relation, reason,
      score, detected_by, status, evidence_json, resolution_change_id, resolution_rationale,
      detected_at, updated_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL)
  `).run(conflictId, pair.leftId, pair.rightId, pair.leftKind, pair.rightKind, input.scope, input.relation, input.reason, input.score ?? 1, input.detectedBy, status, JSON.stringify(evidence), now, now);
    return conflictId;
}
export function upsertConflict(root, input) {
    return withTelemetryWriter(root, undefined, db => upsertConflictInDb(db, input));
}
export function resolveConflictById(root, conflictId, options) {
    const id = requireText(conflictId, 'conflict ID');
    const now = options.now ?? new Date().toISOString();
    return withTelemetryWriter(root, undefined, db => {
        const existing = db.prepare('SELECT * FROM knowledge_conflicts WHERE conflict_id = ?').get(id);
        if (!existing)
            return undefined;
        db.prepare(`
      UPDATE knowledge_conflicts
      SET status = ?, resolution_change_id = COALESCE(?, resolution_change_id),
          resolution_rationale = COALESCE(?, resolution_rationale),
          updated_at = ?, resolved_at = ?
      WHERE conflict_id = ?
    `).run(options.status, options.changeId ?? null, options.rationale ?? null, now, now, id);
        const updated = db.prepare('SELECT * FROM knowledge_conflicts WHERE conflict_id = ?').get(id);
        return mapConflictRow(updated);
    });
}
/** 当知识被取代、合并或归档时，自动闭环相关的待审冲突。 */
export function resolveConflictsForTargets(root, input) {
    const targets = [...new Set(input.entryIds.filter(Boolean))];
    if (!targets.length)
        return 0;
    const now = input.now ?? new Date().toISOString();
    return withTelemetryWriter(root, 0, db => {
        let changes = 0;
        for (const target of targets) {
            if (input.counterpartId) {
                const pair = canonicalConflictPair(target, input.counterpartId);
                const res = db.prepare(`
          UPDATE knowledge_conflicts
          SET status = ?, resolution_change_id = COALESCE(?, resolution_change_id),
              resolution_rationale = COALESCE(?, resolution_rationale),
              updated_at = ?, resolved_at = ?
          WHERE left_id = ? AND right_id = ? AND status IN ('open', 'contested')
        `).run(input.status, input.changeId ?? null, input.rationale ?? null, now, now, pair.leftId, pair.rightId);
                changes += Number(res.changes ?? 0);
            }
            else {
                const res = db.prepare(`
          UPDATE knowledge_conflicts
          SET status = ?, resolution_change_id = COALESCE(?, resolution_change_id),
              resolution_rationale = COALESCE(?, resolution_rationale),
              updated_at = ?, resolved_at = ?
          WHERE (left_id = ? OR right_id = ?) AND status IN ('open', 'contested')
        `).run(input.status, input.changeId ?? null, input.rationale ?? null, now, now, target, target);
                changes += Number(res.changes ?? 0);
            }
        }
        return changes;
    });
}
function mapConflictRow(row) {
    return {
        conflict_id: String(row.conflict_id),
        left_id: String(row.left_id),
        right_id: String(row.right_id),
        left_kind: String(row.left_kind),
        right_kind: String(row.right_kind),
        scope: row.scope === 'global' ? 'global' : 'project',
        relation: String(row.relation),
        reason: String(row.reason),
        score: Number(row.score),
        detected_by: String(row.detected_by),
        status: String(row.status),
        evidence: JSON.parse(String(row.evidence_json)),
        ...(row.resolution_change_id ? { resolution_change_id: String(row.resolution_change_id) } : {}),
        ...(row.resolution_rationale ? { resolution_rationale: String(row.resolution_rationale) } : {}),
        detected_at: String(row.detected_at),
        updated_at: String(row.updated_at),
        ...(row.resolved_at ? { resolved_at: String(row.resolved_at) } : {}),
    };
}
export function listConflicts(root, filters = {}) {
    return withTelemetryReader(root, [], (db, tables) => {
        if (!tables.has('knowledge_conflicts'))
            return [];
        const clauses = [];
        const args = [];
        if (filters.status && filters.status !== 'all') {
            if (filters.status === 'unresolved') {
                clauses.push("status IN ('open', 'contested')");
            }
            else {
                clauses.push('status = ?');
                args.push(filters.status);
            }
        }
        if (filters.entryId) {
            clauses.push('(left_id = ? OR right_id = ?)');
            args.push(filters.entryId, filters.entryId);
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const limitSql = filters.limit ? ' LIMIT ?' : '';
        if (filters.limit)
            args.push(filters.limit);
        const rows = db.prepare(`SELECT * FROM knowledge_conflicts ${where} ORDER BY updated_at DESC, conflict_id ASC${limitSql}`)
            .all(...args);
        return rows.map(mapConflictRow);
    });
}
/** 将 `kb lint` 报告中的冲突与重复发现同步到冲突账本（支持按 scope 过滤，防止跨层污染）。 */
export function syncLintConflicts(root, report, nowOrOptions = new Date().toISOString()) {
    const now = typeof nowOrOptions === 'string' ? nowOrOptions : (nowOrOptions.now ?? new Date().toISOString());
    const scopeFilter = typeof nowOrOptions === 'string' ? undefined : nowOrOptions.scopeFilter;
    const conflictFindings = report.findings.filter(item => (!scopeFilter || item.scope === scopeFilter) && (item.category === 'potential_conflict' ||
        item.category === 'exact_duplicate' ||
        item.category === 'subset_duplicate' ||
        (item.category === 'needs_review' && item.targets.length >= 2)));
    if (!conflictFindings.length)
        return 0;
    return withTelemetryWriter(root, 0, db => {
        let synced = 0;
        for (const finding of conflictFindings) {
            const leftId = finding.targets[0];
            const rightId = finding.targets[1] ?? '';
            if (!leftId)
                continue;
            const isContested = finding.category === 'needs_review' && finding.evidence.includes('contested');
            upsertConflictInDb(db, {
                leftId,
                rightId,
                leftKind: finding.storageKind === 'memory' ? 'memory' : 'wiki',
                rightKind: finding.storageKind === 'memory' ? 'memory' : 'wiki',
                scope: finding.scope,
                relation: finding.category,
                reason: finding.evidence,
                detectedBy: 'kb_lint',
                status: isContested ? 'contested' : 'open',
                evidence: [finding.id],
                now,
            });
            synced++;
        }
        return synced;
    });
}
/** 按项目/全局作用域分别同步 Lint 冲突发现，避免 local 模式下将项目冲突写入全局库或反之。 */
export function syncLintConflictsByScope(root, globalRoot, scope, report, now = new Date().toISOString()) {
    let synced = 0;
    if (scope !== 'global') {
        synced += syncLintConflicts(root, report, { now, scopeFilter: 'project' });
    }
    if (scope !== 'project') {
        const sameRoot = resolve(root) === resolve(globalRoot);
        if (!sameRoot || scope === 'global') {
            synced += syncLintConflicts(globalRoot, report, { now, scopeFilter: 'global' });
        }
    }
    return synced;
}
/** 跨多遥测根查询冲突并去重，合并后再应用最终 limit 截断。 */
export function listMergedConflicts(roots, filters = {}) {
    const seen = new Set();
    const items = [];
    for (const tRoot of roots) {
        for (const item of listConflicts(tRoot, { status: filters.status, entryId: filters.entryId, limit: filters.limit })) {
            if (!seen.has(item.conflict_id)) {
                seen.add(item.conflict_id);
                items.push(item);
            }
        }
    }
    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.conflict_id.localeCompare(b.conflict_id));
    return filters.limit ? items.slice(0, filters.limit) : items;
}
export function recordLineageEdge(root, input) {
    const fromId = requireText(input.fromId, 'lineage from_id');
    const toId = requireText(input.toId, 'lineage to_id');
    if (fromId === toId && input.fromKind === input.toKind)
        return undefined;
    const now = input.now ?? new Date().toISOString();
    const id = `lin-${stableHash([input.scope, fromId, input.fromKind, toId, input.toKind, input.relation, input.changeId ?? '']).slice(0, 16)}`;
    const evidence = [...new Set((input.evidence ?? []).filter(Boolean))];
    return withTelemetryWriter(root, undefined, db => {
        db.prepare(`
      INSERT INTO knowledge_lineage (
        id, from_id, from_kind, to_id, to_kind, relation, scope, change_id, rationale, evidence_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        rationale = COALESCE(excluded.rationale, knowledge_lineage.rationale),
        evidence_json = excluded.evidence_json
    `).run(id, fromId, input.fromKind, toId, input.toKind, input.relation, input.scope, input.changeId ?? null, input.rationale ?? null, JSON.stringify(evidence), now);
        return id;
    });
}
function mapLineageRow(row) {
    return {
        id: String(row.id),
        from_id: String(row.from_id),
        from_kind: row.from_kind === 'memory' ? 'memory' : 'wiki',
        to_id: String(row.to_id),
        to_kind: row.to_kind === 'memory' ? 'memory' : 'wiki',
        relation: String(row.relation),
        scope: row.scope === 'global' ? 'global' : 'project',
        ...(row.change_id ? { change_id: String(row.change_id) } : {}),
        ...(row.rationale ? { rationale: String(row.rationale) } : {}),
        evidence: JSON.parse(String(row.evidence_json)),
        created_at: String(row.created_at),
    };
}
export function listLineageEdges(root, entryId) {
    return withTelemetryReader(root, [], (db, tables) => {
        if (!tables.has('knowledge_lineage'))
            return [];
        const rows = entryId
            ? db.prepare('SELECT * FROM knowledge_lineage WHERE from_id = ? OR to_id = ? ORDER BY created_at DESC, id ASC')
                .all(entryId, entryId)
            : db.prepare('SELECT * FROM knowledge_lineage ORDER BY created_at DESC, id ASC').all();
        return rows.map(mapLineageRow);
    });
}
/** 汇总单条知识的全生命周期血缘图（前置、后继、合并与晋升来源）。 */
export function getKnowledgeLineage(root, entryId) {
    const edges = listLineageEdges(root, entryId);
    return {
        id: entryId,
        supersedes: edges.filter(edge => edge.from_id === entryId && (edge.relation === 'supersedes' || edge.relation === 'splits')),
        superseded_by: edges.filter(edge => edge.to_id === entryId && (edge.relation === 'supersedes' || edge.relation === 'splits')),
        merges: edges.filter(edge => edge.from_id === entryId && edge.relation === 'merges'),
        merged_into: edges.filter(edge => edge.to_id === entryId && edge.relation === 'merges'),
        promotes_to: edges.filter(edge => edge.from_id === entryId && edge.relation === 'promotes_to'),
        promoted_from: edges.filter(edge => edge.to_id === entryId && edge.relation === 'promotes_to'),
        consolidates: edges.filter(edge => edge.from_id === entryId && edge.relation === 'consolidates'),
        consolidated_into: edges.filter(edge => edge.to_id === entryId && edge.relation === 'consolidates'),
        tier_promotions: edges.filter(edge => edge.relation === 'promotes_tier' && (edge.from_id === entryId || edge.to_id === entryId)),
        conflicts: listConflicts(root, { status: 'all', entryId }),
    };
}
const LINEAGE_EDGE_KEYS = [
    'supersedes',
    'superseded_by',
    'merges',
    'merged_into',
    'promotes_to',
    'promoted_from',
    'consolidates',
    'consolidated_into',
    'tier_promotions',
];
/** 跨多遥测根动态合并单条知识的完整血缘边与冲突记录。 */
export function getMergedKnowledgeLineage(roots, entryId) {
    const uniqueRoots = [...new Set(roots.map(item => resolve(item)))];
    if (uniqueRoots.length === 1)
        return getKnowledgeLineage(uniqueRoots[0], entryId);
    const merged = {
        id: entryId,
        supersedes: [],
        superseded_by: [],
        merges: [],
        merged_into: [],
        promotes_to: [],
        promoted_from: [],
        consolidates: [],
        consolidated_into: [],
        tier_promotions: [],
        conflicts: [],
    };
    const seenEdge = new Set();
    const seenConf = new Set();
    for (const tRoot of uniqueRoots) {
        const part = getKnowledgeLineage(tRoot, entryId);
        for (const key of LINEAGE_EDGE_KEYS) {
            for (const edge of part[key]) {
                const composite = `${key}:${edge.id}`;
                if (!seenEdge.has(composite)) {
                    seenEdge.add(composite);
                    merged[key].push(edge);
                }
            }
        }
        for (const conflict of part.conflicts) {
            if (!seenConf.has(conflict.conflict_id)) {
                seenConf.add(conflict.conflict_id);
                merged.conflicts.push(conflict);
            }
        }
    }
    return merged;
}
export function readSyncStateMap(root, targetProfile) {
    return withTelemetryReader(root, new Map(), (db, tables) => {
        const map = new Map();
        if (!tables.has('export_sync_state'))
            return map;
        const rows = db.prepare('SELECT * FROM export_sync_state WHERE target_profile = ?').all(targetProfile);
        for (const row of rows) {
            const rec = {
                target_profile: String(row.target_profile),
                adapter: String(row.adapter),
                local_id: String(row.local_id),
                external_id: String(row.external_id),
                ...(row.external_url ? { external_url: String(row.external_url) } : {}),
                content_sha256: String(row.content_sha256),
                telemetry_sha256: String(row.telemetry_sha256),
                metadata_sha256: String(row.metadata_sha256),
                ...(row.remote_revision ? { remote_revision: String(row.remote_revision) } : {}),
                sync_status: String(row.sync_status),
                ...(row.last_error ? { last_error: String(row.last_error) } : {}),
                last_synced_at: String(row.last_synced_at),
            };
            map.set(rec.local_id, rec);
        }
        return map;
    });
}
export function upsertSyncState(root, record) {
    withTelemetryWriter(root, undefined, db => {
        db.prepare(`
      INSERT INTO export_sync_state (
        target_profile, adapter, local_id, external_id, external_url,
        content_sha256, telemetry_sha256, metadata_sha256, remote_revision,
        sync_status, last_error, last_synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(target_profile, local_id) DO UPDATE SET
        adapter = excluded.adapter,
        external_id = excluded.external_id,
        external_url = COALESCE(excluded.external_url, export_sync_state.external_url),
        content_sha256 = excluded.content_sha256,
        telemetry_sha256 = excluded.telemetry_sha256,
        metadata_sha256 = excluded.metadata_sha256,
        remote_revision = COALESCE(excluded.remote_revision, export_sync_state.remote_revision),
        sync_status = excluded.sync_status,
        last_error = excluded.last_error,
        last_synced_at = excluded.last_synced_at
    `).run(record.target_profile, record.adapter, record.local_id, record.external_id, record.external_url ?? null, record.content_sha256, record.telemetry_sha256, record.metadata_sha256, record.remote_revision ?? null, record.sync_status, record.last_error ?? null, record.last_synced_at);
    });
}
export function parseSinceOption(since, nowMs = Date.now()) {
    if (!since)
        return undefined;
    const trimmed = since.trim();
    const rel = /^(\d+)([dhm])$/i.exec(trimmed);
    if (rel) {
        const amount = Number(rel[1]);
        const unit = rel[2].toLowerCase();
        const mult = unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : 60_000;
        return new Date(nowMs - amount * mult).toISOString();
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed)) {
        throw new InputError(`Invalid --since value "${since}". Use 7d, 24h, 30m, or an ISO date.`);
    }
    return new Date(parsed).toISOString();
}
export function readItemTelemetryMap(root, options = {}) {
    return withTelemetryReader(root, new Map(), (db, tables) => {
        const map = new Map();
        if (!tables.has('usage_events'))
            return map;
        const clauses = [];
        const args = [];
        if (options.storageScope) {
            clauses.push('u.storage_scope = ?');
            args.push(options.storageScope);
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const hasQueries = tables.has('query_events');
        const rows = db.prepare(`
      SELECT u.knowledge_id, u.storage_kind, u.storage_scope, u.event_type, u.outcome, u.timestamp,
        ${hasQueries ? 'q.query_norm' : 'NULL'} AS query_norm
      FROM usage_events u
      ${hasQueries ? 'LEFT JOIN query_events q ON q.id = u.query_event_id' : ''}
      ${where}
    `).all(...args);
        const queryCounts = new Map();
        for (const row of rows) {
            if (row.storage_kind === 'code')
                continue;
            const key = `${row.storage_kind}:${row.storage_scope}:${row.knowledge_id}`;
            let summary = map.get(key);
            if (!summary) {
                summary = {
                    search_hits: 0,
                    read_count: 0,
                    helpful_count: 0,
                    adopted_count: 0,
                    ineffective_count: 0,
                    not_applicable_count: 0,
                    conflict_count: 0,
                    window_hits: 0,
                    window_reads: 0,
                    top_queries: [],
                };
                map.set(key, summary);
            }
            const inWindow = !options.sinceIso || row.timestamp >= options.sinceIso;
            if (row.event_type === 'hit') {
                summary.search_hits++;
                if (inWindow)
                    summary.window_hits++;
                if (!summary.last_hit_at || row.timestamp > summary.last_hit_at)
                    summary.last_hit_at = row.timestamp;
                if (row.query_norm && inWindow) {
                    let qc = queryCounts.get(key);
                    if (!qc)
                        queryCounts.set(key, (qc = new Map()));
                    qc.set(row.query_norm, (qc.get(row.query_norm) ?? 0) + 1);
                }
            }
            else if (row.event_type === 'read') {
                summary.read_count++;
                if (inWindow)
                    summary.window_reads++;
                if (!summary.last_read_at || row.timestamp > summary.last_read_at)
                    summary.last_read_at = row.timestamp;
            }
            else if (row.event_type === 'feedback') {
                if (!summary.last_feedback_at || row.timestamp > summary.last_feedback_at)
                    summary.last_feedback_at = row.timestamp;
                if (row.outcome === 'adopted')
                    summary.adopted_count++;
                else if (row.outcome === 'helpful')
                    summary.helpful_count++;
                else if (row.outcome === 'ineffective')
                    summary.ineffective_count++;
                else if (row.outcome === 'not_applicable')
                    summary.not_applicable_count++;
                else if (row.outcome === 'conflict')
                    summary.conflict_count++;
            }
        }
        for (const [key, qc] of queryCounts) {
            const summary = map.get(key);
            summary.top_queries = [...qc.entries()]
                .map(([query, count]) => ({ query, count }))
                .sort((a, b) => b.count - a.count || a.query.localeCompare(b.query))
                .slice(0, 5);
        }
        return map;
    });
}
function listAllMemories(layer) {
    if (!layer.memory)
        return [];
    const all = [];
    for (let page = 1;; page++) {
        const batch = layer.memory.list({ limit: 100, page, status: 'active' });
        all.push(...batch.results);
        if (!batch.pagination || batch.pagination.nextPage === null)
            break;
    }
    return all;
}
export function telemetryRootsForScope(root, globalRoot, scope) {
    const roots = [];
    if (scope !== 'global')
        roots.push(resolve(root));
    if (scope !== 'project' && globalRoot && resolve(globalRoot) !== resolve(root)) {
        roots.push(resolve(globalRoot));
    }
    else if (scope === 'global' && globalRoot) {
        roots.push(resolve(globalRoot));
    }
    return [...new Set(roots)];
}
/** 生成面向知识整理 Skill 的查询热点、使用健康度、冲突与替换血缘分析报告。 */
export function computeKnowledgeAnalytics(options) {
    const scope = options.scope ?? 'local';
    const nowMs = options.nowMs ?? Date.now();
    const sinceIso = parseSinceOption(options.since, nowMs);
    const topLimit = Math.max(1, Math.min(100, options.limit ?? 20));
    const telemetryRoots = telemetryRootsForScope(options.root, options.globalRoot, scope);
    const queryAgg = new Map();
    let totalQueries = 0;
    let zeroHitTotal = 0;
    let truncatedTotal = 0;
    const feedbackTotals = { total: 0, adopted: 0, helpful: 0, ineffective: 0, not_applicable: 0, conflict: 0 };
    const allConflicts = [];
    const seenConflictIds = new Set();
    const allLineage = [];
    const seenLineageIds = new Set();
    const mergedItemTelemetry = new Map();
    for (const tRoot of telemetryRoots) {
        withTelemetryReader(tRoot, undefined, (db, tables) => {
            if (tables.has('query_events')) {
                const where = sinceIso ? 'WHERE timestamp >= ?' : '';
                const rows = db.prepare(`SELECT query_norm, query_raw, scope, total_hits, omitted_constraint_ids_json, zero_hit, timestamp FROM query_events ${where}`)
                    .all(...(sinceIso ? [sinceIso] : []));
                for (const row of rows) {
                    totalQueries++;
                    const omitted = JSON.parse(row.omitted_constraint_ids_json);
                    if (row.zero_hit)
                        zeroHitTotal++;
                    if (omitted.length > 0)
                        truncatedTotal++;
                    let entry = queryAgg.get(row.query_norm);
                    if (!entry) {
                        entry = {
                            query: row.query_raw,
                            count: 0,
                            hitsSum: 0,
                            zeroHits: 0,
                            truncatedCount: 0,
                            omittedSum: 0,
                            scopes: new Set(),
                            lastSeen: row.timestamp,
                        };
                        queryAgg.set(row.query_norm, entry);
                    }
                    entry.count++;
                    entry.hitsSum += row.total_hits;
                    if (row.zero_hit)
                        entry.zeroHits++;
                    if (omitted.length > 0) {
                        entry.truncatedCount++;
                        entry.omittedSum += omitted.length;
                    }
                    entry.scopes.add(row.scope);
                    if (row.timestamp > entry.lastSeen) {
                        entry.lastSeen = row.timestamp;
                        entry.query = row.query_raw;
                    }
                }
            }
            if (tables.has('usage_events')) {
                const where = sinceIso ? "WHERE event_type = 'feedback' AND timestamp >= ?" : "WHERE event_type = 'feedback'";
                const fbRows = db.prepare(`SELECT outcome, count(*) AS cnt FROM usage_events ${where} GROUP BY outcome`)
                    .all(...(sinceIso ? [sinceIso] : []));
                for (const row of fbRows) {
                    const count = Number(row.cnt);
                    feedbackTotals.total += count;
                    if (row.outcome === 'adopted')
                        feedbackTotals.adopted += count;
                    else if (row.outcome === 'helpful')
                        feedbackTotals.helpful += count;
                    else if (row.outcome === 'ineffective')
                        feedbackTotals.ineffective += count;
                    else if (row.outcome === 'not_applicable')
                        feedbackTotals.not_applicable += count;
                    else if (row.outcome === 'conflict')
                        feedbackTotals.conflict += count;
                }
            }
        });
        for (const [key, item] of readItemTelemetryMap(tRoot, { sinceIso })) {
            if (!mergedItemTelemetry.has(key))
                mergedItemTelemetry.set(key, item);
        }
        for (const conflict of listConflicts(tRoot, { status: 'all' })) {
            if (!seenConflictIds.has(conflict.conflict_id)) {
                seenConflictIds.add(conflict.conflict_id);
                allConflicts.push(conflict);
            }
        }
        for (const edge of listLineageEdges(tRoot)) {
            if (!seenLineageIds.has(edge.id)) {
                seenLineageIds.add(edge.id);
                allLineage.push(edge);
            }
        }
    }
    const promotedMemoryIds = new Set();
    for (const edge of allLineage) {
        if (edge.relation === 'promotes_to' && edge.from_kind === 'memory') {
            promotedMemoryIds.add(normalizeLineageRef(edge.from_id).id);
        }
        else if ((edge.relation === 'merges' || edge.relation === 'supersedes') && edge.to_kind === 'memory') {
            promotedMemoryIds.add(normalizeLineageRef(edge.to_id).id);
        }
    }
    const itemEntries = [];
    const promotionCandidates = [];
    const staleOrCold = [];
    const combineUsage = (storageKind, layerScope, id, base) => {
        const t = mergedItemTelemetry.get(`${storageKind}:${layerScope}:${id}`);
        const searchHits = sinceIso ? (t?.window_hits ?? 0) : Math.max(base?.searchHits ?? 0, t?.search_hits ?? 0);
        const readCount = sinceIso ? (t?.window_reads ?? 0) : Math.max(base?.readCount ?? 0, t?.read_count ?? 0);
        const adoptedCount = t?.adopted_count ?? 0;
        const helpfulOnly = t?.helpful_count ?? 0;
        const helpfulTotal = Math.max(base?.helpfulCount ?? 0, adoptedCount + helpfulOnly);
        const ineffectiveCount = Math.max(base?.ineffectiveCount ?? 0, t?.ineffective_count ?? 0);
        const conflictCount = Math.max(base?.conflictCount ?? 0, t?.conflict_count ?? 0);
        return {
            searchHits,
            readCount,
            helpfulTotal,
            adoptedCount,
            ineffectiveCount,
            conflictCount,
            topQueries: (t?.top_queries ?? []).map(item => item.query),
        };
    };
    for (const layer of options.layers) {
        if (layer.wiki?.hasWiki()) {
            const usageMap = layer.wiki.getUsageMap();
            for (const page of readWikiPages(layer.wiki.root)) {
                if (page.entry?.status === 'deprecated')
                    continue;
                // 同步活跃 Wiki frontmatter 的晋升/合并/替换引用作为兜底，防止 telemetry.db 重建或跨层更新后重复提示。
                for (const list of [page.entry?.promotedFrom, page.entry?.mergedFrom, page.entry?.supersedes]) {
                    for (const raw of list ?? []) {
                        const ref = normalizeLineageRef(raw);
                        if (ref.kind === 'memory')
                            promotedMemoryIds.add(ref.id);
                    }
                }
                const kind = page.entry?.mode ?? 'reference';
                const base = usageMap.get(page.id);
                const u = combineUsage('wiki', layer.scope, page.id, base);
                const freshness = computeDecayFactor({
                    kind,
                    contentChangedAt: base?.contentChangedAt ?? page.updatedAt,
                    readCount: base?.readCount ?? u.readCount,
                    helpfulCount: base?.helpfulCount ?? u.helpfulTotal,
                    ineffectiveCount: base?.ineffectiveCount ?? u.ineffectiveCount,
                    conflictCount: base?.conflictCount ?? u.conflictCount,
                    nowMs,
                });
                itemEntries.push({
                    id: page.id,
                    kind,
                    storage_kind: 'wiki',
                    scope: layer.scope,
                    title: page.title,
                    search_hits: u.searchHits,
                    read_count: u.readCount,
                    helpful_count: u.helpfulTotal,
                    adopted_count: u.adoptedCount,
                    ineffective_count: u.ineffectiveCount,
                    conflict_count: u.conflictCount,
                    freshness: Number(freshness.toFixed(4)),
                    top_queries: u.topQueries,
                });
                if (freshness < 0.5 || (u.searchHits === 0 && u.readCount === 0)) {
                    staleOrCold.push({
                        id: page.id,
                        kind,
                        scope: layer.scope,
                        title: page.title,
                        search_hits: u.searchHits,
                        read_count: u.readCount,
                        freshness: Number(freshness.toFixed(4)),
                    });
                }
            }
        }
    }
    for (const layer of options.layers) {
        if (layer.memory) {
            const usageMap = layer.memory.getUsageMap();
            for (const mem of listAllMemories(layer)) {
                const base = usageMap.get(mem.id);
                const u = combineUsage('memory', layer.scope, mem.id, base);
                const freshness = computeDecayFactor({
                    kind: 'episodic',
                    contentChangedAt: base?.contentChangedAt ?? mem.updatedAt,
                    readCount: base?.readCount ?? u.readCount,
                    helpfulCount: base?.helpfulCount ?? u.helpfulTotal,
                    ineffectiveCount: base?.ineffectiveCount ?? u.ineffectiveCount,
                    conflictCount: base?.conflictCount ?? u.conflictCount,
                    nowMs,
                });
                const title = mem.content.replace(/\s+/g, ' ').trim().slice(0, 80);
                itemEntries.push({
                    id: mem.id,
                    kind: 'episodic',
                    storage_kind: 'memory',
                    scope: layer.scope,
                    title,
                    search_hits: u.searchHits,
                    read_count: u.readCount,
                    helpful_count: u.helpfulTotal,
                    adopted_count: u.adoptedCount,
                    ineffective_count: u.ineffectiveCount,
                    conflict_count: u.conflictCount,
                    freshness: Number(freshness.toFixed(4)),
                    top_queries: u.topQueries,
                });
                const onlyNegativeFeedback = (u.conflictCount > 0 || u.ineffectiveCount > 0) && u.helpfulTotal === 0;
                if (mem.recordKind !== 'fuzzy' && !promotedMemoryIds.has(mem.id) && !mem.supersededBy && !onlyNegativeFeedback &&
                    (u.searchHits >= 2 || u.readCount >= 2 || u.helpfulTotal >= 1)) {
                    promotionCandidates.push({
                        id: mem.id,
                        scope: layer.scope,
                        type: mem.type,
                        scene: mem.scene,
                        snippet: title,
                        search_hits: u.searchHits,
                        read_count: u.readCount,
                        helpful_count: u.helpfulTotal,
                        adopted_count: u.adoptedCount,
                    });
                }
                if (freshness < 0.5 || (u.searchHits === 0 && u.readCount === 0)) {
                    staleOrCold.push({
                        id: mem.id,
                        kind: 'episodic',
                        scope: layer.scope,
                        title,
                        search_hits: u.searchHits,
                        read_count: u.readCount,
                        freshness: Number(freshness.toFixed(4)),
                    });
                }
            }
        }
    }
    const queryList = [...queryAgg.values()];
    const topQueries = [...queryList]
        .sort((a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen))
        .slice(0, topLimit)
        .map(item => ({
        query: item.query,
        count: item.count,
        avg_hits: Number((item.hitsSum / item.count).toFixed(2)),
        zero_hits: item.zeroHits,
        last_seen: item.lastSeen,
    }));
    const zeroHitQueries = queryList
        .filter(item => item.zeroHits > 0)
        .sort((a, b) => b.zeroHits - a.zeroHits || b.lastSeen.localeCompare(a.lastSeen))
        .slice(0, topLimit)
        .map(item => ({
        query: item.query,
        count: item.zeroHits,
        last_seen: item.lastSeen,
        scopes: [...item.scopes].sort(),
    }));
    const truncatedQueries = queryList
        .filter(item => item.truncatedCount > 0)
        .sort((a, b) => b.truncatedCount - a.truncatedCount || b.omittedSum - a.omittedSum)
        .slice(0, topLimit)
        .map(item => ({
        query: item.query,
        count: item.truncatedCount,
        omitted_count: item.omittedSum,
        last_seen: item.lastSeen,
    }));
    const hotspots = [...itemEntries]
        .filter(item => item.search_hits > 0 || item.read_count > 0 || item.helpful_count > 0)
        .sort((a, b) => (b.search_hits + b.read_count * 2 + b.helpful_count * 3) - (a.search_hits + a.read_count * 2 + a.helpful_count * 3) || a.id.localeCompare(b.id))
        .slice(0, topLimit);
    const highHitLowRead = itemEntries
        .filter(item => item.search_hits >= 3 && item.read_count / item.search_hits <= 0.25)
        .map(item => ({
        id: item.id,
        kind: item.kind,
        scope: item.scope,
        title: item.title,
        search_hits: item.search_hits,
        read_count: item.read_count,
        read_ratio: Number((item.read_count / item.search_hits).toFixed(3)),
    }))
        .sort((a, b) => b.search_hits - a.search_hits || a.read_ratio - b.read_ratio)
        .slice(0, topLimit);
    const highNegativeFeedback = itemEntries
        .filter(item => item.ineffective_count > 0 || item.conflict_count > 0)
        .map(item => ({
        id: item.id,
        kind: item.kind,
        scope: item.scope,
        title: item.title,
        ineffective_count: item.ineffective_count,
        conflict_count: item.conflict_count,
        freshness: item.freshness,
    }))
        .sort((a, b) => (b.conflict_count * 2 + b.ineffective_count) - (a.conflict_count * 2 + a.ineffective_count))
        .slice(0, topLimit);
    promotionCandidates.sort((a, b) => (b.helpful_count * 3 + b.read_count * 2 + b.search_hits) - (a.helpful_count * 3 + a.read_count * 2 + a.search_hits));
    staleOrCold.sort((a, b) => a.freshness - b.freshness || a.search_hits - b.search_hits);
    const byRelation = {
        supersedes: 0,
        merges: 0,
        splits: 0,
        promotes_to: 0,
        consolidates: 0,
        promotes_tier: 0,
    };
    for (const edge of allLineage) {
        if (edge.relation in byRelation)
            byRelation[edge.relation]++;
    }
    const openConflicts = allConflicts.filter(item => item.status === 'open');
    const contestedConflicts = allConflicts.filter(item => item.status === 'contested');
    const resolvedConflicts = allConflicts.filter(item => item.status.startsWith('resolved_') || item.status === 'dismissed');
    return {
        schema_version: 'evolve-kb-analytics/1.0',
        scope,
        generated_at: new Date(nowMs).toISOString(),
        window: {
            ...(sinceIso ? { since: sinceIso } : {}),
            until: new Date(nowMs).toISOString(),
        },
        queries: {
            total: totalQueries,
            zero_hit_total: zeroHitTotal,
            truncated_total: truncatedTotal,
            top_queries: topQueries,
            zero_hit_queries: zeroHitQueries,
            truncated_queries: truncatedQueries,
        },
        feedback: feedbackTotals,
        items: {
            hotspots,
            high_hit_low_read: highHitLowRead,
            high_negative_feedback: highNegativeFeedback,
            promotion_candidates: promotionCandidates.slice(0, topLimit),
            stale_or_cold: staleOrCold.slice(0, topLimit),
        },
        conflicts: {
            total: allConflicts.length,
            open: openConflicts.length,
            contested: contestedConflicts.length,
            resolved: resolvedConflicts.length,
            items: allConflicts.filter(item => item.status === 'open' || item.status === 'contested').slice(0, topLimit),
        },
        lineage: {
            total_edges: allLineage.length,
            by_relation: byRelation,
            recent: allLineage.slice(0, topLimit),
        },
    };
}
export function renderKbAnalyticsCompact(report) {
    const lines = [
        `kb analytics | scope: ${report.scope} | queries: ${report.queries.total} (zero_hit=${report.queries.zero_hit_total}, truncated=${report.queries.truncated_total}) | feedback: +${report.feedback.adopted + report.feedback.helpful} / -${report.feedback.ineffective} / !${report.feedback.conflict}`,
        `conflicts: open=${report.conflicts.open}, contested=${report.conflicts.contested}, resolved=${report.conflicts.resolved} | lineage: total=${report.lineage.total_edges} (supersedes=${report.lineage.by_relation.supersedes}, merges=${report.lineage.by_relation.merges}, promotes_to=${report.lineage.by_relation.promotes_to})`,
    ];
    if (report.queries.top_queries.length) {
        lines.push('', '[top_queries]');
        for (const q of report.queries.top_queries.slice(0, 10)) {
            lines.push(`- ${JSON.stringify(q.query)} | count=${q.count}, avg_hits=${q.avg_hits}, zero=${q.zero_hits}`);
        }
    }
    if (report.queries.zero_hit_queries.length) {
        lines.push('', '[zero_hit_queries]');
        for (const q of report.queries.zero_hit_queries.slice(0, 10)) {
            lines.push(`- ${JSON.stringify(q.query)} | count=${q.count} | scopes=${q.scopes.join(',')}`);
        }
    }
    if (report.items.hotspots.length) {
        lines.push('', '[hotspots]');
        for (const item of report.items.hotspots.slice(0, 10)) {
            lines.push(`- ${item.id} (${item.kind}/${item.scope}) | hits=${item.search_hits}, reads=${item.read_count}, +${item.helpful_count}, -${item.ineffective_count}, !${item.conflict_count}, freshness=${item.freshness.toFixed(2)} | ${item.title}`);
        }
    }
    if (report.items.promotion_candidates.length) {
        lines.push('', '[promotion_candidates]');
        lines.push('hint: creating a new Wiki or updating/merging into an existing Wiki to absorb candidates MUST include promoted_from: ["memory:<id>"].');
        for (const item of report.items.promotion_candidates.slice(0, 10)) {
            lines.push(`- ${item.id} (${item.type}) | hits=${item.search_hits}, reads=${item.read_count}, +${item.helpful_count} | ${item.snippet}`);
        }
        if (report.items.promotion_candidates.length > 10) {
            lines.push(`... (+${report.items.promotion_candidates.length - 10} more; run kb analytics without --format compact or raise --limit to inspect all)`);
        }
    }
    if (report.conflicts.items.length) {
        lines.push('', '[unresolved_conflicts]');
        for (const c of report.conflicts.items.slice(0, 10)) {
            lines.push(`- ${c.conflict_id} [${c.status}] ${c.left_id} <-> ${c.right_id || '(feedback)'} (${c.relation}): ${c.reason}`);
        }
    }
    return lines.join('\n') + '\n';
}
