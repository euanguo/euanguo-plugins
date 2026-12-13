import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { InputError, requireText, writeJsonAtomic, writeTextAtomic } from './common.js';
import { computeDecayFactor } from './knowledge-decay.js';
import { contentSha256 } from './knowledge-reads.js';
import { computeKnowledgeAnalytics, listConflicts, listLineageEdges, parseSinceOption, readItemTelemetryMap, readSyncStateMap, telemetryRootsForScope, upsertSyncState, } from './knowledge-telemetry.js';
import { readExporterSettings } from './memory-config.js';
import { readWikiPages } from './wiki.js';
export const KNOWLEDGE_EXPORT_IR_VERSION = 'evolve-kb-export/1.0';
export const KNOWLEDGE_EXPORT_REPORT_VERSION = 'evolve-kb-export-report/1.0';
const NOTION_API_BASE = 'https://api.notion.com/v1';
const NOTION_API_VERSION = '2022-06-28';
function sha256Of(value) {
    return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}
function authorityFor(kind) {
    return kind === 'constraint' ? 'binding' : kind === 'reference' ? 'advisory' : 'unverified_episodic';
}
function summarizeActions(target, targetProfile, dryRun, exportedAt, actions, extra) {
    return {
        schema_version: KNOWLEDGE_EXPORT_REPORT_VERSION,
        target,
        target_profile: targetProfile,
        dry_run: dryRun,
        exported_at: exportedAt,
        summary: {
            total: actions.length,
            created: actions.filter(a => a.action === 'create').length,
            updated_content: actions.filter(a => a.action === 'update_content').length,
            updated_props: actions.filter(a => a.action === 'update_props').length,
            archived: actions.filter(a => a.action === 'archive').length,
            skipped: actions.filter(a => a.action === 'skip').length,
            errors: actions.filter(a => a.action === 'error').length,
        },
        ...(extra?.target_location ? { target_location: extra.target_location } : {}),
        actions,
        ...(extra?.bundle ? { bundle: extra.bundle } : {}),
    };
}
function listAllMemoriesForExport(layer, includeDeprecated) {
    if (!layer.memory)
        return [];
    const all = [];
    const status = includeDeprecated ? 'all' : 'active';
    for (let page = 1;; page++) {
        const batch = layer.memory.list({ limit: 100, page, status });
        all.push(...batch.results);
        if (!batch.pagination || batch.pagination.nextPage === null)
            break;
    }
    return all;
}
/** 构造规范化导出中间表示（Export IR），聚合正文、元数据、遥测热点、冲突与血缘关系。 */
export function buildKnowledgeExportBundle(options) {
    const scope = options.scope ?? 'local';
    const nowMs = options.nowMs ?? Date.now();
    const sinceIso = parseSinceOption(options.since, nowMs);
    const includeDeprecated = Boolean(options.includeDeprecated);
    const analytics = computeKnowledgeAnalytics({
        root: options.root,
        globalRoot: options.globalRoot,
        scope,
        layers: options.layers,
        since: options.since,
        nowMs,
    });
    const telemetryRoots = telemetryRootsForScope(options.root, options.globalRoot, scope);
    const telemetryByKey = new Map();
    const conflictsByItem = new Map();
    const lineageByItem = new Map();
    const seenConflict = new Set();
    const seenLineage = new Set();
    for (const tRoot of telemetryRoots) {
        for (const [k, v] of readItemTelemetryMap(tRoot, { sinceIso })) {
            if (!telemetryByKey.has(k))
                telemetryByKey.set(k, v);
        }
        for (const conflict of listConflicts(tRoot, { status: 'all' })) {
            if (seenConflict.has(conflict.conflict_id))
                continue;
            seenConflict.add(conflict.conflict_id);
            for (const id of [conflict.left_id, conflict.right_id].filter(Boolean)) {
                const list = conflictsByItem.get(id) ?? [];
                list.push(conflict);
                conflictsByItem.set(id, list);
            }
        }
        for (const edge of listLineageEdges(tRoot)) {
            if (seenLineage.has(edge.id))
                continue;
            seenLineage.add(edge.id);
            for (const id of [edge.from_id, edge.to_id]) {
                const list = lineageByItem.get(id) ?? [];
                list.push(edge);
                lineageByItem.set(id, list);
            }
        }
    }
    const buildUsage = (storageKind, layerScope, id, decayKind, updatedAt, base) => {
        const t = telemetryByKey.get(`${storageKind}:${layerScope}:${id}`);
        const searchHits = Math.max(base?.searchHits ?? 0, t?.search_hits ?? 0);
        const readCount = Math.max(base?.readCount ?? 0, t?.read_count ?? 0);
        const adoptedCount = t?.adopted_count ?? 0;
        const helpfulCount = Math.max(base?.helpfulCount ?? 0, (t?.helpful_count ?? 0) + adoptedCount);
        const ineffectiveCount = Math.max(base?.ineffectiveCount ?? 0, t?.ineffective_count ?? 0);
        const conflictCount = Math.max(base?.conflictCount ?? 0, t?.conflict_count ?? 0);
        const freshness = computeDecayFactor({
            kind: decayKind,
            contentChangedAt: base?.contentChangedAt ?? updatedAt,
            readCount,
            helpfulCount,
            ineffectiveCount,
            conflictCount,
            nowMs,
        });
        return {
            search_hits: searchHits,
            read_count: readCount,
            helpful_count: helpfulCount,
            adopted_count: adoptedCount,
            ineffective_count: ineffectiveCount,
            not_applicable_count: t?.not_applicable_count ?? 0,
            conflict_count: conflictCount,
            window_hits: t?.window_hits ?? 0,
            window_reads: t?.window_reads ?? 0,
            ...(base?.lastHitAt || t?.last_hit_at ? { last_hit_at: t?.last_hit_at ?? base?.lastHitAt } : {}),
            ...(base?.lastReadAt || t?.last_read_at ? { last_read_at: t?.last_read_at ?? base?.lastReadAt } : {}),
            ...(base?.lastFeedbackAt || t?.last_feedback_at ? { last_feedback_at: t?.last_feedback_at ?? base?.lastFeedbackAt } : {}),
            freshness: Number(freshness.toFixed(4)),
            top_queries: t?.top_queries ?? [],
        };
    };
    const buildLineage = (id) => {
        const edges = lineageByItem.get(id) ?? [];
        return {
            supersedes: edges.filter(edge => edge.from_id === id && (edge.relation === 'supersedes' || edge.relation === 'splits')),
            superseded_by: edges.filter(edge => edge.to_id === id && (edge.relation === 'supersedes' || edge.relation === 'splits')),
            merges: edges.filter(edge => edge.from_id === id && edge.relation === 'merges'),
            merged_into: edges.filter(edge => edge.to_id === id && edge.relation === 'merges'),
            promotes_to: edges.filter(edge => edge.from_id === id && edge.relation === 'promotes_to'),
            promoted_from: edges.filter(edge => edge.to_id === id && edge.relation === 'promotes_to'),
        };
    };
    const entries = [];
    for (const layer of options.layers) {
        if (options.kind !== 'episodic' && layer.wiki?.hasWiki()) {
            const usageMap = layer.wiki.getUsageMap();
            for (const page of readWikiPages(layer.wiki.root)) {
                const kind = page.entry?.mode ?? 'reference';
                const status = page.entry?.status ?? 'active';
                if (options.kind && kind !== options.kind)
                    continue;
                if (!includeDeprecated && status === 'deprecated')
                    continue;
                if (options.categories?.length && !page.entry?.categories?.some(cat => options.categories.includes(cat)))
                    continue;
                if (sinceIso && page.updatedAt < sinceIso)
                    continue;
                const usage = buildUsage('wiki', layer.scope, page.id, kind, page.updatedAt, usageMap.get(page.id));
                const lineage = buildLineage(page.id);
                const conflicts = conflictsByItem.get(page.id) ?? [];
                const supersededBy = page.entry?.supersededBy ?? lineage.superseded_by[0]?.from_id;
                const metadataPayload = {
                    title: page.title,
                    kind,
                    status,
                    scope: layer.scope,
                    categories: page.entry?.categories ?? [],
                    entry_scope: page.entry?.scope ?? ['project'],
                    keywords: page.entry?.keywords ?? [],
                    repositories: page.entry?.repositories ?? [],
                    confidence: page.entry?.confidence ?? null,
                    conflicts_with: page.entry?.conflictsWith ?? [],
                    supersedes: page.entry?.supersedes ?? [],
                    superseded_by: supersededBy ?? null,
                    promoted_from: page.entry?.promotedFrom ?? [],
                    merged_from: page.entry?.mergedFrom ?? [],
                    sources: page.sources,
                };
                const telemetryPayload = {
                    search_hits: usage.search_hits,
                    read_count: usage.read_count,
                    helpful_count: usage.helpful_count,
                    adopted_count: usage.adopted_count,
                    ineffective_count: usage.ineffective_count,
                    conflict_count: usage.conflict_count,
                    freshness: usage.freshness,
                    open_conflicts: conflicts.filter(c => c.status === 'open' || c.status === 'contested').map(c => c.conflict_id),
                };
                entries.push({
                    local_id: `wiki:${layer.scope}:${page.id}`,
                    id: page.id,
                    raw_id: page.id,
                    storage_kind: 'wiki',
                    kind,
                    scope: layer.scope,
                    status,
                    authority: authorityFor(kind),
                    title: page.title,
                    snippet: page.snippet,
                    content: page.body,
                    sources: page.sources,
                    categories: page.entry?.categories ?? [],
                    entry_scope: page.entry?.scope ?? ['project'],
                    keywords: page.entry?.keywords ?? [],
                    repositories: page.entry?.repositories ?? [],
                    ...(page.entry?.confidence ? { confidence: page.entry.confidence } : {}),
                    conflicts_with: page.entry?.conflictsWith ?? [],
                    supersedes: page.entry?.supersedes ?? [],
                    ...(supersededBy ? { superseded_by: supersededBy } : {}),
                    promoted_from: page.entry?.promotedFrom ?? [],
                    merged_from: page.entry?.mergedFrom ?? [],
                    updated_at: page.updatedAt,
                    content_sha256: contentSha256(page.body),
                    metadata_sha256: sha256Of(metadataPayload),
                    telemetry_sha256: sha256Of(telemetryPayload),
                    usage,
                    lineage,
                    conflicts,
                    wikilinks: page.links,
                });
            }
        }
        if ((!options.kind || options.kind === 'episodic') && !options.categories?.length && layer.memory) {
            const usageMap = layer.memory.getUsageMap();
            for (const mem of listAllMemoriesForExport(layer, includeDeprecated)) {
                if (sinceIso && mem.updatedAt < sinceIso)
                    continue;
                const status = mem.status === 'active' ? 'active' : 'deprecated';
                const usage = buildUsage('memory', layer.scope, mem.id, 'episodic', mem.updatedAt, usageMap.get(mem.id));
                const lineage = buildLineage(mem.id);
                const conflicts = conflictsByItem.get(mem.id) ?? [];
                const title = `[${mem.type}] ${mem.content.replace(/\s+/g, ' ').trim().slice(0, 72)}`;
                const supersededBy = mem.supersededBy ?? lineage.superseded_by[0]?.from_id;
                const metadataPayload = {
                    title,
                    kind: 'episodic',
                    status,
                    scope: layer.scope,
                    type: mem.type,
                    scene: mem.scene,
                    session: mem.session,
                    priority: mem.priority,
                    superseded_by: supersededBy ?? null,
                    sources: mem.sourceMessageIds,
                };
                const telemetryPayload = {
                    search_hits: usage.search_hits,
                    read_count: usage.read_count,
                    helpful_count: usage.helpful_count,
                    adopted_count: usage.adopted_count,
                    ineffective_count: usage.ineffective_count,
                    conflict_count: usage.conflict_count,
                    freshness: usage.freshness,
                    open_conflicts: conflicts.filter(c => c.status === 'open' || c.status === 'contested').map(c => c.conflict_id),
                };
                entries.push({
                    local_id: `memory:${layer.scope}:${mem.id}`,
                    id: mem.id,
                    raw_id: mem.id,
                    storage_kind: 'memory',
                    kind: 'episodic',
                    scope: layer.scope,
                    status,
                    authority: 'unverified_episodic',
                    title,
                    snippet: mem.content.replace(/\s+/g, ' ').trim().slice(0, 160),
                    content: mem.content,
                    sources: mem.sourceMessageIds,
                    categories: [],
                    entry_scope: [],
                    keywords: [],
                    repositories: [],
                    conflicts_with: [],
                    supersedes: lineage.supersedes.map(edge => edge.to_id),
                    ...(supersededBy ? { superseded_by: supersededBy } : {}),
                    promoted_from: [],
                    merged_from: [],
                    type: mem.type,
                    scene: mem.scene,
                    session: mem.session,
                    priority: mem.priority,
                    created_at: mem.createdAt,
                    updated_at: mem.updatedAt,
                    version: mem.version,
                    content_sha256: contentSha256(mem.content),
                    metadata_sha256: sha256Of(metadataPayload),
                    telemetry_sha256: sha256Of(telemetryPayload),
                    usage,
                    lineage,
                    conflicts,
                    wikilinks: [],
                });
            }
        }
    }
    entries.sort((a, b) => a.local_id.localeCompare(b.local_id));
    return {
        schema_version: KNOWLEDGE_EXPORT_IR_VERSION,
        exported_at: new Date(nowMs).toISOString(),
        scope,
        filters: {
            ...(options.kind ? { kind: options.kind } : {}),
            ...(options.categories?.length ? { categories: options.categories } : {}),
            ...(sinceIso ? { since: sinceIso } : {}),
            include_deprecated: includeDeprecated,
        },
        analytics,
        entries,
    };
}
function diffSyncAction(entry, prev, force) {
    if (entry.status === 'deprecated') {
        if (prev?.sync_status === 'archived' && !force && prev.metadata_sha256 === entry.metadata_sha256)
            return 'skip';
        return 'archive';
    }
    if (!prev)
        return 'create';
    if (force || prev.content_sha256 !== entry.content_sha256)
        return 'update_content';
    if (prev.metadata_sha256 !== entry.metadata_sha256 || prev.telemetry_sha256 !== entry.telemetry_sha256) {
        return 'update_props';
    }
    return 'skip';
}
function renderMarkdownDashboard(bundle) {
    const { analytics } = bundle;
    const lines = [
        '# Knowledge Base Curation & Export Dashboard',
        '',
        `- Exported At: \`${bundle.exported_at}\``,
        `- Scope: \`${bundle.scope}\` | Entries: \`${bundle.entries.length}\``,
        `- Queries: \`${analytics.queries.total}\` (Zero-Hit: \`${analytics.queries.zero_hit_total}\`, Truncated: \`${analytics.queries.truncated_total}\`)`,
        `- Open / Contested Conflicts: \`${analytics.conflicts.open + analytics.conflicts.contested}\` | Lineage Edges: \`${analytics.lineage.total_edges}\``,
        '',
        '## Query Hotspots',
        '',
        '| Query | Count | Avg Hits | Zero Hits | Last Seen |',
        '| --- | ---: | ---: | ---: | --- |',
        ...analytics.queries.top_queries.map(q => `| ${q.query.replace(/\|/g, '\\|')} | ${q.count} | ${q.avg_hits} | ${q.zero_hits} | ${q.last_seen} |`),
        '',
        '## Zero-Hit Queries (Knowledge Gaps)',
        '',
        '| Query | Count | Scopes | Last Seen |',
        '| --- | ---: | --- | --- |',
        ...analytics.queries.zero_hit_queries.map(q => `| ${q.query.replace(/\|/g, '\\|')} | ${q.count} | ${q.scopes.join(', ')} | ${q.last_seen} |`),
        '',
        '## Knowledge Entries',
        '',
        '| ID | Kind | Status | Hits | Reads | Helpful | Conflict | Freshness | File |',
        '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
        ...bundle.entries.map(entry => {
            const rel = entry.storage_kind === 'wiki' ? `${entry.raw_id}.md` : `episodic/${entry.raw_id}.md`;
            return `| ${entry.id} | ${entry.kind} | ${entry.status} | ${entry.usage.search_hits} | ${entry.usage.read_count} | ${entry.usage.helpful_count} | ${entry.usage.conflict_count} | ${entry.usage.freshness.toFixed(2)} | [${rel}](${rel}) |`;
        }),
        '',
    ];
    return lines.join('\n');
}
function renderMarkdownEntry(entry) {
    const fm = [
        '---',
        `evolve_id: ${JSON.stringify(entry.local_id)}`,
        `id: ${JSON.stringify(entry.id)}`,
        `title: ${JSON.stringify(entry.title)}`,
        `kind: ${entry.kind}`,
        `scope: ${entry.scope}`,
        `status: ${entry.status}`,
        `authority: ${entry.authority}`,
        `search_hits: ${entry.usage.search_hits}`,
        `read_count: ${entry.usage.read_count}`,
        `helpful_count: ${entry.usage.helpful_count}`,
        `ineffective_count: ${entry.usage.ineffective_count}`,
        `conflict_count: ${entry.usage.conflict_count}`,
        `freshness: ${entry.usage.freshness}`,
        ...(entry.superseded_by ? [`superseded_by: ${JSON.stringify(entry.superseded_by)}`] : []),
        ...(entry.supersedes.length ? [`supersedes: ${JSON.stringify(entry.supersedes)}`] : []),
        ...(entry.promoted_from.length ? [`promoted_from: ${JSON.stringify(entry.promoted_from)}`] : []),
        `content_sha256: ${JSON.stringify(entry.content_sha256)}`,
        '---',
    ].join('\n');
    const footer = ['', '---', '', '## Telemetry & Lineage', ''];
    footer.push(`- Hits: ${entry.usage.search_hits} | Reads: ${entry.usage.read_count} | Helpful: ${entry.usage.helpful_count} | Ineffective: ${entry.usage.ineffective_count} | Conflict: ${entry.usage.conflict_count} | Freshness: ${entry.usage.freshness.toFixed(2)}`);
    if (entry.usage.top_queries.length) {
        footer.push(`- Top Queries: ${entry.usage.top_queries.map(q => `\`${q.query}\` (${q.count})`).join(', ')}`);
    }
    if (entry.superseded_by)
        footer.push(`- Superseded By: \`${entry.superseded_by}\``);
    if (entry.supersedes.length)
        footer.push(`- Supersedes: ${entry.supersedes.map(id => `\`${id}\``).join(', ')}`);
    if (entry.conflicts.length) {
        footer.push(`- Conflicts: ${entry.conflicts.map(c => `${c.conflict_id} [${c.status}] ${c.relation}`).join('; ')}`);
    }
    return `${fm}\n\n${entry.content.trim()}\n${footer.join('\n')}\n`;
}
export const jsonExporterAdapter = {
    name: 'json',
    description: 'Export canonical evolve-kb-export/1.0 JSON IR to stdout or --out <file>',
    source: 'builtin',
    async export(bundle, context) {
        const profile = context.targetProfile || (context.out ? `json:${resolve(context.out)}` : 'json:stdout');
        const syncMap = readSyncStateMap(context.root, profile);
        const actions = bundle.entries.map(entry => {
            const action = diffSyncAction(entry, syncMap.get(entry.local_id), context.force);
            return {
                local_id: entry.local_id,
                id: entry.id,
                title: entry.title,
                action,
                ...(context.out ? { external_id: resolve(context.out) } : {}),
            };
        });
        if (context.out && !context.dryRun) {
            const outPath = resolve(context.out);
            mkdirSync(dirname(outPath), { recursive: true });
            writeJsonAtomic(outPath, bundle);
            const syncOrder = [...bundle.entries].sort((a, b) => Number(a.status === 'deprecated') - Number(b.status === 'deprecated') || a.local_id.localeCompare(b.local_id));
            for (const entry of syncOrder) {
                upsertSyncState(context.root, {
                    target_profile: profile,
                    adapter: 'json',
                    local_id: entry.local_id,
                    external_id: outPath,
                    content_sha256: entry.content_sha256,
                    telemetry_sha256: entry.telemetry_sha256,
                    metadata_sha256: entry.metadata_sha256,
                    sync_status: entry.status === 'deprecated' ? 'archived' : 'synced',
                    last_synced_at: bundle.exported_at,
                });
            }
            return summarizeActions('json', profile, context.dryRun, bundle.exported_at, actions, { target_location: outPath });
        }
        return summarizeActions('json', profile, context.dryRun, bundle.exported_at, actions, {
            ...(context.out ? { target_location: resolve(context.out) } : { bundle }),
        });
    },
};
export const markdownExporterAdapter = {
    name: 'markdown',
    description: 'Export curated Markdown bundle with enriched frontmatter, dashboard, and incremental sync state',
    source: 'builtin',
    async export(bundle, context) {
        const outDir = resolve(context.out ?? join(context.root, '.evolve', 'exports', 'markdown'));
        const profile = context.targetProfile || `markdown:${outDir}`;
        const syncMap = readSyncStateMap(context.root, profile);
        const actions = [];
        if (!context.dryRun) {
            mkdirSync(outDir, { recursive: true });
            writeTextAtomic(join(outDir, 'INDEX.md'), renderMarkdownDashboard(bundle));
        }
        for (const entry of bundle.entries) {
            const relPath = entry.storage_kind === 'wiki' ? `${entry.raw_id}.md` : join('episodic', `${entry.raw_id}.md`);
            const fullPath = join(outDir, relPath);
            const prev = syncMap.get(entry.local_id);
            const action = diffSyncAction(entry, prev, context.force);
            actions.push({
                local_id: entry.local_id,
                id: entry.id,
                title: entry.title,
                action,
                external_id: relPath.replaceAll('\\', '/'),
            });
            if (!context.dryRun && action !== 'skip') {
                mkdirSync(dirname(fullPath), { recursive: true });
                writeTextAtomic(fullPath, renderMarkdownEntry(entry));
                upsertSyncState(context.root, {
                    target_profile: profile,
                    adapter: 'markdown',
                    local_id: entry.local_id,
                    external_id: relPath.replaceAll('\\', '/'),
                    content_sha256: entry.content_sha256,
                    telemetry_sha256: entry.telemetry_sha256,
                    metadata_sha256: entry.metadata_sha256,
                    sync_status: entry.status === 'deprecated' ? 'archived' : 'synced',
                    last_synced_at: bundle.exported_at,
                });
            }
        }
        return summarizeActions('markdown', profile, context.dryRun, bundle.exported_at, actions, { target_location: outDir });
    },
};
function chunkRichText(text, maxLen = 1900) {
    const normalized = text || ' ';
    const chunks = [];
    for (let i = 0; i < normalized.length; i += maxLen) {
        chunks.push({ type: 'text', text: { content: normalized.slice(i, i + maxLen) } });
    }
    return chunks.length ? chunks : [{ type: 'text', text: { content: ' ' } }];
}
function mapCodeLanguage(raw) {
    const lang = raw.trim().toLowerCase();
    const map = {
        ts: 'typescript',
        tsx: 'typescript',
        js: 'javascript',
        jsx: 'javascript',
        mjs: 'javascript',
        py: 'python',
        sh: 'bash',
        yml: 'yaml',
        md: 'markdown',
    };
    const supported = new Set([
        'bash', 'c', 'c++', 'css', 'diff', 'go', 'graphql', 'html', 'java', 'javascript', 'json',
        'kotlin', 'markdown', 'plain text', 'powershell', 'python', 'ruby', 'rust', 'shell', 'sql',
        'typescript', 'yaml',
    ]);
    const mapped = map[lang] ?? lang;
    return supported.has(mapped) ? mapped : 'plain text';
}
/** 将条目正文及遥测/血缘元数据转换为符合 Notion API 长度限制的 Block 列表。 */
export function markdownToNotionBlocks(entry) {
    const blocks = [];
    const summaryParts = [
        `Kind: ${entry.kind} | Scope: ${entry.scope} | Status: ${entry.status} | Freshness: ${entry.usage.freshness.toFixed(2)}`,
        `Hits: ${entry.usage.search_hits} | Reads: ${entry.usage.read_count} | Helpful: ${entry.usage.helpful_count} | Ineffective: ${entry.usage.ineffective_count} | Conflict: ${entry.usage.conflict_count}`,
        ...(entry.superseded_by ? [`Superseded by: ${entry.superseded_by}`] : []),
        ...(entry.conflicts.length ? [`Conflicts: ${entry.conflicts.map(c => `${c.relation}(${c.status})`).join(', ')}`] : []),
    ];
    blocks.push({
        object: 'block',
        type: 'callout',
        callout: {
            rich_text: chunkRichText(summaryParts.join('\n')),
            icon: { type: 'emoji', emoji: entry.conflicts.some(c => c.status === 'open' || c.status === 'contested') ? '⚠️' : '📚' },
        },
    });
    const lines = entry.content.replace(/\r\n/g, '\n').split('\n');
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
            i++;
            continue;
        }
        if (line.trim().startsWith('```')) {
            const lang = mapCodeLanguage(line.trim().slice(3));
            const codeLines = [];
            i++;
            while (i < lines.length && !lines[i].trim().startsWith('```')) {
                codeLines.push(lines[i]);
                i++;
            }
            if (i < lines.length)
                i++;
            blocks.push({
                object: 'block',
                type: 'code',
                code: { rich_text: chunkRichText(codeLines.join('\n') || ' '), language: lang },
            });
            continue;
        }
        const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
        if (hMatch) {
            const level = hMatch[1].length;
            const key = level === 1 ? 'heading_1' : level === 2 ? 'heading_2' : 'heading_3';
            blocks.push({ object: 'block', type: key, [key]: { rich_text: chunkRichText(hMatch[2].trim()) } });
            i++;
            continue;
        }
        if (/^---+$/.test(line.trim())) {
            blocks.push({ object: 'block', type: 'divider', divider: {} });
            i++;
            continue;
        }
        if (/^>\s?/.test(line)) {
            const quoteLines = [];
            while (i < lines.length && /^>\s?/.test(lines[i])) {
                quoteLines.push(lines[i].replace(/^>\s?/, ''));
                i++;
            }
            blocks.push({ object: 'block', type: 'quote', quote: { rich_text: chunkRichText(quoteLines.join('\n')) } });
            continue;
        }
        if (/^\s*[-*+]\s+/.test(line)) {
            blocks.push({
                object: 'block',
                type: 'bulleted_list_item',
                bulleted_list_item: { rich_text: chunkRichText(line.replace(/^\s*[-*+]\s+/, '')) },
            });
            i++;
            continue;
        }
        if (/^\s*\d+\.\s+/.test(line)) {
            blocks.push({
                object: 'block',
                type: 'numbered_list_item',
                numbered_list_item: { rich_text: chunkRichText(line.replace(/^\s*\d+\.\s+/, '')) },
            });
            i++;
            continue;
        }
        const paraLines = [line];
        i++;
        while (i < lines.length &&
            lines[i].trim() &&
            !/^(?:#{1,3}\s+|```|---+$|>\s?|\s*[-*+]\s+|\s*\d+\.\s+)/.test(lines[i])) {
            paraLines.push(lines[i]);
            i++;
        }
        blocks.push({
            object: 'block',
            type: 'paragraph',
            paragraph: { rich_text: chunkRichText(paraLines.join('\n')) },
        });
    }
    return blocks;
}
const EVOLVE_NOTION_SCHEMA = {
    'Evolve ID': { rich_text: {} },
    Kind: { select: { options: [{ name: 'constraint' }, { name: 'reference' }, { name: 'episodic' }] } },
    Scope: { select: { options: [{ name: 'project' }, { name: 'global' }] } },
    Status: { select: { options: [{ name: 'active' }, { name: 'needs_review' }, { name: 'deprecated' }, { name: 'superseded' }] } },
    Authority: { select: { options: [{ name: 'binding' }, { name: 'advisory' }, { name: 'unverified_episodic' }] } },
    Categories: { multi_select: { options: [] } },
    Confidence: { select: { options: [{ name: 'high' }, { name: 'medium' }, { name: 'low' }, { name: 'contested' }] } },
    'Search Hits': { number: { format: 'number' } },
    'Read Count': { number: { format: 'number' } },
    Helpful: { number: { format: 'number' } },
    Adopted: { number: { format: 'number' } },
    Ineffective: { number: { format: 'number' } },
    Conflicts: { number: { format: 'number' } },
    Freshness: { number: { format: 'number' } },
    'Content SHA': { rich_text: {} },
    'Superseded By': { rich_text: {} },
    Sources: { rich_text: {} },
    'Updated At': { date: {} },
};
function buildNotionProperties(entry, titleProp, dbProps, relationIds) {
    const effectiveStatus = entry.status === 'deprecated' && entry.superseded_by ? 'superseded' : entry.status;
    const props = {
        [titleProp]: { title: chunkRichText(entry.title, 1900) },
    };
    const setIfPresent = (name, value) => {
        if (Object.hasOwn(dbProps, name) || Object.hasOwn(EVOLVE_NOTION_SCHEMA, name)) {
            props[name] = value;
        }
    };
    setIfPresent('Evolve ID', { rich_text: chunkRichText(entry.local_id) });
    setIfPresent('Kind', { select: { name: entry.kind } });
    setIfPresent('Scope', { select: { name: entry.scope } });
    setIfPresent('Status', { select: { name: effectiveStatus } });
    setIfPresent('Authority', { select: { name: entry.authority } });
    setIfPresent('Categories', { multi_select: entry.categories.slice(0, 20).map(name => ({ name })) });
    if (entry.confidence)
        setIfPresent('Confidence', { select: { name: entry.confidence } });
    setIfPresent('Search Hits', { number: entry.usage.search_hits });
    setIfPresent('Read Count', { number: entry.usage.read_count });
    setIfPresent('Helpful', { number: entry.usage.helpful_count });
    setIfPresent('Adopted', { number: entry.usage.adopted_count });
    setIfPresent('Ineffective', { number: entry.usage.ineffective_count });
    setIfPresent('Conflicts', { number: entry.usage.conflict_count });
    setIfPresent('Freshness', { number: entry.usage.freshness });
    setIfPresent('Content SHA', { rich_text: chunkRichText(entry.content_sha256) });
    setIfPresent('Superseded By', { rich_text: entry.superseded_by ? chunkRichText(entry.superseded_by) : [] });
    setIfPresent('Sources', { rich_text: entry.sources.length ? chunkRichText(entry.sources.slice(0, 10).join(', ')) : [] });
    if (entry.updated_at && Number.isFinite(Date.parse(entry.updated_at))) {
        setIfPresent('Updated At', { date: { start: entry.updated_at } });
    }
    if (relationIds?.supersededByPageId && dbProps['Superseded By Page']?.type === 'relation') {
        props['Superseded By Page'] = { relation: [{ id: relationIds.supersededByPageId }] };
    }
    return props;
}
async function notionRequest(fetchImpl, token, method, path, body) {
    const response = await fetchImpl(`${NOTION_API_BASE}${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            'Notion-Version': NOTION_API_VERSION,
            'Content-Type': 'application/json',
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const raw = await response.text();
    let parsed;
    try {
        parsed = raw ? JSON.parse(raw) : {};
    }
    catch {
        parsed = { message: raw };
    }
    if (!response.ok) {
        const message = parsed?.message ?? `HTTP ${response.status}`;
        throw new InputError(`Notion API ${method} ${path} failed (${response.status}): ${message}`);
    }
    return parsed;
}
export const notionExporterAdapter = {
    name: 'notion',
    description: 'Headless incremental sync to a Notion Database via Notion REST API (supports --dry-run, schema setup, and two-stage updates)',
    source: 'builtin',
    async export(bundle, context) {
        const fileCfg = context.config ?? readExporterSettings(context.root, 'notion');
        const token = process.env.NOTION_TOKEN?.trim() || process.env.NOTION_API_KEY?.trim() ||
            (typeof fileCfg.token === 'string' ? fileCfg.token.trim() : '');
        let databaseId = context.databaseId?.trim() || process.env.NOTION_DATABASE_ID?.trim() ||
            (typeof fileCfg.databaseId === 'string' ? fileCfg.databaseId.trim() : '');
        const parentPageId = context.parentPageId?.trim() || process.env.NOTION_PARENT_PAGE_ID?.trim() ||
            (typeof fileCfg.parentPageId === 'string' ? fileCfg.parentPageId.trim() : '');
        const customTitleProp = typeof fileCfg.titleProperty === 'string' && fileCfg.titleProperty.trim()
            ? fileCfg.titleProperty.trim()
            : undefined;
        const profile = context.targetProfile || (databaseId ? `notion:${databaseId}` : 'notion:default');
        const syncMap = readSyncStateMap(context.root, profile);
        if (context.dryRun && (!token || (!databaseId && !parentPageId))) {
            const actions = bundle.entries.map(entry => {
                const prev = syncMap.get(entry.local_id);
                return {
                    local_id: entry.local_id,
                    id: entry.id,
                    title: entry.title,
                    action: diffSyncAction(entry, prev, context.force),
                    ...(prev?.external_id ? { external_id: prev.external_id } : {}),
                };
            });
            return summarizeActions('notion', profile, true, bundle.exported_at, actions, {
                ...(databaseId ? { target_location: `notion://database/${databaseId}` } : {}),
            });
        }
        if (!token) {
            throw new InputError('Notion export requires NOTION_TOKEN (or NOTION_API_KEY / .evolve/config.json exporters.notion.token)');
        }
        if (!databaseId && !parentPageId) {
            throw new InputError('Notion export requires --database-id (or NOTION_DATABASE_ID) or --parent-page-id to create one');
        }
        const fetchImpl = context.fetchImpl ?? globalThis.fetch;
        if (!fetchImpl)
            throw new InputError('Global fetch is unavailable in this Node runtime');
        let dbMeta;
        if (!databaseId && parentPageId) {
            if (context.dryRun) {
                const actions = bundle.entries.map(entry => ({
                    local_id: entry.local_id, id: entry.id, title: entry.title, action: 'create',
                }));
                return summarizeActions('notion', profile, true, bundle.exported_at, actions, {
                    target_location: `notion://parent-page/${parentPageId} (new database)`,
                });
            }
            dbMeta = await notionRequest(fetchImpl, token, 'POST', '/databases', {
                parent: { type: 'page_id', page_id: parentPageId },
                title: [{ type: 'text', text: { content: 'Evolve Knowledge Base' } }],
                properties: { Name: { title: {} }, ...EVOLVE_NOTION_SCHEMA },
            });
            databaseId = dbMeta.id;
        }
        else {
            dbMeta = await notionRequest(fetchImpl, token, 'GET', `/databases/${databaseId}`);
            const missingProps = Object.fromEntries(Object.entries(EVOLVE_NOTION_SCHEMA).filter(([key]) => !Object.hasOwn(dbMeta.properties ?? {}, key)));
            if (Object.keys(missingProps).length > 0 && !context.dryRun) {
                dbMeta = await notionRequest(fetchImpl, token, 'PATCH', `/databases/${databaseId}`, { properties: missingProps });
            }
        }
        const titleProp = customTitleProp ??
            Object.entries(dbMeta.properties ?? {}).find(([, prop]) => prop.type === 'title')?.[0] ?? 'Name';
        const effectiveProfile = context.targetProfile || `notion:${databaseId}`;
        const effectiveSyncMap = effectiveProfile === profile ? syncMap : readSyncStateMap(context.root, effectiveProfile);
        const actions = [];
        const resolveRemotePageByEvolveId = async (localId) => {
            if (!Object.hasOwn(dbMeta.properties ?? {}, 'Evolve ID'))
                return undefined;
            const res = await notionRequest(fetchImpl, token, 'POST', `/databases/${databaseId}/query`, { filter: { property: 'Evolve ID', rich_text: { equals: localId } }, page_size: 1 });
            return res.results?.[0];
        };
        const appendBatchedBlocks = async (pageId, blocks) => {
            for (let i = 0; i < blocks.length; i += 100) {
                await notionRequest(fetchImpl, token, 'PATCH', `/blocks/${pageId}/children`, {
                    children: blocks.slice(i, i + 100),
                });
            }
        };
        const replacePageBlocks = async (pageId, blocks) => {
            let cursor;
            do {
                const qs = cursor ? `?page_size=100&start_cursor=${encodeURIComponent(cursor)}` : '?page_size=100';
                const existing = await notionRequest(fetchImpl, token, 'GET', `/blocks/${pageId}/children${qs}`);
                for (const child of existing.results ?? []) {
                    await notionRequest(fetchImpl, token, 'DELETE', `/blocks/${child.id}`);
                }
                cursor = existing.has_more && existing.next_cursor ? existing.next_cursor : undefined;
            } while (cursor);
            await appendBatchedBlocks(pageId, blocks);
        };
        const syncOrder = [...bundle.entries].sort((a, b) => Number(a.status === 'deprecated') - Number(b.status === 'deprecated') || a.local_id.localeCompare(b.local_id));
        for (const entry of syncOrder) {
            const prev = effectiveSyncMap.get(entry.local_id);
            const action = diffSyncAction(entry, prev, context.force);
            if (action === 'skip') {
                actions.push({
                    local_id: entry.local_id,
                    id: entry.id,
                    title: entry.title,
                    action: 'skip',
                    external_id: prev?.external_id,
                    external_url: prev?.external_url,
                });
                continue;
            }
            if (context.dryRun) {
                actions.push({
                    local_id: entry.local_id,
                    id: entry.id,
                    title: entry.title,
                    action,
                    ...(prev?.external_id ? { external_id: prev.external_id } : {}),
                });
                continue;
            }
            try {
                let externalId = prev?.external_id;
                let externalUrl = prev?.external_url;
                let remotePage;
                if (!externalId) {
                    remotePage = await resolveRemotePageByEvolveId(entry.local_id);
                    if (remotePage) {
                        externalId = remotePage.id;
                        externalUrl = remotePage.url;
                    }
                }
                else if (action === 'update_content' && !context.force && prev?.remote_revision) {
                    remotePage = await notionRequest(fetchImpl, token, 'GET', `/pages/${externalId}`);
                    if (remotePage?.last_edited_time && remotePage.last_edited_time !== prev.remote_revision) {
                        actions.push({
                            local_id: entry.local_id,
                            id: entry.id,
                            title: entry.title,
                            action: 'error',
                            external_id: externalId,
                            reason: `Remote Notion page edited since last sync (${remotePage.last_edited_time}); re-run with --force to overwrite`,
                        });
                        continue;
                    }
                }
                const supTargetLocal = entry.superseded_by
                    ? bundle.entries.find(candidate => candidate.id === entry.superseded_by || candidate.raw_id === entry.superseded_by)?.local_id
                    : undefined;
                const supPageId = supTargetLocal ? effectiveSyncMap.get(supTargetLocal)?.external_id : undefined;
                const props = buildNotionProperties(entry, titleProp, dbMeta.properties ?? {}, { supersededByPageId: supPageId });
                const effectiveAction = !externalId && (action === 'update_content' || action === 'update_props' || action === 'archive')
                    ? 'create'
                    : action;
                let latestRevision;
                if (effectiveAction === 'create') {
                    const allBlocks = markdownToNotionBlocks(entry);
                    const created = await notionRequest(fetchImpl, token, 'POST', '/pages', {
                        parent: { database_id: databaseId },
                        properties: props,
                        children: allBlocks.slice(0, 100),
                    });
                    externalId = created.id;
                    externalUrl = created.url;
                    latestRevision = created.last_edited_time;
                    if (allBlocks.length > 100) {
                        await appendBatchedBlocks(externalId, allBlocks.slice(100));
                        const refreshed = await notionRequest(fetchImpl, token, 'GET', `/pages/${externalId}`);
                        latestRevision = refreshed.last_edited_time ?? latestRevision;
                    }
                }
                else {
                    const patched = await notionRequest(fetchImpl, token, 'PATCH', `/pages/${externalId}`, { properties: props });
                    externalUrl = patched.url ?? externalUrl;
                    latestRevision = patched.last_edited_time;
                    if (effectiveAction === 'update_content') {
                        await replacePageBlocks(externalId, markdownToNotionBlocks(entry));
                        const refreshed = await notionRequest(fetchImpl, token, 'GET', `/pages/${externalId}`);
                        latestRevision = refreshed.last_edited_time ?? latestRevision;
                    }
                }
                const syncedRecord = {
                    target_profile: effectiveProfile,
                    adapter: 'notion',
                    local_id: entry.local_id,
                    external_id: externalId,
                    external_url: externalUrl,
                    content_sha256: entry.content_sha256,
                    telemetry_sha256: entry.telemetry_sha256,
                    metadata_sha256: entry.metadata_sha256,
                    remote_revision: latestRevision,
                    sync_status: entry.status === 'deprecated' ? 'archived' : 'synced',
                    last_synced_at: bundle.exported_at,
                };
                upsertSyncState(context.root, syncedRecord);
                effectiveSyncMap.set(entry.local_id, syncedRecord);
                actions.push({
                    local_id: entry.local_id,
                    id: entry.id,
                    title: entry.title,
                    action: effectiveAction,
                    external_id: externalId,
                    external_url: externalUrl,
                });
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (prev) {
                    upsertSyncState(context.root, {
                        ...prev,
                        sync_status: 'error',
                        last_error: message,
                        last_synced_at: bundle.exported_at,
                    });
                }
                actions.push({
                    local_id: entry.local_id,
                    id: entry.id,
                    title: entry.title,
                    action: 'error',
                    external_id: prev?.external_id,
                    reason: message,
                });
            }
        }
        return summarizeActions('notion', effectiveProfile, context.dryRun, bundle.exported_at, actions, {
            target_location: dbMeta.url ?? `notion://database/${databaseId}`,
        });
    },
};
function isExporterAdapter(value) {
    return Boolean(value &&
        typeof value === 'object' &&
        typeof value.name === 'string' &&
        value.name.trim() &&
        typeof value.export === 'function');
}
async function loadExporterModule(filePath) {
    const resolved = resolve(filePath);
    if (!existsSync(resolved))
        throw new InputError(`Exporter plugin not found: ${filePath}`);
    const mod = await import(pathToFileURL(resolved).href);
    const candidate = mod.default ?? mod.adapter ?? mod;
    if (!isExporterAdapter(candidate)) {
        throw new InputError(`Exporter plugin ${filePath} must export { name, export(bundle, context) }`);
    }
    return {
        name: requireText(candidate.name, 'exporter name'),
        description: typeof candidate.description === 'string' ? candidate.description : `Custom exporter (${resolved})`,
        source: 'plugin',
        export: candidate.export.bind(candidate),
    };
}
/** 发现并合并内置适配器与项目/全局 `.evolve/exporters/*.mjs` 插件适配器。 */
export async function discoverExporterAdapters(root, globalRoot, explicitExporterPath) {
    const registry = new Map([
        [jsonExporterAdapter.name, jsonExporterAdapter],
        [markdownExporterAdapter.name, markdownExporterAdapter],
        [notionExporterAdapter.name, notionExporterAdapter],
    ]);
    const dirs = [
        ...(globalRoot && resolve(globalRoot) !== resolve(root) ? [join(resolve(globalRoot), 'exporters')] : []),
        join(resolve(root), '.evolve', 'exporters'),
    ];
    for (const dir of dirs) {
        if (!existsSync(dir))
            continue;
        for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (!entry.isFile() || !/\.(?:mjs|js)$/i.test(entry.name))
                continue;
            const adapter = await loadExporterModule(join(dir, entry.name));
            registry.set(adapter.name, adapter);
        }
    }
    if (explicitExporterPath) {
        const explicit = await loadExporterModule(explicitExporterPath);
        registry.set(explicit.name, explicit);
    }
    return registry;
}
export async function runKnowledgeExport(bundle, context) {
    const adapters = await discoverExporterAdapters(context.root, context.globalRoot, context.exporterPath);
    const adapter = adapters.get(context.target);
    if (!adapter) {
        throw new InputError(`Unknown export target "${context.target}". Available targets: ${[...adapters.keys()].join(', ')}`);
    }
    return adapter.export(bundle, context);
}
