#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Structural size monitor for bb-plugin-belay: tracks hand-written `.ts` / `.tsx`
 * files (excluding generated `bb-ui/` and mirrored `belay-core/` / `belay-host/`)
 * against a non-blocking soft guideline (default 1000 lines; dynamically configurable
 * via CLI flags, env vars, or `.belay/structure.json`).
 *
 * Usage: node scripts/check-structure.mjs [--root <plugin-root>] [--soft-limit <n|none>] [--hard-limit <n|none>] [--strict]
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
export const DEFAULT_SOFT_FILE_LINES = 1000;
export const DEFAULT_HARD_FILE_LINES = null;

function parseLimit(raw, label) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === "" || trimmed === "none" || trimmed === "off" || trimmed === "0") {
      return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new Error(`Invalid ${label}: ${raw}`);
    }
    return parsed;
  }
  if (typeof raw === "number") {
    if (raw === 0) return null;
    if (!Number.isInteger(raw) || raw < 1) {
      throw new Error(`Invalid ${label}: ${raw}`);
    }
    return raw;
  }
  throw new Error(`Invalid ${label}: ${String(raw)}`);
}

function loadStructureConfig(root) {
  const configPath = path.join(root, ".belay", "structure.json");
  if (!existsSync(configPath)) return {};
  const parsed = JSON.parse(readFileSync(configPath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid structure config (expected JSON object): ${configPath}`);
  }
  const overrides = {};
  if (
    parsed.overrides &&
    typeof parsed.overrides === "object" &&
    !Array.isArray(parsed.overrides)
  ) {
    for (const [relPath, rawLimit] of Object.entries(parsed.overrides)) {
      const normalized = relPath.replaceAll("\\", "/").replace(/^\.\//u, "");
      const limit = parseLimit(rawLimit, `overrides["${normalized}"]`);
      if (limit !== undefined) overrides[normalized] = limit;
    }
  }
  return {
    softLimit:
      parsed.softLimit === null ? null : parseLimit(parsed.softLimit, "structure.json softLimit"),
    hardLimit:
      parsed.hardLimit === null ? null : parseLimit(parsed.hardLimit, "structure.json hardLimit"),
    overrides,
  };
}

function parseArgs(argv) {
  const args = { root: DEFAULT_ROOT, softLimit: undefined, hardLimit: undefined, strict: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root requires a directory path");
      args.root = path.resolve(value);
    } else if (token === "--soft-limit") {
      args.softLimit = parseLimit(argv[++i], "--soft-limit");
    } else if (token === "--hard-limit") {
      args.hardLimit = parseLimit(argv[++i], "--hard-limit");
    } else if (token === "--strict") {
      args.strict = true;
    } else if (token === "-h" || token === "--help") {
      console.log(
        "Usage: node scripts/check-structure.mjs [--root <plugin-root>] [--soft-limit <n|none>] [--hard-limit <n|none>] [--strict]",
      );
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

function resolveLimit(optionVal, envVal, fileVal, fallback) {
  if (optionVal !== undefined) return optionVal;
  if (envVal !== undefined) return envVal;
  if (fileVal !== undefined) return fileVal;
  return fallback;
}

export function inspect(root, options = {}) {
  const fileConfig = loadStructureConfig(root);
  const envSoft = parseLimit(process.env.BELAY_SOFT_FILE_LINES, "BELAY_SOFT_FILE_LINES");
  const envHard = parseLimit(process.env.BELAY_HARD_FILE_LINES, "BELAY_HARD_FILE_LINES");

  const softLimit = resolveLimit(
    options.softLimit,
    envSoft,
    fileConfig.softLimit,
    DEFAULT_SOFT_FILE_LINES,
  );
  const hardLimit = resolveLimit(
    options.hardLimit,
    envHard,
    fileConfig.hardLimit,
    DEFAULT_HARD_FILE_LINES,
  );
  const overrides = { ...(fileConfig.overrides ?? {}), ...(options.overrides ?? {}) };
  const strict = options.strict === true;

  const files = collectFiles(root);
  const rows = [];
  const warnings = [];
  const oversized = [];
  for (const relPath of files) {
    const absPath = path.join(root, relPath);
    if (!statSync(absPath).isFile()) continue;
    const lines = countLines(readFileSync(absPath, "utf8"));
    rows.push({ path: relPath, lines });
    const fileSoft = Object.hasOwn(overrides, relPath) ? overrides[relPath] : softLimit;
    if (hardLimit !== null && lines > hardLimit) {
      oversized.push({ path: relPath, lines, limit: hardLimit });
    } else if (fileSoft !== null && lines > fileSoft) {
      if (strict) {
        oversized.push({ path: relPath, lines, limit: fileSoft });
      } else {
        warnings.push({ path: relPath, lines, limit: fileSoft });
      }
    }
  }
  return { files: files.length, rows, softLimit, hardLimit, warnings, oversized };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const report = inspect(args.root, args);
  if (report.warnings.length > 0) {
    console.warn(`[check-structure] ${report.warnings.length} soft warning(s) (non-blocking):`);
    for (const w of report.warnings) {
      console.warn(`  - ${w.path}: ${w.lines} lines exceeds soft guideline ${w.limit}.`);
    }
  }
  if (report.oversized.length > 0) {
    console.error(`[check-structure] ${report.oversized.length} oversized file(s):`);
    for (const f of report.oversized) {
      console.error(`  - ${f.path}: ${f.lines} lines exceeds ${f.limit}-line limit.`);
    }
    process.exit(1);
  }
  const maxLines = Math.max(0, ...report.rows.map((r) => r.lines));
  const softLabel = report.softLimit === null ? "off" : `${report.softLimit} soft`;
  const hardLabel = report.hardLimit === null ? "" : `, ${report.hardLimit} hard`;
  console.log(
    `[check-structure] Passed (${report.files} hand-written file(s); max file ${maxLines}, limit ${softLabel}${hardLabel}).`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
