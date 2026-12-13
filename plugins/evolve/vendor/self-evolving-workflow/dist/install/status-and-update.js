import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { InputError, RM_RETRY_OPTIONS } from '../common.js';
import { hasEvolveAgentFiles, installAgentsToTarget, summarizeAgentResults, targetAgentStatuses, } from './agents.js';
import { copyDirectoryAtomicContent, detectLocalSkillEvolution, directorySha256, listChangedFiles, loadAppliedReplayFiles, readManifest, readManifestWithError, skillHasAppliedReplay, skillVersion, stageAndSyncDirectory, updateSkillRecord, validateInstallDirectory, writeManifest, } from './fs-sync.js';
import { activeInstructionLabels, isManagedTargetLinkedOnly, managedInstructionStatus, provisionInstructions, } from './instructions.js';
import { isRegularDirectory } from './link-git.js';
import { isManagedLinkContainer, isManagedLinkEntry, refreshManagedSkillLinksAfterUpdate, } from './links.js';
import { applyPluginTargets, hasPluginManifest, installPlugins, resolvePluginTarget } from './plugins.js';
import { bundle, bundlePackageVersion, hasEvolveSkillFiles, installHosts, manifestPath, parseInstallTargets, projectDefaultTarget, projectEvolveTarget, projectRootTarget, resolveScopeTarget, retiredShippedSkills, scopeAndHost, selectSkills, shippedAgents, shippedSkills, source, workflowDocuments, workflowTitle, } from './targets.js';
function installSkillsToTarget(target, scope, projectRoot, requested, options = {}, appliedReplayFiles) {
    const shipped = shippedSkills();
    const skills = selectSkills(shipped, requested);
    const skillsDir = target.skillsDir;
    const filePath = manifestPath(projectRoot, scope);
    const manifest = readManifest(filePath);
    const targetKey = resolve(skillsDir);
    const existingRecord = manifest.targets[targetKey];
    const now = new Date().toISOString();
    const linkedOnlyTarget = scope === 'project' && isManagedTargetLinkedOnly(target, projectRoot);
    if (linkedOnlyTarget || (scope === 'project' && isManagedLinkContainer(skillsDir, projectRoot, 'skills'))) {
        const agentNames = shippedAgents();
        const agentInstall = linkedOnlyTarget
            ? {
                agents: agentNames,
                agents_dir: target.agentsDir,
                installed: [],
                upgraded: [],
                kept: agentNames,
                preserved: [],
                pruned: [],
                warnings: [],
                records: existingRecord?.agents ?? {},
            }
            : installAgentsToTarget(target, target.installBase, existingRecord?.agents ?? {}, now, options, scope, projectRoot);
        return {
            skills,
            installed: [],
            upgraded: [],
            kept: [...skills],
            preserved: [],
            pruned: [],
            warnings: agentInstall.warnings,
            agents_dir: agentInstall.agents_dir,
            agents: {
                names: agentInstall.agents,
                installed: agentInstall.installed,
                upgraded: agentInstall.upgraded,
                kept: agentInstall.kept,
                preserved: agentInstall.preserved,
                pruned: agentInstall.pruned,
            },
            manifest_path: filePath,
        };
    }
    validateInstallDirectory(target.installBase, skillsDir, 'Skills');
    mkdirSync(skillsDir, { recursive: true });
    const skillRecords = { ...(existingRecord?.skills ?? {}) };
    const replayFiles = appliedReplayFiles ?? (scope === 'project' ? loadAppliedReplayFiles(projectRoot) : new Set());
    const installed = [];
    const upgraded = [];
    const kept = [];
    const preserved = [];
    const warnings = [];
    for (const name of skills) {
        const dest = join(skillsDir, name);
        if (scope === 'project' && isManagedLinkEntry(dest, projectRoot, 'skills')) {
            kept.push(name);
            continue;
        }
        const sourceDir = join(source, name);
        const bundleHash = directorySha256(sourceDir);
        const bundleVer = skillVersion(sourceDir);
        const destInfo = lstatSync(dest, { throwIfNoEntry: false });
        if (destInfo?.isSymbolicLink())
            throw new InputError('Use a regular skill directory: ' + dest);
        if (destInfo && !existsSync(join(dest, 'SKILL.md')) && !options.force) {
            throw new InputError('Existing directory has no SKILL.md: ' + dest);
        }
        const exists = Boolean(destInfo);
        const currentDiskHash = destInfo?.isDirectory() ? directorySha256(dest) : undefined;
        const isSameContent = Boolean(currentDiskHash && currentDiskHash === bundleHash);
        const localEvolutionReason = exists && !isSameContent && currentDiskHash
            ? detectLocalSkillEvolution({
                dest,
                sourceDir,
                bundleHash,
                diskHash: currentDiskHash,
                tracked: skillRecords[name],
                hasAppliedReplay: scope === 'project' && skillHasAppliedReplay(dest, projectRoot, replayFiles),
            })
            : undefined;
        const shouldReplace = exists && (options.force || (options.upgrade && !isSameContent && !localEvolutionReason));
        if (!exists || shouldReplace) {
            stageAndSyncDirectory({
                parentDir: skillsDir,
                stagePrefix: '.evolve-install-',
                itemName: name,
                dest,
                exists,
                prepareStaged: staged => copyDirectoryAtomicContent(sourceDir, staged),
            });
            if (exists)
                upgraded.push(name);
            else
                installed.push(name);
            updateSkillRecord(skillRecords, name, bundleVer, bundleHash, now, 'bundle');
        }
        else {
            kept.push(name);
            if (exists && !options.force && options.upgrade && localEvolutionReason) {
                preserved.push(name);
                warnings.push(`Preserved locally evolved Skill '${name}' (${localEvolutionReason}); pass --force to overwrite with bundle.`);
            }
            else if (!skillRecords[name]) {
                // 补录历史未建档的已存在 Skill，便于后续状态检查与升级识别。
                updateSkillRecord(skillRecords, name, skillVersion(dest), currentDiskHash, now);
            }
        }
    }
    const pruned = [];
    if (options.prune) {
        const shippedSet = new Set(shipped);
        const candidates = new Set([
            ...Object.keys(skillRecords).filter(name => !shippedSet.has(name) && skillRecords[name]?.source !== 'project_sync'),
            ...retiredShippedSkills,
        ]);
        validateInstallDirectory(target.installBase, skillsDir, 'Skills');
        const targets = [...candidates].sort().map(name => {
            if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.endsWith('.')) {
                throw new InputError('Invalid Skill name in install manifest: ' + name);
            }
            const dest = resolve(skillsDir, name);
            if (dirname(dest) !== resolve(skillsDir)) {
                throw new InputError('Prune target must be inside the skills directory: ' + name);
            }
            return { name, dest };
        });
        for (const { name, dest } of targets) {
            if (scope === 'project' && isManagedLinkEntry(dest, projectRoot, 'skills'))
                continue;
            const info = lstatSync(dest, { throwIfNoEntry: false });
            if (info && !info.isSymbolicLink() && info.isDirectory()) {
                if (dirname(realpathSync(dest)) !== realpathSync(skillsDir)) {
                    throw new InputError('Prune target must be inside the skills directory: ' + name);
                }
                rmSync(dest, { recursive: true, force: true, ...RM_RETRY_OPTIONS });
                pruned.push(name);
            }
            delete skillRecords[name];
        }
    }
    const agentInstall = installAgentsToTarget(target, target.installBase, existingRecord?.agents ?? {}, now, options, scope, projectRoot);
    warnings.push(...agentInstall.warnings);
    if (!linkedOnlyTarget
        || existingRecord
        || Object.keys(skillRecords).length > 0
        || Object.keys(agentInstall.records).length > 0) {
        manifest.targets[targetKey] = {
            scope,
            host: target.host ?? null,
            skills_dir: skillsDir,
            agents_dir: target.agentsDir,
            instructions: target.instructions,
            updated_at: now,
            package_version: bundlePackageVersion(),
            skills: skillRecords,
            agents: agentInstall.records,
        };
        writeManifest(filePath, manifest);
    }
    return {
        skills,
        installed,
        upgraded,
        kept,
        preserved,
        pruned,
        warnings,
        agents_dir: agentInstall.agents_dir,
        agents: {
            names: agentInstall.agents,
            installed: agentInstall.installed,
            upgraded: agentInstall.upgraded,
            kept: agentInstall.kept,
            preserved: agentInstall.preserved,
            pruned: agentInstall.pruned,
        },
        manifest_path: filePath,
    };
}
function hasLegacyProjectRootInstall(root) {
    const legacy = projectRootTarget(root);
    if (resolve(legacy.skillsDir) === resolve(source))
        return false;
    const manifest = readManifest(manifestPath(root, 'project'));
    if (manifest.targets[resolve(legacy.skillsDir)])
        return true;
    return !isManagedTargetLinkedOnly(legacy, root)
        && (hasEvolveSkillFiles(legacy.skillsDir, root) || hasEvolveAgentFiles(legacy.agentsDir, undefined, root));
}
function resolveDefaultProjectTarget(root, upgrade) {
    const defaultTarget = projectDefaultTarget(root);
    if (!upgrade)
        return defaultTarget;
    const manifest = readManifest(manifestPath(root, 'project'));
    const hasDefault = Boolean(manifest.targets[resolve(defaultTarget.skillsDir)])
        || hasEvolveSkillFiles(defaultTarget.skillsDir, root)
        || hasEvolveAgentFiles(defaultTarget.agentsDir, defaultTarget.host, root);
    if (!hasDefault && hasLegacyProjectRootInstall(root)) {
        return projectRootTarget(root);
    }
    return defaultTarget;
}
export function installSkills(root, requested, hostArg, options = {}) {
    if (!hostArg) {
        return installSkillsToTarget(resolveDefaultProjectTarget(root, options.upgrade), 'project', root, requested, options);
    }
    const selectedHosts = parseInstallTargets(hostArg, 'project');
    if (selectedHosts.length === 1) {
        const target = resolveScopeTarget(root, 'project', selectedHosts[0]);
        const result = installSkillsToTarget(target, 'project', root, requested, options);
        return { ...result, host: target.host, skills_dir: target.skillsDir };
    }
    const targets = selectedHosts.map(host => {
        const target = resolveScopeTarget(root, 'project', host);
        const result = installSkillsToTarget(target, 'project', root, requested, options);
        return { host: target.host, skills_dir: target.skillsDir, ...result };
    });
    const warnings = [...new Set(targets.flatMap(item => item.warnings))];
    return {
        skills: targets[0].skills,
        installed: [...new Set(targets.flatMap(item => item.installed))],
        upgraded: [...new Set(targets.flatMap(item => item.upgraded))],
        kept: [...new Set(targets.flatMap(item => item.kept))],
        preserved: [...new Set(targets.flatMap(item => item.preserved))],
        pruned: [...new Set(targets.flatMap(item => item.pruned))],
        ...(warnings.length ? { warnings } : {}),
        agents: summarizeAgentResults(targets),
        manifest_path: targets[0].manifest_path,
        targets,
    };
}
export function installStatus(root, options = {}) {
    const scope = options.scope ?? 'project';
    const filePath = manifestPath(root, scope);
    const { manifest, manifestError } = readManifestWithError(filePath);
    const shipped = shippedSkills();
    const shippedSet = new Set(shipped);
    const sourceHashCache = new Map();
    const sourceVersionCache = new Map();
    const warnings = [];
    for (const name of shipped) {
        const dir = join(source, name);
        sourceHashCache.set(name, directorySha256(dir));
        sourceVersionCache.set(name, skillVersion(dir, warnings));
    }
    let targets;
    if (options.host) {
        targets = parseInstallTargets(options.host, scope).map(host => resolveScopeTarget(root, scope, host));
    }
    else if (scope === 'user') {
        targets = installHosts.map(host => scopeAndHost(root, scope, host));
    }
    else {
        const agyTarget = scopeAndHost(root, scope, 'agy');
        const agyRecord = manifest.targets[resolve(agyTarget.skillsDir)];
        const defaultOrAgyTarget = agyRecord?.host === null ? projectDefaultTarget(root) : agyTarget;
        const allProjectTargets = [
            projectEvolveTarget(root),
            defaultOrAgyTarget,
            ...installHosts.filter(host => host !== 'agy').map(host => scopeAndHost(root, scope, host)),
            projectRootTarget(root),
        ];
        const active = allProjectTargets.filter(target => {
            if (isManagedTargetLinkedOnly(target, root))
                return false;
            const recorded = Boolean(manifest.targets[resolve(target.skillsDir)]);
            return recorded
                || hasEvolveSkillFiles(target.skillsDir, root)
                || hasEvolveAgentFiles(target.agentsDir, target.host, root);
        });
        targets = active.length ? active : [projectDefaultTarget(root)];
    }
    const appliedReplayFiles = scope === 'project' ? loadAppliedReplayFiles(root) : new Set();
    const targetStatuses = targets.map(target => {
        const targetKey = resolve(target.skillsDir);
        const record = manifest.targets[targetKey];
        const trackedSkills = record?.skills ?? {};
        const names = [...new Set([...shipped, ...Object.keys(trackedSkills), ...retiredShippedSkills])].sort();
        const knownNames = new Set(names);
        const syncedSkills = [];
        const untrackedSkills = isRegularDirectory(target.skillsDir) && !isManagedLinkContainer(target.skillsDir, root, 'skills')
            ? readdirSync(target.skillsDir, { withFileTypes: true })
                .filter(entry => !entry.isSymbolicLink()
                && entry.isDirectory()
                && !knownNames.has(entry.name)
                && existsSync(join(target.skillsDir, entry.name, 'SKILL.md')))
                .map(entry => entry.name)
                .sort()
            : [];
        const skills = names.flatMap(name => {
            const dest = join(target.skillsDir, name);
            const destInfo = lstatSync(dest, { throwIfNoEntry: false });
            const onDisk = Boolean(destInfo
                && !destInfo.isSymbolicLink()
                && destInfo.isDirectory()
                && existsSync(join(dest, 'SKILL.md')));
            const tracked = trackedSkills[name];
            if (!shippedSet.has(name)) {
                if (tracked?.source === 'project_sync') {
                    if (onDisk)
                        syncedSkills.push(name);
                    return [];
                }
                if (!onDisk && !tracked)
                    return [];
                return [{ name, status: 'retired', on_disk: onDisk, tracked_in_manifest: Boolean(tracked) }];
            }
            const sourceDir = join(source, name);
            const bundleHash = sourceHashCache.get(name);
            const bundleVer = sourceVersionCache.get(name);
            if (!onDisk) {
                return [{
                        name,
                        status: 'not_installed',
                        on_disk: false,
                        tracked_in_manifest: Boolean(tracked),
                        bundle_version: bundleVer,
                        bundle_sha256: bundleHash,
                    }];
            }
            const diskHash = directorySha256(dest);
            const localEvolutionReason = diskHash === bundleHash
                ? undefined
                : detectLocalSkillEvolution({
                    dest,
                    sourceDir,
                    bundleHash,
                    diskHash,
                    tracked,
                    hasAppliedReplay: scope === 'project' && skillHasAppliedReplay(dest, root, appliedReplayFiles),
                });
            const status = diskHash === bundleHash
                ? 'up_to_date'
                : localEvolutionReason
                    ? 'locally_modified'
                    : 'outdated';
            return [{
                    name,
                    status,
                    on_disk: true,
                    tracked_in_manifest: Boolean(tracked),
                    ...(tracked?.source ? { source: tracked.source } : {}),
                    ...(localEvolutionReason ? { local_evolution_reason: localEvolutionReason } : {}),
                    installed_version: tracked?.version ?? skillVersion(dest, warnings),
                    bundle_version: bundleVer,
                    installed_sha256: diskHash,
                    bundle_sha256: bundleHash,
                    ...(status !== 'up_to_date' ? { changed_files: listChangedFiles(sourceDir, dest) } : {}),
                }];
        });
        const agents = targetAgentStatuses(target, record, scope, root);
        const explicitLabels = scope === 'project' && isManagedTargetLinkedOnly(target, root) ? [] : [target.skillsLabel];
        return {
            ...(target.host ? { host: target.host } : {}),
            root: target.target,
            skills_dir: target.skillsDir,
            agents_dir: target.agentsDir,
            instructions: target.instructions,
            instructions_status: managedInstructionStatus(target.instructions, activeInstructionLabels(root, scope, target.instructions, explicitLabels)),
            manifest_recorded: Boolean(record),
            package_version: record?.package_version ?? null,
            updated_at: record?.updated_at ?? null,
            summary: {
                up_to_date: skills.filter(item => item.status === 'up_to_date').length,
                outdated: skills.filter(item => item.status === 'outdated').length,
                locally_modified: skills.filter(item => item.status === 'locally_modified').length,
                not_installed: skills.filter(item => item.status === 'not_installed').length,
                retired: skills.filter(item => item.status === 'retired').length,
                synced: syncedSkills.length,
                untracked: untrackedSkills.length,
            },
            ...(syncedSkills.length ? { synced_skills: syncedSkills.sort() } : {}),
            ...(untrackedSkills.length ? { untracked_skills: untrackedSkills } : {}),
            skills,
            agents,
        };
    });
    return {
        schema_version: 'evolve-install-status/1.0',
        scope,
        manifest_path: filePath,
        manifest_exists: existsSync(filePath),
        ...(manifestError ? { manifest_error: manifestError } : {}),
        ...(warnings.length ? { warnings } : {}),
        bundle_version: bundlePackageVersion(),
        targets: targetStatuses,
    };
}
function applySkillTargets(root, scope, targets, requested, options) {
    const appliedReplayFiles = scope === 'project' ? loadAppliedReplayFiles(root) : new Set();
    const targetResults = targets.map(entry => {
        const result = installSkillsToTarget(entry, scope, root, requested, options, appliedReplayFiles);
        return {
            ...(entry.host ? { host: entry.host } : {}),
            root: entry.target,
            skills_dir: entry.skillsDir,
            instructions: entry.instructions,
            skillsLabel: entry.skillsLabel,
            installBase: entry.installBase,
            targetObj: entry,
            ...result,
        };
    });
    const instructionGroups = new Map();
    for (const entry of targetResults) {
        const group = instructionGroups.get(entry.instructions) ?? { base: entry.installBase, labels: [] };
        if (!(scope === 'project' && isManagedTargetLinkedOnly(entry.targetObj, root))) {
            group.labels.push(entry.skillsLabel);
        }
        instructionGroups.set(entry.instructions, group);
    }
    for (const [instructionsPath, group] of instructionGroups) {
        const labels = activeInstructionLabels(root, scope, instructionsPath, group.labels);
        if (labels.length > 0) {
            provisionInstructions(instructionsPath, labels, group.base);
        }
    }
    return targetResults;
}
export async function installWorkflow(root, options) {
    if (options.plugin)
        return installPlugins(root, options);
    const shipped = shippedSkills();
    let scope = options.scope ?? 'project';
    let selectedHosts = options.host === undefined ? undefined : parseInstallTargets(options.host, scope);
    let requested = options.skill ?? [];
    if (!options.yes) {
        if (!process.stdin.isTTY || !process.stdout.isTTY) {
            throw new InputError('Use an interactive terminal or pass --yes');
        }
        const ui = createInterface({ input: process.stdin, output: process.stdout });
        try {
            process.stdout.write(workflowTitle + ' installer\n\n');
            if (!options.scope && !selectedHosts) {
                const answer = (await ui.question('Install to [1] project or [2] user profile [1]? ')).trim();
                if (answer && answer !== '1' && answer !== '2')
                    throw new InputError('Choose project (1) or user (2)');
                scope = answer === '2' ? 'user' : 'project';
            }
            if (!selectedHosts) {
                if (scope === 'project') {
                    const answer = (await ui.question('Host [1] Evolve (.evolve/skills), [2] Agy / Default (.agents), [3] Codex (.codex), [4] Claude (.claude) or [5] All [1]? ')).trim() || '1';
                    if (!['1', '2', '3', '4', '5'].includes(answer)) {
                        throw new InputError('Choose Evolve (1), Agy / Default (2), Codex (3), Claude (4) or All (5)');
                    }
                    selectedHosts = answer === '1' ? ['evolve'] : answer === '2' ? ['agy'] : answer === '3' ? ['codex'] : answer === '4' ? ['claude'] : [...installHosts];
                }
                else {
                    const answer = (await ui.question('Host [1] Codex, [2] Claude, [3] Agy or [4] All [1]? ')).trim() || '1';
                    if (!['1', '2', '3', '4'].includes(answer))
                        throw new InputError('Choose Codex (1), Claude (2), Agy (3) or All (4)');
                    selectedHosts = answer === '1' ? ['codex'] : answer === '2' ? ['claude'] : answer === '3' ? ['agy'] : [...installHosts];
                }
            }
            const targets = selectedHosts.map(host => resolveScopeTarget(root, scope, host));
            if (!requested.length) {
                process.stdout.write(shipped.map((name, index) => {
                    const present = targets.every(entry => existsSync(join(entry.skillsDir, name, 'SKILL.md')));
                    const outdated = present && targets.some(entry => directorySha256(join(entry.skillsDir, name)) !== directorySha256(join(source, name)));
                    const tag = outdated ? ' (outdated)' : present ? ' (present)' : '';
                    return `  ${index + 1}. ${name}${tag}`;
                }).join('\n') + '\n');
                const answer = (await ui.question('Skill numbers, comma separated [all]? ')).trim();
                if (answer && answer.toLowerCase() !== 'all') {
                    const positions = answer.split(',').map(value => value.trim());
                    if (positions.some(value => !/^\d+$/.test(value) || !shipped[Number(value) - 1])) {
                        throw new InputError('Choose Skill numbers from the list');
                    }
                    requested = positions.map(value => shipped[Number(value) - 1]);
                }
            }
            const selected = selectSkills(shipped, requested);
            const destination = targets.map(entry => entry.skillsDir).join(', ');
            const verb = options.upgrade ? 'Install/upgrade' : 'Install';
            const answer = (await ui.question(`${verb} ${selected.join(', ')} in ${destination}? [y/N] `)).trim();
            if (!/^y(?:es)?$/i.test(answer))
                return { status: 'cancelled' };
        }
        finally {
            ui.close();
        }
    }
    const targets = selectedHosts
        ? selectedHosts.map(host => resolveScopeTarget(root, scope, host))
        : scope === 'project'
            ? [resolveDefaultProjectTarget(root, options.upgrade)]
            : [scopeAndHost(root, scope, 'codex')];
    const targetResults = applySkillTargets(root, scope, targets, requested, {
        upgrade: options.upgrade,
        prune: options.prune,
        force: options.force,
    });
    const skills = targetResults[0].skills;
    const workflows = workflowDocuments().filter(item => skills.includes(item.path.split('/')[1]));
    if (targetResults.length === 1) {
        const [{ skillsLabel: _label, installBase: _base, targetObj: _target, ...single }] = targetResults;
        return { status: 'installed', scope, ...single, workflows };
    }
    const warnings = [...new Set(targetResults.flatMap(item => item.warnings))];
    return {
        status: 'installed',
        scope,
        hosts: targetResults.map(item => item.host).filter((item) => Boolean(item)),
        targets: targetResults.map(({ skillsLabel: _label, installBase: _base, targetObj: _target, ...item }) => item),
        skills,
        installed: [...new Set(targetResults.flatMap(item => item.installed))],
        upgraded: [...new Set(targetResults.flatMap(item => item.upgraded))],
        kept: [...new Set(targetResults.flatMap(item => item.kept))],
        preserved: [...new Set(targetResults.flatMap(item => item.preserved))],
        pruned: [...new Set(targetResults.flatMap(item => item.pruned))],
        ...(warnings.length ? { warnings } : {}),
        agents: summarizeAgentResults(targetResults),
        manifest_path: targetResults[0].manifest_path,
        workflows,
    };
}
const syncSourceCandidates = ['skills', '.evolve/skills', '.agents/skills', '.codex/skills', '.claude/skills'];
function listSyncableSkills(skillsDir) {
    if (!isRegularDirectory(skillsDir))
        return [];
    return readdirSync(skillsDir, { withFileTypes: true })
        .filter(item => !item.isSymbolicLink() && item.isDirectory() && existsSync(join(skillsDir, item.name, 'SKILL.md')))
        .map(item => item.name)
        .sort();
}
function resolveProjectSkillSourceDir(root, requested) {
    const candidates = [];
    for (const rel of syncSourceCandidates) {
        const dir = join(root, rel);
        const available = listSyncableSkills(dir);
        if (available.length > 0) {
            candidates.push({ rel, dir, available });
        }
    }
    if (!candidates.length) {
        throw new InputError(`Project skills directory not found: ${join(root, 'skills')} (also checked .evolve/skills/, .agents/skills/)`);
    }
    if (requested.length) {
        const exactMatch = candidates.find(c => requested.every(name => c.available.includes(name)));
        if (exactMatch)
            return exactMatch;
        const partialMatch = candidates.find(c => requested.some(name => c.available.includes(name)));
        if (partialMatch)
            return partialMatch;
    }
    return candidates[0];
}
export function syncProjectSkills(root, options = {}) {
    const resolvedRoot = resolve(root);
    const requested = options.skill ?? [];
    const { rel: sourceRel, dir: projectSkillsDir, available } = resolveProjectSkillSourceDir(resolvedRoot, requested);
    const selected = requested.length
        ? requested.map(name => {
            if (!available.includes(name))
                throw new InputError(`Project Skill package not found: ${sourceRel}/${name}`);
            return name;
        })
        : available;
    if (!selected.length)
        throw new InputError('No project Skill packages found to sync');
    const shipped = shippedSkills();
    const shippedSet = new Set(shipped);
    const bundleHashCache = new Map();
    const getBundleHash = (name) => {
        let hash = bundleHashCache.get(name);
        if (!hash) {
            hash = directorySha256(join(source, name));
            bundleHashCache.set(name, hash);
        }
        return hash;
    };
    const scope = options.scope ?? 'project';
    const filePath = manifestPath(resolvedRoot, scope);
    const manifest = readManifest(filePath);
    const hostList = options.host
        ? parseInstallTargets(options.host, scope)
        : ([...(scope === 'project' ? ['evolve'] : []), ...installHosts]).filter(host => {
            const target = resolveScopeTarget(resolvedRoot, scope, host);
            if (scope === 'project' && isManagedTargetLinkedOnly(target, resolvedRoot))
                return false;
            return Boolean(manifest.targets[resolve(target.skillsDir)])
                || (scope === 'project'
                    ? (hasEvolveSkillFiles(target.skillsDir, resolvedRoot) || resolve(target.skillsDir) === resolve(projectSkillsDir))
                    : hasEvolveSkillFiles(target.skillsDir));
        });
    const selectedHosts = hostList.length ? hostList : [...installHosts];
    const now = new Date().toISOString();
    const targetResults = selectedHosts.map(host => {
        const target = resolveScopeTarget(resolvedRoot, scope, host);
        const skillsDir = target.skillsDir;
        const targetKey = resolve(skillsDir);
        const existingRecord = manifest.targets[targetKey];
        if (scope === 'project' && isManagedLinkContainer(skillsDir, resolvedRoot, 'skills')) {
            return { host, skills_dir: skillsDir, installed: [], upgraded: [], kept: [...selected] };
        }
        validateInstallDirectory(target.installBase, skillsDir, 'Skills');
        mkdirSync(skillsDir, { recursive: true });
        const skillRecords = { ...(existingRecord?.skills ?? {}) };
        const installed = [];
        const upgraded = [];
        const kept = [];
        for (const name of selected) {
            const sourceDir = join(projectSkillsDir, name);
            const dest = join(skillsDir, name);
            if (scope === 'project' && isManagedLinkEntry(dest, resolvedRoot, 'skills')) {
                kept.push(name);
                continue;
            }
            const sourceHash = directorySha256(sourceDir);
            const sourceVer = skillVersion(sourceDir);
            const recordSource = shippedSet.has(name) && sourceHash === getBundleHash(name)
                ? 'bundle'
                : 'project_sync';
            if (resolve(sourceDir) === resolve(dest)) {
                kept.push(name);
                const expectedSource = recordSource === 'project_sync' ? 'project_sync' : undefined;
                if (!skillRecords[name]
                    || skillRecords[name].sha256 !== sourceHash
                    || skillRecords[name].version !== sourceVer
                    || skillRecords[name].source !== expectedSource) {
                    updateSkillRecord(skillRecords, name, sourceVer, sourceHash, now, recordSource);
                }
                continue;
            }
            const destInfo = lstatSync(dest, { throwIfNoEntry: false });
            if (destInfo?.isSymbolicLink())
                throw new InputError('Use a regular skill directory: ' + dest);
            const exists = Boolean(destInfo);
            const currentDiskHash = destInfo?.isDirectory() ? directorySha256(dest) : undefined;
            const isSameContent = Boolean(currentDiskHash && currentDiskHash === sourceHash);
            if (!exists || options.force || !isSameContent) {
                stageAndSyncDirectory({
                    parentDir: skillsDir,
                    stagePrefix: '.evolve-sync-',
                    itemName: name,
                    dest,
                    exists,
                    prepareStaged: staged => copyDirectoryAtomicContent(sourceDir, staged),
                });
                if (exists)
                    upgraded.push(name);
                else
                    installed.push(name);
                updateSkillRecord(skillRecords, name, sourceVer, sourceHash, now, recordSource);
            }
            else {
                kept.push(name);
                const expectedSource = recordSource === 'project_sync' ? 'project_sync' : undefined;
                if (!skillRecords[name]
                    || skillRecords[name].sha256 !== sourceHash
                    || skillRecords[name].source !== expectedSource) {
                    updateSkillRecord(skillRecords, name, sourceVer, currentDiskHash, now, recordSource);
                }
            }
        }
        if (!requested.length && resolve(skillsDir) === resolve(projectSkillsDir)) {
            for (const oldName of Object.keys(skillRecords)) {
                if (skillRecords[oldName]?.source === 'project_sync' && !available.includes(oldName) && !existsSync(join(skillsDir, oldName))) {
                    delete skillRecords[oldName];
                }
            }
        }
        const linkedOnly = scope === 'project' && isManagedTargetLinkedOnly(target, resolvedRoot);
        if (!linkedOnly || existingRecord || Object.keys(skillRecords).length > 0) {
            const preservedHost = existingRecord && existingRecord.host === null && !options.host ? null : host;
            manifest.targets[targetKey] = {
                scope,
                host: preservedHost,
                skills_dir: skillsDir,
                agents_dir: target.agentsDir,
                instructions: target.instructions,
                updated_at: now,
                package_version: bundlePackageVersion(),
                skills: skillRecords,
                ...(existingRecord?.agents ? { agents: existingRecord.agents } : {}),
            };
        }
        const labels = activeInstructionLabels(resolvedRoot, scope, target.instructions, linkedOnly ? [] : [target.skillsLabel]);
        if (labels.length > 0) {
            provisionInstructions(target.instructions, labels, target.installBase);
        }
        return { host, skills_dir: skillsDir, installed, upgraded, kept };
    });
    writeManifest(filePath, manifest);
    const refreshedLinks = scope === 'project' ? refreshManagedSkillLinksAfterUpdate(resolvedRoot) : null;
    return {
        status: 'synced',
        scope,
        source_dir: projectSkillsDir,
        skills: selected,
        manifest_path: filePath,
        targets: targetResults,
        ...(refreshedLinks ? { links: refreshedLinks } : {}),
    };
}
function detectScopeTargets(root, scope, hostFilter) {
    const manifest = readManifest(manifestPath(root, scope));
    const skillTargets = [];
    if (scope === 'project') {
        if (!hostFilter || hostFilter.includes('evolve')) {
            const evolveTarget = projectEvolveTarget(root);
            const recorded = Boolean(manifest.targets[resolve(evolveTarget.skillsDir)]);
            if (!isManagedTargetLinkedOnly(evolveTarget, root)
                && (recorded || hasEvolveSkillFiles(evolveTarget.skillsDir, root) || hasEvolveAgentFiles(evolveTarget.agentsDir, 'evolve', root))) {
                skillTargets.push(evolveTarget);
            }
        }
        if (!hostFilter) {
            const rootTarget = projectRootTarget(root);
            if (resolve(rootTarget.skillsDir) !== resolve(source)) {
                const recorded = Boolean(manifest.targets[resolve(rootTarget.skillsDir)]);
                if (!isManagedTargetLinkedOnly(rootTarget, root)
                    && (recorded || hasEvolveSkillFiles(rootTarget.skillsDir, root) || hasEvolveAgentFiles(rootTarget.agentsDir, undefined, root))) {
                    skillTargets.push(rootTarget);
                }
            }
        }
    }
    const hostsToCheck = hostFilter
        ? hostFilter.filter((host) => host !== 'evolve')
        : [...installHosts];
    for (const host of hostsToCheck) {
        const rawTarget = scopeAndHost(root, scope, host);
        const record = manifest.targets[resolve(rawTarget.skillsDir)];
        const target = scope === 'project' && host === 'agy' && !hostFilter && record?.host === null
            ? projectDefaultTarget(root)
            : rawTarget;
        if (scope === 'project' && isManagedTargetLinkedOnly(target, root))
            continue;
        const recorded = Boolean(record);
        const hasFiles = scope === 'project'
            ? (hasEvolveSkillFiles(target.skillsDir, root) || hasEvolveAgentFiles(target.agentsDir, target.host, root))
            : (hasEvolveSkillFiles(target.skillsDir) || hasEvolveAgentFiles(target.agentsDir, target.host));
        if (recorded || hasFiles) {
            skillTargets.push(target);
        }
    }
    const pluginHosts = [];
    for (const host of hostsToCheck) {
        const resolved = resolvePluginTarget(root, scope, host);
        const recorded = Boolean(manifest.plugins?.[resolve(resolved.pluginDir)]);
        if (recorded || hasPluginManifest(resolved.pluginDir)) {
            pluginHosts.push(host);
        }
    }
    return { skillTargets, pluginHosts };
}
/**
 * Auto-detect installed project and user Skill/Plugin targets and update them
 * non-interactively with `--upgrade --prune --yes` semantics, or quick-install
 * when no targets exist yet.
 */
export function updateWorkflow(root, options = {}) {
    const resolvedRoot = resolve(root);
    const requestedSkills = options.skill ?? [];
    const selectedSkills = selectSkills(shippedSkills(), requestedSkills);
    const requestedHosts = options.host === undefined
        ? undefined
        : parseInstallTargets(options.host, options.scope ?? 'project');
    const scopesToScan = options.scope ? [options.scope] : ['project', 'user'];
    const plan = new Map();
    for (const scope of scopesToScan) {
        const scopeHosts = scope === 'user' && requestedHosts
            ? requestedHosts.filter((host) => host !== 'evolve')
            : requestedHosts;
        const detected = detectScopeTargets(resolvedRoot, scope, scopeHosts);
        plan.set(scope, {
            skillTargets: options.plugin ? [] : detected.skillTargets,
            pluginHosts: detected.pluginHosts,
        });
    }
    const hasDetectedTargets = [...plan.values()].some(entry => entry.skillTargets.length > 0 || entry.pluginHosts.length > 0);
    const mode = hasDetectedTargets ? 'detected' : 'quick_install';
    if (options.scope) {
        const entry = plan.get(options.scope);
        if (requestedHosts) {
            for (const host of requestedHosts) {
                if (options.plugin) {
                    if (host !== 'evolve' && !entry.pluginHosts.includes(host))
                        entry.pluginHosts.push(host);
                }
                else if (!entry.skillTargets.some(item => item.host === host) && (host === 'evolve' || !entry.pluginHosts.includes(host))) {
                    entry.skillTargets.push(resolveScopeTarget(resolvedRoot, options.scope, host));
                }
            }
        }
        else if (entry.skillTargets.length === 0 && entry.pluginHosts.length === 0) {
            if (options.plugin) {
                entry.pluginHosts.push(...installHosts);
            }
            else if (options.scope === 'user') {
                entry.skillTargets.push(...installHosts.map(host => scopeAndHost(resolvedRoot, 'user', host)));
            }
            else {
                entry.skillTargets.push(projectDefaultTarget(resolvedRoot));
            }
        }
    }
    else if (requestedHosts && !hasDetectedTargets) {
        const hasEvolve = requestedHosts.includes('evolve');
        const projectDetected = resolve(resolvedRoot) !== resolve(bundle) ? detectScopeTargets(resolvedRoot, 'project') : undefined;
        const targetScope = hasEvolve
            || (projectDetected && (projectDetected.skillTargets.length > 0 || projectDetected.pluginHosts.length > 0))
            ? 'project'
            : 'user';
        const entry = plan.get(targetScope);
        if (options.plugin)
            entry.pluginHosts.push(...requestedHosts.filter((host) => host !== 'evolve'));
        else
            entry.skillTargets.push(...requestedHosts.map(host => resolveScopeTarget(resolvedRoot, targetScope, host)));
    }
    else if (!hasDetectedTargets) {
        const entry = plan.get('user');
        if (options.plugin)
            entry.pluginHosts.push(...installHosts);
        else
            entry.skillTargets.push(...installHosts.map(host => scopeAndHost(resolvedRoot, 'user', host)));
    }
    const skillTargetResults = [];
    const pluginTargetResults = [];
    for (const scope of scopesToScan) {
        const entry = plan.get(scope);
        if (!entry)
            continue;
        if (entry.skillTargets.length > 0) {
            const results = applySkillTargets(resolvedRoot, scope, entry.skillTargets, requestedSkills, {
                upgrade: true,
                prune: true,
                force: options.force,
            });
            for (const { skillsLabel: _label, installBase: _base, targetObj: _target, ...item } of results) {
                skillTargetResults.push({ scope, ...item });
            }
        }
        if (entry.pluginHosts.length > 0) {
            const { filePath, targetResults } = applyPluginTargets(resolvedRoot, scope, entry.pluginHosts, selectedSkills, {
                upgrade: true,
                force: options.force,
                preserveExistingSkills: requestedSkills.length > 0 && !options.force,
            });
            for (const item of targetResults) {
                pluginTargetResults.push({ scope, manifest_path: filePath, ...item });
            }
        }
    }
    const touchedProjectSource = skillTargetResults.some(item => item.scope === 'project' && (item.host === 'evolve' || item.host === undefined)) || (!options.plugin && (!options.scope || options.scope === 'project') && resolve(join(resolvedRoot, 'skills')) === resolve(source));
    const refreshedLinks = touchedProjectSource ? refreshManagedSkillLinksAfterUpdate(resolvedRoot) : null;
    const touchedScopes = scopesToScan.filter(scope => {
        const entry = plan.get(scope);
        return Boolean(entry && (entry.skillTargets.length > 0 || entry.pluginHosts.length > 0));
    });
    const warnings = [...new Set([
            ...skillTargetResults.flatMap(item => item.warnings),
            ...pluginTargetResults.map(item => item.warning).filter((item) => Boolean(item)),
        ])];
    return {
        status: 'updated',
        mode,
        bundle_version: bundlePackageVersion(),
        cli_upgrade: 'To upgrade the evolve CLI binary itself, run: npm install -g self-evolving-workflow@latest',
        scopes: touchedScopes,
        skills: {
            targets: skillTargetResults,
            installed: [...new Set(skillTargetResults.flatMap(item => item.installed))],
            upgraded: [...new Set(skillTargetResults.flatMap(item => item.upgraded))],
            kept: [...new Set(skillTargetResults.flatMap(item => item.kept))],
            preserved: [...new Set(skillTargetResults.flatMap(item => item.preserved))],
            pruned: [...new Set(skillTargetResults.flatMap(item => item.pruned))],
            agents: summarizeAgentResults(skillTargetResults),
        },
        plugins: {
            targets: pluginTargetResults,
            installed: pluginTargetResults.filter(item => item.action_status === 'installed').map(item => `${item.scope}:${item.host}`),
            upgraded: pluginTargetResults.filter(item => item.action_status === 'upgraded').map(item => `${item.scope}:${item.host}`),
            kept: pluginTargetResults.filter(item => item.action_status === 'kept').map(item => `${item.scope}:${item.host}`),
            preserved: pluginTargetResults
                .filter(item => item.action_status === 'kept' && item.preserved)
                .map(item => `${item.scope}:${item.host}`),
        },
        ...(warnings.length ? { warnings } : {}),
        ...(refreshedLinks ? { links: refreshedLinks } : {}),
    };
}
