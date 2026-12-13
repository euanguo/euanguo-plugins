#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const EXPECTED_REPO_NAME = "euanguo-plugins";
const EXPECTED_REPO_SLUG = "euanguo/euanguo-plugins";

function readJson(relPath) {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, relPath), "utf8"));
}

function discoverPackages() {
  const packages = [];

  const pluginsDir = path.join(REPO_ROOT, "plugins");
  if (existsSync(pluginsDir)) {
    for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const relDir = `plugins/${entry.name}`;
      const pkgPath = path.join(REPO_ROOT, relDir, "package.json");
      if (!existsSync(pkgPath)) continue;
      const pkg = readJson(`${relDir}/package.json`);
      packages.push({
        id: entry.name,
        kind: "bb-plugin",
        host: "bb",
        dir: relDir,
        hasLockfile: existsSync(path.join(REPO_ROOT, relDir, "package-lock.json")),
        hasDeps:
          Object.keys(pkg.dependencies ?? {}).length > 0 ||
          Object.keys(pkg.devDependencies ?? {}).length > 0,
        scripts: Object.keys(pkg.scripts ?? {}),
        pkg,
      });
    }
  }

  const harnessesDir = path.join(REPO_ROOT, "harnesses");
  if (existsSync(harnessesDir)) {
    for (const hostEntry of readdirSync(harnessesDir, { withFileTypes: true })) {
      if (!hostEntry.isDirectory() || hostEntry.name.startsWith(".")) continue;
      const hostPath = path.join(harnessesDir, hostEntry.name);
      for (const pkgEntry of readdirSync(hostPath, { withFileTypes: true })) {
        if (!pkgEntry.isDirectory() || pkgEntry.name.startsWith(".")) continue;
        const relDir = `harnesses/${hostEntry.name}/${pkgEntry.name}`;
        const pkgPath = path.join(REPO_ROOT, relDir, "package.json");
        if (!existsSync(pkgPath)) continue;
        const pkg = readJson(`${relDir}/package.json`);
        packages.push({
          id: pkgEntry.name,
          kind: "harness",
          host: hostEntry.name,
          dir: relDir,
          hasLockfile: existsSync(path.join(REPO_ROOT, relDir, "package-lock.json")),
          hasDeps:
            Object.keys(pkg.dependencies ?? {}).length > 0 ||
            Object.keys(pkg.devDependencies ?? {}).length > 0,
          scripts: Object.keys(pkg.scripts ?? {}),
          pkg,
        });
      }
    }
  }

  return packages.sort((a, b) => a.dir.localeCompare(b.dir));
}

function discoverLabs() {
  const labs = [];
  const labsDir = path.join(REPO_ROOT, "labs");
  if (!existsSync(labsDir)) return labs;
  for (const entry of readdirSync(labsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const relDir = `labs/${entry.name}`;
    const pkgPath = path.join(REPO_ROOT, relDir, "package.json");
    if (!existsSync(pkgPath)) continue;
    const pkg = readJson(`${relDir}/package.json`);
    labs.push({
      id: entry.name,
      kind: "lab",
      dir: relDir,
      pkg,
    });
  }
  return labs.sort((a, b) => a.dir.localeCompare(b.dir));
}

function normalizeRepoUrl(url) {
  if (typeof url !== "string") return "";
  return url
    .trim()
    .replace(/^git\+/, "")
    .replace(/\.git$/u, "")
    .replace(/\/+$/u, "")
    .toLowerCase();
}

function main() {
  const jsonMode = process.argv.includes("--json");
  const packages = discoverPackages();
  const labs = discoverLabs();

  if (jsonMode) {
    const output = {
      repo: EXPECTED_REPO_NAME,
      packages: packages.map(({ pkg: _pkg, ...rest }) => rest),
      labs: labs.map(({ pkg: _pkg, ...rest }) => rest),
    };
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  const errors = [];
  const rootReadme = existsSync(path.join(REPO_ROOT, "README.md"))
    ? readFileSync(path.join(REPO_ROOT, "README.md"), "utf8")
    : "";

  // 1. Validate root docs
  for (const requiredDoc of [
    "README.md",
    "AGENTS.md",
    "package.json",
    "docs/ARCHITECTURE.md",
    "docs/ADDING_PACKAGES.md",
    "docs/RELEASING.md",
  ]) {
    if (!existsSync(path.join(REPO_ROOT, requiredDoc))) {
      errors.push(`Missing required repository file: ${requiredDoc}`);
    }
  }

  // 2. Validate .bb/plugins.json
  const bbPluginsPath = path.join(REPO_ROOT, ".bb/plugins.json");
  const registeredBbNames = new Set();
  if (!existsSync(bbPluginsPath)) {
    errors.push("Missing .bb/plugins.json");
  } else {
    const bbIndex = readJson(".bb/plugins.json");
    if (bbIndex.name !== EXPECTED_REPO_NAME) {
      errors.push(
        `.bb/plugins.json: expected "name": "${EXPECTED_REPO_NAME}", got "${bbIndex.name}"`,
      );
    }
    const entries = Array.isArray(bbIndex.plugins) ? bbIndex.plugins : [];
    const names = entries.map((e) => e.name);
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    if (JSON.stringify(names) !== JSON.stringify(sorted)) {
      errors.push(".bb/plugins.json: plugins array must be sorted alphabetically by name");
    }
    for (const entry of entries) {
      registeredBbNames.add(entry.name);
      const expectedSource = `./plugins/${entry.name}`;
      if (entry.source !== expectedSource) {
        errors.push(
          `.bb/plugins.json: entry "${entry.name}" has source "${entry.source}", expected "${expectedSource}"`,
        );
      }
      if (!existsSync(path.join(REPO_ROOT, "plugins", entry.name, "package.json"))) {
        errors.push(`.bb/plugins.json: entry "${entry.name}" points to missing package`);
      }
    }
  }

  // 3. Validate each discovered package
  const expectedRepoNorm = `https://github.com/${EXPECTED_REPO_SLUG}`;
  for (const item of packages) {
    const { id, kind, host, dir, pkg } = item;
    const absDir = path.join(REPO_ROOT, dir);

    if (!existsSync(path.join(absDir, "README.md"))) {
      errors.push(`${dir}: missing README.md`);
    }

    const hasLicense =
      existsSync(path.join(absDir, "LICENSE")) ||
      (host === "hermes" && existsSync(path.join(absDir, "desktop", "LICENSE")));
    if (!hasLicense) {
      errors.push(`${dir}: missing LICENSE`);
    }

    if (existsSync(path.join(absDir, ".github"))) {
      errors.push(
        `${dir}: remove stray inner .github/ directory (GitHub Actions ignores subdirectory workflows)`,
      );
    }

    const repoUrl = normalizeRepoUrl(pkg.repository?.url);
    if (repoUrl !== expectedRepoNorm) {
      errors.push(
        `${dir}/package.json: repository.url must point to ${expectedRepoNorm}.git (got "${pkg.repository?.url ?? ""}")`,
      );
    }
    if (pkg.repository?.directory !== dir) {
      errors.push(
        `${dir}/package.json: repository.directory must be "${dir}" (got "${pkg.repository?.directory ?? ""}")`,
      );
    }

    if (!pkg.scripts?.test) {
      errors.push(`${dir}/package.json: missing "test" script`);
    }
    if (!pkg.scripts?.check) {
      errors.push(`${dir}/package.json: missing "check" script`);
    }

    if (!rootReadme.includes(`(${dir})`) && !rootReadme.includes(`\`${dir}\``)) {
      errors.push(`README.md: missing reference to package "${dir}"`);
    }

    if (kind === "bb-plugin") {
      if (!registeredBbNames.has(id)) {
        errors.push(`${dir}: BB plugin directory is not registered in .bb/plugins.json`);
      }
      if (!existsSync(path.join(absDir, "PLUGIN_OVERVIEW.md"))) {
        errors.push(`${dir}: missing PLUGIN_OVERVIEW.md`);
      }
      if (!pkg.bb?.name || !pkg.bb?.description) {
        errors.push(`${dir}/package.json: missing bb.name or bb.description`);
      }
      if (pkg.bb?.branding?.icon) {
        const iconPath = path.join(absDir, pkg.bb.branding.icon);
        if (!existsSync(iconPath)) {
          errors.push(`${dir}/package.json: bb.branding.icon not found (${pkg.bb.branding.icon})`);
        }
      }
      if (existsSync(path.join(absDir, "components.json"))) {
        errors.push(`${dir}: remove obsolete shadcn components.json (use bb-ui.json instead)`);
      }
      if (!rootReadme.includes(`--plugin ${id}`)) {
        errors.push(`README.md: install commands missing "--plugin ${id}"`);
      }
    } else if (host === "hermes") {
      if (!existsSync(path.join(absDir, "plugin.yaml"))) {
        errors.push(`${dir}: Hermes plugin missing plugin.yaml`);
      }
      if (!existsSync(path.join(absDir, "desktop", "plugin.js"))) {
        errors.push(`${dir}: Hermes plugin missing desktop/plugin.js`);
      }
    } else if (host === "pi") {
      if (!Array.isArray(pkg.pi?.extensions) || pkg.pi.extensions.length === 0) {
        errors.push(`${dir}/package.json: Pi extension missing non-empty "pi.extensions" array`);
      }
    }
  }

  // 4. Validate labs/ (lightweight: outside .bb/plugins.json & blocking CI, still documented & clean)
  for (const lab of labs) {
    const { id, dir, pkg } = lab;
    const absDir = path.join(REPO_ROOT, dir);

    if (registeredBbNames.has(id)) {
      errors.push(`${dir}: lab package must not be registered in .bb/plugins.json`);
    }
    if (!existsSync(path.join(absDir, "README.md"))) {
      errors.push(`${dir}: missing README.md`);
    }
    if (!existsSync(path.join(absDir, "LICENSE"))) {
      errors.push(`${dir}: missing LICENSE`);
    }
    if (existsSync(path.join(absDir, ".github"))) {
      errors.push(`${dir}: remove stray inner .github/ directory`);
    }
    const repoUrl = normalizeRepoUrl(pkg.repository?.url);
    if (repoUrl !== expectedRepoNorm) {
      errors.push(
        `${dir}/package.json: repository.url must point to ${expectedRepoNorm}.git (got "${pkg.repository?.url ?? ""}")`,
      );
    }
    if (pkg.repository?.directory !== dir) {
      errors.push(
        `${dir}/package.json: repository.directory must be "${dir}" (got "${pkg.repository?.directory ?? ""}")`,
      );
    }
    if (!rootReadme.includes(`(${dir})`) && !rootReadme.includes(`\`${dir}\``)) {
      errors.push(`README.md: missing labs entry for "${dir}"`);
    }
  }

  // 5. Reject stray legacy top-level harness directories
  for (const legacyDir of ["hermes-plugins", "pi-extensions"]) {
    if (existsSync(path.join(REPO_ROOT, legacyDir))) {
      errors.push(`Legacy top-level directory "${legacyDir}/" still exists; use "harnesses/" instead`);
    }
  }

  if (errors.length > 0) {
    console.error(`[check-repo] Found ${errors.length} governance issue(s):`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  console.log(
    `[check-repo] Passed (${packages.length} active package(s), ${labs.length} lab(s) verified, 0 issues).`,
  );
}

main();
