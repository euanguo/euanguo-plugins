import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  autonomyLevelSchema,
  humanTaskKindSchema,
} from "../lib/schemas/concierge.ts";
import type { ConciergeExchangeService } from "./exchange-service.ts";
import type { ConciergeOrchestrator } from "./orchestrator.ts";
import type { ConciergeService } from "./service.ts";
import type { ConciergeStore } from "./store.ts";

export const WORKER_TOOL_NAMES = [
  "concierge_human_task_create",
  "concierge_approval_request",
] as const;

export const FRONT_DESK_TOOL_NAMES = [
  "concierge_task_start",
  "concierge_task_tell",
  "concierge_task_stop",
  "concierge_task_read",
  "concierge_ask_agent",
  "concierge_remember",
  "concierge_human_task_create",
  "concierge_approval_request",
  "concierge_lesson_propose",
  "concierge_create_agent",
] as const;

function okResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errResult(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

function resolveCallingAgent(store: ConciergeStore, threadId: string) {
  const root = store.findAgentByRootThreadId(threadId);
  if (root) return { agent: root, taskId: null as string | null };

  const worker = store.findWorkerTaskByThreadId(threadId);
  if (worker) {
    const agent = store.getAgentSummary(worker.agentId);
    if (agent) return { agent, taskId: worker.id };
  }

  const exchange = store.findAgentExchangeByThreadId(threadId);
  if (exchange) {
    const agent = store.getAgentSummary(exchange.toAgentId);
    if (agent) return { agent, taskId: null as string | null };
  }

  const channelProj = store.findChannelProjectionByThreadId(threadId);
  if (channelProj) {
    const agent = store.getAgentSummary(channelProj.agentId);
    if (agent) return { agent, taskId: null as string | null };
  }

  return null;
}

export function registerConciergeTools(args: {
  readonly bb: BbPluginApi;
  readonly store: ConciergeStore;
  readonly service: ConciergeService;
  readonly orchestrator: ConciergeOrchestrator;
  readonly exchangeService: ConciergeExchangeService;
}): void {
  const { bb, store, service, orchestrator, exchangeService } = args;

  bb.agents.registerTool({
    name: "concierge_task_start",
    experimental_alwaysListed: true,
    description:
      "Delegate a background worker thread under this Concierge assistant (up to 3 concurrent; additional tasks queue cleanly).",
    parameters: z.object({
      title: z.string().min(1).max(120),
      prompt: z.string().min(1).max(20000),
      kind: z
        .enum(["general", "code", "research", "writing", "judge", "routine"])
        .optional(),
      providerId: z.string().min(1).optional(),
      model: z.string().min(1).optional(),
      reasoning: z.string().min(1).optional(),
      cwd: z.string().min(1).optional(),
    }),
    execute: async (params, ctx) => {
      const caller = resolveCallingAgent(store, ctx.threadId);
      if (!caller) {
        return errResult("concierge_task_start is only available inside Concierge threads.");
      }
      try {
        const task = await orchestrator.startWorkerTask({
          agentId: caller.agent.id,
          title: params.title,
          prompt: params.prompt,
          kind: params.kind,
          providerId: params.providerId,
          model: params.model,
          reasoning: params.reasoning,
          cwd: params.cwd,
        });
        return okResult({
          taskId: task.id,
          status: task.status,
          providerId: task.providerId,
          model: task.model,
          threadId: task.threadId,
        });
      } catch (err) {
        return errResult(err);
      }
    },
  });

  bb.agents.registerTool({
    name: "concierge_task_tell",
    description: "Send follow-up instructions to a running background worker task.",
    parameters: z.object({
      taskId: z.string().min(1),
      message: z.string().min(1).max(20000),
    }),
    execute: async (params, ctx) => {
      const caller = resolveCallingAgent(store, ctx.threadId);
      if (!caller) {
        return errResult("concierge_task_tell is only available inside Concierge threads.");
      }
      try {
        const existing = store.getWorkerTask(params.taskId);
        if (!existing || existing.agentId !== caller.agent.id) {
          return errResult(`Worker task not found for this assistant: ${params.taskId}`);
        }
        const updated = await orchestrator.tellWorkerTask(params.taskId, params.message);
        return okResult({
          taskId: updated.id,
          status: updated.status,
          threadId: updated.threadId,
        });
      } catch (err) {
        return errResult(err);
      }
    },
  });

  bb.agents.registerTool({
    name: "concierge_task_stop",
    description: "Stop a background worker task and promote the next queued task if any.",
    parameters: z.object({
      taskId: z.string().min(1),
    }),
    execute: async (params, ctx) => {
      const caller = resolveCallingAgent(store, ctx.threadId);
      if (!caller) {
        return errResult("concierge_task_stop is only available inside Concierge threads.");
      }
      try {
        const existing = store.getWorkerTask(params.taskId);
        if (!existing || existing.agentId !== caller.agent.id) {
          return errResult(`Worker task not found for this assistant: ${params.taskId}`);
        }
        const stopped = await orchestrator.stopWorkerTask(params.taskId);
        return okResult({
          taskId: stopped.id,
          status: stopped.status,
        });
      } catch (err) {
        return errResult(err);
      }
    },
  });

  bb.agents.registerTool({
    name: "concierge_task_read",
    experimental_alwaysListed: true,
    description:
      "Read live status and latest output of one worker task, or list recent worker tasks for this assistant.",
    parameters: z.object({
      taskId: z.string().min(1).optional(),
    }),
    execute: async (params, ctx) => {
      const caller = resolveCallingAgent(store, ctx.threadId);
      if (!caller) {
        return errResult("concierge_task_read is only available inside Concierge threads.");
      }
      try {
        if (!params.taskId) {
          const tasks = store.listWorkerTasks(caller.agent.id).slice(0, 15);
          return okResult({
            tasks: tasks.map((t) => ({
              taskId: t.id,
              title: t.title,
              kind: t.kind,
              status: t.status,
              providerId: t.providerId,
              model: t.model,
              summary: t.summary,
              threadId: t.threadId,
            })),
          });
        }
        const existing = store.getWorkerTask(params.taskId);
        if (!existing || existing.agentId !== caller.agent.id) {
          return errResult(`Worker task not found for this assistant: ${params.taskId}`);
        }
        const detail = await orchestrator.readWorkerTask(params.taskId);
        return okResult(detail);
      } catch (err) {
        return errResult(err);
      }
    },
  });

  bb.agents.registerTool({
    name: "concierge_ask_agent",
    description:
      "Ask another Concierge assistant a bounded question (depth <= 3, pair rate limited, taint propagated; escalates cleanly to human when limits are hit).",
    parameters: z.object({
      toAgent: z.string().min(1),
      question: z.string().min(1).max(10000),
      tainted: z.boolean().optional(),
    }),
    execute: async (params, ctx) => {
      const caller = resolveCallingAgent(store, ctx.threadId);
      if (!caller) {
        return errResult("concierge_ask_agent is only available inside Concierge threads.");
      }
      try {
        const res = await exchangeService.askPeerAgent({
          fromAgentId: caller.agent.id,
          toAgentIdentifier: params.toAgent,
          question: params.question,
          callerTainted: params.tainted,
        });
        return okResult({
          exchangeId: res.exchange.id,
          status: res.exchange.status,
          depth: res.exchange.depth,
          tainted: res.exchange.tainted,
          escalated: res.escalated,
          reason: res.reason,
        });
      } catch (err) {
        return errResult(err);
      }
    },
  });

  bb.agents.registerTool({
    name: "concierge_remember",
    description:
      "Save or update a curated memory block for this assistant (max 32 blocks, 500 chars each; refuses API keys, passwords, and payment card numbers).",
    parameters: z.object({
      key: z.string().max(60).optional(),
      title: z.string().min(1).max(80),
      body: z.string().min(1).max(500),
      pinned: z.boolean().optional(),
    }),
    execute: (params, ctx) => {
      const caller = resolveCallingAgent(store, ctx.threadId);
      if (!caller) {
        return errResult("concierge_remember is only available inside Concierge threads.");
      }
      try {
        const block = store.upsertMemoryBlock({
          agentId: caller.agent.id,
          key: params.key,
          title: params.title,
          body: params.body,
          pinned: params.pinned,
          source: "assistant",
        });
        service.publishChat();
        return okResult({
          id: block.id,
          key: block.key,
          localOnly: block.localOnly,
          revision: block.revision,
        });
      } catch (err) {
        return errResult(err);
      }
    },
  });

  bb.agents.registerTool({
    name: "concierge_human_task_create",
    experimental_alwaysListed: true,
    description:
      "Create an actionable Human Task on Today (and inline chat card) when a step requires human login, payment, consent, physical action, or configuring local environment variable names (never store secret values).",
    parameters: z.object({
      kind: humanTaskKindSchema,
      title: z.string().min(1).max(160),
      blocking: z.boolean().optional(),
      stepsMarkdown: z.string().max(4000).optional(),
      actionUrl: z.string().max(500).optional(),
      expectedEnvVars: z.array(z.string()).optional(),
      agentCapabilityHint: z.string().max(300).optional(),
    }),
    execute: (params, ctx) => {
      const caller = resolveCallingAgent(store, ctx.threadId);
      if (!caller) {
        return errResult("concierge_human_task_create is only available inside Concierge threads.");
      }
      try {
        const task = store.createHumanTask({
          agentId: caller.agent.id,
          threadId: ctx.threadId,
          kind: params.kind,
          blocking: params.blocking,
          title: params.title,
          stepsMarkdown: params.stepsMarkdown,
          actionUrl: params.actionUrl,
          expectedEnvVars: params.expectedEnvVars,
          agentCapabilityHint: params.agentCapabilityHint,
        });
        store.appendChatEntry({
          agentId: caller.agent.id,
          kind: "human_task_card",
          senderLabel: caller.agent.name,
          body: task.title,
          linkedThreadId: ctx.threadId,
          incrementUnread: true,
          payloadJson: JSON.stringify({ taskId: task.id }),
        });
        service.publishAll();
        return okResult({
          taskId: task.id,
          status: task.status,
          blocking: task.blocking,
        });
      } catch (err) {
        return errResult(err);
      }
    },
  });

  bb.agents.registerTool({
    name: "concierge_approval_request",
    experimental_alwaysListed: true,
    description:
      "Request explicit human approval before performing an external write, outward communication, destructive delete, or L2/L3 action.",
    parameters: z.object({
      title: z.string().min(1).max(160),
      actionSummary: z.string().min(1).max(1000),
      riskSummary: z.string().min(1).max(1000),
      autonomyLevel: autonomyLevelSchema.optional(),
      taskId: z.string().optional(),
    }),
    execute: (params, ctx) => {
      const caller = resolveCallingAgent(store, ctx.threadId);
      if (!caller) {
        return errResult("concierge_approval_request is only available inside Concierge threads.");
      }
      try {
        const approval = store.createApprovalRequest({
          agentId: caller.agent.id,
          taskId: params.taskId ?? caller.taskId,
          threadId: ctx.threadId,
          autonomyLevel: params.autonomyLevel ?? caller.agent.autonomyLevel,
          title: params.title,
          actionSummary: params.actionSummary,
          riskSummary: params.riskSummary,
        });
        store.appendChatEntry({
          agentId: caller.agent.id,
          kind: "approval_card",
          senderLabel: caller.agent.name,
          body: approval.title,
          linkedThreadId: ctx.threadId,
          incrementUnread: true,
          payloadJson: JSON.stringify({ approvalId: approval.id }),
        });
        store.updateAgent(caller.agent.id, { activity: "waiting" });
        service.publishAll();
        return okResult({
          approvalId: approval.id,
          status: approval.status,
          expiresAt: approval.expiresAt,
        });
      } catch (err) {
        return errResult(err);
      }
    },
  });

  bb.agents.registerTool({
    name: "concierge_lesson_propose",
    description:
      "Draft a pending self-improvement lesson (Soul rule or Memory block) for human review with Diff preview. Never auto-applies.",
    parameters: z.object({
      targetKind: z.enum(["soul_append", "memory_block"]).default("soul_append"),
      title: z.string().min(1).max(120),
      rationale: z.string().min(1).max(600),
      proposedContent: z.string().min(1).max(2000),
    }),
    execute: (params, ctx) => {
      const caller = resolveCallingAgent(store, ctx.threadId);
      if (!caller) {
        return errResult("concierge_lesson_propose is only available inside Concierge threads.");
      }
      try {
        const proposal = store.createLessonProposal({
          agentId: caller.agent.id,
          sourceKind: "worker_review",
          targetKind: params.targetKind,
          title: params.title,
          rationale: params.rationale,
          proposedContent: params.proposedContent,
        });
        service.publishAll();
        return okResult({
          proposalId: proposal.id,
          status: proposal.status,
          targetKind: proposal.targetKind,
        });
      } catch (err) {
        return errResult(err);
      }
    },
  });

  bb.agents.registerTool({
    name: "concierge_create_agent",
    description:
      "Create a new Concierge personal assistant with a Soul, optional model routing, and starter memories. Use when the user asks you to add or hire a new assistant.",
    parameters: z.object({
      name: z.string().min(1).max(60),
      roleTitle: z.string().min(1).max(120),
      instructions: z.string().min(1).max(16000),
      autonomyLevel: autonomyLevelSchema.optional(),
      hostId: z.string().nullable().optional(),
      frontDeskProvider: z.string().nullable().optional(),
      frontDeskModel: z.string().nullable().optional(),
      frontDeskReasoning: z.string().nullable().optional(),
      workerProvider: z.string().nullable().optional(),
      workerModel: z.string().nullable().optional(),
      workerReasoning: z.string().nullable().optional(),
      templateId: z.string().optional(),
      avatarEmoji: z.string().max(16).optional(),
      avatarColor: z.string().max(32).optional(),
      starterMemories: z
        .array(
          z.object({
            key: z.string().min(1).max(60),
            title: z.string().min(1).max(80),
            body: z.string().min(1).max(500),
            pinned: z.boolean().optional(),
          }),
        )
        .optional(),
    }),
    execute: (params, ctx) => {
      const root = store.findAgentByRootThreadId(ctx.threadId);
      if (!root) {
        return errResult(
          "concierge_create_agent is only available from an assistant front desk.",
        );
      }
      try {
        const created = store.createAgent({
          name: params.name,
          roleTitle: params.roleTitle,
          instructions: params.instructions,
          autonomyLevel: params.autonomyLevel,
          hostId: params.hostId ?? null,
          frontDeskProvider: params.frontDeskProvider ?? null,
          frontDeskModel: params.frontDeskModel ?? null,
          frontDeskReasoning: params.frontDeskReasoning ?? null,
          workerProvider: params.workerProvider ?? null,
          workerModel: params.workerModel ?? null,
          workerReasoning: params.workerReasoning ?? null,
          templateId: params.templateId,
          avatarEmoji: params.avatarEmoji,
          avatarColor: params.avatarColor,
        });
        for (const mem of params.starterMemories ?? []) {
          try {
            store.upsertMemoryBlock({
              agentId: created.id,
              key: mem.key,
              title: mem.title,
              body: mem.body,
              pinned: mem.pinned ?? true,
              source: "assistant",
            });
          } catch {
            // Skip duplicate or sensitive starter memory.
          }
        }
        service.publishAll();
        return okResult({
          agentId: created.id,
          name: created.name,
          roleTitle: created.roleTitle,
          autonomyLevel: created.autonomyLevel,
        });
      } catch (err) {
        return errResult(err);
      }
    },
  });
}
