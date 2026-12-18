import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";
import {
  isInsideRoot,
  isSymlinkPath,
  resolveRealPathWithAncestor,
  writeFileAtomic,
} from "../support/fs-safe.ts";

/**
 * Repository-scoped documents (`project_repo`), the only scope with a git
 * footprint: workflow presets at `<repo>/.bb/workflows/<id>.json` and single
 * node packs at `<repo>/.bb/node-packs/<id>.json`, and nowhere else.
 *
 * The id grammar is stricter than the shared schema on purpose: a filename may
 * not contain a dot, so `..` traversal cannot be spelled as an id, and
 * containment is re-checked with real paths against symlinked `.bb` dirs.
 */

export const REPO_PRESET_DIRECTORY = ".bb/workflows";

/** One `.bb/` subdirectory, selected per call; `workflows` stays the default. */
export const REPO_PRESET_SUBDIRS = ["workflows", "node-packs"] as const;

export type RepoPresetSubdir = (typeof REPO_PRESET_SUBDIRS)[number];

const PRESET_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/u;
const MAX_PRESET_BYTES = 2_000_000;
const MAX_PRESETS = 256;

export function assertRepoPresetSubdir(
  subdir: string | undefined,
): RepoPresetSubdir {
  if (subdir === undefined) return "workflows";
  if ((REPO_PRESET_SUBDIRS as readonly string[]).includes(subdir)) {
    return subdir as RepoPresetSubdir;
  }
  throw new Error(`INVALID_PRESET_SUBDIR: ${JSON.stringify(subdir)}`);
}

export interface RepoPresetEntry {
  readonly id: string;
  readonly path: string;
  readonly json: string;
}

export function assertRepoPresetId(id: string): string {
  if (!PRESET_ID_PATTERN.test(id)) {
    throw new Error(
      `INVALID_PRESET_ID: ${JSON.stringify(id)} must match ^[a-z][a-z0-9_-]{0,47}$`,
    );
  }
  return id;
}

function resolvePresetDirectory(
  repoPath: string,
  subdir: RepoPresetSubdir = "workflows",
): {
  repoRoot: string;
  presetDir: string;
} {
  const resolvedRepo = path.resolve(repoPath);
  if (!existsSync(resolvedRepo)) {
    throw new Error(`REPO_PATH_MISSING: ${resolvedRepo}`);
  }
  const repoRoot = resolveRealPathWithAncestor(resolvedRepo);
  const dotDirectory = path.join(repoRoot, ".bb");
  const presetDir = path.join(dotDirectory, subdir);

  if (isSymlinkPath(repoRoot)) {
    throw new Error(`PRESET_PATH_ESCAPE: ${repoRoot} is a symlink`);
  }
  if (existsSync(dotDirectory) && isSymlinkPath(dotDirectory)) {
    throw new Error(`PRESET_PATH_ESCAPE: ${dotDirectory} is a symlink`);
  }
  if (existsSync(presetDir) && isSymlinkPath(presetDir)) {
    throw new Error(`PRESET_PATH_ESCAPE: ${presetDir} is a symlink`);
  }
  if (!isInsideRoot(repoRoot, presetDir)) {
    throw new Error(`PRESET_PATH_ESCAPE: ${presetDir} is outside ${repoRoot}`);
  }
  return { repoRoot, presetDir };
}

export function readRepoPresets(input: {
  readonly repoPath: string;
  readonly subdir?: RepoPresetSubdir | undefined;
}): { presets: RepoPresetEntry[] } {
  let resolved: { repoRoot: string; presetDir: string };
  try {
    resolved = resolvePresetDirectory(
      input.repoPath,
      assertRepoPresetSubdir(input.subdir),
    );
  } catch {
    return { presets: [] };
  }
  if (!existsSync(resolved.presetDir)) return { presets: [] };

  let names: string[];
  try {
    names = readdirSync(resolved.presetDir);
  } catch {
    return { presets: [] };
  }
  names.sort((left, right) => left.localeCompare(right));

  const presets: RepoPresetEntry[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -".json".length);
    if (!PRESET_ID_PATTERN.test(id)) continue;
    const absolute = path.join(resolved.presetDir, name);
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(absolute);
    } catch {
      continue;
    }
    if (!stats.isFile() || stats.size > MAX_PRESET_BYTES) continue;

    let json: string;
    try {
      json = readFileSync(absolute, "utf8");
    } catch {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(json);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        continue;
      }
    } catch {
      continue;
    }

    presets.push({ id, path: absolute, json });
    if (presets.length >= MAX_PRESETS) break;
  }
  return { presets };
}

export function writeRepoPreset(input: {
  readonly repoPath: string;
  readonly id: string;
  readonly json: string;
  readonly subdir?: RepoPresetSubdir | undefined;
}): { path: string; created: boolean } {
  const id = assertRepoPresetId(input.id);
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.json);
  } catch {
    throw new Error("INVALID_PRESET_JSON: preset content is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("INVALID_PRESET_JSON: a preset must be a JSON object");
  }

  const resolved = resolvePresetDirectory(
    input.repoPath,
    assertRepoPresetSubdir(input.subdir),
  );
  mkdirSync(resolved.presetDir, { recursive: true, mode: 0o755 });
  // Re-check after creation: a racing `mkdir -p` cannot plant a symlink now.
  if (!isInsideRoot(resolved.repoRoot, resolved.presetDir)) {
    throw new Error(
      `PRESET_PATH_ESCAPE: ${resolved.presetDir} escaped ${resolved.repoRoot}`,
    );
  }

  const target = path.join(resolved.presetDir, `${id}.json`);
  if (existsSync(target) && isSymlinkPath(target)) {
    throw new Error(`PRESET_PATH_ESCAPE: ${target} is a symlink`);
  }
  const created = !existsSync(target);
  const content = input.json.endsWith("\n") ? input.json : `${input.json}\n`;
  writeFileAtomic(target, content, 0o644);
  return { path: target, created };
}

export function deleteRepoPreset(input: {
  readonly repoPath: string;
  readonly id: string;
  readonly subdir?: RepoPresetSubdir | undefined;
}): { deleted: boolean } {
  const id = assertRepoPresetId(input.id);
  let resolved: { repoRoot: string; presetDir: string };
  try {
    resolved = resolvePresetDirectory(
      input.repoPath,
      assertRepoPresetSubdir(input.subdir),
    );
  } catch {
    return { deleted: false };
  }
  const target = path.join(resolved.presetDir, `${id}.json`);
  if (!existsSync(target) || isSymlinkPath(target)) return { deleted: false };
  if (!isInsideRoot(resolved.repoRoot, target)) {
    throw new Error(`PRESET_PATH_ESCAPE: ${target} is outside ${resolved.repoRoot}`);
  }
  unlinkSync(target);
  return { deleted: true };
}
