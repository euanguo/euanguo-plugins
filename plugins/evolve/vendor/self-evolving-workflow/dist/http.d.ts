import { type SearchSources } from './search.js';
/** GET /search or /context with q, scope, limit and optional Wiki/Memory filters. */
export { assertLoopbackBindHost, createPanelServer, PANEL_API_CAPABILITIES, PANEL_API_VERSION, PANEL_TOKEN_ENV, validatePanelToken, type PanelHttpServerHandle, type PanelHttpServerOptions, } from './panel/http-server.js';
export declare function createSearchServer(sources: SearchSources): import("http").Server<typeof import("http").IncomingMessage, typeof import("http").ServerResponse>;
