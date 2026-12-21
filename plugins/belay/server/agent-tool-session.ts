import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { formatAciError, formatKv, type AciFormat } from "../belay-core/core/index.ts";
import type { SessionRecord } from "../belay-core/domain/index.ts";
import type { BelaySessionDetail } from "../lib/bb-domain.ts";
import {
  agentToolCaller,
  type BelayActionCaller,
  type BelayActionRuntime,
} from "./action-router.ts";
import {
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
      "Manage Belay verification sessions (init, status, list, finish) and discover agentskills.io skills. Call status first after /compact or restart.",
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
