import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { clarificationOptionSchema } from "../lib/schemas.ts";
import { registerSpecHarnessCli } from "./cli-spec.ts";
import { findingClosureSchema, incomingFindingSchema } from "./findings.ts";
import {
  OperatorActionError,
  executeOperatorAction,
  runStatusInspection,
} from "./operator-actions.ts";
import type { SpecHarnessRuntime } from "./runtime.ts";
import { plannedWaveInputSchema } from "./wave-dag.ts";

export const SPEC_HARNESS_TOOL_NAMES = [
  "spec_harness_status",
  "spec_harness_record_preflight",
  "spec_harness_submit_plan",
  "spec_harness_ask_clarification",
  "spec_harness_submit_wave",
  "spec_harness_submit_review",
  "spec_harness_propose_amendment",
] as const;

/**
 * Scheme A (Progressive Disclosure + Universal Operator Dispatch):
 * Regular user chat threads receive ONLY this single lightweight, non-alwaysListed universal tool.
 * Primary workflow uses `bb spec-harness <subcommand> --json` (defineCli); `spec_harness_call`
 * covers shell-less/sandboxed environments, multi-line JSON payloads, and server-verified Zero-Trust calls.
 */
export const OPERATOR_TOOL_NAMES = ["spec_harness_call"] as const;

function textResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

function resolveRunIdForTool(
  runtime: SpecHarnessRuntime,
  explicitRunId: string | undefined,
  threadId: string,
  requireCurrentActive: boolean,
): string {
  if (explicitRunId?.trim()) return explicitRunId.trim();
  const byThread = requireCurrentActive
    ? runtime.store.findRunByCurrentActiveThread(threadId)
    : runtime.store.findRunByActiveThread(threadId);
  if (byThread) return byThread.id;
  throw new Error(
    `No active Spec Harness run is bound to thread ${threadId}. Pass runId explicitly or start a run first.`,
  );
}

export function registerSpecHarnessToolsAndCli(
  bb: BbPluginApi,
  runtime: SpecHarnessRuntime,
): void {
  // ─── Universal Lazy-Loaded Operator Tool (Regular User Chat Threads ONLY) ──
  // Intentionally NOT marked `experimental_alwaysListed` so long-catalog agents
  // load it on demand without paying any idle context-window tax on unrelated chats.
  bb.agents.registerTool({
    name: "spec_harness_call",
    description:
      "Universal Spec Harness operator entrypoint covering all ~40 backend capabilities (external-first OpenSpec CRUD, runs, Wave DAG approvals, clarifications, amendments, findings, cascades, gates, holdouts, settings). Prefer `bb spec-harness` CLI when shell works; use this tool for complex/multi-line JSON or when shell/loopback is restricted. Call action='help' (optional {category, query}) to discover actions or action='schema' ({action}) for exact params & examples.",
    presentation: {
      label: {
        pending: "Running Spec Harness action",
        completed: "Ran Spec Harness action",
      },
    },
    parameters: z.object({
      action: z
        .string()
        .min(1)
        .describe(
          "Action name: 'help', 'schema', 'status', 'doctor', 'project.info', 'spec.*' (list/create/read/update/validate/archive), 'run.*' (start/preview/advance/pause/resume/delete/switch_model/run_gates/probe_liveness/rollback), 'plan.*' (approve/reject), 'clarify.*' (answer/dismiss), 'decision.add', 'amendment.*' (approve/reject), 'finding.*' (waive/reopen), 'wave.*' (retry/cleanup), 'cascade.*' (list/seed/upsert/move/toggle/remove/copy/reset_override/reset_cooldown), 'settings.*' (get/update), 'project.*' (info/update/detect_gates), 'skills.*' (list/set), or 'holdout.*' (list/save/delete).",
        ),
      params: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Optional JSON parameters object for the action."),
    }),
    async execute(params, ctx) {
      try {
        const result = await executeOperatorAction({
          action: params.action,
          params: params.params ?? {},
          ctx: {
            bb,
            runtime,
            threadId: ctx.threadId,
            projectId: ctx.projectId,
            allowNoThread: false,
          },
        });
        return textResult(result);
      } catch (err) {
        if (err instanceof OperatorActionError && err.hint) {
          return textResult(
            { ok: false, error: { code: err.code, message: err.message, hint: err.hint } },
            true,
          );
        }
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  // ─── Read-Only Bound-Run Inspection Tool (Managed Stage Threads & Forks) ───
  bb.agents.registerTool({
    name: "spec_harness_status",
    experimental_alwaysListed: true,
    description:
      "Inspect your bound Spec Harness delivery run (stage, track, external/in-repo OpenSpec path, Wave DAG, open P0/P1/P2 findings, pending clarifications/amendments, settled decisions, and gates).",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to inspect the run bound to this thread."),
      bbProjectId: z
        .string()
        .optional()
        .describe("Optional BB project ID."),
    }),
    async execute(params, ctx) {
      try {
        const result = await runStatusInspection(
          { runId: params.runId, bbProjectId: params.bbProjectId },
          {
            bb,
            runtime,
            threadId: ctx.threadId,
            projectId: ctx.projectId,
            allowNoThread: false,
          },
        );
        return textResult(result);
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  // ─── Narrow Stage-Scoped Managed Thread Submission Tools (Zero-Trust) ──────
  bb.agents.registerTool({
    name: "spec_harness_record_preflight",
    description:
      "Record read-only preflight exploration results (exemplars, callers, risks, negative test cases) and advance to Wave DAG planning.",
    parameters: z.object({
      runId: z.string().optional(),
      summary: z.string().min(4),
      exemplars: z.array(z.string()).default([]),
      callers: z.array(z.string()).default([]),
      risks: z.array(z.string()).default([]),
      negativeCases: z.array(z.string()).default([]),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const detail = await runtime.recordPreflight({
          runId,
          callerThreadId: ctx.threadId,
          report: {
            summary: params.summary,
            exemplars: params.exemplars,
            callers: params.callers,
            risks: params.risks,
            negativeCases: params.negativeCases,
          },
        });
        return textResult({
          ok: true,
          runId: detail.run.id,
          nextStage: detail.run.stage,
          status: detail.run.status,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_plan",
    description:
      "Submit a validated acyclic Wave DAG execution plan during the `plan` stage. Host checks for cycles, invalid dependsOn refs, and overlapping parallel_slices scopes, then pauses for operator review (unless autoApprovePlan is enabled).",
    parameters: z.object({
      runId: z.string().optional(),
      summary: z.string().min(4),
      waves: z.array(plannedWaveInputSchema).min(1).max(20),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const detail = await runtime.submitPlan({
          runId,
          callerThreadId: ctx.threadId,
          plan: {
            summary: params.summary,
            waves: params.waves,
          },
        });
        return textResult({
          ok: true,
          runId: detail.run.id,
          planStatus: detail.run.planStatus,
          stage: detail.run.stage,
          status: detail.run.status,
          wavesCount: detail.waves.length,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_ask_clarification",
    description:
      "Pause the current planning/audit stage and ask the operator a concise material-ambiguity question with 2-3 concrete options (marking one recommended). NEVER use this for codebase facts you can inspect yourself.",
    parameters: z.object({
      runId: z.string().optional(),
      question: z.string().min(4),
      context: z.string().default(""),
      options: z.array(clarificationOptionSchema).min(2).max(5).optional(),
      recommendedOption: z.string().optional(),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const created = await runtime.askClarification({
          runId,
          callerThreadId: ctx.threadId,
          question: params.question,
          context: params.context,
          options: params.options,
          recommendedOption: params.recommendedOption,
        });
        return textResult({
          ok: true,
          clarificationId: created.id,
          status: created.status,
          message:
            "Clarification logged and run paused waiting for operator answer. Stop working and wait for the operator's reply.",
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_wave",
    description:
      "Submit completion of the current implementation wave, remediation pass, or simplify pass so Host runs independent Fast Gates and Anti-Goodhart Diff Guard.",
    parameters: z.object({
      runId: z.string().optional(),
      summary: z.string().min(2),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const detail = await runtime.submitWave({
          runId,
          callerThreadId: ctx.threadId,
          summary: params.summary,
        });
        return textResult({
          ok: true,
          runId: detail.run.id,
          stage: detail.run.stage,
          status: detail.run.status,
          blockedReason: detail.run.blockedReason,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_review",
    description:
      "Submit structured blind review verdict (pass/fail), P0/P1/P2 findings, and explicit finding closures with proof.",
    parameters: z.object({
      runId: z.string().optional(),
      verdict: z.enum(["pass", "fail"]),
      summary: z.string().min(2),
      findings: z.array(incomingFindingSchema).default([]),
      closures: z.array(findingClosureSchema).default([]),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const detail = await runtime.submitReview({
          runId,
          callerThreadId: ctx.threadId,
          verdict: {
            verdict: params.verdict,
            summary: params.summary,
            findings: params.findings,
            closures: params.closures,
          },
        });
        return textResult({
          ok: true,
          runId: detail.run.id,
          stage: detail.run.stage,
          status: detail.run.status,
          reviewRound: detail.run.reviewRound,
          blockedReason: detail.run.blockedReason,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_propose_amendment",
    description:
      "Propose a controlled Spec Amendment when an OpenSpec file contains a stale premise, invalid file:line, or conflicting requirement. Pauses for operator approval.",
    parameters: z.object({
      runId: z.string().optional(),
      targetFile: z.string().min(1),
      reason: z.string().min(4),
      proposedChange: z.string().min(4),
      impact: z.string().default(""),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const created = await runtime.proposeAmendment({
          runId,
          callerThreadId: ctx.threadId,
          targetFile: params.targetFile,
          reason: params.reason,
          proposedChange: params.proposedChange,
          impact: params.impact,
        });
        return textResult({
          ok: true,
          amendmentId: created.id,
          status: created.status,
          message:
            "Spec amendment recorded and awaiting operator approval. Stop editing until approved.",
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  // ─── Full Declarative CLI (`bb spec-harness ...`) via BB SDK `defineCli` ──
  registerSpecHarnessCli(bb, runtime);
}
