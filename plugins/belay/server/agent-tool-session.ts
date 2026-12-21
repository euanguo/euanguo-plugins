import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  BelayServiceError,
  type BelayServiceErrorCode,
  formatAciError,
  formatKv,
  getBelayToolActionUsage,
  type AciFormat,
} from "../belay-core/core/index.ts";
import type { DecisionRecord, SessionRecord } from "../belay-core/domain/index.ts";
import type { z } from "zod";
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
import { pickRpcTarget, resolveImplicitTarget, type BelayRpcTarget } from "./run-target.ts";
import { belaySessionToolSchema } from "./tool-schemas.ts";

export interface BelayToolRunContext {
  readonly threadId?: string | null;
  readonly projectId?: string | null;
}

export interface BelayToolCallContext {
  readonly caller: BelayActionCaller;
  /** Strict-RPC-safe target: `baseBranch` is structurally excluded (see `pickRpcTarget`). */
  readonly target: BelayRpcTarget;
  readonly format: AciFormat;
  /** Thread environment base branch, read only by `belay_session(init)` as a default. */
  readonly threadBaseBranch?: string | undefined;
}

/**
 * Every 4+1 tool wrapper parses its own raw input so a directly-invoked tool (CLI, tests, or a
 * host that skips SDK pre-validation) still fails with a self-healing `error: INVALID_INPUT` +
 * exactly one `usage:` line instead of a raw Zod throw.
 */
export type BelayToolRunner = <S extends z.ZodType>(
  toolName: string,
  schema: S,
  ctx: BelayToolRunContext,
  rawInput: unknown,
  fn: (args: BelayToolCallContext & { readonly input: z.output<S> }) => Promise<string>,
) => Promise<string>;

function readRawAction(rawInput: unknown): string | undefined {
  if (typeof rawInput !== "object" || rawInput === null) return undefined;
  const action = (rawInput as { readonly action?: unknown }).action;
  return typeof action === "string" && action.trim().length > 0 ? action.trim() : undefined;
}

export function createBelayToolRunner(
  bb: BbPluginApi,
  runtime: BelayActionRuntime,
): BelayToolRunner {
  return async function runTool(toolName, schema, ctx, rawInput, fn) {
    const usage = () => getBelayToolActionUsage(toolName, readRawAction(rawInput));
    try {
      if (ctx.threadId && runtime.metaStore.findRunningSeatByActorId(ctx.threadId) !== null) {
        throw new BelayServiceError(
          "ROLE_FORBIDDEN" as BelayServiceErrorCode,
          `Review seat thread "${ctx.threadId}" cannot invoke parent Belay tools; use belay_submit_review only.`,
        );
      }
      const parsed = schema.safeParse(rawInput ?? {});
      if (!parsed.success) return formatAciError(parsed.error, usage());
      const record = parsed.data as Record<string, unknown>;
      const inputProjectId = typeof record["projectId"] === "string" ? record["projectId"] : undefined;
      const inputRepoPath = typeof record["repoPath"] === "string" ? record["repoPath"] : undefined;
      const caller = agentToolCaller(ctx);
      if (ctx.projectId && inputProjectId && inputProjectId !== ctx.projectId) {
        throw belayPolicyError(
          "CROSS_PROJECT_FORBIDDEN",
          `Cross-project access denied: caller belongs to "${ctx.projectId}", requested "${inputProjectId}".`,
        );
      }
      const resolved = await resolveImplicitTarget(
        bb,
        ctx,
        { projectId: inputProjectId, repoPath: inputRepoPath },
        () => runtime.hosts.resolveDefaultHostId(),
      );
      // Strict RPC inputs only accept `projectId|hostId|environmentId|repoPath`; `baseBranch`
      // must never travel with a `...target` spread.
      const target = pickRpcTarget(resolved);
      await assertCallerProjectAccess(runtime, caller, {
        projectId: target.projectId,
        repoPath: inputRepoPath,
      });
      return await fn({
        caller,
        target,
        format: record["format"] === "detailed" ? "detailed" : "concise",
        ...(resolved.baseBranch !== undefined ? { threadBaseBranch: resolved.baseBranch } : {}),
        input: parsed.data as z.output<typeof schema>,
      });
    } catch (err) {
      return formatAciError(err, usage());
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
    execute: (rawInput, ctx) =>
      runTool("belay_session", belaySessionToolSchema, ctx, rawInput, async ({ input, caller, target, format, threadBaseBranch }) => {
        const fmt = { format, spillPort: runtime.spillPort };
        switch (input.action) {
          case "init": {
            if (!input.title) {
              throw new BelayServiceError("INVALID_INPUT", "title is required when action='init'.");
            }
            const res = (await executeAction(
              "session.init",
              {
                title: input.title,
                ...(input.targetBranch ?? threadBaseBranch
                  ? { targetBranch: input.targetBranch ?? threadBaseBranch }
                  : {}),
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
            if (!input.status) {
              throw new BelayServiceError(
                "INVALID_INPUT",
                "status is required when action='finish'.",
              );
            }
            const res = (await executeAction(
              "session.finish",
              {
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
                status: input.status,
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
                ...(input.minBlockingSeverity
                  ? { minBlockingSeverity: input.minBlockingSeverity }
                  : {}),
              },
              caller,
            )) as { text: string };
            return res.text;
          }
          case "decision_add": {
            if (!input.decision) {
              throw new BelayServiceError(
                "INVALID_INPUT",
                "decision is required when action='decision_add'.",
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
                ...(input.kind ?? input.decisionKind
                  ? { kind: input.kind ?? input.decisionKind }
                  : {}),
                ...(input.outcome ?? input.decisionOutcome
                  ? { outcome: input.outcome ?? input.decisionOutcome }
                  : {}),
                ...(input.reversibility ?? input.decisionReversibility
                  ? { reversibility: input.reversibility ?? input.decisionReversibility }
                  : {}),
                ...(input.onlyActive ?? input.activeOnly !== undefined
                  ? { activeOnly: input.onlyActive ?? input.activeOnly }
                  : {}),
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
              },
              caller,
            )) as { decisions: DecisionRecord[] };
            return formatDecisionListAci(res.decisions, fmt);
          }
          case "skills": {
            if (input.op === "audit") {
              if (!input.dirPath) {
                throw new BelayServiceError(
                  "INVALID_INPUT",
                  "dirPath is required when action='skills' and op='audit'.",
                );
              }
              const audited = (await executeAction(
                "skills.audit",
                { dirPath: input.dirPath, ...target },
                caller,
              )) as {
                findings: Array<{
                  severity: string;
                  ruleId: string;
                  path: string;
                  detail: string;
                }>;
              };
              const blocking = audited.findings.filter((f) => f.severity !== "info");
              return formatKv([
                ["skillsAudit", `${audited.findings.length} finding(s)`],
                ["blocking", blocking.length],
                ["worst", blocking[0] ? `${blocking[0].ruleId}:${blocking[0].path}` : undefined],
              ]);
            }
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
