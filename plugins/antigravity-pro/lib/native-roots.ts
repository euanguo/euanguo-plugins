import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { experimental_filterResolvedNativeRoots } from "@get-bb/plugin-sdk/host";
import { z } from "zod";
import { resolveAgyProfile } from "./agy-paths.ts";
import { resolveAntigravityProfileArgs } from "./cli.ts";

const PLUGIN_MANIFEST_PATHS = [
  "plugin.json",
  join(".antigravity-plugin", "plugin.json"),
  join(".gemini-plugin", "plugin.json"),
];
const PROJECT_PLUGIN_DIRECTORIES = [".agents", ".agent"];

const pluginManifestSchema = z
  .object({ disabled: z.boolean().optional() })
  .passthrough();

const configSchema = z
  .object({
    plugins: z
      .record(
        z.string(),
        z.object({ enabled: z.boolean().optional() }).passthrough(),
      )
      .optional(),
  })
  .passthrough();

type AntigravityConfig = z.infer<typeof configSchema>;

function readJsonWithSchema<T>(
  filePath: string,
  schema: z.ZodType<T>,
): T | null {
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) return null;
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function childDirectoryPaths(parentDir: string): string[] {
  try {
    if (!existsSync(parentDir) || !statSync(parentDir).isDirectory()) {
      return [];
    }
    return readdirSync(parentDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(parentDir, entry.name))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function resolveProjectAncestorDirectories(cwd: string): string[] {
  const dirs: string[] = [];
  let current = resolve(cwd);
  for (;;) {
    dirs.push(current);
    if (existsSync(join(current, ".git"))) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function pluginEnabled(
  pluginRootPath: string,
  config: AntigravityConfig | null,
): boolean {
  const pluginName = pluginRootPath.split(/[\\/]/).pop() ?? "";
  for (const manifestPath of PLUGIN_MANIFEST_PATHS) {
    const manifest = readJsonWithSchema(
      join(pluginRootPath, manifestPath),
      pluginManifestSchema,
    );
    if (manifest !== null) {
      const choice = config?.plugins?.[pluginName]?.enabled;
      return choice ?? manifest.disabled !== true;
    }
  }
  return false;
}

export interface AntigravityResolvedSkillRoot {
  origin: "project" | "user";
  path: string;
  shape: "skills";
  recursive: boolean;
}

function pluginSkillRoots(
  pluginsPath: string,
  origin: "project" | "user",
  config: AntigravityConfig | null,
): AntigravityResolvedSkillRoot[] {
  const roots: AntigravityResolvedSkillRoot[] = [];
  for (const pluginRootPath of childDirectoryPaths(pluginsPath)) {
    if (!pluginEnabled(pluginRootPath, config)) continue;
    const skillsPath = join(pluginRootPath, "skills");
    if (existsSync(skillsPath)) {
      roots.push({
        origin,
        path: skillsPath,
        shape: "skills",
        recursive: false,
      });
    }
  }
  return roots;
}

export function resolveAntigravityPluginSkillRoots(options: {
  cwd: string | null;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  warn?: (message: string) => void;
}): { skills: AntigravityResolvedSkillRoot[] } {
  const home = options.homeDir ?? homedir();
  const env = options.env ?? process.env;
  const { geminiDir } = resolveAgyProfile(
    resolveAntigravityProfileArgs(env),
    home,
  );
  const config = readJsonWithSchema(
    join(geminiDir, "config", "config.json"),
    configSchema,
  );

  const rawSkills: AntigravityResolvedSkillRoot[] = [];
  if (options.cwd && isAbsolute(options.cwd)) {
    for (const dir of resolveProjectAncestorDirectories(options.cwd)) {
      for (const dirName of PROJECT_PLUGIN_DIRECTORIES) {
        rawSkills.push(
          ...pluginSkillRoots(join(dir, dirName, "plugins"), "project", config),
        );
      }
    }
  }

  for (const userPluginsDir of [
    join(geminiDir, "config", "plugins"),
    join(geminiDir, "plugins"),
  ]) {
    rawSkills.push(...pluginSkillRoots(userPluginsDir, "user", config));
  }

  const filtered = experimental_filterResolvedNativeRoots(
    { skills: rawSkills },
    { warn: options.warn ?? (() => {}) },
  );
  return { skills: filtered.answer.skills };
}
