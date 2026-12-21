#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Deterministic mirror script syncing Belay's pure core (`belay-core/`) and
 * non-native host physics (`belay-host/`) from a sibling Belay checkout.
 *
 * Excludes `src/host/ast/`, `src/host/diff/anti-goodhart.ts`, `src/adapters/`,
 * `src/cli/`, `src/mcp/`, and `src/loop/` so zero `@ast-grep/napi` or SQLite
 * runtime dependencies ever enter the BB plugin bundle.
 *
 * Usage:
 *   node scripts/sync-belay-core.mjs                    # sync from BELAY_SOURCE_DIR or ../../../belay
 *   node scripts/sync-belay-core.mjs --check            # verify local mirrors match .sync-manifest.json
 *   node scripts/sync-belay-core.mjs --check --against-source
 */

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_SOURCE_DIR = path.resolve(PLUGIN_ROOT, "../../../belay");
const CORE_DEST = path.join(PLUGIN_ROOT, "belay-core");
const HOST_DEST = path.join(PLUGIN_ROOT, "belay-host");
const MANIFEST_REL = "belay-core/.sync-manifest.json";
const MANIFEST_PATH = path.join(PLUGIN_ROOT, MANIFEST_REL);

const CORE_DIRS = ["domain", "kernel", "ports", "core"];
const HOST_DIRS = ["support", "git", "gates", "worktree", "skills", "crypto"];
const HOST_SINGLE_FILES = ["diff/parse-diff.ts"];

const CORE_FORBIDDEN_IMPORTS = [
  { test: /^node:/u, label: "node:* builtin" },
  { test: /^better-sqlite3(?:\/|$)/u, label: "better-sqlite3" },
  { test: /^@ast-grep(?:\/|$)/u, label: "@ast-grep/*" },
  { test: /^@get-bb(?:\/|$)/u, label: "@get-bb/*" },
];

const HOST_FORBIDDEN_IMPORTS = [
  { test: /^@ast-grep(?:\/|$)/u, label: "@ast-grep/*" },
  { test: /^node:sqlite(?:\/|$)/u, label: "node:sqlite" },
  { test: /^better-sqlite3(?:\/|$)/u, label: "better-sqlite3" },
  { test: /^\.\.\/ast(?:\/|$)/u, label: "../ast/*" },
  { test: /^@get-bb(?:\/|$)/u, label: "@get-bb/*" },
];

function parseArgs(argv) {
  const args = { check: false, againstSource: false };
  for (const token of argv) {
    if (token === "--check") {
      args.check = true;
    } else if (token === "--against-source") {
      args.check = true;
      args.againstSource = true;
    } else if (token === "-h" || token === "--help") {
      console.log(
        "Usage: node scripts/sync-belay-core.mjs [--check] [--against-source]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

function sha256(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function collectTsFiles(absDir, baseDir = absDir) {
  if (!existsSync(absDir)) return [];
  const results = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const absPath = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(absPath, baseDir));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      results.push(toPosix(path.relative(baseDir, absPath)));
    }
  }
  return results.sort();
}

function collectAllFiles(absDir, baseDir = absDir) {
  if (!existsSync(absDir)) return [];
  const results = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const absPath = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectAllFiles(absPath, baseDir));
    } else if (entry.isFile()) {
      results.push(toPosix(path.relative(baseDir, absPath)));
    }
  }
  return results.sort();
}

function extractStaticSpecifiers(source) {
  const specs = [];
  let inBlock = false;
  let stmt = null;
  for (const rawLine of source.split(/\r?\n/u)) {
    let line = rawLine;
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end === -1) continue;
      line = line.slice(end + 2);
      inBlock = false;
    }
    const start = line.indexOf("/*");
    if (start !== -1 && line.indexOf("*/", start + 2) === -1) {
      inBlock = true;
      line = line.slice(0, start);
    }
    const trimmed = line.trim();
    if (stmt === null) {
      if (!/^(?:import\b|export\s*(?:\{|\*|type\s*\{|type\s*\*))/u.test(trimmed)) continue;
      stmt = trimmed;
    } else {
      stmt += ` ${trimmed}`;
    }
    const sideEffect = stmt.match(/^import\s*(["'])([^"']+)\1/u);
    if (sideEffect) {
      specs.push(sideEffect[2]);
      stmt = null;
      continue;
    }
    const fromMatch = stmt.match(/\bfrom\s*(["'])([^"']+)\1/u);
    if (fromMatch) {
      specs.push(fromMatch[2]);
      stmt = null;
      continue;
    }
    if (trimmed.endsWith(";")) stmt = null;
  }
  return specs;
}

function transformHostSource(relInHost, content) {
  let out = content.replace(
    /(from\s+["'])\.\.\/\.\.\/(domain|kernel|ports|core)\//gu,
    "$1../../belay-core/$2/",
  );
  out = out.replace(
    /(from\s+["'])\.\.\/(domain|kernel|ports|core)\//gu,
    "$1../belay-core/$2/",
  );
  if (relInHost === "diff/parse-diff.ts") {
    const astTypeImport = 'import type { LineWindow } from "../ast/rules.ts";';
    if (!out.includes(astTypeImport)) {
      throw new Error(
        "sync-belay-core: expected LineWindow import in src/host/diff/parse-diff.ts not found",
      );
    }
    out = out.replace(
      astTypeImport,
      [
        "export interface LineWindow {",
        "  readonly start: number;",
        "  readonly end: number;",
        "}",
      ].join("\n"),
    );
  }
  return out;
}

function kernelRelativeImportError(destRel, spec) {
  if (!destRel.startsWith("belay-core/kernel/")) return null;
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(destRel), spec));
  if (resolved === "belay-core/core" || resolved.startsWith("belay-core/core/")) {
    return "belay-core/core/";
  }
  if (resolved === "belay-core/ports" || resolved.startsWith("belay-core/ports/")) {
    return "belay-core/ports/";
  }
  return null;
}

function validateFileImports(destRel, content) {
  const rules = destRel.startsWith("belay-core/")
    ? CORE_FORBIDDEN_IMPORTS
    : HOST_FORBIDDEN_IMPORTS;
  const errors = [];
  for (const spec of extractStaticSpecifiers(content)) {
    for (const rule of rules) {
      if (rule.test.test(spec)) {
        errors.push(`${destRel}: forbidden import "${spec}" (${rule.label})`);
      }
    }
    const kernelTarget = kernelRelativeImportError(destRel, spec);
    if (kernelTarget) {
      errors.push(
        `${destRel}: forbidden import "${spec}" (kernel may only import belay-core/domain/ or belay-core/kernel/, not ${kernelTarget})`,
      );
    }
  }
  return errors;
}

function readSourceCommit(sourceDir) {
  try {
    return execFileSync("git", ["-C", sourceDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

function buildMirrorMap(sourceDir) {
  const srcRoot = path.join(sourceDir, "src");
  if (!existsSync(srcRoot)) {
    throw new Error(
      `Belay source directory missing src/: set BELAY_SOURCE_DIR or place belay at ../../../belay`,
    );
  }

  const fileMap = new Map();
  const importErrors = [];

  for (const dir of CORE_DIRS) {
    const srcDir = path.join(srcRoot, dir);
    for (const rel of collectTsFiles(srcDir)) {
      const destRel = `belay-core/${dir}/${rel}`;
      const content = readFileSync(path.join(srcDir, rel), "utf8");
      importErrors.push(...validateFileImports(destRel, content));
      fileMap.set(destRel, content);
    }
  }
  const indexContent = readFileSync(path.join(srcRoot, "index.ts"), "utf8");
  importErrors.push(...validateFileImports("belay-core/index.ts", indexContent));
  fileMap.set("belay-core/index.ts", indexContent);

  const hostSrcRoot = path.join(srcRoot, "host");
  for (const dir of HOST_DIRS) {
    const srcDir = path.join(hostSrcRoot, dir);
    for (const rel of collectTsFiles(srcDir)) {
      const relInHost = `${dir}/${rel}`;
      const destRel = `belay-host/${relInHost}`;
      const raw = readFileSync(path.join(srcDir, rel), "utf8");
      const content = transformHostSource(relInHost, raw);
      importErrors.push(...validateFileImports(destRel, content));
      fileMap.set(destRel, content);
    }
  }
  for (const relInHost of HOST_SINGLE_FILES) {
    const srcPath = path.join(hostSrcRoot, relInHost);
    if (!existsSync(srcPath)) {
      throw new Error(`Expected Belay host file missing: src/host/${relInHost}`);
    }
    const destRel = `belay-host/${relInHost}`;
    const raw = readFileSync(srcPath, "utf8");
    const content = transformHostSource(relInHost, raw);
    importErrors.push(...validateFileImports(destRel, content));
    fileMap.set(destRel, content);
  }

  if (importErrors.length > 0) {
    throw new Error(`Forbidden imports detected during mirror:\n  - ${importErrors.join("\n  - ")}`);
  }

  return fileMap;
}

function buildManifest(sourceCommit, fileMap) {
  const files = {};
  for (const rel of [...fileMap.keys()].sort()) {
    files[rel] = sha256(fileMap.get(rel));
  }
  return { sourceCommit, files };
}

function syncFromSource(sourceDir) {
  const sourceCommit = readSourceCommit(sourceDir);
  const fileMap = buildMirrorMap(sourceDir);

  rmSync(CORE_DEST, { recursive: true, force: true });
  rmSync(HOST_DEST, { recursive: true, force: true });

  for (const rel of [...fileMap.keys()].sort()) {
    const absDest = path.join(PLUGIN_ROOT, rel);
    mkdirSync(path.dirname(absDest), { recursive: true });
    writeFileSync(absDest, fileMap.get(rel), "utf8");
  }

  const manifest = buildManifest(sourceCommit, fileMap);
  mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true });
  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const coreCount = [...fileMap.keys()].filter((k) => k.startsWith("belay-core/")).length;
  const hostCount = [...fileMap.keys()].filter((k) => k.startsWith("belay-host/")).length;
  console.log(
    `[sync-belay-core] Synced ${coreCount} core + ${hostCount} host file(s) from ${sourceCommit.slice(0, 12)}.`,
  );
}

function checkMirrors({ againstSource, sourceDir }) {
  if (!existsSync(MANIFEST_PATH)) {
    throw new Error(`Missing ${MANIFEST_REL}; run "npm run sync:core" first.`);
  }
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  if (typeof manifest !== "object" || manifest === null || typeof manifest.files !== "object") {
    throw new Error(`Invalid manifest format in ${MANIFEST_REL}`);
  }

  const errors = [];
  const expectedFiles = manifest.files;
  const actualCore = collectAllFiles(CORE_DEST)
    .filter((rel) => rel !== ".sync-manifest.json")
    .map((rel) => `belay-core/${rel}`);
  const actualHost = collectAllFiles(HOST_DEST).map((rel) => `belay-host/${rel}`);
  const actualSet = new Set([...actualCore, ...actualHost]);
  const expectedSet = new Set(Object.keys(expectedFiles));

  for (const [rel, expectedHash] of Object.entries(expectedFiles)) {
    if (!actualSet.has(rel)) {
      errors.push(`${rel}: missing`);
      continue;
    }
    const content = readFileSync(path.join(PLUGIN_ROOT, rel), "utf8");
    const actualHash = sha256(content);
    if (actualHash !== expectedHash) {
      errors.push(`${rel}: sha256 mismatch (expected ${expectedHash.slice(0, 12)}, got ${actualHash.slice(0, 12)})`);
    }
    errors.push(...validateFileImports(rel, content));
  }

  for (const actual of actualSet) {
    if (!expectedSet.has(actual)) {
      errors.push(`${actual}: unexpected extra file not in .sync-manifest.json`);
    }
  }

  if (againstSource) {
    const srcCommit = readSourceCommit(sourceDir);
    if (srcCommit !== manifest.sourceCommit) {
      errors.push(
        `sourceCommit drift: manifest has ${String(manifest.sourceCommit).slice(0, 12)}, source HEAD is ${srcCommit.slice(0, 12)}`,
      );
    }
    const srcMap = buildMirrorMap(sourceDir);
    const srcManifest = buildManifest(srcCommit, srcMap);
    for (const [rel, srcHash] of Object.entries(srcManifest.files)) {
      if (expectedFiles[rel] !== srcHash) {
        errors.push(`${rel}: differs from current Belay source checkout`);
      }
    }
    for (const rel of Object.keys(expectedFiles)) {
      if (!Object.hasOwn(srcManifest.files, rel)) {
        errors.push(`${rel}: removed in current Belay source checkout`);
      }
    }
  }

  if (errors.length > 0) {
    console.error(`[sync-belay-core] Check failed (${errors.length} issue(s)):`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  const coreCount = [...expectedSet].filter((k) => k.startsWith("belay-core/")).length;
  const hostCount = [...expectedSet].filter((k) => k.startsWith("belay-host/")).length;
  console.log(
    `[sync-belay-core] Passed (${coreCount} core + ${hostCount} host file(s), commit ${String(manifest.sourceCommit).slice(0, 12)}, 0 drift).`,
  );
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const sourceDir = process.env.BELAY_SOURCE_DIR
    ? path.resolve(process.env.BELAY_SOURCE_DIR)
    : DEFAULT_SOURCE_DIR;

  if (args.check) {
    checkMirrors({ againstSource: args.againstSource, sourceDir });
  } else {
    syncFromSource(sourceDir);
  }
}

main();
