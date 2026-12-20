#!/usr/bin/env node

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The structural wall: no production file may grow past 500 lines, and the
 * production tree is partitioned into budgets that only ratchet down.
 *
 * Usage: node scripts/check-structure.mjs [--root <plugin-root>]
 */

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, "..");

/** Directories that are mirrors, build output, fixtures, or the gate itself. */
const EXCLUDED_DIRS = new Set([
  ".git",
  "bb-ui",
  "coverage",
  "dist",
  "node_modules",
  "scripts",
  "test",
]);

/** A production file: TypeScript that ships inside the plugin bundle. */
const PRODUCTION_EXTENSIONS = new Set([".ts", ".tsx"]);

export const MAX_FILE_LINES = 500;

/**
 * v2 ratcheted 4-partition budgets for Routing Playbook + 4+1 deterministic
 * primitives: control plane, host physics, UI surfaces, and total.
 */
export const BUDGETS = {
  controlPlane: 10_400,
  host: 5_500,
  ui: 5_000,
  total: 20_500,
};

const CONTROL_PLANE_DIRS = ["lib/", "kernel/", "server/"];
const UI_DIRS = ["hooks/", "components/"];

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
        "Usage: node scripts/check-structure.mjs [--root <plugin-root>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

/** Editor-style line count: a trailing newline does not start another line. */
export function countLines(text) {
  if (text.length === 0) return 0;
  const lines = text.split("\n");
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

/** Walk the plugin root and collect production files as root-relative paths. */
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

export function partitionOf(relativePath) {
  if (
    relativePath === "server.ts" ||
    relativePath === "host.ts" ||
    CONTROL_PLANE_DIRS.some((prefix) => relativePath.startsWith(prefix))
  ) {
    return "controlPlane";
  }
  if (relativePath.startsWith("host/")) return "host";
  if (
    relativePath === "app.tsx" ||
    UI_DIRS.some((prefix) => relativePath.startsWith(prefix)) ||
    (!relativePath.includes("/") && relativePath.endsWith(".d.ts"))
  ) {
    return "ui";
  }
  return "other";
}

/**
 * Inspect a plugin root without exiting: the test suite reuses this to prove
 * the gate rejects synthetic violations.
 */
export function inspect(root) {
  const files = collectProductionFiles(root);
  const totals = { controlPlane: 0, host: 0, ui: 0, other: 0, total: 0 };
  const oversized = [];
  const rows = [];

  for (const relativePath of files) {
    const absolutePath = path.join(root, toPosix(relativePath));
    if (!statSync(absolutePath).isFile()) continue;
    const lines = countLines(readFileSync(absolutePath, "utf8"));
    const partition = partitionOf(relativePath);
    totals[partition] += lines;
    totals.total += lines;
    rows.push({ path: relativePath, partition, lines });
    if (lines > MAX_FILE_LINES) {
      oversized.push({ path: relativePath, lines });
    }
  }

  const overBudget = Object.entries(BUDGETS)
    .filter(([partition, budget]) => totals[partition] > budget)
    .map(([partition, budget]) => ({
      partition,
      budget,
      lines: totals[partition],
      excess: totals[partition] - budget,
    }));

  return { files: files.length, rows, totals, oversized, overBudget };
}

function main() {
  const { root } = parseArgs(process.argv.slice(2));
  const report = inspect(root);

  const violations = [];

  for (const file of report.oversized) {
    violations.push(
      `${file.path}: ${file.lines} lines exceeds the ${MAX_FILE_LINES}-line per-file wall (zero exemptions).`,
    );
  }

  for (const budget of report.overBudget) {
    violations.push(
      `partition "${budget.partition}": ${budget.lines} lines exceeds its ${budget.budget}-line budget by ${budget.excess}.`,
    );
  }

  if (report.totals.other > 0) {
    const stray = report.rows.filter((row) => row.partition === "other").map((row) => row.path);
    violations.push(
      `partition "other": ${report.totals.other} line(s) in ${stray.join(", ")} belong to no semantic partition.`,
    );
  }

  if (violations.length > 0) {
    console.error(
      `[check-structure] ${violations.length} structural violation(s):`,
    );
    for (const violation of violations) console.error(`  - ${violation}`);
    console.error(
      "Split the file or ratchet the budget down; budgets never move up.",
    );
    process.exit(1);
  }

  console.log(
    `[check-structure] Passed (${report.files} production file(s); ` +
      `max file ${Math.max(0, ...report.rows.map((row) => row.lines))} lines; ` +
      `controlPlane ${report.totals.controlPlane}/${BUDGETS.controlPlane}, ` +
      `host ${report.totals.host}/${BUDGETS.host}, ` +
      `ui ${report.totals.ui}/${BUDGETS.ui}, ` +
      `total ${report.totals.total}/${BUDGETS.total}).`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
