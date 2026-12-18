#!/usr/bin/env node

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The dependency wall: four layers, strictly one direction, no cycles, and no
 * hand-rolled form controls in the UI layer.
 *
 *   lib/         pure domain: no Node, no BB SDK, no SQLite, no React
 *   kernel/      pure graph engine: lib only, no Node IO, no BB SDK
 *   host/        machine physics: lib + node:*, never the BB SDK or React
 *   components/  React UI: lib, hooks, @bb-ui/*, @get-bb/plugin-sdk/app
 *
 * Usage: node scripts/check-boundaries.mjs [--root <plugin-root>]
 */

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, "..");

const EXCLUDED_DIRS = new Set([
  ".git",
  "bb-ui",
  "coverage",
  "dist",
  "node_modules",
  "scripts",
  "test",
]);

const PRODUCTION_EXTENSIONS = new Set([".ts", ".tsx"]);

const NODE_BUILTIN = /^node:/;
const PLUGIN_SDK = /^@get-bb\/plugin-sdk(?:\/|$)/;
const PLUGIN_SDK_APP = "@get-bb/plugin-sdk/app";
const SQLITE = /^better-sqlite3(?:\/|$)/;
const REACT = /^react(?:-dom)?(?:\/|$)/;

/** Rules are declarative so a violation message can name the exact reason. */
const LAYER_RULES = {
  lib: {
    rule: "lib/ must not depend on Node, the BB SDK, SQLite, React, or any layer above it",
    forbiddenPackages: [
      { test: NODE_BUILTIN, label: "node:* builtin" },
      { test: PLUGIN_SDK, label: "@get-bb/plugin-sdk" },
      { test: SQLITE, label: "better-sqlite3" },
      { test: REACT, label: "react / react-dom" },
    ],
    forbiddenLayers: ["kernel", "host", "server", "components", "entry"],
  },
  kernel: {
    rule: "kernel/ is a pure graph engine: only lib/ and pure packages",
    forbiddenPackages: [
      { test: /^node:(?:fs|child_process)(?:\/|$)/, label: "node:fs / node:child_process" },
      { test: PLUGIN_SDK, label: "@get-bb/plugin-sdk" },
      { test: SQLITE, label: "better-sqlite3" },
      { test: REACT, label: "react / react-dom" },
    ],
    forbiddenLayers: ["host", "server", "components", "entry"],
  },
  host: {
    rule: "host/ owns machine physics: no BB SDK, no React, nothing above it",
    forbiddenPackages: [
      { test: PLUGIN_SDK, label: "@get-bb/plugin-sdk" },
      { test: REACT, label: "react / react-dom" },
    ],
    forbiddenLayers: ["kernel", "server", "components", "entry"],
  },
  components: {
    rule: "components/ render UI: no Node, no host/kernel/server, only @get-bb/plugin-sdk/app",
    forbiddenPackages: [
      { test: NODE_BUILTIN, label: "node:* builtin" },
      { test: /^@get-bb\/plugin-sdk$/, label: "@get-bb/plugin-sdk root entry" },
      {
        test: /^@get-bb\/plugin-sdk\/(?!app$)/,
        label: "non-app @get-bb/plugin-sdk subpath",
      },
    ],
    forbiddenLayers: ["kernel", "host", "server", "entry"],
  },
};

/** Raw form controls are banned in components/; @bb-ui/* primitives own them. */
const RAW_CONTROL = /<(button|input|select|textarea)(?=[\s/>])/;

function parseArgs(argv) {
  const args = { root: DEFAULT_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root requires a directory path");
      args.root = path.resolve(value);
    } else if (token === "-h" || token === "--help") {
      console.log(
        "Usage: node scripts/check-boundaries.mjs [--root <plugin-root>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

function collectProductionFiles(root) {
  const files = [];

  function walk(relativeDir) {
    const absoluteDir = path.join(root, relativeDir);
    for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const relativePath = relativeDir
        ? `${relativeDir}/${entry.name}`
        : entry.name;
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        walk(relativePath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!PRODUCTION_EXTENSIONS.has(path.extname(entry.name))) continue;
      files.push(relativePath);
    }
  }

  walk("");
  return files.sort((a, b) => a.localeCompare(b));
}

/** Layer of a root-relative production path. */
export function layerOf(relativePath) {
  if (relativePath === "server.ts" || relativePath === "host.ts" || relativePath === "app.tsx") {
    return "entry";
  }
  if (relativePath.startsWith("lib/")) return "lib";
  if (relativePath.startsWith("kernel/")) return "kernel";
  if (relativePath.startsWith("host/")) return "host";
  if (relativePath.startsWith("server/")) return "server";
  if (relativePath.startsWith("components/")) return "components";
  if (relativePath.startsWith("hooks/")) return "hooks";
  if (relativePath.startsWith("bb-ui/")) return "bb-ui";
  return "other";
}

/**
 * Static `import` / `export ... from` specifiers with their line numbers.
 *
 * Only statement-leading keywords count, so a string or a comment that happens
 * to contain the word "import" is ignored. Dynamic `import()` is not static and
 * is deliberately skipped.
 */
export function collectImportSpecifiers(source) {
  const specifiers = [];
  let inBlockComment = false;
  let statement = null;
  let statementLine = 0;
  let lineNumber = 0;

  for (const rawLine of source.split(/\r?\n/)) {
    lineNumber += 1;
    let line = rawLine;

    if (inBlockComment) {
      const end = line.indexOf("*/");
      if (end === -1) continue;
      line = line.slice(end + 2);
      inBlockComment = false;
    }

    const blockStart = line.indexOf("/*");
    if (blockStart !== -1 && line.indexOf("*/", blockStart + 2) === -1) {
      inBlockComment = true;
      line = line.slice(0, blockStart);
    }

    const trimmed = line.trim();
    if (statement === null) {
      const startsImport = /^import\b/.test(trimmed);
      const startsReExport = /^export\s*(?:\{|\*|type\s*\{|type\s*\*)/.test(trimmed);
      if (!startsImport && !startsReExport) continue;
      statement = trimmed;
      statementLine = lineNumber;
    } else {
      statement += ` ${trimmed}`;
    }

    const sideEffect = statement.match(/^import\s*(["'])([^"']+)\1/);
    if (sideEffect) {
      specifiers.push({ specifier: sideEffect[2], line: statementLine });
      statement = null;
      continue;
    }

    const fromMatch = statement.match(/\bfrom\s*(["'])([^"']+)\1/);
    if (fromMatch) {
      specifiers.push({ specifier: fromMatch[2], line: statementLine });
      statement = null;
      continue;
    }

    if (trimmed.endsWith(";")) statement = null;
  }

  return specifiers;
}

/** Strip comments so the raw-control scan sees code, not prose. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

function resolveRelativeTarget(fromFile, specifier) {
  const directory = path.posix.dirname(fromFile);
  const joined = path.posix.normalize(path.posix.join(directory, specifier));
  return joined.replace(/\/+$/u, "");
}

function resolveImportTarget(fromFile, specifier) {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return { kind: "relative", target: resolveRelativeTarget(fromFile, specifier) };
  }
  if (specifier.startsWith("@/")) {
    return { kind: "relative", target: path.posix.normalize(specifier.slice(2)) };
  }
  return { kind: "package", target: specifier };
}

/**
 * Inspect a plugin root without exiting: the test suite reuses this to prove
 * the gate rejects synthetic violations.
 */
export function inspect(root) {
  const files = collectProductionFiles(root);
  const violations = [];
  const fileSet = new Set(files);
  const graph = new Map(files.map((file) => [file, []]));
  let importCount = 0;

  for (const file of files) {
    const source = readFileSync(path.join(root, file), "utf8");
    const layer = layerOf(file);
    const rules = LAYER_RULES[layer];

    if (layer === "components") {
      const match = stripComments(source).match(RAW_CONTROL);
      if (match) {
        const rawTag = match[0].replace(/^</u, "");
        const offset = source.indexOf(match[0]);
        const line = offset >= 0 ? source.slice(0, offset).split("\n").length : 0;
        violations.push({
          file,
          line,
          message: `components/ uses raw <${rawTag}>; use the @bb-ui/* primitive instead.`,
        });
      }
    }

    for (const { specifier, line } of collectImportSpecifiers(source)) {
      importCount += 1;
      const resolved = resolveImportTarget(file, specifier);

      if (!rules) continue;

      if (resolved.kind === "package") {
        for (const forbidden of rules.forbiddenPackages) {
          if (forbidden.test.test(specifier)) {
            violations.push({
              file,
              line,
              message: `${layer}/ imports "${specifier}" (${forbidden.label}); ${rules.rule}.`,
            });
            break;
          }
        }
        continue;
      }

      const targetLayer = layerOf(resolved.target);
      if (rules.forbiddenLayers.includes(targetLayer)) {
        violations.push({
          file,
          line,
          message: `${layer}/ imports ${resolved.target} (${targetLayer}); ${rules.rule}.`,
        });
      }

      if (fileSet.has(resolved.target)) {
        graph.get(file)?.push(resolved.target);
      }
    }
  }

  for (const cycle of findCycles(graph)) {
    violations.push({
      file: cycle[0],
      line: 0,
      message: `circular dependency: ${cycle.join(" -> ")}.`,
    });
  }

  return { files: files.length, imports: importCount, violations };
}

/** Depth-first cycle detection over the relative-import graph. */
function findCycles(graph) {
  const state = new Map();
  const stack = [];
  const cycles = [];

  function visit(node) {
    const current = state.get(node) ?? "unvisited";
    if (current === "done") return;
    if (current === "visiting") {
      const start = stack.indexOf(node);
      cycles.push([...stack.slice(start), node]);
      return;
    }

    state.set(node, "visiting");
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue;
      visit(next);
    }
    stack.pop();
    state.set(node, "done");
  }

  for (const node of graph.keys()) {
    if ((state.get(node) ?? "unvisited") === "unvisited") visit(node);
  }

  return cycles;
}

function main() {
  const { root } = parseArgs(process.argv.slice(2));
  const report = inspect(root);

  if (report.violations.length > 0) {
    console.error(
      `[check-boundaries] ${report.violations.length} boundary violation(s):`,
    );
    for (const violation of report.violations) {
      const where = violation.line > 0 ? `${violation.file}:${violation.line}` : violation.file;
      console.error(`  - ${where}: ${violation.message}`);
    }
    process.exit(1);
  }

  console.log(
    `[check-boundaries] Passed (${report.files} production file(s), ` +
      `${report.imports} static import(s), 4 layers, 0 cycles).`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
