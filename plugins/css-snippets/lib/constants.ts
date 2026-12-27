export const PLUGIN_ID = "css-snippets";

/** Realtime channel used to fan a config or source change out to every open window. */
export const CONFIG_CHANNEL = "css-snippets:config";

/** The single <style> element this plugin owns in <head>. */
export const STYLE_ELEMENT_ID = "bb-css-snippets";

/** Local mirror of the server config / snapshot, so a reload injects before React mounts. */
export const LOCAL_STORAGE_KEY = "bb.plugin.css-snippets.config.v1";

/** Hard ceilings. They keep one runaway paste, directory scan, or HTTP body from bloating BB. */
export const MAX_SNIPPETS = 100;
export const MAX_SNIPPET_CSS_LENGTH = 64 * 1024;
export const MAX_TOTAL_CSS_LENGTH = 256 * 1024;
export const MAX_SNIPPET_NAME_LENGTH = 60;
export const MAX_SNIPPET_DESCRIPTION_LENGTH = 200;

/** External snippet source ceilings. */
export const MAX_SOURCES = 20;
export const MAX_SOURCE_PATH_LENGTH = 1024;
export const MAX_SOURCE_LABEL_LENGTH = 60;
export const MAX_SOURCE_JSON_FILES = 30;
export const MAX_SOURCE_SCAN_DEPTH = 2;
export const MAX_MANIFEST_BYTES = 512 * 1024;
export const MAX_SOURCE_OVERRIDES = 1000;
export const SOURCE_WATCH_DEBOUNCE_MS = 300;
export const REMOTE_FETCH_TIMEOUT_MS = 10_000;
export const MAX_REMOTE_REDIRECTS = 5;

/** Debounce before a draft is written back to the server. */
export const SAVE_DEBOUNCE_MS = 500;

/** A snippet created from the "New snippet" button starts with this template. */
export const NEW_SNIPPET_TEMPLATE = `/* 写你的 CSS，例如：

[data-message-column]:not([data-message-column="assistant"]) > .group\\/message {
  margin-left: 0 !important;
  width: 100% !important;
  max-width: 100% !important;
}

越靠下的片段优先级越高（CSS 级联）。 */
`;
