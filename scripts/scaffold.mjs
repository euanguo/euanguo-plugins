#!/usr/bin/env node

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const TEMPLATES_ROOT = path.join(REPO_ROOT, "templates");

const KIND_MAP = {
  bb: {
    templateDir: "bb-plugin",
    targetParent: "plugins",
  },
  pi: {
    templateDir: "harness-pi",
    targetParent: path.join("harnesses", "pi"),
  },
  hermes: {
    templateDir: "harness-hermes",
    targetParent: path.join("harnesses", "hermes"),
  },
  lab: {
    templateDir: "bb-plugin",
    targetParent: "labs",
  },
};

function toDisplayName(id) {
  return id
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function copyTemplate(srcDir, dstDir, replacements) {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTemplate(srcPath, dstPath, replacements);
    } else if (entry.isFile()) {
      let content = readFileSync(srcPath, "utf8");
      for (const [token, value] of Object.entries(replacements)) {
        content = content.replaceAll(token, value);
      }
      writeFileSync(dstPath, content, "utf8");
    }
  }
}

function main() {
  const [kind, rawId, rawTitle] = process.argv.slice(2);
  if (!kind || !rawId || kind === "-h" || kind === "--help") {
    console.log(
      [
        "Usage: node scripts/scaffold.mjs <bb|pi|hermes|lab> <id> [Display Name]",
        "",
        "Examples:",
        "  npm run scaffold -- bb quick-notes \"Quick Notes\"",
        "  npm run scaffold -- pi pi-read-guard \"Pi Read Guard\"",
        "  npm run scaffold -- hermes hermes-nord-skin \"Hermes Nord Skin\"",
        "  npm run scaffold -- lab experimental-hud \"Experimental HUD\"",
      ].join("\n"),
    );
    process.exit(kind === "-h" || kind === "--help" ? 0 : 1);
  }

  const spec = KIND_MAP[kind];
  if (!spec) {
    console.error(`Unknown kind "${kind}". Expected one of: ${Object.keys(KIND_MAP).join(", ")}`);
    process.exit(1);
  }

  const id = rawId.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(id)) {
    console.error(`Invalid package id "${rawId}". Use lowercase letters, digits, and hyphens.`);
    process.exit(1);
  }

  const relTarget = path.posix.join(spec.targetParent.replaceAll("\\", "/"), id);
  const absTarget = path.join(REPO_ROOT, relTarget);
  if (existsSync(absTarget)) {
    console.error(`Target directory already exists: ${relTarget}`);
    process.exit(1);
  }

  const displayName = rawTitle?.trim() || toDisplayName(id);
  const templatePath = path.join(TEMPLATES_ROOT, spec.templateDir);
  copyTemplate(templatePath, absTarget, {
    "__ID__": id,
    "__NAME__": displayName,
    "__DIR__": relTarget,
    "__YEAR__": String(new Date().getFullYear()),
  });

  console.log(`[scaffold] Created ${relTarget}`);
  if (kind === "bb") {
    console.log("Next steps:");
    console.log(`  1. Add { "name": "${id}", "source": "./plugins/${id}" } to .bb/plugins.json (alphabetical).`);
    console.log(`  2. Add ${relTarget} to root README.md (catalog table + install list).`);
    console.log("  3. Run: npm run sync:bb-ui && npm run check");
  } else if (kind === "lab") {
    console.log("Next steps:");
    console.log(`  1. Add ${relTarget} under "Labs & Archived" in root README.md (do NOT add to .bb/plugins.json).`);
    console.log("  2. Run: node scripts/sync-bb-ui.mjs --sync-plugins --include-labs && npm run check");
    console.log(`  3. When ready to ship, promote ${relTarget} to plugins/${id} and register in .bb/plugins.json.`);
  } else {
    console.log("Next steps:");
    console.log(`  1. Add ${relTarget} to root README.md.`);
    console.log(`  2. Run: cd ${relTarget} && npm run check`);
    console.log("  3. Run from root: npm run check");
  }
}

main();
