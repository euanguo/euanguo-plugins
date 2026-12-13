import type {
  BbPluginApi,
  MessageDispatchHookContext,
  MessageDispatchHookDecision,
} from "@get-bb/plugin-sdk";

type PendingInteraction = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["interactions"]["get"]>
>;
import {
  AUTONOMY_RANKS,
  checkAutonomyAdmission,
  evaluateCommandApproval,
} from "../lib/domain/autonomy-policy.ts";
import type { AgentSummaryDto, ApprovalRequestDto } from "../lib/schemas/concierge.ts";
import type { ConciergeService } from "./service.ts";
import type { ConciergeStore } from "./store.ts";

function summarizeInteractionSubject(interaction: PendingInteraction): {
  title: string;
  actionSummary: string;
  riskSummary: string;
  commandText: string | null;
} {
  const fallbackTitle =
    "title" in interaction ? String(interaction.title) : "Approve interaction";
  if (interaction.payload.kind !== "approval") {
    return {
      title: fallbackTitle,
      actionSummary: fallbackTitle,
      riskSummary: "Interactive prompt requested by thread.",
      commandText: null,
    };
  }
  const { subject, reason } = interaction.payload;
  switch (subject.kind) {
    case "command":
      return {
        title: `Run command: ${subject.command.slice(0, 72)}`,
        actionSummary: subject.command,
        riskSummary:
          reason ??
          (subject.cwd
            ? `Executes shell command inside ${subject.cwd}`
            : "Executes shell command on host"),
        commandText: subject.command,
      };
    case "file_change":
      return {
        title: "Approve file modification",
        actionSummary: subject.writeScope
          ? `Write files under: ${subject.writeScope}`
          : "Modify files in workspace",
        riskSummary: reason ?? "Modifies local files on disk",
        commandText: null,
      };
    case "permission_grant":
      return {
        title: `Grant permissions (${subject.toolName ?? "session"})`,
        actionSummary: `Tool: ${subject.toolName ?? "host permission grant"}`,
        riskSummary:
          reason ?? "Grants additional filesystem or network access",
        commandText: null,
      };
    case "tool_use":
      return {
        title: `Approve tool: ${subject.tool}`,
        actionSummary: subject.presentation?.detail || subject.tool,
        riskSummary: reason ?? `Executes tool "${subject.tool}"`,
        commandText: null,
      };
    case "plan":
      return {
        title: "Approve execution plan",
        actionSummary: subject.plan.slice(0, 400),
        riskSummary: reason ?? "Requires user confirmation of proposed plan",
        commandText: null,
      };
    default:
      return {
        title: fallbackTitle,
        actionSummary: fallbackTitle,
        riskSummary: reason ?? "Requires user confirmation",
        commandText: null,
      };
  }
}

export function createGovernanceService(args: {
  readonly bb: BbPluginApi;
  readonly store: ConciergeStore;
  readonly service: ConciergeService;
  readonly onApprovalDecided?: (
    approval: ApprovalRequestDto,
    choice: "approved" | "denied",
    note?: string | null,
  ) => void;
}) {
  const { bb, store, service, onApprovalDecided } = args;

  function resolveAgentForThread(threadId: string): AgentSummaryDto | null {
    const root = store.findAgentByRootThreadId(threadId);
    if (root) return root;
    const worker = store.findWorkerTaskByThreadId(threadId);
    if (worker) return store.getAgentSummary(worker.agentId);
    const exchange = store.findAgentExchangeByThreadId(threadId);
    if (exchange) return store.getAgentSummary(exchange.toAgentId);
    const channelProj = store.findChannelProjectionByThreadId(threadId);
    if (channelProj) return store.getAgentSummary(channelProj.agentId);
    return null;
  }

  function handleMessageDispatch(
    ctx: MessageDispatchHookContext,
  ): MessageDispatchHookDecision {
    const owningAgent = resolveAgentForThread(ctx.thread.id);
    const isConciergeThread =
      owningAgent !== null || ctx.originPluginId === "concierge";

    // Strictly zero intrusion on ordinary developer threads or unrelated plugins
    if (!isConciergeThread) {
      return { action: "proceed" };
    }

    // Never block direct manual user messages or in-turn steering; keep root agent status/timeline in sync
    if (ctx.attempt === "join-turn" || ctx.initiator === "user") {
      if (ctx.initiator === "user") {
        const rootAgent = store.findAgentByRootThreadId(ctx.thread.id);
        if (rootAgent) {
          const rawText =
            typeof ctx.input?.text === "string"
              ? ctx.input.text.trim()
              : Array.isArray(ctx.input?.blocks)
                ? ctx.input.blocks
                    .map((block) =>
                      block &&
                      typeof block === "object" &&
                      "text" in block &&
                      typeof block.text === "string"
                        ? block.text
                        : "",
                    )
                    .join("\n")
                    .trim()
                : "";
          const isInternalBackendNotice =
            rawText.startsWith("[Concierge ") ||
            rawText.startsWith("[Delegated Briefing:");
          const settings = store.getGlobalSettings();
          let changed = false;
          if (
            !isInternalBackendNotice &&
            (ctx.queuedMessages?.length ?? 0) === 0 &&
            rawText.length > 0 &&
            !store.hasRecentUserEntry(rootAgent.id, rawText, 5_000)
          ) {
            store.appendChatEntry({
              agentId: rootAgent.id,
              kind: "user",
              senderLabel: settings.ownerName.trim() || "You",
              body: rawText,
              linkedThreadId: ctx.thread.id,
              incrementUnread: false,
            });
            changed = true;
          }
          if (rootAgent.activity !== "working") {
            store.updateAgent(rootAgent.id, { activity: "working" });
            changed = true;
          }
          if (changed) {
            service.publishChat();
          }
        }
      }
      return { action: "proceed" };
    }

    const settings = store.getGlobalSettings();
    if (settings.globalPaused) {
      return {
        action: "wait",
        reason: "Concierge global emergency pause is active.",
        recheckAt: Date.now() + 10 * 60_000,
      };
    }

    if (owningAgent?.paused) {
      return {
        action: "wait",
        reason: `Concierge assistant "${owningAgent.name}" is paused.`,
        recheckAt: Date.now() + 10 * 60_000,
      };
    }

    if (owningAgent && ctx.initiator === "system") {
      return { action: "proceed" };
    }

    if (owningAgent) {
      const policy = store.getAutonomyPolicy(owningAgent.id);
      const runsToday = store.countTodayDecisions(owningAgent.id);
      const gate = checkAutonomyAdmission({
        level: owningAgent.autonomyLevel,
        requiredLevel: "L1",
        globalPaused: settings.globalPaused,
        agentPaused: owningAgent.paused,
        nowMs: Date.now(),
        timezone: settings.timezone,
        respectQuietHours: settings.respectQuietHours,
        quietStartMinute: settings.quietStartMinute,
        quietEndMinute: settings.quietEndMinute,
        runsToday,
        dailyBudget: policy.dailyBudgetOverride ?? settings.dailyAutonomyBudget,
      });

      if (!gate.allowed && gate.reason === "quiet_hours") {
        return {
          action: "wait",
          reason: "Concierge quiet hours active.",
          recheckAt: Date.now() + 15 * 60_000,
        };
      }
      if (!gate.allowed && gate.reason === "daily_budget_exhausted") {
        return {
          action: "wait",
          reason: "Concierge daily autonomy budget reached.",
          recheckAt: Date.now() + 60 * 60_000,
        };
      }
    }

    return { action: "proceed" };
  }

  async function handlePendingInteraction(input: {
    readonly threadId: string;
    readonly interaction: PendingInteraction;
  }): Promise<boolean> {
    const agent = resolveAgentForThread(input.threadId);
    if (!agent) {
      // Non-Concierge developer thread: leave completely untouched
      return false;
    }

    const { interaction } = input;
    if (interaction.payload.kind !== "approval") {
      return false;
    }
    if (store.findPendingApprovalByInteractionId(interaction.id)) {
      return true;
    }

    const settings = store.getGlobalSettings();
    const policy = store.getAutonomyPolicy(agent.id);
    const summary = summarizeInteractionSubject(interaction);

    let reviewerVerdict = `Reviewed against ${agent.autonomyLevel} autonomy rules.`;
    if (summary.commandText) {
      const evalRes = evaluateCommandApproval({
        command: summary.commandText,
        rules: {
          alwaysAllow: policy.alwaysAllow,
          denyUnlessAsked: policy.denyUnlessAsked,
          alwaysDeny: policy.alwaysDeny,
        },
        userExplicitlyAsked: false,
      });

      if (evalRes.verdict === "deny") {
        await bb.sdk.threads.interactions
          .resolve({
            threadId: input.threadId,
            interactionId: interaction.id,
            resolution: { decision: "deny" },
          })
          .catch(() => {});
        store.recordDecisionLog({
          agentId: agent.id,
          autonomyLevel: agent.autonomyLevel,
          outcome: "denied",
          title: summary.title,
          reason: `Auto-denied (${evalRes.reason})`,
        });
        service.publishAll();
        return true;
      }

      if (
        evalRes.verdict === "allow" &&
        AUTONOMY_RANKS[agent.autonomyLevel] >= AUTONOMY_RANKS.L2 &&
        !settings.globalPaused &&
        !agent.paused
      ) {
        await bb.sdk.threads.interactions
          .resolve({
            threadId: input.threadId,
            interactionId: interaction.id,
            resolution: { decision: "allow_once", grantedPermissions: null },
          })
          .catch(() => {});
        store.recordDecisionLog({
          agentId: agent.id,
          autonomyLevel: agent.autonomyLevel,
          outcome: "allowed",
          title: summary.title,
          reason: `Auto-allowed (${evalRes.reason})`,
        });
        service.publishAll();
        return true;
      }

      reviewerVerdict = `Requires human confirmation (${evalRes.reason})`;
    }

    const approval = store.createApprovalRequest({
      agentId: agent.id,
      threadId: input.threadId,
      interactionId: interaction.id,
      autonomyLevel: agent.autonomyLevel,
      title: summary.title,
      actionSummary: summary.actionSummary,
      riskSummary: summary.riskSummary,
      reviewerVerdict,
    });

    store.appendChatEntry({
      agentId: agent.id,
      kind: "approval_card",
      senderLabel: agent.name,
      body: approval.title,
      linkedThreadId: input.threadId,
      incrementUnread: true,
      payloadJson: JSON.stringify({ approvalId: approval.id }),
    });
    store.updateAgent(agent.id, { activity: "waiting" });
    service.publishAll();
    return true;
  }

  async function decideApprovalAndResolve(input: {
    approvalId: string;
    expectedRevision: number;
    choice: "approved" | "denied";
    note?: string | null;
  }) {
    const decided = store.decideApproval(input);

    if (decided.interactionId && decided.threadId) {
      await bb.sdk.threads.interactions
        .resolve({
          threadId: decided.threadId,
          interactionId: decided.interactionId,
          resolution:
            input.choice === "approved"
              ? { decision: "allow_once", grantedPermissions: null }
              : { decision: "deny" },
        })
        .catch(() => {});
    } else if (decided.threadId) {
      await bb.sdk.threads
        .send({
          threadId: decided.threadId,
          mode: "queue-if-active",
          input: [
            {
              type: "text",
              text: `[Concierge Approval ${input.choice}: ${decided.title}]${decided.decisionNote ? `\nNote: ${decided.decisionNote}` : ""}`,
              mentions: [],
            },
          ],
        })
        .catch(() => {});
    }

    const remainingPending = store
      .listApprovals("pending")
      .some((a) => a.agentId === decided.agentId);
    const agent = store.getAgentSummary(decided.agentId);
    if (agent && !remainingPending && agent.activity === "waiting") {
      store.updateAgent(agent.id, {
        activity: agent.paused ? "paused" : "idle",
      });
    }

    onApprovalDecided?.(decided, input.choice, input.note);
    service.publishAll();
    return decided;
  }

  function triggerDispatchRecheck(): void {
    void bb.experimental_hooks.recheck("message.dispatch").catch(() => {});
  }

  return {
    handleMessageDispatch,
    handlePendingInteraction,
    decideApprovalAndResolve,
    triggerDispatchRecheck,
  };
}

export type ConciergeGovernanceService = ReturnType<typeof createGovernanceService>;
