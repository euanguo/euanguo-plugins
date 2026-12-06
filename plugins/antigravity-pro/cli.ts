import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  parse,
  resolve,
} from "node:path";
import { experimental_hostToolchain } from "@get-bb/plugin-sdk/process";
import {
  AGY_ACP_PROXY_FLAG,
  AGY_ACP_PROXY_STATE_DIR_ENV,
  AGY_ACP_PROXY_THREAD_ID_ENV,
  isAgyAcpProxyDisabledForRequest,
  isSafeProxyStateId,
} from "./acp-proxy.ts";
import { resolveAgyProfile } from "./agy-paths.ts";
import { atomicWriteFile, sanitizeSubprocessEnv } from "./runtime-primitives.ts";

const ARTIFACT_DIGEST_RE = /^[a-f0-9]{64}$/u;

function resolveProxyHostFile(hostFile: string): string | null {
  try {
    if (lstatSync(hostFile).isFile()) return hostFile;
    return null;
  } catch {
    /* Search other artifacts when the original is gone. */
  }
  const digestDir = dirname(hostFile);
  if (!ARTIFACT_DIGEST_RE.test(basename(digestDir))) {
    return hostFile;
  }
  const pluginCacheDir = dirname(digestDir);
  const fileName = basename(hostFile);
  let entries;
  try {
    entries = readdirSync(pluginCacheDir, { withFileTypes: true });
  } catch {
    return null;
  }
  let bestPath: string | null = null;
  let bestMtimeMs = -1;
  for (const entry of entries) {
    if (!entry.isDirectory() || !ARTIFACT_DIGEST_RE.test(entry.name)) continue;
    const candidate = join(pluginCacheDir, entry.name, fileName);
    try {
      const stat = lstatSync(candidate);
      if (!stat.isFile()) continue;
      if (
        stat.mtimeMs > bestMtimeMs ||
        (stat.mtimeMs === bestMtimeMs && (bestPath === null || candidate > bestPath))
      ) {
        bestMtimeMs = stat.mtimeMs;
        bestPath = candidate;
      }
    } catch {
      continue;
    }
  }
  return bestPath;
}

function isDirectoryOrMissing(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
  }
}

const PROXY_HOST_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const PROXY_HOST_TOUCH_MS = 24 * 60 * 60 * 1000;

function sameFileContent(left: string, right: string): boolean {
  try {
    const rightStat = lstatSync(right);
    if (!rightStat.isFile()) return false;
    if (statSync(left).size !== rightStat.size) return false;
    return readFileSync(left).equals(readFileSync(right));
  } catch {
    return false;
  }
}

function pruneProxyHostCopies(cacheDir: string, keepDigest: string): void {
  let entries;
  try {
    entries = readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return;
  }
  const cutoff = Date.now() - PROXY_HOST_RETENTION_MS;
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      entry.name === keepDigest ||
      !ARTIFACT_DIGEST_RE.test(entry.name)
    ) {
      continue;
    }
    const dir = join(cacheDir, entry.name);
    try {
      const directory = lstatSync(dir);
      if (!directory.isDirectory()) continue;
      const children = readdirSync(dir);
      const newest =
        children.length === 0
          ? directory.mtimeMs
          : Math.max(...children.map((name) => lstatSync(join(dir, name)).mtimeMs));
      if (newest < cutoff) rmSync(dir, { recursive: true, force: true });
    } catch {
      continue;
    }
  }
}

function keepProxyHostCopy(target: string): string {
  try {
    if (Date.now() - lstatSync(target).mtimeMs > PROXY_HOST_TOUCH_MS) {
      const now = new Date();
      utimesSync(target, now, now);
    }
  } catch {
    // Retention is best effort.
  }
  return target;
}

// BB's ACP bridge keeps a session's launch command for the life of the session and respawns the agent
// from it. BB deletes the artifact directory on plugin reload or upgrade, so a command that names the
// artifact strands every session started before the reload. The proxy therefore launches from a copy
// the plugin owns, one per build, which outlives the artifact.
export function ensureStableProxyHostFile(
  hostFile: string,
  cacheDir: string,
): string | null {
  const digest = basename(dirname(hostFile));
  if (!ARTIFACT_DIGEST_RE.test(digest)) return null;
  const target = join(cacheDir, digest, basename(hostFile));
  try {
    if (!isDirectoryOrMissing(cacheDir) || !isDirectoryOrMissing(dirname(target))) {
      return null;
    }
    if (!existsSync(hostFile)) {
      return lstatSync(target).isFile() ? keepProxyHostCopy(target) : null;
    }
    if (!sameFileContent(hostFile, target)) {
      atomicWriteFile(target, readFileSync(hostFile));
      pruneProxyHostCopies(cacheDir, digest);
      return target;
    }
    return keepProxyHostCopy(target);
  } catch {
    return null;
  }
}

function resolveProxyLaunchFile(proxy: AgyAcpProxyLaunch): string | null {
  if (!proxy.hostCacheDir) return resolveProxyHostFile(proxy.hostFile);
  const stable = ensureStableProxyHostFile(proxy.hostFile, proxy.hostCacheDir);
  if (stable) return stable;
  const fallback = resolveProxyHostFile(proxy.hostFile);
  if (!fallback) return null;
  if (fallback === proxy.hostFile) return fallback;
  return ensureStableProxyHostFile(fallback, proxy.hostCacheDir) ?? fallback;
}

function isAbsoluteDirectory(path: string): boolean {
  return (
    isAbsolute(path) &&
    (process.platform !== "win32" || parse(path).root.length > 1)
  );
}

function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function agyFallbackCandidates(env: NodeJS.ProcessEnv): string[] {
  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA ?? "";
    const base = isAbsoluteDirectory(localAppData)
      ? localAppData
      : join(homedir(), "AppData", "Local");
    return [resolve(base, "agy", "bin", "agy.exe")];
  }
  return [
    resolve(homedir(), ".local", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ];
}

export function resolveAntigravityCommand(
  command: string,
  options?: { cwd?: string; env?: NodeJS.ProcessEnv },
): string | null {
  const trimmed = command.trim() || "agy";
  if (trimmed !== "agy") {
    return experimental_hostToolchain.resolve(trimmed, options);
  }
  const env = options?.env ?? process.env;
  const hostEnv = experimental_hostToolchain.environment(env);
  for (const entry of (hostEnv.PATH ?? "").split(delimiter)) {
    const dir =
      process.platform === "win32" ? entry.replace(/^"(.*)"$/, "$1") : entry;
    if (!isAbsoluteDirectory(dir)) continue;
    // Avoid cwd-first bare executable lookup on Windows.
    const found = experimental_hostToolchain.resolve(join(dir, trimmed), {
      env,
    });
    if (found) return found;
  }
  for (const candidate of agyFallbackCandidates(env)) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export const BB_ANTIGRAVITY_GEMINI_DIR_ENV = "BB_ANTIGRAVITY_GEMINI_DIR";
export const BB_ANTIGRAVITY_APP_DATA_DIR_ENV = "BB_ANTIGRAVITY_APP_DATA_DIR";

function nonEmptyEnvValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasFlag(args: readonly unknown[], names: readonly string[]): boolean {
  return args.some((arg) => {
    if (typeof arg !== "string") return false;
    return names.some((name) => arg === name || arg.startsWith(`${name}=`));
  });
}

export function resolveAntigravityProfileArgs(
  env: Record<string, unknown>,
  args: readonly unknown[] = [],
): string[] {
  const extraArgs: string[] = [];
  const geminiDir = nonEmptyEnvValue(env[BB_ANTIGRAVITY_GEMINI_DIR_ENV]);
  if (geminiDir !== null && !hasFlag(args, ["--gemini-dir", "--gemini_dir"])) {
    extraArgs.push("--gemini-dir", geminiDir);
  }
  const appDataDir = nonEmptyEnvValue(env[BB_ANTIGRAVITY_APP_DATA_DIR_ENV]);
  if (
    appDataDir !== null &&
    !hasFlag(args, ["--app-data-dir", "--app_data_dir"])
  ) {
    extraArgs.push("--app-data-dir", appDataDir);
  }
  return extraArgs;
}

function applyProfileFlags(
  spec: Record<string, any>,
  env: Record<string, unknown>,
): void {
  if (!Array.isArray(spec.args) || spec.args[0] !== "acp") return;
  const extraArgs = resolveAntigravityProfileArgs(env, spec.args);
  if (extraArgs.length > 0) {
    spec.args = [...spec.args, ...extraArgs];
  }
}

export function resolveAntigravityLaunchProfile(
  request: any,
  home = homedir(),
) {
  const params = request?.params;
  const options = params?.options;
  const spec = options?.providerOptions?.acpLaunchSpec;
  const args = Array.isArray(spec?.args)
    ? spec.args.filter((arg: unknown): arg is string => typeof arg === "string")
    : [];
  const env = { ...process.env, ...spec?.env, ...options?.envVars };
  const childHome = nonEmptyEnvValue(
    spec?.env?.[process.platform === "win32" ? "USERPROFILE" : "HOME"],
  );
  const sessionHome = nonEmptyEnvValue(
    options?.envVars?.[process.platform === "win32" ? "USERPROFILE" : "HOME"],
  );
  return resolveAgyProfile(
    [...args, ...resolveAntigravityProfileArgs(env, args)],
    sessionHome ?? childHome ?? home,
  );
}

export interface AgyAcpProxyLaunch {
  /** The host artifact, which runs the proxy when started with AGY_ACP_PROXY_FLAG. */
  hostFile: string;
  /** Where the proxy keeps per-session state; omit to keep it in memory only. */
  stateDir?: string;
  /** Where the plugin keeps a copy of each host artifact build to launch from. */
  hostCacheDir?: string;
}

function isAgyCommand(command: string): boolean {
  const base = basename(command.trim()).toLowerCase();
  return base === "agy" || base === "agy.exe";
}

// Resolve on the agent host, where the CLI is installed, rather than the BB server.
// With `proxy`, session launches go through the plugin's ACP proxy (acp-proxy.ts);
// provider/* requests keep calling agy directly.
export function resolveAntigravityLaunchSpec(
  request: any,
  proxy?: AgyAcpProxyLaunch,
): void {
  const params = request?.params;
  const method = typeof request?.method === "string" ? request.method : "";
  const targets = [
    { options: params?.providerOptions, envVars: params?.envVars },
    {
      options: params?.options?.providerOptions,
      envVars: params?.options?.envVars,
    },
  ];
  for (const { options, envVars } of targets) {
    const spec = options?.acpLaunchSpec;
    if (!spec || typeof spec !== "object" || typeof spec.command !== "string") {
      continue;
    }
    const rawCommand = spec.command.trim() || "agy";
    spec.command = rawCommand;
    const mergedEnv = sanitizeSubprocessEnv({
      ...process.env,
      ...spec.env,
      ...envVars,
    });
    const proxyDisabled = isAgyAcpProxyDisabledForRequest(request);
    spec.env = sanitizeSubprocessEnv(spec.env ?? {});
    if (envVars && typeof envVars === "object") {
      delete envVars.ELECTRON_RUN_AS_NODE;
    }
    const isAgy = isAgyCommand(rawCommand);
    if (rawCommand === "agy") {
      const command = resolveAntigravityCommand(rawCommand, {
        cwd: spec.cwd,
        env: process.env,
      });
      if (command) spec.command = command;
      else if (!method.startsWith("provider/")) {
        spec.command = agyFallbackCandidates(process.env)[0];
      }
    }
    applyProfileFlags(spec, mergedEnv);
    if (proxyDisabled) continue;
    if (!isAgy || !proxy || method.startsWith("provider/")) continue;
    const proxyHostFile = resolveProxyLaunchFile(proxy);
    if (!proxyHostFile) continue;
    const threadId = isSafeProxyStateId(params?.threadId)
      ? params.threadId
      : undefined;
    spec.args = [
      proxyHostFile,
      AGY_ACP_PROXY_FLAG,
      spec.command,
      ...(Array.isArray(spec.args) ? spec.args : []),
    ];
    if (spec.permissionCli && typeof spec.permissionCli === "object") {
      const offset =
        typeof spec.permissionCli.insertAfterArgs === "number"
          ? spec.permissionCli.insertAfterArgs
          : 0;
      spec.permissionCli = {
        ...spec.permissionCli,
        insertAfterArgs: offset + 3,
      };
    }
    spec.command = process.execPath;
    spec.env = {
      ...spec.env,
      ELECTRON_RUN_AS_NODE: "1",
      ...(proxy.stateDir ? { [AGY_ACP_PROXY_STATE_DIR_ENV]: proxy.stateDir } : {}),
      ...(threadId ? { [AGY_ACP_PROXY_THREAD_ID_ENV]: threadId } : {}),
    };
  }
}
