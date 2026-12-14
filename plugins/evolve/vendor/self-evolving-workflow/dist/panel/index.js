import { PanelContextManager } from './context.js';
import { PanelKbService } from './kb-service.js';
import { PanelSessionService } from './session-service.js';
import { PanelStudioService } from './studio-service.js';
import { PanelTriageService } from './triage-service.js';
export * from './types.js';
export { PanelContextManager, openKnowledgeContext, normalizeKnowledgeScope, resolveSafeProjectPath, describeWorkspace, } from './context.js';
export { PanelKbService } from './kb-service.js';
export { PanelTriageService } from './triage-service.js';
export { PanelSessionService } from './session-service.js';
export { PanelStudioService, buildCliActionArgs, } from './studio-service.js';
export { createPanelApiDispatcher, PANEL_API_CAPABILITIES, PANEL_API_VERSION, } from './api-router.js';
export { inspectWorkflowExecutionProgress, readLocalRunFile, readRunFileWithWorktreeFallback, resolveWorkspaceFilePath, detectGitBranch, } from './workflow-progress.js';
export function createPanelServices(root, options = {}) {
    const manager = new PanelContextManager(root, options);
    const kb = new PanelKbService(manager);
    const triage = new PanelTriageService(manager);
    const sessions = new PanelSessionService(manager);
    const studio = new PanelStudioService(manager);
    return {
        manager,
        kb,
        triage,
        sessions,
        studio,
        close: async () => {
            studio.close();
            await manager.close();
        },
    };
}
