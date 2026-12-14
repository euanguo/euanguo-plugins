import { PanelContextManager, type PanelServerOptions } from './context.js';
import { PanelKbService } from './kb-service.js';
import { PanelSessionService } from './session-service.js';
import { PanelStudioService } from './studio-service.js';
import { PanelTriageService } from './triage-service.js';
export * from './types.js';
export { PanelContextManager, openKnowledgeContext, normalizeKnowledgeScope, resolveSafeProjectPath, describeWorkspace, type PanelServerOptions, } from './context.js';
export { PanelKbService } from './kb-service.js';
export { PanelTriageService } from './triage-service.js';
export { PanelSessionService } from './session-service.js';
export { PanelStudioService, buildCliActionArgs, type PanelCliAction, type PanelActionResult, type PanelTasksSnapshot, type StudioStatusDto, type TranslateTextInput, type TranslateTextResponse, } from './studio-service.js';
export { createPanelApiDispatcher, PANEL_API_CAPABILITIES, PANEL_API_VERSION, type PanelApiDispatcher, type PanelApiDispatchResult, } from './api-router.js';
export { inspectWorkflowExecutionProgress, readLocalRunFile, readRunFileWithWorktreeFallback, resolveWorkspaceFilePath, detectGitBranch, type ReadRunFileInput, type ReadRunFileResponse, type WorkflowExecutionProgressInput, type WorkflowExecutionProgressResponse, } from './workflow-progress.js';
export interface PanelServices {
    manager: PanelContextManager;
    kb: PanelKbService;
    triage: PanelTriageService;
    sessions: PanelSessionService;
    studio: PanelStudioService;
    close: () => Promise<void>;
}
export declare function createPanelServices(root: string, options?: PanelServerOptions): PanelServices;
