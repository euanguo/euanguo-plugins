#!/usr/bin/env node

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Dependency wall for bb-plugin-belay:
 *   - Entire plugin: ZERO @ast-grep/*, ZERO node:sqlite, ZERO better-sqlite3
 *   - belay-core/:   pure core — zero node:*, @get-bb/*, react, or outer layers
 *   - belay-host/:   non-native host physics — no @ast-grep/*, sqlite, @get-bb/*, react, host/server/ui
 *   - lib/:          pure contracts — zero node:*, @get-bb/*, sqlite, @ast-grep/*, react, host/server/ui
 *   - host/:         machine wiring — no @get-bb/*, react, @ast-grep/*, sqlite, server/ui
 *   - server.ts / server/: no belay-host/, host/, sqlite, @ast-grep/*, react
 *   - app.tsx / components/ / hooks/: no server/, belay-host/, host/, node:*, sqlite, @ast-grep/*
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

const NODE_BUILTIN = /^node:/u;
const NODE_SQLITE = /^node:sqlite(?:\/|$)/u;
const BETTER_SQLITE = /^better-sqlite3(?:\/|$)/u;
const AST_GREP = /^@ast-grep(?:\/|$)/u;
const PLUGIN_SDK = /^@get-bb\/plugin-sdk(?:\/|$)/u;
const REACT = /^react(?:-dom)?(?:\/|$)/u;

const GLOBAL_FORBIDDEN = [
  { test: AST_GREP, label: "@ast-grep/* (must stay in external belay CLI)" },
  { test: NODE_SQLITE, label: "node:sqlite" },
  { test: BETTER_SQLITE, label: "better-sqlite3" },
];

const LAYER_RULES = {
  "belay-core": {
    rule: "belay-core/ must stay pure (no node:*, @get-bb/*, react, or outer layers)",
    forbiddenPackages: [
      { test: NODE_BUILTIN, label: "node:* builtin" },
      { test: PLUGIN_SDK, label: "@get-bb/plugin-sdk" },
      { test: REACT, label: "react / react-dom" },
    ],
    forbiddenLayers: ["belay-host", "host", "server", "components", "hooks", "app-entry", "host-entry", "server-entry"],
  },
  "belay-host": {
    rule: "belay-host/ owns non-native host physics (no @get-bb/*, react, host/, server/, UI)",
    forbiddenPackages: [
      { test: PLUGIN_SDK, label: "@get-bb/plugin-sdk" },
      { test: REACT, label: "react / react-dom" },
    ],
    forbiddenLayers: ["host", "server", "components", "hooks", "app-entry", "host-entry", "server-entry"],
  },
  lib: {
    rule: "lib/ owns pure contracts (no node:*, @get-bb/*, react, host, server, UI)",
    forbiddenPackages: [
      { test: NODE_BUILTIN, label: "node:* builtin" },
      { test: PLUGIN_SDK, label: "@get-bb/plugin-sdk" },
      { test: REACT, label: "react / react-dom" },
    ],
    forbiddenLayers: ["belay-host", "host", "server", "components", "hooks", "app-entry", "host-entry", "server-entry"],
  },
  host: {
    rule: "host/ owns machine physics (no @get-bb/*, react, server, UI)",
    forbiddenPackages: [
      { test: PLUGIN_SDK, label: "@get-bb/plugin-sdk" },
      { test: REACT, label: "react / react-dom" },
    ],
    forbiddenLayers: ["server", "components", "hooks", "app-entry", "host-entry", "server-entry"],
  },
  "server-entry": {
    rule: "server.ts must not import belay-host/, host/, or UI layers",
    forbiddenPackages: [{ test: REACT, label: "react / react-dom" }],
    forbiddenLayers: ["belay-host", "host", "components", "hooks", "app-entry", "host-entry"],
  },
  server: {
    rule: "server/ must not import belay-host/, host/, or UI layers",
    forbiddenPackages: [{ test: REACT, label: "react / react-dom" }],
    forbiddenLayers: ["belay-host", "host", "components", "hooks", "app-entry", "host-entry"],
  },
  "app-entry": {
    rule: "app.tsx must not import node:*, server/, belay-host/, or host/",
    forbiddenPackages: [
      { test: NODE_BUILTIN, label: "node:* builtin" },
      { test: /^@get-bb\/plugin-sdk$/u, label: "@get-bb/plugin-sdk root entry" },
      { test: /^@get-bb\/plugin-sdk\/(?!app$)/u, label: "non-app @get-bb/plugin-sdk subpath" },
    ],
    forbiddenLayers: ["belay-host", "host", "server", "server-entry", "host-entry"],
  },
  components: {
    rule: "components/ must not import node:*, server/, belay-host/, or host/",
    forbiddenPackages: [
      { test: NODE_BUILTIN, label: "node:* builtin" },
      { test: /^@get-bb\/plugin-sdk$/u, label: "@get-bb/plugin-sdk root entry" },
      { test: /^@get-bb\/plugin-sdk\/(?!app$)/u, label: "non-app @get-bb/plugin-sdk subpath" },
    ],
    forbiddenLayers: ["belay-host", "host", "server", "server-entry", "host-entry", "app-entry"],
  },
  hooks: {
    rule: "hooks/ must not import node:*, server/, belay-host/, or host/",
    forbiddenPackages: [
      { test: NODE_BUILTIN, label: "node:* builtin" },
      { test: /^@get-bb\/plugin-sdk$/u, label: "@get-bb/plugin-sdk root entry" },
      { test: /^@get-bb\/plugin-sdk\/(?!app$)/u, label: "non-app @get-bb/plugin-sdk subpath" },
    ],
    forbiddenLayers: ["belay-host", "host", "server", "server-entry", "host-entry", "app-entry"],
  },
};

const RAW_CONTROL = /<(button|input|select|textarea)(?=[\s/>])/u;

function parseArgs(argv) {
  const args = { root: DEFAULT_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root requires a directory path");
      args.root = path.resolve(value);
    } else if (token === "-h" || token === "--help") {
      console.log("Usage: node scripts/check-boundaries.mjs [--root <plugin-root>]");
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
    const absDir = path.join(root, relativeDir);
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const relPath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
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

export function layerOf(relPath) {
  if (relPath === "server.ts") return "server-entry";
  if (relPath === "host.ts") return "host-entry";
  if (relPath === "app.tsx") return "app-entry";
  if (relPath.startsWith("belay-core/")) return "belay-core";
  if (relPath.startsWith("belay-host/")) return "belay-host";
  if (relPath.startsWith("lib/")) return "lib";
  if (relPath.startsWith("host/")) return "host";
  if (relPath.startsWith("server/")) return "server";
  if (relPath.startsWith("components/")) return "components";
  if (relPath.startsWith("hooks/")) return "hooks";
  if (relPath.startsWith("bb-ui/")) return "bb-ui";
  return "other";
}

export function collectImportSpecifiers(source) {
  const specifiers = [];
  let inBlockComment = false;
  let statement = null;
  let statementLine = 0;
  let lineNumber = 0;

  for (const rawLine of source.split(/\r?\n/u)) {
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
      if (!/^(?:import\b|export\s*(?:\{|\*|type\s*\{|type\s*\*))/u.test(trimmed)) continue;
      statement = trimmed;
      statementLine = lineNumber;
    } else {
      statement += ` ${trimmed}`;
    }
    const sideEffect = statement.match(/^import\s*(["'])([^"']+)\1/u);
    if (sideEffect) {
      specifiers.push({ specifier: sideEffect[2], line: statementLine });
      statement = null;
      continue;
    }
    const fromMatch = statement.match(/\bfrom\s*(["'])([^"']+)\1/u);
    if (fromMatch) {
      specifiers.push({ specifier: fromMatch[2], line: statementLine });
      statement = null;
      continue;
    }
    if (trimmed.endsWith(";")) statement = null;
  }
  return specifiers;
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
}

function resolveImportTarget(fromFile, specifier) {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const joined = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
    return { kind: "relative", target: joined.replace(/\/+$/u, "") };
  }
  if (specifier.startsWith("@/")) {
    return { kind: "relative", target: path.posix.normalize(specifier.slice(2)) };
  }
  return { kind: "package", target: specifier };
}

function isKernelAllowedRelativeTarget(target) {
  return (
    target === "belay-core/domain" ||
    target.startsWith("belay-core/domain/") ||
    target === "belay-core/kernel" ||
    target.startsWith("belay-core/kernel/")
  );
}

function findCycles(graph) {
  const state = new Map();
  const stack = [];
  const cycles = [];
  function visit(node) {
    const current = state.get(node) ?? "unvisited";
    if (current === "done") return;
    if (current === "visiting") {
      cycles.push([...stack.slice(stack.indexOf(node)), node]);
      return;
    }
    state.set(node, "visiting");
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (graph.has(next)) visit(next);
    }
    stack.pop();
    state.set(node, "done");
  }
  for (const node of graph.keys()) {
    if ((state.get(node) ?? "unvisited") === "unvisited") visit(node);
  }
  return cycles;
}

export function inspect(root) {
  const files = collectProductionFiles(root);
  const fileSet = new Set(files);
  const graph = new Map(files.map((f) => [f, []]));
  const violations = [];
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

      if (resolved.kind === "package") {
        let hitGlobal = false;
        for (const forbidden of GLOBAL_FORBIDDEN) {
          if (forbidden.test.test(specifier)) {
            violations.push({
              file,
              line,
              message: `global rule forbids importing "${specifier}" (${forbidden.label}).`,
            });
            hitGlobal = true;
            break;
          }
        }
        if (hitGlobal || !rules) continue;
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

      if (
        file.startsWith("belay-core/kernel/") &&
        !isKernelAllowedRelativeTarget(resolved.target)
      ) {
        violations.push({
          file,
          line,
          message: `belay-core/kernel/ imports ${resolved.target}; kernel may only import belay-core/domain/ or belay-core/kernel/.`,
        });
      } else if (rules) {
        const targetLayer = layerOf(resolved.target);
        if (rules.forbiddenLayers.includes(targetLayer)) {
          violations.push({
            file,
            line,
            message: `${layer}/ imports ${resolved.target} (${targetLayer}); ${rules.rule}.`,
          });
        }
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

function main() {
  const { root } = parseArgs(process.argv.slice(2));
  const report = inspect(root);
  if (report.violations.length > 0) {
    console.error(`[check-boundaries] ${report.violations.length} boundary violation(s):`);
    for (const v of report.violations) {
      const where = v.line > 0 ? `${v.file}:${v.line}` : v.file;
      console.error(`  - ${where}: ${v.message}`);
    }
    process.exit(1);
  }
  console.log(
    `[check-boundaries] Passed (${report.files} production file(s), ${report.imports} static import(s), 0 cycles).`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
