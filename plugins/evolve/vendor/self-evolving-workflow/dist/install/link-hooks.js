import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RM_RETRY_OPTIONS } from '../common.js';
import { excludeEndMarker, excludeStartMarker, resolveGitPaths, tryRunGit, } from './link-git.js';
const hookBodies = {
    'post-checkout': [
        excludeStartMarker,
        'if [ "${3:-0}" = "1" ] && command -v evolve >/dev/null 2>&1; then',
        '  _evolve_common="$(git rev-parse --git-common-dir 2>/dev/null || true)"',
        '  if [ -n "$_evolve_common" ] && [ -f "$_evolve_common/evolve-link-prefs.json" ] && { [ -d ".evolve/skills" ] || [ -d "skills" ]; }; then',
        '    if [ "${1:-}" = "0000000000000000000000000000000000000000" ] || [ -n "$(git diff --name-only "${1:-}" "${2:-}" -- .evolve/skills .evolve/agents skills agents 2>/dev/null)" ]; then',
        '      evolve skill link --if-configured --quiet >/dev/null 2>&1 || true',
        '    fi',
        '  fi',
        'fi',
        excludeEndMarker,
    ],
    'post-merge': [
        excludeStartMarker,
        'if command -v evolve >/dev/null 2>&1; then',
        '  _evolve_common="$(git rev-parse --git-common-dir 2>/dev/null || true)"',
        '  if [ -n "$_evolve_common" ] && [ -f "$_evolve_common/evolve-link-prefs.json" ] && { [ -d ".evolve/skills" ] || [ -d "skills" ]; }; then',
        '    if [ -n "$(git diff --name-only ORIG_HEAD HEAD -- .evolve/skills .evolve/agents skills agents 2>/dev/null)" ]; then',
        '      evolve skill link --if-configured --quiet >/dev/null 2>&1 || true',
        '    fi',
        '  fi',
        'fi',
        excludeEndMarker,
    ],
};
function upsertHookBlock(hookPath, blockLines) {
    const current = existsSync(hookPath) ? readFileSync(hookPath, 'utf8') : '';
    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const block = blockLines.join(eol);
    const start = current.indexOf(excludeStartMarker);
    const end = start >= 0 ? current.indexOf(excludeEndMarker, start + excludeStartMarker.length) : -1;
    let next;
    if (start >= 0 && end >= 0) {
        const before = current.slice(0, start).replace(/(?:\r?\n)+$/, '');
        const after = current.slice(end + excludeEndMarker.length).replace(/^(?:\r?\n)+/, '');
        const parts = [before, block, after].filter(Boolean);
        next = parts.join(eol + eol) + eol;
    }
    else if (current.trim()) {
        next = current.replace(/(?:\r?\n)+$/, '') + eol + eol + block + eol;
    }
    else {
        next = `#!/bin/sh${eol}${eol}${block}${eol}`;
    }
    if (next === current)
        return 'kept';
    mkdirSync(dirname(hookPath), { recursive: true });
    writeFileSync(hookPath, next, 'utf8');
    try {
        chmodSync(hookPath, 0o755);
    }
    catch {
        // Windows 忽略 POSIX 权限位。
    }
    return 'installed';
}
function removeHookBlock(hookPath) {
    if (!existsSync(hookPath))
        return 'missing';
    const current = readFileSync(hookPath, 'utf8');
    const start = current.indexOf(excludeStartMarker);
    if (start < 0)
        return 'missing';
    const end = current.indexOf(excludeEndMarker, start + excludeStartMarker.length);
    if (end < 0)
        return 'missing';
    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const before = current.slice(0, start).replace(/(?:\r?\n)+$/, '');
    const after = current.slice(end + excludeEndMarker.length).replace(/^(?:\r?\n)+/, '');
    const remaining = [before, after].filter(Boolean).join(eol + eol);
    if (!remaining.trim() || remaining.trim() === '#!/bin/sh') {
        rmSync(hookPath, { force: true, ...RM_RETRY_OPTIONS });
    }
    else {
        writeFileSync(hookPath, remaining + eol, 'utf8');
    }
    return 'removed';
}
export function manageSkillLinkHooksWithPaths(gitPaths, action = 'install') {
    const { root, gitCommonDir: commonDir } = gitPaths;
    const hooksDir = join(commonDir, 'hooks');
    const customHooksPath = tryRunGit(root, ['config', '--get', 'core.hooksPath']) || null;
    const hookNames = ['post-checkout', 'post-merge'];
    const warnings = [];
    if (customHooksPath) {
        const note = `Repository sets core.hooksPath=${customHooksPath}; left custom hooks untouched. Add \`evolve skill link --if-configured --quiet || true\` to your post-checkout / post-merge hooks if desired.`;
        warnings.push(note);
        return {
            schema_version: 'evolve-skill-link-hook/1.0',
            action,
            root,
            hooks_dir: hooksDir,
            custom_hooks_path: customHooksPath,
            hooks: hookNames.map(name => ({
                name,
                path: join(hooksDir, name),
                status: 'skipped',
                detail: note,
            })),
            warnings,
        };
    }
    const hooks = hookNames.map(name => {
        const hookPath = join(hooksDir, name);
        if (action === 'status') {
            const installed = existsSync(hookPath) && readFileSync(hookPath, 'utf8').includes(excludeStartMarker);
            return { name, path: hookPath, status: installed ? 'installed' : 'missing' };
        }
        if (action === 'remove') {
            return { name, path: hookPath, status: removeHookBlock(hookPath) };
        }
        return { name, path: hookPath, status: upsertHookBlock(hookPath, hookBodies[name]) };
    });
    return {
        schema_version: 'evolve-skill-link-hook/1.0',
        action,
        root,
        hooks_dir: hooksDir,
        custom_hooks_path: null,
        hooks,
        warnings,
    };
}
/** 安装、查询或移除本机 `post-checkout` / `post-merge` 自动补链钩子（尊重 `core.hooksPath`）。 */
export function manageSkillLinkHooks(cwd, action = 'install') {
    return manageSkillLinkHooksWithPaths(resolveGitPaths(cwd), action);
}
