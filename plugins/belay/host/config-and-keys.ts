import {
  closeSync,
  existsSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  BELAY_BRANDING,
  type BelayConfig,
  BelayConfigSchema,
  DEFAULT_BELAY_CONFIG,
} from "../belay-core/domain/index.ts";
import { assertValidGitRef, runGit } from "../belay-host/git/run-git.ts";
import { isInsideRoot } from "../belay-host/support/fs-safe.ts";

const CONFIG_REL_PATH = `${BELAY_BRANDING.dataDirName}/config.json`;
const KEY_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/u;
const TRUSTED_KEYS_FILENAME = "trusted-keys.json";
const MAX_TRUSTED_KEYS_BYTES = 1024 * 1024;
const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = fsConstants.O_NONBLOCK ?? 0;

const TrustedKeysFileSchema = z.strictObject({
  keys: z.record(z.string().regex(KEY_ID_PATTERN), z.string().trim().min(1)),
});

/**
 * Checks whether `.belay/config.json` is symlinked, untracked/ignored, staged,
 * modified in the working tree, or changed since `baseRef`.
 */
export async function isBelayConfigDirty(
  repoPath: string,
  baseRef: string | null,
): Promise<boolean> {
  const belayDir = path.join(path.resolve(repoPath), BELAY_BRANDING.dataDirName);
  try {
    const dirStat = lstatSync(belayDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return true;
    }
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT") {
      return true;
    }
  }
  const configPath = path.join(belayDir, "config.json");
  let existsOnDisk = false;
  try {
    const stat = lstatSync(configPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return true;
    }
    existsOnDisk = true;
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT") {
      return true;
    }
  }
  if (baseRef === null) {
    return existsOnDisk;
  }
  if (existsOnDisk) {
    const trackedRes = await runGit({
      cwd: repoPath,
      subcommand: "ls-files",
      args: ["--error-unmatch", "--", CONFIG_REL_PATH],
      allowNonZeroExit: true,
    });
    if (trackedRes.exitCode !== 0) {
      return true;
    }
  }
  const statusRes = await runGit({
    cwd: repoPath,
    subcommand: "status",
    args: ["--porcelain=v1", "-z", "--", CONFIG_REL_PATH],
  });
  if (statusRes.stdout.length > 0) {
    return true;
  }
  const diffRes = await runGit({
    cwd: repoPath,
    subcommand: "diff",
    args: ["--quiet", assertValidGitRef(baseRef), "--", CONFIG_REL_PATH],
    allowNonZeroExit: true,
  });
  return diffRes.exitCode !== 0;
}

export async function loadBelayConfigFromRef(
  repoPath: string,
  ref: string | null,
): Promise<BelayConfig> {
  if (ref === null) {
    return DEFAULT_BELAY_CONFIG;
  }
  const safeRef = assertValidGitRef(ref);
  const res = await runGit({
    cwd: repoPath,
    subcommand: "show",
    args: [`${safeRef}:${CONFIG_REL_PATH}`],
    allowNonZeroExit: true,
  });
  if (res.exitCode !== 0) {
    return DEFAULT_BELAY_CONFIG;
  }
  return BelayConfigSchema.parse(JSON.parse(res.stdout) as unknown);
}

export function loadBelayConfig(repoPath: string): BelayConfig {
  const configPath = path.join(path.resolve(repoPath), BELAY_BRANDING.dataDirName, "config.json");
  if (!existsSync(configPath)) {
    return DEFAULT_BELAY_CONFIG;
  }
  const raw = readFileSync(configPath, "utf8");
  return BelayConfigSchema.parse(JSON.parse(raw) as unknown);
}

export async function loadTrustedConfig(input: {
  readonly repoPath: string;
  readonly baseRef?: string | null;
}): Promise<{ readonly config: BelayConfig; readonly dirty: boolean }> {
  const ref = input.baseRef ?? null;
  const dirty = await isBelayConfigDirty(input.repoPath, ref);
  const config = dirty
    ? await loadBelayConfigFromRef(input.repoPath, ref)
    : loadBelayConfig(input.repoPath);
  return { config, dirty };
}

/**
 * Resolves the out-of-repo Belay trust keyring directory (`~/.config/belay`
 * or `BELAY_KEYS_DIR`). Rejects any directory inside `repoPath`.
 */
export function resolveBelayKeysDir(overrideDir?: string, repoPath?: string): string {
  let resolved: string;
  if (overrideDir !== undefined && overrideDir.trim().length > 0) {
    resolved = path.resolve(overrideDir.trim());
  } else {
    const envDir = process.env.BELAY_KEYS_DIR?.trim();
    resolved =
      envDir && envDir.length > 0
        ? path.resolve(envDir)
        : path.join(homedir(), ".config", BELAY_BRANDING.id);
  }
  if (
    repoPath !== undefined &&
    repoPath.trim().length > 0 &&
    isInsideRoot(path.resolve(repoPath), resolved, {
      nocase: process.platform === "darwin" || process.platform === "win32",
    })
  ) {
    throw new Error(
      `UNTRUSTED_KEYS_DIR: keyring directory '${resolved}' must be outside target repository`,
    );
  }
  return resolved;
}

export function loadTrustedKeys(keysDir?: string, repoPath?: string): Record<string, string> {
  const filePath = path.join(resolveBelayKeysDir(keysDir, repoPath), TRUSTED_KEYS_FILENAME);
  let fd: number;
  try {
    fd = openSync(filePath, fsConstants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") return {};
    if (code === "ELOOP") {
      throw new Error(
        `UNTRUSTED_KEYS_DIR: trusted-keys.json must be a regular non-symlink file (${filePath})`,
      );
    }
    throw err;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error(
        `UNTRUSTED_KEYS_DIR: trusted-keys.json must be a regular non-symlink file (${filePath})`,
      );
    }
    if (process.platform !== "win32") {
      if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
        throw new Error(
          `UNTRUSTED_KEYS_DIR: trusted-keys.json is not owned by current uid (${filePath})`,
        );
      }
      if ((stat.mode & 0o022) !== 0) {
        throw new Error(
          `UNTRUSTED_KEYS_DIR: trusted-keys.json must not be group/world writable (${filePath})`,
        );
      }
    }
    if (stat.size > MAX_TRUSTED_KEYS_BYTES) {
      throw new Error(
        `UNTRUSTED_KEYS_DIR: trusted-keys.json exceeds ${MAX_TRUSTED_KEYS_BYTES} bytes (${filePath})`,
      );
    }
    const parsed = TrustedKeysFileSchema.parse(JSON.parse(readFileSync(fd, "utf8")) as unknown);
    return { ...parsed.keys };
  } finally {
    closeSync(fd);
  }
}
