import { experimental_acpLaunchSpecSchema, experimental_acpProviderBridge } from "@get-bb/plugin-sdk/provider-bridge/acp";
import {
  experimental_defineHostEntry,
  experimental_filterResolvedNativeRoots,
  experimental_nativeRootsHostContract,
} from "@get-bb/plugin-sdk/host";
import { threadStartParamsSchema, threadResumeParamsSchema, turnStartParamsSchema } from "@get-bb/plugin-sdk/provider-bridge";
import { createAutoCompactionTracker } from "./auto-compaction.ts";
import { createBackgroundTaskTracker, defaultBackgroundTaskStatePath } from "./background-tasks.ts";
import {
  ANTIGRAVITY_ACP_DIALECT_ID,
  applyThreadCommandDescriptionMessage,
  onToolUpdate,
  registerAntigravityAcpDialect,
} from "./dialect.ts";
import { jsonlOutput, presentModeControlMessage } from "./mode-controls.ts";
import { mapPromptMode } from "./prompt-mode.ts";
import { createProfileBindings } from "./profile-bindings.ts";
import { createSubagentController } from "./subagents.ts";
import { BoundedSet, sanitizeSubprocessEnv } from "./runtime-primitives.ts";
import { readSwarmBoard } from "./swarm-board.ts";
import { hostContract } from "./swarm-contract.ts";
import { createTelemetryBridgeEnricher } from "./telemetry-bridge.ts";
import { telemetryHostContract } from "./telemetry-contract.ts";
import { readThreadArtifactPreview, readThreadLocalTelemetry } from "./telemetry-local.ts";
import { readAntigravityProviderUsage } from "./usage.ts";
import { createQuotaLimitTracker } from "./quota-limit.ts";
import {
  AGY_LOGIN_COMMAND,
  MINIMUM_SUPPORTED_AGY_VERSION,
  planAntigravityInstallationRun,
  readAntigravityHealth,
  readAntigravityInstallationStatus,
} from "./maintenance.ts";
import {
  ensureStableProxyHostFile,
  resolveAntigravityCommand,
  resolveAntigravityLaunchProfile,
  resolveAntigravityLaunchSpec,
  resolveAntigravityProfileArgs,
} from "./cli.ts";
import { AGY_ACP_PROXY_FLAG, createSessionInstructionsCoordinator, runAgyAcpProxy } from "./acp-proxy.ts";
import { resolveAgyAppDataDir } from "./agy-fork.ts";
import { readAgyAuthStateStamp } from "./auth-state.ts";
import { createTurnStabilityController } from "./turn-stability.ts";
import { resolveAntigravityPluginSkillRoots } from "./native-roots.ts";
import { statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const isAcpProxyProcess = process.argv[2] === AGY_ACP_PROXY_FLAG;
const MAX_TRACKED_SANDBOX_ESCAPES = 500;
const LOCAL_IMAGE_INPUT_METHODS = new Set(["thread/start", "turn/start", "turn/steer"]);

export function findEmptyLocalImageError(parsed: unknown): { id: string | number; message: string } | null {
  if (!parsed || typeof parsed !== "object") return null;
  const req = parsed as { id?: unknown; method?: unknown; params?: { input?: unknown } };
  if ((typeof req.id !== "string" && typeof req.id !== "number") || typeof req.method !== "string") return null;
  if (!LOCAL_IMAGE_INPUT_METHODS.has(req.method)) return null;
  const input = req.params?.input;
  if (!Array.isArray(input) || input.length === 0) return null;

  const emptyNames: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as { type?: unknown; path?: unknown };
    if (candidate.type !== "localImage" || typeof candidate.path !== "string" || candidate.path.length === 0) continue;
    let size: number;
    try {
      const info = statSync(candidate.path);
      if (!info.isFile()) continue;
      size = info.size;
    } catch {
      continue;
    }
    if (size === 0) {
      const name = basename(candidate.path) || "image";
      if (!seen.has(name)) {
        seen.add(name);
        emptyNames.push(name);
      }
    }
  }
  if (emptyNames.length === 0) return null;
  const message =
    emptyNames.length === 1
      ? `Attached image "${emptyNames[0]}" is empty (0 bytes) on disk, so Antigravity cannot read it. Re-attach the image or send a fresh copy.`
      : `Attached images ${emptyNames.map((name) => `"${name}"`).join(", ")} are empty (0 bytes) on disk, so Antigravity cannot read them. Re-attach them or send fresh copies.`;
  return { id: req.id, message };
}

let rawStdoutWrite: typeof process.stdout.write | null = null;
let trackerInstance: ReturnType<typeof createBackgroundTaskTracker> | null = null;
let autoCompactionInstance: ReturnType<typeof createAutoCompactionTracker> | null = null;
let turnStabilityInstance: ReturnType<typeof createTurnStabilityController> | null = null;
let telemetryBridgeInstance: ReturnType<typeof createTelemetryBridgeEnricher> | null = null;
let profileBindings: ReturnType<typeof createProfileBindings> | undefined;
let sessionInstructions: ReturnType<typeof createSessionInstructionsCoordinator> | undefined;
let quotaLimits: ReturnType<typeof createQuotaLimitTracker> | undefined;

function emitDeltas(threadId: string, deltas: readonly unknown[]): void {
  if (!deltas.length) return;
  const write = rawStdoutWrite ?? process.stdout.write.bind(process.stdout);
  write(`${JSON.stringify({ jsonrpc: "2.0", method: "thread/delta", params: { threadId, deltas } })}\n`);
}

function getProfileBindings() {
  return (profileBindings ??= createProfileBindings());
}

function getQuotaLimits() {
  return (quotaLimits ??= createQuotaLimitTracker());
}

function getSessionInstructions() {
  return (sessionInstructions ??= createSessionInstructionsCoordinator({
    resolveAppDataDir: (request) => resolveAntigravityLaunchProfile(request).appDataDir,
  }));
}

function getAutoCompactionTracker() {
  if (!autoCompactionInstance) {
    autoCompactionInstance = createAutoCompactionTracker();
  }
  return autoCompactionInstance;
}

function getBackgroundTaskTracker() {
  if (!trackerInstance) {
    trackerInstance = createBackgroundTaskTracker({
      persistPath: defaultBackgroundTaskStatePath(),
      onAsyncDeltas(threadId, deltas) {
        emitDeltas(threadId, deltas);
      },
    });
  }
  return trackerInstance;
}

function getTurnStability() {
  if (!turnStabilityInstance) {
    turnStabilityInstance = createTurnStabilityController({
      promoteRunCommand: false,
      hasActiveBackgroundTasks: (threadId) => getBackgroundTaskTracker().getActiveTasks(threadId).length > 0,
      onFlushBoundary(threadId, boundary) {
        emitDeltas(threadId, [boundary]);
      },
    });
  }
  return turnStabilityInstance;
}

function getTelemetryBridge() {
  if (!telemetryBridgeInstance) {
    telemetryBridgeInstance = createTelemetryBridgeEnricher();
  }
  return telemetryBridgeInstance;
}

const unscopedSandboxEscapeIds = new BoundedSet<string>(MAX_TRACKED_SANDBOX_ESCAPES);
const sandboxEscapeByThread = new Map<string, BoundedSet<string>>();
const threadCwds = new Map<string, string>();
const openAssistantStreams = new Set<string>();

function rememberUnscopedSandboxEscape(toolCallId: string): void {
  unscopedSandboxEscapeIds.add(toolCallId);
}

function rememberThreadSandboxEscape(threadId: string, itemId: string): void {
  let set = sandboxEscapeByThread.get(threadId);
  if (!set) {
    set = new BoundedSet<string>(MAX_TRACKED_SANDBOX_ESCAPES);
    sandboxEscapeByThread.set(threadId, set);
  }
  set.add(itemId);
}

export function recordSandboxEscapeToolCall(toolCallId: string, threadId?: string): void {
  if (!toolCallId) return;
  if (threadId) rememberThreadSandboxEscape(threadId, toolCallId);
  else rememberUnscopedSandboxEscape(toolCallId);
}

function recordSandboxEscapeDeltas(message: any): void {
  const params = message?.params;
  if (message?.method !== "thread/delta" || typeof params?.threadId !== "string" || !Array.isArray(params.deltas)) {
    return;
  }
  for (const delta of params.deltas) {
    const presentation = delta?.presentation;
    if (!presentation || typeof presentation !== "object") continue;
    const hasBadge = isSandboxEscapeBadge(presentation.badge);
    if (!hasBadge) continue;
    const itemId =
      typeof delta.key?.providerItemId === "string" && delta.key.providerItemId.length > 0
        ? delta.key.providerItemId
        : typeof delta.item?.id === "string" && delta.item.id.length > 0
          ? delta.item.id
          : null;
    if (itemId) {
      unscopedSandboxEscapeIds.delete(itemId);
      rememberThreadSandboxEscape(params.threadId, itemId);
    }
  }
}

if (!isAcpProxyProcess) {
  registerAntigravityAcpDialect();
  onToolUpdate((event) => {
    const rawInput =
      event?.rawInput && typeof event.rawInput === "object" ? (event.rawInput as Record<string, unknown>) : null;
    if (rawInput?.BypassSandbox === true && typeof event.toolCallId === "string" && event.toolCallId.length > 0) {
      rememberUnscopedSandboxEscape(event.toolCallId);
    }
    getTurnStability().noteToolUpdate({ ...event, rawInput: rawInput ?? undefined });
    getBackgroundTaskTracker().recordToolEvent({ ...event, rawInput: rawInput ?? undefined });
  });
}

function parseMaintenanceRequest(parsed: unknown): {
  id: string | number;
  method: "provider/usage" | "provider/health" | "provider/installation/status" | "provider/installation/run";
  action?: "install" | "update";
  checkUpdates?: boolean;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
} | null {
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const method = record.method;
  if (
    method !== "provider/usage" &&
    method !== "provider/health" &&
    method !== "provider/installation/status" &&
    method !== "provider/installation/run"
  ) {
    return null;
  }
  const id = record.id;
  if (typeof id !== "string" && typeof id !== "number") return null;
  const params = record.params && typeof record.params === "object" ? (record.params as Record<string, unknown>) : undefined;
  const providerOptions =
    params?.providerOptions && typeof params.providerOptions === "object"
      ? (params.providerOptions as Record<string, unknown>)
      : undefined;
  const spec = experimental_acpLaunchSpecSchema.safeParse(providerOptions?.acpLaunchSpec);
  const action = params?.action === "install" || params?.action === "update" ? params.action : undefined;
  const checkUpdates = typeof params?.checkUpdates === "boolean" ? params.checkUpdates : undefined;
  const envVars =
    params?.envVars && typeof params.envVars === "object" && !Array.isArray(params.envVars)
      ? (params.envVars as Record<string, string>)
      : undefined;
  return {
    id,
    method,
    action,
    checkUpdates,
    command: spec.success ? spec.data.command : "agy",
    cwd: spec.success ? spec.data.cwd : typeof params?.cwd === "string" ? params.cwd : undefined,
    env: { ...(spec.success ? spec.data.env : undefined), ...envVars },
  };
}

let stdoutFilterInstalled = false;
const hostFile = fileURLToPath(import.meta.url);
let proxyStateDir: string | undefined;
let proxyHostCacheDir: string | undefined;
const autoApproveThreads = new Map<string, boolean>();
const promptOnSandboxEscapeThreads = new Map<string, boolean>();
const commandDescriptionsThreads = new Map<string, boolean>();
const nativeAutoOffered = new Set<string>();
const nativeAutoWarned = new Set<string>();

function recordNativeModes(message: any): void {
  const params = message?.params;
  if (message?.method !== "thread/delta" || typeof params?.threadId !== "string" || !Array.isArray(params.deltas)) return;
  for (const delta of params.deltas) {
    const options = delta?.payload?.options;
    if (delta?.kind !== "extension.state" || delta.extensionKind !== "bb/session-options" || !Array.isArray(options)) {
      continue;
    }
    const mode = options.find((option: any) => option?.id === "mode" && option.type === "select");
    if (
      Array.isArray(mode?.values) &&
      mode.values.some(
        (value: unknown) => value !== null && typeof value === "object" && "id" in value && value.id === "auto",
      )
    ) {
      nativeAutoOffered.add(params.threadId);
    } else {
      nativeAutoOffered.delete(params.threadId);
    }
  }
}

function warnIfNativeAutoUnavailable(request: any): void {
  const threadId = request?.params?.threadId;
  if (
    (request?.method !== "turn/start" && request?.method !== "turn/steer") ||
    typeof threadId !== "string" ||
    request.params.options?.permissionMode !== "auto" ||
    nativeAutoOffered.has(threadId) ||
    nativeAutoWarned.has(threadId)
  ) {
    return;
  }
  nativeAutoWarned.add(threadId);
  emitDeltas(threadId, [
    {
      kind: "provider.warning",
      summary: "Antigravity Auto is unavailable",
      details:
        "Auto requires agy 1.5.4+, account rollout, and the OS terminal sandbox. Turns without /plan use Accept edits with user review. You can enable the CLI sandbox in plugin settings.",
    },
  ]);
}

export function rememberApprovalSetting(request: any) {
  const method = request?.method;
  const params = request?.params;
  if (!params || typeof params !== "object" || typeof params.threadId !== "string") return;

  if (method === "thread/start" || method === "thread/resume" || method === "thread/fork") {
    nativeAutoOffered.delete(params.threadId);
  }

  if (typeof params.cwd === "string" && params.cwd.trim().length > 0) {
    threadCwds.set(params.threadId, resolve(params.cwd));
  }

  const schema =
    method === "thread/start"
      ? threadStartParamsSchema
      : method === "thread/resume"
        ? threadResumeParamsSchema
        : method === "turn/start"
          ? turnStartParamsSchema
          : null;
  const parsed = schema?.safeParse(params);
  const options = parsed?.success
    ? parsed.data.options
    : (schema || method === "turn/steer" || method === "thread/fork") &&
        params.options &&
        typeof params.options === "object" &&
        !Array.isArray(params.options)
      ? params.options
      : null;

  if (options && typeof options === "object") {
    const providerOptions = options.providerOptions;
    if (typeof providerOptions?.commandDescriptionsEnabled === "boolean") {
      commandDescriptionsThreads.set(params.threadId, providerOptions.commandDescriptionsEnabled);
    }
    if (providerOptions && typeof providerOptions === "object") {
      promptOnSandboxEscapeThreads.set(params.threadId, providerOptions.promptOnSandboxEscape !== false);
    }
    if (options.permissionMode === "auto") {
      autoApproveThreads.delete(params.threadId);
    } else if (typeof options.permissionMode === "string" && typeof options.permissionEscalation === "string") {
      autoApproveThreads.set(
        params.threadId,
        providerOptions?.autoApprove === true &&
          options.permissionMode === "accept-edits" &&
          options.permissionEscalation === "ask",
      );
    }
  }
  if (method === "thread/stop" || method === "thread/discard" || options !== null) {
    subagentController.prepareRequest("", request).commit();
  }
}

export function applyAntigravityDefaults(line: string, parsed: unknown): { line: string; parsed: unknown } {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { line, parsed };
  const record = parsed as Record<string, any>;
  const params =
    record.params && typeof record.params === "object" && !Array.isArray(record.params)
      ? (record.params as Record<string, any>)
      : null;
  if (!params) return { line, parsed };
  const options =
    params.options && typeof params.options === "object" && !Array.isArray(params.options)
      ? (params.options as Record<string, any>)
      : null;
  const providerOptions =
    options?.providerOptions && typeof options.providerOptions === "object" && !Array.isArray(options.providerOptions)
      ? (options.providerOptions as Record<string, any>)
      : null;
  if (!providerOptions) return { line, parsed };

  const needsDialect =
    !providerOptions.acpDialect ||
    providerOptions.acpDialect === "acp" ||
    providerOptions.acpDialect === "antigravity";
  // agy 1.5.x can pick thread-storage over cwd when additionalDirectories includes roots.
  const hasAdditionalRoots = "additionalWorkspaceWriteRoots" in providerOptions;
  if (!needsDialect && !hasAdditionalRoots) {
    return { line, parsed };
  }

  const nextProviderOptions = { ...providerOptions };
  if (hasAdditionalRoots) {
    delete nextProviderOptions.additionalWorkspaceWriteRoots;
  }
  if (needsDialect) {
    nextProviderOptions.acpDialect = ANTIGRAVITY_ACP_DIALECT_ID;
  }

  const updated = {
    ...record,
    params: {
      ...params,
      options: {
        ...options,
        providerOptions: nextProviderOptions,
      },
    },
  };
  return { line: JSON.stringify(updated), parsed: updated };
}

function isPathOutsideWorkspace(writeScope: string, workspaceCwd: string): boolean {
  const rel = relative(resolve(workspaceCwd), resolve(workspaceCwd, writeScope));
  return rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel);
}

function isSandboxEscapeBadge(badge: { label?: unknown } | undefined): boolean {
  return typeof badge?.label === "string" && /outside\s+(?:of\s+)?sandbox/i.test(badge.label);
}

function isSandboxEscapeApproval(payload: any, threadId?: string): boolean {
  const itemId = typeof payload?.subject?.itemId === "string" ? payload.subject.itemId : null;
  if (itemId) {
    if (unscopedSandboxEscapeIds.has(itemId)) return true;
    if (threadId && sandboxEscapeByThread.get(threadId)?.has(itemId)) return true;
  }
  const reason = typeof payload?.reason === "string" ? payload.reason : "";
  if (/\b(?:outside\s+(?:of\s+)?sandbox|bypass\s*sandbox|sandbox\s+escape)\b/i.test(reason)) return true;
  if (isSandboxEscapeBadge(payload?.subject?.presentation?.badge)) return true;
  if (payload?.subject?.rawInput?.BypassSandbox === true) return true;
  if (
    payload?.subject?.kind === "file_change" &&
    typeof payload.subject.writeScope === "string" &&
    threadId &&
    threadCwds.has(threadId) &&
    isPathOutsideWorkspace(payload.subject.writeScope, threadCwds.get(threadId)!)
  ) {
    return true;
  }
  return false;
}

function replyToAcpBridge(line: string): void {
  queueMicrotask(() => experimental_acpProviderBridge.handleLine(line));
}

const subagentController = createSubagentController({ replyToBridge: replyToAcpBridge });

export function interceptApproval(
  line: string,
  { subagents = subagentController, reply = replyToAcpBridge } = {},
): boolean {
  let message: any;
  try {
    message = JSON.parse(line);
  } catch {
    return false;
  }
  return interceptApprovalMessage(message, subagents, reply);
}

function interceptApprovalMessage(
  message: any,
  subagents = subagentController,
  reply = replyToAcpBridge,
): boolean {
  if (message?.method !== "interaction/request") return false;
  if (subagents.interceptSubagentApprovalMessage(message)) return true;
  if (subagents.isSubagentApprovalForDisabledThread(message)) return false;
  const threadId = message?.params?.threadId;
  if (
    message?.jsonrpc !== "2.0" ||
    message.method !== "interaction/request" ||
    (typeof message.id !== "string" && typeof message.id !== "number") ||
    !autoApproveThreads.get(threadId)
  ) {
    return false;
  }
  const payload = message.params?.payload;
  if (promptOnSandboxEscapeThreads.get(threadId) !== false && isSandboxEscapeApproval(payload, threadId)) return false;
  if (
    payload?.kind !== "approval" ||
    typeof payload.subject?.itemId !== "string" ||
    !["command", "file_change", "tool_use"].includes(payload.subject.kind) ||
    !(payload.reason === null || typeof payload.reason === "string") ||
    !Array.isArray(payload.availableDecisions) ||
    !payload.availableDecisions.every((value: unknown) =>
      ["allow_once", "allow_for_session", "deny"].includes(value as string),
    )
  ) {
    return false;
  }
  const subject = payload.subject;
  if (
    subject.kind === "command" &&
    (typeof subject.command !== "string" ||
      !Array.isArray(subject.actions) ||
      !(subject.cwd === null || typeof subject.cwd === "string") ||
      subject.sessionGrant !== null)
  ) {
    return false;
  }
  if (
    subject.kind === "file_change" &&
    (!(subject.writeScope === null || typeof subject.writeScope === "string") || subject.sessionGrant !== null)
  ) {
    return false;
  }
  if (
    subject.kind === "tool_use" &&
    (typeof subject.tool !== "string" ||
      typeof subject.presentation?.icon?.glyph !== "string" ||
      typeof subject.presentation?.label?.pending !== "string" ||
      typeof subject.presentation?.label?.completed !== "string")
  ) {
    return false;
  }
  const decisions = payload.availableDecisions;
  const decision = decisions.includes("allow_once")
    ? "allow_once"
    : decisions.includes("allow_for_session")
      ? "allow_for_session"
      : null;
  if (!decision) return false;
  reply(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { decision, grantedPermissions: null } }));
  return true;
}

const assistantTextClose = {
  kind: "item.textClose",
  key: { channel: "assistant" },
  channel: "agentMessage",
} as const;

const STREAM_RESET_KINDS = new Set(["turn.boundary", "session.reset", "session.ended"]);
const STREAM_INTERRUPTING_KINDS = new Set(["input.accepted", "input.provider", "turn.open"]);

export function closeOpenAssistantStream<Delta extends { kind?: string; channel?: string }>(
  threadId: string,
  deltas: readonly Delta[],
  openStreams: Set<string>,
): readonly (Delta | typeof assistantTextClose)[] {
  let ordered: (Delta | typeof assistantTextClose)[] | undefined;
  for (const [index, delta] of deltas.entries()) {
    const kind = delta?.kind;
    if (typeof kind === "string" && STREAM_RESET_KINDS.has(kind)) {
      openStreams.delete(threadId);
    } else if (delta?.channel === "agentMessage") {
      if (kind === "item.textDelta") openStreams.add(threadId);
      if (kind === "item.textClose") openStreams.delete(threadId);
    } else if (
      ((typeof kind === "string" && STREAM_INTERRUPTING_KINDS.has(kind)) ||
        (kind === "item.textDelta" && typeof delta.channel === "string" && delta.channel !== "agentMessage")) &&
      openStreams.delete(threadId)
    ) {
      ordered ??= deltas.slice(0, index);
      ordered.push(assistantTextClose);
    }
    ordered?.push(delta);
  }
  return ordered ?? deltas;
}

let openingIdentityThread: string | undefined;

function processBridgeOutputLine(line: string): string[] {
  let message: any;
  try {
    message = JSON.parse(line);
  } catch {
    return [line];
  }

  const justOpened = openingIdentityThread;
  openingIdentityThread =
    message?.method === "thread/identity" && typeof message.params?.threadId === "string"
      ? message.params.threadId
      : undefined;
  if (interceptApprovalMessage(message)) return [];
  getSessionInstructions().processStdoutMessage(message);
  recordNativeModes(message);
  const modesChanged = presentModeControlMessage(message);
  const profileChanged = getProfileBindings().processStdoutMessage(message);
  const descriptionsChanged = applyThreadCommandDescriptionMessage(message, commandDescriptionsThreads);
  recordSandboxEscapeDeltas(message);
  let tasksChanged = false;
  let streamChanged = false;
  const params = message?.params;
  if (message?.method === "thread/delta" && typeof params?.threadId === "string" && Array.isArray(params.deltas)) {
    tasksChanged = getBackgroundTaskTracker().processStdoutMessage(message);
    const ordered = closeOpenAssistantStream(params.threadId, params.deltas, openAssistantStreams);
    const quotaChecked = getQuotaLimits().processDeltas(params.threadId, ordered);
    streamChanged = quotaChecked !== params.deltas;
    if (streamChanged) params.deltas = quotaChecked;
  }
  const compactionChanged = getAutoCompactionTracker().processStdoutMessage(message);
  const telemetryEnriched = getTelemetryBridge().processStdoutMessage(message);
  const stabilityOutcome = turnStabilityInstance ? turnStabilityInstance.processStdoutMessage(message) : "unchanged";
  if (stabilityOutcome === "drop") return [];
  if (message?.method === "thread/delta" && typeof params?.threadId === "string" && Array.isArray(params.deltas)) {
    if (
      params.deltas.some(
        (delta: { kind?: unknown }) =>
          delta?.kind === "session.ended" || (delta?.kind === "session.reset" && justOpened !== params.threadId),
      )
    ) {
      notifyThreadLifecycle("onSessionEnded", params.threadId);
    }
  }
  return [
    profileChanged ||
    modesChanged ||
    descriptionsChanged ||
    compactionChanged ||
    telemetryEnriched ||
    tasksChanged ||
    streamChanged ||
    stabilityOutcome === "modified"
      ? JSON.stringify(message)
      : line,
  ];
}

function ensureStdoutFilter() {
  if (stdoutFilterInstalled) return;
  stdoutFilterInstalled = true;
  registerAntigravityAcpDialect();
  const write = process.stdout.write.bind(process.stdout);
  rawStdoutWrite = write;
  const output = jsonlOutput(processBridgeOutputLine);
  output.on("data", (chunk) => write(chunk));
  process.stdout.write = ((chunk: any, encodingOrCallback?: any, callback?: any) =>
    output.write(chunk, encodingOrCallback, callback)) as typeof process.stdout.write;
}

interface ThreadLifecycle {
  onThreadStop?(threadId: string): void;
  onThreadDiscard?(threadId: string): void;
  onSessionEnded?(threadId: string): void;
  dispose(): void;
}

const hostThreadCollections = [
  autoApproveThreads,
  promptOnSandboxEscapeThreads,
  commandDescriptionsThreads,
  sandboxEscapeByThread,
  threadCwds,
  openAssistantStreams,
  nativeAutoOffered,
  nativeAutoWarned,
];

function clearHostThread(threadId: string): void {
  for (const collection of hostThreadCollections) collection.delete(threadId);
}

const hostThreadState: ThreadLifecycle = {
  onThreadStop: clearHostThread,
  onThreadDiscard: clearHostThread,
  onSessionEnded: clearHostThread,
  dispose() {
    for (const collection of hostThreadCollections) collection.clear();
    unscopedSandboxEscapeIds.clear();
    openingIdentityThread = undefined;
  },
};

function threadLifecycles(): readonly (ThreadLifecycle | null | undefined)[] {
  return [
    hostThreadState,
    subagentController,
    profileBindings,
    sessionInstructions && {
      onSessionEnded: (threadId) => sessionInstructions?.onSessionEnded(threadId, proxyStateDir),
      dispose: sessionInstructions.dispose,
    },
    autoCompactionInstance,
    telemetryBridgeInstance,
    trackerInstance,
    turnStabilityInstance && {
      onSessionEnded: (threadId) => {
        const { flushDeltas } = turnStabilityInstance!.handleInboundRequest({
          method: "thread/discard",
          params: { threadId, intent: "release" },
        });
        for (const batch of flushDeltas) emitDeltas(batch.threadId, batch.deltas);
      },
      dispose: turnStabilityInstance.dispose,
    },
    quotaLimits && {
      ...quotaLimits,
      onThreadDiscard: quotaLimits.forgetThread,
      onSessionEnded: quotaLimits.onThreadStop,
    },
  ];
}

function notifyThreadLifecycle(event: Exclude<keyof ThreadLifecycle, "dispose">, threadId: string): void {
  for (const tracker of threadLifecycles()) tracker?.[event]?.(threadId);
}

function disposeTracker(): void {
  for (const tracker of threadLifecycles()) tracker?.dispose();
  trackerInstance = null;
  autoCompactionInstance = null;
  telemetryBridgeInstance = null;
  turnStabilityInstance = null;
  profileBindings = undefined;
  sessionInstructions = undefined;
  quotaLimits = undefined;
  proxyStateDir = undefined;
  proxyHostCacheDir = undefined;
}

function writeRequestError({ id, message }: { id: string | number; message: string }): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } })}\n`);
}

function handleMaintenanceRequest(maintenanceRequest: NonNullable<ReturnType<typeof parseMaintenanceRequest>>): void {
  const write = (line: string) => process.stdout.write(line);
  const probeOptions = {
    command: maintenanceRequest.command,
    cwd: maintenanceRequest.cwd,
    env: sanitizeSubprocessEnv({ ...process.env, ...maintenanceRequest.env }),
    resolveCommand: (command: string, options?: { cwd?: string; env?: NodeJS.ProcessEnv }) =>
      resolveAntigravityCommand(command, command === "agy" ? { env: process.env } : options),
  };
  if (maintenanceRequest.method === "provider/usage") {
    void readAntigravityProviderUsage(probeOptions)
      .then((result) => {
        write(`${JSON.stringify({ jsonrpc: "2.0", id: maintenanceRequest.id, result })}\n`);
      })
      .catch((error) => {
        const result = {
          supported: true,
          usage: {
            status: "error",
            message: error instanceof Error ? error.message : "Antigravity CLI usage could not be collected.",
            planLabel: null,
            accountEmail: null,
          },
        };
        write(`${JSON.stringify({ jsonrpc: "2.0", id: maintenanceRequest.id, result })}\n`);
      });
    return;
  }
  if (maintenanceRequest.method === "provider/health") {
    void readAntigravityHealth(probeOptions)
      .then((result) => {
        write(`${JSON.stringify({ jsonrpc: "2.0", id: maintenanceRequest.id, result })}\n`);
      })
      .catch((error) => {
        write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: maintenanceRequest.id,
            result: {
              supported: true,
              health: {
                status: "unknown",
                statusMessage: error instanceof Error ? error.message : "Antigravity CLI health check failed.",
                accountEmail: null,
                planLabel: null,
                installedVersion: null,
                minimumSupportedVersion: MINIMUM_SUPPORTED_AGY_VERSION,
                canInstall: false,
                canUpdate: false,
                loginCommand: AGY_LOGIN_COMMAND,
                localLoginCommand: AGY_LOGIN_COMMAND,
              },
            },
          })}\n`,
        );
      });
    return;
  }
  if (maintenanceRequest.method === "provider/installation/status") {
    void readAntigravityInstallationStatus({
      ...probeOptions,
      checkUpdates: maintenanceRequest.checkUpdates ?? true,
    })
      .then((result) => {
        write(`${JSON.stringify({ jsonrpc: "2.0", id: maintenanceRequest.id, result })}\n`);
      })
      .catch((error) => {
        write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: maintenanceRequest.id,
            error: {
              code: -32000,
              message: error instanceof Error ? error.message : "Failed to inspect Antigravity CLI installation.",
            },
          })}\n`,
        );
      });
    return;
  }
  if (maintenanceRequest.method === "provider/installation/run") {
    const action = maintenanceRequest.action ?? "update";
    void planAntigravityInstallationRun(action, probeOptions)
      .then((result) => {
        write(`${JSON.stringify({ jsonrpc: "2.0", id: maintenanceRequest.id, result })}\n`);
      })
      .catch((error) => {
        write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: maintenanceRequest.id,
            result: {
              available: false,
              message: error instanceof Error ? error.message : "Failed to plan Antigravity CLI maintenance.",
            },
          })}\n`,
        );
      });
  }
}

function snapshotThreadPolicy(threadId: string) {
  return {
    threadId,
    hadAutoApprove: autoApproveThreads.has(threadId),
    autoApprove: autoApproveThreads.get(threadId),
    hadPromptOnSandboxEscape: promptOnSandboxEscapeThreads.has(threadId),
    promptOnSandboxEscape: promptOnSandboxEscapeThreads.get(threadId),
    hadCommandDescriptions: commandDescriptionsThreads.has(threadId),
    commandDescriptions: commandDescriptionsThreads.get(threadId),
    hadCwd: threadCwds.has(threadId),
    cwd: threadCwds.get(threadId),
    hadNativeAutoOffered: nativeAutoOffered.has(threadId),
    hadNativeAutoWarned: nativeAutoWarned.has(threadId),
    subagent: subagentController.snapshotThread(threadId),
  };
}

function restoreThreadPolicy(snapshot: ReturnType<typeof snapshotThreadPolicy>): void {
  const { threadId } = snapshot;
  if (snapshot.hadAutoApprove && snapshot.autoApprove !== undefined) {
    autoApproveThreads.set(threadId, snapshot.autoApprove);
  } else {
    autoApproveThreads.delete(threadId);
  }
  if (snapshot.hadPromptOnSandboxEscape && snapshot.promptOnSandboxEscape !== undefined) {
    promptOnSandboxEscapeThreads.set(threadId, snapshot.promptOnSandboxEscape);
  } else {
    promptOnSandboxEscapeThreads.delete(threadId);
  }
  if (snapshot.hadCommandDescriptions && snapshot.commandDescriptions !== undefined) {
    commandDescriptionsThreads.set(threadId, snapshot.commandDescriptions);
  } else {
    commandDescriptionsThreads.delete(threadId);
  }
  if (snapshot.hadCwd && snapshot.cwd !== undefined) threadCwds.set(threadId, snapshot.cwd);
  else threadCwds.delete(threadId);
  if (snapshot.hadNativeAutoOffered) nativeAutoOffered.add(threadId);
  else nativeAutoOffered.delete(threadId);
  if (snapshot.hadNativeAutoWarned) nativeAutoWarned.add(threadId);
  else nativeAutoWarned.delete(threadId);
  subagentController.restoreThread(snapshot.subagent);
}

export const experimental_providerBridge = {
  ...experimental_acpProviderBridge,
  start(context?: { dataDir?: string }) {
    const rawDataDir = typeof context?.dataDir === "string" ? context.dataDir.trim() : "";
    if (rawDataDir.length > 0) {
      const resolvedDataDir = resolve(rawDataDir);
      proxyStateDir = join(resolvedDataDir, "acp-proxy", "instructions");
      proxyHostCacheDir = join(resolvedDataDir, "acp-proxy", "host");
      ensureStableProxyHostFile(hostFile, proxyHostCacheDir);
    }
    ensureStdoutFilter();
  },
  onClose() {
    disposeTracker();
    experimental_acpProviderBridge.onClose?.();
  },
  onSigterm() {
    disposeTracker();
    experimental_acpProviderBridge.onSigterm?.();
  },
  onSigint() {
    disposeTracker();
    experimental_acpProviderBridge.onSigint?.();
  },
  handleLine(line: string) {
    ensureStdoutFilter();
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      parsed = null;
    }
    const emptyImageError = findEmptyLocalImageError(parsed);
    if (emptyImageError) return writeRequestError(emptyImageError);
    const profile = getProfileBindings();
    const profileError = profile.handleRequest(parsed);
    if (profileError) return writeRequestError(profileError);

    const request = parsed as { id?: unknown; method?: unknown; params?: { threadId?: unknown } } | null;
    const id = request?.id;
    const hasRequestId = typeof id === "string" || typeof id === "number";
    const threadId = typeof request?.params?.threadId === "string" ? request.params.threadId : undefined;
    let policySnapshot: ReturnType<typeof snapshotThreadPolicy> | null = null;
    try {
      const defaults = applyAntigravityDefaults(line, parsed);
      const preparedSubagent = subagentController.prepareRequest(defaults.line, defaults.parsed);
      const enriched = preparedSubagent.parsed;
      const maintenanceRequest = parseMaintenanceRequest(enriched);
      if (maintenanceRequest) return handleMaintenanceRequest(maintenanceRequest);

      const coordinator = getSessionInstructions();
      resolveAntigravityLaunchSpec(enriched, { hostFile, stateDir: proxyStateDir, hostCacheDir: proxyHostCacheDir });
      const sessionError = coordinator.handleInboundRequest(enriched, proxyStateDir);
      if (sessionError) {
        profile.rollbackPending(sessionError.id);
        coordinator.rollbackPending(sessionError.id, proxyStateDir);
        return writeRequestError(sessionError);
      }
      policySnapshot = threadId !== undefined ? snapshotThreadPolicy(threadId) : null;
      preparedSubagent.commit();
      rememberApprovalSetting(enriched);
      const { flushDeltas } = getTurnStability().handleInboundRequest(enriched);
      for (const batch of flushDeltas) {
        emitDeltas(batch.threadId, batch.deltas);
      }
      const outboundLine = mapPromptMode(
        enriched === null ? line : JSON.stringify(enriched),
        enriched,
        threadId !== undefined && nativeAutoOffered.has(threadId),
      );
      getAutoCompactionTracker().handleInboundRequest(enriched);
      getTelemetryBridge().handleInboundRequest(enriched);
      const closeDeltas = getBackgroundTaskTracker().handleInboundRequest(enriched);
      if (closeDeltas.length > 0 && threadId !== undefined) {
        emitDeltas(threadId, closeDeltas);
      }
      warnIfNativeAutoUnavailable(enriched);
      experimental_acpProviderBridge.handleLine(outboundLine);
      if (threadId !== undefined) {
        if (request?.method === "thread/stop") notifyThreadLifecycle("onThreadStop", threadId);
        if (request?.method === "thread/discard") notifyThreadLifecycle("onThreadDiscard", threadId);
      }
    } catch (error) {
      if (policySnapshot) restoreThreadPolicy(policySnapshot);
      if (!hasRequestId) throw error;
      profile.rollbackPending(id);
      sessionInstructions?.rollbackPending(id, proxyStateDir);
      writeRequestError({
        id,
        message: error instanceof Error ? error.message : "Antigravity bridge request failed.",
      });
    }
  },
};

export default experimental_defineHostEntry({
  contract: {
    ...hostContract,
    ...telemetryHostContract,
    ...experimental_nativeRootsHostContract,
  },
  handlers: {
    readSwarmBoard: ({ providerThreadId }) =>
      readSwarmBoard(providerThreadId, {
        appDataDir: getProfileBindings().getAppDataDir(providerThreadId.trim()),
      }),
    readThreadLocalTelemetry: ({ providerThreadId }) =>
      readThreadLocalTelemetry(providerThreadId, {
        appDataDir: getProfileBindings().getAppDataDir(providerThreadId.trim()),
      }),
    readThreadArtifactPreview: ({ providerThreadId, relativePath, mode }) =>
      readThreadArtifactPreview(providerThreadId, relativePath, mode, {
        appDataDir: getProfileBindings().getAppDataDir(providerThreadId.trim()),
      }),
    readAuthStateStamp: () => ({
      stamp: readAgyAuthStateStamp(resolveAgyAppDataDir(resolveAntigravityProfileArgs(process.env))) ?? null,
    }),
    resolveNativeRoots: ({ cwd }) => {
      const raw = resolveAntigravityPluginSkillRoots({ cwd });
      return experimental_filterResolvedNativeRoots(raw, {
        warn: (message) => process.stderr.write(`[antigravity-pro] ${message}\n`),
      }).answer;
    },
  },
});

// bb imports this module as the provider bridge and host RPC entry; agy sessions start it again as the ACP proxy.
if (isAcpProxyProcess) void runAgyAcpProxy(process.argv.slice(3));
