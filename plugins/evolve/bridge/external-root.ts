import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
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

function resolveWithExistingRealpath(absPath: string): string {
  const normalized = path.resolve(absPath);
  let cursor = normalized;
  const trailing: string[] = [];
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  try {
    const baseReal = realpathSync(cursor);
    return trailing.length > 0 ? path.join(baseReal, ...trailing) : baseReal;
  } catch {
    return normalized;
  }
}

export function expandAndResolveExternalPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error("外置存储路径不能为空。");
  }
  const expanded =
    trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;
  if (!path.isAbsolute(expanded)) {
    throw new Error(`必须填写绝对路径（支持 ~ 开头）：${rawPath}`);
  }
  return path.resolve(expanded);
}

export function validateCustomExternalRoot(args: {
  readonly targetPath: string;
  readonly forbiddenRepoPaths: readonly (string | null | undefined)[];
}): string {
  const resolved = expandAndResolveExternalPath(args.targetPath);
  const parsedRoot = path.parse(resolved).root;
  if (resolved === parsedRoot) {
    throw new Error("不能将文件系统根目录作为项目外置存储目录。");
  }
  const home = path.resolve(os.homedir());
  if (resolved === home) {
    throw new Error("请指定用户主目录下的具体子目录，不要直接使用家目录根路径。");
  }

  const candidateReal = resolveWithExistingRealpath(resolved);
  for (const rawForbidden of args.forbiddenRepoPaths) {
    if (!rawForbidden?.trim()) continue;
    const forbiddenResolved = path.resolve(rawForbidden.trim());
    const forbiddenReal = resolveWithExistingRealpath(forbiddenResolved);
    if (
      candidateReal === forbiddenReal ||
      candidateReal.startsWith(forbiddenReal + path.sep) ||
      forbiddenReal.startsWith(candidateReal + path.sep)
    ) {
      throw new Error(
        `外置存储目录禁止与业务仓库或工作目录重叠（零侵入红线）：${resolved}`,
      );
    }
  }

  // Also check parent chain of the resolved path for an unrelated non-Evolve git repo
  let probe = resolved;
  for (let depth = 0; depth < 8; depth += 1) {
    const gitMarker = path.join(probe, ".git");
    if (existsSync(gitMarker)) {
      const looksLikeManagedEvolveRoot =
        probe === resolved &&
        (existsSync(path.join(probe, ".evolve")) ||
          existsSync(path.join(probe, "overlays")) ||
          existsSync(path.join(probe, "wiki")));
      if (!looksLikeManagedEvolveRoot) {
        throw new Error(
          `目标路径位于现有 Git 业务仓（${probe}）内部，为防污染仓库已拦截：${resolved}`,
        );
      }
      break;
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  return resolved;
}

const MIGRATABLE_ROOT_ENTRIES = [
  ".evolve",
  "wiki",
  "overlays",
  "skills",
  "exports",
  "codegraph",
] as const;

export function migrateExternalRootContents(args: {
  readonly fromRoot: string;
  readonly toRoot: string;
}): {
  readonly migratedItems: string[];
  readonly skippedExisting: string[];
  readonly attachedExistingStore: boolean;
} {
  const fromResolved = path.resolve(args.fromRoot);
  const toResolved = path.resolve(args.toRoot);
  if (fromResolved === toResolved || !existsSync(fromResolved)) {
    return {
      migratedItems: [],
      skippedExisting: [],
      attachedExistingStore: existsSync(path.join(toResolved, ".evolve", "memory.db")),
    };
  }

  mkdirSync(toResolved, { recursive: true });
  const targetAlreadyInitialized =
    existsSync(path.join(toResolved, ".evolve", "memory.db")) ||
    existsSync(path.join(toResolved, "wiki", "purpose.md"));

  const migratedItems: string[] = [];
  const skippedExisting: string[] = [];

  for (const name of MIGRATABLE_ROOT_ENTRIES) {
    const src = path.join(fromResolved, name);
    const dst = path.join(toResolved, name);
    if (!existsSync(src)) continue;

    if (name === ".evolve") {
      mkdirSync(dst, { recursive: true });
      for (const child of readdirSync(src)) {
        // Never copy transient lock / shm / wal files across roots
        if (child.endsWith(".lock") || child.endsWith(".pid") || child.endsWith("-shm") || child.endsWith("-wal")) {
          continue;
        }
        const childSrc = path.join(src, child);
        const childDst = path.join(dst, child);
        if (existsSync(childDst)) {
          skippedExisting.push(`.evolve/${child}`);
          continue;
        }
        cpSync(childSrc, childDst, { recursive: true, force: false });
        migratedItems.push(`.evolve/${child}`);
      }
      continue;
    }

    if (targetAlreadyInitialized && existsSync(dst)) {
      skippedExisting.push(name);
      continue;
    }
    if (!existsSync(dst)) {
      cpSync(src, dst, { recursive: true, force: false });
      migratedItems.push(name);
    } else if (name === "overlays") {
      skippedExisting.push(name);
    } else {
      skippedExisting.push(name);
    }
  }

  return {
    migratedItems,
    skippedExisting,
    attachedExistingStore: targetAlreadyInitialized,
  };
}

function measurePathBytes(targetPath: string, depth = 0): number {
  if (!existsSync(targetPath) || depth > 5) return 0;
  try {
    const st = statSync(targetPath);
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    let total = 0;
    for (const entry of readdirSync(targetPath)) {
      if (entry === ".git") continue;
      total += measurePathBytes(path.join(targetPath, entry), depth + 1);
    }
    return total;
  } catch {
    return 0;
  }
}

export interface StorageSlotSummary {
  readonly key: string;
  readonly label: string;
  readonly exists: boolean;
  readonly bytes: number;
  readonly path: string;
}

export interface ProjectExternalStorageStatus {
  readonly evolveRoot: string;
  readonly defaultEvolveRoot: string;
  readonly customEvolveRoot: string | null;
  readonly isCustomRoot: boolean;
  readonly totalBytes: number;
  readonly slots: StorageSlotSummary[];
}

export function inspectProjectExternalStorage(args: {
  readonly evolveRoot: string;
  readonly defaultEvolveRoot: string;
  readonly customEvolveRoot: string | null;
}): ProjectExternalStorageStatus {
  const memoryDbPath = path.join(args.evolveRoot, ".evolve", "memory.db");
  const telemetryDbPath = path.join(args.evolveRoot, ".evolve", "telemetry.db");
  const closeoutDbPath = path.join(args.evolveRoot, ".evolve", "closeout.db");
  const workflowDbPath = path.join(args.evolveRoot, ".evolve", "workflow.db");
  const wikiDir = path.join(args.evolveRoot, "wiki");
  const overlaysDir = path.join(args.evolveRoot, "overlays");
  const exportsDir = path.join(args.evolveRoot, "exports");

  const slots: StorageSlotSummary[] = [
    {
      key: "memory",
      label: "记忆库 (memory.db)",
      exists: existsSync(memoryDbPath),
      bytes: measurePathBytes(memoryDbPath),
      path: memoryDbPath,
    },
    {
      key: "telemetry",
      label: "遥测 / 收尾 (telemetry)",
      exists: existsSync(telemetryDbPath) || existsSync(closeoutDbPath),
      bytes: measurePathBytes(telemetryDbPath) + measurePathBytes(closeoutDbPath),
      path: telemetryDbPath,
    },
    {
      key: "workflow",
      label: "工作流库 (workflow.db)",
      exists: existsSync(workflowDbPath),
      bytes: measurePathBytes(workflowDbPath),
      path: workflowDbPath,
    },
    {
      key: "wiki",
      label: "外置 Wiki",
      exists: existsSync(path.join(wikiDir, "purpose.md")),
      bytes: measurePathBytes(wikiDir),
      path: wikiDir,
    },
    {
      key: "overlays",
      label: "规则 Overlays",
      exists: existsSync(path.join(overlaysDir, "rules.json")),
      bytes: measurePathBytes(overlaysDir),
      path: overlaysDir,
    },
    {
      key: "exports",
      label: "增量导出目录",
      exists: existsSync(exportsDir),
      bytes: measurePathBytes(exportsDir),
      path: exportsDir,
    },
  ];

  const totalBytes = slots.reduce((sum, s) => sum + s.bytes, 0);

  return {
    evolveRoot: args.evolveRoot,
    defaultEvolveRoot: args.defaultEvolveRoot,
    customEvolveRoot: args.customEvolveRoot,
    isCustomRoot:
      Boolean(args.customEvolveRoot) &&
      path.resolve(args.evolveRoot) !== path.resolve(args.defaultEvolveRoot),
    totalBytes,
    slots,
  };
}
