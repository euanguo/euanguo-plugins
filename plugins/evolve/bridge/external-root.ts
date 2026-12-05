import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { UpstreamCoreBundle } from "./upstream-loader.ts";

const GITIGNORE_CONTENT = [
  "# Transient SQLite databases / locks / WAL files inside external evolveRoot",
  ".evolve/*.db",
  ".evolve/*.db-shm",
  ".evolve/*.db-wal",
  ".evolve/*.lock",
  ".evolve/*.pid",
  "",
].join("\n");

function runGitSync(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  }).trim();
}

export function resolveExternalProjectRoot(
  storageRoot: string,
  projectKey: string,
): string {
  return path.join(storageRoot, "projects", projectKey);
}

export function resolveExternalStorageRoot(args: {
  readonly dbName: string | undefined;
  readonly experimentalDataDir?: string | null;
  readonly pluginId?: string;
}): string {
  if (args.dbName && args.dbName !== ":memory:") {
    return path.join(path.dirname(args.dbName), "evolve-storage");
  }
  if (args.experimentalDataDir) {
    return path.join(
      args.experimentalDataDir,
      "plugins",
      args.pluginId ?? "evolve",
      "evolve-storage",
    );
  }
  return path.join(process.cwd(), ".tmp-evolve-storage");
}

function ensurePrivateGitRepo(evolveRoot: string): void {
  const gitDir = path.join(evolveRoot, ".git");
  if (!existsSync(gitDir)) {
    runGitSync(evolveRoot, ["init", "-q"]);
    runGitSync(evolveRoot, ["config", "user.email", "evolve-plugin@local.bb"]);
    runGitSync(evolveRoot, ["config", "user.name", "BB Evolve"]);
    runGitSync(evolveRoot, ["config", "commit.gpgsign", "false"]);
  }
  const ignorePath = path.join(evolveRoot, ".gitignore");
  if (!existsSync(ignorePath)) {
    writeFileSync(ignorePath, GITIGNORE_CONTENT, "utf8");
  }
}

export function commitExternalRootChanges(
  evolveRoot: string,
  message: string,
): string {
  ensurePrivateGitRepo(evolveRoot);
  runGitSync(evolveRoot, ["add", "--", "skills", "overlays", "wiki", ".gitignore"]);
  const staged = runGitSync(evolveRoot, ["diff", "--cached", "--name-only"]);
  if (staged.length > 0) {
    runGitSync(evolveRoot, [
      "-c",
      "user.email=evolve-plugin@local.bb",
      "-c",
      "user.name=BB Evolve",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--no-verify",
      "-q",
      "-m",
      message,
    ]);
  }
  try {
    return runGitSync(evolveRoot, ["rev-parse", "HEAD"]);
  } catch {
    // Edge case: initial empty tree if nothing existed yet
    runGitSync(evolveRoot, [
      "-c",
      "user.email=evolve-plugin@local.bb",
      "-c",
      "user.name=BB Evolve",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--allow-empty",
      "--no-verify",
      "-q",
      "-m",
      message,
    ]);
    return runGitSync(evolveRoot, ["rev-parse", "HEAD"]);
  }
}

export function getExternalRepoHead(evolveRoot: string): string | null {
  if (!existsSync(path.join(evolveRoot, ".git"))) return null;
  try {
    return runGitSync(evolveRoot, ["rev-parse", "HEAD"]);
  } catch {
    return null;
  }
}

/**
 * Ensures `<evolveRoot>` exists with upstream `.evolve/`, `wiki/`, `overlays/`,
 * mirrored `skills/`, and a private Git repository so upstream `bindWorkflowSkill`
 * & `WorkflowStore` pin commits cleanly without ever writing into business repos.
 */
export function ensureExternalEvolveRoot(args: {
  readonly evolveRoot: string;
  readonly pluginRoot: string;
  readonly upstream: UpstreamCoreBundle;
}): string {
  const { evolveRoot, pluginRoot, upstream } = args;
  mkdirSync(evolveRoot, { recursive: true });
  mkdirSync(path.join(evolveRoot, ".evolve"), { recursive: true });
  mkdirSync(path.join(evolveRoot, "overlays"), { recursive: true });

  const wikiPurpose = path.join(evolveRoot, "wiki", "purpose.md");
  if (!existsSync(wikiPurpose)) {
    upstream.wiki.initWiki(evolveRoot);
  }

  const targetSkillsDir = path.join(evolveRoot, "skills");
  const versionStampPath = path.join(evolveRoot, "skills", ".upstream-version.json");
  const bundledSkillsDir = path.join(upstream.activeVendorRoot, "skills");
  const upstreamPkg = JSON.parse(
    readFileSync(path.join(pluginRoot, "vendor", "UPSTREAM.json"), "utf8"),
  ) as { version?: string; commit?: string };
  const stampValue = `${upstreamPkg.version ?? "0.10.0"}@${upstreamPkg.commit ?? "unknown"}`;

  let needsSkillSync = !existsSync(targetSkillsDir);
  if (!needsSkillSync && existsSync(versionStampPath)) {
    try {
      const existing = JSON.parse(readFileSync(versionStampPath, "utf8")) as {
        stamp?: string;
      };
      needsSkillSync = existing.stamp !== stampValue;
    } catch {
      needsSkillSync = true;
    }
  } else if (!existsSync(versionStampPath)) {
    needsSkillSync = true;
  }

  if (needsSkillSync && existsSync(bundledSkillsDir)) {
    rmSync(targetSkillsDir, { recursive: true, force: true });
    cpSync(bundledSkillsDir, targetSkillsDir, { recursive: true, force: true });
    writeFileSync(
      versionStampPath,
      JSON.stringify({ stamp: stampValue, updatedAt: new Date().toISOString() }, null, 2),
      "utf8",
    );
  }

  const rulesJson = path.join(evolveRoot, "overlays", "rules.json");
  if (!existsSync(rulesJson)) {
    writeFileSync(rulesJson, "[]\n", "utf8");
  }
  const rulesMd = path.join(evolveRoot, "overlays", "RULES_OVERLAY.md");
  if (!existsSync(rulesMd)) {
    writeFileSync(
      rulesMd,
      "# Project Rule Overlays\n\nNo custom project rule overlays active yet.\n",
      "utf8",
    );
  }

  return commitExternalRootChanges(evolveRoot, "chore(evolve): sync external project workspace");
}
