import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { type PanelServerOptions } from './panel/context.js';
import { type PanelServices } from './panel/index.js';
export declare const PANEL_RESOURCE_URI = "ui://evolve/panel.html";
export declare const MODEL_VISIBLE_TOOLS: readonly ["evolve_open_workspace", "evolve_open_knowledge_item", "evolve_open_session"];
export interface McpAppServerOptions extends PanelServerOptions {
    root?: string;
    html?: string;
    htmlPath?: string;
}
export interface EvolveMcpServerHandle {
    server: McpServer;
    services: PanelServices;
    close: () => Promise<void>;
}
export declare function createEvolveMcpServer(options?: McpAppServerOptions): EvolveMcpServerHandle;
export declare function runMcpAppServer(options?: McpAppServerOptions): Promise<void>;
