#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_SPDX = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  "CC0-1.0",
  "Unlicense",
  "BlueOak-1.0.0",
  "MIT OR Apache-2.0",
  "(MIT OR Apache-2.0)",
  "Apache-2.0 OR MIT",
  "(MIT OR CC0-1.0)",
]);

// Explicitly audited multi-license packages whose imported subset is verified
// permissive and documented in the package's THIRD_PARTY_NOTICES.md.
const AUDITED_MULTI_LICENSE_ALLOWLIST = new Map([
  [
    "labs/concierge:@dicebear/styles",
    "Imports only CC0-1.0 styles (notionists, lorelei, open-peeps); documented in labs/concierge/THIRD_PARTY_NOTICES.md",
  ],
]);

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

function parseArgs(argv) {
  const args = { all: false, includeLabs: false, packages: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "--all") {
      args.all = true;
    } else if (tok === "--include-labs") {
      args.includeLabs = true;
    } else if (tok === "--package") {
      const val = argv[++i];
      if (!val) throw new Error("--package requires a directory path");
      args.packages.push(val);
    } else if (tok === "-h" || tok === "--help") {
      console.log(
        [
          "Usage: node scripts/check-licenses.mjs [--all [--include-labs] | --package <dir> ...]",
          "",
          "Verifies runtime dependencies of repository packages use permissive SPDX licenses.",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${tok}`);
    }
  }
  if (!args.all && args.packages.length === 0) args.all = true;
  return args;
}

function discoverPackageDirs({ includeLabs = false } = {}) {
  const dirs = [];
  const pluginsRoot = path.join(REPO_ROOT, "plugins");
  if (existsSync(pluginsRoot)) {
    for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(pluginsRoot, entry.name, "package.json");
      if (existsSync(pkgPath)) dirs.push(path.join("plugins", entry.name));
    }
  }
  const harnessesRoot = path.join(REPO_ROOT, "harnesses");
  if (existsSync(harnessesRoot)) {
    for (const host of readdirSync(harnessesRoot, { withFileTypes: true })) {
      if (!host.isDirectory()) continue;
      const hostDir = path.join(harnessesRoot, host.name);
      for (const pkg of readdirSync(hostDir, { withFileTypes: true })) {
        if (!pkg.isDirectory()) continue;
        const pkgPath = path.join(hostDir, pkg.name, "package.json");
        if (existsSync(pkgPath)) dirs.push(path.join("harnesses", host.name, pkg.name));
      }
    }
  }
  if (includeLabs) {
    const labsRoot = path.join(REPO_ROOT, "labs");
    if (existsSync(labsRoot)) {
      for (const entry of readdirSync(labsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pkgPath = path.join(labsRoot, entry.name, "package.json");
        if (existsSync(pkgPath)) dirs.push(path.join("labs", entry.name));
      }
    }
  }
  return dirs.sort();
}

function auditPackage(relDir) {
  const absDir = path.resolve(REPO_ROOT, relDir);
  const pkgPath = path.join(absDir, "package.json");
  if (!existsSync(pkgPath)) {
    return { relDir, depsChecked: 0, skipped: true, violations: [`${relDir}: package.json not found`] };
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const deps = Object.keys(pkg.dependencies ?? {});
  if (deps.length === 0) {
    return { relDir, depsChecked: 0, skipped: false, violations: [] };
  }
  const nodeModulesDir = path.join(absDir, "node_modules");
  if (!existsSync(nodeModulesDir)) {
    return {
      relDir,
      depsChecked: 0,
      skipped: true,
      violations: [],
    };
  }
  const violations = [];
  for (const depName of deps) {
    const depPkgPath = path.join(nodeModulesDir, depName, "package.json");
    if (!existsSync(depPkgPath)) {
      violations.push(`${relDir}: dependency "${depName}" missing installed package.json`);
      continue;
    }
    const depPkg = JSON.parse(readFileSync(depPkgPath, "utf8"));
    const lic =
      typeof depPkg.license === "string"
        ? depPkg.license.trim()
        : typeof depPkg.license?.type === "string"
          ? depPkg.license.type.trim()
          : "";
    if (!ALLOWED_SPDX.has(lic)) {
      const allowKey = `${relDir}:${depName}`;
      const hasNotice = existsSync(path.join(absDir, "THIRD_PARTY_NOTICES.md"));
      if (AUDITED_MULTI_LICENSE_ALLOWLIST.has(allowKey) && hasNotice) {
        continue;
      }
      violations.push(`${relDir}: dependency "${depName}" has disallowed or unknown SPDX license "${lic || "UNSPECIFIED"}"`);
    }
  }
  return { relDir, depsChecked: deps.length, skipped: false, violations };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const targets = args.all ? discoverPackageDirs({ includeLabs: args.includeLabs }) : args.packages;
  const allViolations = [];
  let totalDeps = 0;
  let checkedPackages = 0;
  let skippedPackages = 0;

  for (const relDir of targets) {
    const res = auditPackage(relDir);
    if (res.skipped && res.violations.length === 0) {
      skippedPackages += 1;
      continue;
    }
    checkedPackages += 1;
    totalDeps += res.depsChecked;
    allViolations.push(...res.violations);
  }

  if (allViolations.length > 0) {
    console.error(`[licenses] Found ${allViolations.length} runtime license violation(s):`);
    for (const v of allViolations) console.error(`  - ${v}`);
    process.exit(1);
  }

  const skippedNote = skippedPackages > 0 ? `, ${skippedPackages} skipped without node_modules` : "";
  console.log(
    `[licenses] Passed (${checkedPackages} package(s), ${totalDeps} runtime dependencies verified${skippedNote}).`,
  );
}

main();
