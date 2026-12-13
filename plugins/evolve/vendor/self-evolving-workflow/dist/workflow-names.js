export const orchestrationSteps = [
    'companion', 'init', 'brainstorm', 'grill', 'blueprint', 'roadmap', 'analyze', 'plan', 'execute',
    'verify', 'test', 'auto-test', 'review', 'debug', 'retrospective',
];
export const odysseyModes = ['debug', 'improve', 'planex', 'review', 'security', 'defensive', 'ui', 'arch'];
const historicalPairs = [
    ['maestro', 'ew-orchestrate'],
    ['maestro-odyssey', 'ew-odyssey'],
    ['maestro-skill-design', 'ew-skill-design'],
    ['maestro-impeccable', 'ew-impeccable'],
    ['maestro-knowledge', 'ew-knowledge'],
    ['workflow-closeout', 'ew-knowledge'],
    ['team-swarm', 'ew-swarm'],
    ...orchestrationSteps.map(step => [step, 'ew-' + step]),
    ...odysseyModes.map(mode => ['odyssey-' + mode, 'ew-odyssey-' + mode]),
];
const historical = new Map(historicalPairs.map(([old, current]) => [current, old]));
const aliases = new Map([
    ...historicalPairs,
    ['orchestrate', 'ew-orchestrate'],
    ['odyssey', 'ew-odyssey'],
    ['swarm', 'ew-swarm'],
    ['skill-design', 'ew-skill-design'],
    ['impeccable', 'ew-impeccable'],
    ['prototype', 'ew-prototype'],
    ['knowledge', 'ew-knowledge'],
    ...orchestrationSteps.map(step => ['maestro-' + step, 'ew-' + step]),
]);
export function workflowName(name) {
    return aliases.get(name) ?? name;
}
export function historicalWorkflowName(name) {
    return historical.get(name);
}
