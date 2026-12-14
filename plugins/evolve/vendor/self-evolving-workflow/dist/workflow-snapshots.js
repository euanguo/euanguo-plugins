import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evolvePath, InputError, stripBom } from './common.js';
const hash = (value) => createHash('sha256').update(value).digest('hex');
export const snapshotRevision = /^snapshot:([a-f0-9]{64})$/;
const bundleSkills = fileURLToPath(new URL('../skills/', import.meta.url));
export function skillBindingMode(root) {
    const path = evolvePath(root, 'config.json');
    if (!existsSync(path))
        return 'auto';
    let parsed;
    try {
        parsed = JSON.parse(stripBom(readFileSync(path, 'utf8')));
    }
    catch (error) {
        throw new InputError(`Invalid Skill source project configuration: ${error instanceof Error ? error.message : String(error)}`);
    }
    const mode = parsed?.workflowSkillSource ?? 'auto';
    if (mode !== 'auto' && mode !== 'local' && mode !== 'git') {
        throw new InputError('workflowSkillSource must be auto, local or git');
    }
    return mode;
}
export function localSkillRoots(root, projectRoots) {
    return [...new Set([
            ...projectRoots.map(path => resolve(root, path)),
            join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'skills'),
            join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'skills'),
            join(homedir(), '.agents', 'skills'),
            join(homedir(), '.gemini', 'config', 'skills'),
            bundleSkills,
        ])];
}
function safeFile(path) {
    if (!path || /[\\:\u0000-\u001f]/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..')) {
        throw new InputError('Invalid snapshot path: ' + path);
    }
    return path;
}
export function snapshotSkill(root, source) {
    const files = {};
    let size = 0;
    const visit = (directory, prefix = '') => {
        for (const entry of readdirSync(directory).sort()) {
            const name = safeFile(prefix + entry);
            const path = join(directory, entry);
            const stat = lstatSync(path);
            if (stat.isSymbolicLink())
                throw new InputError('Skill snapshot cannot include symbolic links: ' + name);
            if (stat.isDirectory())
                visit(path, name + '/');
            else if (stat.isFile()) {
                const bytes = readFileSync(path);
                size += bytes.length;
                if (size > 32 * 1024 * 1024 || Object.keys(files).length >= 10000)
                    throw new InputError('Skill snapshot exceeds size limit');
                files[name] = bytes.toString('base64');
            }
            else
                throw new InputError('Skill snapshot requires regular files: ' + name);
        }
    };
    visit(realpathSync(source));
    const manifest = JSON.stringify({ schema: 1, files });
    const digest = hash(manifest);
    const parent = evolvePath(root, 'skill-snapshots');
    const target = join(parent, digest);
    mkdirSync(parent, { recursive: true });
    if (!existsSync(target)) {
        const stage = mkdtempSync(join(parent, '.stage-'));
        try {
            for (const [path, data] of Object.entries(files)) {
                const destination = join(stage, 'package', path);
                mkdirSync(dirname(destination), { recursive: true });
                writeFileSync(destination, Buffer.from(data, 'base64'));
            }
            writeFileSync(join(stage, 'manifest.json'), manifest);
            try {
                renameSync(stage, target);
            }
            catch (error) {
                if (!existsSync(target))
                    throw error;
            }
        }
        finally {
            rmSync(stage, { recursive: true, force: true });
        }
    }
    const packagePath = relative(resolve(root), join(target, 'package')).replaceAll('\\', '/');
    const revision = 'snapshot:' + digest;
    // 复用快照也要校验，不能静默覆盖已绑定 Run 的损坏依赖。
    readSnapshotFile(root, revision, packagePath + '/SKILL.md');
    return { packagePath, revision, digest };
}
export function readSnapshotFile(root, revision, path) {
    const digest = snapshotRevision.exec(revision)?.[1];
    if (!digest)
        throw new InputError('Invalid Skill snapshot revision');
    const target = evolvePath(root, 'skill-snapshots', digest);
    const packageRoot = join(target, 'package');
    const prefix = relative(resolve(root), packageRoot).replaceAll('\\', '/') + '/';
    if (!path.startsWith(prefix))
        throw new InputError('Skill snapshot path does not match revision');
    const file = safeFile(path.slice(prefix.length));
    const manifest = readFileSync(join(target, 'manifest.json'), 'utf8');
    if (hash(manifest) !== digest)
        throw new InputError('Skill snapshot integrity mismatch');
    const parsed = JSON.parse(manifest);
    const data = parsed.files?.[file];
    if (parsed.schema !== 1 || typeof data !== 'string')
        throw new InputError('Workflow path is unavailable: ' + file);
    const destination = join(packageRoot, file);
    let current = packageRoot;
    for (const component of file.split('/')) {
        current = join(current, component);
        if (lstatSync(current).isSymbolicLink())
            throw new InputError('Skill snapshot contains a symbolic link');
    }
    const bytes = readFileSync(destination);
    if (!bytes.equals(Buffer.from(data, 'base64')))
        throw new InputError('Skill snapshot file integrity mismatch: ' + file);
    return bytes;
}
