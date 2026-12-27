import {
  MAX_SNIPPETS,
  MAX_SNIPPET_CSS_LENGTH,
  MAX_SNIPPET_NAME_LENGTH,
  MAX_SOURCES,
  MAX_SOURCE_LABEL_LENGTH,
  MAX_SOURCE_OVERRIDES,
  MAX_SOURCE_PATH_LENGTH,
  MAX_TOTAL_CSS_LENGTH,
} from "./constants.ts";
import type {
  CssSnippet,
  CssSnippetSource,
  CssSnippetsConfig,
  CssSnippetsSnapshot,
  CssSourceOverrides,
  CssValidation,
  ResolvedCssSource,
} from "./types.ts";

/**
 * Pure config helpers. Nothing here touches the DOM, filesystem, SQLite or React,
 * so the whole surface is testable in `node --test`.
 */

export function createDefaultConfig(now: number = Date.now()): CssSnippetsConfig {
  return {
    version: 1,
    enabled: true,
    snippets: [],
    sources: [],
    sourceOverrides: {},
    updatedAt: now,
  };
}

export function createDefaultSnapshot(now: number = Date.now()): CssSnippetsSnapshot {
  return {
    config: createDefaultConfig(now),
    sources: [],
    loadedAt: now,
  };
}

export function makeSnippetId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `snip_${uuid}`;
  return `snip_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function makeSourceId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `src_${uuid}`;
  return `src_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function makeExternalSnippetKey(sourceId: string, snippetId: string): string {
  return `${sourceId}::${snippetId}`;
}

export function isRemoteSourcePath(rawPath: string): boolean {
  const lower = rawPath.trim().toLowerCase();
  return lower.startsWith("https://") || lower.startsWith("http://");
}

function clampText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readTimestamp(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : fallback;
}

/**
 * Accepts anything (persisted JSON, a hand-edited import, an older shape) and
 * returns a valid, ordered snippet list. Order is always re-derived from array
 * position, so `order` can never disagree with what the user sees.
 */
export function normalizeSnippets(
  input: unknown,
  now: number = Date.now(),
): CssSnippet[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: CssSnippet[] = [];

  for (const raw of input) {
    if (out.length >= MAX_SNIPPETS) break;
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;

    let id = readString(record.id).trim();
    if (!id || seen.has(id)) id = makeSnippetId();
    seen.add(id);

    const name = clampText(
      readString(record.name).trim() || `片段 ${out.length + 1}`,
      MAX_SNIPPET_NAME_LENGTH,
    );
    const css = clampText(readString(record.css), MAX_SNIPPET_CSS_LENGTH);
    const enabled = record.enabled === false ? false : true;
    const createdAt = readTimestamp(record.createdAt, now);

    out.push({
      id,
      name,
      css,
      enabled,
      order: out.length,
      createdAt,
      updatedAt: readTimestamp(record.updatedAt, createdAt),
    });
  }

  return out;
}

export function normalizeSources(
  input: unknown,
  now: number = Date.now(),
): CssSnippetSource[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: CssSnippetSource[] = [];

  for (const raw of input) {
    if (out.length >= MAX_SOURCES) break;
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;

    const sourcePath = clampText(readString(record.path).trim(), MAX_SOURCE_PATH_LENGTH);
    if (!sourcePath) continue;

    let id = readString(record.id).trim();
    if (!id || seen.has(id)) id = makeSourceId();
    seen.add(id);

    const label = clampText(readString(record.label).trim(), MAX_SOURCE_LABEL_LENGTH);
    const enabled = record.enabled === false ? false : true;
    const watch = record.watch === false ? false : true;
    const createdAt = readTimestamp(record.createdAt, now);

    out.push({
      id,
      path: sourcePath,
      label,
      enabled,
      watch,
      order: out.length,
      createdAt,
      updatedAt: readTimestamp(record.updatedAt, createdAt),
    });
  }

  return out;
}

export function normalizeSourceOverrides(input: unknown): CssSourceOverrides {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: CssSourceOverrides = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(input)) {
    if (count >= MAX_SOURCE_OVERRIDES) break;
    const key = rawKey.trim();
    if (!key || typeof rawValue !== "boolean") continue;
    out[key] = rawValue;
    count += 1;
  }
  return out;
}

export function normalizeConfig(
  input: unknown,
  now: number = Date.now(),
): CssSnippetsConfig {
  if (!input || typeof input !== "object") return createDefaultConfig(now);
  const record = input as Record<string, unknown>;
  return {
    version: 1,
    enabled: record.enabled === false ? false : true,
    snippets: normalizeSnippets(record.snippets, now),
    sources: normalizeSources(record.sources, now),
    sourceOverrides: normalizeSourceOverrides(record.sourceOverrides),
    updatedAt: readTimestamp(record.updatedAt, now),
  };
}

export function normalizeSnapshot(
  input: unknown,
  now: number = Date.now(),
): CssSnippetsSnapshot {
  if (!input || typeof input !== "object") return createDefaultSnapshot(now);
  const record = input as Record<string, unknown>;
  if (record.config && typeof record.config === "object") {
    const sources = Array.isArray(record.sources)
      ? (record.sources as ResolvedCssSource[])
      : [];
    return {
      config: normalizeConfig(record.config, now),
      sources,
      loadedAt: readTimestamp(record.loadedAt, now),
    };
  }
  // Backwards compatibility with legacy cached CssSnippetsConfig payloads.
  return {
    config: normalizeConfig(input, now),
    sources: [],
    loadedAt: readTimestamp(record.updatedAt, now),
  };
}

/** Sorted copy, ascending by `order`. */
export function orderSnippets(snippets: readonly CssSnippet[]): CssSnippet[] {
  return [...snippets].sort((a, b) => a.order - b.order);
}

/** Sorted copy, ascending by `order`. */
export function orderSources<T extends { order: number }>(sources: readonly T[]): T[] {
  return [...sources].sort((a, b) => a.order - b.order);
}

/** Moves one item up (-1) or down (+1) and re-numbers the whole list. */
function moveOrdered<T extends { id: string; order: number; updatedAt: number }>(
  items: readonly T[],
  id: string,
  delta: -1 | 1,
  now: number,
): T[] {
  const ordered = orderSources(items);
  const index = ordered.findIndex((item) => item.id === id);
  if (index === -1) return ordered;
  const target = index + delta;
  if (target < 0 || target >= ordered.length) return ordered;
  const [moved] = ordered.splice(index, 1);
  ordered.splice(target, 0, moved);
  return ordered.map((item, position) => ({
    ...item,
    order: position,
    updatedAt: item.id === id ? now : item.updatedAt,
  }));
}

export function moveSnippet(
  snippets: readonly CssSnippet[],
  id: string,
  delta: -1 | 1,
  now: number = Date.now(),
): CssSnippet[] {
  return moveOrdered(snippets, id, delta, now);
}

export function moveSource(
  sources: readonly CssSnippetSource[],
  id: string,
  delta: -1 | 1,
  now: number = Date.now(),
): CssSnippetSource[] {
  return moveOrdered(sources, id, delta, now);
}

/** Escapes a snippet name so it can never close the comment early. */
function commentSafe(name: string): string {
  return name.replace(/\*\//g, "* /").replace(/[\r\n]+/g, " ");
}

/** Wraps CSS in a Markdown fenced block longer than any backtick run inside. */
export function formatCssCodeFence(css: string): string {
  const longest = css
    .match(/`+/g)
    ?.reduce((max, run) => Math.max(max, run.length), 2) ?? 2;
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}css\n${css.replace(/\r?\n$/, "")}\n${fence}`;
}

/**
 * Builds the stylesheet that gets injected. Disabled snippets, disabled sources,
 * and the master switch produce an empty string so callers can remove <style>.
 *
 * Cascade order: enabled external sources (ascending by source order) ->
 * local manual snippets (ascending by snippet order, highest priority).
 */
export function composeCss(
  config: CssSnippetsConfig,
  sources: readonly ResolvedCssSource[] = [],
): string {
  if (!config.enabled) return "";
  const parts: string[] = [];

  for (const source of orderSources(sources)) {
    if (!source.enabled) continue;
    for (const snippet of source.snippets) {
      if (!snippet.enabled || snippet.error || snippet.css.trim().length === 0) continue;
      const header = commentSafe(`${source.label} · ${snippet.name}`);
      parts.push(`/* ${header} */\n${snippet.css.trim()}`);
    }
  }

  for (const snippet of orderSnippets(config.snippets)) {
    if (!snippet.enabled || snippet.css.trim().length === 0) continue;
    parts.push(`/* ${commentSafe(snippet.name)} */\n${snippet.css.trim()}`);
  }

  if (parts.length === 0) return "";
  return `${parts.join("\n\n")}\n`;
}

export function composeSnapshotCss(snapshot: CssSnippetsSnapshot): string {
  return composeCss(snapshot.config, snapshot.sources);
}

export function totalCssLength(snippets: readonly Pick<CssSnippet, "css">[]): number {
  return snippets.reduce((sum, snippet) => sum + snippet.css.length, 0);
}

export function totalExternalCssLength(sources: readonly ResolvedCssSource[]): number {
  return sources.reduce(
    (sum, source) => sum + totalCssLength(source.snippets),
    0,
  );
}

export function isOverTotalBudget(snippets: readonly CssSnippet[]): boolean {
  return totalCssLength(snippets) > MAX_TOTAL_CSS_LENGTH;
}

/**
 * Cheap structural check: balanced braces and quotes, ignoring comments and
 * string contents. It is not a full CSS parser, but it catches the paste errors
 * people actually make, and it never rejects a stylesheet the browser accepts.
 */
export function checkCssBalance(css: string): CssValidation {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let line = 1;
  let openLine = 0;

  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];
    const next = css[index + 1];
    if (char === "\n") line += 1;

    if (quote) {
      if (char === "\\") {
        index += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }

    if (char === "/" && next === "*") {
      const end = css.indexOf("*/", index + 2);
      if (end === -1) {
        return {
          ok: false,
          message: `第 ${line} 行的 /* 注释没有闭合`,
        };
      }
      for (let scan = index; scan < end; scan += 1) {
        if (css[scan] === "\n") line += 1;
      }
      index = end + 1;
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }

    if (char === "{") {
      depth += 1;
      openLine = line;
      continue;
    }

    if (char === "}") {
      depth -= 1;
      if (depth < 0) {
        return { ok: false, message: `第 ${line} 行多了一个 }` };
      }
      continue;
    }
  }

  if (quote) {
    return { ok: false, message: "引号没有闭合" };
  }
  if (depth > 0) {
    return { ok: false, message: `第 ${openLine} 行的 { 没有闭合` };
  }
  return { ok: true };
}
