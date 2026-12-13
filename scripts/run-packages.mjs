#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

const CI_SCRIPT_ORDER = [
  "typecheck",
  "typecheck:strict",
  "lint",
  "lint:boundaries",
  "lint:knip",
  "check:tokens",
  "test",
];

function parseArgs(argv) {
  const args = {
    all: false,
    changed: false,
    ci: false,
    base: null,
    only: [],
    task: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "--all") {
      args.all = true;
    } else if (tok === "--changed") {
      args.changed = true;
    } else if (tok === "--ci") {
      args.ci = true;
    } else if (tok === "--base") {
      args.base = argv[++i] ?? null;
    } else if (tok === "--only") {
      const val = argv[++i];
      if (!val) throw new Error("--only requires a relative package directory");
      args.only.push(val.replace(/\/+$/u, ""));
    } else if (tok === "--task") {
      args.task = argv[++i] ?? null;
    } else if (tok === "-h" || tok === "--help") {
      console.log(
        [
          "Usage: node scripts/run-packages.mjs [--all | --changed [--base <ref>] | --only <dir>] [--ci | --task <script>]",
          "",
          "Runs npm scripts across repository packages without hoisting dependencies.",
          "  --ci            Run source verification gates (typecheck, lint, boundaries, knip, tokens, test)",
          "  --task <name>   Run a specific npm script in each selected package that defines it",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${tok}`);
    }
  }
  if (!args.all && !args.changed && args.only.length === 0) args.all = true;
  return args;
}

function loadPackages() {
  const raw = execFileSync(process.execPath, [path.join(SCRIPT_DIR, "check-repo.mjs"), "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return JSON.parse(raw).packages;
}

function getChangedFiles(baseRef) {
  const candidates = baseRef ? [baseRef] : ["origin/main", "HEAD"];
  for (const ref of candidates) {
    try {
      const out = execFileSync("git", ["diff", "--name-only", ref], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      const untracked = execFileSync(
        "git",
        ["ls-files", "--others", "--exclude-standard"],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      return [...out.split(/\r?\n/u), ...untracked.split(/\r?\n/u)].filter(Boolean);
    } catch {
      continue;
    }
  }
  return [];
}

function selectPackages(packages, args) {
  if (args.only.length > 0) {
    const wanted = new Set(args.only);
    const matched = packages.filter((p) => wanted.has(p.dir) || wanted.has(p.id));
    if (matched.length === 0) {
      throw new Error(`No matching packages for --only: ${args.only.join(", ")}`);
    }
    return matched;
  }
  if (args.changed) {
    const files = getChangedFiles(args.base);
    if (
      files.some(
        (f) =>
          f.startsWith("scripts/") ||
          f.startsWith("packages/bb-ui/") ||
          f === "package.json",
      )
    ) {
      return packages;
    }
    return packages.filter((p) => files.some((f) => f.startsWith(`${p.dir}/`)));
  }
  return packages;
}

function runNpmScript(pkgDir, scriptName) {
  const absDir = path.join(REPO_ROOT, pkgDir);
  execFileSync("npm", ["run", scriptName], {
    cwd: absDir,
    stdio: "inherit",
    env: { ...process.env, CI: process.env.CI ?? "1" },
  });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const packages = loadPackages();
  const selected = selectPackages(packages, args);

  if (selected.length === 0) {
    console.log("[run-packages] No packages matched selection.");
    return;
  }

  const results = [];
  for (const item of selected) {
    const pkgJson = JSON.parse(
      readFileSync(path.join(REPO_ROOT, item.dir, "package.json"), "utf8"),
    );
    const available = pkgJson.scripts ?? {};
    const scriptsToRun = args.task
      ? available[args.task]
        ? [args.task]
        : []
      : args.ci
        ? CI_SCRIPT_ORDER.filter((s) => Boolean(available[s]))
        : available.check
          ? ["check"]
          : available.test
            ? ["test"]
            : [];

    if (scriptsToRun.length === 0) {
      results.push({ dir: item.dir, status: "skipped", ran: [] });
      continue;
    }

    if (
      item.hasDeps &&
      !existsSync(path.join(REPO_ROOT, item.dir, "node_modules"))
    ) {
      results.push({
        dir: item.dir,
        status: "failed",
        ran: [],
        error: `node_modules missing in ${item.dir} (run npm ci / npm install first)`,
      });
      continue;
    }

    console.log(`\n=== [${item.dir}] running: ${scriptsToRun.join(", ")} ===`);
    const ran = [];
    let failed = null;
    for (const script of scriptsToRun) {
      try {
        runNpmScript(item.dir, script);
        ran.push(script);
      } catch (err) {
        failed = `${script}: ${err instanceof Error ? err.message : String(err)}`;
        break;
      }
    }
    results.push({
      dir: item.dir,
      status: failed ? "failed" : "passed",
      ran,
      ...(failed ? { error: failed } : {}),
    });
  }

  console.log("\n=== [run-packages] Summary ===");
  for (const r of results) {
    const detail = r.status === "failed" ? `FAILED (${r.error})` : `${r.status} (${r.ran.join(", ") || "none"})`;
    console.log(`  - ${r.dir}: ${detail}`);
  }

  if (results.some((r) => r.status === "failed")) {
    process.exit(1);
  }
}

main();
