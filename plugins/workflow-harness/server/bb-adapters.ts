import { createHash, randomBytes } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ModelCandidate } from "../lib/domain-types.ts";
import { workflowHarnessHostContract, workflowHarnessHostSignals } from "../lib/host-contract.ts";
import { WorkflowActionError } from "./action-errors.ts";
import type {
  ClockPort, HashPort, LoggerPort, ResolvedSkill, ReviewSeatSpawnRequest,
  ReviewThreadPort, ThreadHandle, ThreadSnapshot, WorkflowHostPort, WorkflowHostRouter,
  WorkflowSkillPort,
} from "./ports.ts";
import { resolveEnvironmentIdForRepo } from "./run-target.ts";
/** BB SDK adapters for v2 host RPC, read-only blind-review seats, skills, clock, hash, and logs. */
export interface SpawnNonceBinding {
  readonly sessionId: string;
  readonly roundId: string;
  readonly seatKey: string;
  readonly fence: number;
}
export interface SpawnNonceRegistry {
  issue(binding: SpawnNonceBinding, nonce?: string): string;
  consume(nonce: string, binding: SpawnNonceBinding): boolean;
  revoke(nonce: string): void;
  size(): number;
}
function sameBinding(left: SpawnNonceBinding, right: SpawnNonceBinding): boolean {
  return left.sessionId === right.sessionId && left.roundId === right.roundId &&
    left.seatKey === right.seatKey && left.fence === right.fence;
}
export function createSpawnNonceRegistry(maxEntries = 2048): SpawnNonceRegistry {
  const entries = new Map<string, SpawnNonceBinding>();
  return {
    issue(binding, provided) {
      const nonce = provided ?? randomBytes(16).toString("hex");
      entries.delete(nonce);
      entries.set(nonce, { ...binding });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return nonce;
    },
    consume(nonce, binding) {
      const stored = entries.get(nonce);
      if (!stored || !sameBinding(stored, binding)) return false;
      entries.delete(nonce);
      return true;
    },
    revoke(nonce) {
      entries.delete(nonce);
    },
    size: () => entries.size,
  };
}
type HostMethodName = keyof typeof workflowHarnessHostContract & string;
function hostTimeoutMs(method: HostMethodName, input: unknown): number {
  const record = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  if (method === "hostJobStart") {
    const seconds = typeof record["timeoutSec"] === "number" ? record["timeoutSec"] : 600;
    return Math.min(1_800_000, Math.max(30_000, seconds * 1000 + 30_000));
  }
  if (
    method === "localCommitOnly" || method === "createCheckpoint" ||
    method === "createWorktree" || method === "prepareAndReverseMerge" ||
    method === "mergeWorktree" || method === "cleanupWorktree" ||
    method === "prepareNativeWorktree" || method === "deleteWorktreeBranch" ||
    method === "createReviewSnapshot" || method === "cleanupReviewSnapshot" ||
    method === "pruneReviewSnapshots" || method === "writeRepoPreset"
  ) {
    return 180_000;
  }
  return 30_000;
}
type HostClient = ReturnType<BbPluginApi["hosts"]["experimental_client"]>;
function createPortForHost(client: HostClient, hostId: string): WorkflowHostPort {
  const call = async (method: HostMethodName, input: unknown): Promise<unknown> =>
    client.call(method, input as never, {
      hostId,
      timeoutMs: hostTimeoutMs(method, input),
    }) as unknown;
  const entries = Object.keys(workflowHarnessHostContract).map((method) => [
    method,
    (input: unknown) => call(method as HostMethodName, input),
  ]);
  return Object.fromEntries(entries) as unknown as WorkflowHostPort;
}
interface HostListEntry {
  readonly id: string;
  readonly lifecycle?: { readonly phase?: string };
}
async function listActiveHosts(bb: BbPluginApi): Promise<readonly HostListEntry[]> {
  const sdk = (bb as unknown as {
    readonly sdk?: { readonly hosts?: { readonly list?: () => Promise<readonly HostListEntry[]> } };
  }).sdk;
  let listed: readonly HostListEntry[] = [];
  try { listed = (await sdk?.hosts?.list?.()) ?? []; } catch { return []; }
  const hasLifecycle = listed.some((host) => host.lifecycle?.phase !== undefined);
  return hasLifecycle
    ? listed.filter((host) => host.lifecycle?.phase === "active")
    : listed;
}
function isResolvedHostId(value: string | null | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0 && value !== "host_unresolved";
}
export function createHostRouter(
  bb: BbPluginApi,
  options: { readonly defaultHostId?: string } = {},
): WorkflowHostRouter {
  const client = bb.hosts.experimental_client({
    contract: workflowHarnessHostContract,
    experimental_signals: workflowHarnessHostSignals,
  });
  const ports = new Map<string, WorkflowHostPort>();
  const forHost = (hostId: string): WorkflowHostPort => {
    const existing = ports.get(hostId);
    if (existing) return existing;
    const created = createPortForHost(client, hostId);
    ports.set(hostId, created);
    return created;
  };
  return {
    forHost,
    async resolveDefaultHostId(preferredHostId?: string | null): Promise<string> {
      if (isResolvedHostId(preferredHostId)) return preferredHostId;
      if (isResolvedHostId(options.defaultHostId)) return options.defaultHostId;
      const active = await listActiveHosts(bb);
      if (active.length === 1) return active[0]!.id;
      if (active.length > 1) {
        throw new WorkflowActionError(
          "HOST_AMBIGUOUS",
          "multiple active hosts connected; specify hostId or bind a thread/environment",
        );
      }
      throw new WorkflowActionError("HOST_UNAVAILABLE", "no active host available");
    },
    onSignal(signal, handler) {
      const subscribe = (client as unknown as {
        readonly experimental_onSignal?: (
          name: string,
          cb: (event: { readonly hostId: string; readonly payload: never }) => void | Promise<void>,
        ) => () => void;
      }).experimental_onSignal;
      if (typeof subscribe !== "function") return () => undefined;
      const unsubscribe = subscribe.call(client, signal, handler as never);
      return typeof unsubscribe === "function" ? unsubscribe : () => undefined;
    },
    onWorkerExit(handler) {
      const subscribe = (client as unknown as {
        readonly experimental_onWorkerExit?: (
          cb: (event: { readonly hostId: string }) => void | Promise<void>,
        ) => () => void;
      }).experimental_onWorkerExit;
      if (typeof subscribe !== "function") return () => undefined;
      const unsubscribe = subscribe.call(client, handler);
      return typeof unsubscribe === "function" ? unsubscribe : () => undefined;
    },
  };
}
export function createSingleHostRouter(
  host: WorkflowHostPort,
  defaultHostId = "host_local",
): WorkflowHostRouter {
  return {
    forHost: () => host,
    async resolveDefaultHostId(preferredHostId?: string | null): Promise<string> {
      if (isResolvedHostId(preferredHostId)) return preferredHostId;
      return defaultHostId;
    },
    onSignal: () => () => undefined,
    onWorkerExit: () => () => undefined,
  };
}
function mapThreadStatus(status: string, deletedAt: number | null | undefined): ThreadSnapshot["status"] {
  if (deletedAt !== null && deletedAt !== undefined) return "missing";
  if (status === "idle") return "idle";
  if (status === "error") return "error";
  return "running";
}
function isThreadMissing(error: unknown): boolean {
  const code = (error as { status?: number; statusCode?: number } | null)?.status ??
    (error as { statusCode?: number } | null)?.statusCode;
  if (code === 404) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /thread_not_found|thread[^\n]*(?:not found|does not exist|deleted)/iu.test(message);
}
interface ProviderCatalog {
  readonly list?: (args?: { readonly hostId?: string }) => Promise<readonly { readonly id: string; readonly available?: boolean }[]>;
  readonly models?: (args: { readonly providerId: string; readonly hostId?: string; readonly preferCached?: boolean }) => Promise<{ readonly models?: readonly { readonly model: string }[] }>;
}
const CANDIDATE_CACHE_MS = 60_000;
type ProviderModels = Map<string, { available: boolean; models: string[] }>;
function createCandidateResolver(bb: BbPluginApi) {
  const cache = new Map<string, { at: number; providers: ProviderModels }>();
  async function providersFor(rawHostId: string | undefined): Promise<ProviderModels> {
    const hostId = isResolvedHostId(rawHostId) ? rawHostId : undefined;
    const key = hostId ?? "";
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CANDIDATE_CACHE_MS) return hit.providers;
    const catalog = (bb as unknown as { readonly sdk?: { readonly providers?: ProviderCatalog } }).sdk?.providers ?? {};
    const providers: ProviderModels = new Map();
    let listed: readonly { readonly id: string; readonly available?: boolean }[];
    try {
      listed = (await catalog.list?.(hostId === undefined ? undefined : { hostId })) ?? [];
    } catch { return providers; }
    for (const provider of listed) {
      let models: string[] = [];
      if (provider.available !== false) {
        try {
          const result = await catalog.models?.({
            providerId: provider.id,
            ...(hostId === undefined ? {} : { hostId }),
            preferCached: true,
          });
          models = (result?.models ?? []).map((model) => model.model);
        } catch { models = []; }
      }
      providers.set(provider.id, { available: provider.available !== false, models });
    }
    cache.set(key, { at: Date.now(), providers });
    return providers;
  }
  return async (candidate: ModelCandidate, hostId?: string): Promise<ModelCandidate | null> => {
    const providers = await providersFor(hostId);
    if (providers.size === 0) return candidate;
    const provider = providers.get(candidate.providerId);
    if (!provider?.available) return null;
    if (provider.models.length === 0 || provider.models.includes(candidate.model)) return candidate;
    const matches = provider.models.filter((model) =>
      model.endsWith(`/${candidate.model}`) || model.endsWith(`:${candidate.model}`));
    return matches.length === 1 ? { ...candidate, model: matches[0]! } : null;
  };
}
export function createReviewThreadPort(
  bb: BbPluginApi,
  options: { readonly spawnNonces: SpawnNonceRegistry },
): ReviewThreadPort {
  const resolveCandidate = createCandidateResolver(bb);
  return {
    resolveCandidate: (candidate, hostId) => resolveCandidate(candidate, hostId),
    resolveEnvironmentId: (projectId, repoPath) => resolveEnvironmentIdForRepo(bb, projectId, repoPath),
    async spawnSeat(request: ReviewSeatSpawnRequest): Promise<ThreadHandle> {
      const nonce = options.spawnNonces.issue(
        { sessionId: request.sessionId, roundId: request.roundId, seatKey: request.seatKey, fence: request.fence },
        request.nonce,
      );
      const hostId = request.hostId;
      if (!isResolvedHostId(hostId)) {
        options.spawnNonces.revoke(nonce);
        throw new WorkflowActionError("HOST_ID_REQUIRED", "review seat spawn requires an explicit hostId");
      }
      const environment = request.environmentId.length > 0
        ? { type: "reuse" as const, environmentId: request.environmentId }
        : { type: "host" as const, hostId, workspace: { type: "unmanaged" as const, path: request.repoPath } };
      try {
        const spawned = await bb.sdk.threads.spawn({
          projectId: request.projectId,
          title: request.title,
          prompt: request.prompt,
          providerId: request.providerId,
          model: request.model,
          ...(request.reasoningLevel === undefined ? {} : { reasoningLevel: request.reasoningLevel }),
          ...(request.parentThreadId === null ? {} : { parentThreadId: request.parentThreadId }),
          // Prevent BB from spamming the parent mid-review; ReviewService sends ONE consolidated wakeup.
          parentNotifications: "off",
          permissionMode: "full",
          origin: "plugin",
          environment,
          pluginMetadata: {
            managed: true,
            kind: "blind_review",
            sessionId: request.sessionId,
            roundId: request.roundId,
            seatKey: request.seatKey,
            fence: request.fence,
            spawnNonce: nonce,
          },
        });
        return { threadId: spawned.id, providerId: request.providerId, model: request.model };
      } catch (error) {
        options.spawnNonces.revoke(nonce);
        throw error;
      }
    },
    async send(threadId: string, prompt: string): Promise<void> {
      await bb.sdk.threads.send({
        threadId,
        mode: "auto",
        input: [{ type: "text", text: prompt, mentions: [] }],
      });
    },
    async get(threadId: string): Promise<ThreadSnapshot> {
      try {
        const thread = await bb.sdk.threads.get({ threadId });
        const status = mapThreadStatus(thread.status, thread.deletedAt);
        let output: string | null = null;
        if (status === "idle" || status === "error") {
          try { output = (await bb.sdk.threads.output({ threadId })).output ?? null; } catch { output = null; }
        }
        return { threadId, status, output };
      } catch (error) {
        return { threadId, status: isThreadMissing(error) ? "missing" : "error", output: null };
      }
    },
    async stop(threadId: string): Promise<void> {
      try { await bb.sdk.threads.stop({ threadId }); } catch (error) {
        if (!isThreadMissing(error)) throw error;
      }
    },
  };
}
export function createSkillPort(bb: BbPluginApi): WorkflowSkillPort {
  return {
    async resolveSkills(request): Promise<readonly ResolvedSkill[]> {
      const projectId = request.projectId;
      if (!projectId) return [];
      const environmentId = request.environmentId && request.environmentId.length > 0 ? request.environmentId : null;
      const listed = await bb.sdk.skills.list({ projectId, environmentId } as never);
      const byName = new Map<string, (typeof listed.skills)[number]>();
      for (const skill of listed.skills) {
        if (!byName.has(skill.name)) byName.set(skill.name, skill);
      }
      const resolved: ResolvedSkill[] = [];
      for (const name of request.names) {
        const skill = byName.get(name);
        if (!skill) continue;
        let body = skill.description ?? "";
        try {
          const content = await bb.sdk.skills.getContent({
            projectId, environmentId, skillId: skill.id, path: "SKILL.md",
          } as never);
          if (content.content.length > 0) body = content.content;
        } catch { /* listed skill without readable body keeps its description */ }
        resolved.push({ name: skill.name, path: skill.filePath, body });
      }
      return resolved;
    },
  };
}
export function createClockPort(): ClockPort {
  return {
    nowMs: () => Date.now(),
    nowIso: () => new Date().toISOString(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
export function createHashPort(): HashPort {
  return {
    sha256Hex: (value) => createHash("sha256").update(value).digest("hex"),
    randomNonce: () => randomBytes(16).toString("hex"),
  };
}
export function createLoggerPort(bb: BbPluginApi): LoggerPort {
  const write = (level: "debug" | "info" | "warn" | "error", message: string, fields?: Readonly<Record<string, unknown>>) => {
    const text = fields && Object.keys(fields).length > 0 ? `${message} ${JSON.stringify(fields)}` : message;
    try { bb.log[level](text); } catch { /* logging must never break a session */ }
  };
  return {
    debug: (message, fields) => write("debug", message, fields),
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields),
  };
}
