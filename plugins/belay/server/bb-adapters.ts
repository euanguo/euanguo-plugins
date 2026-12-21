import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { BelayServiceError } from "../belay-core/core/index.ts";
import type { BelayProducerConfig, HostJobProgress } from "../belay-core/domain/index.ts";
import type {
  HostPort,
  HostRouter,
  VerifierPort,
  VerifierSpawnRequest,
} from "../belay-core/ports/index.ts";
import {
  belayHostContract,
  belayHostSignals,
  type InspectWorkspaceOutput,
  type RunRegisteredProducerOutput,
  type VerifySignedReceiptOutput,
} from "../lib/host-contract.ts";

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
  const call = async <T>(method: HostMethodName, input: unknown): Promise<T> =>
    (await client.call(method, input as never, {
      hostId,
      timeoutMs: hostTimeoutMs(method, input),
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
  return listed.some((host) => host.lifecycle?.phase !== undefined)
    ? listed.filter((host) => host.lifecycle?.phase === "active")
    : listed;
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

function isThreadMissing(error: unknown): boolean {
  const code =
    (error as { status?: number; statusCode?: number } | null)?.status ??
    (error as { statusCode?: number } | null)?.statusCode;
  if (code === 404) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /thread_not_found|thread[^\n]*(?:not found|does not exist|deleted)/iu.test(message);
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
    const norm = (value: string) => value.trim().replaceAll("\\", "/").replace(/\/+$/u, "") || "/";
    return norm(env.path) === norm(repoPath);
  } catch {
    return false;
  }
}

export function createBbVerifierPort(bb: BbPluginApi): VerifierPort {
  return {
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
  };
}
