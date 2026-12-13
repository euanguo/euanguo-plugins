import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { InputError, RM_RETRY_OPTIONS, sha256Hex, stripBom } from '../common.js';
import { isSha256Hex, stageAndSyncDirectory, updateSkillRecord, validateInstallDirectory } from './fs-sync.js';
import { isRegularDirectory } from './link-git.js';
import { isManagedLinkContainer, isManagedLinkEntry } from './links.js';
import { agentsSource, bundlePackageVersion, shippedAgents, } from './targets.js';
export function agentFileExtension(host) {
    return host === 'codex' ? '.toml' : '.md';
}
export function escapeTomlString(value) {
    return value
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n');
}
export function escapeTomlMultilineString(value) {
    // TOML 基本多行字符串按反斜杠转义：必须先转义反斜杠，再转义连续双引号及裸 CR。
    return value
        .replace(/\r\n/g, '\n')
        .trim()
        .replace(/\\/g, '\\\\')
        .replace(/\r/g, '\\r')
        .replace(/"""/g, '\\"""');
}
export function parseAgentMarkdown(raw, sourceLabel = 'agent markdown') {
    const text = stripBom(raw);
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    let frontmatter = {};
    let body = text;
    if (match) {
        body = text.slice(match[0].length);
        let parsed;
        try {
            parsed = parseYaml(match[1]);
        }
        catch (error) {
            throw new InputError(`Invalid YAML frontmatter in ${sourceLabel}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`, { cause: error });
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new InputError(`Expected mapping YAML frontmatter in ${sourceLabel}`);
        }
        frontmatter = parsed;
    }
    const rawTools = frontmatter['allowed-tools'] ?? frontmatter.tools;
    const tools = Array.isArray(rawTools)
        ? rawTools.map(item => String(item).trim()).filter(Boolean)
        : typeof rawTools === 'string'
            ? rawTools.split(',').map(item => item.trim()).filter(Boolean)
            : [];
    return { frontmatter, tools, body };
}
export function renderAgentForHost(name, host) {
    const sourcePath = join(agentsSource, `${name}.md`);
    const raw = readFileSync(sourcePath, 'utf8');
    const { frontmatter, tools, body } = parseAgentMarkdown(raw, sourcePath);
    const rawVersion = frontmatter.version;
    const version = typeof rawVersion === 'string' && rawVersion.trim()
        ? rawVersion.trim()
        : typeof rawVersion === 'number'
            ? String(rawVersion)
            : bundlePackageVersion();
    if (host === 'codex') {
        const codexName = (typeof frontmatter.name === 'string' && frontmatter.name.trim() ? frontmatter.name.trim() : name)
            .replace(/[-\s]+/g, '_')
            .toLowerCase();
        const description = typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '';
        const hasWriteTool = tools.some(tool => /^(?:write|edit|notebookedit|write_file|edit_file)$/i.test(tool));
        const sandboxMode = hasWriteTool ? 'workspace-write' : 'read-only';
        const normalizedBody = escapeTomlMultilineString(body);
        const content = [
            `name = "${escapeTomlString(codexName)}"`,
            `description = "${escapeTomlString(description)}"`,
            `sandbox_mode = "${sandboxMode}"`,
            '',
            'developer_instructions = """',
            normalizedBody,
            '"""',
            '',
        ].join('\n');
        return { fileName: `${name}.toml`, content, version, sha256: sha256Hex(content) };
    }
    return { fileName: `${name}.md`, content: raw, version, sha256: sha256Hex(raw) };
}
export function installAgentsToTarget(target, installBase, existingAgents, now, options, scope = 'project', projectRoot) {
    const agents = shippedAgents();
    const agentsDir = target.agentsDir;
    const agentRecords = { ...existingAgents };
    const installed = [];
    const upgraded = [];
    const kept = [];
    const preserved = [];
    const pruned = [];
    const warnings = [];
    if (!agents.length) {
        return { agents, agents_dir: agentsDir, installed, upgraded, kept, preserved, pruned, warnings, records: agentRecords };
    }
    if (scope === 'project' && projectRoot && isManagedLinkContainer(agentsDir, projectRoot, 'agents')) {
        return { agents, agents_dir: agentsDir, installed, upgraded, kept: [...agents], preserved, pruned, warnings, records: agentRecords };
    }
    if (resolve(agentsDir) === resolve(agentsSource)) {
        for (const name of agents) {
            const rendered = renderAgentForHost(name, target.host);
            kept.push(name);
            updateSkillRecord(agentRecords, name, rendered.version, rendered.sha256, now);
        }
        return { agents, agents_dir: agentsDir, installed, upgraded, kept, preserved, pruned, warnings, records: agentRecords };
    }
    validateInstallDirectory(installBase, agentsDir, 'Agents');
    mkdirSync(agentsDir, { recursive: true });
    for (const name of agents) {
        const rendered = renderAgentForHost(name, target.host);
        const dest = join(agentsDir, rendered.fileName);
        if (scope === 'project' && projectRoot && isManagedLinkEntry(dest, projectRoot, 'agents')) {
            kept.push(name);
            continue;
        }
        const destInfo = lstatSync(dest, { throwIfNoEntry: false });
        if (destInfo?.isSymbolicLink())
            throw new InputError('Use a regular agent file: ' + dest);
        if (destInfo && !destInfo.isFile())
            throw new InputError('Existing agent path is not a regular file: ' + dest);
        const exists = Boolean(destInfo);
        const currentDiskHash = destInfo?.isFile() ? sha256Hex(readFileSync(dest)) : undefined;
        const isSameContent = Boolean(currentDiskHash && currentDiskHash === rendered.sha256);
        const tracked = agentRecords[name];
        const isThreeWayDiverged = Boolean(exists
            && !isSameContent
            && tracked
            && isSha256Hex(tracked.sha256)
            && tracked.sha256 !== rendered.sha256
            && currentDiskHash !== tracked.sha256);
        const shouldReplace = exists && (options.force || (options.upgrade && !isSameContent && !isThreeWayDiverged));
        if (!exists || shouldReplace) {
            stageAndSyncDirectory({
                parentDir: agentsDir,
                stagePrefix: '.evolve-agent-install-',
                itemName: rendered.fileName,
                dest,
                exists,
                prepareStaged: staged => writeFileSync(staged, rendered.content, 'utf8'),
            });
            if (exists)
                upgraded.push(name);
            else
                installed.push(name);
            updateSkillRecord(agentRecords, name, rendered.version, rendered.sha256, now);
        }
        else {
            kept.push(name);
            if (exists && !options.force && options.upgrade && isThreeWayDiverged) {
                preserved.push(name);
                warnings.push(`Preserved locally modified Agent '${name}' (3-way divergence from baseline); pass --force to overwrite with bundle.`);
            }
            else if (!agentRecords[name]) {
                updateSkillRecord(agentRecords, name, rendered.version, currentDiskHash, now);
            }
        }
    }
    if (options.prune) {
        const shippedAgentSet = new Set(agents);
        const ext = agentFileExtension(target.host);
        for (const name of Object.keys(agentRecords).filter(item => !shippedAgentSet.has(item)).sort()) {
            if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.endsWith('.')) {
                throw new InputError('Invalid Agent name in install manifest: ' + name);
            }
            const dest = resolve(agentsDir, `${name}${ext}`);
            if (scope === 'project' && projectRoot && isManagedLinkEntry(dest, projectRoot, 'agents'))
                continue;
            const info = lstatSync(dest, { throwIfNoEntry: false });
            if (info && !info.isSymbolicLink() && info.isFile()) {
                rmSync(dest, { force: true, ...RM_RETRY_OPTIONS });
                pruned.push(name);
            }
            delete agentRecords[name];
        }
    }
    return { agents, agents_dir: agentsDir, installed, upgraded, kept, preserved, pruned, warnings, records: agentRecords };
}
export function targetAgentStatuses(target, record, scope = 'project', root) {
    const shipped = shippedAgents();
    const shippedSet = new Set(shipped);
    const trackedAgents = record?.agents ?? {};
    const ext = agentFileExtension(target.host);
    const names = [...new Set([...shipped, ...Object.keys(trackedAgents)])].sort();
    return names.flatMap((name) => {
        const dest = join(target.agentsDir, `${name}${ext}`);
        const info = lstatSync(dest, { throwIfNoEntry: false });
        const isManagedHardlink = scope === 'project' && Boolean(root) && isManagedLinkEntry(dest, root, 'agents');
        const onDisk = Boolean(info && !info.isSymbolicLink() && info.isFile() && !isManagedHardlink);
        const tracked = trackedAgents[name];
        if (!shippedSet.has(name)) {
            if (!onDisk && !tracked)
                return [];
            return [{ name, status: 'retired', on_disk: onDisk, tracked_in_manifest: Boolean(tracked) }];
        }
        const rendered = renderAgentForHost(name, target.host);
        if (!onDisk) {
            return [{
                    name,
                    status: 'not_installed',
                    on_disk: false,
                    tracked_in_manifest: Boolean(tracked),
                    bundle_version: rendered.version,
                    bundle_sha256: rendered.sha256,
                }];
        }
        const diskHash = sha256Hex(readFileSync(dest));
        const isThreeWayDiverged = Boolean(diskHash !== rendered.sha256
            && tracked
            && isSha256Hex(tracked.sha256)
            && tracked.sha256 !== rendered.sha256
            && diskHash !== tracked.sha256);
        const status = diskHash === rendered.sha256
            ? 'up_to_date'
            : isThreeWayDiverged
                ? 'locally_modified'
                : 'outdated';
        return [{
                name,
                status,
                on_disk: true,
                tracked_in_manifest: Boolean(tracked),
                ...(status === 'locally_modified'
                    ? { local_evolution_reason: 'Modified locally relative to installed bundle baseline (3-way divergence)' }
                    : {}),
                installed_version: tracked?.version ?? rendered.version,
                bundle_version: rendered.version,
                installed_sha256: diskHash,
                bundle_sha256: rendered.sha256,
            }];
    });
}
export function hasEvolveAgentFiles(agentsDir, host, root) {
    if (!isRegularDirectory(agentsDir))
        return false;
    if (root && isManagedLinkContainer(agentsDir, root, 'agents'))
        return false;
    const ext = agentFileExtension(host);
    for (const name of shippedAgents()) {
        const dest = join(agentsDir, `${name}${ext}`);
        const info = lstatSync(dest, { throwIfNoEntry: false });
        if (!info || info.isSymbolicLink() || !info.isFile())
            continue;
        if (root && isManagedLinkEntry(dest, root, 'agents'))
            continue;
        return true;
    }
    return false;
}
export function summarizeAgentResults(targets) {
    return {
        names: targets[0]?.agents.names ?? [],
        installed: [...new Set(targets.flatMap(item => item.agents.installed))],
        upgraded: [...new Set(targets.flatMap(item => item.agents.upgraded))],
        kept: [...new Set(targets.flatMap(item => item.agents.kept))],
        preserved: [...new Set(targets.flatMap(item => item.agents.preserved ?? []))],
        pruned: [...new Set(targets.flatMap(item => item.agents.pruned))],
    };
}
