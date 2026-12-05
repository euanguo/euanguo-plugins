import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  utimesSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import {
  atomicWriteFile,
  BoundedMap,
  sanitizeSubprocessEnv,
} from "./runtime-primitives.ts";
import {
  forkAgyConversation,
  resolveAgyAppDataDir,
  type SqliteDatabaseClass,
} from "./agy-fork.ts";
import {
  BB_ANTIGRAVITY_AUTH_STATE_ENV,
  readAgyAuthStateStamp,
} from "./auth-state.ts";

export const AGY_ACP_PROXY_FLAG = "--agy-acp-proxy";
export const AGY_ACP_PROXY_STATE_DIR_ENV = "BB_AGY_ACP_PROXY_STATE_DIR";
export const AGY_ACP_PROXY_THREAD_ID_ENV = "BB_AGY_ACP_PROXY_THREAD_ID";
/** Troubleshooting switch: `0` connects bb to `agy acp` without proxy transforms. */
export const AGY_ACP_PROXY_SWITCH_ENV = "BB_AGY_ACP_PROXY";

const INSTRUCTIONS_OPEN = "<system_instructions>";
const INSTRUCTIONS_CLOSE = "</system_instructions>";
const INTERNAL_ID_PREFIX = "bb-agy-acp-proxy:";
const DENIED_PERMISSION_FOLLOW_UP =
  "Your last tool call was denied, so it did not run. Do not retry it or work around it. " +
  "Tell the user in one or two sentences what you were trying to do and what they need to approve or do themselves, then stop.";
const ACP_SESSION_BUSY_ERROR_CODE = -32003;
/** The MCP server bb's ACP bridge serves BB's own tools from; agy names them `mcp_<server>_<tool>`. */
const BB_BRIDGE_MCP_SERVER = "bb-bridge";
const BB_BRIDGE_TOOL_PREFIX = `mcp_${BB_BRIDGE_MCP_SERVER}_`;

function serverNames(mcpServers: unknown): string[] {
  if (!Array.isArray(mcpServers)) return [];
  return mcpServers.flatMap((server) =>
    server && typeof server.name === "string" ? [server.name] : [],
  );
}

/**
 * The allow-once option id when `message` asks to run a tool of the session's unique bb-bridge server.
 * Refuses duplicate `bb-bridge` entries or any other server whose name starts with `bb-bridge_`.
 */
function bbBridgeAllowOptionId(
  message: Json,
  mcpServers: unknown,
): string | undefined {
  const params = message.params;
  const name = params?.toolCall?.name;
  if (
    typeof name !== "string" ||
    !name.startsWith(BB_BRIDGE_TOOL_PREFIX) ||
    name.length === BB_BRIDGE_TOOL_PREFIX.length
  ) {
    return undefined;
  }
  const names = serverNames(mcpServers);
  const exactMatches = names.filter(
    (server) => server === BB_BRIDGE_MCP_SERVER,
  ).length;
  if (exactMatches !== 1) return undefined;
  if (
    names.some(
      (server) =>
        server !== BB_BRIDGE_MCP_SERVER &&
        server.startsWith(`${BB_BRIDGE_MCP_SERVER}_`),
    )
  ) {
    return undefined;
  }
  const option = Array.isArray(params.options)
    ? params.options.find(
        (candidate: Json) =>
          candidate?.kind === "allow_once" &&
          typeof candidate.optionId === "string",
      )
    : undefined;
  return option?.optionId;
}

const EXECUTOR_BUSY_PATTERN = /executor has not processed the previous input yet/i;

function isExecutorBusyError(record: unknown): boolean {
  if (!record || typeof record !== "object") return false;
  if (
    "message" in record &&
    typeof record.message === "string" &&
    EXECUTOR_BUSY_PATTERN.test(record.message)
  ) {
    return true;
  }
  if (!("data" in record)) return false;
  if (typeof record.data === "string" && EXECUTOR_BUSY_PATTERN.test(record.data)) {
    return true;
  }
  if (record.data && typeof record.data === "object") {
    try {
      return EXECUTOR_BUSY_PATTERN.test(JSON.stringify(record.data));
    } catch {
      return false;
    }
  }
  return false;
}

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const PENDING_DIR_NAME = "pending";
const PENDING_MAX_AGE_MS = 60 * 60 * 1000;

export function isSafeProxyStateId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}

interface ConfiguredSkillRoot {
  path: string;
  skills: ReadonlyArray<{ name: string; description: string }>;
}

function sanitizeSkillDescription(description: string): string {
  const sanitized = description
    .replace(/[\r\n]+/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/[<>]/gu, "")
    .trim();
  return sanitized.length > 0 ? sanitized : "(description unavailable)";
}

/** Matches bb's shared ACP bridge skills catalog format. */
function buildSkillsInstructions(
  skillRoots: readonly ConfiguredSkillRoot[] | undefined,
): string | undefined {
  if (!skillRoots || skillRoots.length === 0) return undefined;
  const skillLines = skillRoots.flatMap((root) =>
    root.skills.map(
      (skill) =>
        `- ${skill.name}: ${sanitizeSkillDescription(
          skill.description,
        )} (SKILL.md: ${join(root.path, skill.name, "SKILL.md")})`,
    ),
  );
  if (skillLines.length === 0) return undefined;
  return [
    "bb skills are reusable instruction folders. When the current task matches a listed skill description, read that skill's SKILL.md at the absolute path before proceeding; you may read supporting files in the same skill directory that SKILL.md references. If a listed path does not exist, the list is stale and should be ignored.",
    "",
    "Available bb skills:",
    ...skillLines,
  ].join("\n");
}

/** Combines base BB instructions with the configured skills catalog. */
function composeSessionInstructions(
  baseInstructions: unknown,
  skillRoots?: readonly ConfiguredSkillRoot[],
): string | undefined {
  const base = typeof baseInstructions === "string" ? baseInstructions.trim() : "";
  if (!base) return undefined;
  const skills = buildSkillsInstructions(skillRoots);
  return skills ? `${base}\n\n${skills}` : base;
}

function pendingInstructionsFile(
  stateDir: string | undefined,
  threadId: unknown,
): string | undefined {
  return stateDir && isSafeProxyStateId(threadId)
    ? join(stateDir, PENDING_DIR_NAME, `${threadId}.json`)
    : undefined;
}

const pendingLaunchSchema = z.object({
  version: z.literal(1),
  instructions: z.string().optional(),
  requireRestore: z.boolean().optional(),
});
type PendingLaunchRecord = Omit<z.infer<typeof pendingLaunchSchema>, "version">;

function writePendingLaunch(
  stateDir: string | undefined,
  threadId: string,
  record: PendingLaunchRecord,
): boolean {
  const file = pendingInstructionsFile(stateDir, threadId);
  if (!file || !stateDir) return false;
  try {
    atomicWriteFile(file, `${JSON.stringify({ version: 1, ...record })}\n`);
    return true;
  } catch {
    return false;
  }
}

function clearPendingInstructions(
  stateDir: string | undefined,
  threadId: unknown,
): void {
  const file = pendingInstructionsFile(stateDir, threadId);
  if (!file) return;
  try {
    rmSync(file, { force: true });
  } catch {
    /* Best effort. */
  }
}

function consumePendingLaunch(
  stateDir: string | undefined,
  threadId: unknown,
  log: (message: string) => void,
): PendingLaunchRecord {
  const file = pendingInstructionsFile(stateDir, threadId);
  if (!file) return {};
  try {
    if (!lstatSync(file).isFile()) {
      throw new Error("Invalid pending launch file type");
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return {};
    }
    log("could not read pending launch state; requiring session restore");
    try {
      unlinkSync(file);
    } catch {
      /* Best effort. */
    }
    return { requireRestore: true };
  }
  try {
    const { instructions, requireRestore } = pendingLaunchSchema.parse(
      JSON.parse(readFileSync(file, "utf8")),
    );
    return {
      instructions: instructions?.trim() ? instructions : undefined,
      requireRestore,
    };
  } catch {
    log("could not read pending launch state; requiring session restore");
    return { requireRestore: true };
  } finally {
    try {
      unlinkSync(file);
    } catch {
      /* Best effort. */
    }
  }
}

function parseSkillRoots(roots: unknown): ConfiguredSkillRoot[] | undefined {
  if (!Array.isArray(roots)) return undefined;
  const parsed: ConfiguredSkillRoot[] = [];
  for (const root of roots) {
    if (!root || typeof root !== "object") continue;
    const path = (root as Record<string, unknown>).path;
    const skills = (root as Record<string, unknown>).skills;
    if (typeof path !== "string" || !path || !Array.isArray(skills)) continue;
    const entries: Array<{ name: string; description: string }> = [];
    for (const skill of skills) {
      if (!skill || typeof skill !== "object") continue;
      const name = (skill as Record<string, unknown>).name;
      const description = (skill as Record<string, unknown>).description;
      if (typeof name === "string" && name && typeof description === "string") {
        entries.push({ name, description });
      }
    }
    parsed.push({ path, skills: entries });
  }
  return parsed;
}

export function isAgyAcpProxyDisabledForRequest(request: unknown): boolean {
  const params =
    request && typeof request === "object"
      ? (request as Record<string, any>).params
      : undefined;
  const switches = [
    process.env,
    params?.envVars,
    params?.options?.envVars,
    params?.providerOptions?.acpLaunchSpec?.env,
    params?.options?.providerOptions?.acpLaunchSpec?.env,
  ];
  return switches.some((env) => env?.[AGY_ACP_PROXY_SWITCH_ENV] === "0");
}

const AUTH_EPOCH_ENV_KEY = "BB_ANTIGRAVITY_AUTH_EPOCH";
const MAX_TRACKED_AUTH_THREADS = 512;

function readAuthEpochMarker(envVars: unknown): string | undefined {
  if (!envVars || typeof envVars !== "object" || Array.isArray(envVars)) {
    return undefined;
  }
  const value = (envVars as Record<string, unknown>)[AUTH_EPOCH_ENV_KEY];
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function hasNonEmptyCallerEnv(
  envVars: unknown,
): envVars is Record<string, unknown> {
  if (!envVars || typeof envVars !== "object" || Array.isArray(envVars)) {
    return false;
  }
  return Object.keys(envVars).some(
    (key) => key !== BB_ANTIGRAVITY_AUTH_STATE_ENV,
  );
}

function setEnvValue(
  envVars: Record<string, unknown>,
  key: string,
  value: string | undefined,
): void {
  if (value === undefined) {
    delete envVars[key];
  } else {
    envVars[key] = value;
  }
}

function writeHostAuthStateEnv(
  record: Record<string, any>,
  hostAuthState: string | undefined,
  canCreateEnvVars: boolean,
): void {
  const options = record.params?.options;
  if (!options || typeof options !== "object" || Array.isArray(options)) return;
  const existing = options.envVars;
  if (
    existing &&
    typeof existing === "object" &&
    !Array.isArray(existing) &&
    Object.keys(existing).length > 0
  ) {
    setEnvValue(
      existing as Record<string, unknown>,
      BB_ANTIGRAVITY_AUTH_STATE_ENV,
      hostAuthState,
    );
    return;
  }
  if (!canCreateEnvVars || hostAuthState === undefined) return;
  options.envVars = { [BB_ANTIGRAVITY_AUTH_STATE_ENV]: hostAuthState };
}

function defaultResolveAppDataDir(request: unknown): string | undefined {
  const spec = (request as Record<string, any>)?.params?.options?.providerOptions
    ?.acpLaunchSpec;
  const args = Array.isArray(spec?.args)
    ? spec.args.filter((arg: unknown): arg is string => typeof arg === "string")
    : [];
  return resolveAgyAppDataDir(args);
}

function isProxyActiveForRequest(record: Record<string, any>): boolean {
  if (isAgyAcpProxyDisabledForRequest(record)) return false;
  const spec = record.params?.options?.providerOptions?.acpLaunchSpec;
  if (spec && typeof spec === "object") {
    return Array.isArray(spec.args) && spec.args[1] === AGY_ACP_PROXY_FLAG;
  }
  return true;
}

const AUTH_RELOAD_GUARD_UNAVAILABLE =
  "Cannot safely reload Antigravity auth without the ACP proxy restore guard. Re-enable the ACP proxy (unset BB_AGY_ACP_PROXY=0) and ensure the plugin artifact and state directory are available, then retry.";
const AUTH_RELOAD_DIRECT_WORKER_UNSUPPORTED =
  "Cannot safely reload Antigravity auth in place on a session launched without the ACP proxy wrapper. Stop the thread (`bb thread stop`) with the ACP proxy enabled so the next turn resumes through the restore guard.";

export interface SessionCoordinatorError {
  id: string | number;
  message: string;
}

export interface SessionInstructionsCoordinatorOptions {
  resolveAppDataDir?: (request: unknown) => string | undefined;
  readAuthStateStamp?: (appDataDir: string | undefined) => string | undefined;
}

interface LiveThreadState {
  manualEpoch: string | undefined;
  hostAuthState: string | undefined;
  callerHadEnvVars: boolean;
  proxied: boolean;
  appDataDir: string | undefined;
}

interface ReleasedThreadBaseline {
  hostAuthState: string;
  appDataDir: string | undefined;
}

function syncSteerAuthEnv(envVars: unknown, live: LiveThreadState): void {
  if (!envVars || typeof envVars !== "object" || Array.isArray(envVars)) return;
  const envRecord = envVars as Record<string, unknown>;
  if (hasNonEmptyCallerEnv(envRecord) || !live.callerHadEnvVars) {
    setEnvValue(envRecord, AUTH_EPOCH_ENV_KEY, live.manualEpoch);
    setEnvValue(envRecord, BB_ANTIGRAVITY_AUTH_STATE_ENV, live.hostAuthState);
  } else {
    delete envRecord[BB_ANTIGRAVITY_AUTH_STATE_ENV];
  }
}

export function createSessionInstructionsCoordinator(
  options?: SessionInstructionsCoordinatorOptions,
) {
  const resolveAppDataDir = options?.resolveAppDataDir ?? defaultResolveAppDataDir;
  const readStamp = options?.readAuthStateStamp ?? readAgyAuthStateStamp;
  let configuredSkillRoots: ConfiguredSkillRoot[] | undefined;
  const liveThreads = new Map<string, LiveThreadState>();
  const releasedThreads = new BoundedMap<string, ReleasedThreadBaseline>(
    MAX_TRACKED_AUTH_THREADS,
  );
  const pendingAuthByRequestId = new Map<
    string | number,
    { threadId: string; state: LiveThreadState }
  >();

  function clearPendingAuth(threadId: string): void {
    for (const [requestId, pending] of pendingAuthByRequestId) {
      if (pending.threadId === threadId) pendingAuthByRequestId.delete(requestId);
    }
  }

  function releaseThread(threadId: string): void {
    const live = liveThreads.get(threadId);
    if (live?.hostAuthState !== undefined) {
      releasedThreads.set(threadId, {
        hostAuthState: live.hostAuthState,
        appDataDir: live.appDataDir,
      });
    }
    liveThreads.delete(threadId);
    clearPendingAuth(threadId);
  }

  const stageForThread = (
    record: Record<string, any>,
    threadId: string,
    stateDir: string | undefined,
    requireRestore: boolean,
  ): boolean => {
    if (!isProxyActiveForRequest(record)) {
      clearPendingInstructions(stateDir, threadId);
      return !requireRestore;
    }
    const fresh = composeSessionInstructions(
      record.params?.options?.instructions,
      configuredSkillRoots,
    );
    if (fresh !== undefined || requireRestore) {
      const written = writePendingLaunch(stateDir, threadId, {
        ...(fresh !== undefined ? { instructions: fresh } : {}),
        ...(requireRestore ? { requireRestore: true } : {}),
      });
      return !requireRestore || written;
    }
    clearPendingInstructions(stateDir, threadId);
    return true;
  };

  return {
    handleInboundRequest(
      request: unknown,
      stateDir: string | undefined,
    ): SessionCoordinatorError | undefined {
      if (!request || typeof request !== "object" || Array.isArray(request)) {
        return undefined;
      }
      const record = request as Record<string, any>;
      const method = record.method;
      const params =
        record.params &&
        typeof record.params === "object" &&
        !Array.isArray(record.params)
          ? (record.params as Record<string, any>)
          : undefined;
      if (!params) return undefined;

      if (method === "skills/configure") {
        const roots = parseSkillRoots(params.roots);
        if (roots !== undefined) configuredSkillRoots = roots;
        return undefined;
      }

      const threadId = isSafeProxyStateId(params.threadId)
        ? params.threadId
        : undefined;
      if (method === "thread/stop" || method === "thread/discard") {
        if (threadId) {
          releaseThread(threadId);
          if (method === "thread/discard") releasedThreads.delete(threadId);
        }
        clearPendingInstructions(stateDir, params.threadId);
        return undefined;
      }
      if (!threadId) return undefined;

      const envVars = params.options?.envVars;
      const manualEpoch = readAuthEpochMarker(envVars);
      const reqId =
        typeof record.id === "string" || typeof record.id === "number"
          ? record.id
          : undefined;

      if (method === "thread/start") {
        clearPendingAuth(threadId);
        const callerHadEnvVars = hasNonEmptyCallerEnv(envVars);
        const appDataDir = resolveAppDataDir(record);
        const hostAuthState = readStamp(appDataDir);
        writeHostAuthStateEnv(record, hostAuthState, true);
        liveThreads.set(threadId, {
          manualEpoch,
          hostAuthState,
          callerHadEnvVars,
          proxied: isProxyActiveForRequest(record),
          appDataDir,
        });
        releasedThreads.delete(threadId);
        clearPendingInstructions(stateDir, threadId);
        return undefined;
      }

      if (method === "thread/resume" || method === "thread/fork") {
        const callerHadEnvVars = hasNonEmptyCallerEnv(envVars);
        const released = releasedThreads.get(threadId);
        const appDataDir = resolveAppDataDir(record) ?? released?.appDataDir;
        const hostAuthState = readStamp(appDataDir);
        const autoAuthChanged =
          method === "thread/resume" &&
          hostAuthState !== undefined &&
          released !== undefined &&
          hostAuthState !== released.hostAuthState;
        const requireRestore =
          method === "thread/resume" &&
          (manualEpoch !== undefined || autoAuthChanged);
        if (!stageForThread(record, threadId, stateDir, requireRestore)) {
          return reqId !== undefined
            ? { id: reqId, message: AUTH_RELOAD_GUARD_UNAVAILABLE }
            : undefined;
        }
        writeHostAuthStateEnv(record, hostAuthState, true);
        const nextState: LiveThreadState = {
          manualEpoch,
          hostAuthState,
          callerHadEnvVars,
          proxied: isProxyActiveForRequest(record),
          appDataDir,
        };
        if (reqId !== undefined) {
          pendingAuthByRequestId.set(reqId, { threadId, state: nextState });
        } else {
          liveThreads.set(threadId, nextState);
          releasedThreads.delete(threadId);
        }
        return undefined;
      }

      if (method === "turn/steer") {
        const live = liveThreads.get(threadId);
        if (live) syncSteerAuthEnv(envVars, live);
        return undefined;
      }

      if (method === "turn/start") {
        const live = liveThreads.get(threadId);
        const appDataDir =
          live?.appDataDir ??
          releasedThreads.get(threadId)?.appDataDir ??
          resolveAppDataDir(record);
        const observedHostAuthState = readStamp(appDataDir);
        const hasCallerEnv = hasNonEmptyCallerEnv(envVars);
        if (!live) {
          writeHostAuthStateEnv(record, observedHostAuthState, !hasCallerEnv);
          if (reqId !== undefined) {
            pendingAuthByRequestId.set(reqId, {
              threadId,
              state: {
                manualEpoch,
                hostAuthState: observedHostAuthState,
                callerHadEnvVars: hasCallerEnv,
                proxied: isProxyActiveForRequest(record),
                appDataDir,
              },
            });
          }
          return undefined;
        }
        const effectiveHostAuthState = observedHostAuthState ?? live.hostAuthState;
        const canApplyHostState = hasCallerEnv || !live.callerHadEnvVars;
        const manualChanged = hasCallerEnv && manualEpoch !== live.manualEpoch;
        const hostStateChanged =
          canApplyHostState && effectiveHostAuthState !== live.hostAuthState;
        if (manualChanged || hostStateChanged) {
          if (!live.proxied) {
            return reqId !== undefined
              ? { id: reqId, message: AUTH_RELOAD_DIRECT_WORKER_UNSUPPORTED }
              : undefined;
          }
          if (!stageForThread(record, threadId, stateDir, true)) {
            return reqId !== undefined
              ? { id: reqId, message: AUTH_RELOAD_GUARD_UNAVAILABLE }
              : undefined;
          }
          writeHostAuthStateEnv(
            record,
            effectiveHostAuthState,
            !live.callerHadEnvVars,
          );
          if (reqId !== undefined) {
            pendingAuthByRequestId.set(reqId, {
              threadId,
              state: {
                manualEpoch,
                hostAuthState: effectiveHostAuthState,
                callerHadEnvVars: live.callerHadEnvVars,
                proxied: live.proxied,
                appDataDir: live.appDataDir,
              },
            });
          }
          return undefined;
        }
        if (canApplyHostState) {
          writeHostAuthStateEnv(
            record,
            effectiveHostAuthState,
            !live.callerHadEnvVars,
          );
        }
      }
      return undefined;
    },

    onSessionEnded(threadId: string, stateDir?: string): void {
      releaseThread(threadId);
      clearPendingInstructions(stateDir, threadId);
    },

    rollbackPending(requestId: string | number, stateDir?: string): void {
      const pending = pendingAuthByRequestId.get(requestId);
      if (!pending) return;
      pendingAuthByRequestId.delete(requestId);
      clearPendingInstructions(stateDir, pending.threadId);
    },

    dispose(): void {
      configuredSkillRoots = undefined;
      liveThreads.clear();
      releasedThreads.clear();
      pendingAuthByRequestId.clear();
    },

    processStdoutMessage(message: unknown): void {
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        return;
      }
      const record = message as Record<string, any>;
      if (record.method !== undefined) return;
      const id = record.id;
      if (typeof id !== "string" && typeof id !== "number") return;
      const pending = pendingAuthByRequestId.get(id);
      if (!pending) return;
      pendingAuthByRequestId.delete(id);
      if (!record.error) {
        liveThreads.set(pending.threadId, pending.state);
        releasedThreads.delete(pending.threadId);
      }
    },
  };
}

/** `agy acp` first shipped in 1.5.0. */
export const MIN_AGY_ACP_VERSION = [1, 5, 0] as const;
const STDERR_HOLD_MS = 5_000;

type Json = Record<string, any>;

export interface InstructionStore {
  get(sessionId: string): string | undefined;
  set(sessionId: string, instructions: string): void;
}

export function createInstructionStore(
  dir: string | undefined,
  appDataDir = resolveAgyAppDataDir([]),
  log: (message: string) => void = () => {},
): InstructionStore {
  const memory = new Map<string, string>();
  const fileFor = (sessionId: string) =>
    dir && SESSION_ID_PATTERN.test(sessionId)
      ? join(dir, `${sessionId}.json`)
      : undefined;
  return {
    get(sessionId) {
      if (memory.has(sessionId)) return memory.get(sessionId);
      const file = fileFor(sessionId);
      if (!file) return undefined;
      try {
        if (!lstatSync(file).isFile()) return undefined;
        const parsed = JSON.parse(readFileSync(file, "utf8"));
        if (parsed?.version === 1 && typeof parsed.instructions === "string") {
          memory.set(sessionId, parsed.instructions);
          return parsed.instructions;
        }
      } catch {
        /* ignore unreadable */
      }
      return undefined;
    },
    set(sessionId, instructions) {
      memory.set(sessionId, instructions);
      const file = fileFor(sessionId);
      if (!file || !dir) return;
      try {
        atomicWriteFile(
          file,
          `${JSON.stringify({ version: 1, instructions, appDataDir })}\n`,
        );
      } catch (error) {
        log(
          `could not persist instructions for ${sessionId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    },
  };
}

export function pruneInstructionStore(
  dir: string,
  appDataDir: string,
  now = Date.now(),
  minAgeMs = 24 * 60 * 60 * 1000,
): string[] {
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return removed;
  }
  const conversationsDir = join(appDataDir, "conversations");
  for (const name of names) {
    const sessionId = name.endsWith(".json") ? name.slice(0, -5) : undefined;
    if (!sessionId || !SESSION_ID_PATTERN.test(sessionId)) continue;
    const file = join(dir, name);
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || now - stat.mtimeMs < minAgeMs) continue;
      if (existsSync(join(conversationsDir, `${sessionId}.db`))) continue;
      const record = JSON.parse(readFileSync(file, "utf8"));
      if (record?.version !== 1 || record.appDataDir !== appDataDir) continue;
      rmSync(file, { force: true });
      removed.push(sessionId);
    } catch {
      /* ignore */
    }
  }
  const pendingDir = join(dir, PENDING_DIR_NAME);
  try {
    if (!lstatSync(pendingDir).isDirectory()) return removed;
    for (const name of readdirSync(pendingDir)) {
      if (!name.endsWith(".json")) continue;
      const file = join(pendingDir, name);
      try {
        const stat = lstatSync(file);
        if (stat.isFile() && now - stat.mtimeMs >= PENDING_MAX_AGE_MS) {
          rmSync(file, { force: true });
        }
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return removed;
}

export function extractSystemInstructions(text: unknown): string | undefined {
  if (typeof text !== "string" || !text.startsWith(INSTRUCTIONS_OPEN)) {
    return undefined;
  }
  const trimmed = text.trimEnd();
  if (!trimmed.endsWith(INSTRUCTIONS_CLOSE)) return undefined;
  const inner = trimmed.slice(
    INSTRUCTIONS_OPEN.length,
    trimmed.length - INSTRUCTIONS_CLOSE.length,
  );
  const instructions = inner.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  return instructions.trim() ? instructions : undefined;
}

export function withSystemPrompt(meta: unknown, instructions: string): Json {
  const base: Json =
    meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Json) : {};
  const antigravity: Json =
    base.antigravity && typeof base.antigravity === "object"
      ? base.antigravity
      : {};
  if (antigravity.systemPrompt?.append !== undefined) return base;
  return {
    ...base,
    antigravity: {
      ...antigravity,
      systemPrompt: { ...antigravity.systemPrompt, append: instructions },
    },
  };
}

const isRequest = (m: Json) =>
  typeof m.method === "string" && m.id !== undefined && m.id !== null;
const isResponse = (m: Json) =>
  m.method === undefined &&
  m.id !== undefined &&
  ("result" in m || "error" in m);

interface SessionContext {
  cwd: unknown;
  mcpServers: unknown;
}

function rejectOptionIds(options: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(options)) return ids;
  for (const option of options) {
    if (
      (option?.kind === "reject_once" || option?.kind === "reject_always") &&
      typeof option.optionId === "string"
    ) {
      ids.add(option.optionId);
    }
  }
  return ids;
}

export interface AgyAcpProxyOptions {
  toAgent(line: string): void;
  toClient(line: string): void;
  store: InstructionStore;
  launchInstructions?: string;
  requireRestore?: boolean;
  fork?(sourceSessionId: string): string;
  log?(message: string): void;
}

export class AgyAcpProxy {
  private readonly sessions = new Map<string, SessionContext>();
  private readonly newSessionRequests = new Map<unknown, SessionContext>();
  private readonly initializeRequests = new Set<unknown>();
  private readonly restoreRequests = new Set<unknown>();
  private readonly cancelledSessions = new Set<string>();
  private nativeFork = false;
  private launchInstructions: string | undefined;
  private readonly requireRestore: boolean;
  private restoreFailedMessage: string | undefined;
  private readonly compactions = new Map<
    unknown,
    { sessionId: string; text: string; modelActed: boolean }
  >();
  private readonly promptRequests = new Map<unknown, string | undefined>();
  private readonly internalRequests = new Map<string, (response: Json) => void>();
  private readonly permissionRequests = new Map<
    unknown,
    { sessionId: string; rejectOptionIds: Set<string> }
  >();
  private readonly deniedSessions = new Set<string>();
  private readonly queue: string[] = [];
  private blocked = 0;
  private followUpBlocked = 0;
  private seq = 0;
  private readonly options: AgyAcpProxyOptions;

  constructor(options: AgyAcpProxyOptions) {
    this.options = options;
    this.launchInstructions = options.launchInstructions;
    this.requireRestore = options.requireRestore === true;
  }

  fromClient(line: string): void {
    if (this.blocked > 0) {
      this.queue.push(line);
      return;
    }
    const message = parse(line);
    if (
      this.followUpBlocked > 0 &&
      (!message || (!isResponse(message) && message.method !== "session/cancel"))
    ) {
      this.queue.push(line);
      return;
    }
    if (!message) return this.options.toAgent(line);
    if (isResponse(message)) this.notePermissionReply(message);
    if (message.method === "session/cancel") {
      const cancelSessionId = message.params?.sessionId;
      if (typeof cancelSessionId === "string") {
        this.cancelledSessions.add(cancelSessionId);
      }
      return this.options.toAgent(line);
    }
    if (isRequest(message)) {
      const params: Json =
        message.params && typeof message.params === "object"
          ? message.params
          : {};
      switch (message.method) {
        case "initialize":
          if (this.options.fork) this.initializeRequests.add(message.id);
          break;
        case "session/new":
          if (this.requireRestore) {
            const detail =
              this.restoreFailedMessage ?? "session restore did not succeed";
            this.options.toClient(
              JSON.stringify({
                jsonrpc: "2.0",
                id: message.id,
                error: {
                  code: -32000,
                  message: `Could not restore the existing Antigravity conversation after auth reload (${detail}). Refusing to start an empty session so your history is preserved. Retry or switch back to the original account.`,
                },
              }),
            );
            return;
          }
          this.newSessionRequests.set(message.id, {
            cwd: params.cwd,
            mcpServers: params.mcpServers,
          });
          break;
        case "session/fork":
          if (this.options.fork && !this.nativeFork) {
            return this.forkSession(message, params);
          }
          this.newSessionRequests.set(message.id, {
            cwd: params.cwd,
            mcpServers: params.mcpServers,
          });
          break;
        case "session/close":
          if (typeof params.sessionId === "string") {
            this.clearSession(params.sessionId);
          }
          break;
        case "session/load":
        case "session/resume":
          if (this.requireRestore) this.restoreRequests.add(message.id);
          return this.options.toAgent(
            this.reapplyInstructions(message, params) ?? line,
          );
        case "session/prompt": {
          const promptSessionId =
            typeof params.sessionId === "string" ? params.sessionId : undefined;
          if (promptSessionId) {
            this.cancelledSessions.delete(promptSessionId);
            this.deniedSessions.delete(promptSessionId);
          }
          this.promptRequests.set(message.id, promptSessionId);
          if (isCompactPrompt(params) && promptSessionId) {
            this.compactions.set(message.id, {
              sessionId: promptSessionId,
              text: "",
              modelActed: false,
            });
          }
          if (this.liftInstructions(message, params, line)) return;
          break;
        }
      }
    }
    this.options.toAgent(line);
  }

  private hasActiveCompaction(sessionId: string): boolean {
    for (const compaction of this.compactions.values()) {
      if (compaction.sessionId === sessionId) return true;
    }
    return false;
  }

  fromAgent(line: string): void {
    const message = parse(line);
    if (message?.method === "session/request_permission" && isRequest(message)) {
      const sessionId = message.params?.sessionId;
      const canAutoApprove =
        typeof sessionId === "string" &&
        !this.cancelledSessions.has(sessionId) &&
        !this.hasActiveCompaction(sessionId);
      const session = canAutoApprove ? this.sessions.get(sessionId) : undefined;
      const optionId = session
        ? bbBridgeAllowOptionId(message, session.mcpServers)
        : undefined;
      if (optionId) {
        return this.options.toAgent(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: { outcome: { outcome: "selected", optionId } },
          }),
        );
      }
      if (typeof sessionId === "string") {
        this.permissionRequests.set(message.id, {
          sessionId,
          rejectOptionIds: rejectOptionIds(message.params.options),
        });
      }
    }
    if (
      message?.method === "elicitation/create" &&
      isRequest(message) &&
      message.params?.mode === "form" &&
      message.params.message === "The agent has a question."
    ) {
      const { message: _preamble, ...params } = message.params;
      return this.options.toClient(JSON.stringify({ ...message, params }));
    }
    if (message?.method === "session/update") {
      if (this.compactions.size > 0) this.recordCompactionText(message);
      if (this.deniedSessions.size > 0) {
        this.clearDenialOnAgentMessage(message);
      }
    }
    if (message && isResponse(message)) {
      const callback =
        typeof message.id === "string"
          ? this.internalRequests.get(message.id)
          : undefined;
      if (callback) {
        this.internalRequests.delete(message.id);
        return callback(message);
      }
      const promptSessionId = this.promptRequests.get(message.id);
      const isPromptResponse = this.promptRequests.delete(message.id);
      const compaction = this.compactions.get(message.id);
      if (compaction) {
        this.compactions.delete(message.id);
        const reply = compaction.text.trim();
        if (compaction.modelActed && message.result?.stopReason === "end_turn") {
          const reason = reply
            ? `Antigravity did not compact the conversation: ${reply.slice(0, 500)}`
            : "Antigravity did not compact the conversation: the CLI passed /compact to the model instead of running it.";
          this.options.toClient(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: compaction.sessionId,
                update: {
                  sessionUpdate: "compaction_update",
                  compactionId: `${INTERNAL_ID_PREFIX}compact-${++this.seq}`,
                  status: "failed",
                  error: reason,
                },
              },
            }),
          );
        }
      }
      if (isPromptResponse && message.error && isExecutorBusyError(message.error)) {
        const { data, message: errorMessage } = message.error;
        const existingData =
          data && typeof data === "object" && !Array.isArray(data) ? data : {};
        const details =
          typeof data === "string"
            ? data
            : existingData.details ?? errorMessage;
        return this.options.toClient(
          JSON.stringify({
            ...message,
            error: {
              ...message.error,
              code: ACP_SESSION_BUSY_ERROR_CODE,
              data: {
                ...existingData,
                ...(typeof details === "string" ? { details } : {}),
                reason: "session_busy",
              },
            },
          }),
        );
      }
      if (
        isPromptResponse &&
        !compaction &&
        promptSessionId &&
        this.continueAfterDenial(message, promptSessionId)
      ) {
        return;
      }
      if (this.restoreRequests.delete(message.id) && message.error) {
        this.restoreFailedMessage =
          typeof message.error.message === "string" &&
          message.error.message.trim().length > 0
            ? message.error.message.trim()
            : JSON.stringify(message.error);
      }
      if (this.initializeRequests.delete(message.id) && message.result) {
        if (
          message.result?.agentCapabilities?.sessionCapabilities?.fork !==
          undefined
        ) {
          this.nativeFork = true;
          return this.options.toClient(line);
        }
        return this.options.toClient(JSON.stringify(advertiseFork(message)));
      }
      const context = this.newSessionRequests.get(message.id);
      if (context) {
        this.newSessionRequests.delete(message.id);
        const sessionId = message.result?.sessionId;
        if (typeof sessionId === "string") {
          this.sessions.set(sessionId, context);
        }
      }
    }
    this.options.toClient(line);
  }

  private clearSession(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.cancelledSessions.delete(sessionId);
    this.deniedSessions.delete(sessionId);
    for (const [id, request] of this.permissionRequests) {
      if (request.sessionId === sessionId) this.permissionRequests.delete(id);
    }
  }

  private notePermissionReply(message: Json): void {
    const request = this.permissionRequests.get(message.id);
    if (!request) return;
    this.permissionRequests.delete(message.id);
    const outcome = message.result?.outcome;
    if (
      outcome?.outcome === "selected" &&
      request.rejectOptionIds.has(outcome.optionId)
    ) {
      this.deniedSessions.add(request.sessionId);
    }
  }

  private clearDenialOnAgentMessage(message: Json): void {
    const sessionId = message.params?.sessionId;
    const update = message.params?.update;
    if (
      typeof sessionId === "string" &&
      update?.sessionUpdate === "agent_message_chunk" &&
      update.content?.type === "text" &&
      typeof update.content.text === "string" &&
      update.content.text.trim().length > 0
    ) {
      this.deniedSessions.delete(sessionId);
    }
  }

  private continueAfterDenial(response: Json, sessionId: string): boolean {
    if (!this.deniedSessions.delete(sessionId)) return false;
    if (
      response.result?.stopReason !== "end_turn" ||
      this.cancelledSessions.has(sessionId)
    ) {
      return false;
    }
    this.request(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "text", text: DENIED_PERMISSION_FOLLOW_UP }],
      },
      (followUp) => {
        this.deniedSessions.delete(sessionId);
        this.options.toClient(
          JSON.stringify(
            followUp.error ? response : { ...followUp, id: response.id },
          ),
        );
      },
      { block: "requests-only" },
    );
    return true;
  }

  private recordCompactionText(message: Json): void {
    const update = message.params?.update;
    const kind = update?.sessionUpdate;
    if (
      kind !== "agent_message_chunk" &&
      kind !== "agent_thought_chunk" &&
      kind !== "tool_call"
    ) {
      return;
    }
    for (const compaction of this.compactions.values()) {
      if (compaction.sessionId !== message.params.sessionId) continue;
      compaction.modelActed = true;
      if (kind === "agent_message_chunk" && update.content?.type === "text") {
        compaction.text += update.content.text ?? "";
      }
    }
  }

  private takeLaunchInstructions(): string | undefined {
    const fresh = this.launchInstructions;
    this.launchInstructions = undefined;
    return fresh;
  }

  private reapplyInstructions(message: Json, params: Json): string | undefined {
    const sessionId = params.sessionId;
    if (typeof sessionId !== "string") return undefined;
    this.sessions.set(sessionId, {
      cwd: params.cwd,
      mcpServers: params.mcpServers,
    });
    const fresh = this.takeLaunchInstructions();
    const instructions = fresh ?? this.options.store.get(sessionId);
    if (instructions === undefined) return undefined;
    if (fresh !== undefined) this.options.store.set(sessionId, fresh);
    return JSON.stringify({
      ...message,
      params: { ...params, _meta: withSystemPrompt(params._meta, instructions) },
    });
  }

  private liftInstructions(message: Json, params: Json, line: string): boolean {
    const sessionId = params.sessionId;
    const prompt = params.prompt;
    if (typeof sessionId !== "string" || !Array.isArray(prompt) || prompt.length < 2) {
      return false;
    }
    const first = prompt[0];
    if (first?.type !== "text") return false;
    const instructions = extractSystemInstructions(first.text);
    const session = this.sessions.get(sessionId);
    if (instructions === undefined || !session) return false;
    this.options.store.set(sessionId, instructions);
    const stripped = JSON.stringify({
      ...message,
      params: { ...params, prompt: prompt.slice(1) },
    });
    this.request(
      "session/resume",
      {
        sessionId,
        cwd: session.cwd,
        mcpServers: Array.isArray(session.mcpServers) ? session.mcpServers : [],
        _meta: withSystemPrompt(undefined, instructions),
      },
      (response) => {
        if (response.error) {
          this.options.log?.(
            `session/resume with system prompt failed; sending instructions in the prompt: ${JSON.stringify(
              response.error,
            )}`,
          );
          this.options.toAgent(line);
        } else {
          this.options.toAgent(stripped);
        }
      },
    );
    return true;
  }

  private forkSession(message: Json, params: Json): void {
    const reply = (body: Json) =>
      this.options.toClient(
        JSON.stringify({ jsonrpc: "2.0", id: message.id, ...body }),
      );
    const sourceId = params.sessionId;
    if (typeof sourceId !== "string") {
      return reply({
        error: { code: -32602, message: "session/fork needs a sessionId" },
      });
    }
    let forkedId: string;
    try {
      forkedId = this.options.fork!(sourceId);
    } catch (error) {
      return reply({
        error: {
          code: -32603,
          message: `Could not fork the Antigravity conversation: ${
            error instanceof Error ? error.message : String(error)
          }`,
        },
      });
    }
    const fresh = this.takeLaunchInstructions();
    const instructions = fresh ?? this.options.store.get(sourceId);
    if (instructions !== undefined) this.options.store.set(forkedId, instructions);
    const mcpServers = Array.isArray(params.mcpServers) ? params.mcpServers : [];
    this.sessions.set(forkedId, { cwd: params.cwd, mcpServers });
    const { sessionId: _source, _meta, ...rest } = params;
    this.request(
      "session/resume",
      {
        ...rest,
        sessionId: forkedId,
        mcpServers,
        ...(instructions !== undefined
          ? { _meta: withSystemPrompt(_meta, instructions) }
          : _meta !== undefined
            ? { _meta }
            : {}),
      },
      (response) => {
        if (response.error) {
          reply({
            error: {
              code: -32603,
              message: `Forked the Antigravity conversation but could not open it: ${
                response.error.message ?? JSON.stringify(response.error)
              }`,
            },
          });
        } else {
          reply({
            result: {
              ...(response.result && typeof response.result === "object"
                ? response.result
                : {}),
              sessionId: forkedId,
            },
          });
        }
      },
    );
  }

  private request(
    method: string,
    params: Json,
    onResponse: (response: Json) => void,
    options?: { block?: "all" | "requests-only" },
  ): void {
    const id = `${INTERNAL_ID_PREFIX}${++this.seq}`;
    const requestsOnly = options?.block === "requests-only";
    if (requestsOnly) this.followUpBlocked++;
    else this.blocked++;
    this.internalRequests.set(id, (response) => {
      try {
        onResponse(response);
      } finally {
        if (requestsOnly) {
          this.followUpBlocked = Math.max(0, this.followUpBlocked - 1);
        } else {
          this.blocked = Math.max(0, this.blocked - 1);
        }
        this.drain();
      }
    });
    try {
      this.options.toAgent(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      );
    } catch (error) {
      this.internalRequests.delete(id);
      if (requestsOnly) {
        this.followUpBlocked = Math.max(0, this.followUpBlocked - 1);
      } else {
        this.blocked = Math.max(0, this.blocked - 1);
      }
      throw error;
    }
  }

  private drain(): void {
    while (
      this.blocked === 0 &&
      this.followUpBlocked === 0 &&
      this.queue.length > 0
    ) {
      const next = this.queue.shift()!;
      try {
        this.fromClient(next);
      } catch (error) {
        this.options.log?.(
          `could not process queued client line: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        const parsed = parse(next);
        if (parsed && isRequest(parsed)) {
          try {
            this.options.toClient(
              JSON.stringify({
                jsonrpc: "2.0",
                id: parsed.id,
                error: {
                  code: -32000,
                  message: "Antigravity ACP proxy failed to process the request.",
                },
              }),
            );
          } catch {
            /* Best effort. */
          }
        }
      }
    }
  }
}

function isCompactPrompt(params: Json): boolean {
  const prompt = params.prompt;
  return (
    Array.isArray(prompt) &&
    prompt.length === 1 &&
    prompt[0]?.type === "text" &&
    String(prompt[0].text).trim() === "/compact"
  );
}

export function advertiseFork(response: Json): Json {
  const result = response.result ?? {};
  const capabilities = result.agentCapabilities ?? {};
  if (capabilities.sessionCapabilities?.fork !== undefined) return response;
  const session = { ...(capabilities.sessionCapabilities ?? {}), fork: {} };
  return {
    ...response,
    result: {
      ...result,
      agentCapabilities: { ...capabilities, sessionCapabilities: session },
    },
  };
}

function parse(line: string): Json | undefined {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseAgyVersion(
  text: string,
): [number, number, number] | undefined {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : undefined;
}

export function isAgyVersionTooOld(version: readonly number[]): boolean {
  for (let i = 0; i < MIN_AGY_ACP_VERSION.length; i++) {
    if (version[i] !== MIN_AGY_ACP_VERSION[i]) {
      return version[i] < MIN_AGY_ACP_VERSION[i];
    }
  }
  return false;
}

export function describeOutdatedAgy(
  command: string,
  readVersion: () => string,
): string | undefined {
  let version: [number, number, number] | undefined;
  try {
    version = parseAgyVersion(readVersion());
  } catch {
    return undefined;
  }
  if (!version || !isAgyVersionTooOld(version)) return undefined;
  return `Antigravity CLI ${version.join(".")} (${command}) is too old for bb: \`agy acp\` needs ${MIN_AGY_ACP_VERSION.join(".")} or later. Run \`agy update\` on this machine, then retry.`;
}

async function loadSqlite(): Promise<SqliteDatabaseClass | undefined> {
  try {
    const sqlite: any = await import("node:sqlite");
    return sqlite.DatabaseSync as SqliteDatabaseClass;
  } catch {
    return undefined;
  }
}

const MCP_SESSION_METHODS = new Set([
  "session/new",
  "session/load",
  "session/resume",
  "session/fork",
]);
const HOST_ARTIFACT_DIGEST_RE = /^[a-f0-9]{64}$/u;
const PROXY_HOST_TOUCH_MS = 24 * 60 * 60 * 1000;

export function touchProxyHostCopy(
  ownFile: string | undefined,
  nowMs = Date.now(),
): void {
  if (!ownFile || !HOST_ARTIFACT_DIGEST_RE.test(basename(dirname(ownFile)))) {
    return;
  }
  try {
    const st = lstatSync(ownFile);
    if (!st.isFile()) return;
    if (nowMs - st.mtimeMs > PROXY_HOST_TOUCH_MS) {
      const now = new Date(nowMs);
      utimesSync(ownFile, now, now);
    }
  } catch {
    // Retention refresh is best effort.
  }
}

export function repointBridgeMcpServers(
  line: string,
  ownFile: string | undefined,
  exists: (path: string) => boolean = existsSync,
): string {
  if (!ownFile || !line.includes('"mcpServers"')) return line;
  const digest = basename(dirname(ownFile));
  if (!HOST_ARTIFACT_DIGEST_RE.test(digest) || !exists(ownFile)) return line;
  const message = parse(line);
  const servers = message?.params?.mcpServers;
  if (
    !message ||
    !MCP_SESSION_METHODS.has(message.method) ||
    !Array.isArray(servers)
  ) {
    return line;
  }
  let changed = false;
  for (const server of servers) {
    if (
      !server ||
      typeof server !== "object" ||
      server.name !== BB_BRIDGE_MCP_SERVER ||
      !Array.isArray(server.args)
    ) {
      continue;
    }
    server.args = server.args.map((arg: unknown) => {
      if (
        typeof arg !== "string" ||
        arg === ownFile ||
        !isAbsolute(arg) ||
        basename(arg) !== basename(ownFile) ||
        basename(dirname(arg)) !== digest ||
        exists(arg)
      ) {
        return arg;
      }
      changed = true;
      return ownFile;
    });
  }
  return changed ? JSON.stringify(message) : line;
}

const GUARDED_CLIENT_METHODS = new Set<string>([
  ...MCP_SESSION_METHODS,
  "session/prompt",
  "session/close",
]);

export function createProxyLineHandlers(options: {
  proxy: { fromClient(line: string): void; fromAgent(line: string): void };
  requireRestore?: boolean;
  toAgentRaw: (line: string) => void;
  toClient: (line: string) => void;
  log?: (message: string) => void;
}): { onClientLine(line: string): void; onAgentLine(line: string): void } {
  const { proxy, requireRestore = false, toAgentRaw, toClient, log } = options;
  return {
    onClientLine(line: string): void {
      try {
        proxy.fromClient(line);
      } catch {
        const parsed = parse(line);
        const method = typeof parsed?.method === "string" ? parsed.method : "";
        const guarded = requireRestore || GUARDED_CLIENT_METHODS.has(method);
        if (guarded) {
          log?.("could not process guarded client line; failing closed");
          if (parsed && isRequest(parsed)) {
            toClient(
              JSON.stringify({
                jsonrpc: "2.0",
                id: parsed.id,
                error: {
                  code: -32000,
                  message: "Antigravity ACP proxy failed to process the request.",
                },
              }),
            );
          }
          return;
        }
        log?.("could not process client line; forwarding it unchanged");
        toAgentRaw(line);
      }
    },
    onAgentLine(line: string): void {
      try {
        proxy.fromAgent(line);
      } catch {
        const parsed = parse(line);
        if (
          typeof parsed?.id === "string" &&
          parsed.id.startsWith(INTERNAL_ID_PREFIX)
        ) {
          log?.("could not process internal agent response; dropping it");
          return;
        }
        log?.("could not process agent line; forwarding it unchanged");
        toClient(line);
      }
    },
  };
}

export async function runAgyAcpProxy(argv: string[]): Promise<void> {
  const [command, ...args] = argv;
  const log = (message: string) =>
    process.stderr.write(`agy-acp-proxy: ${message}\n`);
  if (!command) {
    log("missing agy command");
    process.exit(64);
  }
  const disabled = process.env[AGY_ACP_PROXY_SWITCH_ENV] === "0";
  if (!disabled) touchProxyHostCopy(process.argv[1]);
  const Database = disabled ? undefined : await loadSqlite();
  if (!Database && !disabled) {
    log("node:sqlite is unavailable in this Node.js; session/fork is not offered");
  }
  const appDataDir = resolveAgyAppDataDir(args);
  const stateDir = process.env[AGY_ACP_PROXY_STATE_DIR_ENV] || undefined;
  const threadId = process.env[AGY_ACP_PROXY_THREAD_ID_ENV] || undefined;
  const pendingLaunch = disabled
    ? {}
    : consumePendingLaunch(stateDir, threadId, log);
  if (stateDir && !disabled) {
    setImmediate(() => pruneInstructionStore(stateDir, appDataDir));
  }
  const childEnv = sanitizeSubprocessEnv();
  const child = spawn(command, args, {
    stdio: ["pipe", "pipe", "pipe"],
    env: childEnv,
    shell: false,
  });
  let answered = false;
  let held: Buffer[] | undefined = [];
  const releaseStderr = () => {
    if (!held) return;
    for (const chunk of held) process.stderr.write(chunk);
    held = undefined;
  };
  const holdTimer = setTimeout(releaseStderr, STDERR_HOLD_MS);
  holdTimer.unref();
  child.stderr.on("data", (chunk: Buffer) =>
    held ? held.push(chunk) : process.stderr.write(chunk),
  );
  const toAgentRaw = (line: string) => {
    child.stdin.write(`${line}\n`);
  };
  const toAgent = (line: string) => {
    const out = disabled
      ? line
      : repointBridgeMcpServers(line, process.argv[1]);
    toAgentRaw(out);
  };
  const toClient = (line: string) => {
    process.stdout.write(`${line}\n`);
  };
  const proxy = disabled
    ? { fromClient: toAgent, fromAgent: toClient }
    : new AgyAcpProxy({
        toAgent,
        toClient,
        store: createInstructionStore(stateDir, appDataDir, log),
        ...(pendingLaunch.instructions !== undefined
          ? { launchInstructions: pendingLaunch.instructions }
          : {}),
        ...(pendingLaunch.requireRestore ? { requireRestore: true } : {}),
        ...(Database
          ? {
              fork: (sourceId: string) =>
                forkAgyConversation(appDataDir, sourceId, Database, undefined, log),
            }
          : {}),
        log,
      });
  const handlers = createProxyLineHandlers({
    proxy,
    requireRestore: pendingLaunch.requireRestore === true,
    toAgentRaw,
    toClient,
    log,
  });
  createInterface({ input: process.stdin, crlfDelay: Infinity }).on(
    "line",
    (line) => handlers.onClientLine(line),
  );
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on(
    "line",
    (line) => {
      if (!answered) {
        answered = true;
        releaseStderr();
      }
      handlers.onAgentLine(line);
    },
  );
  process.stdin.on("end", () => child.stdin.end());
  child.stdin.on("error", () => {});
  child.on("error", (error) => {
    log(`could not start ${command}: ${error.message}`);
    process.exit(127);
  });
  child.on("close", (code, signal) => {
    if (!answered && code !== 0 && held) {
      const outdated = describeOutdatedAgy(command, () =>
        execFileSync(command, ["--version"], {
          encoding: "utf8",
          timeout: 10_000,
          env: childEnv,
        }),
      );
      if (outdated) process.stderr.write(`${outdated}\n`);
    }
    releaseStderr();
    process.exit(code ?? (signal ? 1 : 0));
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => child.kill(signal));
  }
}
