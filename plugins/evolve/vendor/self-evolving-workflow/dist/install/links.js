import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, rmSync, symlinkSync, unlinkSync, } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { InputError, RM_RETRY_OPTIONS, renameWithRetry, sha256Hex } from '../common.js';
import { directorySha256, hasNestedSymlink } from './fs-sync.js';
import { isPathTracked, isRegularDirectory, listActiveWorktreeRoots, listTrackedFilesUnder, normalizePathForCompare, readManagedExcludes, readManifestHashes, readRepoPrefs, readWorktreeState, readWorktreeStateFast, realPathSafe, recordedManifestHash, resolveGitPaths, toPosix, tryResolveGitPaths, writeManagedExcludes, writeRepoPrefs, writeWorktreeState, } from './link-git.js';
import { manageSkillLinkHooksWithPaths } from './link-hooks.js';
import { applyHostSkillsManifest, hasManagedManifestInWorktree, otherWorktreeUsesManifestExclude, removeHostSkillsManifest, statusHostSkillsManifest, } from './link-manifest.js';
const hardlinkDrawbackNote = [
    'Windows blocked creating file symlinks for .evolve/agents/*.md (EPERM; requires Developer Mode or admin privileges).',
    'Skipped agents (skills remain linked via junctions).',
    'Enable Windows Developer Mode, or re-run with `--agent-fallback hardlink` to use NTFS hardlinks.',
    'Hardlink drawbacks: atomic updates (`evolve update` / `git pull` / editor save-rename) detach hardlinks into stale copies until re-linked; hardlinks look like regular files and cannot cross drives.',
].join(' ');
export const linkHostTargets = {
    agy: { skills: '.agents/skills', skillsManifest: '.agents/skills.json', agents: '.agents/agents' },
    claude: { skills: '.claude/skills', agents: '.claude/agents' },
    codex: {
        skills: '.codex/skills',
        agentsNote: 'Codex agents require .toml files; skipped linking .evolve/agents (.md). Run `evolve skill install --scope user --host codex --yes` for Codex agents.',
    },
};
const managedManifestPaths = new Set(Object.values(linkHostTargets)
    .map(cfg => cfg.skillsManifest)
    .filter((item) => Boolean(item)));
export const linkHosts = Object.keys(linkHostTargets);
export const linkHelp = [
    'Usage:',
    `  evolve skill link [apply|status|remove] [--host <${linkHosts.join('|')}|all>] [--mode entries|dir] [--agent-fallback skip|hardlink] [--all-worktrees] [--if-configured] [--install-hook] [--quiet] [--root <project>]`,
    '  evolve skill link hook [install|status|remove] [--root <project>]',
    '',
    '  apply   Create per-entry local links (default: --mode entries) to .evolve/skills (and .evolve/agents) and update .git/info/exclude',
    '  status  Inspect local host links, detached hardlinks, and .git/info/exclude entries',
    '  remove  Remove managed local host links and clean .git/info/exclude (alias: unlink)',
    '  hook    Manage optional local Git post-checkout/post-merge hooks for automatic multi-worktree link sync',
].join('\n');
export function parseLinkHosts(value) {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'all')
        return [...linkHosts];
    const selected = normalized.split(',').map(item => item.trim()).filter(Boolean);
    if (!selected.length || selected.some(host => !linkHosts.includes(host))) {
        throw new InputError(`Choose ${linkHosts.join(', ')} or all`);
    }
    return linkHosts.filter(host => selected.includes(host));
}
function sameRealTarget(linkAbs, sourceAbs) {
    try {
        return normalizePathForCompare(realpathSync.native(linkAbs)) === normalizePathForCompare(realpathSync.native(sourceAbs));
    }
    catch {
        try {
            const raw = readlinkSync(linkAbs);
            const resolvedLink = isAbsolute(raw) ? raw : resolve(dirname(linkAbs), raw);
            return normalizePathForCompare(realPathSafe(resolvedLink)) === normalizePathForCompare(realPathSafe(sourceAbs));
        }
        catch {
            return false;
        }
    }
}
function resolveLinkTargetAbs(linkAbs) {
    try {
        return realpathSync.native(linkAbs);
    }
    catch {
        try {
            const raw = readlinkSync(linkAbs);
            const resolved = isAbsolute(raw) ? resolve(raw) : resolve(dirname(linkAbs), raw);
            return realPathSafe(resolved);
        }
        catch {
            return null;
        }
    }
}
function sameInode(a, b) {
    try {
        const left = lstatSync(a, { bigint: true });
        const right = lstatSync(b, { bigint: true });
        if (left.isSymbolicLink() || right.isSymbolicLink())
            return false;
        if (!left.isFile() || !right.isFile())
            return false;
        return left.dev === right.dev && left.ino === right.ino && left.nlink > 1n;
    }
    catch {
        return false;
    }
}
function removeSymlinkOnly(linkAbs) {
    const info = lstatSync(linkAbs, { throwIfNoEntry: false });
    if (!info?.isSymbolicLink()) {
        throw new InputError('Refusing to remove non-symlink path: ' + linkAbs);
    }
    try {
        unlinkSync(linkAbs);
    }
    catch (error) {
        const code = error.code;
        if (process.platform === 'win32' && (code === 'EPERM' || code === 'EISDIR')) {
            rmdirSync(linkAbs);
            return;
        }
        throw error;
    }
}
function createDirectoryLink(sourceAbs, destAbs) {
    mkdirSync(dirname(destAbs), { recursive: true });
    if (process.platform === 'win32') {
        symlinkSync(resolve(sourceAbs), destAbs, 'junction');
        return 'junction';
    }
    symlinkSync(relative(dirname(destAbs), sourceAbs), destAbs, 'dir');
    return 'symlink';
}
function createFileLink(sourceAbs, destAbs, fallback) {
    mkdirSync(dirname(destAbs), { recursive: true });
    const target = process.platform === 'win32'
        ? resolve(sourceAbs)
        : relative(dirname(destAbs), sourceAbs);
    try {
        symlinkSync(target, destAbs, 'file');
        return { linkType: 'symlink' };
    }
    catch (error) {
        const code = error.code;
        const isWinPerm = process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES');
        if (!isWinPerm)
            throw error;
        if (fallback !== 'hardlink') {
            return { skippedReason: 'eperm', detail: hardlinkDrawbackNote };
        }
        try {
            linkSync(resolve(sourceAbs), destAbs);
            return { linkType: 'hardlink' };
        }
        catch (hardlinkError) {
            const hCode = hardlinkError.code;
            const message = hardlinkError instanceof Error ? hardlinkError.message : String(hardlinkError);
            return {
                skippedReason: 'hardlink_error',
                detail: `Failed to create NTFS hardlink (${hCode ?? 'ERROR'}): ${message}`,
            };
        }
    }
}
function resolveSources(root) {
    if (isRegularDirectory(join(root, '.evolve', 'skills'))) {
        return {
            skills: '.evolve/skills',
            agents: isRegularDirectory(join(root, '.evolve', 'agents')) ? '.evolve/agents' : null,
        };
    }
    if (isRegularDirectory(join(root, 'skills'))) {
        return {
            skills: 'skills',
            agents: isRegularDirectory(join(root, 'agents')) ? 'agents' : null,
        };
    }
    return {
        skills: null,
        agents: isRegularDirectory(join(root, '.evolve', 'agents')) ? '.evolve/agents' : null,
    };
}
function expectedTargetFor(kind, sources) {
    return kind === 'skills' ? (sources.skills ?? '.evolve/skills') : (sources.agents ?? '.evolve/agents');
}
function candidateSourceDirs(root, kind, sources) {
    const rels = kind === 'skills'
        ? [sources.skills, '.evolve/skills', 'skills']
        : [sources.agents, '.evolve/agents', 'agents'];
    return [...new Set(rels.filter((item) => Boolean(item)))].map(rel => join(root, rel));
}
function isManagedContainerTarget(linkAbs, root, kind, sources) {
    return candidateSourceDirs(root, kind, sources).some(candidate => sameRealTarget(linkAbs, candidate));
}
function isUnderDirectory(targetAbs, dirAbs) {
    const normTarget = normalizePathForCompare(targetAbs);
    const normDir = normalizePathForCompare(dirAbs);
    const sep = process.platform === 'win32' ? '\\' : '/';
    const prefix = normDir.endsWith('\\') || normDir.endsWith('/') ? normDir : normDir + sep;
    return normTarget.startsWith(prefix);
}
function isManagedEntrySymlink(entryAbs, root, kind, sources) {
    const info = lstatSync(entryAbs, { throwIfNoEntry: false });
    if (!info?.isSymbolicLink())
        return false;
    const resolved = resolveLinkTargetAbs(entryAbs);
    if (!resolved)
        return false;
    return candidateSourceDirs(root, kind, sources).some(sourceDir => {
        const realSource = realPathSafe(sourceDir);
        return isUnderDirectory(resolved, sourceDir) || isUnderDirectory(resolved, realSource);
    });
}
function listLinkableSkills(sourceAbs) {
    if (!existsSync(sourceAbs))
        return [];
    return readdirSync(sourceAbs, { withFileTypes: true })
        .filter(entry => !entry.isSymbolicLink()
        && entry.isDirectory()
        && !entry.name.startsWith('.')
        && existsSync(join(sourceAbs, entry.name, 'SKILL.md')))
        .map(entry => entry.name)
        .sort((a, b) => a.localeCompare(b, 'en'));
}
function listLinkableAgents(sourceAbs) {
    if (!existsSync(sourceAbs))
        return [];
    return readdirSync(sourceAbs, { withFileTypes: true })
        .filter(entry => !entry.isSymbolicLink()
        && entry.isFile()
        && !entry.name.startsWith('.')
        && entry.name.endsWith('.md'))
        .map(entry => entry.name)
        .sort((a, b) => a.localeCompare(b, 'en'));
}
function otherWorktreeUsesPattern(otherWorktrees, excludePattern) {
    if (!otherWorktrees.length)
        return false;
    const relPath = excludePattern.replace(/^\/+/, '');
    if (managedManifestPaths.has(relPath)) {
        return otherWorktreeUsesManifestExclude(otherWorktrees, relPath);
    }
    const parts = relPath.split('/');
    const kind = parts[1] === 'agents' ? 'agents' : 'skills';
    for (const wtRoot of otherWorktrees) {
        const candidateAbs = join(wtRoot, relPath);
        const info = lstatSync(candidateAbs, { throwIfNoEntry: false });
        if (!info)
            continue;
        const sources = resolveSources(wtRoot);
        if (info.isSymbolicLink()) {
            if (isManagedContainerTarget(candidateAbs, wtRoot, kind, sources) || isManagedEntrySymlink(candidateAbs, wtRoot, kind, sources)) {
                return true;
            }
        }
        else if (kind === 'agents' && info.isFile()) {
            const wtState = readWorktreeStateFast(wtRoot);
            if (wtState.hardlinks[relPath])
                return true;
            const fileName = parts.at(-1);
            for (const srcDir of candidateSourceDirs(wtRoot, 'agents', sources)) {
                if (sameInode(candidateAbs, join(srcDir, fileName)))
                    return true;
            }
        }
    }
    return false;
}
function otherWorktreeHasHostLinks(otherWorktrees, host) {
    return otherWorktrees.some(wtRoot => hasManagedLinksInHost(wtRoot, host));
}
function deleteExcludeIfUnused(getOtherWorktrees, nextExcludes, pattern) {
    if (!nextExcludes.has(pattern))
        return;
    if (!otherWorktreeUsesPattern(getOtherWorktrees(), pattern)) {
        nextExcludes.delete(pattern);
    }
}
function safeUnlinkHardlink(destAbs, sourceAbs) {
    if (sourceAbs && normalizePathForCompare(destAbs) === normalizePathForCompare(sourceAbs)) {
        throw new InputError(`Refusing to remove source file: ${destAbs}`);
    }
    const info = lstatSync(destAbs, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink() || !info.isFile()) {
        throw new InputError(`Refusing to unlink non-regular file: ${destAbs}`);
    }
    unlinkSync(destAbs);
}
function replaceLeftoverWithLink(destAbs, createFn) {
    const backup = join(dirname(destAbs), `.evolve-leftover-${process.pid}-${randomUUID().slice(0, 8)}.bak`);
    renameWithRetry(destAbs, backup);
    try {
        const created = createFn();
        if (!created.ok) {
            renameWithRetry(backup, destAbs);
            return created;
        }
        rmSync(backup, { recursive: true, force: true, ...RM_RETRY_OPTIONS });
        return created;
    }
    catch (error) {
        if (!existsSync(destAbs) && existsSync(backup)) {
            renameWithRetry(backup, destAbs);
        }
        throw error;
    }
}
function maybeRemoveEmptyUntrackedDir(root, relDir) {
    const abs = join(root, relDir);
    if (!isRegularDirectory(abs))
        return;
    if (readdirSync(abs).length > 0)
        return;
    if (listTrackedFilesUnder(root, relDir).size > 0)
        return;
    try {
        rmdirSync(abs);
    }
    catch {
        // 忽略竞态删除。
    }
}
function applyDirModeContainer(ctx, pair) {
    const { host, kind, containerRel, containerAbs, sourceRel, targetDirRel, containerExclude } = pair;
    if (!sourceRel) {
        ctx.entries.push({
            host, kind, link_path: containerRel, target_path: targetDirRel,
            status: 'skipped', detail: `Source directory ${targetDirRel} does not exist`,
        });
        return;
    }
    const sourceAbs = join(ctx.root, sourceRel);
    if (listTrackedFilesUnder(ctx.root, containerRel).size > 0) {
        throw new InputError(`Refusing to link over Git-tracked path: ${containerRel}`);
    }
    const containerInfo = lstatSync(containerAbs, { throwIfNoEntry: false });
    if (containerInfo) {
        if (containerInfo.isSymbolicLink() && sameRealTarget(containerAbs, sourceAbs)) {
            ctx.nextExcludes.add(containerExclude);
            ctx.markExcludesDirty();
            ctx.appliedHosts.add(host);
            ctx.entries.push({
                host, kind, link_path: containerRel, target_path: sourceRel, status: 'kept',
                link_type: process.platform === 'win32' ? 'junction' : 'symlink',
            });
            return;
        }
        throw new InputError(`Target path already exists and is not a link to ${sourceRel}: ${containerRel}`);
    }
    const linkType = createDirectoryLink(sourceAbs, containerAbs);
    ctx.nextExcludes.add(containerExclude);
    ctx.markExcludesDirty();
    ctx.appliedHosts.add(host);
    ctx.entries.push({ host, kind, link_path: containerRel, target_path: sourceRel, status: 'linked', link_type: linkType });
}
/** 处理历史目录级软链与异常文件；返回 true 表示当前容器已处理完毕，无需进入逐项遍历。 */
function handleContainerNonDir(ctx, pair, action, containerInfo) {
    const { host, kind, containerRel, containerAbs, targetDirRel, containerExclude } = pair;
    if (containerInfo?.isSymbolicLink()) {
        const managedContainer = isManagedContainerTarget(containerAbs, ctx.root, kind, ctx.sources);
        if (action === 'status') {
            ctx.entries.push(managedContainer
                ? {
                    host, kind, link_path: containerRel, target_path: targetDirRel, status: 'linked',
                    link_type: process.platform === 'win32' ? 'junction' : 'symlink',
                    detail: 'Legacy directory link; run `evolve skill link` to migrate to entries mode',
                }
                : {
                    host, kind, link_path: containerRel, target_path: targetDirRel, status: 'conflict',
                    detail: 'Symlink points to a different target',
                });
            return true;
        }
        if (action === 'remove') {
            if (managedContainer) {
                removeSymlinkOnly(containerAbs);
                deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, containerExclude);
                ctx.markExcludesDirty();
                ctx.removedHosts.add(host);
                ctx.entries.push({
                    host, kind, link_path: containerRel, target_path: targetDirRel, status: 'removed',
                    link_type: process.platform === 'win32' ? 'junction' : 'symlink',
                });
            }
            else {
                ctx.entries.push({
                    host, kind, link_path: containerRel, target_path: targetDirRel, status: 'conflict',
                    detail: 'Symlink points elsewhere; left untouched',
                });
            }
            return true;
        }
        if (!managedContainer) {
            ctx.entries.push({
                host, kind, link_path: containerRel, target_path: targetDirRel, status: 'conflict',
                detail: 'Target directory is a symlink pointing elsewhere; left untouched',
            });
            ctx.warnings.push(`Skipped ${containerRel}: symlink points elsewhere.`);
            return true;
        }
        // 无损迁移：先拆旧目录级软链再按子项重建。
        removeSymlinkOnly(containerAbs);
        deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, containerExclude);
        ctx.markExcludesDirty();
        return false;
    }
    if (containerInfo && !containerInfo.isDirectory()) {
        ctx.entries.push({
            host, kind, link_path: containerRel, target_path: targetDirRel, status: 'conflict',
            detail: 'Regular non-directory file exists at target directory path',
        });
        if (action === 'apply')
            ctx.warnings.push(`Skipped ${containerRel}: regular non-directory path exists.`);
        return true;
    }
    return false;
}
function statusContainerEntries(ctx, pair, containerExists, sourceAbs, sourceNames) {
    const { host, kind, containerRel, containerAbs, targetDirRel } = pair;
    const sourceNameSet = new Set(sourceNames);
    if (!containerExists) {
        if (!sourceNames.length) {
            ctx.entries.push({ host, kind, link_path: containerRel, target_path: targetDirRel, status: 'missing' });
        }
        else {
            for (const name of sourceNames) {
                ctx.entries.push({ host, kind, link_path: `${containerRel}/${name}`, target_path: `${targetDirRel}/${name}`, status: 'missing' });
            }
        }
        return;
    }
    for (const name of sourceNames) {
        const entryRel = `${containerRel}/${name}`;
        const entryAbs = join(containerAbs, name);
        const itemSourceRel = `${targetDirRel}/${name}`;
        const itemSourceAbs = sourceAbs ? join(sourceAbs, name) : join(ctx.root, itemSourceRel);
        const itemInfo = lstatSync(entryAbs, { throwIfNoEntry: false });
        if (!itemInfo) {
            ctx.entries.push({ host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'missing' });
        }
        else if (itemInfo.isSymbolicLink() && sameRealTarget(entryAbs, itemSourceAbs)) {
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'linked',
                link_type: kind === 'skills' && process.platform === 'win32' ? 'junction' : 'symlink',
            });
        }
        else if (kind === 'agents' && sameInode(entryAbs, itemSourceAbs)) {
            ctx.entries.push({ host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'linked', link_type: 'hardlink' });
        }
        else if (kind === 'agents' && ctx.worktreeState.hardlinks[entryRel] && itemInfo.isFile()) {
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'detached', link_type: 'hardlink',
                detail: 'Hardlink detached from source (e.g. after update or git pull); run `evolve skill link` to refresh',
            });
        }
        else {
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'conflict',
                detail: itemInfo.isSymbolicLink() ? 'Points to a different target' : 'Regular path already exists',
            });
        }
    }
    for (const diskEntry of readdirSync(containerAbs, { withFileTypes: true })) {
        if (sourceNameSet.has(diskEntry.name))
            continue;
        const entryRel = `${containerRel}/${diskEntry.name}`;
        const entryAbs = join(containerAbs, diskEntry.name);
        if (isManagedEntrySymlink(entryAbs, ctx.root, kind, ctx.sources)) {
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: `${targetDirRel}/${diskEntry.name}`, status: 'detached',
                link_type: kind === 'skills' && process.platform === 'win32' ? 'junction' : 'symlink',
                detail: 'Dangling managed link (source removed); run `evolve skill link` to prune',
            });
        }
        else if (kind === 'agents' && ctx.worktreeState.hardlinks[entryRel]) {
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: ctx.worktreeState.hardlinks[entryRel].target,
                status: 'detached', link_type: 'hardlink',
                detail: 'Orphaned managed hardlink (source removed); run `evolve skill link` to prune',
            });
        }
    }
}
function removeContainerEntries(ctx, pair, containerExists, sourceAbs) {
    const { host, kind, containerRel, containerAbs, targetDirRel, containerExclude } = pair;
    if (!containerExists) {
        deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, containerExclude);
        for (const pattern of [...ctx.nextExcludes]) {
            if (pattern.startsWith(`${containerExclude}/`))
                deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, pattern);
        }
        for (const key of Object.keys(ctx.worktreeState.hardlinks)) {
            if (key.startsWith(`${containerRel}/`)) {
                delete ctx.worktreeState.hardlinks[key];
                ctx.markStateDirty();
            }
        }
        ctx.markExcludesDirty();
        ctx.removedHosts.add(host);
        ctx.entries.push({ host, kind, link_path: containerRel, target_path: targetDirRel, status: 'missing' });
        return;
    }
    let removedCount = 0;
    const diskEntries = readdirSync(containerAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const diskEntry of diskEntries) {
        const entryRel = `${containerRel}/${diskEntry.name}`;
        const entryAbs = join(containerAbs, diskEntry.name);
        const entryExclude = `/${entryRel}`;
        const itemSourceRel = `${targetDirRel}/${diskEntry.name}`;
        const itemSourceAbs = sourceAbs ? join(sourceAbs, diskEntry.name) : null;
        if (diskEntry.isSymbolicLink() && isManagedEntrySymlink(entryAbs, ctx.root, kind, ctx.sources)) {
            removeSymlinkOnly(entryAbs);
            deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, entryExclude);
            ctx.markExcludesDirty();
            removedCount += 1;
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'removed',
                link_type: kind === 'skills' && process.platform === 'win32' ? 'junction' : 'symlink',
            });
            continue;
        }
        if (kind === 'agents' && !diskEntry.isSymbolicLink() && diskEntry.isFile()) {
            const matchingActiveSource = candidateSourceDirs(ctx.root, 'agents', ctx.sources)
                .map(dir => join(dir, diskEntry.name))
                .find(src => sameInode(entryAbs, src));
            const recorded = ctx.worktreeState.hardlinks[entryRel];
            if (matchingActiveSource) {
                safeUnlinkHardlink(entryAbs, matchingActiveSource);
                delete ctx.worktreeState.hardlinks[entryRel];
                ctx.markStateDirty();
                deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, entryExclude);
                ctx.markExcludesDirty();
                removedCount += 1;
                ctx.entries.push({ host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'removed', link_type: 'hardlink' });
                continue;
            }
            if (recorded) {
                const diskHash = sha256Hex(readFileSync(entryAbs));
                if (diskHash === recorded.sha256) {
                    safeUnlinkHardlink(entryAbs, itemSourceAbs);
                    delete ctx.worktreeState.hardlinks[entryRel];
                    ctx.markStateDirty();
                    deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, entryExclude);
                    ctx.markExcludesDirty();
                    removedCount += 1;
                    ctx.entries.push({ host, kind, link_path: entryRel, target_path: recorded.target, status: 'removed', link_type: 'hardlink' });
                }
                else {
                    ctx.entries.push({
                        host, kind, link_path: entryRel, target_path: recorded.target, status: 'conflict', link_type: 'hardlink',
                        detail: 'Detached hardlink was modified locally; left untouched',
                    });
                }
            }
        }
    }
    deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, containerExclude);
    for (const pattern of [...ctx.nextExcludes]) {
        if (pattern.startsWith(`${containerExclude}/`) && !lstatSync(join(ctx.root, pattern.slice(1)), { throwIfNoEntry: false })) {
            deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, pattern);
            ctx.markExcludesDirty();
        }
    }
    for (const key of Object.keys(ctx.worktreeState.hardlinks)) {
        if (key.startsWith(`${containerRel}/`) && !existsSync(join(ctx.root, key))) {
            delete ctx.worktreeState.hardlinks[key];
            ctx.markStateDirty();
        }
    }
    maybeRemoveEmptyUntrackedDir(ctx.root, containerRel);
    ctx.removedHosts.add(host);
    if (removedCount === 0 && !ctx.entries.some(e => e.host === host && e.kind === kind)) {
        ctx.entries.push({ host, kind, link_path: containerRel, target_path: targetDirRel, status: 'missing' });
    }
}
function pruneDanglingManagedEntries(ctx, pair, sourceRel, sourceNameSet) {
    const { host, kind, containerRel, containerAbs } = pair;
    if (!existsSync(containerAbs) || !isRegularDirectory(containerAbs))
        return;
    for (const diskEntry of readdirSync(containerAbs, { withFileTypes: true })) {
        if (sourceNameSet.has(diskEntry.name))
            continue;
        const entryRel = `${containerRel}/${diskEntry.name}`;
        const entryAbs = join(containerAbs, diskEntry.name);
        const entryExclude = `/${entryRel}`;
        if (diskEntry.isSymbolicLink() && isManagedEntrySymlink(entryAbs, ctx.root, kind, ctx.sources)) {
            removeSymlinkOnly(entryAbs);
            deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, entryExclude);
            ctx.markExcludesDirty();
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: `${sourceRel}/${diskEntry.name}`, status: 'pruned',
                link_type: kind === 'skills' && process.platform === 'win32' ? 'junction' : 'symlink',
                detail: 'Removed dangling managed link',
            });
        }
        else if (kind === 'agents' && ctx.worktreeState.hardlinks[entryRel] && !diskEntry.isSymbolicLink() && diskEntry.isFile()) {
            const recorded = ctx.worktreeState.hardlinks[entryRel];
            if (sha256Hex(readFileSync(entryAbs)) === recorded.sha256) {
                safeUnlinkHardlink(entryAbs, null);
                delete ctx.worktreeState.hardlinks[entryRel];
                ctx.markStateDirty();
                deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, entryExclude);
                ctx.markExcludesDirty();
                ctx.entries.push({
                    host, kind, link_path: entryRel, target_path: recorded.target, status: 'pruned',
                    link_type: 'hardlink', detail: 'Removed orphaned managed hardlink',
                });
            }
        }
    }
}
function applySingleEntry(ctx, pair, name, sourceAbs, sourceRel, trackedFiles, state) {
    const { host, kind, containerRel, containerAbs, hostFallback } = pair;
    const entryRel = `${containerRel}/${name}`;
    const entryAbs = join(containerAbs, name);
    const itemSourceRel = `${sourceRel}/${name}`;
    const itemSourceAbs = join(sourceAbs, name);
    const entryExclude = `/${entryRel}`;
    if (isPathTracked(trackedFiles, entryRel)) {
        ctx.entries.push({
            host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'conflict',
            detail: `Refusing to link over Git-tracked path: ${entryRel}`,
        });
        ctx.warnings.push(`Refusing to link over Git-tracked path: ${entryRel}`);
        return;
    }
    const itemInfo = lstatSync(entryAbs, { throwIfNoEntry: false });
    if (itemInfo) {
        if (itemInfo.isSymbolicLink() && sameRealTarget(entryAbs, itemSourceAbs)) {
            ctx.nextExcludes.add(entryExclude);
            ctx.markExcludesDirty();
            state.anyActive = true;
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'kept',
                link_type: kind === 'skills' && process.platform === 'win32' ? 'junction' : 'symlink',
            });
            return;
        }
        if (kind === 'agents' && sameInode(entryAbs, itemSourceAbs)) {
            ctx.worktreeState.hardlinks[entryRel] = {
                target: itemSourceRel,
                sha256: sha256Hex(readFileSync(itemSourceAbs)),
                host,
                kind: 'agents',
                created_at: ctx.worktreeState.hardlinks[entryRel]?.created_at ?? new Date().toISOString(),
            };
            ctx.markStateDirty();
            ctx.nextExcludes.add(entryExclude);
            ctx.markExcludesDirty();
            state.anyActive = true;
            ctx.entries.push({ host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'kept', link_type: 'hardlink' });
            return;
        }
        if (itemInfo.isSymbolicLink()) {
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'conflict',
                detail: 'Existing symlink points elsewhere; left untouched',
            });
            ctx.warnings.push(`Conflict at ${entryRel}: existing symlink points elsewhere.`);
            return;
        }
        const samePhysicalPath = (() => {
            try {
                return normalizePathForCompare(realpathSync(entryAbs)) === normalizePathForCompare(realpathSync(itemSourceAbs));
            }
            catch {
                return false;
            }
        })();
        if (samePhysicalPath) {
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'conflict',
                detail: 'Target resolves to the source path itself',
            });
            return;
        }
        if (kind === 'skills') {
            if (!itemInfo.isDirectory() || hasNestedSymlink(entryAbs)) {
                ctx.entries.push({
                    host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'conflict',
                    detail: itemInfo.isDirectory() ? 'Existing directory contains symlinks; left untouched' : 'Existing non-directory path; left untouched',
                });
                ctx.warnings.push(`Conflict at ${entryRel}: existing path left untouched.`);
                return;
            }
            const diskHash = directorySha256(entryAbs);
            const sourceHash = directorySha256(itemSourceAbs);
            const manifestHash = recordedManifestHash(ctx.manifest, containerAbs, 'skills', name);
            if (diskHash !== sourceHash && (!manifestHash || diskHash !== manifestHash)) {
                ctx.entries.push({
                    host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'conflict',
                    detail: 'Existing unmanaged directory with different content; left untouched',
                });
                ctx.warnings.push(`Conflict at ${entryRel}: existing unmanaged skill with different content.`);
                return;
            }
            const replaced = replaceLeftoverWithLink(entryAbs, () => ({ ok: true, linkType: createDirectoryLink(itemSourceAbs, entryAbs) }));
            if (replaced.ok) {
                ctx.nextExcludes.add(entryExclude);
                ctx.markExcludesDirty();
                state.anyActive = true;
                ctx.entries.push({
                    host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'replaced',
                    link_type: replaced.linkType, replaced_leftover: true,
                    detail: diskHash === sourceHash ? 'Replaced identical untracked leftover with link' : 'Replaced unmodified manifest-tracked leftover with link',
                });
            }
            return;
        }
        if (!itemInfo.isFile()) {
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'conflict',
                detail: 'Existing non-file path; left untouched',
            });
            ctx.warnings.push(`Conflict at ${entryRel}: existing non-file path.`);
            return;
        }
        const diskHash = sha256Hex(readFileSync(entryAbs));
        const sourceHash = sha256Hex(readFileSync(itemSourceAbs));
        const manifestHash = recordedManifestHash(ctx.manifest, containerAbs, 'agents', name);
        const detachedRecord = ctx.worktreeState.hardlinks[entryRel];
        const matchesDetached = Boolean(detachedRecord && diskHash === detachedRecord.sha256);
        const matchesSource = diskHash === sourceHash;
        const matchesManifest = Boolean(manifestHash && diskHash === manifestHash);
        if (!matchesDetached && !matchesSource && !matchesManifest) {
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'conflict',
                detail: detachedRecord ? 'Detached hardlink was modified locally; left untouched' : 'Existing unmanaged agent file with different content; left untouched',
            });
            ctx.warnings.push(`Conflict at ${entryRel}: existing modified agent file left untouched.`);
            return;
        }
        const replaced = replaceLeftoverWithLink(entryAbs, () => {
            const res = createFileLink(itemSourceAbs, entryAbs, hostFallback);
            if ('linkType' in res)
                return { ok: true, linkType: res.linkType };
            return { ok: false, detail: res.detail, skippedReason: res.skippedReason };
        });
        if (replaced.ok) {
            if (replaced.linkType === 'hardlink') {
                ctx.worktreeState.hardlinks[entryRel] = {
                    target: itemSourceRel, sha256: sourceHash, host, kind: 'agents', created_at: new Date().toISOString(),
                };
                ctx.markStateDirty();
            }
            else if (ctx.worktreeState.hardlinks[entryRel]) {
                delete ctx.worktreeState.hardlinks[entryRel];
                ctx.markStateDirty();
            }
            ctx.nextExcludes.add(entryExclude);
            ctx.markExcludesDirty();
            state.anyActive = true;
            ctx.entries.push({
                host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'replaced',
                link_type: replaced.linkType, replaced_leftover: true,
                detail: matchesDetached ? 'Rebuilt detached hardlink' : 'Replaced unmodified untracked leftover with link',
            });
        }
        else {
            if (replaced.skippedReason === 'eperm' && !state.epermWarned) {
                state.epermWarned = true;
                ctx.warnings.push(replaced.detail);
            }
            else if (replaced.skippedReason === 'hardlink_error') {
                ctx.warnings.push(replaced.detail);
            }
            ctx.entries.push({ host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'skipped', detail: replaced.detail });
        }
        return;
    }
    if (kind === 'skills') {
        const linkType = createDirectoryLink(itemSourceAbs, entryAbs);
        ctx.nextExcludes.add(entryExclude);
        ctx.markExcludesDirty();
        state.anyActive = true;
        ctx.entries.push({ host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'linked', link_type: linkType });
        return;
    }
    const created = createFileLink(itemSourceAbs, entryAbs, hostFallback);
    if ('linkType' in created) {
        if (created.linkType === 'hardlink') {
            ctx.worktreeState.hardlinks[entryRel] = {
                target: itemSourceRel, sha256: sha256Hex(readFileSync(itemSourceAbs)), host, kind: 'agents', created_at: new Date().toISOString(),
            };
            ctx.markStateDirty();
        }
        ctx.nextExcludes.add(entryExclude);
        ctx.markExcludesDirty();
        state.anyActive = true;
        ctx.entries.push({ host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'linked', link_type: created.linkType });
        return;
    }
    if (created.skippedReason === 'eperm') {
        if (!state.epermWarned) {
            state.epermWarned = true;
            ctx.warnings.push(created.detail);
        }
        ctx.entries.push({ host, kind, link_path: containerRel, target_path: sourceRel, status: 'skipped', detail: created.detail });
        state.abortOnEperm = true;
        return;
    }
    ctx.warnings.push(created.detail);
    ctx.entries.push({ host, kind, link_path: entryRel, target_path: itemSourceRel, status: 'skipped', detail: created.detail });
}
function manageSkillLinksSingleWorktree(gitPaths, action, options, preloadedWorktrees) {
    const { root, gitDir, gitCommonDir, excludePath } = gitPaths;
    const sources = resolveSources(root);
    const existingPrefs = readRepoPrefs(gitCommonDir, linkHosts);
    const worktreeState = readWorktreeState(gitDir);
    let stateDirty = false;
    let excludesDirty = false;
    let cachedOtherWorktrees;
    const getOtherWorktrees = () => {
        if (cachedOtherWorktrees !== undefined)
            return cachedOtherWorktrees;
        const selfNorm = normalizePathForCompare(root);
        const all = preloadedWorktrees ?? listActiveWorktreeRoots(root);
        cachedOtherWorktrees = all.filter(wt => normalizePathForCompare(wt) !== selfNorm);
        return cachedOtherWorktrees;
    };
    let selectedHosts;
    if (options.host) {
        selectedHosts = parseLinkHosts(options.host);
    }
    else if (action === 'status') {
        selectedHosts = [...linkHosts];
    }
    else if (existingPrefs?.hosts.length) {
        selectedHosts = [...existingPrefs.hosts];
    }
    else if (options.ifConfigured) {
        return {
            schema_version: 'evolve-skill-link/1.0',
            action,
            mode: options.mode ?? existingPrefs?.mode ?? 'entries',
            root,
            source_skills: sources.skills,
            source_agents: sources.agents,
            exclude_path: excludePath,
            excluded: readManagedExcludes(excludePath),
            entries: [],
            warnings: [],
        };
    }
    else {
        throw new InputError(`Specify --host <${linkHosts.join('|')}|all> for evolve skill link ${action}`);
    }
    const effectiveModes = new Map();
    const effectiveFallbacks = new Map();
    for (const host of selectedHosts) {
        effectiveModes.set(host, options.mode ?? existingPrefs?.host_modes?.[host] ?? existingPrefs?.mode ?? 'entries');
        effectiveFallbacks.set(host, options.agentFallback ?? existingPrefs?.agent_fallback[host] ?? 'skip');
    }
    const summaryMode = options.mode
        ?? (selectedHosts.length === 1 ? effectiveModes.get(selectedHosts[0]) : undefined)
        ?? existingPrefs?.mode
        ?? 'entries';
    if (action === 'apply' && !sources.skills) {
        if (options.ifConfigured) {
            return {
                schema_version: 'evolve-skill-link/1.0',
                action,
                mode: summaryMode,
                root,
                source_skills: null,
                source_agents: sources.agents,
                exclude_path: excludePath,
                excluded: readManagedExcludes(excludePath),
                entries: [],
                warnings: ['No .evolve/skills or skills directory found in this worktree; skipped link sync.'],
            };
        }
        throw new InputError('No .evolve/skills or skills directory found. Run `evolve skill install --scope project --host evolve --yes` first.');
    }
    const nextExcludes = new Set(readManagedExcludes(excludePath));
    const ctx = {
        root,
        sources,
        worktreeState,
        nextExcludes,
        manifest: action === 'apply' ? readManifestHashes(root) : null,
        getOtherWorktrees,
        entries: [],
        warnings: [],
        appliedHosts: new Set(),
        removedHosts: new Set(),
        markExcludesDirty: () => { excludesDirty = true; },
        markStateDirty: () => { stateDirty = true; },
    };
    try {
        for (const host of selectedHosts) {
            const config = linkHostTargets[host];
            const hostMode = effectiveModes.get(host) ?? 'entries';
            const hostFallback = effectiveFallbacks.get(host) ?? 'skip';
            const pairs = [{
                    host,
                    kind: 'skills',
                    containerRel: config.skills,
                    containerAbs: join(root, config.skills),
                    sourceRel: sources.skills,
                    targetDirRel: expectedTargetFor('skills', sources),
                    containerExclude: `/${config.skills}`,
                    hostFallback,
                }];
            if (config.agents) {
                pairs.push({
                    host,
                    kind: 'agents',
                    containerRel: config.agents,
                    containerAbs: join(root, config.agents),
                    sourceRel: sources.agents,
                    targetDirRel: expectedTargetFor('agents', sources),
                    containerExclude: `/${config.agents}`,
                    hostFallback,
                });
            }
            else if (config.agentsNote && (action === 'apply' || sources.agents)) {
                ctx.warnings.push(config.agentsNote);
                ctx.entries.push({
                    host,
                    kind: 'agents',
                    link_path: '.codex/agents',
                    target_path: expectedTargetFor('agents', sources),
                    status: 'skipped',
                    detail: config.agentsNote,
                });
            }
            for (const pair of pairs) {
                const skillsManifest = pair.kind === 'skills' ? config.skillsManifest : undefined;
                const dropExclude = (pattern) => deleteExcludeIfUnused(ctx.getOtherWorktrees, ctx.nextExcludes, pattern);
                if (hostMode === 'dir' && action === 'apply') {
                    applyDirModeContainer(ctx, pair);
                    if (skillsManifest)
                        removeHostSkillsManifest(ctx, host, skillsManifest, dropExclude, false);
                    continue;
                }
                const containerInfo = lstatSync(pair.containerAbs, { throwIfNoEntry: false });
                const isManagedLegacyContainer = Boolean(containerInfo?.isSymbolicLink() && isManagedContainerTarget(pair.containerAbs, root, pair.kind, sources));
                if (handleContainerNonDir(ctx, pair, action, containerInfo)) {
                    if (skillsManifest) {
                        if (action === 'remove') {
                            removeHostSkillsManifest(ctx, host, skillsManifest, dropExclude, !isManagedLegacyContainer);
                        }
                        else if (action === 'apply' && pair.sourceRel) {
                            applyHostSkillsManifest(ctx, host, skillsManifest, pair.sourceRel, dropExclude);
                        }
                        else if (action === 'status' && !isManagedLegacyContainer) {
                            statusHostSkillsManifest(ctx, host, skillsManifest, pair.targetDirRel);
                        }
                    }
                    continue;
                }
                const sourceAbs = pair.sourceRel ? join(root, pair.sourceRel) : null;
                const sourceNames = sourceAbs
                    ? (pair.kind === 'skills' ? listLinkableSkills(sourceAbs) : listLinkableAgents(sourceAbs))
                    : [];
                const sourceNameSet = new Set(sourceNames);
                if (action === 'status') {
                    statusContainerEntries(ctx, pair, Boolean(containerInfo), sourceAbs, sourceNames);
                    if (skillsManifest)
                        statusHostSkillsManifest(ctx, host, skillsManifest, pair.targetDirRel);
                    continue;
                }
                if (action === 'remove') {
                    removeContainerEntries(ctx, pair, Boolean(containerInfo), sourceAbs);
                    if (skillsManifest)
                        removeHostSkillsManifest(ctx, host, skillsManifest, dropExclude);
                    continue;
                }
                if (!pair.sourceRel || !sourceAbs) {
                    ctx.entries.push({
                        host,
                        kind: pair.kind,
                        link_path: pair.containerRel,
                        target_path: pair.targetDirRel,
                        status: 'skipped',
                        detail: `Source directory ${pair.targetDirRel} does not exist`,
                    });
                    continue;
                }
                pruneDanglingManagedEntries(ctx, pair, pair.sourceRel, sourceNameSet);
                const trackedFiles = listTrackedFilesUnder(root, pair.containerRel);
                const entryState = { epermWarned: false, anyActive: false, abortOnEperm: false };
                for (const name of sourceNames) {
                    applySingleEntry(ctx, pair, name, sourceAbs, pair.sourceRel, trackedFiles, entryState);
                    if (entryState.abortOnEperm)
                        break;
                }
                if (entryState.anyActive)
                    ctx.appliedHosts.add(host);
                if (skillsManifest)
                    applyHostSkillsManifest(ctx, host, skillsManifest, pair.sourceRel, dropExclude);
            }
        }
    }
    finally {
        if (action !== 'status' && stateDirty) {
            writeWorktreeState(gitDir, worktreeState);
        }
        if (action !== 'status' && excludesDirty) {
            writeManagedExcludes(excludePath, [...nextExcludes]);
        }
    }
    if (action === 'apply' && ctx.appliedHosts.size > 0) {
        const mergedHosts = [...new Set([...(existingPrefs?.hosts ?? []), ...ctx.appliedHosts])];
        const mergedHostModes = { ...(existingPrefs?.host_modes ?? {}) };
        for (const existingHost of existingPrefs?.hosts ?? []) {
            mergedHostModes[existingHost] ??= existingPrefs?.mode ?? 'entries';
        }
        for (const host of ctx.appliedHosts) {
            mergedHostModes[host] = effectiveModes.get(host) ?? 'entries';
        }
        const mergedFallbacks = { ...(existingPrefs?.agent_fallback ?? {}) };
        for (const host of ctx.appliedHosts) {
            mergedFallbacks[host] = effectiveFallbacks.get(host) ?? mergedFallbacks[host] ?? 'skip';
        }
        writeRepoPrefs(gitCommonDir, {
            schema_version: 'evolve-link-prefs/1.0',
            hosts: mergedHosts,
            mode: options.mode ?? existingPrefs?.mode ?? summaryMode,
            host_modes: mergedHostModes,
            agent_fallback: mergedFallbacks,
            updated_at: new Date().toISOString(),
        });
    }
    else if (action === 'remove' && ctx.removedHosts.size > 0 && existingPrefs) {
        const remainingHosts = existingPrefs.hosts.filter(host => !ctx.removedHosts.has(host) || otherWorktreeHasHostLinks(getOtherWorktrees(), host));
        const nextModes = { ...(existingPrefs.host_modes ?? {}) };
        const nextFallbacks = { ...existingPrefs.agent_fallback };
        for (const host of ctx.removedHosts) {
            if (!remainingHosts.includes(host)) {
                delete nextModes[host];
                delete nextFallbacks[host];
            }
        }
        writeRepoPrefs(gitCommonDir, {
            schema_version: 'evolve-link-prefs/1.0',
            hosts: remainingHosts,
            mode: existingPrefs.mode,
            ...(Object.keys(nextModes).length ? { host_modes: nextModes } : {}),
            agent_fallback: nextFallbacks,
            updated_at: new Date().toISOString(),
        });
    }
    const result = {
        schema_version: 'evolve-skill-link/1.0',
        action,
        mode: summaryMode,
        root,
        source_skills: sources.skills,
        source_agents: sources.agents,
        exclude_path: excludePath,
        excluded: readManagedExcludes(excludePath),
        entries: ctx.entries,
        warnings: ctx.warnings,
    };
    if (action === 'apply' && options.installHook) {
        result.hook = manageSkillLinkHooksWithPaths(gitPaths, 'install');
        if (result.hook.warnings.length) {
            result.warnings.push(...result.hook.warnings);
        }
    }
    return result;
}
/** 管理当前（或全部活跃 worktree）中 `.evolve/` 到各宿主目录的受管软链接与 `.git/info/exclude`。 */
export function manageSkillLinks(cwd, action = 'apply', options = {}) {
    const gitPaths = resolveGitPaths(cwd);
    const preloadedWorktrees = options.allWorktrees ? listActiveWorktreeRoots(gitPaths.root) : undefined;
    const primary = manageSkillLinksSingleWorktree(gitPaths, action, options, preloadedWorktrees);
    if (options.allWorktrees && preloadedWorktrees) {
        const selfNorm = normalizePathForCompare(gitPaths.root);
        const others = preloadedWorktrees.filter(wt => normalizePathForCompare(wt) !== selfNorm);
        const results = [];
        for (const wtRoot of others) {
            const wtPaths = resolveGitPaths(wtRoot);
            results.push(manageSkillLinksSingleWorktree(wtPaths, action, {
                ...options,
                allWorktrees: false,
                installHook: false,
                ifConfigured: action === 'apply' ? true : options.ifConfigured,
            }, preloadedWorktrees));
        }
        primary.worktrees = results;
    }
    return primary;
}
export function isManagedLinkContainer(dirAbs, root, kind) {
    const info = lstatSync(dirAbs, { throwIfNoEntry: false });
    if (!info?.isSymbolicLink())
        return false;
    return isManagedContainerTarget(dirAbs, root, kind, resolveSources(root));
}
export function isManagedLinkEntry(entryAbs, root, kind) {
    const info = lstatSync(entryAbs, { throwIfNoEntry: false });
    if (!info)
        return false;
    const sources = resolveSources(root);
    if (info.isSymbolicLink()) {
        return isManagedEntrySymlink(entryAbs, root, kind, sources);
    }
    if (kind === 'agents' && info.isFile()) {
        const fileName = entryAbs.split(/[\\/]/).pop() ?? '';
        for (const srcDir of candidateSourceDirs(root, 'agents', sources)) {
            if (sameInode(entryAbs, join(srcDir, fileName)))
                return true;
        }
        const wtState = readWorktreeStateFast(root);
        const rel = toPosix(relative(root, entryAbs));
        if (wtState.hardlinks[rel])
            return true;
    }
    return false;
}
export function hasManagedLinksInHost(root, host) {
    const config = linkHostTargets[host];
    if (config.skillsManifest && hasManagedManifestInWorktree(root, config.skillsManifest))
        return true;
    const skillsAbs = join(root, config.skills);
    if (isManagedLinkContainer(skillsAbs, root, 'skills'))
        return true;
    if (isRegularDirectory(skillsAbs)) {
        for (const entry of readdirSync(skillsAbs, { withFileTypes: true })) {
            if (isManagedLinkEntry(join(skillsAbs, entry.name), root, 'skills'))
                return true;
        }
    }
    if (config.agents) {
        const agentsAbs = join(root, config.agents);
        if (isManagedLinkContainer(agentsAbs, root, 'agents'))
            return true;
        if (isRegularDirectory(agentsAbs)) {
            for (const entry of readdirSync(agentsAbs, { withFileTypes: true })) {
                if (isManagedLinkEntry(join(agentsAbs, entry.name), root, 'agents'))
                    return true;
            }
        }
    }
    return false;
}
function errorSkillLinkResult(gitPaths, action, mode, error) {
    const sources = resolveSources(gitPaths.root);
    const message = error instanceof Error ? error.message : String(error);
    return {
        schema_version: 'evolve-skill-link/1.0',
        action,
        mode,
        root: gitPaths.root,
        source_skills: sources.skills,
        source_agents: sources.agents,
        exclude_path: gitPaths.excludePath,
        excluded: readManagedExcludes(gitPaths.excludePath),
        entries: [],
        warnings: [message],
    };
}
/** 为新创建的 worktree 按仓库共享偏好自动补齐受管链接；异常转为告警返回而非静默吞掉。 */
export function syncConfiguredSkillLinks(cwd) {
    const gitPaths = tryResolveGitPaths(cwd);
    if (!gitPaths)
        return null;
    const prefs = readRepoPrefs(gitPaths.gitCommonDir, linkHosts);
    if (!prefs?.hosts.length)
        return null;
    try {
        return manageSkillLinksSingleWorktree(gitPaths, 'apply', { ifConfigured: true, quiet: true });
    }
    catch (error) {
        return errorSkillLinkResult(gitPaths, 'apply', prefs.mode, error);
    }
}
/** 在 `evolve update` 或 `evolve skill sync` 更新项目源布局后，按各自保存的模式自动刷新已激活的受管宿主链接（含其余活跃 worktree 及已安装的本机 Git Hook）。 */
export function refreshManagedSkillLinksAfterUpdate(root) {
    const gitPaths = tryResolveGitPaths(root);
    if (!gitPaths)
        return null;
    const sources = resolveSources(gitPaths.root);
    if (!sources.skills)
        return null;
    const prefs = readRepoPrefs(gitPaths.gitCommonDir, linkHosts);
    const activeHosts = linkHosts.filter(host => hasManagedLinksInHost(gitPaths.root, host));
    if (!activeHosts.length)
        return null;
    const hasLegacyOnly = !prefs && activeHosts.every(host => isManagedLinkContainer(join(gitPaths.root, linkHostTargets[host].skills), gitPaths.root, 'skills'));
    if (hasLegacyOnly)
        return null;
    const allWorktrees = listActiveWorktreeRoots(gitPaths.root);
    let primary;
    try {
        primary = manageSkillLinksSingleWorktree(gitPaths, 'apply', {
            host: activeHosts.join(','),
            quiet: true,
        }, allWorktrees);
    }
    catch (error) {
        return errorSkillLinkResult(gitPaths, 'apply', prefs?.mode ?? 'entries', error);
    }
    const selfNorm = normalizePathForCompare(gitPaths.root);
    const otherWorktrees = allWorktrees.filter(wt => normalizePathForCompare(wt) !== selfNorm);
    const worktreeResults = [];
    for (const wtRoot of otherWorktrees) {
        const wtHosts = linkHosts.filter(host => hasManagedLinksInHost(wtRoot, host));
        if (!wtHosts.length || !resolveSources(wtRoot).skills)
            continue;
        try {
            const wtPaths = resolveGitPaths(wtRoot);
            worktreeResults.push(manageSkillLinksSingleWorktree(wtPaths, 'apply', {
                host: wtHosts.join(','),
                quiet: true,
            }, allWorktrees));
        }
        catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            primary.warnings.push(`Skipped refreshing worktree ${wtRoot}: ${msg}`);
        }
    }
    if (worktreeResults.length > 0) {
        primary.worktrees = worktreeResults;
    }
    if (prefs) {
        const hookStatus = manageSkillLinkHooksWithPaths(gitPaths, 'status');
        if (!hookStatus.custom_hooks_path && hookStatus.hooks.some(h => h.status === 'installed')) {
            const hookResult = manageSkillLinkHooksWithPaths(gitPaths, 'install');
            if (hookResult.hooks.some(h => h.status === 'installed')) {
                primary.hook = hookResult;
            }
        }
    }
    return primary;
}
