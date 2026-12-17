import {
  type BbPluginApi,
  type PluginCliContext,
  type PluginCliExecutionResult,
  PluginCliError,
  cliCommand,
  defineCli,
} from "@get-bb/plugin-sdk";
import {
  EFFICIENCY_PRESET_IDS,
  ENTRY_MODES,
  MODEL_STAGES,
  OUT_OF_SCOPE_REVIEW_MODES,
  P0_WAIVER_POLICIES,
  PARALLEL_ISOLATION_MODES,
  PARENT_DELIVERY_SIGNOFF_MODES,
  PARENT_LEAD_AUTONOMY_MODES,
  PARENT_MILESTONE_REVIEW_MODES,
  PARENT_NOTIFICATION_MODES,
  PERMISSION_MODES,
  REVIEW_ARBITRATION_MODES,
  REVIEW_DIFF_MODES,
  REVIEW_REUSE_MODES,
  REVIEW_REVERIFY_PANEL_MODES,
  SIMPLIFY_POLICIES,
  SPEC_STORAGE_MODES,
  TRACKS,
  WARM_WORKER_FIX_MODES,
  WAVE_WORKER_TIERS,
} from "../lib/schemas.ts";
import {
  OPERATOR_ACTIONS,
  OperatorActionError,
  type OperatorCallContext,
  executeOperatorAction,
} from "./operator-actions.ts";
import type { SpecHarnessRuntime } from "./runtime.ts";

function parseJsonObjectOption(
  raw: string | undefined,
  optionName: string,
): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("expected a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new PluginCliError(
      `Invalid JSON for --${optionName}: ${err instanceof Error ? err.message : String(err)}`,
      {
        code: "invalid_value",
        hint: `Pass a valid JSON object, e.g. --${optionName} '{"key":"value"}' (or pipe via --${optionName}-stdin).`,
      },
    );
  }
}

function parseBoolEnum(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return undefined;
}

const EFFICIENCY_CLI_OPTIONS = {
  "review-reuse-mode": {
    type: "enum",
    values: REVIEW_REUSE_MODES,
    description: "Review Round 2+ strategy: incremental_reuse (default) | fresh_per_round",
  },
  "review-max-reuse-rounds": {
    type: "integer",
    min: 0,
    max: 10,
    description: "Max incremental reuse rounds per review thread before fresh spawn (0-10)",
  },
  "review-reuse-max-delta-bytes": {
    type: "integer",
    min: 0,
    max: 200_000,
    description: "Max delta diff bytes allowed for incremental review reuse (0 disables cap)",
  },
  "review-reverify-panel": {
    type: "enum",
    values: REVIEW_REVERIFY_PANEL_MODES,
    description: "Round 2+ re-verify panel policy: full_panel (default) | raising_plus_one | single_primary",
  },
  "warm-worker-fix": {
    type: "enum",
    values: WARM_WORKER_FIX_MODES,
    description: "Wave gate first-failure repair: first_failure (default) | always_fresh",
  },
  "warm-worker-max-attempts": {
    type: "integer",
    min: 0,
    max: 3,
    description: "Max warm-thread in-place fix attempts per wave before fresh remediation (0-3)",
  },
  "review-diff-mode": {
    type: "enum",
    values: REVIEW_DIFF_MODES,
    description: "Review diff presentation: auto (default) | inline_full | index_only",
  },
  "review-diff-inline-max-bytes": {
    type: "integer",
    min: 4_000,
    max: 120_000,
    description: "Inline full diff threshold in bytes when review-diff-mode=auto (default 20000)",
  },
  "strict-separate-preflight": {
    type: "enum",
    values: ["true", "false"],
    description: "Run separate preflight stage before plan on strict track (default false = merged into plan)",
  },
  "simplify-policy": {
    type: "enum",
    values: SIMPLIFY_POLICIES,
    description: "Post-review simplify pass policy: conditional (default) | always | off",
  },
  "simplify-min-lines": {
    type: "integer",
    min: 0,
    max: 20_000,
    description: "Minimum net changed lines to trigger conditional simplify (default 200)",
  },
  "simplify-min-files": {
    type: "integer",
    min: 0,
    max: 500,
    description: "Minimum changed files to trigger conditional simplify (default 5)",
  },
  "review-arbitration-mode": {
    type: "enum",
    values: REVIEW_ARBITRATION_MODES,
    description: "Review single-round arbitration trigger: on_dispute (default) | split_and_dispute | off",
  },
  "out-of-scope-review-mode": {
    type: "enum",
    values: OUT_OF_SCOPE_REVIEW_MODES,
    description: "Audit strategy for declared out-of-scope edits: per_slice_judge (default) | review_panel",
  },
  "run-wave-verify-commands": {
    type: "enum",
    values: ["true", "false"] as const,
    description: "Independently run deduplicated wave verifyCommands on Host before Fast Gates (default true)",
  },
  "parent-milestone-review": {
    type: "enum",
    values: PARENT_MILESTONE_REVIEW_MODES,
    description: "Parent thread lightweight architectural check-in: advisory (default) | checkpoint | off",
  },
  "parent-delivery-signoff": {
    type: "enum",
    values: PARENT_DELIVERY_SIGNOFF_MODES,
    description: "Parent thread final delivery sign-off before archive/commit: non_lite (default) | always | off",
  },
} as const;

function extractEfficiencyPatchFromCli(
  options: Record<string, unknown>,
  base?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...(base ?? {}),
    ...(options["review-reuse-mode"]
      ? { reviewReuseMode: options["review-reuse-mode"] }
      : {}),
    ...(options["review-max-reuse-rounds"] !== undefined
      ? { reviewMaxReuseRounds: options["review-max-reuse-rounds"] }
      : {}),
    ...(options["review-reuse-max-delta-bytes"] !== undefined
      ? { reviewReuseMaxDeltaBytes: options["review-reuse-max-delta-bytes"] }
      : {}),
    ...(options["review-reverify-panel"]
      ? { reviewReverifyPanelMode: options["review-reverify-panel"] }
      : {}),
    ...(options["warm-worker-fix"]
      ? { warmWorkerFixMode: options["warm-worker-fix"] }
      : {}),
    ...(options["warm-worker-max-attempts"] !== undefined
      ? { warmWorkerFixMaxAttempts: options["warm-worker-max-attempts"] }
      : {}),
    ...(options["review-diff-mode"]
      ? { reviewDiffMode: options["review-diff-mode"] }
      : {}),
    ...(options["review-diff-inline-max-bytes"] !== undefined
      ? { reviewDiffInlineMaxBytes: options["review-diff-inline-max-bytes"] }
      : {}),
    ...(options["strict-separate-preflight"] !== undefined
      ? {
          strictSeparatePreflight: parseBoolEnum(
            options["strict-separate-preflight"] as string | undefined,
          ),
        }
      : {}),
    ...(options["simplify-policy"]
      ? { simplifyPolicy: options["simplify-policy"] }
      : {}),
    ...(options["simplify-min-lines"] !== undefined
      ? { simplifyMinChangedLines: options["simplify-min-lines"] }
      : {}),
    ...(options["simplify-min-files"] !== undefined
      ? { simplifyMinChangedFiles: options["simplify-min-files"] }
      : {}),
    ...(options["review-arbitration-mode"]
      ? { reviewArbitrationMode: options["review-arbitration-mode"] }
      : {}),
    ...(options["out-of-scope-review-mode"]
      ? { outOfScopeReviewMode: options["out-of-scope-review-mode"] }
      : {}),
    ...(options["run-wave-verify-commands"] !== undefined
      ? {
          runWaveVerifyCommands: parseBoolEnum(
            options["run-wave-verify-commands"] as string | undefined,
          ),
        }
      : {}),
    ...(options["parent-milestone-review"]
      ? { parentMilestoneReviewMode: options["parent-milestone-review"] }
      : {}),
    ...(options["parent-delivery-signoff"]
      ? { parentDeliverySignOff: options["parent-delivery-signoff"] }
      : {}),
  };
}

function makeCliRunner(bb: BbPluginApi, runtime: SpecHarnessRuntime) {
  return async function runCliAction(args: {
    readonly action: string;
    readonly params?: Record<string, unknown>;
    readonly ctx: PluginCliContext;
    readonly asJson?: boolean;
    readonly formatText?: (result: unknown) => string;
  }): Promise<PluginCliExecutionResult> {
    const callCtx: OperatorCallContext = {
      bb,
      runtime,
      threadId: args.ctx.threadId,
      projectId: args.ctx.projectId,
      cwd: args.ctx.cwd,
      allowNoThread: true,
      callerSource: "cli",
    };
    try {
      const result = await executeOperatorAction({
        action: args.action,
        params: args.params ?? {},
        ctx: callCtx,
      });
      const stdout =
        args.asJson || !args.formatText
          ? JSON.stringify(result, null, 2)
          : args.formatText(result);
      return { exitCode: 0, stdout, stderr: "" };
    } catch (err) {
      if (err instanceof PluginCliError) throw err;
      if (err instanceof OperatorActionError) {
        throw new PluginCliError(err.message, {
          code: err.code,
          hint: err.hint,
        });
      }
      throw new PluginCliError(err instanceof Error ? err.message : String(err), {
        code: "command_failed",
      });
    }
  };
}

function formatRunSummaryLine(result: unknown, prefix?: string): string {
  const rec = result as Record<string, unknown>;
  const runId = String(rec.runId ?? "");
  const changeId = String(rec.changeId ?? "");
  const track = String(rec.track ?? "");
  const stage = String(rec.stage ?? "");
  const status = String(rec.status ?? "");
  const blocking = Array.isArray(rec.openBlockingFindings)
    ? rec.openBlockingFindings.length
    : 0;
  const amd = Array.isArray(rec.pendingAmendments) ? rec.pendingAmendments.length : 0;
  const clr = Array.isArray(rec.pendingClarifications) ? rec.pendingClarifications.length : 0;
  const head = prefix ? `${prefix} ` : "";
  return `${head}Run ${runId} [${changeId}] | track=${track} | stage=${stage} | status=${status} | openBlocking=${blocking} | pendingAmendments=${amd} | pendingClarifications=${clr}`;
}

export function registerSpecHarnessCli(
  bb: BbPluginApi,
  runtime: SpecHarnessRuntime,
): void {
  const runCliAction = makeCliRunner(bb, runtime);

  bb.cli.register(
    defineCli({
      name: "spec-harness",
      summary:
        "Deterministic OpenSpec delivery harness — external-first specs, Wave DAGs, gates, cascades, and universal action dispatch",
      description:
        "Prefer `bb spec-harness <command> --json` from agent shells for zero tool-schema bloat. Use `bb spec-harness call help` or `bb spec-harness call <action> --params <json>` to reach every backend capability.",
      commands: {
        // ─── Universal Action Escape Hatch ──────────────────────────────────
        call: cliCommand({
          summary: "Invoke any Spec Harness operator action (or `help` / `schema`) with JSON params",
          description:
            `Universal single-source dispatcher covering all ${OPERATOR_ACTIONS.length} backend capabilities. Run \`bb spec-harness call help\` to discover actions, or \`bb spec-harness call schema --params '{"action":"spec.create"}'\` for exact parameters and examples.`,
          positionals: [
            {
              name: "action",
              description: "Action name (e.g. help, schema, status, spec.create, project.update, holdout.save)",
              required: true,
            },
          ],
          options: {
            params: {
              type: "string",
              stdin: true,
              description:
                "JSON object of action parameters (supports --params-stdin for piped single-line JSON)",
            },
            category: {
              type: "enum",
              values: ["inspect", "spec", "run", "cascade", "config"],
              description: "Filter `help` output by action category",
            },
            query: {
              type: "string",
              description: "Filter `help` output by keyword",
            },
            target: {
              type: "string",
              description: "Target action name when calling `schema`",
            },
            detail: {
              type: "enum",
              values: ["concise", "detailed"],
              description: "Response verbosity ('concise' default or 'detailed')",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON (always JSON for `call`)" },
          },
          async run(input, ctx) {
            const parsedParams = parseJsonObjectOption(input.options.params, "params");
            const action = input.positionals.action;
            const mergedParams: Record<string, unknown> = {
              ...parsedParams,
              ...(input.options.category ? { category: input.options.category } : {}),
              ...(input.options.query ? { query: input.options.query } : {}),
              ...(input.options.detail ? { detail: input.options.detail } : {}),
              ...(action === "schema" && input.options.target
                ? { action: input.options.target }
                : {}),
            };
            return runCliAction({
              action,
              params: mergedParams,
              ctx,
              asJson: true,
            });
          },
        }),

        // ─── Inspect & Discovery ────────────────────────────────────────────
        status: cliCommand({
          summary: "Show a specific run or the current project's Spec Harness overview",
          positionals: [
            { name: "runId", description: "Optional run ID", required: false },
          ],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            project: { type: "string", description: "Target BB project ID" },
            detailed: { type: "boolean", description: "Include full metadata, fingerprints, and expanded records" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const runId = input.options.run ?? input.positionals.runId;
            return runCliAction({
              action: "status",
              params: {
                ...(runId ? { runId } : {}),
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.detailed ? { detail: "detailed" } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const rec = res as Record<string, unknown>;
                if (rec.mode === "project_overview") {
                  const runs = Array.isArray(rec.activeRuns)
                    ? (rec.activeRuns as Array<Record<string, unknown>>)
                    : [];
                  const changes = Array.isArray(rec.availableOpenSpecChanges)
                    ? (rec.availableOpenSpecChanges as Array<Record<string, unknown>>)
                    : [];
                  return [
                    `Spec Harness [${String(rec.projectKey ?? rec.bbProjectId ?? "global")}] · mode=${String(rec.specStorageMode)} · root=${String(rec.openspecRoot ?? "(unresolved)")} (${String(rec.specLocation ?? "auto")})`,
                    `Active runs: ${runs.length} | OpenSpec changes: ${changes.length} | Cooldowns: ${Array.isArray(rec.activeCooldowns) ? rec.activeCooldowns.length : 0}`,
                    ...runs.map(
                      (r) =>
                        `- ${String(r.runId)} [${String(r.changeId)}] ${String(r.track)} · ${String(r.stage)} (${String(r.status)}) · P0/P1=${String(r.openBlockingFindings ?? 0)}`,
                    ),
                  ].join("\n");
                }
                return formatRunSummaryLine(res);
              },
            });
          },
        }),

        dashboard: cliCommand({
          summary: "Show Spec Harness dashboard summary (concise by default; pass --detailed for full payload)",
          options: {
            project: { type: "string", description: "Filter runs to one BB project ID" },
            "active-only": { type: "boolean", description: "Only list active (non-completed/non-failed) runs" },
            limit: { type: "integer", min: 1, max: 50, description: "Max runs to return (default 15)" },
            detailed: { type: "boolean", description: "Include full settings, all projects, and model health" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "dashboard",
              params: {
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["active-only"] ? { activeOnly: true } : {}),
                ...(input.options.limit !== undefined ? { limit: input.options.limit } : {}),
                ...(input.options.detailed ? { detail: "detailed" } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const dash = res as {
                  runs: Array<
                    | { run: Record<string, unknown>; openBlockingFindings: number }
                    | {
                        runId: string;
                        projectName: string;
                        changeId: string;
                        track: string;
                        stage: string;
                        status: string;
                        openBlockingFindings: number;
                      }
                  >;
                  projects?: unknown[];
                  configuredProjectsCount?: number;
                  totalNeedsAttention: number;
                };
                const projectCount = dash.projects?.length ?? dash.configuredProjectsCount ?? 0;
                return [
                  `Spec Harness: ${dash.runs.length} run(s), ${projectCount} project(s), ${dash.totalNeedsAttention} attention item(s)`,
                  ...dash.runs.slice(0, 10).map((s) =>
                    "run" in s
                      ? `- ${String(s.run.id)} [${String(s.run.projectName)}/${String(s.run.changeId)}] ${String(s.run.track)} · ${String(s.run.stage)} (${String(s.run.status)}) · P0/P1=${s.openBlockingFindings}`
                      : `- ${s.runId} [${s.projectName}/${s.changeId}] ${s.track} · ${s.stage} (${s.status}) · P0/P1=${s.openBlockingFindings}`,
                  ),
                ].join("\n");
              },
            });
          },
        }),

        doctor: cliCommand({
          summary: "Check live BB providers, stage cascade counts, cooldowns, and external spec mode",
          options: {
            host: { type: "string", description: "Optional BB host ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "doctor",
              params: input.options.host ? { hostId: input.options.host } : {},
              ctx,
              asJson: true,
            });
          },
        }),

        providers: cliCommand({
          summary: "List live BB providers and models available on the host (supports filtering & limit)",
          options: {
            host: { type: "string", description: "Optional BB host ID" },
            provider: { type: "string", description: "Filter to one providerId (e.g. pi, codex, antigravity-pro)" },
            query: { type: "string", description: "Substring filter on model ID or displayName" },
            limit: { type: "integer", min: 1, max: 100, description: "Max models per provider (default 20)" },
            detailed: { type: "boolean", description: "Include verbose model descriptions" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "providers.list",
              params: {
                ...(input.options.host ? { hostId: input.options.host } : {}),
                ...(input.options.provider ? { providerId: input.options.provider } : {}),
                ...(input.options.query ? { query: input.options.query } : {}),
                ...(input.options.limit !== undefined ? { limit: input.options.limit } : {}),
                ...(input.options.detailed ? { detail: "detailed" } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const data = res as {
                  providers: Array<{
                    providerId: string;
                    available: boolean;
                    totalModels?: number;
                    models: Array<{ model: string }>;
                  }>;
                };
                return data.providers
                  .map(
                    (p) =>
                      `- ${p.providerId}: ${p.available ? "available" : "unavailable"} (${p.models.length}/${p.totalModels ?? p.models.length} models)`,
                  )
                  .join("\n");
              },
            });
          },
        }),

        // ─── External-First OpenSpec Commands ───────────────────────────────
        "spec list": cliCommand({
          summary: "List active OpenSpec changes and resolved external/in-repo storage root",
          aliases: ["changes"],
          options: {
            project: { type: "string", description: "Target BB project ID (defaults to current thread project)" },
            environment: { type: "string", description: "Optional worktree/environment ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "spec.list",
              params: {
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.environment ? { environmentId: input.options.environment } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const listed = res as {
                  openspecRoot: string | null;
                  specLocation: string;
                  changes: Array<{
                    id: string;
                    title: string;
                    tasksCompleted: number;
                    tasksTotal: number;
                  }>;
                };
                const header = `OpenSpec root: ${listed.openspecRoot ?? "(none)"} [${listed.specLocation}]`;
                if (listed.changes.length === 0) {
                  return `${header}\nNo active OpenSpec changes found.`;
                }
                return [
                  header,
                  ...listed.changes.map(
                    (c) => `- ${c.id}: ${c.title} (${c.tasksCompleted}/${c.tasksTotal} tasks)`,
                  ),
                ].join("\n");
              },
            });
          },
        }),

        "spec create": cliCommand({
          summary: "Create a new OpenSpec change in the external (zero-intrusion) or configured directory",
          positionals: [
            { name: "changeId", description: "Safe kebab-case change ID", required: true },
          ],
          options: {
            project: { type: "string", description: "Target BB project ID" },
            environment: { type: "string", description: "Optional environment/worktree ID" },
            title: { type: "string", description: "Human-readable change title" },
            proposal: { type: "string", stdin: true, description: "proposal.md content" },
            design: { type: "string", description: "Optional design.md content" },
            tasks: { type: "string", description: "tasks.md checklist content" },
            overwrite: { type: "boolean", description: "Overwrite if change directory already exists" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "spec.create",
              params: {
                changeId: input.positionals.changeId,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.environment ? { environmentId: input.options.environment } : {}),
                ...(input.options.title ? { title: input.options.title } : {}),
                ...(input.options.proposal !== undefined ? { proposal: input.options.proposal } : {}),
                ...(input.options.design !== undefined ? { design: input.options.design } : {}),
                ...(input.options.tasks !== undefined ? { tasks: input.options.tasks } : {}),
                ...(input.options.overwrite ? { overwrite: true } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const r = res as { changePath: string; specLocation: string; createdFiles: string[] };
                return `Created OpenSpec change at ${r.changePath} [${r.specLocation}] (${r.createdFiles.join(", ")}).`;
              },
            });
          },
        }),

        "spec read": cliCommand({
          summary: "Read proposal.md, design.md, tasks.md, and specs/** for an OpenSpec change",
          positionals: [
            { name: "changeId", description: "OpenSpec change ID", required: true },
          ],
          options: {
            project: { type: "string", description: "Target BB project ID" },
            environment: { type: "string", description: "Optional environment/worktree ID" },
            files: {
              type: "string",
              description: "Comma-separated sections to read (proposal,design,tasks,specs)",
            },
            "max-chars": {
              type: "integer",
              min: 1000,
              max: 64000,
              description: "Total character budget across returned content",
            },
            detailed: { type: "boolean", description: "Use larger 64000 char budget" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const filesList = input.options.files
              ? input.options.files
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
              : undefined;
            return runCliAction({
              action: "spec.read",
              params: {
                changeId: input.positionals.changeId,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.environment ? { environmentId: input.options.environment } : {}),
                ...(filesList && filesList.length > 0 ? { files: filesList } : {}),
                ...(input.options["max-chars"] !== undefined
                  ? { maxChars: input.options["max-chars"] }
                  : {}),
                ...(input.options.detailed ? { detail: "detailed" } : {}),
              },
              ctx,
              asJson: true,
            });
          },
        }),

        "spec update": cliCommand({
          summary: "Update a file inside an OpenSpec change (proposal.md, design.md, tasks.md, specs/<cap>/spec.md)",
          positionals: [
            { name: "changeId", description: "OpenSpec change ID", required: true },
            { name: "relativePath", description: "File path relative to change folder", required: true },
          ],
          options: {
            project: { type: "string", description: "Target BB project ID" },
            environment: { type: "string", description: "Optional environment/worktree ID" },
            content: {
              type: "string",
              required: true,
              stdin: true,
              description: "Full markdown content (supports --content-stdin)",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "spec.update",
              params: {
                changeId: input.positionals.changeId,
                relativePath: input.positionals.relativePath,
                content: input.options.content,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.environment ? { environmentId: input.options.environment } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const r = res as { filePath: string; bytesWritten: number };
                return `Updated ${r.filePath} (${r.bytesWritten} bytes).`;
              },
            });
          },
        }),

        "spec validate": cliCommand({
          summary: "Validate an OpenSpec change in its external or in-repo directory",
          positionals: [
            { name: "changeId", description: "OpenSpec change ID", required: true },
          ],
          options: {
            project: { type: "string", description: "Target BB project ID" },
            environment: { type: "string", description: "Optional environment/worktree ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "spec.validate",
              params: {
                changeId: input.positionals.changeId,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.environment ? { environmentId: input.options.environment } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const r = res as { passed: boolean; output: string };
                return `${r.passed ? "PASSED" : "FAILED"}: ${r.output}`;
              },
            });
          },
        }),

        "spec archive": cliCommand({
          summary: "Archive an OpenSpec change inside its external or in-repo directory",
          positionals: [
            { name: "changeId", description: "OpenSpec change ID", required: true },
          ],
          options: {
            project: { type: "string", description: "Target BB project ID" },
            environment: { type: "string", description: "Optional environment/worktree ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "spec.archive",
              params: {
                changeId: input.positionals.changeId,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.environment ? { environmentId: input.options.environment } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const r = res as { passed: boolean; output: string };
                return `${r.passed ? "ARCHIVED" : "FAILED"}: ${r.output}`;
              },
            });
          },
        }),

        // ─── Run Lifecycle, Approvals & Wave Control ────────────────────────
        route: cliCommand({
          summary:
            "Assess whether a task should run directly in main chat (direct) or enter Spec Harness (lite | standard | strict)",
          options: {
            summary: { type: "string", description: "Short task summary" },
            files: { type: "integer", min: 0, max: 10_000, description: "Estimated changed files count" },
            lines: { type: "integer", min: 0, max: 1_000_000, description: "Estimated changed lines count" },
            "cross-module": { type: "boolean", description: "Requires cross-module contract coordination" },
            parallel: { type: "boolean", description: "Requires multi-slice parallel execution" },
            risk: {
              type: "string",
              repeatable: true,
              split: ",",
              description: "High-risk signal(s) (comma-separated or repeated)",
            },
            track: {
              type: "enum",
              values: TRACKS,
              description: "Explicit track requested by user: lite | standard | strict",
            },
            "force-harness": {
              type: "boolean",
              description: "Force Spec Harness orchestration even for small changes",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.assess_route",
              params: {
                ...(input.options.summary !== undefined
                  ? { summary: input.options.summary }
                  : {}),
                ...(input.options.files !== undefined
                  ? { estimatedFiles: input.options.files }
                  : {}),
                ...(input.options.lines !== undefined
                  ? { estimatedLines: input.options.lines }
                  : {}),
                ...(input.options["cross-module"] ? { crossModule: true } : {}),
                ...(input.options.parallel ? { needsParallel: true } : {}),
                ...(input.options.risk.length > 0
                  ? { highRiskSignals: input.options.risk }
                  : {}),
                ...(input.options.track ? { explicitTrack: input.options.track } : {}),
                ...(input.options["force-harness"] ? { forceHarness: true } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const r = res as {
                  decision: string;
                  recommendedTrack: string;
                  difficultyTier: string;
                  suggestedEfficiencyPreset: string;
                  reasons: string[];
                  guidance: string;
                };
                return [
                  `Route: decision=${r.decision} | track=${r.recommendedTrack} | tier=${r.difficultyTier} | preset=${r.suggestedEfficiencyPreset}`,
                  ...(r.reasons.length > 0 ? [`Reasons: ${r.reasons.join(" ")}`] : []),
                  `Guidance: ${r.guidance}`,
                ].join("\n");
              },
            });
          },
        }),

        start: cliCommand({
          summary: "Start a deterministic Spec Harness delivery run for an OpenSpec change",
          positionals: [
            { name: "changeId", description: "OpenSpec change ID", required: false },
          ],
          options: {
            change: { type: "string", description: "OpenSpec change ID (alternative to positional)" },
            project: { type: "string", description: "Target BB project ID" },
            environment: { type: "string", description: "Optional environment/worktree ID" },
            track: { type: "enum", values: TRACKS, description: "Explicit delivery track: lite | standard | strict" },
            "entry-mode": {
              type: "enum",
              values: ENTRY_MODES,
              description: "Entry mode: auto (dynamic ephemeral profile) | explicit (default when --track is set)",
            },
            profile: {
              type: "string",
              stdin: true,
              description: "Optional JSON ephemeralProfile object { difficultyTier, difficultySignals, rationale, profileOverrides? } (supports --profile-stdin)",
            },
            title: { type: "string", description: "Optional display title" },
            "auto-approve-plan": { type: "boolean", description: "Auto-approve generated Wave DAG plan" },
            "skip-plan": {
              type: "boolean",
              description: "Express Handoff: skip plan stage and jump straight to waves once user approved the blueprint (auto or standard with --waves)",
            },
            "initial-plan-draft": {
              type: "boolean",
              description: "Validate parent-authored --waves into a plan:draft awaiting Touchpoint 2 approval without spawning a planner child thread",
            },
            "plan-summary": {
              type: "string",
              description: "Concise blueprint summary stored with --initial-plan-draft or --skip-plan",
            },
            "settled-decisions": {
              type: "string",
              stdin: true,
              description: "JSON array of initial Touchpoint 1 Settled Decisions [{ topic, decision, rationale?, decisionClass? }] (supports --settled-decisions-stdin)",
            },
            "parent-thread": {
              type: "string",
              description: "Explicit origin parent thread ID (defaults to current caller thread when bindOriginParentThread is enabled)",
            },
            "no-bind-parent": {
              type: "boolean",
              description: "Detach this run from the caller discussion thread (spawn top-level stage threads)",
            },
            waves: {
              type: "string",
              stdin: true,
              description: "JSON array of pre-planned waves (supports --waves-stdin)",
            },
            preflight: {
              type: "string",
              stdin: true,
              description: "Optional JSON preflight grounding object { summary?, exemplars?, callers?, risks?, negativeCases? } (supports --preflight-stdin)",
            },
            "parallel-isolation": {
              type: "enum",
              values: PARALLEL_ISOLATION_MODES,
              description: "Per-run parallel wave isolation override: auto | in_place | worktree",
            },
            options: {
              type: "string",
              stdin: true,
              description: "Optional JSON runOptionsOverride object (maxDurationMin, parallelReviewers, parallelIsolation, maxWaveConcurrency, etc.)",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const changeId = input.options.change ?? input.positionals.changeId;
            if (!changeId) {
              throw new PluginCliError("Missing required changeId.", {
                code: "missing_required",
                hint: "Pass <changeId> or --change <changeId>.",
              });
            }
            let parsedWaves: unknown;
            if (input.options.waves !== undefined) {
              try {
                const decoded = JSON.parse(input.options.waves);
                if (!Array.isArray(decoded)) {
                  throw new Error("Expected JSON array");
                }
                parsedWaves = decoded;
              } catch (err) {
                throw new PluginCliError(
                  `Invalid --waves JSON: ${err instanceof Error ? err.message : String(err)}`,
                  {
                    code: "invalid_value",
                    hint: "Pass a valid JSON array of PlannedWaveInput objects (or use --waves-stdin).",
                  },
                );
              }
            }
            let parsedSettledDecisions: unknown;
            if (input.options["settled-decisions"] !== undefined) {
              try {
                const decoded = JSON.parse(input.options["settled-decisions"]);
                if (!Array.isArray(decoded)) {
                  throw new Error("Expected JSON array");
                }
                parsedSettledDecisions = decoded;
              } catch (err) {
                throw new PluginCliError(
                  `Invalid --settled-decisions JSON: ${err instanceof Error ? err.message : String(err)}`,
                  {
                    code: "invalid_value",
                    hint: "Pass a valid JSON array of { topic, decision, rationale? } objects (or use --settled-decisions-stdin).",
                  },
                );
              }
            }
            const parsedPreflight =
              input.options.preflight !== undefined
                ? parseJsonObjectOption(input.options.preflight, "preflight")
                : undefined;
            const parsedProfile =
              input.options.profile !== undefined
                ? parseJsonObjectOption(input.options.profile, "profile")
                : undefined;
            const parsedOptions =
              input.options.options !== undefined
                ? parseJsonObjectOption(input.options.options, "options")
                : undefined;
            const mergedOptionsOverride =
              parsedOptions || input.options["parallel-isolation"]
                ? {
                    ...(parsedOptions ?? {}),
                    ...(input.options["parallel-isolation"]
                      ? { parallelIsolation: input.options["parallel-isolation"] }
                      : {}),
                  }
                : undefined;
            return runCliAction({
              action: "run.start",
              params: {
                changeId,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.environment ? { environmentId: input.options.environment } : {}),
                ...(input.options.track ? { track: input.options.track } : {}),
                ...(input.options["entry-mode"] ? { entryMode: input.options["entry-mode"] } : {}),
                ...(parsedProfile !== undefined ? { ephemeralProfile: parsedProfile } : {}),
                ...(input.options.title ? { title: input.options.title } : {}),
                ...(input.options["auto-approve-plan"] ? { autoApprovePlan: true } : {}),
                ...(input.options["skip-plan"] ? { skipPlan: true } : {}),
                ...(input.options["initial-plan-draft"] ? { initialPlanDraft: true } : {}),
                ...(input.options["plan-summary"] ? { planSummary: input.options["plan-summary"] } : {}),
                ...(parsedSettledDecisions !== undefined
                  ? { settledDecisions: parsedSettledDecisions }
                  : {}),
                ...(input.options["parent-thread"]
                  ? {
                      originThreadId: input.options["parent-thread"],
                      ...(input.options["no-bind-parent"] ? {} : { bindParentThread: true }),
                    }
                  : {}),
                ...(input.options["no-bind-parent"] ? { bindParentThread: false } : {}),
                ...(parsedWaves !== undefined ? { waves: parsedWaves } : {}),
                ...(parsedPreflight !== undefined ? { preflight: parsedPreflight } : {}),
                ...(mergedOptionsOverride ? { optionsOverride: mergedOptionsOverride } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Started"),
            });
          },
        }),

        "plan approve": cliCommand({
          summary: "Approve a pending Wave DAG plan",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            note: { type: "string", description: "Optional approval note" },
            waves: {
              type: "string",
              stdin: true,
              description: "Optional JSON array of revised waves replacing the draft upon approval (supports --waves-stdin)",
            },
            profile: {
              type: "string",
              stdin: true,
              description: "Optional JSON ephemeralProfile override applied during plan approval (supports --profile-stdin)",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            let parsedWaves: unknown;
            if (input.options.waves !== undefined) {
              try {
                const decoded = JSON.parse(input.options.waves);
                if (!Array.isArray(decoded)) throw new Error("Expected JSON array");
                parsedWaves = decoded;
              } catch (err) {
                throw new PluginCliError(
                  `Invalid --waves JSON: ${err instanceof Error ? err.message : String(err)}`,
                  { code: "invalid_value" },
                );
              }
            }
            const parsedProfile =
              input.options.profile !== undefined
                ? parseJsonObjectOption(input.options.profile, "profile")
                : undefined;
            return runCliAction({
              action: "plan.approve",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.note ? { note: input.options.note } : {}),
                ...(parsedWaves !== undefined ? { waves: parsedWaves } : {}),
                ...(parsedProfile !== undefined ? { ephemeralProfile: parsedProfile } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Approved plan for"),
            });
          },
        }),

        "plan update-draft": cliCommand({
          summary: "Update a waiting Wave DAG plan draft in-place without spawning a planner child thread",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            summary: { type: "string", description: "Updated Wave DAG summary" },
            waves: {
              type: "string",
              stdin: true,
              description: "JSON array of updated waves (supports --waves-stdin)",
            },
            profile: {
              type: "string",
              stdin: true,
              description: "Updated JSON ephemeralProfile object (supports --profile-stdin)",
            },
            preflight: {
              type: "string",
              stdin: true,
              description: "Updated JSON preflight grounding object (supports --preflight-stdin)",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            let parsedWaves: unknown;
            if (input.options.waves !== undefined) {
              try {
                const decoded = JSON.parse(input.options.waves);
                if (!Array.isArray(decoded)) throw new Error("Expected JSON array");
                parsedWaves = decoded;
              } catch (err) {
                throw new PluginCliError(
                  `Invalid --waves JSON: ${err instanceof Error ? err.message : String(err)}`,
                  { code: "invalid_value" },
                );
              }
            }
            const parsedProfile =
              input.options.profile !== undefined
                ? parseJsonObjectOption(input.options.profile, "profile")
                : undefined;
            const parsedPreflight =
              input.options.preflight !== undefined
                ? parseJsonObjectOption(input.options.preflight, "preflight")
                : undefined;
            return runCliAction({
              action: "plan.update_draft",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.summary ? { summary: input.options.summary } : {}),
                ...(parsedWaves !== undefined ? { waves: parsedWaves } : {}),
                ...(parsedProfile !== undefined ? { ephemeralProfile: parsedProfile } : {}),
                ...(parsedPreflight !== undefined ? { preflight: parsedPreflight } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Updated plan draft for"),
            });
          },
        }),

        "plan reject": cliCommand({
          summary: "Reject a pending Wave DAG plan with revision feedback",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            feedback: { type: "string", description: "Revision feedback for the planner" },
            note: { type: "string", description: "Alias for --feedback" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const feedback = input.options.feedback ?? input.options.note;
            if (!feedback?.trim()) {
              throw new PluginCliError("plan reject requires non-empty --feedback <text>.", {
                code: "missing_required",
              });
            }
            return runCliAction({
              action: "plan.reject",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                feedback,
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Requested plan revision for"),
            });
          },
        }),

        "clarify answer": cliCommand({
          summary: "Answer a pending clarification question and lock it as a Settled Decision",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            id: { type: "string", description: "Clarification ID (auto-selected when single pending)" },
            answer: { type: "string", description: "Operator answer text" },
            note: { type: "string", description: "Alias for --answer" },
            topic: { type: "string", description: "Optional topic for the settled decision" },
            "no-lock": { type: "boolean", description: "Do not lock as a Settled Decision" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const answer = input.options.answer ?? input.options.note;
            if (!answer?.trim()) {
              throw new PluginCliError("clarify answer requires non-empty --answer <text>.", {
                code: "missing_required",
              });
            }
            return runCliAction({
              action: "clarify.answer",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.id ? { clarificationId: input.options.id } : {}),
                answer,
                ...(input.options.topic ? { topic: input.options.topic } : {}),
                ...(input.options["no-lock"] ? { lockAsSettledDecision: false } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Answered clarification on"),
            });
          },
        }),

        "clarify dismiss": cliCommand({
          summary: "Dismiss a pending clarification question",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            id: { type: "string", description: "Clarification ID" },
            note: { type: "string", description: "Optional dismissal note" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "clarify.dismiss",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.id ? { clarificationId: input.options.id } : {}),
                ...(input.options.note ? { note: input.options.note } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Dismissed clarification on"),
            });
          },
        }),

        "decision add": cliCommand({
          summary: "Pin an immutable Settled Decision on a run",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            topic: { type: "string", required: true, description: "Decision topic" },
            decision: { type: "string", required: true, description: "Locked decision rule" },
            rationale: { type: "string", description: "Optional rationale" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "decision.add",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                topic: input.options.topic,
                decision: input.options.decision,
                ...(input.options.rationale ? { rationale: input.options.rationale } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Pinned decision on"),
            });
          },
        }),

        "amendment approve": cliCommand({
          summary: "Approve a pending spec amendment (optionally expanding wave allowedScope atomically)",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            id: { type: "string", description: "Amendment ID (auto-selected when single pending)" },
            note: { type: "string", description: "Optional approval note" },
            "add-scope": {
              type: "string",
              repeatable: true,
              split: ",",
              description: "Optional repo-relative paths/globs to add to wave allowedScope",
            },
            wave: { type: "string", description: "Optional target waveKey when expanding scope" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "amendment.approve",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.id ? { amendmentId: input.options.id } : {}),
                ...(input.options.note ? { note: input.options.note } : {}),
                ...(input.options["add-scope"].length > 0
                  ? { applyScopeAdditions: input.options["add-scope"] }
                  : {}),
                ...(input.options.wave ? { targetWaveKey: input.options.wave } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Approved amendment on"),
            });
          },
        }),

        "amendment reject": cliCommand({
          summary: "Reject a pending spec amendment",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            id: { type: "string", description: "Amendment ID (auto-selected when single pending)" },
            note: { type: "string", description: "Optional rejection reason" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "amendment.reject",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.id ? { amendmentId: input.options.id } : {}),
                ...(input.options.note ? { note: input.options.note } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Rejected amendment on"),
            });
          },
        }),

        "finding waive": cliCommand({
          summary: "Waive a review finding with operator rationale (P0 gated by p0WaiverPolicy)",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            id: { type: "string", required: true, description: "Finding ID" },
            reason: { type: "string", required: true, description: "Waiver rationale" },
            "human-confirmed": {
              type: "boolean",
              description: "Explicit human confirmation flag (effective only under ui_or_explicit_chat)",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "finding.waive",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                findingId: input.options.id,
                reason: input.options.reason,
                ...(input.options["human-confirmed"] ? { humanConfirmed: true } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => {
                const rec = res as Record<string, unknown>;
                return rec.pendingHumanApproval
                  ? formatRunSummaryLine(res, "Recorded P0 waiver request (awaiting human UI confirmation) on")
                  : formatRunSummaryLine(res, "Waived finding on");
              },
            });
          },
        }),

        "finding uphold": cliCommand({
          summary: "Uphold a disputed review finding and send mandatory fix guidance to remediation",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            id: { type: "string", required: true, description: "Finding ID" },
            guidance: { type: "string", description: "Concrete fix guidance" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "finding.uphold",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                findingId: input.options.id,
                ...(input.options.guidance ? { guidance: input.options.guidance } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Upheld finding on"),
            });
          },
        }),

        "finding approve-p0": cliCommand({
          summary:
            "Approve a pending P0 waiver request (requires ui_or_explicit_chat + --human-confirmed; under default human_ui_only use BB Workbench/Thread Sidebar)",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            id: { type: "string", required: true, description: "Finding ID" },
            note: { type: "string", description: "Optional confirmation note" },
            "human-confirmed": { type: "boolean", description: "Explicit confirmation flag" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "finding.approve_p0_waiver",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                findingId: input.options.id,
                ...(input.options.note ? { note: input.options.note } : {}),
                ...(input.options["human-confirmed"] ? { humanConfirmed: true } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Approved P0 waiver on"),
            });
          },
        }),

        "finding reject-p0": cliCommand({
          summary: "Reject a pending P0 waiver request and require remediation fix",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            id: { type: "string", required: true, description: "Finding ID" },
            guidance: { type: "string", description: "Mandatory fix guidance" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "finding.reject_p0_waiver",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                findingId: input.options.id,
                ...(input.options.guidance ? { guidance: input.options.guidance } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Rejected P0 waiver on"),
            });
          },
        }),

        "finding reopen": cliCommand({
          summary: "Reopen a previously fixed or waived finding",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            id: { type: "string", required: true, description: "Finding ID" },
            note: { type: "string", description: "Optional reopen note" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "finding.reopen",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                findingId: input.options.id,
                ...(input.options.note ? { note: input.options.note } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Reopened finding on"),
            });
          },
        }),

        "oversight focus": cliCommand({
          summary: "Pin architectural audit focus item(s) onto an active run for Blind Review",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            item: { type: "string", required: true, description: "Architectural checkpoint item" },
            note: { type: "string", description: "Optional oversight note" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "oversight.add_focus",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                items: [input.options.item],
                ...(input.options.note ? { note: input.options.note } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Pinned review focus on"),
            });
          },
        }),

        "oversight approve-milestone": cliCommand({
          summary: "Approve pending parent architectural milestone check-in and enter Blind Review",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            note: { type: "string", description: "Approval note" },
            focus: { type: "string", description: "Optional architectural focus item to pin for Blind Review" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "oversight.approve_milestone",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.note ? { note: input.options.note } : {}),
                ...(input.options.focus ? { reviewFocus: [input.options.focus] } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Approved milestone oversight on"),
            });
          },
        }),

        "oversight approve-delivery": cliCommand({
          summary: "Sign off final delivery before OpenSpec archive & local commit",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            note: { type: "string", description: "Final sign-off note" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "oversight.approve_delivery",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.note ? { note: input.options.note } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Signed off final delivery on"),
            });
          },
        }),

        "oversight request-remediation": cliCommand({
          summary: "File a blocking P0/P1 architectural finding and route directly to remediation",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            severity: {
              type: "enum",
              values: ["P0", "P1"] as const,
              required: true,
              description: "Blocking severity (P0 | P1)",
            },
            title: { type: "string", required: true, description: "Concrete defect title" },
            detail: { type: "string", required: true, description: "Root cause and impact" },
            file: { type: "string", description: "Repo-relative file path" },
            fix: { type: "string", description: "Required architectural fix guidance" },
            summary: { type: "string", description: "Overall remediation summary" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "oversight.request_remediation",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.summary ? { summary: input.options.summary } : {}),
                findings: [
                  {
                    severity: input.options.severity,
                    title: input.options.title,
                    detail: input.options.detail,
                    ...(input.options.file ? { file: input.options.file } : {}),
                    ...(input.options.fix ? { fix: input.options.fix } : {}),
                  },
                ],
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Requested parent remediation on"),
            });
          },
        }),

        "wave retry": cliCommand({
          summary: "Retry a failed or rolled-back worktree wave slice",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            wave: { type: "string", description: "Wave ID (auto-selected when single failed wave)" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "wave.retry",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.wave ? { waveId: input.options.wave } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Retried wave on"),
            });
          },
        }),

        "wave cleanup": cliCommand({
          summary: "Clean up a slice worktree",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            wave: { type: "string", required: true, description: "Explicit wave ID" },
            force: { type: "boolean", description: "Force removal even if dirty/unmerged" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "wave.cleanup",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                waveId: input.options.wave,
                ...(input.options.force ? { force: true } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const r = res as { removed: boolean; waveId: string; retainedReason: string | null };
                return r.removed
                  ? `Cleaned worktree for wave ${r.waveId}.`
                  : `Retained worktree for wave ${r.waveId}: ${r.retainedReason ?? "unknown"}`;
              },
            });
          },
        }),

        "wave expand-scope": cliCommand({
          summary: "Atomically append repo-relative paths/globs to a wave's allowedScope",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            wave: { type: "string", description: "Target waveKey (e.g. w1) or waveId; omit for active wave" },
            paths: {
              type: "string",
              required: true,
              repeatable: true,
              split: ",",
              description: "Repo-relative file paths/globs (comma-separated or repeated)",
            },
            reason: { type: "string", description: "Audit rationale for expanding scope" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const waveTarget = input.options.wave?.trim();
            const isWaveId = Boolean(waveTarget?.startsWith("wave_"));
            return runCliAction({
              action: "wave.expand_scope",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(waveTarget
                  ? isWaveId
                    ? { waveId: waveTarget }
                    : { waveKey: waveTarget }
                  : {}),
                paths: input.options.paths,
                ...(input.options.reason ? { reason: input.options.reason } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Expanded wave scope on"),
            });
          },
        }),

        "wave replan": cliCommand({
          summary:
            "2-Strike Diagnostic Slice Replan: revise a failed/rolled_back/pending slice brief/tier or split into 2-3 smaller slices",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            wave: { type: "string", description: "Target waveKey (e.g. w2) or waveId" },
            diagnosis: {
              type: "string",
              required: true,
              stdin: true,
              description: "Root-cause diagnosis (>=10 chars; supports --diagnosis-stdin)",
            },
            title: { type: "string", description: "Revised wave title (in-place revision)" },
            "worker-tier": {
              type: "enum",
              values: WAVE_WORKER_TIERS,
              description: "Target worker tier: standard | strong",
            },
            "shape-reason": {
              type: "string",
              description: "Short rationale for workerTier selection",
            },
            "isolation-hint": {
              type: "enum",
              values: PARALLEL_ISOLATION_MODES,
              description: "Optional isolation hint: auto | in_place | worktree",
            },
            scope: {
              type: "string",
              description: "Comma-separated replacement allowedScope paths",
            },
            tasks: {
              type: "string",
              stdin: true,
              description: "JSON string[] of revised taskItems (supports --tasks-stdin)",
            },
            verify: {
              type: "string",
              stdin: true,
              description: "JSON string[] of revised verifyCommands (supports --verify-stdin)",
            },
            split: {
              type: "string",
              stdin: true,
              description: "JSON array of 2-3 replacement PlannedWaveInput objects (supports --split-stdin)",
            },
            "no-dispatch": {
              type: "boolean",
              description: "Update the DAG without immediately dispatching",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const parseJsonArrayOption = (raw: string | undefined, name: string): unknown[] | undefined => {
              if (raw === undefined) return undefined;
              try {
                const decoded = JSON.parse(raw);
                if (!Array.isArray(decoded)) throw new Error("expected a JSON array");
                return decoded;
              } catch (err) {
                throw new PluginCliError(
                  `Invalid --${name} JSON: ${err instanceof Error ? err.message : String(err)}`,
                  { code: "invalid_value" },
                );
              }
            };
            const waveTarget = input.options.wave?.trim();
            const isWaveId = Boolean(waveTarget?.startsWith("wave_"));
            const parsedTasks = parseJsonArrayOption(input.options.tasks, "tasks");
            const parsedVerify = parseJsonArrayOption(input.options.verify, "verify");
            const parsedSplit = parseJsonArrayOption(input.options.split, "split");
            const parsedScope =
              input.options.scope !== undefined
                ? input.options.scope
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean)
                : undefined;
            return runCliAction({
              action: "wave.replan_slice",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(waveTarget
                  ? isWaveId
                    ? { waveId: waveTarget }
                    : { waveKey: waveTarget }
                  : {}),
                diagnosis: input.options.diagnosis,
                ...(input.options.title ? { title: input.options.title } : {}),
                ...(input.options["worker-tier"]
                  ? { workerTier: input.options["worker-tier"] }
                  : {}),
                ...(input.options["shape-reason"]
                  ? { shapeReason: input.options["shape-reason"] }
                  : {}),
                ...(input.options["isolation-hint"]
                  ? { isolationHint: input.options["isolation-hint"] }
                  : {}),
                ...(parsedScope !== undefined ? { allowedScope: parsedScope } : {}),
                ...(parsedTasks !== undefined ? { taskItems: parsedTasks } : {}),
                ...(parsedVerify !== undefined ? { verifyCommands: parsedVerify } : {}),
                ...(parsedSplit !== undefined ? { splitIntoWaves: parsedSplit } : {}),
                ...(input.options["no-dispatch"] ? { autoDispatch: false } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Replanned wave slice on"),
            });
          },
        }),

        "run options": cliCommand({
          summary: "Update per-run budget, review panel size, or parallel isolation overrides without mutating global settings",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            "max-duration-min": { type: "integer", min: 5, max: 1440, description: "Per-run active execution duration limit (minutes)" },
            "max-tokens": { type: "integer", min: 10000, max: 100000000, description: "Per-run token budget override" },
            "max-review-rounds": { type: "integer", min: 1, max: 20, description: "Per-run max review rounds" },
            "max-premise-strikes": { type: "integer", min: 1, max: 10, description: "Per-run 2-Strike circuit breaker threshold" },
            "parallel-reviewers": { type: "integer", min: 1, max: 3, description: "Per-run blind review panel size (1-3)" },
            "parallel-isolation": {
              type: "enum",
              values: PARALLEL_ISOLATION_MODES,
              description: "Per-run parallel isolation mode: auto | in_place | worktree",
            },
            "max-wave-concurrency": { type: "integer", min: 1, max: 4, description: "Per-run max concurrent parallel slices (1-4)" },
            "enable-parallel-worktrees": {
              type: "enum",
              values: ["true", "false"],
              description: "Enable or disable parallel worktrees for this run",
            },
            "human-confirmed": {
              type: "boolean",
              description: "Explicit confirmation after user approval when raising hit budget caps",
            },
            "efficiency-preset": {
              type: "enum",
              values: EFFICIENCY_PRESET_IDS,
              description: "Per-run efficiency preset: balanced | fast | strict_audit",
            },
            ...EFFICIENCY_CLI_OPTIONS,
            params: { type: "string", stdin: true, description: "Additional runOptionsOverride JSON object" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const extra = parseJsonObjectOption(input.options.params, "params");
            const extraEfficiency =
              extra.efficiency && typeof extra.efficiency === "object"
                ? (extra.efficiency as Record<string, unknown>)
                : undefined;
            const efficiencyPatch = extractEfficiencyPatchFromCli(
              input.options as Record<string, unknown>,
              extraEfficiency,
            );
            const options: Record<string, unknown> = {
              ...extra,
              ...(input.options["max-duration-min"] !== undefined
                ? { maxDurationMin: input.options["max-duration-min"] }
                : {}),
              ...(input.options["max-tokens"] !== undefined
                ? { maxTokens: input.options["max-tokens"] }
                : {}),
              ...(input.options["max-review-rounds"] !== undefined
                ? { maxReviewRounds: input.options["max-review-rounds"] }
                : {}),
              ...(input.options["max-premise-strikes"] !== undefined
                ? { maxPremiseStrikes: input.options["max-premise-strikes"] }
                : {}),
              ...(input.options["parallel-reviewers"] !== undefined
                ? { parallelReviewers: input.options["parallel-reviewers"] }
                : {}),
              ...(input.options["parallel-isolation"]
                ? { parallelIsolation: input.options["parallel-isolation"] }
                : {}),
              ...(input.options["max-wave-concurrency"] !== undefined
                ? { maxWaveConcurrency: input.options["max-wave-concurrency"] }
                : {}),
              ...(input.options["enable-parallel-worktrees"] !== undefined
                ? {
                    enableParallelWorktrees: parseBoolEnum(
                      input.options["enable-parallel-worktrees"],
                    ),
                  }
                : {}),
              ...(Object.keys(efficiencyPatch).length > 0
                ? { efficiency: efficiencyPatch }
                : {}),
            };
            return runCliAction({
              action: "run.update_options",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options["efficiency-preset"]
                  ? { efficiencyPreset: input.options["efficiency-preset"] }
                  : {}),
                ...(input.options["human-confirmed"] ? { humanConfirmed: true } : {}),
                options,
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Updated run options on"),
            });
          },
        }),

        switch: cliCommand({
          summary: "Switch active stage to the next healthy model candidate",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            reason: { type: "string", description: "Switch reason" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.switch_model",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.reason ? { reason: input.options.reason } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Switched model on"),
            });
          },
        }),

        advance: cliCommand({
          summary: "Force-advance or dispatch the next stage on a run",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.advance",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Advanced"),
            });
          },
        }),

        pause: cliCommand({
          summary: "Pause an active run and stop its running child threads",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            reason: { type: "string", description: "Optional pause reason" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.pause",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                ...(input.options.reason ? { reason: input.options.reason } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Paused"),
            });
          },
        }),

        resume: cliCommand({
          summary: "Resume a paused or blocked run",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.resume",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Resumed"),
            });
          },
        }),

        gates: cliCommand({
          summary: "Run Host fast, milestone, or external holdout gates immediately",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            kind: {
              type: "enum",
              values: ["fast", "milestone", "holdout"],
              default: "fast",
              description: "Gate suite kind",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.run_gates",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                kind: input.options.kind,
              },
              ctx,
              asJson: true,
            });
          },
        }),

        probe: cliCommand({
          summary: "Probe parallel worktree wave side-effect liveness",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.probe_liveness",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
              },
              ctx,
              asJson: true,
            });
          },
        }),

        rollback: cliCommand({
          summary: "Roll back a run to a wave checkpoint",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            checkpoint: { type: "string", required: true, description: "Checkpoint ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.rollback",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
                checkpointId: input.options.checkpoint,
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => formatRunSummaryLine(res, "Rolled back"),
            });
          },
        }),

        "run preview": cliCommand({
          summary: "Show a run's workspace git diff stat and OpenSpec task progress",
          positionals: [{ name: "runId", description: "Run ID", required: false }],
          options: {
            run: { type: "string", description: "Explicit run ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.preview",
              params: {
                ...(input.options.run ?? input.positionals.runId
                  ? { runId: input.options.run ?? input.positionals.runId }
                  : {}),
              },
              ctx,
              asJson: true,
            });
          },
        }),

        "run delete": cliCommand({
          summary: "Stop active threads, clean safe worktrees, and delete a run record",
          positionals: [{ name: "runId", description: "Explicit run ID to delete", required: true }],
          options: {
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "run.delete",
              params: { runId: input.positionals.runId },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const r = res as { ok: boolean; deletedRunId: string };
                return r.ok
                  ? `Deleted run ${r.deletedRunId}.`
                  : `Run ${r.deletedRunId} was not found.`;
              },
            });
          },
        }),

        // ─── Model Cascades & Cooldowns ─────────────────────────────────────
        "cascade list": cliCommand({
          summary: "List effective per-stage model cascades (global or project)",
          options: {
            stage: { type: "enum", values: MODEL_STAGES, description: "Filter to one model stage" },
            project: { type: "string", description: "Inspect a BB project's effective cascades" },
            "project-key": { type: "string", description: "Inspect a projectKey's effective cascades" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "cascade.list",
              params: {
                ...(input.options.stage ? { stage: input.options.stage } : {}),
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const data = res as {
                  cascades: Record<
                    string,
                    Array<{ id: string; providerId: string; model: string; enabled: boolean }>
                  >;
                };
                return Object.entries(data.cascades)
                  .map(
                    ([stage, items]) =>
                      `${stage}: ${items.length ? items.map((c, i) => `${i + 1}.[${c.enabled ? "on" : "off"}] ${c.providerId}/${c.model} (${c.id})`).join(" -> ") : "(empty)"}`,
                  )
                  .join("\n");
              },
            });
          },
        }),

        "cascade seed": cliCommand({
          summary: "Seed recommended worker and review cascades from live BB providers",
          options: {
            overwrite: { type: "boolean", description: "Overwrite non-empty cascades" },
            host: { type: "string", description: "Optional BB host ID" },
            project: { type: "string", description: "Target BB project override" },
            "project-key": { type: "string", description: "Target projectKey override" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "cascade.seed",
              params: {
                ...(input.options.overwrite ? { overwrite: true } : {}),
                ...(input.options.host ? { hostId: input.options.host } : {}),
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: (res) => String((res as { summary: string }).summary),
            });
          },
        }),

        "cascade upsert": cliCommand({
          summary: "Add or update a model candidate in a stage cascade",
          options: {
            stage: { type: "enum", values: MODEL_STAGES, required: true, description: "Model stage" },
            id: { type: "string", description: "Candidate ID (auto-generated if omitted)" },
            provider: { type: "string", required: true, description: "BB provider ID (e.g. pi, codex, claude-code, antigravity-pro)" },
            model: { type: "string", required: true, description: "Model ID" },
            reasoning: { type: "string", description: "Optional reasoning level" },
            permission: { type: "enum", values: PERMISSION_MODES, description: "Permission mode" },
            label: { type: "string", description: "Optional display label" },
            enabled: { type: "enum", values: ["true", "false"], description: "Enabled state (default true)" },
            project: { type: "string", description: "Optional BB project override" },
            "project-key": { type: "string", description: "Optional projectKey override" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const id =
              input.options.id?.trim() ||
              `cand_${input.options.stage}_${Date.now().toString(36)}`;
            return runCliAction({
              action: "cascade.upsert",
              params: {
                stage: input.options.stage,
                candidate: {
                  id,
                  providerId: input.options.provider,
                  model: input.options.model,
                  ...(input.options.reasoning ? { reasoningLevel: input.options.reasoning } : {}),
                  ...(input.options.permission ? { permissionMode: input.options.permission } : {}),
                  ...(input.options.label ? { label: input.options.label } : {}),
                  enabled: parseBoolEnum(input.options.enabled) ?? true,
                },
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: () => `Saved candidate ${id} (${input.options.provider}/${input.options.model}) in ${input.options.stage}.`,
            });
          },
        }),

        "cascade move": cliCommand({
          summary: "Reorder a model candidate in a stage cascade",
          options: {
            stage: { type: "enum", values: MODEL_STAGES, required: true, description: "Model stage" },
            id: { type: "string", required: true, description: "Candidate ID" },
            direction: {
              type: "enum",
              values: ["up", "down", "top", "bottom"],
              required: true,
              description: "Move direction",
            },
            project: { type: "string", description: "Optional BB project override" },
            "project-key": { type: "string", description: "Optional projectKey override" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "cascade.move",
              params: {
                stage: input.options.stage,
                candidateId: input.options.id,
                direction: input.options.direction,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: () =>
                `Moved ${input.options.id} ${input.options.direction} in ${input.options.stage}.`,
            });
          },
        }),

        "cascade toggle": cliCommand({
          summary: "Enable or disable a model candidate",
          options: {
            stage: { type: "enum", values: MODEL_STAGES, required: true, description: "Model stage" },
            id: { type: "string", required: true, description: "Candidate ID" },
            enabled: { type: "enum", values: ["true", "false"], required: true, description: "true or false" },
            project: { type: "string", description: "Optional BB project override" },
            "project-key": { type: "string", description: "Optional projectKey override" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const enabled = input.options.enabled === "true";
            return runCliAction({
              action: "cascade.toggle",
              params: {
                stage: input.options.stage,
                candidateId: input.options.id,
                enabled,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: () =>
                `Set ${input.options.id} enabled=${String(enabled)} in ${input.options.stage}.`,
            });
          },
        }),

        "cascade remove": cliCommand({
          summary: "Remove a model candidate from a stage cascade",
          options: {
            stage: { type: "enum", values: MODEL_STAGES, required: true, description: "Model stage" },
            id: { type: "string", required: true, description: "Candidate ID" },
            project: { type: "string", description: "Optional BB project override" },
            "project-key": { type: "string", description: "Optional projectKey override" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "cascade.remove",
              params: {
                stage: input.options.stage,
                candidateId: input.options.id,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: () => `Removed ${input.options.id} from ${input.options.stage}.`,
            });
          },
        }),

        "cascade copy": cliCommand({
          summary: "Copy a model cascade from one stage to another",
          options: {
            from: { type: "enum", values: MODEL_STAGES, required: true, description: "Source stage" },
            to: { type: "enum", values: MODEL_STAGES, required: true, description: "Target stage" },
            project: { type: "string", description: "Optional BB project override" },
            "project-key": { type: "string", description: "Optional projectKey override" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "cascade.copy",
              params: {
                fromStage: input.options.from,
                toStage: input.options.to,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: () => `Copied cascade ${input.options.from} -> ${input.options.to}.`,
            });
          },
        }),

        "cascade reset-override": cliCommand({
          summary: "Reset project-level cascade overrides back to global defaults",
          options: {
            project: { type: "string", description: "Target BB project ID" },
            "project-key": { type: "string", description: "Target projectKey" },
            stage: { type: "enum", values: MODEL_STAGES, description: "Optional stage (omit to reset all)" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "cascade.reset_override",
              params: {
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
                ...(input.options.stage ? { stage: input.options.stage } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: () => "Cleared project model cascade override.",
            });
          },
        }),

        "cascade reset-cooldown": cliCommand({
          summary: "Clear failover cooldown entries (all or by key)",
          options: {
            key: { type: "string", description: "Optional health key; omit to clear all cooldowns" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "cascade.reset_cooldown",
              params: input.options.key !== undefined ? { key: input.options.key } : {},
              ctx,
              asJson: input.options.json,
              formatText: (res) => `Cleared ${(res as { cleared: number }).cleared} cooldown record(s).`,
            });
          },
        }),

        // ─── Settings, Project Config, Skills & Holdouts ────────────────────
        "settings get": cliCommand({
          summary: "Read global Spec Harness settings",
          options: {
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(_input, ctx) {
            return runCliAction({
              action: "settings.get",
              ctx,
              asJson: true,
            });
          },
        }),

        "settings set": cliCommand({
          summary: "Update global Spec Harness settings (flags and/or --params JSON)",
          options: {
            "default-entry-mode": {
              type: "enum",
              values: ENTRY_MODES,
              description: "Global default entry mode: auto (default dynamic workflow) | explicit",
            },
            "default-track": { type: "enum", values: TRACKS, description: "Global default delivery track" },
            "spec-storage-mode": {
              type: "enum",
              values: SPEC_STORAGE_MODES,
              description: "external (zero repo intrusion) or repo",
            },
            "external-specs-dir": {
              type: "string",
              description: "Custom external base dir (pass empty string '' to reset to BB hostDataDir)",
            },
            "p0-waiver-policy": {
              type: "enum",
              values: P0_WAIVER_POLICIES,
              description:
                "P0 waiver guardrail policy: human_ui_only (default; relaxing requires BB Settings UI) | ui_or_explicit_chat",
            },
            "auto-approve-plan": { type: "enum", values: ["true", "false"], description: "Auto-approve DAG plans" },
            "built-in-playbooks": {
              type: "enum",
              values: ["true", "false"],
              description: "Inject built-in stage playbooks (spec_review/preflight/plan/waves/review/remediation/simplify) into managed threads",
            },
            "bind-parent-thread": {
              type: "enum",
              values: ["true", "false"],
              description: "Bind spawned stage threads under the originating main discussion thread (default true)",
            },
            "parent-notifications": {
              type: "enum",
              values: PARENT_NOTIFICATION_MODES,
              description: "Parent thread notification mode: milestones (default curated) | off | raw_auto",
            },
            "parent-lead-autonomy": {
              type: "enum",
              values: PARENT_LEAD_AUTONOMY_MODES,
              description: "Parent Tech Lead execution autonomy: autonomous (default) | conservative",
            },
            "progress-heartbeat-min": {
              type: "integer",
              min: 0,
              max: 240,
              description: "1-line parent progress heartbeat interval in minutes (default 0 disabled, max 240)",
            },
            "auto-dispatch": { type: "enum", values: ["true", "false"], description: "Auto-dispatch next stage" },
            "auto-commit": { type: "enum", values: ["true", "false"], description: "Auto local commit on archive" },
            "parallel-reviewers": { type: "integer", min: 1, max: 3, description: "Parallel blind reviewers (1-3)" },
            "parallel-isolation": {
              type: "enum",
              values: PARALLEL_ISOLATION_MODES,
              description: "Parallel slice isolation mode: auto (default) | in_place | worktree",
            },
            "enable-parallel-worktrees": {
              type: "enum",
              values: ["true", "false"],
              description: "Allow isolated Git worktree execution for parallel slices",
            },
            "max-wave-concurrency": { type: "integer", min: 1, max: 4, description: "Max parallel slices (1-4)" },
            "max-review-rounds": { type: "integer", min: 1, max: 20, description: "Global max review rounds per run (default 3)" },
            "efficiency-preset": {
              type: "enum",
              values: EFFICIENCY_PRESET_IDS,
              description: "Global efficiency preset: balanced (default) | fast | strict_audit",
            },
            ...EFFICIENCY_CLI_OPTIONS,
            params: { type: "string", stdin: true, description: "Additional settings patch JSON object" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const extra = parseJsonObjectOption(input.options.params, "params");
            const extraBudget =
              extra.budget && typeof extra.budget === "object"
                ? (extra.budget as Record<string, unknown>)
                : {};
            const budgetPatch: Record<string, unknown> = {
              ...extraBudget,
              ...(input.options["max-review-rounds"] !== undefined
                ? { maxReviewRounds: input.options["max-review-rounds"] }
                : {}),
            };
            const extraFailover =
              extra.failover && typeof extra.failover === "object"
                ? (extra.failover as Record<string, unknown>)
                : {};
            const failoverPatch: Record<string, unknown> = {
              ...extraFailover,
              ...(input.options["parallel-reviewers"] !== undefined
                ? { parallelReviewers: input.options["parallel-reviewers"] }
                : {}),
              ...(input.options["parallel-isolation"]
                ? { parallelIsolation: input.options["parallel-isolation"] }
                : {}),
              ...(input.options["enable-parallel-worktrees"] !== undefined
                ? {
                    enableParallelWorktrees: parseBoolEnum(
                      input.options["enable-parallel-worktrees"],
                    ),
                  }
                : {}),
              ...(input.options["max-wave-concurrency"] !== undefined
                ? { maxWaveConcurrency: input.options["max-wave-concurrency"] }
                : {}),
            };
            const extraEfficiency =
              extra.efficiency && typeof extra.efficiency === "object"
                ? (extra.efficiency as Record<string, unknown>)
                : undefined;
            const efficiencyPatch = extractEfficiencyPatchFromCli(
              input.options as Record<string, unknown>,
              extraEfficiency,
            );
            const merged: Record<string, unknown> = {
              ...extra,
              ...(input.options["default-entry-mode"]
                ? { defaultEntryMode: input.options["default-entry-mode"] }
                : {}),
              ...(input.options["default-track"]
                ? { defaultTrack: input.options["default-track"] }
                : {}),
              ...(input.options["spec-storage-mode"]
                ? { specStorageMode: input.options["spec-storage-mode"] }
                : {}),
              ...(input.options["external-specs-dir"] !== undefined
                ? {
                    externalSpecsBaseDir:
                      input.options["external-specs-dir"].trim() || null,
                  }
                : {}),
              ...(input.options["p0-waiver-policy"]
                ? { p0WaiverPolicy: input.options["p0-waiver-policy"] }
                : {}),
              ...(input.options["auto-approve-plan"] !== undefined
                ? { autoApprovePlan: parseBoolEnum(input.options["auto-approve-plan"]) }
                : {}),
              ...(input.options["built-in-playbooks"] !== undefined
                ? { enableBuiltInStagePlaybooks: parseBoolEnum(input.options["built-in-playbooks"]) }
                : {}),
              ...(input.options["bind-parent-thread"] !== undefined
                ? { bindOriginParentThread: parseBoolEnum(input.options["bind-parent-thread"]) }
                : {}),
              ...(input.options["parent-notifications"]
                ? { parentMilestoneNotifications: input.options["parent-notifications"] }
                : {}),
              ...(input.options["parent-lead-autonomy"]
                ? { parentLeadAutonomy: input.options["parent-lead-autonomy"] }
                : {}),
              ...(input.options["progress-heartbeat-min"] !== undefined
                ? { parentProgressHeartbeatMin: input.options["progress-heartbeat-min"] }
                : {}),
              ...(input.options["auto-dispatch"] !== undefined
                ? { autoDispatch: parseBoolEnum(input.options["auto-dispatch"]) }
                : {}),
              ...(input.options["auto-commit"] !== undefined
                ? { autoCommitOnArchive: parseBoolEnum(input.options["auto-commit"]) }
                : {}),
              ...(Object.keys(budgetPatch).length > 0 ? { budget: budgetPatch } : {}),
              ...(Object.keys(failoverPatch).length > 0 ? { failover: failoverPatch } : {}),
              ...(input.options["efficiency-preset"]
                ? { efficiencyPreset: input.options["efficiency-preset"] }
                : {}),
              ...(Object.keys(efficiencyPatch).length > 0
                ? { efficiency: efficiencyPatch }
                : {}),
            };
            return runCliAction({
              action: "settings.update",
              params: merged,
              ctx,
              asJson: input.options.json,
              formatText: () => "Updated global Spec Harness settings.",
            });
          },
        }),

        "project info": cliCommand({
          summary: "Inspect a project's config, external/in-repo OpenSpec path, gates, holdouts, and cascades",
          options: {
            project: { type: "string", description: "Target BB project ID" },
            "project-key": { type: "string", description: "Target projectKey" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "project.info",
              params: {
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: true,
            });
          },
        }),

        "project update": cliCommand({
          summary: "Update per-project config (openspecRoot, defaultTrack, gates, antiGoodhartOverride)",
          options: {
            project: { type: "string", description: "Target BB project ID" },
            "project-key": { type: "string", description: "Target projectKey" },
            "default-entry-mode": {
              type: "enum",
              values: [...ENTRY_MODES, "inherit"],
              description: "Project default entry mode: auto | explicit | inherit",
            },
            "default-track": { type: "enum", values: [...TRACKS, "inherit"], description: "Project default track or 'inherit'" },
            "openspec-root": {
              type: "string",
              description: "External path, 'external', 'repo', or '' to reset to auto",
            },
            "parallel-isolation": {
              type: "enum",
              values: [...PARALLEL_ISOLATION_MODES, "inherit"],
              description: "Project parallel isolation override: auto | in_place | worktree | inherit",
            },
            "efficiency-preset": {
              type: "enum",
              values: [...EFFICIENCY_PRESET_IDS, "inherit"],
              description: "Project efficiency preset override: balanced | fast | strict_audit | inherit",
            },
            ...EFFICIENCY_CLI_OPTIONS,
            params: { type: "string", stdin: true, description: "Additional project.update JSON fields (e.g. fastGates, milestoneGates)" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const extra = parseJsonObjectOption(input.options.params, "params");
            const extraEffOverride =
              extra.efficiencyOverride && typeof extra.efficiencyOverride === "object"
                ? (extra.efficiencyOverride as Record<string, unknown>)
                : undefined;
            const effOverridePatch = extractEfficiencyPatchFromCli(
              input.options as Record<string, unknown>,
              extraEffOverride,
            );
            const merged: Record<string, unknown> = {
              ...extra,
              ...(input.options.project ? { bbProjectId: input.options.project } : {}),
              ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              ...(input.options["default-entry-mode"]
                ? {
                    defaultEntryMode:
                      input.options["default-entry-mode"] === "inherit"
                        ? null
                        : input.options["default-entry-mode"],
                  }
                : {}),
              ...(input.options["default-track"]
                ? {
                    defaultTrack:
                      input.options["default-track"] === "inherit"
                        ? null
                        : input.options["default-track"],
                  }
                : {}),
              ...(input.options["openspec-root"] !== undefined
                ? { openspecRoot: input.options["openspec-root"].trim() || null }
                : {}),
              ...(input.options["parallel-isolation"]
                ? {
                    parallelIsolationOverride:
                      input.options["parallel-isolation"] === "inherit"
                        ? null
                        : input.options["parallel-isolation"],
                  }
                : {}),
              ...(input.options["efficiency-preset"]
                ? { efficiencyPreset: input.options["efficiency-preset"] }
                : {}),
              ...(Object.keys(effOverridePatch).length > 0
                ? { efficiencyOverride: effOverridePatch }
                : {}),
            };
            return runCliAction({
              action: "project.update",
              params: merged,
              ctx,
              asJson: input.options.json,
              formatText(res) {
                const p = (res as { project: { projectKey: string } }).project;
                return `Updated project config for ${p.projectKey}.`;
              },
            });
          },
        }),

        "project detect-gates": cliCommand({
          summary: "Auto-detect recommended Fast and Milestone gates from project files",
          options: {
            project: { type: "string", description: "Target BB project ID" },
            environment: { type: "string", description: "Optional environment/worktree ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "project.detect_gates",
              params: {
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.environment ? { environmentId: input.options.environment } : {}),
              },
              ctx,
              asJson: true,
            });
          },
        }),

        "skills list": cliCommand({
          summary: "List locally available Agent Skills",
          options: {
            project: { type: "string", description: "Optional BB project ID" },
            environment: { type: "string", description: "Optional environment/worktree ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "skills.list",
              params: {
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options.environment ? { environmentId: input.options.environment } : {}),
              },
              ctx,
              asJson: true,
            });
          },
        }),

        "skills set": cliCommand({
          summary: "Mount stage skills globally or for a project",
          options: {
            stage: { type: "enum", values: MODEL_STAGES, required: true, description: "Model stage" },
            skills: {
              type: "string",
              repeatable: true,
              split: ",",
              description: "Skill names (comma-separated or repeated; omit to clear)",
            },
            project: { type: "string", description: "Optional BB project override" },
            "project-key": { type: "string", description: "Optional projectKey override" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "skills.set",
              params: {
                stage: input.options.stage,
                skills: input.options.skills,
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: input.options.json,
              formatText: () =>
                `Set ${input.options.stage} skills to [${input.options.skills.join(", ")}].`,
            });
          },
        }),

        "holdout list": cliCommand({
          summary: "List external Holdout verification slots for a project",
          options: {
            project: { type: "string", description: "Target BB project ID" },
            "project-key": { type: "string", description: "Target projectKey" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "holdout.list",
              params: {
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
              },
              ctx,
              asJson: true,
            });
          },
        }),

        "holdout save": cliCommand({
          summary: "Create or update an external Holdout scenario slot",
          options: {
            project: { type: "string", description: "Target BB project ID" },
            "project-key": { type: "string", description: "Target projectKey" },
            id: { type: "string", required: true, description: "Holdout slot ID" },
            name: { type: "string", required: true, description: "Display name" },
            command: {
              type: "string",
              default: 'sh "$HOLDOUT_SCRIPT"',
              description: "Shell command executed on Host",
            },
            description: { type: "string", default: "", description: "Optional description" },
            script: {
              type: "string",
              stdin: true,
              description: "Private holdout script written to $HOLDOUT_SCRIPT",
            },
            timeout: { type: "integer", min: 5, max: 1800, default: 180, description: "Timeout seconds" },
            enabled: { type: "enum", values: ["true", "false"], description: "Enabled state (default true)" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "holdout.save",
              params: {
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
                slot: {
                  id: input.options.id,
                  name: input.options.name,
                  description: input.options.description,
                  command: input.options.command,
                  scriptContent: input.options.script ?? "",
                  timeoutSec: input.options.timeout,
                  enabled: parseBoolEnum(input.options.enabled) ?? true,
                },
              },
              ctx,
              asJson: input.options.json,
              formatText: () => `Saved external holdout slot "${input.options.id}".`,
            });
          },
        }),

        "holdout delete": cliCommand({
          summary: "Delete an external Holdout slot",
          options: {
            project: { type: "string", description: "Target BB project ID" },
            "project-key": { type: "string", description: "Target projectKey" },
            id: { type: "string", required: true, description: "Holdout slot ID" },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            return runCliAction({
              action: "holdout.delete",
              params: {
                ...(input.options.project ? { bbProjectId: input.options.project } : {}),
                ...(input.options["project-key"] ? { projectKey: input.options["project-key"] } : {}),
                holdoutId: input.options.id,
              },
              ctx,
              asJson: input.options.json,
              formatText: () => `Deleted external holdout slot "${input.options.id}".`,
            });
          },
        }),
      },
    }),
  );
}
