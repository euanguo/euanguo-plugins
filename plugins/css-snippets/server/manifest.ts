import {
  MAX_SNIPPETS,
  MAX_SNIPPET_CSS_LENGTH,
  MAX_SNIPPET_DESCRIPTION_LENGTH,
  MAX_SNIPPET_NAME_LENGTH,
} from "../lib/constants.ts";
import { makeExternalSnippetKey } from "../lib/snippets.ts";
import type {
  CssSnippetSource,
  CssSourceOverrides,
  ResolvedCssSource,
  ResolvedExternalSnippet,
} from "../lib/types.ts";

export interface LoadedCssResult {
  css: string;
  cssFilePath: string | null;
  error: string | null;
}

function clampText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

export function applyOverridesToSource(
  resolved: ResolvedCssSource,
  source: CssSnippetSource,
  overrides: CssSourceOverrides,
): ResolvedCssSource {
  const label = source.label.trim() || resolved.label;
  return {
    ...resolved,
    label,
    enabled: source.enabled,
    watch: source.watch,
    order: source.order,
    snippets: resolved.snippets.map((snippet) => {
      const key = makeExternalSnippetKey(source.id, snippet.id);
      const effectiveEnabled = Object.prototype.hasOwnProperty.call(overrides, key)
        ? overrides[key]
        : snippet.defaultEnabled;
      return {
        ...snippet,
        key,
        sourceId: source.id,
        sourceLabel: label,
        enabled: effectiveEnabled,
      };
    }),
  };
}

export async function parseManifestPayload(options: {
  parsed: unknown;
  manifestPath: string;
  relManifest: string;
  source: CssSnippetSource;
  sourceLabel: string;
  isExplicitSingleFile: boolean;
  overrides: CssSourceOverrides;
  usedIds: Set<string>;
  warnings: string[];
  loadCss: (relFile: string) => Promise<LoadedCssResult>;
}): Promise<{ matched: boolean; snippets: ResolvedExternalSnippet[]; fatalError: string | null }> {
  const {
    parsed,
    manifestPath,
    relManifest,
    source,
    sourceLabel,
    isExplicitSingleFile,
    overrides,
    usedIds,
    warnings,
    loadCss,
  } = options;

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !Array.isArray((parsed as Record<string, unknown>).snippets)
  ) {
    if (isExplicitSingleFile) {
      return {
        matched: false,
        snippets: [],
        fatalError: "JSON 必须包含 snippets 数组（兼容插件导出格式）",
      };
    }
    return { matched: false, snippets: [], fatalError: null };
  }

  const root = parsed as Record<string, unknown>;
  const manifestEnabled = root.enabled === false ? false : true;
  const rawSnippets = root.snippets as unknown[];
  const out: ResolvedExternalSnippet[] = [];

  for (let index = 0; index < rawSnippets.length; index += 1) {
    if (usedIds.size >= MAX_SNIPPETS) {
      warnings.push(`该源片段数已达上限（${MAX_SNIPPETS}），其余片段已跳过`);
      break;
    }
    const rawItem = rawSnippets[index];
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      warnings.push(`${relManifest} 第 ${index + 1} 项不是对象，已跳过`);
      continue;
    }
    const record = rawItem as Record<string, unknown>;
    const rawName = typeof record.name === "string" ? record.name.trim() : "";
    const name = clampText(rawName || `片段 ${index + 1}`, MAX_SNIPPET_NAME_LENGTH);
    const description =
      typeof record.description === "string"
        ? clampText(record.description.trim(), MAX_SNIPPET_DESCRIPTION_LENGTH)
        : "";
    const rawId = typeof record.id === "string" ? record.id.trim() : "";
    const baseId = rawId || `${relManifest}::${rawName || index + 1}`;
    let snippetId = baseId;
    let suffix = 2;
    while (usedIds.has(snippetId)) {
      snippetId = `${baseId}#${suffix}`;
      suffix += 1;
    }
    usedIds.add(snippetId);

    const hasFile = typeof record.file === "string" && record.file.trim().length > 0;
    const hasInlineCss = typeof record.css === "string";
    let css = "";
    let cssFilePath: string | null = null;
    let itemError: string | null = null;

    if (hasFile) {
      if (hasInlineCss && (record.css as string).trim().length > 0) {
        warnings.push(`${name} 同时写了 file 和 css，已优先使用 file`);
      }
      const loaded = await loadCss(record.file as string);
      css = loaded.css;
      cssFilePath = loaded.cssFilePath;
      itemError = loaded.error;
    } else if (hasInlineCss) {
      const inlineCss = record.css as string;
      if (inlineCss.length > MAX_SNIPPET_CSS_LENGTH) {
        itemError = `内联 CSS 超过 ${Math.round(MAX_SNIPPET_CSS_LENGTH / 1024)} KB 上限`;
      } else {
        css = inlineCss;
      }
    } else {
      itemError = "缺少 css 或 file 字段";
    }

    const snippetDefaultEnabled = manifestEnabled && record.enabled !== false;
    const key = makeExternalSnippetKey(source.id, snippetId);
    const effectiveEnabled = Object.prototype.hasOwnProperty.call(overrides, key)
      ? overrides[key]
      : snippetDefaultEnabled;

    out.push({
      key,
      sourceId: source.id,
      sourceLabel,
      manifestPath,
      cssFilePath,
      id: snippetId,
      name,
      description,
      css,
      defaultEnabled: snippetDefaultEnabled,
      enabled: effectiveEnabled,
      error: itemError,
    });
  }

  return { matched: true, snippets: out, fatalError: null };
}
