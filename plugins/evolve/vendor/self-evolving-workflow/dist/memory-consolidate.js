import { createHash } from 'node:crypto';
import { buildFuzzyConsolidatePrompt } from './agent-memory-prompts.js';
import { findCorpusConflicts, textSimilarity } from './knowledge-conflict.js';
import { computeDecayFactor, DEFAULT_TIER_CONFIG, evaluateAtomicTierAction, } from './knowledge-decay.js';
import { listConflicts, recordLineageEdge, upsertConflict, } from './knowledge-telemetry.js';
import { exactMemoryValues } from './memory-evidence.js';
import { chatWithFormatRetry, extractJsonObjectDetailed } from './upstream/llm.js';
import { slugify } from './upstream/slug.js';
import { STOP_WORDS, tokenizeWiki } from './wiki-tokens.js';
const CODE_PATH_RE = /(?:^|[\s`"'(])((?:src|test|skills|docs|scripts|agents|rules|apps|packages)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)/g;
const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const CJK_BOUNDARY_RE = /([\u4e00-\u9fff\u3400-\u4dbf]+)/;
const TOKEN_SPLIT_RE = /[\s,.;:!?=()[\]{}"'`/\\|，。、；：“”‘’！？（）【】《》—…·「」『』]+/;
const zhWordSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : undefined;
const EXTRA_STOP_WORDS = new Set([
    '用户', '系统', '项目', '问题', '方式', '使用', '需要', '进行', '通过', '当前', '已经', '可以', '应该', '因为', '所以',
    '如果', '时候', '处理', '相关', '以及', '或者', '但是', '然后', '并且', '支持', '避免', '确保', '实现', '方案', '功能',
    '必须', '禁止', '严禁', '不能', '不要', '不得', '统一', '设置', '启用', '导致', '防止', '建议', '直接', '自动', '默认',
    '所有', '全部', '每次', '同时', '超过', '低于', '以内', '以上', '之后', '之前', '期间', '场景', '情况', '机制', '流程',
    '操作', '环境', '配置', '时间', '报错', '失败', '成功', '异常', '正常', '最终', '明显', '持续', '稳定', '强制', '立即',
    'memory', 'episodic', 'project', 'system', 'issue', 'error', 'check', 'using', 'should', 'would', 'could', 'when',
    'always', 'never', 'must', 'before', 'after', 'during', 'under', 'over', 'until', 'with', 'from', 'into', 'that',
    'this', 'where', 'while', 'only', 'use', 'set', 'add', 'keep', 'stay', 'needs', 'prevent', 'prevents',
    'avoid', 'ensure', 'enable', 'disable', 'update', 'create', 'delete', 'default',
    'causing', 'fails', 'failed', 'immediately', 'freshly', 'requires', 'rejects', 'happens', 'completes',
]);
function segmentMixedTokens(text) {
    const out = [];
    for (const chunk of text.split(TOKEN_SPLIT_RE)) {
        if (!chunk)
            continue;
        if (!CJK_RE.test(chunk)) {
            out.push(chunk);
            continue;
        }
        // 先按中英边界拆开，保留 cache-ttl / SQLITE_BUSY 等 ASCII 复合词，再对纯中文段做词切分。
        for (const piece of chunk.split(CJK_BOUNDARY_RE)) {
            if (!piece)
                continue;
            if (!CJK_RE.test(piece)) {
                out.push(piece);
                continue;
            }
            if (zhWordSegmenter) {
                for (const seg of zhWordSegmenter.segment(piece)) {
                    if (!seg.isWordLike)
                        continue;
                    const word = seg.segment.trim();
                    if (word)
                        out.push(word);
                }
            }
            else {
                for (const part of tokenizeWiki(piece))
                    out.push(part);
            }
        }
    }
    return out;
}
function extractPathModules(text) {
    const paths = new Set();
    const modules = new Set();
    for (const match of text.matchAll(CODE_PATH_RE)) {
        const clean = match[1].replace(/[.,;:!?)'"`]+$/, '');
        if (!clean || clean.includes('..'))
            continue;
        paths.add(clean);
        const segments = clean.split('/');
        const file = segments.at(-1)?.replace(/\.[^.]+$/, '') ?? '';
        if (file && file.length >= 2)
            modules.add(file.toLowerCase());
        if (segments.length >= 3) {
            const dir = segments[1].toLowerCase();
            if (dir.length >= 2)
                modules.add(dir);
        }
    }
    return { paths, modules };
}
function isMeaningfulTerm(token) {
    if (!token || STOP_WORDS.has(token) || EXTRA_STOP_WORDS.has(token))
        return false;
    if (/^\d+$/.test(token))
        return false;
    if (/^[\u4e00-\u9fff\u3400-\u4dbf]+$/.test(token)) {
        const len = [...token].length;
        return len >= 2 && len <= 12;
    }
    return token.length >= 2 && token.length <= 40;
}
function extractAnchorTerms(content, pathModules) {
    const anchors = new Set();
    // 1) 提取句首靠前的高信息量实词（主语位置通常承载主题，支持中英混合分词）
    const rawTokens = segmentMixedTokens(content);
    let meaningfulSeen = 0;
    for (let i = 0; i < rawTokens.length && i < 16; i++) {
        const raw = rawTokens[i];
        const lower = raw.toLowerCase();
        if (!isMeaningfulTerm(lower))
            continue;
        meaningfulSeen++;
        if (meaningfulSeen <= 3)
            anchors.add(lower);
        // 2) 原始文本中带大写/缩略词的领域专有名词（Windows, SQLite, WAL, API, Kubernetes, OAuth, FTS5 等）
        if (/^[A-Z][A-Za-z0-9_-]{1,}$/.test(raw) && !/^(?:On|In|At|To|For|By|Use|Set|Add|Run|The|And|But|Not|All|Any|When|Where|While|Never|Always|Must|Should)$/.test(raw)) {
            anchors.add(lower);
        }
    }
    // 扫描全文专有名词/技术缩略词（覆盖 WAL / CamelCase / SQLite / OAuth / OpenAI / IPv6）
    for (const raw of rawTokens.slice(16)) {
        const lower = raw.toLowerCase();
        if (!isMeaningfulTerm(lower))
            continue;
        if (/^[A-Z][A-Z0-9_-]{1,}$/.test(raw) || /^[A-Z][a-z]+[A-Z][A-Za-z0-9]*$/.test(raw) || /^[A-Z]{2,}[a-z][A-Za-z0-9]*$/.test(raw)) {
            anchors.add(lower);
        }
    }
    for (const mod of pathModules)
        anchors.add(mod);
    return anchors;
}
function extractMemoryFeature(record, vector) {
    const combined = [record.content, record.topic, ...(record.tags ?? [])].filter(Boolean).join(' ');
    const { paths, modules } = extractPathModules(record.content);
    const exacts = new Set((record.exactValues ?? exactMemoryValues(record.content)).map(v => v.trim()).filter(Boolean));
    const anchors = extractAnchorTerms(record.content, modules);
    const termFreq = new Map();
    const termFirstPos = new Map();
    let pos = 0;
    const addTerm = (raw, weight = 1) => {
        const clean = raw.trim().toLowerCase();
        if (!isMeaningfulTerm(clean))
            return;
        if (!termFirstPos.has(clean))
            termFirstPos.set(clean, pos);
        pos++;
        termFreq.set(clean, (termFreq.get(clean) ?? 0) + weight);
    };
    for (const token of segmentMixedTokens(combined)) {
        addTerm(token, 1);
        if (!CJK_RE.test(token) && /[-_]/.test(token)) {
            for (const sub of token.split(/[-_]+/))
                addTerm(sub, 1);
        }
    }
    for (const anchor of anchors)
        addTerm(anchor, 2);
    for (const mod of modules)
        addTerm(mod, 2);
    for (const tag of record.tags ?? [])
        addTerm(tag, 2);
    if (record.topic) {
        for (const part of record.topic.toLowerCase().split(/[-_\s/]+/))
            addTerm(part, 2);
    }
    return {
        id: record.id,
        raw: record.content,
        terms: new Set(termFreq.keys()),
        termFreq,
        termFirstPos,
        anchors,
        exacts,
        paths,
        pathModules: modules,
        topic: (record.topic ?? '').trim().toLowerCase(),
        tags: new Set((record.tags ?? []).map(t => t.trim().toLowerCase()).filter(Boolean)),
        vector,
    };
}
function setOverlap(left, right) {
    if (!left.size || !right.size)
        return 0;
    const [small, big] = left.size <= right.size ? [left, right] : [right, left];
    let count = 0;
    for (const item of small)
        if (big.has(item))
            count++;
    return count;
}
function setJaccard(left, right) {
    if (!left.size || !right.size)
        return 0;
    const overlap = setOverlap(left, right);
    return overlap / (left.size + right.size - overlap);
}
function cosineSimilarity(left, right) {
    if (!left?.length || !right?.length || left.length !== right.length)
        return undefined;
    let dot = 0;
    for (let i = 0; i < left.length; i++)
        dot += left[i] * right[i];
    return Math.max(0, Math.min(1, dot));
}
function tfidfCosine(left, right, docFreq, totalDocs = 1) {
    if (!left.termFreq.size || !right.termFreq.size)
        return 0;
    const idfOf = (term) => {
        if (!docFreq)
            return 1;
        const df = docFreq.get(term) ?? 1;
        return Math.log((totalDocs + 1) / (df + 1)) + 1;
    };
    let dot = 0;
    let normL = 0;
    let normR = 0;
    for (const [term, tf] of left.termFreq) {
        const w = (1 + Math.log(tf)) * idfOf(term);
        normL += w * w;
        const rtf = right.termFreq.get(term);
        if (rtf !== undefined) {
            const rw = (1 + Math.log(rtf)) * idfOf(term);
            dot += w * rw;
        }
    }
    if (dot === 0)
        return 0;
    for (const [term, tf] of right.termFreq) {
        const w = (1 + Math.log(tf)) * idfOf(term);
        normR += w * w;
    }
    if (normL === 0 || normR === 0)
        return 0;
    return Math.min(1, dot / (Math.sqrt(normL) * Math.sqrt(normR)));
}
function topicTokenOverlap(leftTopic, rightTopic) {
    if (!leftTopic || !rightTopic)
        return 0;
    if (leftTopic === rightTopic)
        return 1;
    const lParts = new Set(leftTopic.split(/[-_\s/]+/).filter(p => p.length >= 2));
    const rParts = new Set(rightTopic.split(/[-_\s/]+/).filter(p => p.length >= 2));
    if (!lParts.size || !rParts.size)
        return 0;
    return setOverlap(lParts, rParts) / Math.min(lParts.size, rParts.size);
}
function featureSimilarity(left, right, docFreq, totalDocs = 1) {
    const termJaccard = setJaccard(left.terms, right.terms);
    const tfidf = tfidfCosine(left, right, docFreq, totalDocs);
    const rawSim = textSimilarity(left.raw, right.raw);
    const exactOverlap = setOverlap(left.exacts, right.exacts);
    const moduleOverlap = setOverlap(left.pathModules, right.pathModules);
    const tagOverlap = setOverlap(left.tags, right.tags);
    const topicSim = topicTokenOverlap(left.topic, right.topic);
    // 统计具有语料区分度的共享主语/领域锚点词
    const maxAnchorDf = Math.max(4, Math.ceil(totalDocs * 0.5));
    let sharedAnchors = 0;
    for (const anchor of left.anchors) {
        if (!right.anchors.has(anchor))
            continue;
        const df = docFreq?.get(anchor) ?? 1;
        if (!docFreq || df <= maxAnchorDf)
            sharedAnchors++;
    }
    const anchorBonus = sharedAnchors >= 2 ? 0.34 : sharedAnchors === 1 ? 0.22 : 0;
    const exactBonus = exactOverlap > 0 ? Math.min(0.28, exactOverlap * 0.14) : 0;
    const moduleBonus = moduleOverlap > 0 ? Math.min(0.24, moduleOverlap * 0.16) : 0;
    const tagBonus = tagOverlap > 0 ? Math.min(0.18, tagOverlap * 0.09) : 0;
    const topicBonus = topicSim >= 0.5 ? 0.22 * topicSim : 0;
    const baseLexical = Math.max(tfidf, 0.45 * termJaccard + 0.55 * rawSim);
    const lexical = Math.min(1, baseLexical + anchorBonus + exactBonus + moduleBonus + tagBonus + topicBonus);
    const semantic = cosineSimilarity(left.vector, right.vector);
    return semantic !== undefined ? Math.min(1, 0.5 * lexical + 0.5 * semantic) : lexical;
}
function buildClusterProfile(memberIds, featureMap, docFreq, totalDocs = 1) {
    const fullTermFreq = new Map();
    const anchorCounts = new Map();
    const exacts = new Set();
    const paths = new Set();
    const pathModules = new Set();
    const tags = new Set();
    const rawParts = [];
    for (const id of memberIds) {
        const feat = featureMap.get(id);
        if (!feat)
            continue;
        rawParts.push(feat.raw);
        for (const [term, count] of feat.termFreq) {
            fullTermFreq.set(term, (fullTermFreq.get(term) ?? 0) + count);
        }
        for (const anchor of feat.anchors) {
            anchorCounts.set(anchor, (anchorCounts.get(anchor) ?? 0) + 1);
        }
        for (const v of feat.exacts)
            exacts.add(v);
        for (const p of feat.paths)
            paths.add(p);
        for (const m of feat.pathModules)
            pathModules.add(m);
        for (const t of feat.tags)
            tags.add(t);
    }
    // 仅保留簇内高权重核心词（Top-12），防止长尾词膨胀稀释交叉记忆的相似度。
    const scoredTerms = [...fullTermFreq.entries()].map(([term, tf]) => {
        const df = docFreq?.get(term) ?? 1;
        const idf = docFreq ? Math.log((totalDocs + 1) / (df + 1)) + 1 : 1;
        return { term, tf, score: tf * idf };
    }).sort((a, b) => b.score - a.score || a.term.localeCompare(b.term));
    const coreTermFreq = new Map();
    for (const item of scoredTerms.slice(0, 12))
        coreTermFreq.set(item.term, item.tf);
    const coreAnchors = new Set();
    const minAnchorMembers = memberIds.length >= 2 ? 2 : 1;
    for (const [anchor, count] of anchorCounts) {
        if (count >= minAnchorMembers)
            coreAnchors.add(anchor);
    }
    return {
        allTerms: new Set(fullTermFreq.keys()),
        profile: {
            id: 'cluster-profile',
            raw: rawParts.join(' '),
            terms: new Set([...coreTermFreq.keys(), ...coreAnchors]),
            termFreq: coreTermFreq,
            termFirstPos: new Map(),
            anchors: coreAnchors,
            exacts,
            paths,
            pathModules,
            topic: '',
            tags,
        },
    };
}
function normalizeTopicSlug(parts) {
    const cleaned = [];
    const seen = new Set();
    for (const raw of parts) {
        const trimmed = raw.trim().toLowerCase();
        if (!trimmed)
            continue;
        const isCjk = CJK_RE.test(trimmed);
        const token = isCjk
            ? [...trimmed.replace(/[^\u4e00-\u9fff\u3400-\u4dbfa-z0-9_-]+/g, '')].slice(0, 10).join('')
            : slugify(trimmed).replace(/^-+|-+$/g, '').slice(0, 20);
        if (!token || seen.has(token))
            continue;
        seen.add(token);
        cleaned.push(token);
        if (cleaned.length >= 3)
            break;
    }
    const slug = cleaned.join('-');
    return (slug.length > 48 ? slug.slice(0, 48).replace(/-+$/, '') : slug) || 'general';
}
/** 统一加载已有活跃集群与非通用主题词典（cluster 优先），供 kb.add / consolidate / observations 共用。 */
export function loadKnownTaxonomy(memory) {
    const known = new Map();
    for (const cluster of memory.listClusters('active')) {
        const name = cluster.name.trim();
        const key = name.toLowerCase();
        if (!name || key === 'general' || key === 'misc')
            continue;
        known.set(key, { name, keywords: [...cluster.keywords] });
    }
    for (const item of memory.listTopics()) {
        const name = item.topic.trim();
        const key = name.toLowerCase();
        if (!name || key === 'general' || key === 'misc' || known.has(key))
            continue;
        known.set(key, { name, keywords: [...item.keywords] });
    }
    return [...known.values()];
}
/**
 * 在线轻量动态分类（零 LLM 成本）：优先匹配已有活跃主题簇，否则从正文和代码锚点自底向上提炼主题与标签。
 */
export function classifyMemoryDynamic(input, existingClusters = []) {
    const feat = extractMemoryFeature({
        id: 'draft',
        content: input.content,
        exactValues: input.exactValues,
    });
    const rankedTerms = [...feat.termFreq.entries()]
        .sort((a, b) => Number(feat.anchors.has(b[0])) - Number(feat.anchors.has(a[0])) ||
        b[1] - a[1] ||
        (feat.termFirstPos.get(a[0]) ?? 999) - (feat.termFirstPos.get(b[0]) ?? 999) ||
        a[0].localeCompare(b[0]))
        .map(([term]) => term);
    let bestClusterName = '';
    let bestScore = 0;
    for (const cluster of existingClusters) {
        const kwSet = new Set([
            ...cluster.keywords.map(k => k.trim().toLowerCase()).filter(Boolean),
            ...cluster.name.toLowerCase().split(/[-_\s/]+/).filter(Boolean),
        ]);
        if (!kwSet.size)
            continue;
        const overlap = setOverlap(feat.terms, kwSet);
        if (overlap === 0)
            continue;
        // 分母至少取 2 防止单关键词主题在单字命中时虚高为 1.0；常规要求 >= 2 个共享词且达比例门槛（>= 0.25）。
        const denom = Math.max(2, Math.min(kwSet.size, Math.max(2, feat.terms.size)));
        const score = overlap / denom;
        const matchedSingleAnchor = overlap === 1 && kwSet.size === 1 && feat.terms.size <= 4 &&
            [...kwSet].some(kw => feat.anchors.has(kw));
        if (score > bestScore && ((overlap >= 2 && score >= 0.25) || matchedSingleAnchor)) {
            bestScore = score;
            bestClusterName = cluster.name;
        }
    }
    const tags = [...new Set([
            ...feat.pathModules,
            ...rankedTerms.slice(0, 6),
        ])].slice(0, 5);
    const topic = bestClusterName || normalizeTopicSlug([...feat.pathModules, ...rankedTerms.slice(0, 3)]);
    return { topic, tags };
}
function listAllRecords(memory, options) {
    const all = [];
    for (let page = 1;; page++) {
        const batch = memory.list({ ...options, limit: 100, page });
        all.push(...batch.results);
        if (!batch.pagination || batch.pagination.nextPage === null)
            break;
    }
    return all;
}
function stableFuzzyId(topic, memberIds) {
    const hash = createHash('sha256')
        .update(JSON.stringify([topic.toLowerCase(), [...memberIds].sort()]))
        .digest('hex')
        .slice(0, 12);
    return `fuzzy-${hash}`;
}
function deriveClusterTaxonomy(members, features, corpusDocFreq, totalDocs, preferredTopic) {
    const explicitTopics = new Map();
    const scores = new Map();
    const moduleCounts = new Map();
    for (const mem of members) {
        if (mem.topic) {
            const t = mem.topic.trim().toLowerCase();
            if (t && t !== 'general')
                explicitTopics.set(t, (explicitTopics.get(t) ?? 0) + 1);
        }
        const feat = features.get(mem.id);
        if (!feat)
            continue;
        for (const mod of feat.pathModules) {
            moduleCounts.set(mod, (moduleCounts.get(mod) ?? 0) + 1);
        }
        for (const [term, tf] of feat.termFreq) {
            const df = corpusDocFreq.get(term) ?? 1;
            const idf = Math.log((totalDocs + 1) / (df + 1)) + 1;
            scores.set(term, (scores.get(term) ?? 0) + Math.min(tf, 3) * idf);
        }
    }
    const rankedModules = [...moduleCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([m]) => m);
    const rankedTerms = [...scores.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([t]) => t);
    const majorityTopic = [...explicitTopics.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const topic = preferredTopic?.trim()
        || (majorityTopic && majorityTopic[1] >= Math.ceil(members.length * 0.6) ? majorityTopic[0] : '')
        || normalizeTopicSlug([...rankedModules.slice(0, 1), ...rankedTerms.slice(0, 3)]);
    const tags = [...new Set([...rankedModules.slice(0, 2), ...rankedTerms.slice(0, 6)])].slice(0, 6);
    return { topic, tags };
}
function clipSentence(text, maxLen = 140) {
    const single = text.replace(/\s+/g, ' ').trim();
    return single.length <= maxLen ? single : `${single.slice(0, maxLen - 3)}...`;
}
function buildExtractiveFuzzyContent(topic, tags, members, features) {
    const centrality = members.map(mem => {
        const f = features.get(mem.id);
        let simSum = 0;
        if (f) {
            for (const other of members) {
                if (other.id === mem.id)
                    continue;
                const of = features.get(other.id);
                if (of)
                    simSum += featureSimilarity(f, of);
            }
        }
        const avgSim = members.length > 1 ? simSum / (members.length - 1) : 1;
        return { mem, score: avgSim + (mem.priority / 500) };
    }).sort((a, b) => b.score - a.score || b.mem.updatedAt.localeCompare(a.mem.updatedAt) || a.mem.id.localeCompare(b.mem.id));
    const selected = [];
    for (const candidate of centrality) {
        if (selected.length >= 3)
            break;
        const duplicate = selected.some(existing => textSimilarity(existing.content, candidate.mem.content) >= 0.72);
        if (!duplicate || selected.length === 0)
            selected.push(candidate.mem);
    }
    const dates = members
        .map(m => (m.createdAt || m.updatedAt || '').slice(0, 10))
        .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort();
    const dateRange = dates.length
        ? (dates[0] === dates.at(-1) ? dates[0] : `${dates[0]}~${dates.at(-1)}`)
        : 'unknown-date';
    const exactCounts = new Map();
    for (const mem of members) {
        for (const val of mem.exactValues ?? exactMemoryValues(mem.content)) {
            exactCounts.set(val, (exactCounts.get(val) ?? 0) + 1);
        }
    }
    const exactValues = [...exactCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([val]) => val)
        .slice(0, 60);
    const types = [...new Set(members.map(m => m.type).filter(Boolean))].slice(0, 4);
    const points = selected.map(m => clipSentence(m.content, 140)).join('；');
    const clues = [...new Set([...tags, ...exactValues.slice(0, 8)])].slice(0, 10);
    const lines = [
        `[模糊记忆 · ${topic} · ${members.length}条 · ${dateRange}${types.length ? ` · ${types.join('/')}` : ''}]`,
        `核心要点：${points}`,
        ...(clues.length ? [`关键线索：${clues.join(', ')}`] : []),
    ];
    return { content: lines.join('\n'), exactValues };
}
async function synthesizeWithLlm(llm, members, fallbackTopic, fallbackTags) {
    const promptSpec = buildFuzzyConsolidatePrompt();
    const validIds = new Set(members.map(m => m.id));
    const payload = {
        suggested_topic: fallbackTopic,
        suggested_tags: fallbackTags,
        memories: members.map(m => ({
            id: m.id,
            type: m.type,
            topic: m.topic ?? '',
            created_at: m.createdAt,
            content: m.content.slice(0, 1200),
        })),
    };
    return chatWithFormatRetry(llm, {
        system: promptSpec.system,
        prompt: JSON.stringify(payload),
        label: promptSpec.label,
    }, raw => {
        const extracted = extractJsonObjectDetailed(raw);
        if (!extracted.object) {
            if (extracted.errorKind === 'syntax') {
                throw new Error(`Fuzzy consolidation response has JSON syntax error (${extracted.syntaxError ?? 'invalid JSON'}); expected a JSON object`);
            }
            throw new Error('Fuzzy consolidation response must be a JSON object');
        }
        const parsed = extracted.object;
        const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
        if (!summary)
            throw new Error('Fuzzy consolidation response requires non-empty summary');
        const topic = typeof parsed.topic === 'string' && parsed.topic.trim()
            ? parsed.topic.trim()
            : fallbackTopic;
        const tags = Array.isArray(parsed.tags)
            ? parsed.tags.filter((item) => typeof item === 'string' && item.trim().length > 0).map(item => item.trim().toLowerCase()).slice(0, 6)
            : [...fallbackTags];
        const conflictIds = Array.isArray(parsed.conflict_ids)
            ? [...new Set(parsed.conflict_ids.map(String).filter(id => validIds.has(id)))]
            : [];
        return { topic, tags, summary, conflict_ids: conflictIds };
    }, 'Return ONLY a JSON object: {"topic":"...","tags":["..."],"summary":"...","conflict_ids":[]}.');
}
function pairKey(a, b) {
    return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}
function hasConflictWithGroup(candidateId, groupIds, conflictPairs) {
    for (const id of groupIds) {
        if (conflictPairs.has(pairKey(candidateId, id)))
            return true;
    }
    return false;
}
/**
 * 执行动态分类、非冲突降温、多归属聚类与双模式（非 LLM / LLM）模糊记忆生成。
 */
export async function consolidateMemories(memory, options = {}) {
    const mode = options.mode ?? 'auto';
    const dryRun = Boolean(options.dryRun);
    const minClusterSize = Math.max(2, options.minClusterSize ?? 3);
    const maxFuzzyParents = Math.max(1, options.maxFuzzyParents ?? 3);
    const clusterThreshold = options.clusterThreshold ?? 0.28;
    const absorbThreshold = options.absorbThreshold ?? 0.30;
    const multiAssignThreshold = options.multiAssignThreshold ?? 0.30;
    const nowMs = options.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const tierConfig = {
        ...DEFAULT_TIER_CONFIG,
        ...(options.warmThreshold !== undefined ? { warmThreshold: options.warmThreshold } : {}),
        ...(options.foldThreshold !== undefined ? { foldThreshold: options.foldThreshold } : {}),
    };
    const allActiveAtomics = listAllRecords(memory, { status: 'active', tier: 'all', recordKind: 'atomic' });
    const activeFuzzies = listAllRecords(memory, { status: 'active', tier: 'fuzzy', recordKind: 'fuzzy' });
    const usageMap = memory.getUsageMap(allActiveAtomics.map(m => m.id));
    const vectors = memory.getVectorsByIds([...allActiveAtomics.map(m => m.id), ...activeFuzzies.map(f => f.id)]);
    const existingClusters = loadKnownTaxonomy(memory);
    // 1. 在线补全缺失动态分类的活跃原子记忆
    let classifiedUpdated = 0;
    for (let i = 0; i < allActiveAtomics.length; i++) {
        const rec = allActiveAtomics[i];
        if (rec.topic && rec.tags?.length)
            continue;
        const { topic, tags } = classifyMemoryDynamic(rec, existingClusters);
        const nextTopic = rec.topic || topic;
        const nextTags = rec.tags?.length ? rec.tags : tags;
        if (nextTopic !== (rec.topic ?? '') || nextTags.length !== (rec.tags?.length ?? 0)) {
            classifiedUpdated++;
            if (!dryRun) {
                const updated = memory.updateClassification(rec.id, { topic: nextTopic, tags: nextTags });
                if (updated)
                    allActiveAtomics[i] = updated;
            }
            else {
                allActiveAtomics[i] = { ...rec, topic: nextTopic, tags: nextTags };
            }
        }
    }
    // 2. 构建特征与语料 DF，同时执行冲突隔离守卫
    const featureMap = new Map();
    const docFreq = new Map();
    for (const rec of allActiveAtomics) {
        const feat = extractMemoryFeature(rec, vectors.get(rec.id));
        featureMap.set(rec.id, feat);
        for (const term of feat.terms)
            docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }
    const fuzzyFeatureMap = new Map();
    for (const fuzzy of activeFuzzies) {
        fuzzyFeatureMap.set(fuzzy.id, extractMemoryFeature(fuzzy, vectors.get(fuzzy.id)));
    }
    const conflictPairSet = new Set();
    const hardConflictIds = new Set();
    if (options.telemetryRoot) {
        for (const c of listConflicts(options.telemetryRoot, { status: 'unresolved' })) {
            if (c.left_kind === 'memory' && c.left_id)
                hardConflictIds.add(c.left_id);
            if (c.right_kind === 'memory' && c.right_id)
                hardConflictIds.add(c.right_id);
            if (c.left_id && c.right_id)
                conflictPairSet.add(pairKey(c.left_id, c.right_id));
        }
    }
    const corpusConflicts = findCorpusConflicts(allActiveAtomics.map(m => ({ id: m.id, content: m.content })), { maxPairs: 400 });
    for (const c of corpusConflicts) {
        if (c.relation === 'conflict') {
            hardConflictIds.add(c.leftId);
            hardConflictIds.add(c.rightId);
            conflictPairSet.add(pairKey(c.leftId, c.rightId));
        }
    }
    // 3. 评估降温（hot -> warm）与待折叠候选池
    const demotedIds = [];
    const foldCandidates = [];
    const skippedConflictIds = [];
    for (const rec of allActiveAtomics) {
        if (rec.tier === 'deep')
            continue;
        const usage = usageMap.get(rec.id);
        const hasConflict = hardConflictIds.has(rec.id) || (usage?.conflictCount ?? 0) > 0;
        const freshness = computeDecayFactor({
            kind: 'episodic',
            contentChangedAt: usage?.contentChangedAt ?? rec.updatedAt,
            readCount: usage?.readCount ?? 0,
            helpfulCount: usage?.helpfulCount ?? 0,
            ineffectiveCount: usage?.ineffectiveCount ?? 0,
            conflictCount: usage?.conflictCount ?? 0,
            nowMs,
        });
        if (hasConflict && (options.forceFold || freshness < tierConfig.foldThreshold)) {
            skippedConflictIds.push(rec.id);
            continue;
        }
        const decision = evaluateAtomicTierAction({
            tier: rec.tier,
            priority: rec.priority,
            freshness,
            cooldownUntil: rec.cooldownUntil,
            hasConflict,
            nowMs,
            forceFold: options.forceFold,
        }, tierConfig);
        if (decision === 'demote_warm') {
            demotedIds.push(rec.id);
            if (!dryRun)
                memory.setTier(rec.id, 'warm', { now: nowIso });
        }
        else if (decision === 'fold_candidate') {
            foldCandidates.push(rec);
        }
    }
    // 4. 增量吸收进现有活跃模糊记忆（支持多归属；预计算每个模糊簇画像与成员 Set 避免内层重复构图）
    const candidateById = new Map(allActiveAtomics.map(m => [m.id, m]));
    const fuzzyExistingMemberIds = new Map();
    const fuzzyExistingMemberSets = new Map();
    const fuzzyClusterProfiles = new Map();
    for (const fuzzy of activeFuzzies) {
        const members = memory.getFuzzyMembers(fuzzy.id, { state: 'folded', includeRecords: false });
        const ids = members.map(m => m.memberId);
        fuzzyExistingMemberIds.set(fuzzy.id, ids);
        fuzzyExistingMemberSets.set(fuzzy.id, new Set(ids));
        const fuzzyFeat = fuzzyFeatureMap.get(fuzzy.id);
        fuzzyClusterProfiles.set(fuzzy.id, ids.length
            ? buildClusterProfile(ids, featureMap, docFreq, allActiveAtomics.length)
            : { profile: fuzzyFeat, allTerms: fuzzyFeat.terms });
    }
    const candidateAssignedFuzzies = new Map();
    const absorbAdditions = new Map();
    for (const cand of foldCandidates) {
        const candFeat = featureMap.get(cand.id);
        const matches = [];
        for (const fuzzy of activeFuzzies) {
            const existingMembers = fuzzyExistingMemberIds.get(fuzzy.id) ?? [];
            if (fuzzyExistingMemberSets.get(fuzzy.id)?.has(cand.id))
                continue;
            if (hasConflictWithGroup(cand.id, existingMembers, conflictPairSet))
                continue;
            const fuzzyFeat = fuzzyFeatureMap.get(fuzzy.id);
            const built = fuzzyClusterProfiles.get(fuzzy.id);
            const sim = Math.max(featureSimilarity(candFeat, fuzzyFeat, docFreq, allActiveAtomics.length), featureSimilarity(candFeat, built.profile, docFreq, allActiveAtomics.length));
            if (sim >= absorbThreshold && setOverlap(candFeat.terms, built.allTerms) >= 2) {
                matches.push({ fuzzy, score: sim });
            }
        }
        matches.sort((a, b) => b.score - a.score || a.fuzzy.id.localeCompare(b.fuzzy.id));
        for (const match of matches.slice(0, maxFuzzyParents)) {
            const list = absorbAdditions.get(match.fuzzy.id) ?? [];
            list.push(cand.id);
            absorbAdditions.set(match.fuzzy.id, list);
            const assigned = candidateAssignedFuzzies.get(cand.id) ?? new Set();
            assigned.add(match.fuzzy.id);
            candidateAssignedFuzzies.set(cand.id, assigned);
        }
    }
    // 5. 未被既有模糊记忆吸收的候选记忆进行动态凝聚聚类
    const unabsorbed = foldCandidates.filter(cand => !(candidateAssignedFuzzies.get(cand.id)?.size));
    const rawClusters = [];
    for (const cand of unabsorbed) {
        const candFeat = featureMap.get(cand.id);
        let bestClusterIdx = -1;
        let bestAvgSim = 0;
        for (let idx = 0; idx < rawClusters.length; idx++) {
            const group = rawClusters[idx];
            if (hasConflictWithGroup(cand.id, group, conflictPairSet))
                continue;
            let simSum = 0;
            for (const memberId of group) {
                const mf = featureMap.get(memberId);
                if (mf)
                    simSum += featureSimilarity(candFeat, mf, docFreq, allActiveAtomics.length);
            }
            const avgSim = simSum / group.length;
            if (avgSim >= clusterThreshold && avgSim > bestAvgSim) {
                bestAvgSim = avgSim;
                bestClusterIdx = idx;
            }
        }
        if (bestClusterIdx >= 0) {
            rawClusters[bestClusterIdx].push(cand.id);
        }
        else {
            rawClusters.push([cand.id]);
        }
    }
    const qualifiedNewClusters = rawClusters.filter(group => group.length >= minClusterSize);
    const newClusterProfiles = qualifiedNewClusters.map(group => buildClusterProfile(group, featureMap, docFreq, allActiveAtomics.length));
    // 6. 多归属扩展：允许符合多个主题的高相关冷记忆同时归属到多个模糊记忆（最多 maxFuzzyParents 个）
    for (const cand of foldCandidates) {
        const candFeat = featureMap.get(cand.id);
        const currentParents = new Set(candidateAssignedFuzzies.get(cand.id) ?? []);
        const ownClusterIdx = qualifiedNewClusters.findIndex(g => g.includes(cand.id));
        if (ownClusterIdx >= 0)
            currentParents.add(`new:${ownClusterIdx}`);
        if (currentParents.size >= maxFuzzyParents)
            continue;
        // 尝试补充归属到其他新建簇（基于簇聚合画像 + 至少 2 个共享特征词防误归属）
        const extraNewMatches = [];
        for (let idx = 0; idx < qualifiedNewClusters.length; idx++) {
            if (currentParents.has(`new:${idx}`))
                continue;
            const group = qualifiedNewClusters[idx];
            if (hasConflictWithGroup(cand.id, group, conflictPairSet))
                continue;
            const { profile, allTerms } = newClusterProfiles[idx];
            const sharedTerms = setOverlap(candFeat.terms, allTerms);
            if (sharedTerms < 2)
                continue;
            const profileSim = featureSimilarity(candFeat, profile, docFreq, allActiveAtomics.length);
            if (profileSim >= multiAssignThreshold)
                extraNewMatches.push({ idx, score: profileSim });
        }
        extraNewMatches.sort((a, b) => b.score - a.score || a.idx - b.idx);
        for (const match of extraNewMatches) {
            if (currentParents.size >= maxFuzzyParents)
                break;
            qualifiedNewClusters[match.idx].push(cand.id);
            currentParents.add(`new:${match.idx}`);
        }
    }
    // 7. 合成/更新模糊记忆（支持 extractive & llm 双模式）
    const actions = [];
    const llmConflictsDetected = [];
    const foldedMemberParentCounts = new Map();
    const usedModes = new Set();
    const canUseLlm = Boolean(options.llm) && (mode === 'llm' || mode === 'auto');
    const scope = options.scope ?? 'project';
    const synthesizeCluster = async (members, preferredTopic) => {
        const derived = deriveClusterTaxonomy(members, featureMap, docFreq, allActiveAtomics.length, preferredTopic);
        const buildExtractive = () => buildExtractiveFuzzyContent(derived.topic, derived.tags, members, featureMap);
        if (!canUseLlm || !options.llm) {
            if (mode === 'llm') {
                throw new Error('LLM mode requested for fuzzy consolidation, but no LLM client is configured');
            }
            const extractive = buildExtractive();
            return {
                topic: derived.topic,
                tags: derived.tags,
                content: extractive.content,
                exactValues: extractive.exactValues,
                synthesisMode: 'extractive',
                acceptedMembers: members,
            };
        }
        try {
            const llmResult = await synthesizeWithLlm(options.llm, members, derived.topic, derived.tags);
            let accepted = members;
            const detectedConflictIds = llmResult.conflict_ids.length ? [...llmResult.conflict_ids] : undefined;
            if (detectedConflictIds?.length) {
                const conflictSet = new Set(detectedConflictIds);
                accepted = members.filter(m => !conflictSet.has(m.id));
                if (dryRun) {
                    // dryRun 不落盘也不重试，立即保留所有检出的冲突，确保调用方可见导致跳过的冲突原因。
                    llmConflictsDetected.push({ fuzzy_topic: llmResult.topic, member_ids: [...detectedConflictIds] });
                }
            }
            const dates = accepted
                .map(m => (m.createdAt || m.updatedAt || '').slice(0, 10))
                .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d))
                .sort();
            const dateRange = dates.length
                ? (dates[0] === dates.at(-1) ? dates[0] : `${dates[0]}~${dates.at(-1)}`)
                : 'unknown-date';
            const acceptedExacts = [...new Set(accepted.flatMap(m => m.exactValues ?? exactMemoryValues(m.content)))].slice(0, 60);
            const header = `[模糊记忆 · ${llmResult.topic} · ${accepted.length}条 · ${dateRange}]`;
            const content = llmResult.summary.startsWith('[模糊记忆')
                ? llmResult.summary
                : `${header}\n${llmResult.summary}`;
            return {
                topic: llmResult.topic,
                tags: llmResult.tags.length ? llmResult.tags : derived.tags,
                content,
                exactValues: acceptedExacts,
                synthesisMode: 'llm',
                acceptedMembers: accepted,
                ...(detectedConflictIds ? { detectedConflictIds } : {}),
            };
        }
        catch (error) {
            if (mode === 'llm')
                throw error;
            const extractive = buildExtractive();
            return {
                topic: derived.topic,
                tags: derived.tags,
                content: extractive.content,
                exactValues: extractive.exactValues,
                synthesisMode: 'extractive',
                acceptedMembers: members,
                fallbackReason: error instanceof Error ? error.message : String(error),
            };
        }
    };
    const recordCommittedConflicts = (topic, conflictIds) => {
        if (dryRun || !conflictIds?.length)
            return;
        llmConflictsDetected.push({ fuzzy_topic: topic, member_ids: [...conflictIds] });
        if (options.telemetryRoot && conflictIds.length >= 2) {
            upsertConflict(options.telemetryRoot, {
                leftId: conflictIds[0],
                rightId: conflictIds[1],
                leftKind: 'memory',
                rightKind: 'memory',
                scope,
                relation: 'conflict',
                reason: `Detected semantic contradiction during fuzzy consolidation (${topic})`,
                score: 0.85,
                detectedBy: 'kb_consolidate',
                evidence: [...conflictIds],
                now: nowIso,
            });
        }
    };
    const toMemberSnapshot = (member) => ({
        id: member.id,
        version: member.version,
        content: member.content,
        tier: member.tier,
        topic: member.topic ?? '',
        ...(member.cooldownUntil ? { cooldownUntil: member.cooldownUntil } : {}),
    });
    const isFreshFoldMemberUsable = (member) => {
        if (member.status !== 'active' || member.recordKind !== 'atomic')
            return false;
        if (!options.forceFold && member.cooldownUntil) {
            const untilMs = Date.parse(member.cooldownUntil);
            if (Number.isFinite(untilMs) && untilMs > nowMs)
                return false;
        }
        if (foldedMemberParentCounts.has(member.id))
            return true;
        if (member.tier === 'deep')
            return false;
        return true;
    };
    // 7a. 处理增量吸收到现有模糊记忆
    const touchedExistingFuzzyIds = new Set();
    for (const [fuzzyId, addedIds] of absorbAdditions) {
        const fuzzy = activeFuzzies.find(f => f.id === fuzzyId);
        if (!fuzzy)
            continue;
        const plannedExistingIds = fuzzyExistingMemberIds.get(fuzzyId) ?? [];
        const excludedAddedIds = new Set();
        for (let attempt = 0; attempt < 2; attempt++) {
            const snapshot = dryRun ? undefined : memory.getFuzzyCommitSnapshot(fuzzyId);
            const latestFuzzy = dryRun ? fuzzy : snapshot?.record;
            if (!latestFuzzy || latestFuzzy.status !== 'active' || latestFuzzy.recordKind !== 'fuzzy')
                break;
            const currentFoldedIds = dryRun ? plannedExistingIds : snapshot.foldedMemberIds;
            const currentFoldedSet = new Set(currentFoldedIds);
            const existingMemberRecords = currentFoldedIds
                .map(id => (dryRun ? (candidateById.get(id) ?? memory.getExact(id)) : memory.getExact(id)))
                .filter((item) => Boolean(item && item.status === 'active' && item.recordKind === 'atomic'));
            const freshAddedRecords = [...new Set(addedIds)]
                .filter(id => !currentFoldedSet.has(id) && !excludedAddedIds.has(id))
                .map(id => (dryRun ? (candidateById.get(id) ?? memory.getExact(id)) : memory.getExact(id)))
                .filter((item) => Boolean(item && (dryRun || isFreshFoldMemberUsable(item))));
            if (!freshAddedRecords.length)
                break;
            const memberRecords = [...existingMemberRecords, ...freshAddedRecords];
            if (memberRecords.length < minClusterSize)
                break;
            const remainingAddedIds = freshAddedRecords.map(m => m.id);
            const synth = await synthesizeCluster(memberRecords, latestFuzzy.topic);
            if (synth.acceptedMembers.length < minClusterSize)
                break;
            const acceptedIds = synth.acceptedMembers.map(m => m.id);
            const acceptedAdded = remainingAddedIds.filter(id => acceptedIds.includes(id));
            if (!acceptedAdded.length)
                break;
            if (!dryRun) {
                const commit = await memory.commitFuzzyConsolidation({
                    fuzzyInput: {
                        id: latestFuzzy.id,
                        content: synth.content,
                        type: 'fuzzy_summary',
                        scene: latestFuzzy.scene || synth.topic,
                        session: latestFuzzy.session,
                        priority: Math.max(latestFuzzy.priority, ...synth.acceptedMembers.map(m => Math.min(80, m.priority))),
                        status: 'active',
                        tier: 'fuzzy',
                        recordKind: 'fuzzy',
                        topic: synth.topic,
                        tags: synth.tags,
                        synthesisMode: synth.synthesisMode,
                        exactValues: synth.exactValues,
                        sourceMessageIds: [...new Set([...latestFuzzy.sourceMessageIds, ...synth.acceptedMembers.flatMap(m => m.sourceMessageIds)])].slice(0, 100),
                    },
                    expectedFuzzy: {
                        ...snapshot.expectedFuzzy,
                        foldedMemberIds: existingMemberRecords.map(m => m.id),
                    },
                    expectedMembers: synth.acceptedMembers.map(toMemberSnapshot),
                    linkMemberIds: acceptedAdded,
                    foldMembers: true,
                    cluster: {
                        id: slugify(synth.topic) || latestFuzzy.id,
                        name: synth.topic,
                        keywords: synth.tags,
                    },
                    now: nowIso,
                });
                if (!commit.committed) {
                    if (attempt === 0 && commit.reason === 'fuzzy_membership_changed') {
                        continue;
                    }
                    if (attempt === 0 && commit.reason === 'members_changed' && commit.changedMemberIds?.length) {
                        for (const changedId of commit.changedMemberIds) {
                            // 仅排除并发变更的新增候选；已有 folded 成员将在下一轮重读其最新状态/内容后参与重新综合，不从摘要中静默剔除。
                            if (!currentFoldedSet.has(changedId)) {
                                excludedAddedIds.add(changedId);
                            }
                        }
                        continue;
                    }
                    break;
                }
                if (options.telemetryRoot) {
                    for (const memberId of acceptedAdded) {
                        recordLineageEdge(options.telemetryRoot, {
                            fromId: latestFuzzy.id,
                            fromKind: 'memory',
                            toId: memberId,
                            toKind: 'memory',
                            relation: 'consolidates',
                            scope,
                            rationale: `Absorbed into fuzzy memory (${synth.synthesisMode})`,
                            now: nowIso,
                        });
                    }
                }
            }
            recordCommittedConflicts(synth.topic, synth.detectedConflictIds);
            touchedExistingFuzzyIds.add(fuzzyId);
            usedModes.add(synth.synthesisMode);
            for (const id of acceptedAdded) {
                foldedMemberParentCounts.set(id, (foldedMemberParentCounts.get(id) ?? 0) + 1);
            }
            actions.push({
                action: 'absorb',
                fuzzyId: latestFuzzy.id,
                topic: synth.topic,
                tags: synth.tags,
                synthesisMode: synth.synthesisMode,
                memberIds: acceptedIds,
                addedMemberIds: acceptedAdded,
                summaryPreview: clipSentence(synth.content, 160),
                ...(synth.fallbackReason ? { fallbackReason: synth.fallbackReason } : {}),
            });
            break;
        }
    }
    // 7b. 创建新的模糊记忆
    for (const memberIds of qualifiedNewClusters) {
        const uniqueMemberIds = [...new Set(memberIds)];
        const excludedIds = new Set();
        for (let attempt = 0; attempt < 2; attempt++) {
            const memberRecords = uniqueMemberIds
                .filter(id => !excludedIds.has(id))
                .map(id => (dryRun ? candidateById.get(id) : memory.getExact(id)))
                .filter((item) => Boolean(item && (dryRun || isFreshFoldMemberUsable(item))));
            if (memberRecords.length < minClusterSize)
                break;
            const synth = await synthesizeCluster(memberRecords);
            if (synth.acceptedMembers.length < minClusterSize)
                break;
            const acceptedIds = synth.acceptedMembers.map(m => m.id);
            const fuzzyId = stableFuzzyId(synth.topic, acceptedIds);
            if (!dryRun) {
                const commit = await memory.commitFuzzyConsolidation({
                    fuzzyInput: {
                        id: fuzzyId,
                        content: synth.content,
                        type: 'fuzzy_summary',
                        scene: synth.topic,
                        session: synth.acceptedMembers[0]?.session ?? '',
                        priority: Math.max(...synth.acceptedMembers.map(m => Math.min(80, m.priority))),
                        status: 'active',
                        tier: 'fuzzy',
                        recordKind: 'fuzzy',
                        topic: synth.topic,
                        tags: synth.tags,
                        synthesisMode: synth.synthesisMode,
                        exactValues: synth.exactValues,
                        sourceMessageIds: [...new Set(synth.acceptedMembers.flatMap(m => m.sourceMessageIds))].slice(0, 100),
                    },
                    expectNewFuzzy: true,
                    expectedMembers: synth.acceptedMembers.map(toMemberSnapshot),
                    linkMemberIds: acceptedIds,
                    foldMembers: true,
                    cluster: {
                        id: slugify(synth.topic) || fuzzyId,
                        name: synth.topic,
                        keywords: synth.tags,
                    },
                    now: nowIso,
                });
                if (!commit.committed) {
                    if (commit.reason === 'members_changed' && attempt === 0 && commit.changedMemberIds?.length) {
                        for (const changedId of commit.changedMemberIds)
                            excludedIds.add(changedId);
                        continue;
                    }
                    break;
                }
                if (options.telemetryRoot) {
                    for (const memberId of acceptedIds) {
                        recordLineageEdge(options.telemetryRoot, {
                            fromId: fuzzyId,
                            fromKind: 'memory',
                            toId: memberId,
                            toKind: 'memory',
                            relation: 'consolidates',
                            scope,
                            rationale: `Consolidated into fuzzy memory (${synth.synthesisMode})`,
                            now: nowIso,
                        });
                    }
                }
            }
            recordCommittedConflicts(synth.topic, synth.detectedConflictIds);
            usedModes.add(synth.synthesisMode);
            for (const id of acceptedIds) {
                foldedMemberParentCounts.set(id, (foldedMemberParentCounts.get(id) ?? 0) + 1);
            }
            actions.push({
                action: 'create',
                fuzzyId,
                topic: synth.topic,
                tags: synth.tags,
                synthesisMode: synth.synthesisMode,
                memberIds: acceptedIds,
                addedMemberIds: acceptedIds,
                summaryPreview: clipSentence(synth.content, 160),
                ...(synth.fallbackReason ? { fallbackReason: synth.fallbackReason } : {}),
            });
            break;
        }
    }
    // 7c. LLM 精炼升级既有的 extractive 模糊记忆
    const shouldUpgrade = canUseLlm && options.upgradeExtractiveWithLlm !== false;
    if (shouldUpgrade) {
        for (const fuzzy of activeFuzzies) {
            if (touchedExistingFuzzyIds.has(fuzzy.id))
                continue;
            if (fuzzy.synthesisMode === 'llm')
                continue;
            const snapshot = dryRun ? undefined : memory.getFuzzyCommitSnapshot(fuzzy.id);
            const latestFuzzy = dryRun ? fuzzy : snapshot?.record;
            if (!latestFuzzy || latestFuzzy.status !== 'active' || latestFuzzy.recordKind !== 'fuzzy' || latestFuzzy.synthesisMode === 'llm') {
                continue;
            }
            const members = dryRun
                ? memory.getFuzzyMembers(latestFuzzy.id, { state: 'folded', includeRecords: true })
                    .map(item => item.member)
                    .filter((item) => Boolean(item && item.status === 'active' && item.recordKind === 'atomic'))
                : snapshot.foldedMemberIds
                    .map(id => memory.getExact(id))
                    .filter((item) => Boolean(item && item.status === 'active' && item.recordKind === 'atomic'));
            if (members.length < minClusterSize)
                continue;
            const synth = await synthesizeCluster(members, latestFuzzy.topic);
            if (synth.synthesisMode !== 'llm' || synth.acceptedMembers.length < minClusterSize)
                continue;
            if (!dryRun) {
                const commit = await memory.commitFuzzyConsolidation({
                    fuzzyInput: {
                        id: latestFuzzy.id,
                        content: synth.content,
                        type: 'fuzzy_summary',
                        scene: latestFuzzy.scene || synth.topic,
                        session: latestFuzzy.session,
                        priority: latestFuzzy.priority,
                        status: 'active',
                        tier: 'fuzzy',
                        recordKind: 'fuzzy',
                        topic: synth.topic,
                        tags: synth.tags,
                        synthesisMode: 'llm',
                        exactValues: synth.exactValues,
                        sourceMessageIds: latestFuzzy.sourceMessageIds,
                    },
                    expectedFuzzy: {
                        ...snapshot.expectedFuzzy,
                        foldedMemberIds: members.map(m => m.id),
                    },
                    expectedMembers: synth.acceptedMembers.map(toMemberSnapshot),
                    cluster: {
                        id: slugify(synth.topic) || latestFuzzy.id,
                        name: synth.topic,
                        keywords: synth.tags,
                    },
                    now: nowIso,
                });
                if (!commit.committed)
                    continue;
            }
            recordCommittedConflicts(synth.topic, synth.detectedConflictIds);
            usedModes.add('llm');
            actions.push({
                action: 'upgrade_llm',
                fuzzyId: latestFuzzy.id,
                topic: synth.topic,
                tags: synth.tags,
                synthesisMode: 'llm',
                memberIds: synth.acceptedMembers.map(m => m.id),
                addedMemberIds: [],
                summaryPreview: clipSentence(synth.content, 160),
            });
        }
    }
    const effectiveMode = usedModes.size > 1
        ? 'mixed'
        : usedModes.has('llm')
            ? 'llm'
            : 'extractive';
    const multiAssignedMembers = [...foldedMemberParentCounts.values()].filter(count => count > 1).length;
    return {
        schema_version: 'evolve-memory-consolidate/1.0',
        mode,
        effective_mode: effectiveMode,
        dry_run: dryRun,
        generated_at: nowIso,
        summary: {
            scanned_atomic: allActiveAtomics.length,
            classified_updated: classifiedUpdated,
            demoted_to_warm: demotedIds.length,
            fold_candidates: foldCandidates.length,
            skipped_conflicts: skippedConflictIds.length,
            fuzzy_created: actions.filter(a => a.action === 'create').length,
            fuzzy_updated: actions.filter(a => a.action === 'absorb').length,
            fuzzy_upgraded_llm: actions.filter(a => a.action === 'upgrade_llm').length,
            members_folded: foldedMemberParentCounts.size,
            multi_assigned_members: multiAssignedMembers,
        },
        actions,
        demoted_ids: demotedIds,
        skipped_conflict_ids: skippedConflictIds,
        llm_conflicts_detected: llmConflictsDetected,
    };
}
const lastAutoConsolidateAt = new Map();
/**
 * 轻量自动触发入口：当活跃原子记忆数达到阈值且超过节流间隔时，自动以非 LLM 模式执行降温与模糊记忆聚合。
 */
export async function maybeAutoConsolidate(memory, options = {}) {
    if (process.env.EVOLVE_AUTO_CONSOLIDATE === '0' || process.env.EVOLVE_AUTO_CONSOLIDATE === 'false') {
        return { triggered: false, reason: 'disabled_by_env' };
    }
    const nowMs = options.nowMs ?? Date.now();
    const minIntervalMs = options.minIntervalMs ?? 5 * 60_000;
    const throttleKey = options.throttleKey ?? options.telemetryRoot ?? 'default';
    const lastRun = lastAutoConsolidateAt.get(throttleKey) ?? 0;
    if (minIntervalMs > 0 && nowMs - lastRun < minIntervalMs) {
        return { triggered: false, reason: 'throttled' };
    }
    const envThreshold = Number(process.env.EVOLVE_AUTO_CONSOLIDATE_THRESHOLD);
    const threshold = options.autoThreshold ?? (Number.isFinite(envThreshold) && envThreshold > 0 ? envThreshold : 20);
    const topAtomics = memory.list({ status: 'active', tier: 'top', recordKind: 'atomic', limit: threshold + 1 }).results;
    if (topAtomics.length < threshold) {
        return { triggered: false, reason: 'below_threshold' };
    }
    lastAutoConsolidateAt.set(throttleKey, nowMs);
    const report = await consolidateMemories(memory, {
        mode: 'extractive',
        minClusterSize: options.minClusterSize ?? 3,
        telemetryRoot: options.telemetryRoot,
        scope: options.scope,
        nowMs,
    });
    return { triggered: true, report };
}
export function renderConsolidateCompact(report) {
    const s = report.summary;
    const lines = [
        `kb consolidate | mode: ${report.mode} (${report.effective_mode})${report.dry_run ? ' [DRY-RUN]' : ''} | scanned: ${s.scanned_atomic}, classified: ${s.classified_updated}, demoted_warm: ${s.demoted_to_warm}`,
        `fuzzy: +${s.fuzzy_created} created, ${s.fuzzy_updated} absorbed, ${s.fuzzy_upgraded_llm} llm-upgraded | folded: ${s.members_folded} (multi-parent: ${s.multi_assigned_members}) | skipped_conflicts: ${s.skipped_conflicts}`,
    ];
    if (!report.actions.length) {
        lines.push('(no fuzzy consolidation actions)');
    }
    else {
        for (const item of report.actions) {
            lines.push(`- [${item.action}] ${item.fuzzyId} (${item.synthesisMode}) | topic: ${item.topic} | members: ${item.memberIds.length} (+${item.addedMemberIds.length})`);
            lines.push(`    ${item.summaryPreview}`);
        }
    }
    return lines.join('\n') + '\n';
}
