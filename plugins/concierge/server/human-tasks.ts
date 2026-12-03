import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { HumanTaskDto, HumanTaskStatus } from "../lib/schemas/concierge.ts";
import type { ConciergeOrchestrator } from "./orchestrator.ts";
import type { ConciergeService } from "./service.ts";
import type { ConciergeStore } from "./store.ts";

export function createHumanTaskService(args: {
  readonly bb: BbPluginApi;
  readonly store: ConciergeStore;
  readonly service: ConciergeService;
  readonly orchestrator: ConciergeOrchestrator;
}) {
  const { bb, store, service, orchestrator } = args;

  function inspectEnvVarReadiness(expectedEnvVars: readonly string[]): {
    present: string[];
    missing: string[];
  } {
    const present: string[] = [];
    const missing: string[] = [];
    for (const key of expectedEnvVars) {
      const name = key.trim();
      if (!name) continue;
      if (process.env[name]) {
        present.push(name);
      } else {
        missing.push(name);
      }
    }
    return { present, missing };
  }

  async function resolveHumanTaskWithHooks(input: {
    taskId: string;
    expectedRevision: number;
    status: HumanTaskStatus;
    snoozedUntil?: number | null;
    resolutionNote?: string | null;
  }): Promise<HumanTaskDto> {
    const updated = store.updateHumanTaskStatus(input);

    if (updated.status === "done") {
      const envCheck = inspectEnvVarReadiness(updated.expectedEnvVars);
      const agent = updated.agentId
        ? store.getAgentSummary(updated.agentId)
        : null;
      const targetThreadId = updated.threadId ?? agent?.rootThreadId ?? null;

      if (targetThreadId) {
        const envLine =
          updated.expectedEnvVars.length > 0
            ? `\nEnvironment check: present=[${envCheck.present.join(", ") || "none"}], missing=[${envCheck.missing.join(", ") || "none"}]`
            : "";
        const noteLine = updated.resolutionNote
          ? `\nUser note: ${updated.resolutionNote}`
          : "";
        await bb.sdk.threads
          .send({
            threadId: targetThreadId,
            mode: "queue-if-active",
            input: [
              {
                type: "text",
                text: `[Human Task resolved: ${updated.title} (${updated.id})]${noteLine}${envLine}\nYou may resume the blocked work.`,
                mentions: [],
              },
            ],
          })
          .catch(() => {});
      }

      if (updated.agentId) {
        store.appendChatEntry({
          agentId: updated.agentId,
          kind: "system_notice",
          senderLabel: "Concierge",
          body: `Human Task completed: "${updated.title}".`,
          linkedThreadId: targetThreadId,
          incrementUnread: false,
        });
      }
    } else if (updated.status === "delegated_to_agent") {
      const agent =
        (updated.agentId ? store.getAgentSummary(updated.agentId) : null) ??
        store.listAgents(false)[0] ??
        null;
      if (!agent) {
        throw new Error("No available Concierge assistant to delegate Human Task.");
      }

      const workerPrompt = [
        `The user asked you to try completing this Human Task autonomously if feasible: "${updated.title}"`,
        updated.stepsMarkdown ? `\nSteps:\n${updated.stepsMarkdown}` : "",
        updated.actionUrl ? `\nReference URL: ${updated.actionUrl}` : "",
        updated.agentCapabilityHint
          ? `\nHint: ${updated.agentCapabilityHint}`
          : "",
        "\nIMPORTANT: Never fabricate logins, payments, or legal consent. If genuine human intervention is still required, clearly explain why so the task can be returned to the human.",
      ]
        .filter(Boolean)
        .join("\n");

      try {
        const worker = await orchestrator.startWorkerTask({
          agentId: agent.id,
          title: `Attempt: ${updated.title}`,
          prompt: workerPrompt,
          kind: "general",
        });
        const linked = store.linkHumanTaskWorker(updated.id, worker.id);
        service.publishAll();
        return linked;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const returned = store.updateHumanTaskStatus({
          taskId: updated.id,
          expectedRevision: updated.revision,
          status: "returned",
          resolutionNote: `Could not delegate to worker: ${msg}`,
        });
        service.publishAll();
        return returned;
      }
    }

    service.publishAll();
    return updated;
  }

  function handleHumanTaskWorkerSettled(
    workerTaskId: string,
    succeeded: boolean,
    summary: string,
  ): void {
    const task = store.findHumanTaskByWorkerTaskId(workerTaskId);
    if (task?.status !== "delegated_to_agent") return;

    const note = summary.trim().slice(0, 800) || null;
    try {
      store.updateHumanTaskStatus({
        taskId: task.id,
        expectedRevision: task.revision,
        status: succeeded ? "done" : "returned",
        resolutionNote: note,
      });
      service.publishAll();
    } catch {
      // Ignore if concurrently modified by user
    }
  }

  return {
    resolveHumanTaskWithHooks,
    handleHumanTaskWorkerSettled,
  };
}

export type ConciergeHumanTaskService = ReturnType<typeof createHumanTaskService>;
