import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  type WorkerTaskKind,
  selectFallbackCandidates,
} from "../lib/domain/permission-routing.ts";
import {
  isRateLimitOrQuotaError,
  summarizeWorkerOutput,
} from "../lib/domain/rate-limit.ts";
import type {
  AgentSummaryDto,
  PermissionMode,
  WorkerTaskDto,
} from "../lib/schemas/concierge.ts";
import type { ConciergeService, DispatchTargetResult } from "./service.ts";
import type { ConciergeStore } from "./store.ts";

export const MAX_CONCURRENT_WORKERS_PER_AGENT = 3;

function buildWorkerPrompt(task: WorkerTaskDto, agent: AgentSummaryDto): string {
  return [
    `# Concierge Background Worker Task: ${task.title}`,
    `Parent Assistant: ${agent.name} (@${agent.slug}) — ${agent.roleTitle}`,
    `Task Kind: ${task.kind}`,
    task.cwd ? `Target Directory: ${task.cwd}` : null,
    "",
    task.prompt,
    "",
    "Execute thoroughly, verify any claims against real artifacts or output, and reply with a concise Done / Open / Need summary.",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export function createConciergeOrchestrator(args: {
  readonly bb: BbPluginApi;
  readonly store: ConciergeStore;
  readonly service: ConciergeService;
  readonly maxConcurrentPerAgent?: number;
}) {
  const { bb, store, service } = args;
  const maxConcurrent =
    args.maxConcurrentPerAgent ?? MAX_CONCURRENT_WORKERS_PER_AGENT;
  const failedOverTasks = new Set<string>();
  const settledListeners: Array<
    (taskId: string, succeeded: boolean, summary: string) => void
  > = [];

  function onWorkerSettled(
    cb: (taskId: string, succeeded: boolean, summary: string) => void,
  ): void {
    settledListeners.push(cb);
  }

  function notifySettled(taskId: string, succeeded: boolean, summary: string): void {
    for (const cb of settledListeners) {
      try {
        cb(taskId, succeeded, summary);
      } catch {
        // Listener errors must never crash orchestrator queue drain
      }
    }
  }

  async function dispatchWorkerTask(
    task: WorkerTaskDto,
    agent: AgentSummaryDto,
    resolvedTarget?: Extract<DispatchTargetResult, { ok: true }>,
  ): Promise<WorkerTaskDto> {
    const settings = store.getGlobalSettings();
    let target = resolvedTarget;
    if (!target) {
      const attempt = await service.resolveDispatchTarget({
        taskKind: (task.kind as WorkerTaskKind) || "general",
        explicit: task.providerId
          ? {
              providerId: task.providerId,
              model: task.model,
              reasoning: task.reasoning,
            }
          : null,
        agentDefault: agent.workerProvider
          ? {
              providerId: agent.workerProvider,
              model: agent.workerModel,
              reasoning: agent.workerReasoning,
            }
          : null,
        globalDefault: settings.defaultWorkerProvider
          ? {
              providerId: settings.defaultWorkerProvider,
              model: settings.defaultWorkerModel,
              reasoning: settings.defaultWorkerReasoning,
            }
          : null,
        agentHostId: agent.hostId,
        wantedPermission: task.permissionMode ?? "auto",
      });
      if (!attempt.ok) {
        const failed = store.updateWorkerTask(task.id, {
          status: "failed",
          summary: attempt.reason,
        });
        service.publishAll();
        return failed;
      }
      target = attempt;
    }

    try {
      const spawned = await service.spawnHiddenThread({
        projectId: target.projectId,
        projectKind: target.projectKind,
        hostId: target.hostId,
        cwd: task.cwd,
        providerId: target.selection.providerId,
        model: target.selection.model,
        reasoning: target.selection.reasoning ?? null,
        permissionMode: target.permissionMode,
        sessionOptions: target.sessionOptions,
        title: `Worker · ${agent.name} · ${task.title}`,
        prompt: buildWorkerPrompt(task, agent),
        pluginMetadata: {
          conciergeAgentId: agent.id,
          conciergeRole: "worker",
          conciergeTaskId: task.id,
        },
      });
      // Record threadId synchronously before any subsequent await so fast thread.idle finds it
      const updated = store.updateWorkerTask(task.id, {
        status: "running",
        threadId: spawned.id,
        providerId: target.selection.providerId,
        model: target.selection.model,
        reasoning: target.selection.reasoning ?? null,
        permissionMode: target.permissionMode,
      });
      service.publishAll();
      return updated;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failed = store.updateWorkerTask(task.id, {
        status: "failed",
        summary: msg,
      });
      service.publishAll();
      await drainQueuedWorkers(agent.id);
      return failed;
    }
  }

  async function drainQueuedWorkers(agentId: string): Promise<void> {
    const settings = store.getGlobalSettings();
    const agent = store.getAgentSummary(agentId);
    if (!agent || settings.globalPaused || agent.paused) return;

    while (store.countRunningWorkersForAgent(agentId) < maxConcurrent) {
      const next = store.getNextQueuedWorkerForAgent(agentId);
      if (!next) break;
      const marked = store.updateWorkerTask(next.id, { status: "running" });
      await dispatchWorkerTask(marked, agent);
    }
  }

  async function startWorkerTask(input: {
    agentId: string;
    title: string;
    prompt: string;
    kind?: WorkerTaskKind;
    providerId?: string | null;
    model?: string | null;
    reasoning?: string | null;
    permissionMode?: PermissionMode;
    cwd?: string | null;
  }): Promise<WorkerTaskDto> {
    const agent = store.getAgentSummary(input.agentId);
    if (!agent) {
      throw new Error(`Agent not found: ${input.agentId}`);
    }
    const settings = store.getGlobalSettings();
    if (settings.globalPaused) {
      throw new Error(
        "Global emergency pause is active; resume before starting background workers.",
      );
    }
    if (agent.paused) {
      throw new Error(
        `Assistant "${agent.name}" is paused; resume before starting background workers.`,
      );
    }

    const kind: WorkerTaskKind = input.kind ?? "general";
    const target = await service.resolveDispatchTarget({
      taskKind: kind,
      explicit: input.providerId
        ? {
            providerId: input.providerId,
            model: input.model ?? null,
            reasoning: input.reasoning ?? null,
          }
        : null,
      agentDefault: agent.workerProvider
        ? {
            providerId: agent.workerProvider,
            model: agent.workerModel,
            reasoning: agent.workerReasoning,
          }
        : null,
      globalDefault: settings.defaultWorkerProvider
        ? {
            providerId: settings.defaultWorkerProvider,
            model: settings.defaultWorkerModel,
            reasoning: settings.defaultWorkerReasoning,
          }
        : null,
      agentHostId: agent.hostId,
      wantedPermission: input.permissionMode ?? "auto",
    });

    if (!target.ok) {
      throw new Error(target.reason);
    }

    const runningCount = store.countRunningWorkersForAgent(agent.id);
    if (runningCount >= maxConcurrent) {
      const queued = store.createWorkerTask({
        agentId: agent.id,
        title: input.title,
        kind,
        prompt: input.prompt,
        status: "queued",
        providerId: target.selection.providerId,
        model: target.selection.model,
        reasoning: target.selection.reasoning ?? null,
        permissionMode: target.permissionMode,
        cwd: input.cwd ?? null,
        summary: `Queued behind ${runningCount} running worker(s).`,
      });
      service.publishAll();
      return queued;
    }

    const created = store.createWorkerTask({
      agentId: agent.id,
      title: input.title,
      kind,
      prompt: input.prompt,
      status: "running",
      providerId: target.selection.providerId,
      model: target.selection.model,
      reasoning: target.selection.reasoning ?? null,
      permissionMode: target.permissionMode,
      cwd: input.cwd ?? null,
    });
    return dispatchWorkerTask(created, agent, target);
  }

  async function tellWorkerTask(
    taskId: string,
    message: string,
  ): Promise<WorkerTaskDto> {
    const task = store.getWorkerTask(taskId);
    if (!task) {
      throw new Error(`Worker task not found: ${taskId}`);
    }
    if (!task.threadId) {
      throw new Error(`Worker task "${task.title}" has not started a thread yet.`);
    }
    await bb.sdk.threads.send({
      threadId: task.threadId,
      mode: "queue-if-active",
      input: [{ type: "text", text: message, mentions: [] }],
    });
    const updated = store.updateWorkerTask(task.id, { status: "running" });
    service.publishAll();
    return updated;
  }

  async function stopWorkerTask(taskId: string): Promise<WorkerTaskDto> {
    const task = store.getWorkerTask(taskId);
    if (!task) {
      throw new Error(`Worker task not found: ${taskId}`);
    }
    if (task.threadId) {
      await bb.sdk.threads.stop({ threadId: task.threadId }).catch(() => {});
    }
    const updated = store.updateWorkerTask(task.id, {
      status: "stopped",
      summary: task.summary ?? "Stopped by user or front desk.",
    });
    service.publishAll();
    await drainQueuedWorkers(task.agentId);
    return updated;
  }

  async function readWorkerTask(taskId: string): Promise<{
    task: WorkerTaskDto;
    outputExcerpt: string | null;
  }> {
    const task = store.getWorkerTask(taskId);
    if (!task) {
      throw new Error(`Worker task not found: ${taskId}`);
    }
    let outputExcerpt: string | null = null;
    if (task.threadId) {
      try {
        const res = await bb.sdk.threads.output({ threadId: task.threadId });
        if (res.output) {
          outputExcerpt = summarizeWorkerOutput(res.output, 4000);
        }
      } catch {
        outputExcerpt = null;
      }
    }
    return { task, outputExcerpt };
  }

  async function handleWorkerThreadIdle(
    threadId: string,
    lastAssistantText: string | null,
  ): Promise<boolean> {
    const task = store.findWorkerTaskByThreadId(threadId);
    if (!task) return false;
    if (
      task.status === "done" ||
      task.status === "stopped" ||
      task.status === "failed"
    ) {
      return true;
    }

    const summary = summarizeWorkerOutput(lastAssistantText);
    const updated = store.updateWorkerTask(task.id, {
      status: "done",
      summary,
    });

    const isQuietOkRoutine =
      updated.kind === "routine" &&
      !/\b(?:needs?\s+you|blocked|error|fail)\b|待你确认|需要你|失败/i.test(
        summary,
      ) &&
      store
        .listRoutines(task.agentId)
        .some(
          (r) =>
            r.quietWhenOk && updated.title === `Routine · ${r.title}`,
        );

    store.appendChatEntry({
      agentId: task.agentId,
      kind: "worker_result",
      senderLabel: task.title,
      body: summary,
      linkedThreadId: threadId,
      incrementUnread: !isQuietOkRoutine,
      payloadJson: JSON.stringify({
        taskId: updated.id,
        title: updated.title,
        kind: updated.kind,
        status: updated.status,
        providerId: updated.providerId,
        model: updated.model,
        threadId,
        quiet: isQuietOkRoutine,
      }),
    });

    const settings = store.getGlobalSettings();
    const agent = store.getAgentSummary(task.agentId);
    if (
      !isQuietOkRoutine &&
      agent?.rootThreadId &&
      !agent.paused &&
      !settings.globalPaused
    ) {
      await bb.sdk.threads
        .send({
          threadId: agent.rootThreadId,
          mode: "queue-if-active",
          input: [
            {
              type: "text",
              text: `[Concierge worker finished: ${updated.title} (${updated.id})]\n${summary}`,
              mentions: [],
            },
          ],
        })
        .catch(() => {});
    }

    service.publishAll();
    notifySettled(updated.id, true, summary);
    await drainQueuedWorkers(task.agentId);
    return true;
  }

  async function handleWorkerThreadFailed(
    threadId: string,
    errorText: string | null,
  ): Promise<boolean> {
    const task = store.findWorkerTaskByThreadId(threadId);
    if (!task) return false;

    const settings = store.getGlobalSettings();
    const agent = store.getAgentSummary(task.agentId);

    if (
      agent &&
      !agent.paused &&
      !settings.globalPaused &&
      isRateLimitOrQuotaError(errorText) &&
      !failedOverTasks.has(task.id) &&
      settings.fallbackChain.length > 0
    ) {
      const catalog = await service.listProvidersCatalog();
      const candidates = selectFallbackCandidates({
        currentProviderId: task.providerId ?? "",
        currentModel: task.model,
        fallbackChain: settings.fallbackChain,
        costGuardedProviders: settings.costGuardedProviders,
        catalog,
      });

      const candidate = candidates[0];
      if (candidate) {
        const target = await service.resolveDispatchTarget({
          taskKind: (task.kind as WorkerTaskKind) || "general",
          explicit: candidate,
          wantedPermission: task.permissionMode ?? "auto",
          catalogOverride: catalog,
        });
        if (target.ok) {
          failedOverTasks.add(task.id);
          const switched = await dispatchWorkerTask(task, agent, target);
          if (switched.status === "running") {
            store.appendChatEntry({
              agentId: task.agentId,
              kind: "system_notice",
              senderLabel: "Concierge",
              body: `Rate-limited on ${task.providerId ?? "provider"}/${task.model ?? "default"}; switched "${task.title}" to fallback ${switched.providerId}/${switched.model ?? "default"}.`,
              linkedThreadId: switched.threadId,
              incrementUnread: false,
            });
            service.publishAll();
          }
          return true;
        }
      }
    }

    const msg = errorText?.trim() || "Worker thread failed.";
    const failed = store.updateWorkerTask(task.id, {
      status: "failed",
      summary: msg,
    });
    store.appendChatEntry({
      agentId: task.agentId,
      kind: "worker_result",
      senderLabel: task.title,
      body: msg,
      linkedThreadId: threadId,
      incrementUnread: true,
      payloadJson: JSON.stringify({
        taskId: failed.id,
        title: failed.title,
        kind: failed.kind,
        status: failed.status,
        providerId: failed.providerId,
        model: failed.model,
        threadId,
      }),
    });
    service.publishAll();
    notifySettled(failed.id, false, msg);
    await drainQueuedWorkers(task.agentId);
    return true;
  }

  async function sweepStaleWorkers(
    maxIdleMs = 30 * 60 * 1000,
  ): Promise<number> {
    const stale = store.listStaleRunningWorkers(maxIdleMs);
    let reconciled = 0;
    for (const task of stale) {
      if (!task.threadId) continue;
      try {
        const thread = await bb.sdk.threads.get({ threadId: task.threadId });
        if (thread.status === "idle") {
          const out = await bb.sdk.threads
            .output({ threadId: task.threadId })
            .catch(() => ({ output: null }));
          await handleWorkerThreadIdle(task.threadId, out.output);
          reconciled += 1;
        } else if (thread.status === "error") {
          await handleWorkerThreadFailed(
            task.threadId,
            "Worker settled in error state (reconciled by watchdog).",
          );
          reconciled += 1;
        }
      } catch {
        store.updateWorkerTask(task.id, {
          status: "failed",
          summary: "Worker thread disappeared before reporting completion.",
        });
        await drainQueuedWorkers(task.agentId);
        reconciled += 1;
      }
    }
    if (reconciled > 0) {
      service.publishAll();
    }
    return reconciled;
  }

  return {
    onWorkerSettled,
    startWorkerTask,
    tellWorkerTask,
    stopWorkerTask,
    readWorkerTask,
    drainQueuedWorkers,
    handleWorkerThreadIdle,
    handleWorkerThreadFailed,
    sweepStaleWorkers,
  };
}

export type ConciergeOrchestrator = ReturnType<typeof createConciergeOrchestrator>;
