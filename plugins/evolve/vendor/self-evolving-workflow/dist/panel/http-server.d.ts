import { type Server } from 'node:http';
import { type PanelServerOptions } from './context.js';
import { type PanelServices } from './index.js';
export declare const PANEL_API_VERSION = 1;
export declare const PANEL_TOKEN_ENV = "EVOLVE_PANEL_TOKEN";
export declare const PANEL_API_CAPABILITIES: readonly ["triage", "kb", "kb-tiers", "kb-consolidate", "telemetry", "sessions", "codegraph", "doctor", "events"];
export interface PanelHttpServerOptions extends PanelServerOptions {
    host?: string;
    port?: number;
    token?: string;
    html?: string;
    htmlPath?: string;
}
export interface PanelHttpServerHandle {
    server: Server;
    token: string;
    host: string;
    port: number;
    url: string;
    services: PanelServices;
    start: () => Promise<{
        url: string;
        host: string;
        port: number;
        token: string;
    }>;
    close: () => Promise<void>;
}
export declare function assertLoopbackBindHost(host: string | undefined): string;
export declare function validatePanelToken(raw: string): string;
export declare function createPanelServer(root: string, options?: PanelHttpServerOptions): PanelHttpServerHandle;
