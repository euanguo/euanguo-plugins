import { InputError, requireText } from '../common.js';
import { selectOption } from './context.js';
function resolveInstallScope(values) {
    if (values.global && values.scope === 'project')
        throw new InputError('--global selects the user scope');
    return values.global
        ? 'user'
        : values.scope === undefined
            ? undefined
            : selectOption(values.scope, ['project', 'user'], 'Install scope');
}
export async function handleUpdateCommand(root, action, args, values, print) {
    if (values.path)
        throw new InputError('--path is only supported with skill install --plugin');
    const { updateWorkflow } = await import('../workflow-install.js');
    const skill = [...(values.skill ?? []), ...(action ? [action] : []), ...args];
    print(updateWorkflow(root, {
        scope: resolveInstallScope(values),
        host: values.host,
        skill,
        force: Boolean(values.force),
        plugin: Boolean(values.plugin),
    }));
}
export async function handleSkillOpsCommand(root, action, args, values, print) {
    if (action === 'workflows') {
        const { workflowDocument, workflowDocuments } = await import('../workflow-install.js');
        if (!args.length)
            return print(workflowDocuments(root));
        if (args[0] === 'show' && args.length === 2) {
            process.stdout.write(workflowDocument(args[1], root));
            return;
        }
        throw new InputError('Usage: evolve skill workflows [show <id>]');
    }
    if (action === 'update') {
        if (values.path)
            throw new InputError('--path is only supported with skill install --plugin');
        const { updateWorkflow } = await import('../workflow-install.js');
        const skill = [...(values.skill ?? []), ...args];
        return print(updateWorkflow(root, {
            scope: resolveInstallScope(values),
            host: values.host,
            skill,
            force: Boolean(values.force),
            plugin: Boolean(values.plugin),
        }));
    }
    if (action === 'install' || action === 'upgrade') {
        const { exportPlugins, installPlugins, installSkills, installWorkflow } = await import('../workflow-install.js');
        const upgrade = action === 'upgrade' || Boolean(values.upgrade);
        const scope = resolveInstallScope(values);
        const host = values.host;
        if (values.plugin) {
            const skill = [...(values.skill ?? []), ...args];
            if (typeof values.path === 'string' && values.path) {
                return print(exportPlugins(root, values.path, {
                    host, skill, upgrade, force: Boolean(values.force),
                }));
            }
            return print(await installPlugins(root, {
                scope, host, skill, yes: Boolean(values.yes), upgrade, force: Boolean(values.force),
            }));
        }
        if (args.length) {
            return print(installSkills(root, args, host, {
                upgrade, prune: Boolean(values.prune), force: Boolean(values.force),
            }));
        }
        return print(await installWorkflow(root, {
            scope, host, skill: values.skill, yes: Boolean(values.yes),
            upgrade, prune: Boolean(values.prune), force: Boolean(values.force),
        }));
    }
    if (action === 'sync') {
        const { syncProjectSkills } = await import('../workflow-install.js');
        return print(syncProjectSkills(root, {
            scope: resolveInstallScope(values),
            host: values.host,
            skill: [...(values.skill ?? []), ...args],
            force: Boolean(values.force),
        }));
    }
    if (action === 'status' && !args.length) {
        const { installStatus, pluginStatus } = await import('../workflow-install.js');
        const scope = resolveInstallScope(values);
        const host = values.host;
        return print(values.plugin ? pluginStatus(root, { scope, host }) : installStatus(root, { scope, host }));
    }
    if (action === 'link' || action === 'unlink') {
        const { linkHelp, manageSkillLinks } = await import('../install/links.js');
        if (values.help || args[0] === 'help') {
            process.stdout.write(linkHelp + '\n');
            return;
        }
        if (action === 'link' && args[0] === 'hook') {
            if (args.length > 2)
                throw new InputError(linkHelp);
            const { manageSkillLinkHooks } = await import('../install/link-hooks.js');
            const hookAction = selectOption(args[1] ?? 'install', ['install', 'status', 'remove'], 'link hook action');
            const res = manageSkillLinkHooks(root, hookAction);
            if (!values.quiet)
                print(res);
            return;
        }
        if (args.length > 1)
            throw new InputError(linkHelp);
        const rawSub = action === 'unlink' ? 'remove' : (args[0] ?? 'apply');
        const linkAction = rawSub === 'unlink' ? 'remove' : selectOption(rawSub, ['apply', 'status', 'remove'], 'link action');
        const linkMode = values.mode === undefined
            ? undefined
            : selectOption(values.mode, ['entries', 'dir'], 'link mode');
        const agentFallback = values['agent-fallback'] === undefined
            ? undefined
            : selectOption(values['agent-fallback'], ['skip', 'hardlink'], 'agent fallback');
        const res = manageSkillLinks(root, linkAction, {
            host: values.host,
            mode: linkMode,
            agentFallback,
            allWorktrees: Boolean(values['all-worktrees']),
            ifConfigured: Boolean(values['if-configured']),
            installHook: Boolean(values['install-hook']),
            quiet: Boolean(values.quiet),
        });
        if (!values.quiet)
            print(res);
        return;
    }
    if (action === 'validate') {
        const { discoverWorkflowCommands, scanWorkingTreeSkillDrift, validateWorkflowSkill, workflowHead, } = await import('../workflow-skills.js');
        const workingTree = Boolean(values['working-tree']);
        if (values.all) {
            const commit = workflowHead(root);
            const commands = discoverWorkflowCommands(root, commit);
            if (!commands.length)
                throw new InputError('No committed Skill packages found in this project');
            const dirtyFiles = scanWorkingTreeSkillDrift(root);
            const results = commands.map(command => {
                try {
                    return { command, ok: true, result: validateWorkflowSkill(root, command, commit, { workingTree, dirtyFiles }) };
                }
                catch (error) {
                    return { command, ok: false, error: error instanceof Error ? error.message : String(error) };
                }
            });
            const failed = results.filter(item => !item.ok);
            if (failed.length)
                process.exitCode = 1;
            return print({ total: results.length, passed: results.length - failed.length, failed: failed.length, results });
        }
        return print(validateWorkflowSkill(root, requireText(args[0], 'Skill command'), undefined, { workingTree }));
    }
    if (!action || action === 'list') {
        const { commandNames, discoverWorkflowCommands } = await import('../workflow-skills.js');
        const custom = discoverWorkflowCommands(root).filter(name => !commandNames.includes(name) && name !== 'ew-orchestrate' && name !== 'ew-odyssey');
        return print([...commandNames, ...custom].map(command => ({ command })));
    }
    throw new InputError('Unknown Skill command: ' + action);
}
