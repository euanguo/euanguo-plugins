export interface CssSnippet {
  id: string;
  name: string;
  css: string;
  enabled: boolean;
  /** 0-based position in the cascade. Lower runs first. */
  order: number;
  createdAt: number;
  updatedAt: number;
}

export interface CssSnippetSource {
  id: string;
  /** HTTPS URL (direct JSON or GitHub blob/tree link) or absolute / ~/... path on the BB server host. */
  path: string;
  /** Optional display name; falls back to basename/repo segment when blank. */
  label: string;
  enabled: boolean;
  /** Watch local file/directory for changes (ignored for remote HTTPS sources). */
  watch: boolean;
  /** 0-based position in the external source cascade. Lower runs first. */
  order: number;
  createdAt: number;
  updatedAt: number;
}

/** Local enabled override keyed by `${sourceId}::${snippetId}`. */
export type CssSourceOverrides = Record<string, boolean>;

export interface CssSnippetsConfig {
  version: 1;
  /** Master switch. Off means nothing is injected, whatever the snippets or sources say. */
  enabled: boolean;
  snippets: CssSnippet[];
  sources?: CssSnippetSource[];
  sourceOverrides?: CssSourceOverrides;
  updatedAt: number;
}

export interface ResolvedExternalSnippet {
  key: string;
  sourceId: string;
  sourceLabel: string;
  manifestPath: string;
  cssFilePath: string | null;
  id: string;
  name: string;
  description: string;
  css: string;
  defaultEnabled: boolean;
  enabled: boolean;
  error: string | null;
}

export interface ResolvedCssSource {
  id: string;
  path: string;
  resolvedPath: string;
  label: string;
  kind: "file" | "directory" | "url" | "missing" | "invalid";
  enabled: boolean;
  watch: boolean;
  order: number;
  manifests: string[];
  snippets: ResolvedExternalSnippet[];
  warnings: string[];
  error: string | null;
  fetchedAt?: number;
  fromCache?: boolean;
}

export interface CssSnippetsSnapshot {
  config: CssSnippetsConfig;
  sources: ResolvedCssSource[];
  loadedAt: number;
}

/** What the settings page sends back; timestamps and order are server-owned. */
export interface CssSnippetDraft {
  id: string;
  name: string;
  css: string;
  enabled: boolean;
}

export interface CssSnippetSourceDraft {
  id: string;
  path: string;
  label: string;
  enabled: boolean;
  watch: boolean;
}

export interface SaveConfigInput {
  enabled: boolean;
  snippets: CssSnippetDraft[];
  sources?: CssSnippetSourceDraft[];
  sourceOverrides?: CssSourceOverrides;
}

export interface SaveSourcesInput {
  sources: CssSnippetSourceDraft[];
  sourceOverrides: CssSourceOverrides;
}

export type CssValidation =
  | { ok: true }
  | { ok: false; message: string };
