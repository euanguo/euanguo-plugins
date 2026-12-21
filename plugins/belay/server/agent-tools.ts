import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type ExperimentalPluginRpcCaller,
} from "@get-bb/plugin-sdk";
import {
  BelayServiceError,
  formatAciError,
  formatKv,
  getBelayToolActionUsage,
} from "../belay-core/core/index.ts";
import type { AcceptanceScenario } from "../belay-core/domain/index.ts";
import type { BelaySessionDetail } from "../lib/bb-domain.ts";
import {
  BELAY_ACTION_NAMES,
  belayRpcContract,
  toBelayRpcMethodName,
  type BelayActionName,
} from "../lib/rpc-contracts.ts";
import {
  uiRpcCaller,
  type BelayActionCaller,
  type BelayActionRuntime,
} from "./action-router.ts";
import {
  formatGateLedgerAci,
  formatScenariosAci,
  formatSessionDetailAci,
} from "./agent-format.ts";
import {
  createBelayToolRunner,
  registerBelaySessionTool,
} from "./agent-tool-session.ts";
import {
  executeBelayReviewTool,
  executeBelayWorkspaceTool,
} from "./agent-tool-workspace.ts";
import {
  belayReviewToolSchema,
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
      readonly disproofs?: readonly unknown[];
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
  "DECISION_SUPERSEDE_FORBIDDEN",
]);

function toRpcRefusalCode(code: string): experimental_PluginRpcRefusal["code"] {
  if (code === "NOT_FOUND" || code === "NO_SESSION" || code.endsWith("_NOT_FOUND")) {
    return "not_found";
  }
  if (FORBIDDEN_ERROR_CODES.has(code)) return "forbidden";
  if (
    code === "INVALID_INPUT" ||
    code === "VALIDATION_ERROR" ||
    code === "DECISION_INVALID_SUPERSEDE" ||
    code === "DECISION_EVIDENCE_REQUIRED"
  ) {
    return "invalid";
  }
  if (code === "CIRCUIT_BREAKER_TRIPPED") return "conflict";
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
    const runTool = createBelayToolRunner(bb, runtime);
    registerBelaySessionTool(bb, runtime, executeAction, runTool);

    bb.agents.registerTool({
      name: "belay_verify",
      description:
        "Inspect Belay audit status, run host-verified gates, manage flat PASS/FAIL/BLOCKED acceptance scenarios with optional seam/benchmark contracts, and verify registered producers or signed receipts.",
      parameters: belayVerifyToolSchema,
      execute: (rawInput, ctx) =>
        runTool("belay_verify", belayVerifyToolSchema, ctx, rawInput, async ({ input, caller, target, format }) => {
          const fmt = { format, spillPort: runtime.spillPort };
          /**
           * `gate_status` is a host poll, not a DB read: it applies the terminal snapshot and lets
           * `gatesWithReclaim` claim any missed settle (single breaker feed + single wakeup).
           * `GATE_NOT_FOUND` still throws before the lifecycle; only the implicit "latest ledger"
           * lookup degrades to an empty result.
           */
          const readGateStatus = async (args: {
            readonly ledgerId: string | undefined;
            readonly payload: Record<string, unknown>;
          }): Promise<{ readonly ledger: Parameters<typeof formatGateLedgerAci>[0] } | null> => {
            try {
              return (await executeAction("gate.status", args.payload, caller)) as {
                ledger: Parameters<typeof formatGateLedgerAci>[0];
              };
            } catch (error) {
              if (
                args.ledgerId === undefined &&
                error instanceof BelayServiceError &&
                error.code === "GATE_NOT_FOUND"
              ) {
                return null;
              }
              throw error;
            }
          };
          switch (input.action) {
            case "audit": {
              const detail = (await executeAction(
                "session.status",
                {
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
                  // `audit` always runs the host Anti-Goodhart evaluation (with the effective,
                  // policy-overlaid config), not just a DB snapshot read.
                  includeAntiGoodhart: true,
                  ...(input.baseRef ? { baseRef: input.baseRef } : {}),
                  ...(input.scopeGlobs ? { scopeGlobs: input.scopeGlobs } : {}),
                  ...(input.strictLangs !== undefined ? { strictLangs: input.strictLangs } : {}),
                },
                caller,
              )) as BelaySessionDetail;
              return formatSessionDetailAci(detail, fmt);
            }
            case "gate_run": {
              if (!input.tier) {
                throw new BelayServiceError("INVALID_INPUT", "tier is required for gate_run.");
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
              )) as {
                ledger: Parameters<typeof formatGateLedgerAci>[0];
                reused: boolean;
                asyncWakeup: boolean;
              };
              return formatGateLedgerAci(res.ledger, res.reused, fmt, res.asyncWakeup);
            }
            case "gate_status": {
              const res = await readGateStatus({
                ledgerId: input.ledgerId,
                payload: {
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  ...(input.ledgerId ? { ledgerId: input.ledgerId } : {}),
                  ...(target.repoPath && !input.sessionId ? { repoPath: target.repoPath } : {}),
                },
              });
              if (res === null) return "gates(0): none recorded";
              return formatGateLedgerAci(res.ledger, false, fmt);
            }
            case "gate_cancel": {
              if (!input.ledgerId) {
                throw new BelayServiceError("INVALID_INPUT", "ledgerId is required for gate_cancel.");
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
                throw new BelayServiceError(
                  "INVALID_INPUT",
                  "scenarioId, title, expectedProducer, and requiredChecks are required.",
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
                  ...(input.seam !== undefined ? { seam: input.seam } : {}),
                  ...(input.catches !== undefined ? { catches: input.catches } : {}),
                  ...(input.misses !== undefined ? { misses: input.misses } : {}),
                  ...(input.benchmarkRequirement !== undefined
                    ? { benchmarkRequirement: input.benchmarkRequirement }
                    : {}),
                  ...target,
                },
                caller,
              )) as { scenario: AcceptanceScenario };
              return formatKv([
                ["scenario", `${res.scenario.scenarioId} [${res.scenario.verdict}]`],
                ["producer", res.scenario.expectedProducer],
                ["seam", res.scenario.seam],
                ["benchmark", res.scenario.benchmarkRequirement?.metric],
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
                throw new BelayServiceError("INVALID_INPUT", "scenarioId is required for accept_run.");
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
                throw new BelayServiceError(
                  "INVALID_INPUT",
                  "scenarioId and receiptPath are required for accept_verify.",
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
      execute: (rawInput, ctx) =>
        runTool("belay_review", belayReviewToolSchema, ctx, rawInput, ({ input, ...callCtx }) =>
          executeBelayReviewTool(input, { runtime, executeAction, ...callCtx }),
        ),
    });

    bb.agents.registerTool({
      name: "belay_workspace",
      description:
        "Inspect workspace fingerprints, save checkpoints/rollbacks, verify clean-tree invariants, manage slice worktrees, perform guarded local commits (no push) with optional reversibility, and track branch debt.",
      parameters: belayWorkspaceToolSchema,
      execute: (rawInput, ctx) =>
        runTool("belay_workspace", belayWorkspaceToolSchema, ctx, rawInput, ({ input, ...callCtx }) =>
          executeBelayWorkspaceTool(input, { runtime, executeAction, ...callCtx }),
        ),
    });

    bb.agents.registerTool({
      name: "belay_submit_review",
      description:
        "Submit a blind-review verdict with findings, explicit closures, and verified disproofs. Available exclusively to active Belay review seat threads.",
      parameters: belaySubmitReviewToolSchema,
      execute: async (rawInput, ctx) => {
        const usage = () => getBelayToolActionUsage("belay_submit_review");
        const parsed = belaySubmitReviewToolSchema.safeParse(rawInput ?? {});
        if (!parsed.success) return formatAciError(parsed.error, usage());
        const input = parsed.data;
        try {
          const res = await deps.submitSeatFromTool(ctx.threadId ?? "", {
            roundId: input.roundId,
            seatKey: input.seatKey,
            verdict: input.verdict,
            summary: input.summary,
            findings: input.findings,
            closures: input.closures,
            disproofs: input.disproofs,
          });
          return formatKv([
            ["submitted", `${res.roundId}/${res.seatKey}`],
            ["roundStatus", res.roundStatus],
            ["openBlocking", res.openBlocking],
            ["warnings", res.warnings.length > 0 ? res.warnings.join("; ") : undefined],
          ]);
        } catch (err) {
          return formatAciError(err, usage());
        }
      },
    });
  }

  return { registerRpc, registerTools };
}
