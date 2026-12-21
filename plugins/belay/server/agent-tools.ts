import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type ExperimentalPluginRpcCaller,
} from "@get-bb/plugin-sdk";
import {
  BelayServiceError,
  formatAciError,
  formatKv,
  type AciFormat,
} from "../belay-core/core/index.ts";
import type { AcceptanceScenario, SessionRecord } from "../belay-core/domain/index.ts";
import type { BelaySessionDetail } from "../lib/bb-domain.ts";
import {
  BELAY_ACTION_NAMES,
  belayRpcContract,
  toBelayRpcMethodName,
  type BelayActionName,
} from "../lib/rpc-contracts.ts";
import {
  agentToolCaller,
  uiRpcCaller,
  type BelayActionCaller,
  type BelayActionRuntime,
} from "./action-router.ts";
import {
  formatGateLedgerAci,
  formatScenariosAci,
  formatSessionDetailAci,
  formatSessionListAci,
  formatSkillsAci,
} from "./agent-format.ts";
import {
  executeBelayReviewTool,
  executeBelayWorkspaceTool,
} from "./agent-tool-workspace.ts";
import { assertCallerProjectAccess, belayPolicyError } from "./policy-guards.ts";
import { resolveImplicitTarget } from "./run-target.ts";
import {
  belayReviewToolSchema,
  belaySessionToolSchema,
  belaySubmitReviewToolSchema,
  belayVerifyToolSchema,
  belayWorkspaceToolSchema,
} from "./tool-schemas.ts";

/**
 * Registers Belay's UI RPC contract (`belay.*`) and 4+1 ACI-compliant Agent Tools:
 *   Parent/regular threads: `belay_session`, `belay_verify`, `belay_review`, `belay_workspace`
 *   Active review seats ONLY: `belay_submit_review`
 */
export const BELAY_PARENT_TOOLS = [
  "belay_session",
  "belay_verify",
  "belay_review",
  "belay_workspace",
] as const;

export const BELAY_SEAT_TOOLS = ["belay_submit_review"] as const;

export interface BelayExecutorDeps {
  readonly runtime: BelayActionRuntime;
  readonly executeAction: (
    actionName: string,
    input: unknown,
    caller: BelayActionCaller,
  ) => Promise<unknown>;
  readonly submitSeatFromTool: (
    callerThreadId: string,
    input: {
      readonly roundId: string;
      readonly seatKey: string;
      readonly verdict: "pass" | "fail";
      readonly summary: string;
      readonly findings: readonly unknown[];
      readonly closures: readonly unknown[];
    },
  ) => Promise<{
    readonly roundId: string;
    readonly seatKey: string;
    readonly roundStatus: string;
    readonly openBlocking: number;
    readonly warnings: readonly string[];
  }>;
}

const FORBIDDEN_ERROR_CODES = new Set([
  "AUTHORITY_REQUIRED",
  "CROSS_PROJECT_FORBIDDEN",
  "ROLE_FORBIDDEN",
  "POLICY_VIOLATION",
  "READONLY_VIOLATION",
]);

function toRpcRefusalCode(code: string): experimental_PluginRpcRefusal["code"] {
  if (code === "NOT_FOUND" || code === "NO_SESSION" || code.endsWith("_NOT_FOUND")) {
    return "not_found";
  }
  if (FORBIDDEN_ERROR_CODES.has(code)) return "forbidden";
  if (code === "INVALID_INPUT" || code === "VALIDATION_ERROR") return "invalid";
  return "conflict";
}

export function createBelaySurfaceRegistrar(deps: BelayExecutorDeps) {
  const { runtime, executeAction } = deps;

  function registerRpc(bb: BbPluginApi): void {
    const handlers = Object.fromEntries(
      BELAY_ACTION_NAMES.map((name: BelayActionName) => [
        toBelayRpcMethodName(name),
        async (
          input: unknown,
          ctx?: { readonly experimental_caller?: ExperimentalPluginRpcCaller },
        ) => {
          // BB SDK's ExperimentalPluginRpcCaller is a discriminated union object:
          // `{ kind: "client" }` covers app UI, CLI, and direct clients; `{ kind: "plugin", pluginId }`
          // covers plugin-to-plugin callRpc. Structural omission from server/tool-schemas.ts and
          // server/cli-register.ts remains the primary agent/CLI vs UI isolation boundary.
          const isClientCaller = ctx?.experimental_caller?.kind === "client";
          try {
            return await executeAction(name, input, uiRpcCaller(isClientCaller));
          } catch (err) {
            if (err instanceof BelayServiceError && (err.code as string) !== "HOST_ERROR") {
              throw new experimental_PluginRpcRefusal({
                code: toRpcRefusalCode(err.code),
                message: err.message,
              });
            }
            throw err;
          }
        },
      ]),
    );
    bb.rpc.register(belayRpcContract as never, handlers as never);
  }

  function registerTools(bb: BbPluginApi): void {
    async function runTool(
      ctx: { readonly threadId?: string | null; readonly projectId?: string | null },
      input: {
        readonly projectId?: string | undefined;
        readonly repoPath?: string | undefined;
        readonly format?: AciFormat | undefined;
      },
      fn: (args: {
        readonly caller: BelayActionCaller;
        readonly target: {
          readonly projectId?: string;
          readonly hostId?: string;
          readonly environmentId?: string;
          readonly repoPath?: string;
        };
        readonly format: AciFormat;
      }) => Promise<string>,
    ): Promise<string> {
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
    }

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

    bb.agents.registerTool({
      name: "belay_verify",
      description:
        "Inspect Belay audit status, run host-verified gates, manage flat PASS/FAIL/BLOCKED acceptance scenarios, and verify registered producers or signed receipts.",
      parameters: belayVerifyToolSchema,
      execute: (input, ctx) =>
        runTool(ctx, input, async ({ caller, target, format }) => {
          const fmt = { format, spillPort: runtime.spillPort };
          switch (input.action) {
            case "audit": {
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
            case "gate_run": {
              if (!input.tier) {
                return formatAciError(new Error("INVALID_INPUT: tier is required for gate_run."));
              }
              const res = (await executeAction(
                "gate.run",
                {
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  tier: input.tier,
                  ...(input.waitSec !== undefined ? { waitSec: input.waitSec } : {}),
                  ...(input.force !== undefined ? { force: input.force } : {}),
                  ...target,
                },
                caller,
              )) as { ledger: Parameters<typeof formatGateLedgerAci>[0]; reused: boolean };
              return formatGateLedgerAci(res.ledger, res.reused, fmt);
            }
            case "gate_status": {
              const detail = (await executeAction(
                "session.status",
                {
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
                },
                caller,
              )) as BelaySessionDetail;
              const ledger = input.ledgerId
                ? detail.gateLedgers.find((g) => g.ledgerId === input.ledgerId)
                : detail.gateLedgers[0];
              if (!ledger) return "gates(0): none recorded";
              return formatGateLedgerAci(ledger, false, fmt);
            }
            case "gate_cancel": {
              if (!input.ledgerId) {
                return formatAciError(new Error("INVALID_INPUT: ledgerId is required for gate_cancel."));
              }
              const res = (await executeAction(
                "gate.cancel",
                {
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  ledgerId: input.ledgerId,
                  ...target,
                },
                caller,
              )) as { ledger: Parameters<typeof formatGateLedgerAci>[0] };
              return formatGateLedgerAci(res.ledger, false, fmt);
            }
            case "scenario_add": {
              if (!input.scenarioId || !input.title || !input.expectedProducer || !input.requiredChecks) {
                return formatAciError(
                  new Error("INVALID_INPUT: scenarioId, title, expectedProducer, and requiredChecks are required."),
                );
              }
              const res = (await executeAction(
                "scenario.add",
                {
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  scenarioId: input.scenarioId,
                  title: input.title,
                  expectedProducer: input.expectedProducer,
                  requiredChecks: input.requiredChecks,
                  ...target,
                },
                caller,
              )) as { scenario: AcceptanceScenario };
              return formatKv([
                ["scenario", `${res.scenario.scenarioId} [${res.scenario.verdict}]`],
                ["producer", res.scenario.expectedProducer],
              ]);
            }
            case "scenario_list": {
              const detail = (await executeAction(
                "session.status",
                {
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
                },
                caller,
              )) as BelaySessionDetail;
              return formatScenariosAci(detail.scenarios, fmt);
            }
            case "accept_run": {
              if (!input.scenarioId) {
                return formatAciError(new Error("INVALID_INPUT: scenarioId is required for accept_run."));
              }
              const res = (await executeAction(
                "accept.run",
                {
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  scenarioId: input.scenarioId,
                  ...(input.producerId ? { producerId: input.producerId } : {}),
                  ...(input.artifactPath ? { artifactPath: input.artifactPath } : {}),
                  ...target,
                },
                caller,
              )) as { verdict: string; reasons: string[]; receiptDigest: string | null; drifted: boolean };
              return formatKv([
                ["verdict", res.verdict],
                ["scenario", input.scenarioId],
                ["receipt", res.receiptDigest ? res.receiptDigest.slice(0, 12) : "none"],
                ["drifted", res.drifted],
                ["reasons", res.reasons.length > 0 ? res.reasons.join(", ") : undefined],
              ]);
            }
            case "accept_verify": {
              if (!input.scenarioId || !input.receiptPath) {
                return formatAciError(
                  new Error("INVALID_INPUT: scenarioId and receiptPath are required for accept_verify."),
                );
              }
              const res = (await executeAction(
                "accept.verify",
                {
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  scenarioId: input.scenarioId,
                  receiptPath: input.receiptPath,
                  ...(input.artifactPath ? { artifactPath: input.artifactPath } : {}),
                  ...target,
                },
                caller,
              )) as { verdict: string; signatureValid: boolean; reasons: string[]; receiptDigest: string };
              return formatKv([
                ["verdict", res.verdict],
                ["signatureValid", res.signatureValid],
                ["receipt", res.receiptDigest.slice(0, 12)],
                ["reasons", res.reasons.length > 0 ? res.reasons.join(", ") : undefined],
              ]);
            }
          }
        }),
    });

    bb.agents.registerTool({
      name: "belay_review",
      description:
        "Start isolated blind review rounds, check seat status, inspect findings, or file one evidence-backed dispute. Waiving P0/P1 findings is UI-only.",
      parameters: belayReviewToolSchema,
      execute: (input, ctx) =>
        runTool(ctx, input, (callCtx) => executeBelayReviewTool(input, { runtime, executeAction, ...callCtx })),
    });

    bb.agents.registerTool({
      name: "belay_workspace",
      description:
        "Inspect workspace fingerprints, save checkpoints/rollbacks, manage slice worktrees, perform guarded local commits (no push), and track branch debt.",
      parameters: belayWorkspaceToolSchema,
      execute: (input, ctx) =>
        runTool(ctx, input, (callCtx) => executeBelayWorkspaceTool(input, { runtime, executeAction, ...callCtx })),
    });

    bb.agents.registerTool({
      name: "belay_submit_review",
      description:
        "Submit a blind-review verdict with findings and explicit closures. Available exclusively to active Belay review seat threads.",
      parameters: belaySubmitReviewToolSchema,
      execute: async (input, ctx) => {
        try {
          const res = await deps.submitSeatFromTool(ctx.threadId ?? "", {
            roundId: input.roundId,
            seatKey: input.seatKey,
            verdict: input.verdict,
            summary: input.summary,
            findings: input.findings,
            closures: input.closures,
          });
          return formatKv([
            ["submitted", `${res.roundId}/${res.seatKey}`],
            ["roundStatus", res.roundStatus],
            ["openBlocking", res.openBlocking],
            ["warnings", res.warnings.length > 0 ? res.warnings.join("; ") : undefined],
          ]);
        } catch (err) {
          return formatAciError(err);
        }
      },
    });
  }

  return { registerRpc, registerTools };
}
