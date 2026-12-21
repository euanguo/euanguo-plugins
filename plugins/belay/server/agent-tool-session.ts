import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  BelayServiceError,
  type BelayServiceErrorCode,
  formatAciError,
  formatKv,
  type AciFormat,
} from "../belay-core/core/index.ts";
import type { DecisionRecord, SessionRecord } from "../belay-core/domain/index.ts";
import type { BelaySessionDetail } from "../lib/bb-domain.ts";
import {
  agentToolCaller,
  type BelayActionCaller,
  type BelayActionRuntime,
} from "./action-router.ts";
import {
  formatDecisionListAci,
  formatSessionDetailAci,
  formatSessionListAci,
  formatSkillsAci,
} from "./agent-format.ts";
import { assertCallerProjectAccess, belayPolicyError } from "./policy-guards.ts";
import { resolveImplicitTarget } from "./run-target.ts";
import { belaySessionToolSchema } from "./tool-schemas.ts";

export interface BelayToolRunContext {
  readonly threadId?: string | null;
  readonly projectId?: string | null;
}

export interface BelayToolRunInput {
  readonly projectId?: string | undefined;
  readonly repoPath?: string | undefined;
  readonly format?: AciFormat | undefined;
}

export interface BelayToolCallContext {
  readonly caller: BelayActionCaller;
  readonly target: {
    readonly projectId?: string;
    readonly hostId?: string;
    readonly environmentId?: string;
    readonly repoPath?: string;
  };
  readonly format: AciFormat;
}

export type BelayToolRunner = (
  ctx: BelayToolRunContext,
  input: BelayToolRunInput,
  fn: (args: BelayToolCallContext) => Promise<string>,
) => Promise<string>;

export function createBelayToolRunner(
  bb: BbPluginApi,
  runtime: BelayActionRuntime,
): BelayToolRunner {
  return async function runTool(ctx, input, fn) {
    try {
      if (ctx.threadId && runtime.metaStore.findRunningSeatByActorId(ctx.threadId) !== null) {
        throw new BelayServiceError(
          "ROLE_FORBIDDEN" as BelayServiceErrorCode,
          `Review seat thread "${ctx.threadId}" cannot invoke parent Belay tools; use belay_submit_review only.`,
        );
      }
      const caller = agentToolCaller(ctx);
      if (ctx.projectId && input.projectId && input.projectId !== ctx.projectId) {
        throw belayPolicyError(
          "CROSS_PROJECT_FORBIDDEN",
          `Cross-project access denied: caller belongs to "${ctx.projectId}", requested "${input.projectId}".`,
        );
      }
      const target = await resolveImplicitTarget(
        bb,
        ctx,
        { projectId: input.projectId, repoPath: input.repoPath },
        () => runtime.hosts.resolveDefaultHostId(),
      );
      await assertCallerProjectAccess(runtime, caller, {
        projectId: target.projectId,
        repoPath: input.repoPath,
      });
      return await fn({ caller, target, format: input.format ?? "concise" });
    } catch (err) {
      return formatAciError(err);
    }
  };
}

export function registerBelaySessionTool(
  bb: BbPluginApi,
  runtime: BelayActionRuntime,
  executeAction: (
    actionName: string,
    input: unknown,
    caller: BelayActionCaller,
  ) => Promise<unknown>,
  runTool: BelayToolRunner,
): void {
  bb.agents.registerTool({
    name: "belay_session",
    description:
      "Manage Belay verification sessions (init, status, list, resume, finish, decision_add, decision_list) and discover agentskills.io skills. Call resume or status first after /compact or restart.",
    parameters: belaySessionToolSchema,
    execute: (input, ctx) =>
      runTool(ctx, input, async ({ caller, target, format }) => {
        const fmt = { format, spillPort: runtime.spillPort };
        switch (input.action) {
          case "init": {
            if (!input.title) {
              return formatAciError(new Error("INVALID_INPUT: title is required when action='init'."));
            }
            const res = (await executeAction(
              "session.init",
              {
                title: input.title,
                ...(input.targetBranch ? { targetBranch: input.targetBranch } : {}),
                ...(input.baseSha ? { baseSha: input.baseSha } : {}),
                ...(input.playbookId ? { playbookId: input.playbookId } : {}),
                ...target,
                ...(ctx.threadId ? { threadId: ctx.threadId } : {}),
              },
              caller,
            )) as { session: SessionRecord };
            return formatKv([
              ["session", `${res.session.sessionId} [${res.session.status}]`],
              ["branch", `${res.session.targetBranch} base=${res.session.baseSha?.slice(0, 8) ?? "-"}`],
              ["next", "add scenarios via belay_verify(action='scenario_add')"],
            ]);
          }
          case "status": {
            const detail = (await executeAction(
              "session.status",
              {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
              },
              caller,
            )) as BelaySessionDetail;
            return formatSessionDetailAci(detail, fmt);
          }
          case "list": {
            const res = (await executeAction(
              "session.list",
              {
                ...(target.repoPath ? { repoPath: target.repoPath } : {}),
                ...(input.limit ? { limit: input.limit } : { limit: 20 }),
              },
              caller,
            )) as { sessions: SessionRecord[] };
            return formatSessionListAci(res.sessions, fmt);
          }
          case "finish": {
            if (!input.finishStatus) {
              return formatAciError(
                new Error("INVALID_INPUT: finishStatus is required when action='finish'."),
              );
            }
            const res = (await executeAction(
              "session.finish",
              {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
                status: input.finishStatus,
                ...(input.summary ? { summary: input.summary } : {}),
              },
              caller,
            )) as { session: SessionRecord; warnings: string[] };
            return formatKv([
              ["session", `${res.session.sessionId} [${res.session.status}]`],
              ["warnings", res.warnings.length > 0 ? res.warnings.join("; ") : undefined],
            ]);
          }
          case "resume": {
            const res = (await executeAction(
              "session.resume",
              {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
                ...(target.hostId ? { hostId: target.hostId } : {}),
                format: input.format ?? "concise",
              },
              caller,
            )) as { text: string };
            return res.text;
          }
          case "decision_add": {
            if (!input.decision) {
              return formatAciError(
                new Error("INVALID_INPUT: decision is required when action='decision_add'."),
              );
            }
            const res = (await executeAction(
              "decision.add",
              {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
                ...(target.hostId ? { hostId: target.hostId } : {}),
                decision: input.decision,
              },
              caller,
            )) as { decision: DecisionRecord; warning: string | null };
            return formatKv([
              ["decision", res.decision.decisionId],
              ["seq", res.decision.seq],
              ["outcome", res.decision.outcome],
              ["reversibility", res.decision.reversibility],
              ["warnings", res.warning ?? undefined],
            ]);
          }
          case "decision_list": {
            const res = (await executeAction(
              "decision.list",
              {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
                ...(input.decisionKind ? { kind: input.decisionKind } : {}),
                ...(input.decisionOutcome ? { outcome: input.decisionOutcome } : {}),
                ...(input.decisionReversibility
                  ? { reversibility: input.decisionReversibility }
                  : {}),
                ...(input.activeOnly !== undefined ? { activeOnly: input.activeOnly } : {}),
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
              },
              caller,
            )) as { decisions: DecisionRecord[] };
            return formatDecisionListAci(res.decisions, fmt);
          }
          case "skills": {
            const res = (await executeAction(
              "skills.list",
              {
                ...(input.includeGlobal !== undefined ? { includeGlobal: input.includeGlobal } : {}),
                ...target,
              },
              caller,
            )) as {
              skills: { name: string; source: string; frontmatter: { description: string } }[];
            };
            return formatSkillsAci(res.skills, fmt);
          }
        }
      }),
  });
}
