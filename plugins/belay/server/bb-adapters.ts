import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { BelayServiceError } from "../belay-core/core/index.ts";
import type { BelayProducerConfig, HostJobProgress } from "../belay-core/domain/index.ts";
import type {
  BelayLifecycleNotification,
  HostPort,
  HostRouter,
  LoggerPort,
  NotificationPort,
  NotifyParentResult,
  TimerPort,
  VerifierPort,
  VerifierSpawnRequest,
} from "../belay-core/ports/index.ts";
import type { BbMetaStore } from "./bb-sqlite-adapter.ts";
import {
  belayHostContract,
  belayHostSignals,
  type InspectWorkspaceOutput,
  type RunRegisteredProducerOutput,
  type VerifySignedReceiptOutput,
} from "../lib/host-contract.ts";
import {
  createActorEnvironmentCache,
  normalizeWorkspacePath,
  releaseRoundSnapshotEnvironments,
} from "./review-env-cleanup.ts";

export {
  createBbAuthorityPort,
  createBbClockPort,
  createBbHashPort,
  createBbLoggerPort,
  createBbSpillPort,
  createSpawnNonceRegistry,
  type SpawnNonceBinding,
  type SpawnNonceRegistry,
} from "./bb-runtime-ports.ts";

/**
 * Thin BB SDK host RPC and blind-review thread adapters.
 * Zero direct filesystem reads of target repositories — every repo/git/gate
 * operation routes explicitly through `bb.hosts.experimental_client(...)`.
 */
export interface BelayDetectedGate {
  readonly tier: "fast" | "milestone" | "holdout";
  readonly commands: readonly string[];
  readonly source: string;
}

export interface BelayHostExtras {
  inspectWorkspace(input: {
    readonly repoPath: string;
    readonly diffBaseRef?: string;
    readonly baseBranch?: string;
  }): Promise<InspectWorkspaceOutput>;
  detectProjectGates(input: {
    readonly repoPath: string;
  }): Promise<{ readonly gates: readonly BelayDetectedGate[] }>;
  runRegisteredProducer(input: {
    readonly repoPath: string;
    readonly sessionBaseSha?: string | null;
    readonly producerId: string;
    readonly artifactPath?: string;
    readonly policyProducers?: Readonly<Record<string, BelayProducerConfig>>;
  }): Promise<RunRegisteredProducerOutput>;
  verifySignedReceipt(input: {
    readonly repoPath: string;
    readonly receiptPath: string;
    readonly artifactPath?: string;
  }): Promise<VerifySignedReceiptOutput>;
  readonly pruneReviewSnapshotsWithSignal?: (
    input: Parameters<HostPort["pruneReviewSnapshots"]>[0],
    options?: { readonly signal?: AbortSignal },
  ) => ReturnType<HostPort["pruneReviewSnapshots"]>;
}

export type BelayBbHostPort = HostPort & BelayHostExtras;

export interface BelayBbHostRouter extends HostRouter {
  forHost(hostId: string): BelayBbHostPort;
  onSignal(
    signal: "jobProgress",
    handler: (event: {
      readonly hostId: string;
      readonly payload: HostJobProgress;
    }) => void | Promise<void>,
  ): () => void;
  onWorkerExit(handler: (event: { readonly hostId: string }) => void | Promise<void>): () => void;
}

type HostMethodName = keyof typeof belayHostContract & string;
type HostClient = ReturnType<BbPluginApi["hosts"]["experimental_client"]>;

function hostTimeoutMs(method: HostMethodName, input: unknown): number {
  const record =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  if (method === "hostJobStart") {
    const seconds = typeof record.timeoutSec === "number" ? record.timeoutSec : 600;
    return Math.min(1_800_000, Math.max(30_000, seconds * 1000 + 30_000));
  }
  if (
    method === "localCommit" ||
    method === "prepareCheckpoint" ||
    method === "createWorktree" ||
    method === "mergeWorktree" ||
    method === "cleanupWorktree" ||
    method === "createReviewSnapshot" ||
    method === "cleanupReviewSnapshot" ||
    method === "pruneReviewSnapshots" ||
    method === "runRegisteredProducer"
  ) {
    return 180_000;
  }
  return 30_000;
}

function createHostPortForHost(client: HostClient, hostId: string): BelayBbHostPort {
  const call = async <T>(
    method: HostMethodName,
    input: unknown,
    callOptions?: { readonly signal?: AbortSignal },
  ): Promise<T> =>
    (await client.call(method, input as never, {
      hostId,
      timeoutMs: hostTimeoutMs(method, input),
      ...(callOptions?.signal ? { signal: callOptions.signal } : {}),
    })) as T;

  return {
    captureFingerprint: (input) => call("captureFingerprint", input),
    verifyTreeInvariant: (input) => call("verifyTreeInvariant", input),
    readCurrentBranch: async (input) =>
      (await call<InspectWorkspaceOutput>("inspectWorkspace", { repoPath: input.repoPath })).branch,
    loadTrustedConfig: (input) => call("loadTrustedConfig", input),
    evaluateAntiGoodhart: (input) => call("evaluateAntiGoodhart", input),
    listSkills: async (input) =>
      (
        await call<{ readonly skills: Awaited<ReturnType<HostPort["listSkills"]>> }>(
          "listSkills",
          input,
        )
      ).skills,
    resolveSkillBundles: async (input) =>
      (
        await call<{ readonly bundles: Awaited<ReturnType<HostPort["resolveSkillBundles"]>> }>(
          "resolveSkillBundles",
          input,
        )
      ).bundles,
    auditSkillDirectory: async (input) =>
      (
        await call<{ readonly findings: Awaited<ReturnType<HostPort["auditSkillDirectory"]>> }>(
          "auditSkillDirectory",
          input,
        )
      ).findings,
    hostJobStart: (input) => call("hostJobStart", input),
    hostJobStatus: (input) => call("hostJobStatus", input),
    hostJobCancel: (input) => call("hostJobCancel", input),
    createReviewSnapshot: (input) => call("createReviewSnapshot", input),
    cleanupReviewSnapshot: (input) => call("cleanupReviewSnapshot", input),
    pruneReviewSnapshots: (input) => call("pruneReviewSnapshots", input),
    pruneReviewSnapshotsWithSignal: (input, callOptions) =>
      call("pruneReviewSnapshots", input, callOptions),
    createWorktree: (input) => call("createWorktree", input),
    mergeWorktree: (input) => call("mergeWorktree", input),
    cleanupWorktree: (input) => call("cleanupWorktree", input),
    prepareCheckpoint: (input) => call("prepareCheckpoint", input),
    rollbackToSha: (input) => call("rollbackToSha", input),
    localCommit: (input) => call("localCommit", input),
    readDiff: (input) => call("readDiff", input),
    readTreeDiff: (input) => call("readTreeDiff", input),
    readBoundedTextFile: (input) => call("readBoundedTextFile", input),
    inspectWorkspace: (input) => call("inspectWorkspace", input),
    detectProjectGates: (input) => call("detectProjectGates", input),
    runRegisteredProducer: (input) => call("runRegisteredProducer", input),
    verifySignedReceipt: (input) => call("verifySignedReceipt", input),
  };
}

interface HostListEntry {
  readonly id: string;
  readonly status?: string;
  readonly lifecycle?: { readonly phase?: string };
}

async function listActiveHosts(bb: BbPluginApi): Promise<readonly HostListEntry[]> {
  const sdk = (
    bb as unknown as {
      readonly sdk?: { readonly hosts?: { readonly list?: () => Promise<readonly HostListEntry[]> } };
    }
  ).sdk;
  let listed: readonly HostListEntry[] = [];
  try {
    listed = (await sdk?.hosts?.list?.()) ?? [];
  } catch {
    return [];
  }
  const hasPhase = listed.some((host) => host.lifecycle?.phase !== undefined);
  return listed.filter((host) => {
    if (host.status === "disconnected") return false;
    if (hasPhase && host.lifecycle?.phase !== "active") return false;
    return true;
  });
}

function isResolvedHostId(value: string | null | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0 && value !== "host_unresolved";
}

export function createBbHostRouter(bb: BbPluginApi, defaultHostId?: string): BelayBbHostRouter {
  const client = bb.hosts.experimental_client({
    contract: belayHostContract,
    experimental_signals: belayHostSignals,
  });
  const ports = new Map<string, BelayBbHostPort>();
  const forHost = (hostId: string): BelayBbHostPort => {
    const existing = ports.get(hostId);
    if (existing) return existing;
    const created = createHostPortForHost(client, hostId);
    ports.set(hostId, created);
    return created;
  };
  return {
    forHost,
    async resolveDefaultHostId(preferredHostId?: string | null): Promise<string> {
      if (isResolvedHostId(preferredHostId)) return preferredHostId;
      if (isResolvedHostId(defaultHostId)) return defaultHostId;
      const active = await listActiveHosts(bb);
      if (active.length === 1 && active[0]) return active[0].id;
      if (active.length > 1) {
        throw new BelayServiceError(
          "HOST_ERROR",
          "multiple active hosts connected; specify hostId or invoke from a project thread",
        );
      }
      throw new BelayServiceError("HOST_ERROR", "no active host available");
    },
    onSignal(signal, handler) {
      const subscribe = (
        client as unknown as {
          readonly experimental_onSignal?: (
            name: string,
            cb: (event: { readonly hostId: string; readonly payload: HostJobProgress }) =>
              | void
              | Promise<void>,
          ) => () => void;
        }
      ).experimental_onSignal;
      if (typeof subscribe !== "function") return () => undefined;
      const unsub = subscribe.call(client, signal, handler);
      return typeof unsub === "function" ? unsub : () => undefined;
    },
    onWorkerExit(handler) {
      const subscribe = (
        client as unknown as {
          readonly experimental_onWorkerExit?: (
            cb: (event: { readonly hostId: string }) => void | Promise<void>,
          ) => () => void;
        }
      ).experimental_onWorkerExit;
      if (typeof subscribe !== "function") return () => undefined;
      const unsub = subscribe.call(client, handler);
      return typeof unsub === "function" ? unsub : () => undefined;
    },
  };
}

export function createSingleBbHostRouter(
  host: BelayBbHostPort,
  defaultHostId = "host_local",
): BelayBbHostRouter {
  return {
    forHost: () => host,
    async resolveDefaultHostId(preferredHostId?: string | null): Promise<string> {
      return isResolvedHostId(preferredHostId) ? preferredHostId : defaultHostId;
    },
    onSignal: () => () => undefined,
    onWorkerExit: () => () => undefined,
  };
}

function mapThreadStatus(
  status: string,
  deletedAt: number | null | undefined,
): "running" | "idle" | "error" | "missing" {
  if (deletedAt !== null && deletedAt !== undefined) return "missing";
  if (status === "idle") return "idle";
  if (status === "error") return "error";
  return "running";
}

/**
 * Any mention of a socket/transport/session/message problem means the error is NOT a definitive
 * "the thread does not exist" signal, even when it names the target thread.
 */
const TRANSIENT_THREAD_ERROR_HINT =
  /socket|ipc|transport|econn\w*|epipe|etimedout|timed out|timeout|retry|retrying|reconnect|channel|session not found|message deleted|rate limit/iu;

function errorCodeOf(error: unknown): string | null {
  const raw = (error as { code?: unknown } | null)?.code;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim().toLowerCase() : null;
}

/**
 * Definitive thread-missing classification.
 *
 * Preference order: structured SDK `code === "thread_not_found"` → transport hints → HTTP 404
 * (only without a contradictory structured code) → a strictly anchored message fallback. A
 * transient IPC error that merely mentions a missing socket/session/message must stay transient
 * so `NotificationPort` releases `notified_at` and Core retries instead of dropping the wakeup.
 */
function isThreadMissing(error: unknown): boolean {
  const code = errorCodeOf(error);
  if (code === "thread_not_found") return true;
  const status =
    (error as { status?: unknown } | null)?.status ??
    (error as { statusCode?: unknown } | null)?.statusCode;
  const message = (error instanceof Error ? error.message : String(error)).trim();
  if (TRANSIENT_THREAD_ERROR_HINT.test(message)) return false;
  if (status === 404 && (code === null || code === "not_found")) return true;
  if (code !== null && code !== "not_found" && code !== "404") return false;
  return /^(?:thread_not_found|(?:bb:\s*)?thread\s+(?:["'`]?[\w.:-]+["'`]?\s+)?(?:not\s+found|does\s+not\s+exist|(?:was|is|has\s+been)\s+deleted)\b)/iu.test(
    message,
  );
}

function isThreadAlreadyArchived(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /already[^\n]*archiv|archiv[^\n]*already/iu.test(message);
}

async function environmentMatchesRepoPath(
  bb: BbPluginApi,
  environmentId: string,
  repoPath: string,
): Promise<boolean> {
  const sdk = (
    bb as unknown as {
      readonly sdk?: {
        readonly environments?: {
          readonly get?: (args: { readonly environmentId: string }) => Promise<{ readonly path?: string | null }>;
        };
      };
    }
  ).sdk;
  try {
    const env = await sdk?.environments?.get?.({ environmentId });
    if (!env || typeof env.path !== "string") return false;
    return normalizeWorkspacePath(env.path) === normalizeWorkspacePath(repoPath);
  } catch {
    return false;
  }
}

export function createBbVerifierPort(
  bb: BbPluginApi,
  options: { readonly logger?: LoggerPort | undefined } = {},
): VerifierPort {
  const actorEnvironmentCache = createActorEnvironmentCache();
  return {
    // P0-1: spawn nonces live only in this process's memory, so a pre-restart running round
    // can never validate an old seat token — Core must fail such rounds closed on reconcile.
    tokensSurviveRestart: false,
    async spawnSeat(req: VerifierSpawnRequest) {
      if (!isResolvedHostId(req.hostId)) {
        throw new BelayServiceError("HOST_ERROR", "review seat spawn requires an explicit hostId");
      }
      // Only reuse an environment when explicitly requested AND its registered path
      // matches `req.repoPath`. Snapshot-isolated seats omit `environmentId` and
      // ALWAYS mount `{ type: "host", hostId, workspace: { type: "unmanaged", path: snapshotPath } }`.
      const requestedEnvId =
        req.environmentId && req.environmentId.length > 0 ? req.environmentId : "";
      const canReuse =
        requestedEnvId.length > 0 &&
        (await environmentMatchesRepoPath(bb, requestedEnvId, req.repoPath));
      const environment = canReuse
        ? { type: "reuse" as const, environmentId: requestedEnvId }
        : {
            type: "host" as const,
            hostId: req.hostId,
            workspace: { type: "unmanaged" as const, path: req.repoPath },
          };
      const spawned = await bb.sdk.threads.spawn({
        projectId: req.projectId ?? "",
        title: req.title,
        prompt: req.prompt,
        providerId: req.providerId,
        model: req.model,
        ...(req.reasoningLevel === undefined ? {} : { reasoningLevel: req.reasoningLevel }),
        ...(req.parentActorId === null ? {} : { parentThreadId: req.parentActorId }),
        parentNotifications: "off",
        permissionMode: "full",
        origin: "plugin",
        environment,
        pluginMetadata: {
          managed: true,
          kind: "belay_review",
          sessionId: req.sessionId,
          roundId: req.roundId,
          seatKey: req.seatKey,
          fence: req.fence,
          spawnNonce: req.nonce,
        },
      });
      actorEnvironmentCache.remember(spawned.id, spawned.environmentId);
      return { actorId: spawned.id, providerId: req.providerId, model: req.model };
    },
    async send(actorId: string, prompt: string): Promise<void> {
      await bb.sdk.threads.send({
        threadId: actorId,
        mode: "auto",
        input: [{ type: "text", text: prompt, mentions: [] }],
      });
    },
    async get(actorId: string) {
      try {
        const thread = await bb.sdk.threads.get({ threadId: actorId });
        const status = mapThreadStatus(thread.status, thread.deletedAt);
        let output: string | null = null;
        if (status === "idle" || status === "error") {
          try {
            output = (await bb.sdk.threads.output({ threadId: actorId })).output ?? null;
          } catch {
            output = null;
          }
        }
        return { actorId, status, output };
      } catch (error) {
        return { actorId, status: isThreadMissing(error) ? "missing" : "error", output: null };
      }
    },
    async stop(actorId: string): Promise<void> {
      try {
        await bb.sdk.threads.stop({ threadId: actorId });
      } catch (error) {
        if (!isThreadMissing(error)) throw error;
      }
    },
    /** Best-effort: a settled seat thread is archived, never blocking round settlement. */
    async archiveSeat(actorId: string): Promise<void> {
      try {
        await bb.sdk.threads.archive({ threadId: actorId });
      } catch (error) {
        if (isThreadMissing(error) || isThreadAlreadyArchived(error)) return;
        throw error;
      }
    },
    /** Best-effort: releases the unmanaged BB environment created for a review snapshot. */
    async releaseReviewWorkspace(req): Promise<void> {
      await releaseRoundSnapshotEnvironments(bb, req, {
        actorEnvironmentCache,
        logger: options.logger,
      });
    },
  };
}

/**
 * Core `NotificationPort`: delivers ONE `[belay_gate]`/`[belay_review]` settle wakeup to the
 * session's origin thread, always mirrors it to UI realtime, and classifies transport failures
 * so Core can decide between dropping the claim and bounded retry.
 */
export function createBbNotificationPort(
  bb: BbPluginApi,
  deps: {
    readonly metaStore: BbMetaStore;
    readonly notify: (sessionId?: string | null) => void;
    readonly isAuthorizedSeatThread: (threadId: string) => boolean;
    readonly logger?: LoggerPort | undefined;
  },
): NotificationPort {
  async function notifyParent(
    event: BelayLifecycleNotification,
  ): Promise<NotifyParentResult | undefined> {
    // The UI badge refresh is independent of parent-thread delivery.
    deps.notify(event.sessionId);
    const originThreadId = deps.metaStore.getSessionMeta(event.sessionId)?.originThreadId ?? null;
    if (originThreadId === null || originThreadId.length === 0) {
      return { permanentFailure: true };
    }
    // A review seat must never be woken as the authoritative parent of its own round.
    if (deps.isAuthorizedSeatThread(originThreadId)) {
      return { permanentFailure: true };
    }
    try {
      await bb.sdk.threads.send({
        threadId: originThreadId,
        mode: "auto",
        input: [{ type: "text", text: event.formattedText, mentions: [] }],
      });
      return undefined;
    } catch (error) {
      if (isThreadMissing(error)) {
        deps.logger?.warn("belay notify parent thread missing", {
          sessionId: event.sessionId,
          entityId: event.entityId,
          error: error instanceof Error ? error.message : String(error),
        });
        return { permanentFailure: true };
      }
      // Transient transport/IPC failure: rethrow so Core releases `notified_at` and retries.
      throw error;
    }
  }
  return { notifyParent };
}

/** Thin `TimerPort`: unref'd so review watchdogs never keep the plugin process alive. */
export function createBbTimerPort(): TimerPort {
  return {
    setTimeout(callback, ms) {
      const handle = setTimeout(callback, ms);
      (handle as { readonly unref?: () => void }).unref?.();
      return handle;
    },
    clearTimeout(handle) {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
}
