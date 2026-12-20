#!/usr/bin/env node

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Structural wall for bb-plugin-belay: enforces <= 500 lines per hand-written
 * `.ts` / `.tsx` file (excludes generated `bb-ui/` and mirrored `belay-core/` /
 * `belay-host/` directories which are verified by their upstream manifests).
 *
 * Usage: node scripts/check-structure.mjs [--root <plugin-root>]
 */

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, "..");

const EXCLUDED_DIRS = new Set([
  ".git",
  "bb-ui",
  "belay-core",
  "belay-host",
  "coverage",
  "dist",
  "node_modules",
  "scripts",
  "test",
]);

const PRODUCTION_EXTENSIONS = new Set([".ts", ".tsx"]);
export const MAX_FILE_LINES = 500;

function parseArgs(argv) {
  const args = { root: DEFAULT_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root requires a directory path");
      args.root = path.resolve(value);
    } else if (token === "-h" || token === "--help") {
      console.log("Usage: node scripts/check-structure.mjs [--root <plugin-root>]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

export function countLines(text) {
  if (text.length === 0) return 0;
  const lines = text.split("\n");
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

function collectFiles(root) {
  const files = [];
  function walk(relDir) {
    const absDir = path.join(root, relDir);
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        walk(relPath);
      } else if (entry.isFile() && PRODUCTION_EXTENSIONS.has(path.extname(entry.name))) {
        files.push(relPath);
      }
    }
  }
  walk("");
  return files.sort((a, b) => a.localeCompare(b));
}

export function inspect(root) {
  const files = collectFiles(root);
  const rows = [];
  const oversized = [];
  for (const relPath of files) {
    const absPath = path.join(root, relPath);
    if (!statSync(absPath).isFile()) continue;
    const lines = countLines(readFileSync(absPath, "utf8"));
    rows.push({ path: relPath, lines });
    if (lines > MAX_FILE_LINES) {
      oversized.push({ path: relPath, lines });
    }
  }
  return { files: files.length, rows, oversized };
}

function main() {
  const { root } = parseArgs(process.argv.slice(2));
  const report = inspect(root);
  if (report.oversized.length > 0) {
    console.error(`[check-structure] ${report.oversized.length} oversized file(s):`);
    for (const f of report.oversized) {
      console.error(`  - ${f.path}: ${f.lines} lines exceeds ${MAX_FILE_LINES}-line limit.`);
    }
    process.exit(1);
  }
  const maxLines = Math.max(0, ...report.rows.map((r) => r.lines));
  console.log(
    `[check-structure] Passed (${report.files} hand-written file(s); max file ${maxLines}/${MAX_FILE_LINES} lines).`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
