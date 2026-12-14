import type { PanelServices } from './index.js';
export declare const PANEL_API_VERSION = 1;
export declare const PANEL_API_CAPABILITIES: readonly ["triage", "kb", "kb-tiers", "kb-consolidate", "telemetry", "sessions", "codegraph", "doctor", "events", "hook-jobs-dismiss", "candidates-dismiss", "studio-actions", "workflow-progress", "translate"];
export interface PanelApiDispatchResult {
    status: number;
    data: unknown;
    mutated?: boolean;
}
export type PanelQueryInput = URL | Record<string, string | number | boolean | string[] | undefined>;
export interface PanelApiDispatcher {
    dispatch: (input: {
        method: 'GET' | 'POST';
        path: string;
        query?: PanelQueryInput;
        body?: Record<string, unknown>;
        workspace?: string;
    }) => Promise<PanelApiDispatchResult>;
}
export declare function createPanelApiDispatcher(services: PanelServices): PanelApiDispatcher;
