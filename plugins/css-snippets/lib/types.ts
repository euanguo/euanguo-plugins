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

export interface CssSnippetsConfig {
  version: 1;
  /** Master switch. Off means nothing is injected, whatever the snippets say. */
  enabled: boolean;
  snippets: CssSnippet[];
  updatedAt: number;
}

/** What the settings page sends back; timestamps and order are server-owned. */
export interface CssSnippetDraft {
  id: string;
  name: string;
  css: string;
  enabled: boolean;
}

export interface SaveConfigInput {
  enabled: boolean;
  snippets: CssSnippetDraft[];
}

export type CssValidation =
  | { ok: true }
  | { ok: false; message: string };
