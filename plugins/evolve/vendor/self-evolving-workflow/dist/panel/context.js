import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { EVOLVE_DIR, InputError, LEGACY_AGENT_MEMORY_DIR, evolveDir, resolveEvolveStorage, } from '../common.js';
import { readCliPackageVersion } from '../cli/options.js';
import { CodeGraph } from '../code.js';
import { KnowledgeStore } from '../kb.js';
import { defaultMemoryDbPath, MemoryStore } from '../memory.js';
import { AgentManager } from '../orchestrator/agent-manager.js';
import { nativeCloseoutProject, workflowDbPath } from '../runtime/session-queries.js';
import { closeoutDbPath } from '../wiki-change.js';
import { Wiki } from '../wiki.js';
function safeRealpath(dir) {
    const abs = resolve(dir);
    return existsSync(abs) ? realpathSync(abs) : abs;
}
function looksLikeWorkspace(dir) {
    return existsSync(evolveDir(dir))
        || existsSync(join(dir, LEGACY_AGENT_MEMORY_DIR))
        || existsSync(join(dir, 'wiki'))
        || existsSync(join(dir, '.workflow'))
        || existsSync(join(dir, '.git'));
}
export function normalizeKnowledgeScope(value, fallback = 'local') {
    if (value === undefined || value === null || value === '')
        return fallback;
    if (value === 'project' || value === 'global' || value === 'local')
        return value;
    throw new InputError('scope must be project, global or local');
}
export function resolveSafeProjectPath(root, targetPath) {
    if (!targetPath || targetPath.includes('\0')) {
        throw new InputError('Invalid project file path');
    }
    const base = safeRealpath(root);
    const abs = isAbsolute(targetPath) ? resolve(targetPath) : resolve(base, targetPath);
    const canonical = existsSync(abs) ? realpathSync(abs) : abs;
    const rel = relative(base, canonical);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new InputError(`Path escapes workspace root: ${targetPath}`);
    }
    return canonical;
}
export function openKnowledgeContext(root, globalRoot, options = {}) {
    const resolvedRoot = safeRealpath(root);
    const resolvedGlobal = safeRealpath(globalRoot);
    const writable = Boolean(options.writable);
    const scope = options.scope ?? 'local';
    const sameRoot = resolvedRoot === resolvedGlobal;
    const projectWiki = new Wiki(resolvedRoot);
    const projectMemory = new MemoryStore(defaultMemoryDbPath(resolvedRoot), { readOnly: !writable });
    const layers = [{
            scope: 'project',
            root: resolvedRoot,
            wiki: projectWiki,
            memory: projectMemory,
        }];
    let globalWiki;
    let globalMemory;
    if (!sameRoot) {
        globalWiki = new Wiki(resolvedGlobal);
        globalMemory = new MemoryStore(defaultMemoryDbPath(resolvedGlobal), { readOnly: !writable });
        layers.push({
            scope: 'global',
            root: resolvedGlobal,
            wiki: globalWiki,
            memory: globalMemory,
        });
    }
    return {
        root: resolvedRoot,
        globalRoot: resolvedGlobal,
        scope,
        kb: new KnowledgeStore(layers),
        projectWiki,
        globalWiki,
        projectMemory,
        globalMemory,
        writable,
        close: () => {
            projectMemory.close();
            globalMemory?.close();
        },
    };
}
export function describeWorkspace(root) {
    const canonical = safeRealpath(root);
    const projectWiki = new Wiki(canonical);
    const hasMemory = existsSync(defaultMemoryDbPath(canonical));
    const hasWorkflow = existsSync(workflowDbPath(canonical)) || existsSync(join(canonical, '.workflow'));
    return {
        id: nativeCloseoutProject(canonical),
        name: basename(canonical) || canonical,
        root: canonical,
        hasWiki: projectWiki.hasWiki(),
        hasMemory,
        hasWorkflow,
        hasCodeGraph: CodeGraph.hasIndex(canonical),
    };
}
export class PanelContextManager {
    globalRoot;
    version;
    currentRoot;
    knownWorkspaces = new Map();
    agentManagers = new Map();
    allowSwitch;
    constructor(initialRoot, options = {}) {
        this.currentRoot = safeRealpath(initialRoot);
        this.globalRoot = safeRealpath(options.globalRoot ?? join(homedir(), EVOLVE_DIR));
        this.version = readCliPackageVersion();
        this.allowSwitch = options.allowWorkspaceSwitch ?? true;
        this.registerWorkspace(this.currentRoot);
        for (const candidate of options.workspaces ?? []) {
            const resolved = safeRealpath(candidate);
            if (existsSync(resolved) && statSync(resolved).isDirectory()) {
                this.registerWorkspace(resolved);
            }
        }
    }
    registerWorkspace(dir) {
        const canonical = safeRealpath(dir);
        this.knownWorkspaces.set(canonical, canonical);
        return canonical;
    }
    getRoot() {
        return this.currentRoot;
    }
    resolveWorkspace(requestedRoot) {
        if (!requestedRoot || !requestedRoot.trim())
            return this.currentRoot;
        const candidate = safeRealpath(requestedRoot.trim());
        if (this.knownWorkspaces.has(candidate))
            return candidate;
        if (!this.allowSwitch) {
            throw new InputError('Workspace switching is disabled');
        }
        if (!existsSync(candidate) || !statSync(candidate).isDirectory()) {
            throw new InputError(`Workspace directory does not exist: ${requestedRoot}`);
        }
        if (!looksLikeWorkspace(candidate)) {
            throw new InputError(`Directory is not an Evolve/Git workspace: ${requestedRoot}`);
        }
        return this.registerWorkspace(candidate);
    }
    selectWorkspace(requestedRoot) {
        const nextRoot = this.resolveWorkspace(requestedRoot);
        this.currentRoot = nextRoot;
        return nextRoot;
    }
    listWorkspaces() {
        return [...this.knownWorkspaces.values()].map(describeWorkspace);
    }
    openKnowledge(options = {}) {
        const targetRoot = this.resolveWorkspace(options.root);
        return openKnowledgeContext(targetRoot, this.globalRoot, {
            writable: options.writable,
            scope: options.scope,
        });
    }
    getAgentManager(requestedRoot) {
        const targetRoot = this.resolveWorkspace(requestedRoot);
        let manager = this.agentManagers.get(targetRoot);
        if (!manager) {
            manager = new AgentManager({ root: targetRoot });
            this.agentManagers.set(targetRoot, manager);
        }
        return manager;
    }
    storageSummary(requestedRoot) {
        const targetRoot = this.resolveWorkspace(requestedRoot);
        const projectWiki = new Wiki(targetRoot);
        const resolvedMemory = resolveEvolveStorage(targetRoot, ['memory.db'], join(targetRoot, LEGACY_AGENT_MEMORY_DIR, 'memory.db'));
        return {
            mode: existsSync(evolveDir(targetRoot)) ? EVOLVE_DIR : existsSync(join(targetRoot, LEGACY_AGENT_MEMORY_DIR)) ? LEGACY_AGENT_MEMORY_DIR : 'uninitialized',
            hasEvolveDir: existsSync(evolveDir(targetRoot)),
            hasWiki: projectWiki.hasWiki(),
            hasMemoryDb: existsSync(resolvedMemory),
            hasTelemetryDb: existsSync(evolveDir(targetRoot)) && existsSync(join(evolveDir(targetRoot), 'telemetry.db')),
            hasCodeGraph: CodeGraph.hasIndex(targetRoot),
            hasWorkflowDb: existsSync(workflowDbPath(targetRoot)),
            hasCloseoutDb: existsSync(closeoutDbPath(targetRoot)),
        };
    }
    async close() {
        for (const manager of this.agentManagers.values()) {
            await manager.close().catch(() => undefined);
        }
        this.agentManagers.clear();
    }
}
