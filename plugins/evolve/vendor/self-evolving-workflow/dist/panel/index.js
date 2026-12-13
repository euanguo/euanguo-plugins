import { PanelContextManager } from './context.js';
import { PanelKbService } from './kb-service.js';
import { PanelSessionService } from './session-service.js';
import { PanelTriageService } from './triage-service.js';
export * from './types.js';
export { PanelContextManager, openKnowledgeContext, normalizeKnowledgeScope, resolveSafeProjectPath, describeWorkspace, } from './context.js';
export { PanelKbService } from './kb-service.js';
export { PanelTriageService } from './triage-service.js';
export { PanelSessionService } from './session-service.js';
export function createPanelServices(root, options = {}) {
    const manager = new PanelContextManager(root, options);
    const kb = new PanelKbService(manager);
    const triage = new PanelTriageService(manager);
    const sessions = new PanelSessionService(manager);
    return {
        manager,
        kb,
        triage,
        sessions,
        close: () => manager.close(),
    };
}
