import { InputError, requireText } from '../common.js';
export function agentIdentifier(value, label = 'agent session ID') {
    const id = requireText(value, label);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|constructor|prototype)$/i.test(id)) {
        throw new InputError(`Invalid ${label}: ${id}`);
    }
    return id;
}
export function nowIso() {
    return new Date().toISOString();
}
