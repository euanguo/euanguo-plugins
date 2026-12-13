import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVOLVE_DIR, InputError, evolveDir, stripBom } from '../common.js';
import { workflowName } from '../workflow-names.js';
import { isRegularDirectory } from './link-git.js';
import { isManagedLinkContainer, isManagedLinkEntry } from './links.js';
export const bundle = fileURLToPath(new URL('../../', import.meta.url));
export const source = join(bundle, 'skills');
export const agentsSource = join(bundle, 'agents');
export const assetsSource = join(bundle, 'assets');
export const PLUGIN_NAME = 'self-evolving-workflow';
export const PLUGIN_DISPLAY_NAME = 'Self-Evolving Workflow';
export const PLUGIN_AUTHOR = 'catlog22';
export const PLUGIN_REPOSITORY = 'https://github.com/catlog22/self-evolving-workflow';
export const PLUGIN_DESCRIPTION = 'Self-Evolving Workflow: Session/Run orchestration, local code graph, Markdown wiki, episodic memory, and skill evolution.';
export const PLUGIN_SHORT_DESCRIPTION = 'Self-evolving agent workflow';
export const PLUGIN_LONG_DESCRIPTION = 'Orchestrate tasks with recoverable Session/Run chains, local code graph, Markdown wiki, episodic memory, and sandboxed skill evolution.';
export const PLUGIN_SUGGESTED_PROMPTS = [
    'Initialize Evolve workflow for this repository',
    'Orchestrate a multi-step task with Evolve Session/Run',
    'Search project wiki, code graph, and episodic memory',
];
export const FALLBACK_LOGO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none"><rect x="12" y="12" width="104" height="104" rx="24" fill="#111827"/><circle cx="64" cy="64" r="14" fill="#38BDF8"/></svg>\n';
export const hosts = {
    codex: {
        project: { path: ['.codex'], instructions: ['AGENTS.md'] },
        user: { path: ['.codex'], instructions: ['.codex', 'AGENTS.md'] },
    },
    claude: {
        project: { path: ['.claude'], instructions: ['CLAUDE.md'] },
        user: { path: ['.claude'], instructions: ['.claude', 'CLAUDE.md'] },
    },
    agy: {
        project: { path: ['.agents'], instructions: ['AGENTS.md'] },
        user: { path: ['.gemini', 'config'], instructions: ['.gemini', 'AGENTS.md'] },
    },
};
export const workflowTitle = 'Self-Evolving Workflow';
export const INSTALL_MANIFEST_VERSION = 'evolve-install-manifest/1.0';
export const retiredShippedSkills = new Set(['team-swarm']);
export const instructionStartMarker = '<!-- evolve:instructions:start -->';
export const instructionEndMarker = '<!-- evolve:instructions:end -->';
export const installHosts = Object.keys(hosts);
let cachedPackageVersion;
export function bundlePackageVersion() {
    if (cachedPackageVersion !== undefined)
        return cachedPackageVersion;
    try {
        const pkg = JSON.parse(readFileSync(join(bundle, 'package.json'), 'utf8'));
        cachedPackageVersion = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.0.0';
    }
    catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.warn(`Unable to read package.json version (${msg}); defaulting to 0.0.0.`);
        cachedPackageVersion = '0.0.0';
    }
    return cachedPackageVersion;
}
export function claudeConfigRoot() {
    return process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude');
}
export function codexConfigRoot() {
    return process.env.CODEX_HOME?.trim() || join(homedir(), '.codex');
}
export function resolveHostUserBase(host) {
    if (host === 'codex')
        return resolve(codexConfigRoot(), '..');
    if (host === 'claude')
        return resolve(claudeConfigRoot(), '..');
    return homedir();
}
export function manifestPath(root, scope) {
    const base = scope === 'user' ? join(homedir(), EVOLVE_DIR) : evolveDir(root);
    return join(base, 'install-manifest.json');
}
export function workflowDocuments(root) {
    const documents = JSON.parse(stripBom(readFileSync(join(bundle, 'workflows', 'index.json'), 'utf8')));
    const skills = shippedSkills();
    const base = documents.filter(item => skills.includes(item.path.split('/')[1]));
    if (!root || resolve(root) === resolve(bundle))
        return base;
    const resolvedRoot = resolve(root);
    const seen = new Set(base.map(item => item.id));
    const extra = [];
    for (const relRoot of ['skills', '.evolve/skills', '.agents/skills']) {
        const projectSkillsDir = join(resolvedRoot, relRoot);
        if (!existsSync(projectSkillsDir))
            continue;
        for (const entry of readdirSync(projectSkillsDir, { withFileTypes: true })) {
            if (!entry.isDirectory())
                continue;
            const rel = `${relRoot}/${entry.name}/SKILL.md`;
            if (existsSync(join(resolvedRoot, rel)) && !seen.has(entry.name)) {
                seen.add(entry.name);
                extra.push({ id: entry.name, path: rel });
            }
            if (entry.name === 'ew-orchestrate') {
                const stepsDir = join(projectSkillsDir, 'ew-orchestrate', 'steps');
                if (!existsSync(stepsDir))
                    continue;
                for (const step of readdirSync(stepsDir, { withFileTypes: true })) {
                    if (!step.isDirectory())
                        continue;
                    const stepRel = `${relRoot}/ew-orchestrate/steps/${step.name}/SKILL.md`;
                    if (existsSync(join(resolvedRoot, stepRel)) && !seen.has(step.name)) {
                        seen.add(step.name);
                        extra.push({ id: step.name, path: stepRel });
                    }
                }
            }
        }
    }
    return [...base, ...extra];
}
export function workflowDocument(id, root) {
    const name = id === 'odyssey' || id === 'skill-design' ? 'ew-' + id : workflowName(id);
    const docs = workflowDocuments(root);
    const document = docs.find(item => item.id === name) ?? docs.find(item => item.id === id);
    if (!document)
        throw new InputError('Unknown workflow: ' + id);
    if (root) {
        const projectFile = join(resolve(root), document.path);
        if (existsSync(projectFile))
            return readFileSync(projectFile, 'utf8');
    }
    return readFileSync(join(bundle, document.path), 'utf8');
}
export function shippedSkills() {
    return readdirSync(source, { withFileTypes: true })
        .filter(item => item.isDirectory() && existsSync(join(source, item.name, 'SKILL.md')))
        .map(item => item.name)
        .sort();
}
export function shippedAgents() {
    if (!existsSync(agentsSource))
        return [];
    return readdirSync(agentsSource, { withFileTypes: true })
        .filter(item => item.isFile() && item.name.endsWith('.md'))
        .map(item => item.name.replace(/\.md$/, ''))
        .sort();
}
export function selectSkills(shipped, requested) {
    const selected = requested.length ? [...new Set(requested.map(workflowName))] : shipped;
    if (selected.some(name => !shipped.includes(name)))
        throw new InputError('Choose a shipped Skill package');
    if (selected.includes('ew-odyssey') && !selected.includes('ew-orchestrate')) {
        return ['ew-orchestrate', ...selected];
    }
    return selected;
}
export function parseInstallHosts(value) {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'all')
        return [...installHosts];
    const selected = normalized.split(',').map(item => item.trim()).filter(Boolean);
    if (!selected.length || selected.some(host => !installHosts.includes(host))) {
        throw new InputError(`Choose ${installHosts.join(', ')} or all`);
    }
    return installHosts.filter(host => selected.includes(host));
}
export function parseInstallTargets(value, scope) {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'all')
        return [...installHosts];
    const selected = normalized.split(',').map(item => item.trim()).filter(Boolean);
    if (scope === 'user' && selected.includes('evolve')) {
        throw new InputError('Host "evolve" (.evolve/skills) is only supported for project scope');
    }
    const allowed = scope === 'project' ? ['evolve', ...installHosts] : installHosts;
    if (!selected.length || selected.some(host => !allowed.includes(host))) {
        throw new InputError(`Choose ${allowed.join(', ')} or all`);
    }
    return allowed.filter(host => selected.includes(host));
}
export function projectRootTarget(root) {
    return {
        host: undefined,
        target: root,
        skillsDir: join(root, 'skills'),
        agentsDir: join(root, 'agents'),
        instructions: join(root, 'AGENTS.md'),
        skillsLabel: 'skills/',
        installBase: root,
    };
}
export function projectDefaultTarget(root) {
    const target = join(root, '.agents');
    return {
        host: undefined,
        target,
        skillsDir: join(target, 'skills'),
        agentsDir: join(target, 'agents'),
        instructions: join(root, 'AGENTS.md'),
        skillsLabel: '.agents/skills/',
        installBase: root,
    };
}
export function projectEvolveTarget(root) {
    const target = evolveDir(root);
    return {
        host: 'evolve',
        target,
        skillsDir: join(target, 'skills'),
        agentsDir: join(target, 'agents'),
        instructions: join(root, 'AGENTS.md'),
        skillsLabel: '.evolve/skills/',
        installBase: root,
    };
}
export function scopeAndHost(root, scope, host) {
    const config = hosts[host][scope];
    if (scope === 'project') {
        const target = join(root, ...config.path);
        return {
            host,
            target,
            skillsDir: join(target, 'skills'),
            agentsDir: join(target, 'agents'),
            instructions: join(root, ...config.instructions),
            skillsLabel: `${config.path.join('/')}/skills/`,
            installBase: root,
        };
    }
    if (host === 'codex') {
        const target = codexConfigRoot();
        return {
            host,
            target,
            skillsDir: join(target, 'skills'),
            agentsDir: join(target, 'agents'),
            instructions: join(target, 'AGENTS.md'),
            skillsLabel: 'skills/',
            installBase: resolve(target, '..'),
        };
    }
    if (host === 'claude') {
        const target = claudeConfigRoot();
        return {
            host,
            target,
            skillsDir: join(target, 'skills'),
            agentsDir: join(target, 'agents'),
            instructions: join(target, 'CLAUDE.md'),
            skillsLabel: 'skills/',
            installBase: resolve(target, '..'),
        };
    }
    const base = homedir();
    const target = join(base, ...config.path);
    return {
        host,
        target,
        skillsDir: join(target, 'skills'),
        agentsDir: join(target, 'agents'),
        instructions: join(base, ...config.instructions),
        skillsLabel: 'skills/',
        installBase: base,
    };
}
export function resolveScopeTarget(root, scope, host) {
    if (host === 'evolve') {
        if (scope !== 'project')
            throw new InputError('Host "evolve" (.evolve/skills) is only supported for project scope');
        return projectEvolveTarget(root);
    }
    return scopeAndHost(root, scope, host);
}
export function hasEvolveSkillFiles(skillsDir, root) {
    if (!isRegularDirectory(skillsDir))
        return false;
    if (root && isManagedLinkContainer(skillsDir, root, 'skills'))
        return false;
    for (const name of [...shippedSkills(), ...retiredShippedSkills]) {
        const dest = join(skillsDir, name);
        const info = lstatSync(dest, { throwIfNoEntry: false });
        if (!info || info.isSymbolicLink() || !info.isDirectory())
            continue;
        if (root && isManagedLinkEntry(dest, root, 'skills'))
            continue;
        if (existsSync(join(dest, 'SKILL.md')))
            return true;
    }
    return false;
}
