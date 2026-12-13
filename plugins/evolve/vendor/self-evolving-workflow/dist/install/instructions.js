import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { InputError, writeTextAtomic } from '../common.js';
import { hasEvolveAgentFiles } from './agents.js';
import { validateInstallDirectory } from './fs-sync.js';
import { isRegularDirectory } from './link-git.js';
import { hasManagedLinksInHost, isManagedLinkContainer } from './links.js';
import { bundle, hasEvolveSkillFiles, installHosts, instructionEndMarker, instructionStartMarker, projectEvolveTarget, projectRootTarget, scopeAndHost, } from './targets.js';
/** 仅当目标宿主不存在任何非链接的真实 Evolve Skill 或 Agent 文件且存在受管链接时，才判定为纯链接目标。 */
export function isManagedTargetLinkedOnly(target, root) {
    const hasContainer = isManagedLinkContainer(target.skillsDir, root, 'skills')
        || isManagedLinkContainer(target.agentsDir, root, 'agents');
    const resolvedHost = target.host
        ?? (resolve(target.skillsDir) === resolve(root, '.agents', 'skills') ? 'agy' : undefined);
    const hasHostLinks = Boolean(resolvedHost && resolvedHost !== 'evolve' && hasManagedLinksInHost(root, resolvedHost));
    if (!hasContainer && !hasHostLinks)
        return false;
    return !hasEvolveSkillFiles(target.skillsDir, root)
        && !hasEvolveAgentFiles(target.agentsDir, target.host, root);
}
function renderRulesLines(skillsLabels) {
    const locations = [...new Set(skillsLabels)].sort().map(label => '`' + label + '`').join(' or ');
    const template = readFileSync(join(bundle, 'rules', 'AGENTS.md'), 'utf8').trim();
    const rendered = template.includes('{{SKILLS_LOCATIONS}}')
        ? template.replaceAll('{{SKILLS_LOCATIONS}}', locations)
        : template.replace(/\bin `skills\/` for project orchestration\b/, `in ${locations} for project orchestration`);
    return rendered.split(/\r?\n/);
}
export function buildManagedInstructions(skillsLabels, newline) {
    return [instructionStartMarker, ...renderRulesLines(skillsLabels), instructionEndMarker].join(newline);
}
export function buildPluginRulesMarkdown() {
    return renderRulesLines(['skills/']).join('\n') + '\n';
}
function replaceManagedInstructions(current, guideBlock) {
    const startIdx = current.indexOf(instructionStartMarker);
    if (startIdx >= 0) {
        const endIdx = current.indexOf(instructionEndMarker, startIdx + instructionStartMarker.length);
        if (endIdx >= 0) {
            return current.slice(0, startIdx) + guideBlock + current.slice(endIdx + instructionEndMarker.length);
        }
    }
    const legacyInstallMatch = /^# (?:Evolve Workflow|Self-Evolving Workflow)[ \t]*\r?\n\r?\nUse Evolve for Session and Run control\. Run `(?:agent-memory|evolve) context[^\r\n]*\r?\n[^\r\n]*\r?\nRead the relevant package in [^\r\n]*\r?\nUse `evolve skill workflows`[^\r\n]*\r?\nUse `evolve kb import`[^\r\n]*/m.exec(current);
    if (legacyInstallMatch) {
        return current.slice(0, legacyInstallMatch.index) + guideBlock + current.slice(legacyInstallMatch.index + legacyInstallMatch[0].length);
    }
    const legacyGlobalMatch = /^# Evolve Workflow[ \t]*\r?\n[\s\S]*?\S(?=(?:\r?\n)+# |\s*(?![\s\S]))/m.exec(current);
    if (legacyGlobalMatch &&
        legacyGlobalMatch[0].includes('## Project knowledge gate') &&
        legacyGlobalMatch[0].includes('never write `.workflow/specs/` or `.workflow/knowhow/` files directly')) {
        return current.slice(0, legacyGlobalMatch.index) + guideBlock + current.slice(legacyGlobalMatch.index + legacyGlobalMatch[0].length);
    }
    return undefined;
}
export function provisionInstructions(path, skillsLabels, installBase) {
    if (installBase)
        validateInstallDirectory(installBase, dirname(path), 'Instructions');
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && !info.isFile())
        throw new InputError('Use a regular instruction file: ' + path);
    const current = info ? readFileSync(path, 'utf8') : '';
    const newline = current.includes('\r\n') ? '\r\n' : '\n';
    const guideBlock = buildManagedInstructions(skillsLabels, newline);
    const replaced = current ? replaceManagedInstructions(current, guideBlock) : undefined;
    if (replaced !== undefined) {
        if (replaced === current)
            return;
        writeTextAtomic(path, replaced);
        return;
    }
    // 保留无托管标记的自有说明文件（例如仓库根目录 AGENTS.md）。
    if (/^# (?:Evolve Workflow|Self-Evolving Workflow)\s*$/m.test(current))
        return;
    writeTextAtomic(path, current ? current + newline + newline + guideBlock + newline : guideBlock + newline);
}
export function activeInstructionLabels(root, scope, instructionsPath, explicitLabels) {
    const resolved = resolve(instructionsPath);
    const labels = [...explicitLabels];
    if (scope === 'project') {
        const targets = [
            projectEvolveTarget(root),
            projectRootTarget(root),
            ...installHosts.map(host => scopeAndHost(root, scope, host)),
        ];
        for (const target of targets) {
            if (resolve(target.instructions) === resolved
                && !isManagedTargetLinkedOnly(target, root)
                && hasEvolveSkillFiles(target.skillsDir, root)) {
                labels.push(target.skillsLabel);
            }
        }
        for (const candidate of installHosts) {
            if (candidate === 'codex' && resolved === resolve(join(root, 'AGENTS.md')) && existsSync(join(root, '.codex', 'plugins', 'self-evolving-workflow', 'skills'))) {
                labels.push('.codex/plugins/self-evolving-workflow/skills/');
            }
            if (candidate === 'claude' && resolved === resolve(join(root, 'CLAUDE.md')) && existsSync(join(root, '.claude', 'plugins', 'self-evolving-workflow', 'skills'))) {
                labels.push('.claude/plugins/self-evolving-workflow/skills/');
            }
        }
        return [...new Set(labels)];
    }
    for (const candidate of installHosts) {
        const target = scopeAndHost(root, 'user', candidate);
        if (resolved === resolve(target.instructions) && hasEvolveSkillFiles(target.skillsDir)) {
            labels.push('skills/');
        }
    }
    return [...new Set(labels)];
}
export function managedInstructionStatus(path, skillsLabels) {
    if (!existsSync(path))
        return 'missing';
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile())
        return 'invalid';
    const current = readFileSync(path, 'utf8');
    const newline = current.includes('\r\n') ? '\r\n' : '\n';
    const expected = buildManagedInstructions(skillsLabels, newline);
    const replaced = replaceManagedInstructions(current, expected);
    if (replaced !== undefined)
        return replaced === current ? 'up_to_date' : 'outdated';
    if (/^# (?:Evolve Workflow|Self-Evolving Workflow)\s*$/m.test(current))
        return 'custom';
    return 'unmanaged';
}
