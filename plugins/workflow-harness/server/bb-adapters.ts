import { createHash, randomBytes } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  workflowHarnessHostContract, workflowHarnessHostSignals,
} from "../lib/host-contract.ts";
import type {
  ClockPort, HashPort, HumanInputRequest, HumanInputResult, LoggerPort,
  ResolvedSkill, ThreadHandle, ThreadSnapshot, ThreadSpawnRequest,
  WorkflowHostPort, WorkflowSkillPort, WorkflowThreadPort,
} from "../kernel/ports.ts";
import type { ModelCandidate } from "../lib/domain-types.ts";
/**
 * BB SDK adapters for the kernel's narrow ports.
 *
 * Everything side-effectful in the kernel goes through these ports. This file
 * owns the real BB wiring: host RPC calls, thread spawn/send/output, the
 * one-time spawn-nonce registry, skill pre-resolution, clocks, hashing, logging.
 */
export interface SpawnNonceBinding {
  readonly runId: string;
  readonly nodeExecId: string;
  readonly visitIndex: number;
  readonly attempt: number;
}
export interface SpawnNonceRegistry {
  issue(binding: SpawnNonceBinding, nonce?: string): string;
  consume(nonce: string, binding: SpawnNonceBinding): boolean;
  revoke(nonce: string): void;
  size(): number;
}
function sameBinding(left: SpawnNonceBinding, right: SpawnNonceBinding): boolean {
  return left.runId === right.runId && left.nodeExecId === right.nodeExecId &&
    left.visitIndex === right.visitIndex && left.attempt === right.attempt;
}
/** Bounded LRU of one-time spawn nonces bound to one exact execution attempt. */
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
    size() {
      return entries.size;
    } };
}
type HostMethodName = keyof typeof workflowHarnessHostContract & string;
function hostTimeoutMs(method: HostMethodName, input: unknown): number {
  const record = typeof input === "object" && input !== null
    ? (input as Record<string, unknown>) : {};
  if (method === "executeProjectGates" || method === "hostJobStart") {
    const seconds = typeof record["timeoutSec"] === "number" ? record["timeoutSec"] : 600;
    return Math.min(1_800_000, Math.max(30_000, seconds * 1000 + 30_000));
  }
  if (method === "executeReadOnlyProbes") return 600_000;
  if (
    method === "localCommitOnly" || method === "createCheckpoint" ||
    method === "createWorktree" || method === "prepareAndReverseMerge" ||
    method === "mergeWorktree" || method === "cleanupWorktree" ||
    method === "writeRepoPreset"
  ) {
    return 180_000;
  }
  return 30_000;
}
/** HostPort over the singular BB host entry, forwarded through bb.hosts. */
export function createHostPort(
  bb: BbPluginApi,
  options: { readonly getHostId: () => string },
): WorkflowHostPort {
  const client = bb.hosts.experimental_client({
    contract: workflowHarnessHostContract,
    experimental_signals: workflowHarnessHostSignals,
  });
  const call = async (method: HostMethodName, input: unknown): Promise<unknown> => {
    const result = await client.call(method, input as never, {
      hostId: options.getHostId(),
      timeoutMs: hostTimeoutMs(method, input),
    });
    return result as unknown;
  };
  const entries = Object.keys(workflowHarnessHostContract).map((method) => [
    method,
    (input: unknown) => call(method as HostMethodName, input)]);
  return Object.fromEntries(entries) as unknown as WorkflowHostPort;
}
function mapThreadStatus(
  status: string,
  deletedAt: number | null | undefined,
): ThreadSnapshot["status"] {
  if (deletedAt !== null && deletedAt !== undefined) return "missing";
  if (status === "idle") return "idle";
  if (status === "error") return "error";
  if (status === "active" || status === "starting" || status === "pending" || status === "stopping") {
    return "running";
  }
  return "running";
}
function isThreadMissing(error: unknown): boolean {
  const status = (error as { status?: number; statusCode?: number } | null)?.status ??
    (error as { statusCode?: number } | null)?.statusCode;
  if (status === 404) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /thread_not_found|thread[^\n]*(?:not found|does not exist|deleted)/iu.test(message);
}
interface ProviderCatalog {
  readonly list?: (args?: { readonly hostId?: string }) => Promise<readonly { readonly id: string; readonly available?: boolean }[]>;
  readonly models?: (args: { readonly providerId: string; readonly hostId?: string; readonly preferCached?: boolean }) => Promise<{ readonly models?: readonly { readonly model: string }[] }>;
}
const CANDIDATE_CACHE_MS = 60_000;
type ProviderModels = Map<string, { available: boolean; models: string[] }>;
/**
 * Resolve one profile candidate against the live host catalog.
 *
 * A model id on a real machine may carry a vendor prefix
 * (`pi/vendor/deepseek-v4.1-flash-free` vs `deepseek-v4.1-flash-free`), so an
 * exact match is not the only healthy answer. An unreachable catalog fails
 * open (test doubles, disconnected host); an unavailable provider or an
 * unmatchable model fails closed so the cascade moves on (#P0-3).
 */
function createCandidateResolver(
  bb: BbPluginApi,
): (candidate: ModelCandidate, hostId?: string) => Promise<ModelCandidate | null> {
  const cache = new Map<string, { at: number; providers: ProviderModels }>();
  async function providersFor(rawHostId: string | undefined): Promise<ProviderModels> {
    const hostId = rawHostId && rawHostId !== "host_unresolved" ? rawHostId : undefined;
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
      // A provider that does not enumerate models cannot be validated: an empty
      // list means "trust the profile", never "nothing is runnable".
      let models: string[] = [];
      if (provider.available !== false) {
        try {
          const result = await catalog.models?.({
            providerId: provider.id, ...(hostId === undefined ? {} : { hostId }), preferCached: true });
          models = (result?.models ?? []).map((model) => model.model);
        } catch { models = []; }
      }
      providers.set(provider.id, { available: provider.available !== false, models });
    }
    cache.set(key, { at: Date.now(), providers });
    return providers;
  }
  return async (candidate, hostId) => {
    const providers = await providersFor(hostId);
    if (providers.size === 0) return candidate;
    const provider = providers.get(candidate.providerId);
    if (!provider?.available) return null;
    if (provider.models.length === 0 || provider.models.includes(candidate.model)) return candidate;
    const matches = provider.models.filter((model) =>
      model.endsWith(`/${candidate.model}`) || model.endsWith(`:${candidate.model}`));
    return matches.length === 1 ? { ...candidate, model: matches[0] as string } : null;
  };
}
/** ThreadPort over bb.sdk.threads with spawn-nonce binding and UI gates. */
export function createThreadPort(
  bb: BbPluginApi,
  options: { readonly spawnNonces: SpawnNonceRegistry; readonly getHostId: () => string },
): WorkflowThreadPort {
  const resolveCandidate = createCandidateResolver(bb);
  return {
    resolveCandidate: (candidate, hostId) => resolveCandidate(candidate, hostId ?? options.getHostId()),
    async spawn(request: ThreadSpawnRequest): Promise<ThreadHandle> {
      const nonce = options.spawnNonces.issue(
        { runId: request.runId, nodeExecId: request.nodeExecId, visitIndex: request.visitIndex, attempt: request.attempt },
        request.nonce,
      );
      const hostId = request.hostId.length > 0 ? request.hostId : options.getHostId();
      const environment = request.workspaceMode === "worktree"
        ? {
        type: "host" as const,
            hostId,
            workspace: { type: "unmanaged" as const, path: request.workspacePath } }
        : request.environmentId !== null && request.environmentId.length > 0
          ? { type: "reuse" as const, environmentId: request.environmentId }
          : {
        type: "host" as const,
              hostId,
        workspace: { type: "unmanaged" as const, path: request.workspacePath } };
      try {
        const spawned = await bb.sdk.threads.spawn({
          projectId: request.projectId,
          title: request.title,
          prompt: request.prompt,
          providerId: request.providerId,
          model: request.model,
          ...(request.reasoningLevel === undefined ? {} : { reasoningLevel: request.reasoningLevel }),
          ...(request.parentThreadId === null ? {} : { parentThreadId: request.parentThreadId }),
          permissionMode: "full",
          origin: "plugin",
          environment,
        pluginMetadata: { managed: true, runId: request.runId, nodeExecId: request.nodeExecId, visitIndex: request.visitIndex, attempt: request.attempt, spawnNonce: nonce },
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
          try {
        output = (await bb.sdk.threads.output({ threadId })).output ?? null;
        } catch {
        output = null;
        }
        }
        return { threadId, status, output };
      } catch (error) {
        return { threadId, status: isThreadMissing(error) ? "missing" : "error", output: null };
      }
    },
    async stop(threadId: string): Promise<void> {
      try {
        await bb.sdk.threads.stop({ threadId });
      } catch (error) {
        if (!isThreadMissing(error)) throw error;
      }
    },
    async output(threadId: string): Promise<string> {
      try {
        return (await bb.sdk.threads.output({ threadId })).output ?? "";
      } catch {
        return "";
      }
    },
    async requestHumanInput(request: HumanInputRequest): Promise<HumanInputResult> {
      if (!request.threadId || typeof bb.ui?.requestInput !== "function") {
        return { answered: false, answers: {} };
      }
      try {
        const result = await bb.ui.requestInput({
          threadId: request.threadId,
          rendererId: "workflow-harness-gate",
          title: request.title,
          payload: {
            runId: request.runId,
            nodeExecId: request.nodeExecId,
            gateKind: request.gateKind,
            body: request.body,
            ...(request.formSchema === undefined ? {} : { formSchema: request.formSchema }) } as never,
          presentation: {
        label: { pending: request.title.slice(0, 80), completed: `${request.title} answered`.slice(0, 80) } },
      });
        if (result.outcome !== "submitted") return { answered: false, answers: {} };
        const value = result.value;
        if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        return { answered: true, answers: value as Record<string, unknown> };
        }
        return { answered: true, answers: { value } };
      } catch {
        return { answered: false, answers: {} };
      }
    } };
}
/** SkillPort resolving external skills before a thread spawn. */
export function createSkillPort(bb: BbPluginApi): WorkflowSkillPort {
  return {
    async resolveSkills(request): Promise<readonly ResolvedSkill[]> {
      let projectId = request.projectId;
      if (!projectId) {
        try {
          const sdk = (bb as unknown as { sdk?: { projects?: { list?: (args?: { limit?: number }) => Promise<readonly { readonly id: string }[]> } } }).sdk;
          projectId = (await sdk?.projects?.list?.({ limit: 1 }))?.[0]?.id ?? "";
        } catch { /* fall through */ }
      }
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
        } catch {
          // A listed skill without readable content still mounts with its description.
        }
        resolved.push({ name: skill.name, path: skill.filePath, body });
      }
      return resolved;
    } };
}
export function createClockPort(): ClockPort {
  return { nowMs: () => Date.now(), nowIso: () => new Date().toISOString(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };
}
export function createHashPort(): HashPort {
  return { sha256Hex: (value) => createHash("sha256").update(value).digest("hex"), randomNonce: () => randomBytes(16).toString("hex") };
}
export function createLoggerPort(bb: BbPluginApi): LoggerPort {
  const write = (level: "debug" | "info" | "warn" | "error", message: string, fields?: Readonly<Record<string, unknown>>) => {
    const text = fields && Object.keys(fields).length > 0
      ? `${message} ${JSON.stringify(fields)}`
      : message;
    try {
      bb.log[level](text);
    } catch {
      // Logging must never break a run.
    }
  };
  return {
    debug: (message, fields) => write("debug", message, fields),
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields) };
}
