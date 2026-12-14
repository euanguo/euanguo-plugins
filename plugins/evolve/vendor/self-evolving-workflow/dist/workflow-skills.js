import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, posix, resolve } from 'node:path';
import { localSkillRoots, readSnapshotFile, skillBindingMode, snapshotRevision, snapshotSkill } from './workflow-snapshots.js';
import { parseDocument } from 'yaml';
import { InputError, requireText, sha256Hex, sha256Prefixed, stripBom } from './common.js';
import { isWikiCategory } from './wiki-entry.js';
import { historicalWorkflowName, odysseyModes, orchestrationSteps, workflowName } from './workflow-names.js';
const internal = new Set(orchestrationSteps.map(workflowName));
const odyssey = new Map(odysseyModes.map(mode => ['ew-odyssey-' + mode, mode]));
export const commandNames = [
    ...internal, ...odyssey.keys(), 'ew-swarm', 'ew-impeccable', 'ew-prototype',
];
export const projectSkillRoots = [
    'skills',
    '.evolve/skills',
    '.agents/skills',
    '.codex/skills',
    '.claude/skills',
    '.agents/plugins/self-evolving-workflow/skills',
    '.codex/plugins/self-evolving-workflow/skills',
    '.claude/plugins/self-evolving-workflow/skills',
];
const MAX_COMMIT_CACHE = 24;
const commitCaches = new Map();
function commitCache(root, commit) {
    const key = `${resolve(root)}\0${commit}`;
    let cache = commitCaches.get(key);
    if (cache) {
        commitCaches.delete(key);
        commitCaches.set(key, cache);
        return cache;
    }
    if (commitCaches.size >= MAX_COMMIT_CACHE) {
        const oldest = commitCaches.keys().next().value;
        if (oldest !== undefined)
            commitCaches.delete(oldest);
    }
    cache = {
        invalidPaths: new Set(),
        extraEntries: new Map(),
        blobsByOid: new Map(),
        markdowns: new Map(),
    };
    commitCaches.set(key, cache);
    return cache;
}
export function workflowHash(bytes) {
    return sha256Prefixed(bytes);
}
function git(root, ...args) {
    try {
        return execFileSync('git', args, { cwd: root, windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    }
    catch (error) {
        throw new InputError('Git could not read the workflow revision or path: ' + args.slice(1).join(' '), { cause: error });
    }
}
export function workflowHead(root) {
    return git(root, 'rev-parse', 'HEAD^{commit}').toString().trim();
}
export function workflowPath(value, extension) {
    if (!value || /[\\:\u0000-\u001f*?[\]]/.test(value) || value.split('/').some(part => !part || part === '.' || part === '..') ||
        (extension && !value.toLowerCase().endsWith(extension))) {
        throw new InputError('Invalid workflow path: ' + value);
    }
    return value;
}
function underProjectSkillRoots(path) {
    return projectSkillRoots.some(rootPath => path === rootPath || path.startsWith(rootPath + '/'));
}
function ensureSkillTree(root, commit) {
    const cache = commitCache(root, commit);
    if (cache.skillEntries)
        return cache;
    const entries = new Map();
    const raw = git(root, 'ls-tree', '-r', '-t', '-z', commit, '--', ...projectSkillRoots).toString('utf8');
    for (const record of raw.split('\0')) {
        if (!record)
            continue;
        const match = /^(100644|100755|040000) (blob|tree) ([0-9a-f]{40}|[0-9a-f]{64})\t(.+)$/.exec(record);
        if (match) {
            entries.set(match[4], { type: match[2], object: match[3] });
        }
        else {
            const tab = record.indexOf('\t');
            if (tab >= 0)
                cache.invalidPaths.add(record.slice(tab + 1));
        }
    }
    cache.skillEntries = entries;
    return cache;
}
function readBlobsBatch(root, cache, oids) {
    const missing = [...new Set(oids)].filter(oid => !cache.blobsByOid.has(oid));
    if (!missing.length)
        return;
    let out;
    try {
        out = execFileSync('git', ['cat-file', '--batch'], {
            cwd: root,
            input: Buffer.from(missing.join('\n') + '\n', 'utf8'),
            windowsHide: true,
            maxBuffer: 64 * 1024 * 1024,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
    }
    catch (error) {
        throw new InputError('Git could not read workflow blobs in batch', { cause: error });
    }
    // 严格按 header 后的字节长度切片二进制缓冲，避免正文换行或二进制字节干扰。
    let offset = 0;
    while (offset < out.length) {
        const nl = out.indexOf(0x0a, offset);
        if (nl < 0)
            throw new InputError('Unexpected end of git cat-file --batch output');
        const header = out.subarray(offset, nl).toString('utf8').replace(/\r$/, '');
        const space = header.indexOf(' ');
        const oid = space >= 0 ? header.slice(0, space) : header;
        const rest = space >= 0 ? header.slice(space + 1) : '';
        if (rest === 'missing')
            throw new InputError('Workflow object is unavailable: ' + oid);
        const parts = rest.split(' ');
        const type = parts[0];
        const size = Number(parts[1]);
        if (type !== 'blob' || !Number.isSafeInteger(size) || size < 0) {
            throw new InputError('Unexpected git object in workflow batch: ' + header);
        }
        const bodyStart = nl + 1;
        const bodyEnd = bodyStart + size;
        if (bodyEnd > out.length)
            throw new InputError('Truncated git blob in workflow batch: ' + oid);
        cache.blobsByOid.set(oid, Buffer.from(out.subarray(bodyStart, bodyEnd)));
        offset = bodyEnd + (out[bodyEnd] === 0x0a ? 1 : 0);
    }
}
function prefetchPackageBlobs(root, commit, packagePath) {
    const cache = ensureSkillTree(root, commit);
    const prefix = packagePath + '/';
    const oids = [];
    for (const [path, member] of cache.skillEntries) {
        if (member.type !== 'blob' || !path.startsWith(prefix))
            continue;
        if (path.endsWith('.md') || path.endsWith('/openai.yaml') || path.endsWith('/SKILL.md') || path === `${packagePath}/agents/openai.yaml`) {
            oids.push(member.object);
        }
    }
    readBlobsBatch(root, cache, oids);
}
function findTreeMember(root, commit, path) {
    workflowPath(path);
    if (underProjectSkillRoots(path)) {
        const cache = ensureSkillTree(root, commit);
        if (cache.invalidPaths.has(path)) {
            throw new InputError('Workflow path is unavailable or is not a regular entry: ' + path);
        }
        return cache.skillEntries.get(path);
    }
    const cache = commitCache(root, commit);
    if (cache.extraEntries.has(path)) {
        const cached = cache.extraEntries.get(path);
        if (cached === null)
            return undefined;
        return cached;
    }
    const record = git(root, 'ls-tree', '-z', commit, '--', path).toString();
    if (!record) {
        cache.extraEntries.set(path, null);
        return undefined;
    }
    const match = /^(100644|100755|040000) (blob|tree) ([0-9a-f]{40}|[0-9a-f]{64})\t([^\0]+)\0$/.exec(record);
    if (!match || match[4] !== path)
        throw new InputError('Workflow path is unavailable or is not a regular entry: ' + path);
    const entry = { type: match[2], object: match[3] };
    cache.extraEntries.set(path, entry);
    return entry;
}
function treeMember(root, commit, path) {
    const member = findTreeMember(root, commit, path);
    if (!member)
        throw new InputError('Workflow path is unavailable: ' + path);
    return member;
}
export function workflowBlob(root, commit, path) {
    if (snapshotRevision.test(commit))
        return readSnapshotFile(root, commit, path);
    const member = treeMember(root, commit, path);
    if (member.type !== 'blob')
        throw new InputError('Expected a regular workflow file: ' + path);
    const cache = commitCache(root, commit);
    const cached = cache.blobsByOid.get(member.object);
    if (cached)
        return cached;
    const bytes = git(root, 'cat-file', 'blob', member.object);
    cache.blobsByOid.set(member.object, bytes);
    return bytes;
}
export function workflowHeader(text) {
    const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(stripBom(text));
    if (!header)
        return {};
    const doc = parseDocument(header[1], { strict: true, uniqueKeys: true });
    if (doc.errors.length > 0) {
        const detail = doc.errors[0].message.split('\n')[0];
        throw new InputError(`Invalid YAML frontmatter: ${detail}`, { cause: doc.errors[0] });
    }
    return workflowRecord(doc.toJS(), 'YAML frontmatter');
}
export function workflowRecord(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new InputError('Invalid ' + label);
    return value;
}
export function workflowStrings(value, label) {
    if (!Array.isArray(value))
        throw new InputError(label + ' must be an array');
    return value.map(item => requireText(item, label));
}
export function workflowMeta(value) {
    const item = workflowRecord(value, 'artifact metadata');
    return {
        kind: requireText(item.kind, 'artifact kind'), schema: requireText(item.schema, 'artifact schema'),
        role: requireText(item.role, 'artifact role'),
        ...(item.alias === undefined ? {} : { alias: requireText(item.alias, 'artifact alias') }),
    };
}
function linkPath(from, destination) {
    const path = decodeURI(destination.split('#', 1)[0]);
    if (!path || path.startsWith('/') || /[\\:]/.test(path))
        throw new InputError('Use a package-relative Markdown link');
    return workflowPath(posix.join(posix.dirname(from), path), '.md');
}
function extractMarkdownLinks(markdown) {
    return [...markdown.matchAll(/\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)/g)]
        .map(match => match[1].replace(/^<|>$/g, ''));
}
function readMarkdownEntry(root, skill, path) {
    const normalized = workflowPath(path, '.md');
    const cache = commitCache(root, skill.commit);
    const fullPath = `${skill.package_path}/${normalized}`;
    const cached = cache.markdowns.get(fullPath);
    if (cached && !snapshotRevision.test(skill.commit))
        return cached;
    const bytes = workflowBlob(root, skill.commit, fullPath);
    const markdown = bytes.toString('utf8');
    const entry = {
        path: normalized,
        markdown,
        sha256: 'sha256:' + sha256Hex(bytes),
        links: extractMarkdownLinks(markdown),
    };
    cache.markdowns.set(fullPath, entry);
    return entry;
}
export function readWorkflowMarkdown(root, skill, path) {
    const entry = readMarkdownEntry(root, skill, path);
    return { path: entry.path, markdown: entry.markdown, sha256: entry.sha256 };
}
export function readWorkflowLink(root, skill, from, destination) {
    const source = readMarkdownEntry(root, skill, from);
    if (!source.links.includes(destination))
        throw new InputError('Select a declared Markdown link from ' + from);
    return readWorkflowMarkdown(root, skill, linkPath(from, destination));
}
export function findWorkflowPackageTree(root, commit, packageName, isStep, legacy = false) {
    const suffix = isStep
        ? (legacy ? 'maestro/steps/' : 'ew-orchestrate/steps/') + packageName
        : packageName;
    for (const skillRoot of projectSkillRoots) {
        const packagePath = `${skillRoot}/${suffix}`;
        const tree = findTreeMember(root, commit, packagePath);
        if (tree?.type === 'tree')
            return { packagePath, tree };
    }
    return undefined;
}
function parseProfileTags(value) {
    if (Array.isArray(value)) {
        const items = [...new Set(value.filter((item) => typeof item === 'string' && item.trim().length > 0).map(item => item.trim()))];
        return items.length ? items : undefined;
    }
    if (typeof value === 'string' && value.trim() && value.trim() !== 'optional') {
        return [value.trim()];
    }
    return undefined;
}
export function bindWorkflowSkill(root, command, commit) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(command) || (commit !== undefined && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))) {
        throw new InputError('Invalid Skill command or Git commit');
    }
    const name = workflowName(command);
    const mode = odyssey.get(name);
    const expectedId = mode ? 'ew-odyssey' : name;
    const isStep = internal.has(name);
    const bindingMode = commit ? 'git' : skillBindingMode(root);
    if (!commit && bindingMode !== 'local') {
        try {
            commit = workflowHead(root);
        }
        catch (error) {
            if (bindingMode === 'git')
                throw error;
        }
    }
    let matched = commit && bindingMode !== 'local'
        ? findWorkflowPackageTree(root, commit, isStep ? name : expectedId, isStep) : undefined;
    const oldName = historicalWorkflowName(expectedId);
    if (!matched && commit && bindingMode !== 'local' && oldName) {
        matched = findWorkflowPackageTree(root, commit, oldName, isStep, true);
    }
    if (!matched && bindingMode !== 'git') {
        const suffix = isStep ? 'ew-orchestrate/steps/' + name : expectedId;
        const source = localSkillRoots(root, projectSkillRoots).map(base => join(base, suffix))
            .find(path => existsSync(join(path, 'SKILL.md')));
        if (source) {
            const snapshot = snapshotSkill(root, source);
            commit = snapshot.revision;
            matched = { packagePath: snapshot.packagePath, tree: { type: 'tree', object: snapshot.digest } };
        }
    }
    if (!matched || !commit) {
        const fallbackPath = isStep ? 'skills/ew-orchestrate/steps/' + name : 'skills/' + expectedId;
        throw new InputError('Workflow package is unavailable: ' + fallbackPath);
    }
    const { packagePath, tree } = matched;
    if (!snapshotRevision.test(commit))
        prefetchPackageBlobs(root, commit, packagePath);
    const entry = 'SKILL.md';
    const header = workflowHeader(workflowBlob(root, commit, packagePath + '/' + entry).toString('utf8'));
    const skillId = requireText(header.name, 'Skill name');
    if (workflowName(skillId) !== expectedId)
        throw new InputError('Skill name does not match ' + name);
    const preparation = mode ? 'references/prepare/odyssey-' + mode + '.md' : undefined;
    const modeHeader = preparation ? workflowHeader(workflowBlob(root, commit, packagePath + '/' + preparation).toString('utf8')) : undefined;
    const contract = workflowRecord(modeHeader?.contract ?? header.contract ?? {}, 'Skill contract');
    const links = preparation ? [preparation, ...workflowStrings(modeHeader?.required_links ?? [], 'required_links')]
        : workflowStrings(header.required_links ?? [], 'required_links');
    const gates = workflowRecord(contract.gates ?? {}, 'Skill gates');
    const consumes = Array.isArray(contract.consumes) ? contract.consumes.map(value => ({
        ...workflowMeta(value), required: value.required === true, accepts_negative_evidence: value.accepts_negative_evidence === true,
    })) : [];
    const produces = Array.isArray(contract.produces) ? contract.produces.map(value => ({
        ...workflowMeta(value), path: workflowPath(requireText(value.path, 'output path')), required: value.required === true,
    })) : [];
    if (produces.some(item => !item.path.startsWith('outputs/')))
        throw new InputError('Skill output slots belong under outputs/');
    const rawCategories = parseProfileTags(modeHeader?.wiki_categories ?? header.wiki_categories)?.filter(isWikiCategory);
    const rawProfile = modeHeader?.search_profile ?? header.search_profile;
    const profileObj = rawProfile && typeof rawProfile === 'object' && !Array.isArray(rawProfile)
        ? rawProfile
        : undefined;
    const wikiProfile = parseProfileTags(profileObj?.wiki);
    const memoryProfile = parseProfileTags(profileObj?.memory);
    const searchProfile = wikiProfile?.length || memoryProfile?.length
        ? { ...(wikiProfile?.length ? { wiki: wikiProfile } : {}), ...(memoryProfile?.length ? { memory: memoryProfile } : {}) }
        : undefined;
    const skill = {
        skill_id: skillId, commit, tree: tree.object, package_path: packagePath, entry,
        required_links: [entry, ...links.map(link => linkPath(entry, link))],
        consumes, produces, gates: { entry: workflowStrings(gates.entry ?? [], 'entry gates'), exit: workflowStrings(gates.exit ?? [], 'exit gates') },
        ...(rawCategories?.length ? { wiki_categories: rawCategories } : {}),
        ...(searchProfile ? { search_profile: searchProfile } : {}),
    };
    for (const link of links)
        readWorkflowLink(root, skill, entry, link);
    return skill;
}
export function workflowSkillEntryPath(root, skill) {
    const path = skill.package_path + '/' + skill.entry;
    return snapshotRevision.test(skill.commit) ? resolve(root, path) : path;
}
function headingSlug(text) {
    return text
        .trim()
        .toLowerCase()
        .replace(/[`*_~]/g, '')
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .trim()
        .replace(/\s+/g, '-');
}
function hasHeadingFragment(markdown, fragment) {
    const decoded = decodeURIComponent(fragment).trim().toLowerCase();
    const targetSlug = headingSlug(decoded);
    for (const match of markdown.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
        const rawHeading = match[1].trim().toLowerCase();
        if (rawHeading === decoded || headingSlug(rawHeading) === targetSlug)
            return true;
    }
    return false;
}
function resolvePackageMarkdownLink(root, skill, from, destination) {
    const hashIdx = destination.indexOf('#');
    const rawPath = hashIdx >= 0 ? destination.slice(0, hashIdx) : destination;
    const fragment = hashIdx >= 0 ? destination.slice(hashIdx + 1) : undefined;
    const path = linkPath(from, rawPath);
    readWorkflowMarkdown(root, skill, path);
    return { path, ...(fragment ? { fragment } : {}) };
}
function discoverLocalWorkflowCommands(root) {
    const commands = new Set();
    for (const base of localSkillRoots(root, projectSkillRoots)) {
        if (!existsSync(base))
            continue;
        for (const name of readdirSync(base)) {
            if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || !existsSync(join(base, name, 'SKILL.md')))
                continue;
            commands.add(name);
            if (name === 'ew-odyssey')
                for (const variant of odysseyModes)
                    commands.add(`ew-odyssey-${variant}`);
            if (name === 'ew-orchestrate') {
                const steps = join(base, name, 'steps');
                if (existsSync(steps))
                    for (const step of readdirSync(steps)) {
                        if (internal.has(step) && existsSync(join(steps, step, 'SKILL.md')))
                            commands.add(step);
                    }
            }
        }
    }
    return [...commands].sort();
}
export function discoverWorkflowCommands(root, commit) {
    const mode = commit ? 'git' : skillBindingMode(root);
    if (!commit && mode !== 'local') {
        try {
            commit = workflowHead(root);
        }
        catch (error) {
            if (mode === 'git')
                throw error;
        }
    }
    if (!commit || mode === 'local') {
        return discoverLocalWorkflowCommands(root);
    }
    const cache = ensureSkillTree(root, commit);
    const discovered = new Set();
    for (const [file, member] of cache.skillEntries) {
        if (member.type !== 'blob' || !file.endsWith('/SKILL.md'))
            continue;
        const skillRoot = projectSkillRoots.find(candidate => file.startsWith(candidate + '/'));
        if (!skillRoot)
            continue;
        const rel = file.slice(skillRoot.length + 1, -'/SKILL.md'.length);
        if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(rel)) {
            discovered.add(rel);
            if (rel === 'ew-odyssey') {
                for (const variant of odysseyModes)
                    discovered.add(`ew-odyssey-${variant}`);
            }
        }
        else if (/^ew-orchestrate\/steps\/([a-z0-9]+(?:-[a-z0-9]+)*)$/i.test(rel)) {
            const step = rel.split('/').at(-1);
            discovered.add(step);
        }
    }
    if (!discovered.size && mode === 'auto') {
        return discoverLocalWorkflowCommands(root);
    }
    return [...discovered].sort();
}
/** 一次扫描所有工作区技能目录下的未提交/未追踪改动路径。 */
export function scanWorkingTreeSkillDrift(root, scopePaths = projectSkillRoots) {
    try {
        const raw = execFileSync('git', ['status', '--porcelain=v1', '-z', '-uall', '--', ...scopePaths], {
            cwd: root, windowsHide: true, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
        }).toString('utf8');
        const paths = [];
        const tokens = raw.split('\0').filter(Boolean);
        for (let i = 0; i < tokens.length; i++) {
            const record = tokens[i];
            if (record.length < 4)
                continue;
            const code = record.slice(0, 2);
            const path = record.slice(3).replaceAll('\\', '/');
            if (path)
                paths.push(path);
            if (code[0] === 'R' || code[0] === 'C')
                i++;
        }
        return [...new Set(paths)].sort();
    }
    catch {
        return [];
    }
}
export function validateWorkflowSkill(root, command, commit = undefined, options = {}) {
    let skill;
    try {
        skill = bindWorkflowSkill(root, command, commit);
    }
    catch (error) {
        const normalized = workflowName(command);
        if (error instanceof InputError && /Workflow package is unavailable/.test(error.message)) {
            const diskCandidates = [
                join(root, 'skills', normalized, 'SKILL.md'),
                join(root, 'skills', 'ew-orchestrate', 'steps', normalized, 'SKILL.md'),
                join(root, '.evolve', 'skills', normalized, 'SKILL.md'),
                join(root, '.evolve', 'skills', 'ew-orchestrate', 'steps', normalized, 'SKILL.md'),
            ];
            if (diskCandidates.some(path => existsSync(path))) {
                throw new InputError(`${error.message} (uncommitted changes exist on disk; commit before running skill validate)`);
            }
        }
        throw error;
    }
    commit = skill.commit;
    const isSnapshot = snapshotRevision.test(commit);
    const entryDoc = readMarkdownEntry(root, skill, skill.entry);
    const entryText = entryDoc.markdown;
    const header = workflowHeader(entryText);
    const description = requireText(header.description, 'Skill description');
    if (header['session-mode'] !== undefined && header['session-mode'] !== 'none' && header['session-mode'] !== 'run') {
        throw new InputError(`Invalid session-mode in ${skill.skill_id}: ${String(header['session-mode'])}`);
    }
    const mode = odyssey.get(workflowName(command));
    const prepPath = mode ? `references/prepare/odyssey-${mode}.md` : undefined;
    const modeHeader = prepPath ? workflowHeader(readMarkdownEntry(root, skill, prepPath).markdown) : undefined;
    if (header['session-mode'] === 'run' && !(modeHeader?.contract ?? header.contract)) {
        throw new InputError(`Stateful Skill (session-mode: run) requires a contract: ${skill.skill_id}`);
    }
    if (header.version !== undefined) {
        const ver = String(header.version).trim();
        if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(ver)) {
            throw new InputError(`Invalid semver version in ${skill.skill_id}: ${ver}`);
        }
    }
    // 校验 required_links 与入口正文中全部包内相对 Markdown 链接及 #heading 锚点，并递归校验 references/ 链接。
    const visitedMd = new Set([skill.entry]);
    const pendingMd = [];
    const checkMarkdownLinks = (sourcePath, destinations, queueChildren) => {
        for (const dest of destinations) {
            if (!dest || dest.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(dest))
                continue;
            if (!dest.split('#', 1)[0].toLowerCase().endsWith('.md'))
                continue;
            const { path, fragment } = resolvePackageMarkdownLink(root, skill, sourcePath, dest);
            if (fragment) {
                const target = readMarkdownEntry(root, skill, path);
                if (!hasHeadingFragment(target.markdown, fragment)) {
                    throw new InputError(`Missing Markdown heading #${fragment} in ${path}`);
                }
            }
            if (queueChildren && !visitedMd.has(path)) {
                visitedMd.add(path);
                pendingMd.push(path);
            }
        }
    };
    const rawLinks = Array.isArray(modeHeader?.required_links ?? header.required_links)
        ? (modeHeader?.required_links ?? header.required_links)
        : [];
    checkMarkdownLinks(skill.entry, rawLinks.filter((item) => typeof item === 'string'), true);
    checkMarkdownLinks(skill.entry, entryDoc.links, true);
    while (pendingMd.length > 0) {
        const nextPath = pendingMd.shift();
        const doc = readMarkdownEntry(root, skill, nextPath);
        checkMarkdownLinks(nextPath, doc.links, true);
    }
    // 校验宿主调用对等性（disable-model-invocation 与 agents/openai.yaml）。
    const openaiTree = isSnapshot
        ? (existsSync(join(root, skill.package_path, 'agents/openai.yaml')) ? { type: 'blob' } : undefined)
        : findTreeMember(root, commit, `${skill.package_path}/agents/openai.yaml`);
    if (openaiTree?.type === 'blob') {
        const openaiDoc = parseDocument(workflowBlob(root, commit, `${skill.package_path}/agents/openai.yaml`).toString('utf8'), {
            strict: true, uniqueKeys: true,
        });
        if (openaiDoc.errors.length) {
            throw new InputError(`Invalid agents/openai.yaml in ${skill.skill_id}: ${openaiDoc.errors[0].message.split('\n')[0]}`);
        }
        const openaiJs = openaiDoc.toJS();
        const disabledInSkill = header['disable-model-invocation'] === true;
        const disabledInOpenAi = openaiJs?.policy?.allow_implicit_invocation === false;
        if (disabledInSkill !== disabledInOpenAi) {
            throw new InputError(`Invocation parity mismatch in ${skill.skill_id}: disable-model-invocation (${disabledInSkill}) vs agents/openai.yaml allow_implicit_invocation=false (${disabledInOpenAi})`);
        }
    }
    // 校验 <!-- evolve:learning:... --> 块配对与数量统计。
    const starts = [...entryText.matchAll(/<!-- evolve:learning:([a-f0-9]{20}) -->/g)].length;
    const ends = [...entryText.matchAll(/<!-- \/evolve:learning -->/g)].length;
    if (starts !== ends) {
        throw new InputError(`Unbalanced learning markers in ${skill.skill_id}: ${starts} start vs ${ends} end`);
    }
    // 检测工作区未提交漂移（HEAD 与本地工作树差异）；默认告警并透出，--working-tree 时快速失败。
    const packagePrefix = skill.package_path + '/';
    const dirtySource = isSnapshot ? [] : (options.dirtyFiles ?? scanWorkingTreeSkillDrift(root, [skill.package_path]));
    const dirtyFiles = dirtySource.filter(path => path === skill.package_path || path.startsWith(packagePrefix));
    if (dirtyFiles.length > 0 && options.workingTree) {
        throw new InputError(`Uncommitted working-tree drift under ${skill.package_path} (validating committed HEAD): ${dirtyFiles.join(', ')}`);
    }
    // 若开启 --working-tree，也直接对工作区入口 YAML 做基础健康校验以捕获未提交语法损坏。
    if (options.workingTree) {
        const diskEntryPath = join(root, skill.package_path, skill.entry);
        if (lstatSync(diskEntryPath, { throwIfNoEntry: false })?.isFile()) {
            workflowHeader(readFileSync(diskEntryPath, 'utf8'));
        }
    }
    return {
        ...skill,
        description,
        session_mode: header['session-mode'] ?? 'unspecified',
        disable_model_invocation: header['disable-model-invocation'] === true,
        ...(header.version !== undefined ? { version: String(header.version) } : {}),
        working_tree_dirty: dirtyFiles.length > 0,
        ...(dirtyFiles.length > 0 ? {
            dirty_files: dirtyFiles,
            warnings: [`Working tree has uncommitted changes in ${skill.package_path} (${dirtyFiles.length} path(s)); validation checked committed HEAD`],
        } : {}),
        validated: true,
    };
}
