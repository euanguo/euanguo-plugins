import { InputError, requireText } from '../common.js';
import { reviewSession, reviewSkillExecution } from '../retrospective.js';
import { draftSkillAddition, draftSkillRetirement } from '../skill-addition.js';
import { applySkillDesign, readSkillDesignTask, replaySkillDesign, reviewSkillDesign, runSkillDesign, } from '../skill-design.js';
import { skillLearningUsage } from '../skill-learnings.js';
import { changeSkillVersion, replaySkillAddition } from '../skill-replay.js';
import { readJsonWithBom } from './context.js';
export async function handleSkillEvolveOrReviewCommand(env) {
    const { command, action, args, values, root, wiki, modelClient, print } = env;
    if (command === 'session' && action === 'review') {
        const transcript = typeof values.transcript === 'string' ? readJsonWithBom(values.transcript) : undefined;
        if (transcript !== undefined && !Array.isArray(transcript))
            throw new InputError('Transcript must be a JSON message array');
        print(await reviewSession(root, requireText(args[0], 'Session ID'), {
            model: modelClient,
            transcript,
            deterministicOnly: Boolean(values['no-llm']),
        }));
        return true;
    }
    if (command !== 'skill')
        return false;
    if (action === 'review') {
        print(await reviewSkillExecution(wiki, requireText(values.project, 'source project ID'), requireText(args[0], 'Skill execution ID'), modelClient));
        return true;
    }
    if (action === 'draft') {
        const priority = values.priority;
        if (priority !== 'high' && priority !== 'normal' && priority !== 'low')
            throw new InputError('Unknown Skill priority');
        print(draftSkillAddition({
            entry: requireText(args[0], 'Skill entry path'),
            priority,
            instruction: args.slice(1).join(' '),
            sources: values.evidence ?? [],
            when: typeof values.when === 'string' ? values.when : undefined,
            supersedes: values.supersedes,
        }));
        return true;
    }
    if (action === 'retire') {
        print(draftSkillRetirement({
            entry: requireText(args[0], 'Skill entry path'),
            retire: args.slice(1),
            sources: values.evidence ?? [],
            reason: typeof values.reason === 'string' ? values.reason : undefined,
        }));
        return true;
    }
    if (action === 'learnings') {
        print(skillLearningUsage(root, requireText(args[0], 'Skill entry path')));
        return true;
    }
    if (action === 'replay') {
        const draft = readJsonWithBom(requireText(args[0], 'draft file'));
        const scenarios = readJsonWithBom(requireText(values.scenarios, 'scenarios file'));
        print(replaySkillAddition(root, draft, { runner: requireText(values.runner, 'replay runner'), scenarios }));
        return true;
    }
    if (action === 'apply' || action === 'rollback') {
        print(changeSkillVersion(root, requireText(args[0], 'replay receipt ID'), action === 'rollback'));
        return true;
    }
    if (action === 'design') {
        const [designAction, ...designArgs] = args;
        if (designAction === 'task') {
            print(readSkillDesignTask(root, requireText(designArgs[0], 'Skill design task ID')));
            return true;
        }
        if (designAction === 'run') {
            print(runSkillDesign(root, requireText(designArgs[0], 'Skill design task ID'), requireText(values.runner, 'design runner')));
            return true;
        }
        if (designAction === 'review') {
            print(reviewSkillDesign(root, requireText(designArgs[0], 'Skill design receipt ID')));
            return true;
        }
        if (designAction === 'replay') {
            const scenarios = readJsonWithBom(requireText(values.scenarios, 'scenarios file'));
            print(replaySkillDesign(root, requireText(designArgs[0], 'Skill design receipt ID'), {
                runner: requireText(values.runner, 'replay runner'), scenarios,
            }));
            return true;
        }
        if (designAction === 'apply' || designAction === 'rollback') {
            print(applySkillDesign(root, requireText(designArgs[0], 'Skill design receipt ID'), designAction === 'rollback'));
            return true;
        }
    }
    return false;
}
