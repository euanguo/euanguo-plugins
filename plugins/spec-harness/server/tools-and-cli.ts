import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  clarificationOptionSchema,
  outOfScopeJustificationSchema,
} from "../lib/schemas.ts";
import { registerSpecHarnessCli } from "./cli-spec.ts";
import { findingClosureSchema, incomingFindingSchema } from "./findings.ts";
import {
  OPERATOR_CALL_ACTION_NAMES,
  OperatorActionError,
  executeOperatorAction,
  runStatusInspection,
} from "./operator-actions.ts";
import type { SpecHarnessRuntime } from "./runtime.ts";
import {
  buildToolErrorResult,
  buildToolResult,
  toolDetailModeSchema,
} from "./tool-io.ts";
import {
  ephemeralRunProfileInputSchema,
  planPreflightInputSchema,
  plannedWaveInputSchema,
} from "./wave-dag.ts";

export const SPEC_HARNESS_TOOL_NAMES = [
  "spec_harness_status",
  "spec_harness_record_preflight",
  "spec_harness_submit_plan",
  "spec_harness_ask_clarification",
  "spec_harness_submit_wave",
  "spec_harness_submit_review",
  "spec_harness_propose_amendment",
  "spec_harness_dispute_finding",
] as const;

/**
 * Scheme A (Progressive Disclosure + Universal Operator Dispatch):
 * Regular user chat threads receive ONLY this single lightweight, non-alwaysListed universal tool.
 * Primary workflow uses `bb spec-harness <subcommand> --json` (defineCli); `spec_harness_call`
 * covers shell-less/sandboxed environments, multi-line JSON payloads, and server-verified Zero-Trust calls.
 */
export const OPERATOR_TOOL_NAMES = ["spec_harness_call"] as const;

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
      "Universal Spec Harness operator tool covering all 61 backend capabilities (external-first OpenSpec CRUD, dynamic auto-entry runs & ephemeral workflow profiles, parent-authored initialPlanDraft & in-place plan.update_draft, initial settledDecisions, Wave DAG approvals, 2-strike diagnostic slice replanning, clarifications, amendments with atomic scope expansion, per-run options override, single-round finding arbitration & P0 waiver guardrail, cascades, gates, holdouts, settings). Prefer `bb spec-harness` CLI when shell works; use this tool for multi-line JSON or shell-less/sandboxed environments. Returns compact JSON by default (detail='concise'); pass detail='detailed' when full metadata/fingerprints are needed.",
    presentation: {
      label: {
        pending: "Running Spec Harness action",
        completed: "Ran Spec Harness action",
      },
    },
    parameters: z.object({
      action: z
        .enum(OPERATOR_CALL_ACTION_NAMES)
        .describe(
          "Exact Spec Harness action name. Call 'help' (params: {category?, query?}) to discover actions or 'schema' (params: {action}) for exact params & example.",
        ),
      params: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          "Optional JSON parameters object for the action (omit for parameterless actions like status/dashboard/doctor/cascade.seed).",
        ),
      detail: toolDetailModeSchema.optional(),
    }),
    async execute(params, ctx) {
      const requestedDetail =
        params.detail ??
        (params.params?.detail === "detailed" || params.params?.detail === "concise"
          ? params.params.detail
          : "concise");
      let toolMaxChars: number | undefined;
      if (params.action === "spec.read") {
        const rawSpecCap = params.params?.maxChars;
        const specContentBudget =
          typeof rawSpecCap === "number" && Number.isFinite(rawSpecCap)
            ? Math.min(64_000, Math.max(1_000, Math.floor(rawSpecCap)))
            : requestedDetail === "detailed"
              ? 64_000
              : 12_000;
        // Align outer JSON tool cap with spec.read's JSON-encoded content budget (+8 KiB envelope headroom
        // covering bounded truncatedFiles[] and metadata keys so structured spec reads never degrade to raw previews).
        toolMaxChars = Math.max(16_000, Math.min(80_000, specContentBudget + 8_192));
      }
      try {
        const result = await executeOperatorAction({
          action: params.action,
          params: params.params ?? {},
          detail: requestedDetail,
          ctx: {
            bb,
            runtime,
            threadId: ctx.threadId,
            projectId: ctx.projectId,
            allowNoThread: false,
            callerSource: "agent_tool",
          },
        });
        return buildToolResult(result, {
          detail: requestedDetail,
          ...(toolMaxChars !== undefined ? { maxChars: toolMaxChars } : {}),
        });
      } catch (err) {
        if (err instanceof OperatorActionError) {
          return buildToolErrorResult(err, {
            toolName: "spec_harness_call",
            action: params.action,
            code: err.code,
            hint: err.hint,
            issues: err.issues,
          });
        }
        return buildToolErrorResult(err, {
          toolName: "spec_harness_call",
          action: params.action,
        });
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
      detail: toolDetailModeSchema.optional(),
    }),
    async execute(params, ctx) {
      const detailMode = params.detail ?? "concise";
      try {
        const result = await runStatusInspection(
          { runId: params.runId, bbProjectId: params.bbProjectId, detail: detailMode },
          {
            bb,
            runtime,
            threadId: ctx.threadId,
            projectId: ctx.projectId,
            allowNoThread: false,
          },
        );
        return buildToolResult(result, { detail: detailMode });
      } catch (err) {
        return buildToolErrorResult(err, { toolName: "spec_harness_status" });
      }
    },
  });

  // ─── Narrow Stage-Scoped Managed Thread Submission Tools (Zero-Trust) ──────
  bb.agents.registerTool({
    name: "spec_harness_record_preflight",
    description:
      "Record read-only preflight exploration results (exemplars, callers, risks, negative test cases) and advance the run to Wave DAG planning.",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to target the run bound to this thread."),
      summary: z
        .string()
        .min(4)
        .describe("Concise factual summary of architecture findings, scope, and constraints."),
      exemplars: z
        .array(z.string())
        .default([])
        .describe("2-4 repo-relative exemplar file paths/patterns workers must follow."),
      callers: z
        .array(z.string())
        .default([])
        .describe("Upstream callers, shared schemas, and downstream consumers affected by this change."),
      risks: z
        .array(z.string())
        .default([])
        .describe("Concrete technical, compatibility, or concurrency risks identified."),
      negativeCases: z
        .array(z.string())
        .default([])
        .describe("Key edge inputs, failure modes, and negative test scenarios workers must verify."),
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
        return buildToolResult({
          ok: true,
          runId: detail.run.id,
          nextStage: detail.run.stage,
          status: detail.run.status,
        });
      } catch (err) {
        return buildToolErrorResult(err, { toolName: "spec_harness_record_preflight" });
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_plan",
    description:
      "Submit a validated acyclic Wave DAG execution plan during the `plan` stage. Each wave object spawns ONE fresh worker thread (`parallel_slices` siblings run concurrently in-place in the shared workspace or in isolated Git worktrees according to parallelIsolation/isolationHint; `serial`/`exclusive_singleton` run sequentially on the integration checkout). Host validates cycles, dependsOn refs, and scope overlap. Optionally attach `preflight` grounding and a bounded `ephemeralProfile` (difficulty tier, grounded signals, rationale, and Host-clamped workflow knobs) plus per-wave `workerTier` ('standard'|'strong') routed strictly by task shape.",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to target the run bound to this thread."),
      summary: z
        .string()
        .min(4)
        .describe("Concise explanation of wave decomposition, parallelism, and merge order."),
      waves: z
        .array(plannedWaveInputSchema)
        .min(1)
        .max(20)
        .describe(
          "Ordered acyclic array of waves (1-12 recommended, 3-6 cohesive waves ideal). Emit separate sibling wave objects with identical dependsOn and disjoint non-empty allowedScope for parallel slices (in-place or worktree per parallelIsolation/isolationHint). Set workerTier='strong' ONLY for structurally complex slices (cross-module contracts, async locks, subtle invariants).",
        ),
      preflight: planPreflightInputSchema.optional(),
      ephemeralProfile: ephemeralRunProfileInputSchema.optional(),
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
            ...(params.preflight ? { preflight: params.preflight } : {}),
            ...(params.ephemeralProfile ? { ephemeralProfile: params.ephemeralProfile } : {}),
          },
        });
        return buildToolResult({
          ok: true,
          runId: detail.run.id,
          track: detail.run.track,
          planStatus: detail.run.planStatus,
          stage: detail.run.stage,
          status: detail.run.status,
          wavesCount: detail.waves.length,
          ...(detail.run.ephemeralProfile
            ? {
                ephemeralProfile: {
                  difficultyTier: detail.run.ephemeralProfile.difficultyTier,
                  floorClamps: detail.run.ephemeralProfile.floorClamps,
                },
              }
            : {}),
        });
      } catch (err) {
        return buildToolErrorResult(err, { toolName: "spec_harness_submit_plan" });
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_ask_clarification",
    description:
      "Pause the current planning/audit stage and ask the operator ONE concise material-ambiguity question with 2-3 concrete options (marking one recommended). NEVER use this for codebase facts you can inspect directly.",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to target the run bound to this thread."),
      question: z
        .string()
        .min(4)
        .describe("Single clear decision question describing the unresolved ambiguity."),
      context: z
        .string()
        .default("")
        .describe("Relevant spec/code context explaining why this cannot be inferred from the repo."),
      options: z
        .array(clarificationOptionSchema)
        .min(2)
        .max(5)
        .optional()
        .describe("2-5 concrete choice options, with exactly one marked recommended: true."),
      recommendedOption: z
        .string()
        .optional()
        .describe("Exact label of your recommended option."),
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
        return buildToolResult({
          ok: true,
          clarificationId: created.id,
          status: created.status,
          message:
            "Clarification logged and run paused waiting for operator answer. Stop working and wait for the operator's reply.",
        });
      } catch (err) {
        return buildToolErrorResult(err, { toolName: "spec_harness_ask_clarification" });
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_wave",
    description:
      "Submit completion of the current implementation wave, remediation pass, or simplify pass so Host verifies Diff Guard, optional out-of-scope architectural justifications, slice verification commands, and Fast Gates. When an architecturally clean fix required touching a non-protected file outside nominal allowedScope (e.g. shared core/DB/contract layer), declare each exact file and rationale in `outOfScopeJustifications` instead of writing workarounds.",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to target the run bound to this thread."),
      summary: z
        .string()
        .min(2)
        .describe(
          "Factual summary listing changed files, tests/checks run with exact exit outcomes (or 'no changes needed' in simplify), and findingId->file:line mappings during remediation.",
        ),
      outOfScopeJustifications: z
        .array(outOfScopeJustificationSchema)
        .max(30)
        .optional()
        .describe(
          "Required under 3-tier flexible scope whenever you intentionally edited non-protected file(s) outside nominal allowedScope for clean architectural reasons (never wildcards; one concrete entry per file).",
        ),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const detail = await runtime.submitWave({
          runId,
          callerThreadId: ctx.threadId,
          summary: params.summary,
          ...(params.outOfScopeJustifications && params.outOfScopeJustifications.length > 0
            ? { outOfScopeJustifications: params.outOfScopeJustifications }
            : {}),
        });
        return buildToolResult({
          ok: true,
          runId: detail.run.id,
          stage: detail.run.stage,
          status: detail.run.status,
          blockedReason: detail.run.blockedReason,
        });
      } catch (err) {
        return buildToolErrorResult(err, { toolName: "spec_harness_submit_wave" });
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_review",
    description:
      "Submit structured blind review verdict (pass/fail), evidence-backed P0/P1/P2 findings, and explicit finding closures with verification proof. Must be strictly read-only (zero workspace edits).",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to target the run bound to this thread."),
      verdict: z
        .enum(["pass", "fail"])
        .describe("'pass' ONLY if zero open P0/P1 defects remain after verification; otherwise 'fail'."),
      summary: z
        .string()
        .min(2)
        .describe("Concise objective audit rationale summarizing spec alignment, callers checked, and read-only commands executed."),
      findings: z
        .array(incomingFindingSchema)
        .default([])
        .describe("New defects found AND any previously open findings that remain unresolved (carry original findingId & chainKey)."),
      closures: z
        .array(findingClosureSchema)
        .default([])
        .describe("Explicit closures for previously open findings that are verifiably fixed, each with concrete proof (>=8 chars)."),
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
        return buildToolResult({
          ok: true,
          runId: detail.run.id,
          stage: detail.run.stage,
          status: detail.run.status,
          reviewRound: detail.run.reviewRound,
          blockedReason: detail.run.blockedReason,
        });
      } catch (err) {
        return buildToolErrorResult(err, { toolName: "spec_harness_submit_review" });
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_propose_amendment",
    description:
      "Propose a controlled Spec Amendment when an OpenSpec file contains a stale premise, invalid file:line, conflicting requirement, or missing file in your wave's allowedScope. Pass `scopeAdditions` so operator approval atomically expands your wave's allowedScope. Pauses the run until the operator approves or rejects.",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to target the run bound to this thread."),
      targetFile: z
        .string()
        .min(1)
        .describe("OpenSpec file needing revision (e.g. 'proposal.md', 'design.md', 'tasks.md', or 'specs/<cap>/spec.md')."),
      reason: z
        .string()
        .min(4)
        .describe("Concrete factual contradiction or missing scope dependency observed in codebase reality."),
      proposedChange: z
        .string()
        .min(4)
        .describe("Exact proposed update to the OpenSpec file (and wave scope if applicable)."),
      impact: z
        .string()
        .default("")
        .describe("Impact on downstream waves, external contracts, or acceptance criteria."),
      scopeAdditions: z
        .array(z.string().min(1))
        .max(20)
        .optional()
        .describe(
          "Optional repo-relative file paths or globs to atomically add to your wave's allowedScope upon approval (never '..' or protected paths).",
        ),
      targetWaveKey: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Optional waveKey (e.g. 'w1') to receive scopeAdditions; defaults automatically to your active wave.",
        ),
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
          ...(params.scopeAdditions && params.scopeAdditions.length > 0
            ? { scopeAdditions: params.scopeAdditions }
            : {}),
          ...(params.targetWaveKey ? { targetWaveKey: params.targetWaveKey } : {}),
        });
        return buildToolResult({
          ok: true,
          amendmentId: created.id,
          status: created.status,
          ...(created.scopeAdditions && created.scopeAdditions.length > 0
            ? {
                scopeAdditions: created.scopeAdditions,
                targetWaveKey: created.targetWaveKey,
              }
            : {}),
          message:
            "Spec amendment recorded and awaiting operator approval. Stop editing until approved.",
        });
      } catch (err) {
        return buildToolErrorResult(err, { toolName: "spec_harness_propose_amendment" });
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_dispute_finding",
    description:
      "Dispute an open blocking P0/P1 review finding during `remediation` ONLY when verified from real code/tests or Settled Decisions to be a false positive, intentional design trade-off, or spec conflict. Strictly capped at 1 dispute per finding; pauses the run for single-round arbitration by the operator/parent thread (and human confirmation if waiving P0).",
    parameters: z.object({
      runId: z
        .string()
        .optional()
        .describe("Optional run ID; omit to target the run bound to this thread."),
      findingId: z
        .string()
        .min(1)
        .describe("Exact open blocking finding ID (e.g. 'fnd_abc12345') being disputed."),
      category: z
        .enum(["false_positive", "intentional_design", "spec_conflict"])
        .describe(
          "'false_positive' (proven safe by code/tests), 'intentional_design' (matches Settled Decisions / user intent), or 'spec_conflict' (contradicts OpenSpec).",
        ),
      evidence: z
        .string()
        .min(12)
        .describe(
          "Concrete verifiable evidence (>= 12 chars): exact file:line citations, command/test output, or Settled Decision ID/quote.",
        ),
      rebuttal: z
        .string()
        .min(8)
        .describe(
          "Concise factual explanation (>= 8 chars) of why modifying code to satisfy this finding would be wrong or harmful.",
        ),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const disputed = await runtime.disputeFinding({
          runId,
          callerThreadId: ctx.threadId,
          findingId: params.findingId,
          category: params.category,
          evidence: params.evidence,
          rebuttal: params.rebuttal,
        });
        return buildToolResult({
          ok: true,
          findingId: disputed.id,
          disputeStatus: disputed.disputeStatus,
          disputeCount: disputed.disputeCount,
          message:
            "Finding dispute recorded (1/1 allowed) and run paused for single-round arbitration. Stop editing and await the binding ruling.",
        });
      } catch (err) {
        return buildToolErrorResult(err, { toolName: "spec_harness_dispute_finding" });
      }
    },
  });

  // ─── Full Declarative CLI (`bb spec-harness ...`) via BB SDK `defineCli` ──
  registerSpecHarnessCli(bb, runtime);
}
