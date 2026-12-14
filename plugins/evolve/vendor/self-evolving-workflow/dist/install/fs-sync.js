import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { InputError, RM_RETRY_OPTIONS, renameWithRetry, stripBom, writeJsonAtomic } from '../common.js';
import { realPathSafe, resolveGitDirFast } from './link-git.js';
import { INSTALL_MANIFEST_VERSION, bundlePackageVersion, } from './targets.js';
export function directorySha256(rootDir) {
    const hash = createHash('sha256');
    const walk = (dir, prefix) => {
        const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            const full = join(dir, entry.name);
            const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isSymbolicLink())
                continue;
            if (entry.isDirectory()) {
                hash.update(`dir:${rel}\n`);
                walk(full, rel);
            }
            else if (entry.isFile()) {
                hash.update(`file:${rel}\n`);
                hash.update(readFileSync(full));
            }
        }
    };
    walk(rootDir, '');
    return hash.digest('hex');
}
/** 检测目录树内是否包含任意符号链接。 */
export function hasNestedSymlink(rootDir) {
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            const info = lstatSync(full);
            if (info.isSymbolicLink())
                return true;
            if (info.isDirectory() && walk(full))
                return true;
        }
        return false;
    };
    return walk(rootDir);
}
/** 递归校验源目录树不含符号链接，避免将未校验软链复制进宿主安装目录。 */
export function assertTreeHasNoSymlinks(rootDir) {
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            const info = lstatSync(full);
            if (info.isSymbolicLink()) {
                throw new InputError(`Symbolic links are not allowed inside Skill packages: ${full}`);
            }
            if (info.isDirectory())
                walk(full);
        }
    };
    walk(rootDir);
}
/** 对比两个目录树的相对文件哈希，列出新增、删除或变更的相对路径。 */
export function listChangedFiles(bundleDir, diskDir) {
    const collect = (rootDir) => {
        const map = new Map();
        const walk = (dir, prefix) => {
            for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
                if (entry.isSymbolicLink())
                    continue;
                const full = join(dir, entry.name);
                const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
                if (entry.isDirectory())
                    walk(full, rel);
                else if (entry.isFile())
                    map.set(rel, createHash('sha256').update(readFileSync(full)).digest('hex'));
            }
        };
        if (existsSync(rootDir))
            walk(rootDir, '');
        return map;
    };
    const a = collect(bundleDir);
    const b = collect(diskDir);
    const changed = new Set();
    for (const [k, v] of a)
        if (b.get(k) !== v)
            changed.add(k);
    for (const k of b.keys())
        if (!a.has(k))
            changed.add(k);
    return [...changed].sort();
}
export function explicitSkillVersion(skillDir, warnings) {
    const entry = join(skillDir, 'SKILL.md');
    if (!existsSync(entry))
        return undefined;
    const text = stripBom(readFileSync(entry, 'utf8'));
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    if (!match)
        return undefined;
    try {
        const parsed = parseYaml(match[1]);
        if (typeof parsed?.version === 'string' && parsed.version.trim())
            return parsed.version.trim();
        if (typeof parsed?.version === 'number')
            return String(parsed.version);
    }
    catch (error) {
        const msg = `Invalid SKILL.md frontmatter version in ${entry}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
        warnings?.push(msg);
    }
    return undefined;
}
export function skillVersion(skillDir, warnings) {
    return explicitSkillVersion(skillDir, warnings) ?? bundlePackageVersion();
}
export function readManifestWithError(path) {
    if (!existsSync(path))
        return { manifest: { schema_version: INSTALL_MANIFEST_VERSION, targets: {} } };
    try {
        const parsed = JSON.parse(stripBom(readFileSync(path, 'utf8')));
        if (parsed.schema_version === INSTALL_MANIFEST_VERSION && parsed.targets && typeof parsed.targets === 'object' && !Array.isArray(parsed.targets)) {
            return {
                manifest: {
                    schema_version: INSTALL_MANIFEST_VERSION,
                    targets: parsed.targets,
                    ...(parsed.plugins && typeof parsed.plugins === 'object' && !Array.isArray(parsed.plugins) ? { plugins: parsed.plugins } : {}),
                },
            };
        }
        return {
            manifest: { schema_version: INSTALL_MANIFEST_VERSION, targets: {} },
            manifestError: `Unsupported install manifest schema in ${path}`,
        };
    }
    catch (error) {
        return {
            manifest: { schema_version: INSTALL_MANIFEST_VERSION, targets: {} },
            manifestError: `Corrupt install manifest ${path}: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
}
export function readManifest(path) {
    return readManifestWithError(path).manifest;
}
export function writeManifest(path, manifest) {
    writeJsonAtomic(path, manifest);
}
/** 无条件校验安装父目录链和真实解析路径均不包含软链越界。 */
export function validateInstallDirectory(base, targetDir, label = 'Skills') {
    const root = resolve(base);
    const resolvedTarget = resolve(targetDir);
    if (root === resolvedTarget)
        return;
    const rel = relative(root, resolvedTarget);
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) {
        throw new InputError(`${label} directory must be inside the installation root`);
    }
    let current = root;
    for (const part of rel.split(sep)) {
        current = join(current, part);
        const info = lstatSync(current, { throwIfNoEntry: false });
        if (info && (info.isSymbolicLink() || !info.isDirectory())) {
            throw new InputError('Use regular installation directories: ' + current);
        }
    }
    if (existsSync(resolvedTarget)) {
        const actual = relative(realpathSync(root), realpathSync(resolvedTarget));
        if (!actual || isAbsolute(actual) || actual === '..' || actual.startsWith('..' + sep)) {
            throw new InputError(`${label} directory must be inside the installation root`);
        }
    }
}
/** Windows 下当目标目录被运行中的子进程（如 MCP Server）占用 CWD 导致 rename EBUSY 时，原地镜像同步内容并清理过期条目。 */
function syncDirectoryInPlace(staged, dest) {
    mkdirSync(dest, { recursive: true });
    const stagedNames = new Set();
    for (const entry of readdirSync(staged, { withFileTypes: true })) {
        if (entry.isSymbolicLink())
            continue;
        stagedNames.add(entry.name);
        const srcPath = join(staged, entry.name);
        const dstPath = join(dest, entry.name);
        if (entry.isDirectory()) {
            const dstInfo = lstatSync(dstPath, { throwIfNoEntry: false });
            if (dstInfo && (!dstInfo.isDirectory() || dstInfo.isSymbolicLink())) {
                rmSync(dstPath, { recursive: true, force: true, ...RM_RETRY_OPTIONS });
            }
            syncDirectoryInPlace(srcPath, dstPath);
        }
        else if (entry.isFile()) {
            const dstInfo = lstatSync(dstPath, { throwIfNoEntry: false });
            if (dstInfo && (dstInfo.isDirectory() || dstInfo.isSymbolicLink())) {
                rmSync(dstPath, { recursive: true, force: true, ...RM_RETRY_OPTIONS });
            }
            writeFileSync(dstPath, readFileSync(srcPath));
        }
    }
    for (const entry of readdirSync(dest, { withFileTypes: true })) {
        if (stagedNames.has(entry.name))
            continue;
        rmSync(join(dest, entry.name), { recursive: true, force: true, ...RM_RETRY_OPTIONS });
    }
}
/** 将备份放在独立同级路径而非会被 `finally` 清理的 `stage` 目录内，确保回滚失败时原目录仍可恢复。 */
export function replacePathAtomic(staged, dest, backup = false) {
    if (!backup) {
        renameWithRetry(staged, dest);
        return;
    }
    const backupPath = `${dest}.evolve-backup-${process.pid}-${randomUUID().slice(0, 6)}`;
    try {
        renameWithRetry(dest, backupPath);
    }
    catch (error) {
        const code = error?.code;
        const destInfo = lstatSync(dest, { throwIfNoEntry: false });
        const stagedInfo = lstatSync(staged, { throwIfNoEntry: false });
        if ((code === 'EBUSY' || code === 'EPERM') && destInfo?.isDirectory() && !destInfo.isSymbolicLink() && stagedInfo?.isDirectory()) {
            syncDirectoryInPlace(staged, dest);
            return;
        }
        throw error;
    }
    try {
        renameWithRetry(staged, dest);
    }
    catch (error) {
        if (!existsSync(dest) && existsSync(backupPath)) {
            renameWithRetry(backupPath, dest);
        }
        throw error;
    }
    rmSync(backupPath, { recursive: true, force: true, ...RM_RETRY_OPTIONS });
}
export function stageAndSyncDirectory(options) {
    const stage = mkdtempSync(join(options.parentDir, options.stagePrefix));
    try {
        const staged = join(stage, options.itemName);
        options.prepareStaged(staged);
        replacePathAtomic(staged, options.dest, options.exists);
    }
    finally {
        if (dirname(stage) === options.parentDir) {
            rmSync(stage, { recursive: true, force: true, ...RM_RETRY_OPTIONS });
        }
    }
}
export function updateSkillRecord(records, name, version, sha256, now, source) {
    const prev = records[name];
    records[name] = {
        version,
        sha256,
        installed_at: prev?.installed_at ?? now,
        updated_at: now,
        ...(source === 'project_sync' ? { source } : {}),
    };
}
export function isSha256Hex(value) {
    return Boolean(value && /^[a-f0-9]{64}$/i.test(value));
}
function parseSemverTriple(value) {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value.trim());
    if (!match)
        return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}
/** 比较标准三段语义化版本；非标准格式视为相等以免误判。 */
export function compareSemver(a, b) {
    const pa = parseSemverTriple(a);
    const pb = parseSemverTriple(b);
    if (!pa || !pb)
        return 0;
    for (let i = 0; i < 3; i += 1) {
        if (pa[i] > pb[i])
            return 1;
        if (pa[i] < pb[i])
            return -1;
    }
    return 0;
}
const learningMarkerPattern = /<!--\s*evolve:learning:(?:[a-f0-9]{20}|index)\s*-->/;
/** 递归检测 Skill 目录树内是否包含本地 Evolve learning 标记或 `references/learnings/` 文档。 */
export function hasLocalLearnings(skillDir) {
    const walk = (dir) => {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return false;
        }
        for (const entry of entries) {
            if (entry.isSymbolicLink())
                continue;
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === 'learnings' && dir.replaceAll('\\', '/').endsWith('/references')) {
                    return true;
                }
                if (walk(full))
                    return true;
            }
            else if (entry.isFile() && entry.name === 'SKILL.md') {
                try {
                    if (learningMarkerPattern.test(readFileSync(full, 'utf8')))
                        return true;
                }
                catch {
                    // 忽略不可读文件。
                }
            }
        }
        return false;
    };
    return existsSync(skillDir) && walk(skillDir);
}
/** 收集当前 HEAD 上已应用且未回滚的 Skill replay 涉及的相对文件路径。 */
export function loadAppliedReplayFiles(projectRoot) {
    const touched = new Set();
    const gitDir = resolveGitDirFast(projectRoot);
    if (!gitDir)
        return touched;
    const replayDir = join(gitDir, 'evolve-replay');
    if (!existsSync(replayDir))
        return touched;
    let files;
    try {
        files = readdirSync(replayDir).filter(name => name.endsWith('.json'));
    }
    catch {
        return touched;
    }
    if (!files.length)
        return touched;
    const gitSucceeds = (args) => {
        try {
            execFileSync('git', args, { cwd: projectRoot, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
            return true;
        }
        catch {
            return false;
        }
    };
    const gitDiffNonEmpty = (base, targetFiles) => {
        try {
            return execFileSync('git', ['diff', '--name-only', base, 'HEAD', '--', ...targetFiles], {
                cwd: projectRoot,
                encoding: 'utf8',
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim().length > 0;
        }
        catch {
            return false;
        }
    };
    for (const file of files) {
        try {
            const parsed = JSON.parse(stripBom(readFileSync(join(replayDir, file), 'utf8')));
            if (typeof parsed.base !== 'string' || typeof parsed.candidate !== 'string' || !Array.isArray(parsed.files)) {
                continue;
            }
            const receiptFiles = parsed.files.filter((item) => typeof item === 'string' && Boolean(item));
            if (!receiptFiles.length)
                continue;
            if (gitSucceeds(['merge-base', '--is-ancestor', parsed.candidate, 'HEAD']) && gitDiffNonEmpty(parsed.base, receiptFiles)) {
                for (const rel of receiptFiles)
                    touched.add(rel.replaceAll('\\', '/'));
            }
        }
        catch {
            // 忽略损坏的回执文件。
        }
    }
    return touched;
}
export function skillHasAppliedReplay(dest, projectRoot, appliedReplayFiles) {
    if (!appliedReplayFiles.size)
        return false;
    const rel = relative(realPathSafe(projectRoot), realPathSafe(dest)).replaceAll('\\', '/');
    if (!rel || rel.startsWith('../') || rel === '..')
        return false;
    const prefix = `${rel}/`;
    for (const file of appliedReplayFiles) {
        if (file === rel || file.startsWith(prefix))
            return true;
    }
    return false;
}
/**
 * 识别已安装内置 Skill 是否存在本地自进化或三方分歧，防止 `evolve update` 无警告覆盖：
 * 1) 来自 `evolve skill sync` 的项目覆盖（`source === 'project_sync'`）
 * 2) 包含本地 `<!-- evolve:learning:... -->` 块或 `references/learnings/`
 * 3) 已应用且未回滚的 `evolve skill apply` Git replay 变更
 * 4) 本地 frontmatter 语义版本高于当前内置包版本
 * 5) 跨 CLI 升级的三方哈希分歧（上次基线与当前内置包不同，且磁盘也已偏离上次基线）
 */
export function detectLocalSkillEvolution(input) {
    if (input.diskHash === input.bundleHash)
        return undefined;
    if (input.tracked?.source === 'project_sync') {
        return 'Synced as local project Skill via evolve skill sync';
    }
    if (hasLocalLearnings(input.dest) && !hasLocalLearnings(input.sourceDir)) {
        return 'Contains local Evolve learnings';
    }
    if (input.hasAppliedReplay) {
        return 'Modified by an applied Skill replay commit';
    }
    const diskVersion = explicitSkillVersion(input.dest);
    const bundleVersion = explicitSkillVersion(input.sourceDir);
    if (diskVersion && bundleVersion && compareSemver(diskVersion, bundleVersion) > 0) {
        return `Local Skill version (${diskVersion}) exceeds bundled version (${bundleVersion})`;
    }
    if (input.tracked
        && isSha256Hex(input.tracked.sha256)
        && input.tracked.sha256 !== input.bundleHash
        && input.diskHash !== input.tracked.sha256) {
        return 'Modified locally relative to installed bundle baseline (3-way divergence)';
    }
    return undefined;
}
export function copyDirectoryAtomicContent(sourceDir, staged) {
    assertTreeHasNoSymlinks(sourceDir);
    cpSync(sourceDir, staged, { recursive: true, force: false, errorOnExist: true });
}
