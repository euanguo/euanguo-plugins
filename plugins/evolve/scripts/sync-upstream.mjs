#!/usr/bin/env node
/**
 * Upstream compatibility check and vendor sync helper for bb-plugin-evolve.
 *
 * Usage:
 *   node scripts/sync-upstream.mjs --check
 *   node scripts/sync-upstream.mjs --localize-skills
 *   node scripts/sync-upstream.mjs --from /path/to/self-evolving-workflow
 *   node scripts/sync-upstream.mjs --npm [version-or-tag] [--apply]
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as parseYaml } from "yaml";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLED_VENDOR = path.join(PLUGIN_ROOT, "vendor", "self-evolving-workflow");
const UPSTREAM_META_PATH = path.join(PLUGIN_ROOT, "vendor", "UPSTREAM.json");
const PLUGIN_PKG_PATH = path.join(PLUGIN_ROOT, "package.json");
const SKILL_ZH_PREFIXES_PATH = path.join(
  PLUGIN_ROOT,
  "scripts",
  "skill-zh-prefixes.json",
);
const DEFAULT_SKILL_DIRS = [
  path.join(PLUGIN_ROOT, "skills"),
  path.join(BUNDLED_VENDOR, "skills"),
];
const VENDOR_SYNC_ENTRIES = [
  "package.json",
  "LICENSE",
  "README.md",
  "dist",
  "skills",
  "agents",
  "assets",
  "rules",
  "workflows",
];
const VENDOR_PRUNE_REL_PATHS = ["dist/app-panel.html"];
const MCP_ONLY_UPSTREAM_DEPS = new Set([
  "@modelcontextprotocol/ext-apps",
  "@modelcontextprotocol/sdk",
  "zod",
]);

function parseArgs(argv) {
  let mode = "check";
  let sourceDir = null;
  let npmSpec = null;
  let commitOverride = null;
  let apply = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      mode = "check";
    } else if (arg === "--localize-skills") {
      mode = "localize";
    } else if (arg === "--apply") {
      apply = true;
    } else if (arg === "--commit") {
      commitOverride = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === "--from") {
      mode = "from";
      sourceDir = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === "--npm") {
      mode = "npm";
      const next = argv[i + 1];
      npmSpec = next && !next.startsWith("--") ? next : "latest";
      if (npmSpec !== "latest") i += 1;
    }
  }
  return { mode, sourceDir, npmSpec, commitOverride, apply };
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function stripExistingZhPrefix(description, expectedPrefix) {
  if (description.startsWith(`${expectedPrefix} — `)) {
    return description.slice(expectedPrefix.length + 3);
  }
  const existingMatch = /^【[^】]+】[^—\r\n]* — /u.exec(description);
  if (existingMatch) {
    return description.slice(existingMatch[0].length);
  }
  return description;
}

function locateSkillMarkdown(skillDirs, skillName) {
  for (const dir of skillDirs) {
    const candidate = path.join(dir, skillName, "SKILL.md");
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function applyBilingualSkillDescriptions(
  skillDirs = DEFAULT_SKILL_DIRS,
  prefixes = readJson(SKILL_ZH_PREFIXES_PATH),
  { dryRun = false } = {},
) {
  const results = [];
  for (const [skillName, zhPrefix] of Object.entries(prefixes)) {
    const skillPath = locateSkillMarkdown(skillDirs, skillName);
    if (!skillPath) {
      results.push({
        skillName,
        status: "MISSING",
        path: null,
        detail: "SKILL.md not found in plugin or bundled upstream skills",
      });
      continue;
    }

    const raw = readFileSync(skillPath, "utf8");
    const fmMatch = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/u.exec(raw);
    if (!fmMatch) {
      results.push({
        skillName,
        status: "FAIL",
        path: skillPath,
        detail: "Missing YAML frontmatter",
      });
      continue;
    }

    const frontmatter = fmMatch[2];
    const parsed = parseYaml(frontmatter);
    const currentDesc =
      parsed && typeof parsed === "object" && typeof parsed.description === "string"
        ? parsed.description.trim()
        : null;
    if (!currentDesc) {
      results.push({
        skillName,
        status: "FAIL",
        path: skillPath,
        detail: "Missing string description in YAML frontmatter",
      });
      continue;
    }

    const englishCore = stripExistingZhPrefix(currentDesc, zhPrefix).trim();
    const combined = `${zhPrefix} — ${englishCore}`;

    if (currentDesc === combined) {
      results.push({
        skillName,
        status: "PASS",
        path: skillPath,
        changed: false,
        detail: "Already localized",
      });
      continue;
    }

    if (dryRun) {
      results.push({
        skillName,
        status: "FAIL",
        path: skillPath,
        changed: false,
        detail: `Expected description prefix "${zhPrefix} — "`,
      });
      continue;
    }

    const descLineRegex = /^description:.*(?:\r?\n[ \t]+.*)*/mu;
    if (!descLineRegex.test(frontmatter)) {
      results.push({
        skillName,
        status: "FAIL",
        path: skillPath,
        detail: "Could not locate description field line in frontmatter",
      });
      continue;
    }

    const updatedFrontmatter = frontmatter.replace(
      descLineRegex,
      `description: ${JSON.stringify(combined)}`,
    );
    const updatedMarkdown = `${fmMatch[1]}${updatedFrontmatter}${fmMatch[3]}${raw.slice(fmMatch[0].length)}`;
    writeFileSync(skillPath, updatedMarkdown, "utf8");
    results.push({
      skillName,
      status: "PASS",
      path: skillPath,
      changed: true,
      detail: "Applied bilingual description",
    });
  }
  return results;
}

function extractExportTarget(entry) {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object") return null;
  for (const key of ["import", "default", "node"]) {
    const val = extractExportTarget(entry[key]);
    if (val) return val;
  }
  return null;
}

async function probeVendorCompatibility(vendorRoot) {
  const pkgPath = path.join(vendorRoot, "package.json");
  if (!existsSync(pkgPath)) {
    throw new Error(`Missing package.json at ${vendorRoot}`);
  }
  const pkg = readJson(pkgPath);
  const exportsField = pkg.exports ?? {};

  const checkCapability = async ({
    name,
    required,
    exportKeys,
    fallbackRelPaths,
    symbols,
  }) => {
    const candidates = [];
    const seen = new Set();
    const push = (rel) => {
      if (!rel) return;
      const abs = path.resolve(vendorRoot, rel);
      if (seen.has(abs) || !existsSync(abs)) return;
      seen.add(abs);
      candidates.push({ rel, abs });
    };
    for (const key of exportKeys) {
      push(extractExportTarget(exportsField[key]));
    }
    for (const rel of fallbackRelPaths) {
      push(rel);
    }

    for (const cand of candidates) {
      try {
        const mod = await import(pathToFileURL(cand.abs).href);
        const missing = symbols.filter((sym) => !(sym in mod));
        if (missing.length === 0) {
          return {
            name,
            required,
            status: "PASS",
            via: cand.rel,
            detail: `exports ${symbols.join(", ")}`,
          };
        }
      } catch (error) {
        return {
          name,
          required,
          status: required ? "FAIL" : "WARN",
          via: cand.rel,
          detail: error instanceof Error ? error.message : String(error),
        };
      }
    }

    return {
      name,
      required,
      status: required ? "FAIL" : "WARN",
      via: "(not found)",
      detail: `Missing symbols: ${symbols.join(", ")}`,
    };
  };

  const checks = await Promise.all([
    checkCapability({
      name: "memory",
      required: true,
      exportKeys: ["./memory", "."],
      fallbackRelPaths: ["dist/memory.js", "dist/index.js"],
      symbols: ["MemoryStore"],
    }),
    checkCapability({
      name: "memoryConsolidate",
      required: false,
      exportKeys: [".", "./memory-consolidate"],
      fallbackRelPaths: ["dist/index.js", "dist/memory-consolidate.js"],
      symbols: [
        "classifyMemoryDynamic",
        "consolidateMemories",
        "maybeAutoConsolidate",
        "renderConsolidateCompact",
      ],
    }),
    checkCapability({
      name: "wiki",
      required: true,
      exportKeys: ["./wiki", "."],
      fallbackRelPaths: ["dist/wiki.js", "dist/index.js"],
      symbols: ["Wiki", "initWiki"],
    }),
    checkCapability({
      name: "code",
      required: true,
      exportKeys: ["./code", "."],
      fallbackRelPaths: ["dist/code.js", "dist/index.js"],
      symbols: ["CodeGraph"],
    }),
    checkCapability({
      name: "knowledgeLint",
      required: false,
      exportKeys: [".", "./knowledge-lint"],
      fallbackRelPaths: ["dist/index.js", "dist/knowledge-lint.js"],
      symbols: ["lintKnowledge", "renderKbLintCompact"],
    }),
    checkCapability({
      name: "kb",
      required: false,
      exportKeys: ["./kb", "."],
      fallbackRelPaths: ["dist/kb.js", "dist/index.js"],
      symbols: ["KnowledgeStore"],
    }),
    checkCapability({
      name: "closeout",
      required: false,
      exportKeys: ["./closeout", "."],
      fallbackRelPaths: ["dist/closeout.js", "dist/index.js"],
      symbols: ["harvestConversation"],
    }),
    checkCapability({
      name: "workflowRuntime",
      required: false,
      exportKeys: ["./workflow-runtime", "./orchestrator", "."],
      fallbackRelPaths: ["dist/workflow-runtime.js", "dist/index.js"],
      symbols: ["WorkflowStore", "workflowDbPath"],
    }),
    checkCapability({
      name: "workflowSkills",
      required: false,
      exportKeys: ["./workflow-skills", "."],
      fallbackRelPaths: ["dist/workflow-skills.js", "dist/index.js"],
      symbols: ["bindWorkflowSkill"],
    }),
    checkCapability({
      name: "knowledgeTelemetry",
      required: false,
      exportKeys: [".", "./knowledge-telemetry"],
      fallbackRelPaths: ["dist/index.js", "dist/knowledge-telemetry.js"],
      symbols: [
        "computeKnowledgeAnalytics",
        "listConflicts",
        "resolveConflictById",
        "getKnowledgeLineage",
        "syncLintConflicts",
      ],
    }),
    checkCapability({
      name: "knowledgeExport",
      required: false,
      exportKeys: [".", "./knowledge-export"],
      fallbackRelPaths: ["dist/index.js", "dist/knowledge-export.js"],
      symbols: ["buildKnowledgeExportBundle", "runKnowledgeExport", "discoverExporterAdapters"],
    }),
    checkCapability({
      name: "wikiChange",
      required: false,
      exportKeys: ["./wiki-change", "."],
      fallbackRelPaths: ["dist/wiki-change.js", "dist/index.js"],
      symbols: ["listWikiChanges", "proposeWikiChange", "applyWikiChange"],
    }),
  ]);

  const pluginPkg = readJson(PLUGIN_PKG_PATH);
  const pluginDeps = pluginPkg.dependencies ?? {};
  const upstreamDeps = pkg.dependencies ?? {};
  const depDiffs = [];
  for (const [dep, ver] of Object.entries(upstreamDeps)) {
    if (MCP_ONLY_UPSTREAM_DEPS.has(dep)) continue;
    if (pluginDeps[dep] !== ver) {
      depDiffs.push({
        dependency: dep,
        upstream: ver,
        plugin: pluginDeps[dep] ?? "(missing)",
      });
    }
  }

  return {
    name: pkg.name ?? "self-evolving-workflow",
    version: pkg.version ?? "unknown",
    license: pkg.license ?? "MIT",
    hasSkillsDir: existsSync(path.join(vendorRoot, "skills")),
    checks,
    depDiffs,
    ok: checks.every((c) => !c.required || c.status === "PASS"),
  };
}

function tryReadGitCommit(dir) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode === "localize") {
    const results = applyBilingualSkillDescriptions(DEFAULT_SKILL_DIRS, readJson(SKILL_ZH_PREFIXES_PATH), {
      dryRun: false,
    });
    for (const row of results) {
      const action = row.changed ? "updated" : "unchanged";
      console.log(`  [${row.status}] ${row.skillName.padEnd(16)} -> ${row.detail} (${action})`);
    }
    if (results.some((r) => r.status !== "PASS")) {
      process.exitCode = 1;
    }
    return;
  }

  let tempRoot = null;
  let candidateRoot = BUNDLED_VENDOR;
  let commitTag = null;

  try {
    if (args.mode === "from") {
      if (!args.sourceDir) {
        throw new Error("--from requires a directory path");
      }
      candidateRoot = path.resolve(args.sourceDir);
      commitTag = args.commitOverride ?? tryReadGitCommit(candidateRoot);
    } else if (args.mode === "npm") {
      tempRoot = mkdtempSync(path.join(os.tmpdir(), "evolve-upstream-sync-"));
      const packed = execFileSync(
        "npm",
        ["pack", `self-evolving-workflow@${args.npmSpec}`, "--silent"],
        { cwd: tempRoot, encoding: "utf8" },
      )
        .trim()
        .split(/\r?\n/u)
        .pop();
      if (!packed) {
        throw new Error("npm pack did not produce a tarball");
      }
      const unpackDir = path.join(tempRoot, "unpacked");
      mkdirSync(unpackDir, { recursive: true });
      execFileSync("tar", ["-xzf", path.join(tempRoot, packed), "-C", unpackDir]);
      candidateRoot = path.join(unpackDir, "package");
      const pluginNodeModules = path.join(PLUGIN_ROOT, "node_modules");
      const probeNodeModules = path.join(unpackDir, "node_modules");
      if (existsSync(pluginNodeModules) && !existsSync(probeNodeModules)) {
        symlinkSync(pluginNodeModules, probeNodeModules, "dir");
      }
      commitTag = args.commitOverride ?? null;
    }

    const report = await probeVendorCompatibility(candidateRoot);
    console.log(
      `\nUpstream compatibility probe: ${report.name}@${report.version} (${candidateRoot})`,
    );
    console.log(`Bundled skills/: ${report.hasSkillsDir ? "present" : "MISSING"}`);
    for (const row of report.checks) {
      const reqTag = row.required ? "required" : "optional";
      console.log(
        `  [${row.status}] ${row.name.padEnd(16)} (${reqTag}) via ${row.via} -> ${row.detail}`,
      );
    }
    if (report.depDiffs.length > 0) {
      console.log("\nDependency drift vs plugins/evolve/package.json:");
      for (const d of report.depDiffs) {
        console.log(
          `  - ${d.dependency}: plugin=${d.plugin} vs upstream=${d.upstream}`,
        );
      }
    } else {
      console.log("\nDependencies match plugins/evolve/package.json (0 drift).");
    }

    if (!report.ok) {
      console.error("\nRequired upstream contracts failed; aborting.");
      process.exitCode = 1;
      return;
    }

    if (args.mode === "check") {
      const localizationResults = applyBilingualSkillDescriptions(
        DEFAULT_SKILL_DIRS,
        readJson(SKILL_ZH_PREFIXES_PATH),
        { dryRun: true },
      );
      console.log("\nSkill localization check:");
      for (const row of localizationResults) {
        console.log(`  [${row.status}] ${row.skillName.padEnd(16)} -> ${row.detail}`);
      }
      if (localizationResults.some((r) => r.status !== "PASS")) {
        console.error(
          "\nLocalized skill descriptions are out of sync. Run: node scripts/sync-upstream.mjs --localize-skills",
        );
        process.exitCode = 1;
      }
    }

    if (args.mode !== "check" && (args.apply || args.mode === "from")) {
      rmSync(BUNDLED_VENDOR, { recursive: true, force: true });
      mkdirSync(BUNDLED_VENDOR, { recursive: true });
      for (const entry of VENDOR_SYNC_ENTRIES) {
        const srcEntry = path.join(candidateRoot, entry);
        if (!existsSync(srcEntry)) continue;
        cpSync(srcEntry, path.join(BUNDLED_VENDOR, entry), { recursive: true });
      }
      for (const relPath of VENDOR_PRUNE_REL_PATHS) {
        rmSync(path.join(BUNDLED_VENDOR, relPath), { recursive: true, force: true });
      }
      const localized = applyBilingualSkillDescriptions(
        DEFAULT_SKILL_DIRS,
        readJson(SKILL_ZH_PREFIXES_PATH),
        { dryRun: false },
      );
      if (localized.some((r) => r.status !== "PASS")) {
        throw new Error("Failed to apply bilingual prefixes to synced skills");
      }
      const prevMeta = existsSync(UPSTREAM_META_PATH)
        ? readJson(UPSTREAM_META_PATH)
        : {};
      const nextMeta = {
        name: report.name,
        repository:
          prevMeta.repository ??
          "https://github.com/catlog22/self-evolving-workflow",
        version: report.version,
        commit: commitTag ?? `npm:${report.version}`,
        license: report.license,
      };
      writeFileSync(
        UPSTREAM_META_PATH,
        `${JSON.stringify(nextMeta, null, 2)}\n`,
        "utf8",
      );
      console.log(
        `\nSynced ${report.name}@${report.version} into vendor/self-evolving-workflow and updated vendor/UPSTREAM.json.`,
      );
    }
  } finally {
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
