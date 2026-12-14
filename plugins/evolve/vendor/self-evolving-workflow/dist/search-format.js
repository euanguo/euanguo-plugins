export const INLINE_CONTENT_LIMIT = 300;
const SHORT_HEX_BASE = 8;
function shortenWithLength(id, hexLength) {
    if (/^[a-f0-9]{64}$/i.test(id))
        return id.slice(0, hexLength);
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        return id.slice(0, hexLength);
    }
    const legacyWiki = /^entries\/legacy-([a-f0-9]{16,})$/i.exec(id);
    if (legacyWiki)
        return `entries/legacy-${legacyWiki[1].slice(0, hexLength)}`;
    const codeNode = /^([a-z_]+):([a-f0-9]{16,})$/i.exec(id);
    if (codeNode)
        return `${codeNode[1]}:${codeNode[2].slice(0, hexLength)}`;
    return id;
}
/**
 * 为十六进制长 ID 生成无状态最短唯一前缀；语义化 slug（如 entries/preflight）原样保留。
 */
export function shortenEntityId(id, siblings = []) {
    for (let hexLength = SHORT_HEX_BASE; hexLength <= 64; hexLength += 2) {
        const candidate = shortenWithLength(id, hexLength);
        if (candidate === id)
            return id;
        const collides = siblings.some(other => other !== id && shortenWithLength(other, hexLength).toLowerCase() === candidate.toLowerCase());
        if (!collides)
            return candidate;
    }
    return id;
}
export function projectBody(content, snippet) {
    const trimmed = content.trim();
    if (trimmed.length <= INLINE_CONTENT_LIMIT) {
        return { content };
    }
    const cleanSnippet = snippet.trim();
    const preview = cleanSnippet && cleanSnippet.length < trimmed.length
        ? cleanSnippet
        : trimmed.replace(/\s+/g, ' ').slice(0, 160);
    return { snippet: preview, truncated: true };
}
export function projectKnowledgeHit(hit, options = {}) {
    const allIds = options.allIds ?? [];
    const id = shortenEntityId(hit.id, allIds);
    const nonTrivialScope = hit.entryScope && !(hit.entryScope.length === 1 && hit.entryScope[0] === 'project')
        ? hit.entryScope : undefined;
    const expectedPath = `wiki/${hit.id}.md`;
    const isFuzzy = hit.recordKind === 'fuzzy' || hit.tier === 'fuzzy';
    return {
        ...(options.idx === undefined ? {} : { idx: options.idx }),
        id,
        ...(!options.omitKind ? { kind: hit.kind } : {}),
        ...(hit.type ? { type: hit.type } : {}),
        ...(hit.tier && hit.tier !== 'hot' ? { tier: hit.tier } : {}),
        ...(isFuzzy ? { recordKind: 'fuzzy' } : {}),
        ...(hit.topic ? { topic: hit.topic } : {}),
        ...(hit.tags?.length ? { tags: hit.tags } : {}),
        ...(isFuzzy && hit.synthesisMode ? { synthesisMode: hit.synthesisMode } : {}),
        ...(isFuzzy && hit.fuzzyMemberCount !== undefined ? { fuzzyMemberCount: hit.fuzzyMemberCount } : {}),
        ...(isFuzzy ? { drilldownHint: `evolve kb search "<query>" --within ${id}` } : {}),
        ...(!isFuzzy && hit.parentFuzzyIds?.length ? {
            parentFuzzyIds: hit.parentFuzzyIds.map(fid => shortenEntityId(fid, allIds)),
        } : {}),
        ...(hit.storageKind === 'wiki' ? { title: hit.title } : {}),
        scope: hit.scope,
        ...(hit.status !== 'active' ? { status: hit.status } : {}),
        ...(hit.confidence === 'contested' || hit.confidence === 'low' ? { confidence: hit.confidence } : {}),
        ...(hit.conflictsWith?.length ? { conflictsWith: hit.conflictsWith } : {}),
        ...(hit.scene ? { scene: hit.scene } : {}),
        ...(hit.occurredAt ? { occurredAt: hit.occurredAt } : {}),
        ...(hit.validUntil ? { validUntil: hit.validUntil } : {}),
        ...(hit.categories?.length ? { categories: hit.categories } : {}),
        ...(nonTrivialScope ? { entryScope: nonTrivialScope } : {}),
        ...(hit.path && hit.path !== expectedPath ? { path: hit.path } : {}),
        ...(hit.hop ? { hop: hit.hop, ...(hit.via ? { via: hit.via } : {}) } : {}),
        ...(hit.related?.length ? {
            related: hit.related.map(item => ({
                id: shortenEntityId(item.id, allIds),
                title: item.title,
                direction: item.direction,
            })),
        } : {}),
        ...(hit.expandedMembers?.length ? {
            expandedMembers: hit.expandedMembers.map(member => ({
                id: shortenEntityId(member.id, allIds),
                tier: member.tier,
                type: member.type,
                ...projectBody(member.content, member.snippet),
            })),
        } : {}),
        ...projectBody(hit.content, hit.snippet),
    };
}
export function projectCodeHit(hit, options = {}) {
    const id = shortenEntityId(hit.id, options.allIds ?? []);
    return {
        ...(options.idx === undefined ? {} : { idx: options.idx }),
        id,
        ...(!options.omitKind ? { kind: 'code' } : {}),
        title: hit.title,
        loc: `${hit.path}:${hit.startLine}-${hit.endLine}`,
        ...projectBody(hit.content, hit.snippet),
    };
}
export function projectCodeGraphItem(item, allIds, idx) {
    const { node } = item;
    return {
        ...(item.edge === undefined ? {} : { edge: item.edge }),
        ...(idx === undefined ? {} : { idx }),
        node: {
            id: shortenEntityId(node.id, allIds),
            kind: node.kind,
            name: node.name,
            ...(node.qualifiedName && node.qualifiedName !== node.name ? { qualifiedName: node.qualifiedName } : {}),
            filePath: node.filePath,
            startLine: node.startLine,
            endLine: node.endLine,
            ...(node.signature ? { signature: node.signature } : {}),
        },
    };
}
export function formatUnifiedContextJson(result, options = {}) {
    const indexOf = (kind, id) => options.indices?.get(`${kind}:${id}`);
    if (options.verbose) {
        return {
            ...(options.searchId ? { search_id: options.searchId } : {}),
            ...result,
        };
    }
    const allIds = [
        ...result.constraints.map(item => item.id),
        ...result.references.map(item => item.id),
        ...result.episodic.map(item => item.id),
        ...result.code.map(item => item.id),
        ...(result.constraints_omitted?.map(item => item.id) ?? []),
    ];
    return {
        schema_version: result.schema_version,
        mode: result.mode,
        query: result.query,
        ...(options.searchId ? { search_id: options.searchId } : {}),
        trust_boundary: result.trust_boundary,
        context_scope: result.context_scope,
        constraints: result.constraints.map(item => projectKnowledgeHit(item, { idx: indexOf(item.kind, item.id), omitKind: true, allIds })),
        ...(result.constraints_truncated ? {
            constraints_truncated: true,
            constraints_total: result.constraints_total,
            constraints_omitted: result.constraints_omitted?.map(item => ({
                id: shortenEntityId(item.id, allIds),
                title: item.title,
            })),
            constraints_notice: result.constraints_notice,
        } : {}),
        references: result.references.map(item => projectKnowledgeHit(item, { idx: indexOf(item.kind, item.id), omitKind: true, allIds })),
        episodic: result.episodic.map(item => projectKnowledgeHit(item, { idx: indexOf(item.kind, item.id), omitKind: true, allIds })),
        ...(result.observations?.length ? {
            observations: result.observations.map(obs => ({
                id: obs.id,
                topic: obs.topic,
                title: obs.title,
                proof_count: obs.proof_count,
                confidence: obs.confidence,
                ...(obs.has_conflicts ? { has_conflicts: true } : {}),
                scope: obs.scope,
                source_memory_ids: obs.source_memory_ids.map(mid => shortenEntityId(mid, allIds)),
                ...(obs.entities.length ? { entities: obs.entities } : {}),
                summary: obs.summary,
            })),
        } : {}),
        code: result.code.map(item => projectCodeHit(item, { idx: indexOf('code', item.id), omitKind: true, allIds })),
        ...(result.context_budget ? { context_budget: result.context_budget } : {}),
    };
}
export function formatUnifiedMergedJson(result, options = {}) {
    const indexOf = (kind, id) => options.indices?.get(`${kind}:${id}`);
    if (options.verbose) {
        return {
            ...(options.searchId ? { search_id: options.searchId } : {}),
            ...result,
        };
    }
    const allIds = result.results.map(item => item.id);
    return {
        schema_version: result.schema_version,
        mode: result.mode,
        query: result.query,
        ...(options.searchId ? { search_id: options.searchId } : {}),
        results: result.results.map(item => item.source === 'code'
            ? projectCodeHit(item, { idx: indexOf('code', item.id), allIds })
            : projectKnowledgeHit(item, { idx: indexOf(item.kind, item.id), allIds })),
        pagination: result.pagination,
    };
}
function formatLineText(prefix, body) {
    const text = (body.content ?? body.snippet ?? '').replace(/\s+/g, ' ').trim();
    const suffix = body.truncated ? '[truncated] ' : '';
    return `${prefix}\n    ${suffix}${text}`;
}
function conflictBadge(item) {
    if (item.confidence === 'contested' || (Array.isArray(item.conflictsWith) && item.conflictsWith.length > 0)) {
        return '[CONTESTED]';
    }
    if (item.status === 'needs_review')
        return '[NEEDS_REVIEW]';
    if (item.recordKind === 'fuzzy' || item.tier === 'fuzzy') {
        const count = typeof item.fuzzyMemberCount === 'number' ? item.fuzzyMemberCount : undefined;
        return count !== undefined ? `[FUZZY · ${count} members]` : '[FUZZY]';
    }
    if (item.tier === 'deep')
        return '[DEEP]';
    if (item.tier === 'warm')
        return '[WARM]';
    return undefined;
}
function formatDrilldownLines(item) {
    const extra = [];
    if (typeof item.drilldownHint === 'string' && item.drilldownHint) {
        extra.push(`    drilldown: ${item.drilldownHint}`);
    }
    if (Array.isArray(item.expandedMembers) && item.expandedMembers.length) {
        for (const raw of item.expandedMembers) {
            const preview = String(raw.content ?? raw.snippet ?? '').replace(/\s+/g, ' ').trim();
            extra.push(`    ↳ ${raw.id} (${raw.tier ?? 'deep'}): ${preview}`);
        }
    }
    return extra;
}
export function renderUnifiedContextCompact(result) {
    const lines = [];
    const header = [
        ...(result.search_id ? [`search_id: ${result.search_id}`] : []),
        `query: ${JSON.stringify(result.query)}`,
        'mode: context',
    ].join(' | ');
    lines.push(header);
    const renderKnowledgeSection = (label, items) => {
        if (!items.length)
            return;
        lines.push('', `[${label}] (${items.length})`);
        for (const item of items) {
            const marker = item.idx === undefined ? '-' : `[${item.idx}]`;
            const meta = [
                conflictBadge(item), item.id, item.scope, item.type,
                item.topic ? `topic: ${item.topic}` : undefined,
                item.scene ? `scene: ${item.scene}` : undefined,
                item.title,
            ].filter(Boolean).join(' | ');
            lines.push(formatLineText(`${marker} ${meta}`, item));
            lines.push(...formatDrilldownLines(item));
        }
    };
    renderKnowledgeSection('constraints', result.constraints);
    if ('constraints_notice' in result && result.constraints_notice) {
        lines.push(`  note: ${result.constraints_notice}`);
    }
    renderKnowledgeSection('references', result.references);
    renderKnowledgeSection('episodic', result.episodic);
    if ('observations' in result && Array.isArray(result.observations) && result.observations.length) {
        lines.push('', `[observations] (${result.observations.length})`);
        for (const obs of result.observations) {
            const badge = obs.has_conflicts ? '[CONTESTED]' : `[PROOF:${obs.proof_count ?? 0}]`;
            lines.push(`- ${badge} ${obs.id} | ${obs.scope} | topic: ${obs.topic}\n    ${String(obs.summary ?? '').replace(/\s+/g, ' ').trim()}`);
        }
    }
    if (result.code.length) {
        lines.push('', `[code] (${result.code.length})`);
        for (const item of result.code) {
            const marker = item.idx === undefined ? '-' : `[${item.idx}]`;
            const loc = item.loc ?? (item.path ? `${item.path}:${item.startLine}-${item.endLine}` : undefined);
            const meta = [item.id, loc, item.title].filter(Boolean).join(' | ');
            lines.push(formatLineText(`${marker} ${meta}`, item));
        }
    }
    if ('context_budget' in result && result.context_budget && typeof result.context_budget === 'object') {
        const budget = result.context_budget;
        lines.push('', `budget: ${budget.used_chars ?? 0}/${budget.budget_chars ?? 0} chars${budget.truncated ? ' (truncated)' : ''}`);
    }
    return lines.join('\n') + '\n';
}
export function renderUnifiedMergedCompact(result) {
    const lines = [];
    const header = [
        ...(result.search_id ? [`search_id: ${result.search_id}`] : []),
        `query: ${JSON.stringify(result.query)}`,
        `page: ${result.pagination.page}`,
    ].join(' | ');
    lines.push(header);
    if (!result.results.length)
        return lines.join('\n') + '\n(no results)\n';
    for (const item of result.results) {
        const marker = item.idx === undefined ? '-' : `[${item.idx}]`;
        const loc = item.loc ?? (item.path && item.startLine ? `${item.path}:${item.startLine}-${item.endLine}` : undefined);
        const meta = [
            conflictBadge(item), item.id, item.kind, item.type,
            item.topic ? `topic: ${item.topic}` : undefined,
            item.scope, loc, item.title,
        ].filter(Boolean).join(' | ');
        lines.push(formatLineText(`${marker} ${meta}`, item));
        lines.push(...formatDrilldownLines(item));
    }
    return lines.join('\n') + '\n';
}
export function renderKbSearchCompact(payload) {
    const lines = [];
    if (payload.search_id || payload.pagination) {
        lines.push([
            ...(payload.search_id ? [`search_id: ${payload.search_id}`] : []),
            ...(payload.pagination ? [`page: ${payload.pagination.page}${payload.pagination.nextPage ? ` (next: ${payload.pagination.nextPage})` : ''}`] : []),
        ].join(' | '));
    }
    if (!payload.results.length)
        return (lines.length ? lines.join('\n') + '\n' : '') + '(no results)\n';
    for (const item of payload.results) {
        const marker = item.idx === undefined ? '-' : `[${item.idx}]`;
        const meta = [
            conflictBadge(item), item.id, item.kind, item.type,
            item.topic ? `topic: ${item.topic}` : undefined,
            item.scope, item.title,
        ].filter(Boolean).join(' | ');
        lines.push(formatLineText(`${marker} ${meta}`, item));
        lines.push(...formatDrilldownLines(item));
    }
    return lines.join('\n') + '\n';
}
export function renderCodeSearchCompact(payload) {
    const lines = [];
    if (payload.search_id)
        lines.push(`search_id: ${payload.search_id}`);
    if (!payload.results.length)
        return (lines.length ? lines.join('\n') + '\n' : '') + '(no results)\n';
    for (const item of payload.results) {
        const node = (item.node ?? item);
        const marker = item.idx === undefined ? '-' : `[${item.idx}]`;
        const loc = node.filePath ? `${node.filePath}:${node.startLine}-${node.endLine}` : undefined;
        const meta = [node.id, node.kind, loc, node.qualifiedName ?? node.name].filter(Boolean).join(' | ');
        lines.push(`${marker} ${meta}${node.signature ? `\n    ${node.signature}` : ''}`);
        if (item.edge !== undefined)
            lines.push(`    edge: ${JSON.stringify(item.edge)}`);
    }
    return lines.join('\n') + '\n';
}
export function renderKbGetCompact(value) {
    if (value === null || value === undefined)
        return '(not found)\n';
    const items = Array.isArray(value.results)
        ? value.results
        : [value];
    return items.map(item => {
        if (item.not_found)
            return `[${item.id ?? 'unknown'}] (not found)`;
        const header = [
            conflictBadge(item), item.id, item.kind, item.type,
            item.topic ? `topic: ${item.topic}` : undefined,
            item.scope, item.title,
        ].filter(Boolean).join(' | ');
        const loc = item.path && item.startLine ? `\nlocation: ${item.path}:${item.startLine}-${item.endLine}` : '';
        const sources = Array.isArray(item.sources) && item.sources.length ? `\nsources: ${item.sources.join(', ')}` : '';
        const members = Array.isArray(item.fuzzyMembers) && item.fuzzyMembers.length
            ? '\nmembers:\n' + item.fuzzyMembers.map(m => {
                const rec = m.member;
                const preview = String(rec?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
                return `  - ${m.memberId} [${m.state}${rec?.tier ? `/${rec.tier}` : ''}]: ${preview}`;
            }).join('\n')
            : '';
        const sourceMessages = Array.isArray(item.source_messages) && item.source_messages.length
            ? '\nsource_messages:\n' + item.source_messages.map(m => {
                const preview = typeof m.content === 'string' ? `: ${m.content.replace(/\s+/g, ' ').trim().slice(0, 120)}` : '';
                return `  - ${m.id}${m.role ? ` (${m.role})` : m.kind ? ` (${m.kind})` : ''}${preview}`;
            }).join('\n')
            : '';
        const history = Array.isArray(item.history) && item.history.length
            ? '\nhistory:\n' + item.history.map(h => {
                const preview = String(h.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
                return `  - v${h.version ?? '?'} (${h.archivedAt ?? h.updatedAt ?? ''}): ${preview}`;
            }).join('\n')
            : '';
        let lineageText = '';
        if (item.lineage && typeof item.lineage === 'object') {
            const lin = item.lineage;
            const relLines = [];
            for (const [k, v] of Object.entries(lin)) {
                if (k === 'id' || !Array.isArray(v) || v.length === 0)
                    continue;
                const targets = v.map(e => String(e.conflict_id ?? (e.from_id === lin.id ? e.to_id : e.from_id) ?? e.id ?? '')).filter(Boolean);
                if (targets.length)
                    relLines.push(`  - ${k}: ${targets.join(', ')}`);
            }
            if (relLines.length)
                lineageText = '\nlineage:\n' + relLines.join('\n');
        }
        return `[${header}]${loc}${sources}\n${item.content ?? ''}${members}${sourceMessages}${history}${lineageText}`;
    }).join('\n---\n') + '\n';
}
export function renderHistoryListCompact(items) {
    if (!items.length)
        return '(no sessions)\n';
    return items.map(item => {
        const signals = Array.isArray(item.signals) && item.signals.length ? ` | signals=${item.signals.join(',')}` : '';
        const inc = item.has_new_bytes ? ' | [new]' : '';
        const title = item.title ? `\n    ${item.title}` : '';
        return `- ${item.host} | ${item.session} | ${item.updated_at} | msgs=${item.message_count} tools=${item.tool_count} errs=${item.error_count}${signals}${inc}${title}`;
    }).join('\n') + '\n';
}
export function renderHistorySearchCompact(payload) {
    const lines = [`total: ${payload.total}`];
    if (!payload.results.length)
        return lines.join('\n') + '\n(no matches)\n';
    for (const raw of payload.results) {
        const item = raw;
        const sigs = Array.isArray(item.signals) && item.signals.length
            ? item.signals.join(',')
            : item.signal_type ? String(item.signal_type) : undefined;
        const meta = [item.source_kind ?? 'transcript', item.host, item.session, item.anchor, item.role ?? item.signal_type, sigs, item.timestamp].filter(Boolean).join(' | ');
        lines.push(`- ${meta}\n    ${item.snippet ?? item.summary ?? ''}`);
    }
    return lines.join('\n') + '\n';
}
export function renderHistoryShowCompact(payload) {
    const lines = [`${payload.host}:${payload.session} (${payload.entries.length} entries)`];
    for (const item of payload.entries) {
        const sigs = Array.isArray(item.signals) && item.signals.length ? ` [${item.signals.join(',')}]` : '';
        lines.push(`[${item.id}] ${item.role}/${item.kind}${sigs} ${item.timestamp}\n  ${String(item.content ?? '').replace(/\s+/g, ' ').trim()}`);
    }
    return lines.join('\n') + '\n';
}
