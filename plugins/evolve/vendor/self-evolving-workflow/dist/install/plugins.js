import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { InputError, stripBom, writeJsonAtomic } from '../common.js';
import { renderAgentForHost } from './agents.js';
import { compareSemver, copyDirectoryAtomicContent, directorySha256, explicitSkillVersion, hasLocalLearnings, isSha256Hex, readManifest, readManifestWithError, stageAndSyncDirectory, validateInstallDirectory, writeManifest, } from './fs-sync.js';
import { activeInstructionLabels, buildPluginRulesMarkdown, provisionInstructions } from './instructions.js';
import { isRegularDirectory } from './link-git.js';
import { FALLBACK_LOGO_SVG, PLUGIN_AUTHOR, PLUGIN_DESCRIPTION, PLUGIN_DISPLAY_NAME, PLUGIN_LONG_DESCRIPTION, PLUGIN_NAME, PLUGIN_REPOSITORY, PLUGIN_SHORT_DESCRIPTION, PLUGIN_SUGGESTED_PROMPTS, assetsSource, bundlePackageVersion, claudeConfigRoot, codexConfigRoot, installHosts, manifestPath, parseInstallHosts, resolveHostUserBase, selectSkills, shippedAgents, shippedSkills, source, workflowTitle, } from './targets.js';
export function buildClaudePluginManifest(selectedSkills, version) {
    return {
        name: PLUGIN_NAME,
        version,
        description: PLUGIN_DESCRIPTION,
        author: { name: PLUGIN_AUTHOR },
        repository: PLUGIN_REPOSITORY,
        license: 'MIT',
        keywords: ['workflow', 'orchestration', 'knowledge-graph', 'memory', 'wiki', 'skills'],
        skills: selectedSkills.map(name => `./skills/${name}`),
        mcpServers: './.mcp.json',
    };
}
export function buildClaudeMarketplaceManifest(sourcePath, version) {
    return {
        $schema: 'https://anthropic.com/claude-code/marketplace.schema.json',
        name: PLUGIN_NAME,
        description: 'Self-Evolving Workflow marketplace for Session/Run orchestration, local code graph, Markdown wiki, episodic memory, and skill evolution.',
        owner: { name: PLUGIN_AUTHOR },
        plugins: [
            {
                name: PLUGIN_NAME,
                source: sourcePath,
                description: PLUGIN_DESCRIPTION,
                version,
                category: 'productivity',
            },
        ],
    };
}
function buildCodexInterface() {
    return {
        displayName: PLUGIN_DISPLAY_NAME,
        shortDescription: PLUGIN_SHORT_DESCRIPTION,
        longDescription: PLUGIN_LONG_DESCRIPTION,
        developerName: PLUGIN_AUTHOR,
        category: 'Developer Tools',
        capabilities: ['Interactive', 'Read', 'Write'],
        defaultPrompt: PLUGIN_SUGGESTED_PROMPTS,
        logo: './assets/logo.svg',
    };
}
export function buildCodexCompatManifest(version) {
    return {
        name: PLUGIN_NAME,
        version,
        description: PLUGIN_DESCRIPTION,
        author: { name: PLUGIN_AUTHOR },
        repository: PLUGIN_REPOSITORY,
        license: 'MIT',
        keywords: ['workflow', 'orchestration', 'knowledge-graph', 'memory', 'wiki', 'skills'],
        skills: './skills/',
        mcpServers: './.mcp.json',
        interface: buildCodexInterface(),
    };
}
export function buildPortablePluginManifest(version) {
    return {
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: PLUGIN_NAME,
        version,
        description: PLUGIN_DESCRIPTION,
        author: { name: PLUGIN_AUTHOR },
        repository: PLUGIN_REPOSITORY,
        license: 'MIT',
        keywords: ['workflow', 'orchestration', 'knowledge-graph', 'memory', 'wiki', 'skills'],
        extensions: {
            'com.openai': {
                interface: buildCodexInterface(),
            },
        },
    };
}
export function buildAgyPluginManifest(version) {
    return {
        name: PLUGIN_NAME,
        displayName: PLUGIN_DISPLAY_NAME,
        description: PLUGIN_DESCRIPTION,
        version,
        author: PLUGIN_AUTHOR,
        repository: PLUGIN_REPOSITORY,
        logo: 'assets/logo.svg',
        suggestedPrompts: PLUGIN_SUGGESTED_PROMPTS,
    };
}
export function buildCodexMarketplaceEntry(pluginRelPath) {
    return {
        name: PLUGIN_NAME,
        source: { source: 'local', path: pluginRelPath },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Developer Tools',
    };
}
function upsertCodexMarketplace(marketplacePath, pluginRelPath) {
    let existing = {};
    if (existsSync(marketplacePath)) {
        try {
            const parsed = JSON.parse(stripBom(readFileSync(marketplacePath, 'utf8')));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                existing = parsed;
            }
        }
        catch {
            throw new InputError(`Invalid JSON in ${marketplacePath}`);
        }
    }
    const prevPlugins = Array.isArray(existing.plugins) ? existing.plugins : [];
    const filtered = prevPlugins.filter(item => !(item && typeof item === 'object' && item.name === PLUGIN_NAME));
    const next = {
        name: typeof existing.name === 'string' && existing.name.trim() ? existing.name : PLUGIN_NAME,
        interface: existing.interface && typeof existing.interface === 'object' && !Array.isArray(existing.interface)
            ? existing.interface
            : { displayName: PLUGIN_DISPLAY_NAME },
        ...existing,
        plugins: [...filtered, buildCodexMarketplaceEntry(pluginRelPath)],
    };
    writeJsonAtomic(marketplacePath, next);
}
function buildPluginMcpConfig(entryArg, serverName = 'evolve-studio') {
    return {
        mcpServers: {
            [serverName]: {
                command: 'node',
                args: [entryArg],
            },
        },
    };
}
function readPluginMcpScript() {
    const scriptPath = resolve(assetsSource, '..', 'bin', 'evolve-mcp.mjs');
    return existsSync(scriptPath) ? readFileSync(scriptPath) : undefined;
}
function collectPluginGeneratedFiles(kind, selectedSkills, version) {
    const serializeJson = (value) => JSON.stringify(value, null, 2) + '\n';
    const files = [];
    const mcpScript = readPluginMcpScript();
    if (mcpScript) {
        files.push(['bin/evolve-mcp.mjs', mcpScript]);
    }
    if (kind === 'claude') {
        files.push(['.claude-plugin/plugin.json', serializeJson(buildClaudePluginManifest(selectedSkills, version))]);
        files.push(['.mcp.json', serializeJson(buildPluginMcpConfig('${CLAUDE_PLUGIN_ROOT}/bin/evolve-mcp.mjs'))]);
        return files;
    }
    if (kind === 'codex') {
        files.push(['plugin.json', serializeJson(buildPortablePluginManifest(version))]);
        files.push(['.codex-plugin/plugin.json', serializeJson(buildCodexCompatManifest(version))]);
        files.push(['.mcp.json', serializeJson(buildPluginMcpConfig('./bin/evolve-mcp.mjs'))]);
        return files;
    }
    if (kind === 'agy') {
        files.push(['plugin.json', serializeJson(buildAgyPluginManifest(version))]);
        files.push(['mcp_config.json', serializeJson(buildPluginMcpConfig('${PLUGIN_ROOT}/bin/evolve-mcp.mjs', 'ui'))]);
        files.push(['rules/AGENTS.md', buildPluginRulesMarkdown()]);
        return files;
    }
    files.push(['.claude-plugin/plugin.json', serializeJson(buildClaudePluginManifest(selectedSkills, version))]);
    files.push(['.claude-plugin/marketplace.json', serializeJson(buildClaudeMarketplaceManifest('./', version))]);
    files.push(['.codex-plugin/plugin.json', serializeJson(buildCodexCompatManifest(version))]);
    files.push(['.agents/plugins/marketplace.json', serializeJson({
            name: PLUGIN_NAME,
            interface: { displayName: PLUGIN_DISPLAY_NAME },
            plugins: [buildCodexMarketplaceEntry('./')],
        })]);
    files.push(['.antigravity-plugin/plugin.json', serializeJson(buildAgyPluginManifest(version))]);
    files.push(['.mcp.json', serializeJson(buildPluginMcpConfig('./bin/evolve-mcp.mjs', 'evolve-studio'))]);
    files.push(['mcp_config.json', serializeJson(buildPluginMcpConfig('${PLUGIN_ROOT}/bin/evolve-mcp.mjs', 'ui'))]);
    files.push(['rules/AGENTS.md', buildPluginRulesMarkdown()]);
    return files;
}
export function stagePluginContents(stageDir, kind, selectedSkills, agents) {
    const version = bundlePackageVersion();
    mkdirSync(join(stageDir, 'skills'), { recursive: true });
    for (const name of selectedSkills) {
        copyDirectoryAtomicContent(join(source, name), join(stageDir, 'skills', name));
    }
    mkdirSync(join(stageDir, 'agents'), { recursive: true });
    const agentHost = kind === 'codex' ? 'codex' : 'claude';
    for (const name of agents) {
        const rendered = renderAgentForHost(name, agentHost);
        writeFileSync(join(stageDir, 'agents', rendered.fileName), rendered.content, 'utf8');
    }
    mkdirSync(join(stageDir, 'assets'), { recursive: true });
    const logoSrc = join(assetsSource, 'logo.svg');
    const logoDest = join(stageDir, 'assets', 'logo.svg');
    writeFileSync(logoDest, existsSync(logoSrc) ? readFileSync(logoSrc) : FALLBACK_LOGO_SVG);
    for (const [relPath, content] of collectPluginGeneratedFiles(kind, selectedSkills, version)) {
        const dest = join(stageDir, ...relPath.split('/'));
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, content);
    }
}
export function hasPluginManifest(dir) {
    return [
        join(dir, 'plugin.json'),
        join(dir, '.claude-plugin', 'plugin.json'),
        join(dir, '.codex-plugin', 'plugin.json'),
        join(dir, '.antigravity-plugin', 'plugin.json'),
    ].some(path => existsSync(path));
}
export function pluginBundleSha256(kind, selectedSkills, agents) {
    const rootTree = new Map();
    const ensureDir = (segments) => {
        let cur = rootTree;
        for (const seg of segments) {
            let child = cur.get(seg);
            if (!(child instanceof Map)) {
                child = new Map();
                cur.set(seg, child);
            }
            cur = child;
        }
        return cur;
    };
    const putFile = (relPath, bytes) => {
        const parts = relPath.split('/').filter(Boolean);
        const dir = ensureDir(parts.slice(0, -1));
        dir.set(parts.at(-1), typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes);
    };
    const addDiskTree = (diskDir, relParts) => {
        const target = ensureDir(relParts);
        for (const entry of readdirSync(diskDir, { withFileTypes: true })) {
            if (entry.isSymbolicLink())
                continue;
            const full = join(diskDir, entry.name);
            if (entry.isDirectory())
                addDiskTree(full, [...relParts, entry.name]);
            else if (entry.isFile())
                target.set(entry.name, readFileSync(full));
        }
    };
    const version = bundlePackageVersion();
    ensureDir(['skills']);
    for (const name of selectedSkills)
        addDiskTree(join(source, name), ['skills', name]);
    ensureDir(['agents']);
    const agentHost = kind === 'codex' ? 'codex' : 'claude';
    for (const name of agents) {
        const rendered = renderAgentForHost(name, agentHost);
        putFile(`agents/${rendered.fileName}`, rendered.content);
    }
    const logoSrc = join(assetsSource, 'logo.svg');
    putFile('assets/logo.svg', existsSync(logoSrc) ? readFileSync(logoSrc) : FALLBACK_LOGO_SVG);
    for (const [relPath, content] of collectPluginGeneratedFiles(kind, selectedSkills, version)) {
        putFile(relPath, content);
    }
    const hash = createHash('sha256');
    const walkVirtual = (node, prefix) => {
        for (const key of [...node.keys()].sort((a, b) => a.localeCompare(b))) {
            const item = node.get(key);
            const rel = prefix ? `${prefix}/${key}` : key;
            if (item instanceof Map) {
                hash.update(`dir:${rel}\n`);
                walkVirtual(item, rel);
            }
            else {
                hash.update(`file:${rel}\n`);
                hash.update(item);
            }
        }
    };
    walkVirtual(rootTree, '');
    return hash.digest('hex');
}
function existingPluginShippedSkills(pluginDir, prevRecord, shipped) {
    const shippedSet = new Set(shipped);
    const found = new Set((prevRecord?.skills ?? []).filter(name => shippedSet.has(name)));
    const skillsSubdir = join(pluginDir, 'skills');
    if (isRegularDirectory(skillsSubdir)) {
        for (const entry of readdirSync(skillsSubdir, { withFileTypes: true })) {
            if (!entry.isSymbolicLink() && entry.isDirectory() && shippedSet.has(entry.name) && existsSync(join(skillsSubdir, entry.name, 'SKILL.md'))) {
                found.add(entry.name);
            }
        }
    }
    return [...found];
}
function detectPluginLocalEvolution(pluginDir, bundleHash, diskHash, selectedSkills, prevRecord) {
    if (!diskHash || diskHash === bundleHash)
        return undefined;
    const skillsSubdir = join(pluginDir, 'skills');
    if (isRegularDirectory(skillsSubdir)) {
        for (const name of selectedSkills) {
            const diskSkillDir = join(skillsSubdir, name);
            if (!isRegularDirectory(diskSkillDir))
                continue;
            const sourceSkillDir = join(source, name);
            if (hasLocalLearnings(diskSkillDir) && !hasLocalLearnings(sourceSkillDir)) {
                return `Skill '${name}' inside plugin contains local Evolve learnings`;
            }
            const diskVer = explicitSkillVersion(diskSkillDir);
            const bundleVer = explicitSkillVersion(sourceSkillDir);
            if (diskVer && bundleVer && compareSemver(diskVer, bundleVer) > 0) {
                return `Skill '${name}' inside plugin exceeds bundled version`;
            }
        }
    }
    if (prevRecord
        && isSha256Hex(prevRecord.sha256)
        && prevRecord.sha256 !== bundleHash
        && diskHash !== prevRecord.sha256) {
        return 'Modified locally relative to installed plugin baseline (3-way divergence)';
    }
    return undefined;
}
function installPluginBundleDir(pluginDir, installBase, kind, selectedSkills, options = {}) {
    const agents = shippedAgents();
    const parent = dirname(pluginDir);
    validateInstallDirectory(installBase, parent, 'Plugins');
    mkdirSync(parent, { recursive: true });
    const destInfo = lstatSync(pluginDir, { throwIfNoEntry: false });
    if (destInfo?.isSymbolicLink())
        throw new InputError('Use a regular plugin directory: ' + pluginDir);
    if (destInfo && !destInfo.isDirectory())
        throw new InputError('Existing plugin path is not a directory: ' + pluginDir);
    // 禁止即使带上 --force 也直接覆盖并删空非 Evolve 插件的非空目录。
    if (destInfo && options.checkExistingDir && !hasPluginManifest(pluginDir) && readdirSync(pluginDir).length > 0) {
        throw new InputError('Existing non-empty directory is not an Evolve plugin: ' + pluginDir);
    }
    const bundleHash = pluginBundleSha256(kind, selectedSkills, agents);
    const exists = Boolean(destInfo);
    const diskHash = exists ? directorySha256(pluginDir) : undefined;
    const localEvolutionReason = exists && !options.force && options.upgrade
        ? detectPluginLocalEvolution(pluginDir, bundleHash, diskHash, selectedSkills, options.existingRecord)
        : undefined;
    const shouldReplace = exists && (options.force || (options.upgrade && diskHash !== bundleHash && !localEvolutionReason));
    let actionStatus = 'kept';
    if (!exists || shouldReplace) {
        stageAndSyncDirectory({
            parentDir: parent,
            stagePrefix: '.evolve-plugin-install-',
            itemName: PLUGIN_NAME,
            dest: pluginDir,
            exists,
            prepareStaged: staged => {
                mkdirSync(staged, { recursive: true });
                stagePluginContents(staged, kind, selectedSkills, agents);
            },
        });
        actionStatus = exists ? 'upgraded' : 'installed';
    }
    return {
        action_status: actionStatus,
        ...(localEvolutionReason ? { preserved: true, warning: `Preserved locally evolved plugin '${PLUGIN_NAME}' at ${pluginDir} (${localEvolutionReason}); pass --force to overwrite with bundle.` } : {}),
        version: bundlePackageVersion(),
        sha256: bundleHash,
        disk_sha256: actionStatus === 'kept' ? (diskHash ?? bundleHash) : bundleHash,
        skills: selectedSkills,
        agents,
    };
}
export function resolvePluginTarget(root, scope, host) {
    if (host === 'agy') {
        const pluginDir = scope === 'project'
            ? join(root, '.agents', 'plugins', PLUGIN_NAME)
            : join(homedir(), '.gemini', 'config', 'plugins', PLUGIN_NAME);
        return {
            host,
            pluginDir,
            installBase: scope === 'project' ? root : homedir(),
            nextCommands: [`agy plugin validate ${JSON.stringify(pluginDir)} --strict`],
        };
    }
    if (host === 'claude') {
        const claudeDir = claudeConfigRoot();
        const marketplaceDir = scope === 'project'
            ? join(root, '.claude', 'plugins')
            : join(claudeDir, 'plugins', 'local');
        const pluginDir = join(marketplaceDir, PLUGIN_NAME);
        return {
            host,
            pluginDir,
            installBase: scope === 'project' ? root : resolveHostUserBase('claude'),
            marketplaceDir,
            marketplacePath: join(marketplaceDir, '.claude-plugin', 'marketplace.json'),
            marketplaceRelPath: `./${PLUGIN_NAME}`,
            instructions: scope === 'project' ? join(root, 'CLAUDE.md') : join(claudeDir, 'CLAUDE.md'),
            skillsLabel: scope === 'project' ? `.claude/plugins/${PLUGIN_NAME}/skills/` : 'skills/',
            nextCommands: [
                `claude plugin marketplace add ${JSON.stringify(marketplaceDir)}`,
                `claude plugin install ${PLUGIN_NAME}@${PLUGIN_NAME} --scope ${scope}`,
            ],
        };
    }
    const codexDir = codexConfigRoot();
    if (scope === 'project') {
        const pluginDir = join(root, '.codex', 'plugins', PLUGIN_NAME);
        return {
            host: 'codex',
            pluginDir,
            installBase: root,
            marketplaceDir: root,
            marketplacePath: join(root, '.agents', 'plugins', 'marketplace.json'),
            marketplaceRelPath: `./.codex/plugins/${PLUGIN_NAME}`,
            instructions: join(root, 'AGENTS.md'),
            skillsLabel: `.codex/plugins/${PLUGIN_NAME}/skills/`,
            nextCommands: [
                `codex plugin marketplace add ${JSON.stringify(root)}`,
                `codex plugin add ${PLUGIN_NAME}@${PLUGIN_NAME}`,
            ],
        };
    }
    const userBase = homedir();
    const pluginDir = join(userBase, '.agents', 'plugins', PLUGIN_NAME);
    return {
        host: 'codex',
        pluginDir,
        installBase: userBase,
        marketplaceDir: userBase,
        marketplacePath: join(userBase, '.agents', 'plugins', 'marketplace.json'),
        marketplaceRelPath: `./.agents/plugins/${PLUGIN_NAME}`,
        instructions: join(codexDir, 'AGENTS.md'),
        skillsLabel: 'skills/',
        nextCommands: [
            `codex plugin add ${PLUGIN_NAME}@${PLUGIN_NAME}`,
        ],
    };
}
export function exportPlugins(root, outDir, options = {}) {
    const resolvedRoot = resolve(root);
    const selectedSkills = selectSkills(shippedSkills(), options.skill ?? []);
    const destination = resolve(resolvedRoot, outDir);
    const exportBase = dirname(destination);
    if (!options.host) {
        const result = installPluginBundleDir(destination, exportBase, 'universal', selectedSkills, {
            upgrade: options.upgrade ?? true,
            force: options.force,
            checkExistingDir: true,
        });
        return { status: 'exported', mode: 'plugin', kind: 'universal', plugin_dir: destination, ...result };
    }
    const selectedHosts = parseInstallHosts(options.host);
    if (selectedHosts.length === 1) {
        const host = selectedHosts[0];
        const result = installPluginBundleDir(destination, exportBase, host, selectedSkills, {
            upgrade: options.upgrade ?? true,
            force: options.force,
            checkExistingDir: true,
        });
        return { status: 'exported', mode: 'plugin', host, plugin_dir: destination, ...result };
    }
    const targets = selectedHosts.map(host => {
        const dir = join(destination, host);
        const result = installPluginBundleDir(dir, destination, host, selectedSkills, {
            upgrade: options.upgrade ?? true,
            force: options.force,
            checkExistingDir: true,
        });
        return { host, plugin_dir: dir, ...result };
    });
    return { status: 'exported', mode: 'plugin', hosts: selectedHosts, out_dir: destination, skills: selectedSkills, targets };
}
export function applyPluginTargets(root, scope, hostsToInstall, selectedSkills, options) {
    const filePath = manifestPath(root, scope);
    const manifest = readManifest(filePath);
    const pluginsRecord = { ...(manifest.plugins ?? {}) };
    const now = new Date().toISOString();
    const instructionGroups = new Map();
    const shipped = shippedSkills();
    const targetResults = hostsToInstall.map(host => {
        const resolved = resolvePluginTarget(root, scope, host);
        const key = resolve(resolved.pluginDir);
        const prev = pluginsRecord[key];
        const effectiveSkills = options.preserveExistingSkills && hasPluginManifest(resolved.pluginDir)
            ? selectSkills(shipped, [...existingPluginShippedSkills(resolved.pluginDir, prev, shipped), ...selectedSkills])
            : selectedSkills;
        const result = installPluginBundleDir(resolved.pluginDir, resolved.installBase, host, effectiveSkills, {
            upgrade: options.upgrade,
            force: options.force,
            existingRecord: prev,
        });
        if (!result.preserved) {
            if (host === 'claude' && resolved.marketplacePath && resolved.marketplaceRelPath) {
                validateInstallDirectory(resolved.installBase, dirname(resolved.marketplacePath), 'Marketplace');
                writeJsonAtomic(resolved.marketplacePath, buildClaudeMarketplaceManifest(resolved.marketplaceRelPath, result.version));
            }
            else if (host === 'codex' && resolved.marketplacePath && resolved.marketplaceRelPath) {
                validateInstallDirectory(resolved.installBase, dirname(resolved.marketplacePath), 'Marketplace');
                upsertCodexMarketplace(resolved.marketplacePath, resolved.marketplaceRelPath);
            }
        }
        if (resolved.instructions && resolved.skillsLabel) {
            const entry = instructionGroups.get(resolved.instructions) ?? { base: resolved.installBase, labels: [] };
            entry.labels.push(resolved.skillsLabel);
            instructionGroups.set(resolved.instructions, entry);
        }
        if (!result.preserved) {
            pluginsRecord[key] = {
                scope,
                host,
                plugin_dir: resolved.pluginDir,
                ...(resolved.marketplacePath ? { marketplace_path: resolved.marketplacePath } : {}),
                ...(resolved.instructions ? { instructions: resolved.instructions } : {}),
                version: result.version,
                sha256: result.disk_sha256,
                skills: result.skills,
                agents: result.agents,
                installed_at: prev?.installed_at ?? now,
                updated_at: now,
            };
        }
        return {
            host,
            plugin_dir: resolved.pluginDir,
            ...(resolved.marketplacePath ? { marketplace_path: resolved.marketplacePath } : {}),
            ...(resolved.instructions ? { instructions: resolved.instructions } : {}),
            ...result,
            next_commands: resolved.nextCommands,
        };
    });
    for (const [instructionsPath, group] of instructionGroups) {
        const labels = activeInstructionLabels(root, scope, instructionsPath, group.labels);
        if (labels.length > 0) {
            provisionInstructions(instructionsPath, labels, group.base);
        }
    }
    manifest.plugins = pluginsRecord;
    writeManifest(filePath, manifest);
    return { filePath, targetResults };
}
export async function installPlugins(root, options = {}) {
    if (options.path)
        return exportPlugins(root, options.path, options);
    let scope = options.scope ?? 'project';
    let selectedHosts = options.host === undefined ? undefined : parseInstallHosts(options.host);
    const requested = options.skill ?? [];
    const shipped = shippedSkills();
    if (!options.yes) {
        if (!process.stdin.isTTY || !process.stdout.isTTY) {
            throw new InputError('Use an interactive terminal or pass --yes');
        }
        const ui = createInterface({ input: process.stdin, output: process.stdout });
        try {
            process.stdout.write(workflowTitle + ' plugin installer\n\n');
            if (!options.scope && !selectedHosts) {
                const answer = (await ui.question('Install plugin to [1] project or [2] user profile [1]? ')).trim();
                if (answer && answer !== '1' && answer !== '2')
                    throw new InputError('Choose project (1) or user (2)');
                scope = answer === '2' ? 'user' : 'project';
            }
            if (!selectedHosts) {
                const answer = (await ui.question('Host [1] Codex, [2] Claude, [3] Agy or [4] All [4]? ')).trim() || '4';
                if (!['1', '2', '3', '4'].includes(answer))
                    throw new InputError('Choose Codex (1), Claude (2), Agy (3) or All (4)');
                selectedHosts = answer === '1' ? ['codex'] : answer === '2' ? ['claude'] : answer === '3' ? ['agy'] : [...installHosts];
            }
            const selected = selectSkills(shipped, requested);
            const targets = selectedHosts.map(host => resolvePluginTarget(root, scope, host));
            const destination = targets.map(item => item.pluginDir).join(', ');
            const verb = options.upgrade ? 'Install/upgrade' : 'Install';
            const answer = (await ui.question(`${verb} plugin (${selected.length} skills) in ${destination}? [y/N] `)).trim();
            if (!/^y(?:es)?$/i.test(answer))
                return { status: 'cancelled' };
        }
        finally {
            ui.close();
        }
    }
    const hostsToInstall = selectedHosts ?? [...installHosts];
    const selectedSkills = selectSkills(shipped, requested);
    const { filePath, targetResults } = applyPluginTargets(root, scope, hostsToInstall, selectedSkills, {
        upgrade: options.upgrade,
        force: options.force,
    });
    if (targetResults.length === 1) {
        return { status: 'installed', mode: 'plugin', scope, manifest_path: filePath, ...targetResults[0] };
    }
    return {
        status: 'installed',
        mode: 'plugin',
        scope,
        hosts: hostsToInstall,
        manifest_path: filePath,
        targets: targetResults,
        next_commands: targetResults.flatMap(item => item.next_commands),
    };
}
export function pluginStatus(root, options = {}) {
    const scope = options.scope ?? 'project';
    const filePath = manifestPath(root, scope);
    const { manifest, manifestError } = readManifestWithError(filePath);
    const selectedHosts = options.host ? parseInstallHosts(options.host) : [...installHosts];
    const selectedSkills = shippedSkills();
    const agents = shippedAgents();
    const targets = selectedHosts.map(host => {
        const resolved = resolvePluginTarget(root, scope, host);
        const record = manifest.plugins?.[resolve(resolved.pluginDir)];
        const onDisk = hasPluginManifest(resolved.pluginDir);
        const bundleHash = pluginBundleSha256(host, selectedSkills, agents);
        const diskHash = onDisk ? directorySha256(resolved.pluginDir) : undefined;
        const localEvolutionReason = onDisk
            ? detectPluginLocalEvolution(resolved.pluginDir, bundleHash, diskHash, selectedSkills, record)
            : undefined;
        const status = !onDisk
            ? 'not_installed'
            : diskHash === bundleHash
                ? 'up_to_date'
                : localEvolutionReason
                    ? 'locally_modified'
                    : 'outdated';
        return {
            host,
            plugin_dir: resolved.pluginDir,
            ...(resolved.marketplacePath ? { marketplace_path: resolved.marketplacePath } : {}),
            status,
            ...(localEvolutionReason ? { local_evolution_reason: localEvolutionReason } : {}),
            on_disk: onDisk,
            manifest_recorded: Boolean(record),
            bundle_version: bundlePackageVersion(),
            ...(record ? { installed_version: record.version } : {}),
            ...(diskHash ? { installed_sha256: diskHash } : {}),
            bundle_sha256: bundleHash,
        };
    });
    return {
        schema_version: 'evolve-plugin-status/1.0',
        scope,
        manifest_path: filePath,
        manifest_exists: existsSync(filePath),
        ...(manifestError ? { manifest_error: manifestError } : {}),
        bundle_version: bundlePackageVersion(),
        summary: {
            up_to_date: targets.filter(item => item.status === 'up_to_date').length,
            outdated: targets.filter(item => item.status === 'outdated').length,
            locally_modified: targets.filter(item => item.status === 'locally_modified').length,
            not_installed: targets.filter(item => item.status === 'not_installed').length,
        },
        targets,
    };
}
