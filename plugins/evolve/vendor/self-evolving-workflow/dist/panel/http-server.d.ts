import { type Server } from 'node:http';
import { PANEL_API_CAPABILITIES, PANEL_API_VERSION } from './api-router.js';
import type { PanelServerOptions } from './context.js';
import { type PanelServices } from './index.js';
export { PANEL_API_CAPABILITIES, PANEL_API_VERSION };
export declare const PANEL_TOKEN_ENV = "EVOLVE_PANEL_TOKEN";
export interface PanelHttpServerOptions extends PanelServerOptions {
    host?: string;
    port?: number;
    token?: string;
    html?: string;
    htmlPath?: string;
    services?: PanelServices;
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
