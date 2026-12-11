import {
  MAX_SNIPPETS,
  MAX_SNIPPET_CSS_LENGTH,
  MAX_SNIPPET_NAME_LENGTH,
  MAX_TOTAL_CSS_LENGTH,
} from "./constants.ts";
import type {
  CssSnippet,
  CssSnippetsConfig,
  CssValidation,
} from "./types.ts";

/**
 * Pure config helpers. Nothing here touches the DOM, SQLite or React, so the
 * whole surface is testable in `node --test`.
 */

export function createDefaultConfig(now: number = Date.now()): CssSnippetsConfig {
  return { version: 1, enabled: true, snippets: [], updatedAt: now };
}

export function makeSnippetId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `snip_${uuid}`;
  return `snip_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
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
    updatedAt: readTimestamp(record.updatedAt, now),
  };
}

/** Sorted copy, ascending by `order`. */
export function orderSnippets(snippets: readonly CssSnippet[]): CssSnippet[] {
  return [...snippets].sort((a, b) => a.order - b.order);
}

/** Moves one snippet up (-1) or down (+1) and re-numbers the whole list. */
export function moveSnippet(
  snippets: readonly CssSnippet[],
  id: string,
  delta: -1 | 1,
  now: number = Date.now(),
): CssSnippet[] {
  const ordered = orderSnippets(snippets);
  const index = ordered.findIndex((snippet) => snippet.id === id);
  if (index === -1) return ordered;
  const target = index + delta;
  if (target < 0 || target >= ordered.length) return ordered;
  const [moved] = ordered.splice(index, 1);
  ordered.splice(target, 0, moved);
  return ordered.map((snippet, position) => ({
    ...snippet,
    order: position,
    updatedAt: snippet.id === id ? now : snippet.updatedAt,
  }));
}

/** Escapes a snippet name so it can never close the comment early. */
function commentSafe(name: string): string {
  return name.replace(/\*\//g, "* /").replace(/[\r\n]+/g, " ");
}

/**
 * Builds the stylesheet that gets injected. Disabled snippets and the master
 * switch produce an empty string, so the caller can remove the <style>.
 */
export function composeCss(config: CssSnippetsConfig): string {
  if (!config.enabled) return "";
  const parts = orderSnippets(config.snippets)
    .filter((snippet) => snippet.enabled && snippet.css.trim().length > 0)
    .map((snippet) => `/* ${commentSafe(snippet.name)} */\n${snippet.css.trim()}`);
  if (parts.length === 0) return "";
  return `${parts.join("\n\n")}\n`;
}

export function totalCssLength(snippets: readonly CssSnippet[]): number {
  return snippets.reduce((sum, snippet) => sum + snippet.css.length, 0);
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
