import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  MODEL_STAGES,
  type ModelStage,
  type Track,
  clarificationOptionSchema,
  trackSchema,
} from "../lib/schemas.ts";
import {
  findingClosureSchema,
  incomingFindingSchema,
  listBlockingFindings,
} from "./findings.ts";
import { moveCandidate } from "./model-router.ts";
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
  bb.agents.registerTool({
    name: "spec_harness_status",
    experimental_alwaysListed: true,
    description:
      "Inspect the current Spec Harness delivery run: stage, track, active wave, open P0/P1/P2 findings, pending spec amendments, and latest host gate reports.",
    parameters: z.object({
      runId: z.string().optional().describe("Optional run ID; defaults to the run bound to this thread."),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, false);
        const detail = await runtime.getRunDetail(runId);
        const blocking = listBlockingFindings(detail.findings);
        return textResult({
          runId: detail.run.id,
          changeId: detail.run.changeId,
          track: detail.run.track,
          stage: detail.run.stage,
          status: detail.run.status,
          reviewRound: detail.run.reviewRound,
          blockedReason: detail.run.blockedReason,
          activeWave: detail.waves[detail.run.currentWaveIndex] ?? null,
          openBlockingFindings: blocking,
          pendingAmendments: detail.amendments.filter((a) => a.status === "pending"),
          pendingClarifications: detail.clarifications.filter((c) => c.status === "pending"),
          settledDecisions: detail.settledDecisions,
          planStatus: detail.run.planStatus,
          holdoutGate: detail.run.holdoutGate,
          milestoneGate: detail.run.milestoneGate,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_record_preflight",
    description:
      "Record read-only preflight exploration findings (exemplars, callers, risks, negative test cases) so the state machine can advance to wave implementation.",
    parameters: z.object({
      runId: z.string().optional(),
      summary: z.string().min(10),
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
          stage: detail.run.stage,
          status: detail.run.status,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_wave",
    description:
      "Submit completion of the current implementation wave, remediation pass, or simplify pass. Host will independently run Fast Gates and Anti-Goodhart Diff Guard.",
    parameters: z.object({
      runId: z.string().optional(),
      summary: z.string().min(5).describe("Factual summary of changes implemented and local checks verified."),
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
      "Submit a structured Fail-Closed review verdict (for spec_review or review). Silence never closes open findings; every closure requires findingId + proof.",
    parameters: z.object({
      runId: z.string().optional(),
      verdict: z.enum(["pass", "fail"]),
      summary: z.string().default(""),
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
          openBlockingFindings: listBlockingFindings(detail.findings).length,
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
      "Propose a controlled bidirectional amendment to the active OpenSpec change when implementation uncovers a spec gap or conflict. Pauses progression for operator approval.",
    parameters: z.object({
      runId: z.string().optional(),
      targetFile: z.string().min(1).describe("Relative OpenSpec file path, e.g. openspec/changes/<id>/design.md"),
      reason: z.string().min(5),
      proposedChange: z.string().min(5),
      impact: z.string().default(""),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const amendment = await runtime.proposeAmendment({
          runId,
          callerThreadId: ctx.threadId,
          targetFile: params.targetFile,
          reason: params.reason,
          proposedChange: params.proposedChange,
          impact: params.impact,
        });
        return textResult({
          ok: true,
          amendment,
          note: "Run paused in waiting_approval until operator approves or rejects this amendment.",
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_submit_plan",
    description:
      "Submit a validated Wave DAG execution plan during the read-only plan stage. Rejects cyclic dependencies or overlapping allowedScope across concurrent parallel_slices waves.",
    parameters: z.object({
      runId: z.string().optional(),
      summary: z.string().min(5).describe("Concise overview of wave decomposition and concurrency strategy."),
      waves: z.array(plannedWaveInputSchema).min(1).max(12),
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
          stage: detail.run.stage,
          status: detail.run.status,
          planStatus: detail.run.planStatus,
          waveCount: detail.waves.length,
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.agents.registerTool({
    name: "spec_harness_ask_clarification",
    description:
      "Pause the run in waiting_approval to ask the operator ONE focused question when spec_review, preflight, or plan encounters a genuine material ambiguity that CANNOT be resolved by inspecting the codebase.",
    parameters: z.object({
      runId: z.string().optional(),
      question: z.string().min(5).describe("Focused decision question for the operator."),
      context: z
        .string()
        .default("")
        .describe("What you already verified in code/OpenSpec and why this decision blocks planning."),
      options: z.array(clarificationOptionSchema).max(6).default([]),
      recommendedOption: z.string().optional(),
    }),
    async execute(params, ctx) {
      try {
        const runId = resolveRunIdForTool(runtime, params.runId, ctx.threadId, true);
        const clarification = await runtime.askClarification({
          runId,
          callerThreadId: ctx.threadId,
          question: params.question,
          context: params.context,
          options: params.options,
          recommendedOption: params.recommendedOption,
        });
        return textResult({
          ok: true,
          clarification,
          note: "Run paused in waiting_approval until operator answers. Stop now and wait for the resumed turn with the settled decision.",
        });
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  bb.cli.register({
    name: "spec-harness",
    summary: "Control deterministic OpenSpec delivery runs, model cascades, host gates, and checkpoints",
    commands: [
      {
        name: "status",
        summary: "Show active runs, findings summary, and model cooldown health",
        usage: "bb spec-harness status [runId] [--json]",
      },
      {
        name: "start",
        summary: "Start a new Spec Harness run for an OpenSpec change",
        usage: "bb spec-harness start <changeId> [--project <bbProjectId>] [--track lite|standard|strict] [--json]",
      },
      {
        name: "advance",
        summary: "Advance or dispatch the active stage of a run",
        usage: "bb spec-harness advance <runId> [--json]",
      },
      {
        name: "pause",
        summary: "Pause a run cleanly",
        usage: "bb spec-harness pause <runId> [reason]",
      },
      {
        name: "resume",
        summary: "Resume a paused or blocked run",
        usage: "bb spec-harness resume <runId>",
      },
      {
        name: "rollback",
        summary: "Roll back workspace to a captured pre-wave Git checkpoint",
        usage: "bb spec-harness rollback <runId> <checkpointId>",
      },
      {
        name: "gates",
        summary: "Run host Fast, Milestone, or Holdout gates on demand",
        usage: "bb spec-harness gates run <runId> [--kind fast|milestone|holdout] [--json]",
      },
      {
        name: "cascade",
        summary: "Inspect, reorder, toggle, or reset cooldowns for per-stage model cascades",
        usage: "bb spec-harness cascade <list|move|toggle|reset> ...",
      },
      {
        name: "doctor",
        summary: "Check live BB providers, host daemon connectivity, and cascade readiness",
        usage: "bb spec-harness doctor [--json]",
      },
    ],
    async run(argv, ctx) {
      const sub = argv[0] ?? "status";
      const asJson = argv.includes("--json");
      const clean = argv.slice(1).filter((a) => a !== "--json");

      const takeFlag = (args: string[], flag: string): string | undefined => {
        const idx = args.indexOf(flag);
        if (idx >= 0 && args[idx + 1]) {
          const val = args[idx + 1];
          args.splice(idx, 2);
          return val;
        }
        return undefined;
      };

      try {
        if (sub === "status") {
          const args = [...clean];
          const runId = takeFlag(args, "--run") ?? args[0];
          if (runId) {
            const detail = await runtime.getRunDetail(runId);
            return {
              exitCode: 0,
              stdout: asJson
                ? JSON.stringify(detail, null, 2)
                : `Run ${detail.run.id} [${detail.run.changeId}] | track=${detail.run.track} | stage=${detail.run.stage} | status=${detail.run.status} | openBlocking=${listBlockingFindings(detail.findings).length} | pendingAmendments=${detail.amendments.filter((a) => a.status === "pending").length}`,
              stderr: "",
            };
          }
          const dash = await runtime.getDashboard();
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(dash, null, 2)
              : [
                  `Spec Harness: ${dash.runs.length} run(s), ${dash.projects.length} project(s), ${dash.totalNeedsAttention} attention item(s)`,
                  ...dash.runs.slice(0, 10).map(
                    (s) =>
                      `- ${s.run.id} [${s.run.projectName}/${s.run.changeId}] ${s.run.track} · ${s.run.stage} (${s.run.status}) · P0/P1=${s.openBlockingFindings}`,
                  ),
                ].join("\n"),
            stderr: "",
          };
        }

        if (sub === "start") {
          const args = [...clean];
          const projectId = takeFlag(args, "--project") ?? ctx.projectId;
          const trackRaw = takeFlag(args, "--track");
          const changeId = takeFlag(args, "--change") ?? args[0];
          if (!changeId || !projectId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Usage: bb spec-harness start --change <changeId> --project <bbProjectId> [--track lite|standard|strict]",
            };
          }
          let track: Track | undefined;
          if (trackRaw) {
            const parsed = trackSchema.safeParse(trackRaw);
            if (!parsed.success) {
              return { exitCode: 1, stdout: "", stderr: `Invalid track: ${trackRaw}` };
            }
            track = parsed.data;
          }
          const detail = await runtime.startRun({
            bbProjectId: projectId,
            changeId,
            ...(track ? { track } : {}),
          });
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Started run ${detail.run.id} (${detail.run.track}) at stage=${detail.run.stage} status=${detail.run.status}.`,
            stderr: "",
          };
        }

        if (sub === "advance") {
          const args = [...clean];
          const runId = takeFlag(args, "--run") ?? args[0];
          if (!runId) return { exitCode: 1, stdout: "", stderr: "Usage: bb spec-harness advance [--run] <runId>" };
          const detail = await runtime.advanceRun(runId, true);
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Run ${detail.run.id}: stage=${detail.run.stage} status=${detail.run.status}`,
            stderr: "",
          };
        }

        if (sub === "pause") {
          const args = [...clean];
          const runId = takeFlag(args, "--run") ?? args.shift();
          if (!runId) return { exitCode: 1, stdout: "", stderr: "Usage: bb spec-harness pause [--run] <runId> [reason]" };
          const detail = await runtime.pauseRun(runId, args.join(" ") || undefined);
          return {
            exitCode: 0,
            stdout: asJson ? JSON.stringify(detail, null, 2) : `Paused run ${detail.run.id}.`,
            stderr: "",
          };
        }

        if (sub === "resume") {
          const args = [...clean];
          const runId = takeFlag(args, "--run") ?? args[0];
          if (!runId) return { exitCode: 1, stdout: "", stderr: "Usage: bb spec-harness resume [--run] <runId>" };
          const detail = await runtime.resumeRun(runId, true);
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Resumed run ${detail.run.id}: stage=${detail.run.stage} status=${detail.run.status}`,
            stderr: "",
          };
        }

        if (sub === "rollback") {
          const args = [...clean];
          const runFlag = takeFlag(args, "--run");
          const cpFlag = takeFlag(args, "--checkpoint");
          const runId = runFlag ?? args[0];
          const checkpointId = cpFlag ?? (runFlag ? args[0] : args[1]);
          if (!runId || !checkpointId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "Usage: bb spec-harness rollback --run <runId> --checkpoint <checkpointId>",
            };
          }
          const detail = await runtime.rollbackWave({ runId, checkpointId });
          return {
            exitCode: 0,
            stdout: asJson
              ? JSON.stringify(detail, null, 2)
              : `Rolled back run ${runId} to checkpoint ${checkpointId}.`,
            stderr: "",
          };
        }

        if (sub === "gates") {
          const action = clean[0];
          const args = clean.slice(1);
          const kindRaw = takeFlag(args, "--kind") ?? "fast";
          const runId = takeFlag(args, "--run") ?? args[0];
          if (action !== "run" || !runId) {
            return {
              exitCode: 1,
              stdout: "",
              stderr: "Usage: bb spec-harness gates run --run <runId> --kind fast|milestone|holdout",
            };
          }
          if (kindRaw !== "fast" && kindRaw !== "milestone" && kindRaw !== "holdout") {
            return {
              exitCode: 1,
              stdout: "",
              stderr: `Invalid gate kind "${kindRaw}". Expected fast, milestone, or holdout.`,
            };
          }
          const res = await runtime.runGatesNow({ runId, kind: kindRaw });
          return {
            exitCode: res.summary.passed && !res.summary.treeTampered ? 0 : 1,
            stdout: asJson
              ? JSON.stringify(res.summary, null, 2)
              : `${kindRaw} gate: ${res.summary.passed && !res.summary.treeTampered ? "PASSED" : "FAILED"} (${res.summary.results.length} check(s))`,
            stderr: "",
          };
        }

        if (sub === "cascade") {
          const action = clean[0] ?? "list";
          const args = clean.slice(1);
          if (action === "list") {
            const stageFilter = takeFlag(args, "--stage") as ModelStage | undefined;
            if (stageFilter && !MODEL_STAGES.includes(stageFilter)) {
              return {
                exitCode: 1,
                stdout: "",
                stderr: `Invalid stage: ${stageFilter}`,
              };
            }
            const settings = runtime.store.getSettings();
            const stagesToShow = stageFilter ? [stageFilter] : [...MODEL_STAGES];
            return {
              exitCode: 0,
              stdout: asJson
                ? JSON.stringify(
                    stageFilter ? { [stageFilter]: settings.cascades[stageFilter] } : settings.cascades,
                    null,
                    2,
                  )
                : stagesToShow
                    .map((stage) => {
                      const items = settings.cascades[stage];
                      return `${stage}: ${items.length ? items.map((c, i) => `${i + 1}.[${c.enabled ? "on" : "off"}] ${c.providerId}/${c.model} (${c.id})`).join(" -> ") : "(empty)"}`;
                    })
                    .join("\n"),
              stderr: "",
            };
          }
          if (action === "move") {
            const stageFlag = takeFlag(args, "--stage");
            const idFlag = takeFlag(args, "--id");
            const toFlag = takeFlag(args, "--to");
            let pos = 0;
            const nextPos = () => args[pos++];
            const stage = (stageFlag ?? nextPos()) as ModelStage | undefined;
            const candidateId = idFlag ?? nextPos();
            const target = toFlag ?? nextPos();
            if (!stage || !MODEL_STAGES.includes(stage) || !candidateId || !target) {
              return {
                exitCode: 1,
                stdout: "",
                stderr:
                  "Usage: bb spec-harness cascade move --stage <stage> --id <candidateId> --to <up|down|top|index>",
              };
            }
            const current = runtime.store.getSettings().cascades[stage];
            let next = current;
            if (target === "up" || target === "down" || target === "top") {
              next = moveCandidate(current, candidateId, target);
            } else if (/^\d+$/.test(target)) {
              const targetIdx = Math.max(
                0,
                Math.min(current.length - 1, Number.parseInt(target, 10)),
              );
              const list = [...current];
              const curIdx = list.findIndex((c) => c.id === candidateId);
              if (curIdx >= 0) {
                const [picked] = list.splice(curIdx, 1);
                if (picked) list.splice(targetIdx, 0, picked);
                next = list;
              }
            } else {
              return {
                exitCode: 1,
                stdout: "",
                stderr: `Invalid --to value "${target}". Expected up, down, top, or non-negative index.`,
              };
            }
            await runtime.reorderModelCascade({
              stage,
              orderedIds: next.map((c) => c.id),
            });
            return {
              exitCode: 0,
              stdout: `Reordered ${stage}: ${next.map((c) => `${c.providerId}/${c.model}`).join(" -> ")}`,
              stderr: "",
            };
          }
          if (action === "toggle") {
            const stageFlag = takeFlag(args, "--stage");
            const idFlag = takeFlag(args, "--id");
            let pos = 0;
            const nextPos = () => args[pos++];
            const stage = (stageFlag ?? nextPos()) as ModelStage | undefined;
            const candidateId = idFlag ?? nextPos();
            const state = nextPos();
            if (!stage || !MODEL_STAGES.includes(stage) || !candidateId || (state !== "on" && state !== "off")) {
              return {
                exitCode: 1,
                stdout: "",
                stderr: "Usage: bb spec-harness cascade toggle --stage <stage> --id <candidateId> <on|off>",
              };
            }
            await runtime.toggleModelCandidate({
              stage,
              candidateId,
              enabled: state === "on",
            });
            return {
              exitCode: 0,
              stdout: `Set ${stage}/${candidateId} -> ${state}.`,
              stderr: "",
            };
          }
          if (action === "reset") {
            const key = takeFlag(args, "--key") ?? args[0] ?? null;
            const cleared = runtime.resetModelCooldown(key);
            return {
              exitCode: 0,
              stdout: `Cleared cooldown state for ${cleared} model health record(s).`,
              stderr: "",
            };
          }
        }

        if (sub === "doctor") {
          const catalog = await runtime.listProviderCatalog();
          const settings = runtime.store.getSettings();
          const health = runtime.store.listModelHealth();
          const report = {
            hostId: catalog.hostId,
            providers: catalog.providers.map((p) => ({
              providerId: p.providerId,
              available: p.available,
              permissionModes: p.permissionModes,
              modelCount: p.models.length,
              error: p.error,
            })),
            configuredStageCounts: Object.fromEntries(
              MODEL_STAGES.map((s) => [s, settings.cascades[s].filter((c) => c.enabled).length]),
            ),
            activeCooldowns: health.filter((h) => h.cooldownUntil && h.cooldownUntil > Date.now()).length,
          };
          return {
            exitCode: 0,
            stdout: JSON.stringify(report, null, 2),
            stderr: "",
          };
        }

        return {
          exitCode: 1,
          stdout: "",
          stderr: `Unknown spec-harness subcommand: ${sub}`,
        };
      } catch (err) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: err instanceof Error ? err.message : String(err),
        };
      }
    },
  });
}
