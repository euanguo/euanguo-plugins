import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { safeRelativePath } from "../support/fs-safe.ts";

/**
 * Best-effort nearest enclosing symbol scan for review findings.
 *
 * One batched call per round reads each referenced file once and walks upward
 * at most 80 lines looking for a function, class, method, arrow declaration,
 * or Python/Rust/Go function declaration. Pure read-only.
 */

const MAX_LOOKBACK_LINES = 80;
const MAX_FILE_BYTES = 1024 * 1024;

const RESERVED = new Set([
  "if", "for", "while", "switch", "catch", "with", "else", "return", "await", "new",
  "typeof", "instanceof", "function", "class", "def", "fn", "func", "do", "try",
]);

const SYMBOL_PATTERNS: readonly RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/u,
  /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/u,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/u,
  /^\s*(?:export\s+)?(?:async\s+)?def\s+([A-Za-z_]\w*)/u,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/u,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/u,
  /^\s*(?:(?:public|private|protected|static|final|abstract|synchronized)\s+)+[\w<>\[\],.?]+\s+([A-Za-z_$][\w$]*)\s*\(/u,
  /^\s*(?:(?:public|private|protected|static|async|readonly|override|abstract|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/u,
];

function matchSymbol(line: string): string | null {
  for (const pattern of SYMBOL_PATTERNS) {
    const match = pattern.exec(line);
    const name = match?.[1];
    if (name && !RESERVED.has(name)) return name.slice(0, 160);
  }
  return null;
}

function readLines(repoPath: string, relative: string): readonly string[] | null {
  const absolute = path.join(repoPath, relative);
  try {
    const stats = statSync(absolute);
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) return null;
    return readFileSync(absolute, "utf8").split(/\r?\n/u);
  } catch {
    return null;
  }
}

export async function extractSymbolAnchors(input: {
  readonly repoPath: string;
  readonly locations: readonly { readonly file: string; readonly line: number }[];
}): Promise<{ anchors: Record<string, string | null> }> {
  const cache = new Map<string, readonly string[] | null>();
  const anchors: Record<string, string | null> = {};
  for (const location of input.locations) {
    const key = `${location.file}:${location.line}`;
    if (Object.hasOwn(anchors, key)) continue;
    const relative = safeRelativePath(location.file);
    if (relative === null) {
      anchors[key] = null;
      continue;
    }
    if (!cache.has(relative)) cache.set(relative, readLines(input.repoPath, relative));
    const lines = cache.get(relative) ?? null;
    if (lines === null || lines.length === 0) {
      anchors[key] = null;
      continue;
    }
    const start = Math.min(Math.max(0, location.line - 1), lines.length - 1);
    const floor = Math.max(0, start - MAX_LOOKBACK_LINES + 1);
    let found: string | null = null;
    for (let index = start; index >= floor; index -= 1) {
      const line = lines[index];
      if (line === undefined) continue;
      const symbol = matchSymbol(line);
      if (symbol !== null) {
        found = symbol;
        break;
      }
    }
    anchors[key] = found;
  }
  return { anchors };
}
