import type { BbPluginApi, PluginCliCommandInfo, PluginCliContext, PluginCliResult } from "@get-bb/plugin-sdk";
import { WORKFLOW_ACTIONS, WORKFLOW_ACTION_NAMES, type WorkflowActionName } from "../lib/contracts.ts";
import { cliCallerContext, executeAction, WorkflowActionError, type WorkflowActionRuntime } from "./action-router.ts";

/**
 * `bb workflow-harness ...` CLI.
 *
 * Direct command paths come from each action's `cliPath`; `call <action>
 * --params <json>` reaches every action. Access control lives in the action
 * router: non-read actions from inside a thread (ctx.threadId present) are
 * refused with FORBIDDEN_AGENT_CLI_MUTATION before input parsing (K-05).
 */

const COMMAND_MAP = new Map<string, WorkflowActionName>();
function camelCase(key: string): string {
  return key.replace(/-([a-z0-9])/gu, (_, char: string) => char.toUpperCase());
}
for (const actionName of WORKFLOW_ACTION_NAMES) {
  const tokens = WORKFLOW_ACTIONS[actionName].cliPath.split(/\s+/u).slice(1);
  COMMAND_MAP.set(tokens.join(" "), actionName);
  COMMAND_MAP.set(tokens.join(":"), actionName);
}

/**
 * BB validates every descriptor as `{ name: /^[a-z0-9-]+$/, summary, usage }`,
 * so each entry is one top-level group derived from the actions' `cliPath`s
 * (never a multi-word path such as `preset list`), in the order they appear.
 */
function commandDescriptors(): PluginCliCommandInfo[] {
  const groups = new Map<string, { subcommands: string[]; summary: string }>();
  for (const actionName of WORKFLOW_ACTION_NAMES) {
    const { cliPath, summary } = WORKFLOW_ACTIONS[actionName];
    const [group = "", subcommand] = cliPath.split(/\s+/u).slice(1);
    const existing = groups.get(group);
    if (existing) {
      if (subcommand) existing.subcommands.push(subcommand);
      continue;
    }
    groups.set(group, { subcommands: subcommand ? [subcommand] : [], summary });
  }
  return [
    { name: "call", summary: "Invoke any workflow-harness action with JSON params", usage: "bb workflow-harness call <action> --params '<json>'" },
    ...[...groups].map(([name, group]) => ({
      name,
      summary: group.subcommands.length > 0 ? `${name} subcommands: ${group.subcommands.join(", ")}` : group.summary,
      usage: group.subcommands.length > 0
        ? `bb workflow-harness ${name} <${group.subcommands.join("|")}> [args] --json`
        : `bb workflow-harness ${name} [options] --json`,
    })),
  ];
}

/** `bb workflow-harness --help`: the plugin summary plus every usage line. */
function helpText(): string {
  return [
    "Workflow Harness — declarative workflow graphs: presets, runs, gates, artifacts, profiles, policy.",
    "",
    "Usage: bb workflow-harness <command> [args] --json",
    "       bb workflow-harness call <action> --params '<json>'",
    "",
    "Commands:",
    ...commandDescriptors().map((descriptor) => `  ${descriptor.usage}\n      ${descriptor.summary}`),
    "",
    `Actions: ${WORKFLOW_ACTION_NAMES.join(", ")}`,
  ].join("\n") + "\n";
}
function parseTokens(tokens: readonly string[]): { positionals: string[]; options: Record<string, unknown> } {
  const positionals: string[] = [];
  const options: Record<string, unknown> = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (!token.startsWith("--")) { positionals.push(token); continue; }
    const equals = token.indexOf("=");
    const key = camelCase(equals === -1 ? token.slice(2) : token.slice(2, equals));
    let raw: string | undefined;
    if (equals !== -1) raw = token.slice(equals + 1);
    else if (index + 1 < tokens.length && !(tokens[index + 1] ?? "").startsWith("--")) raw = tokens[++index];
    if (key === "json") continue;
    if (raw === undefined) { options[key] = true; continue; }
    try { options[key] = JSON.parse(raw); } catch { options[key] = raw; }
  }
  return { positionals, options };
}

function parseParams(options: Record<string, unknown>): Record<string, unknown> {
  const { params, ...rest } = options;
  if (params === undefined) return rest;
  let parsed: unknown = params;
  if (typeof params === "string") {
    try { parsed = JSON.parse(params); } catch { throw new WorkflowActionError("INVALID_PARAMS", "--params must be a JSON object"); }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new WorkflowActionError("INVALID_PARAMS", "--params must be a JSON object");
  }
  return { ...rest, ...(parsed as Record<string, unknown>) };
}

function resolveCommand(argv: readonly string[]): { actionName: WorkflowActionName; tokens: readonly string[] } {
  if (argv[0] === "call") {
    const requested = argv[1] ?? "";
    if (!(requested in WORKFLOW_ACTIONS)) throw new WorkflowActionError("UNKNOWN_ACTION", requested || "missing action name");
    return { actionName: requested as WorkflowActionName, tokens: argv.slice(2) };
  }
  if (argv[0] && argv[0] in WORKFLOW_ACTIONS) return { actionName: argv[0] as WorkflowActionName, tokens: argv.slice(1) };
  for (let length = Math.min(argv.length, 4); length >= 1; length -= 1) {
    const found = COMMAND_MAP.get(argv.slice(0, length).join(" "));
    if (found) return { actionName: found, tokens: argv.slice(length) };
  }
  throw new WorkflowActionError("UNKNOWN_COMMAND", argv.join(" ") || "(empty)");
}

export function registerWorkflowCli(bb: BbPluginApi, runtime: WorkflowActionRuntime): void {
  bb.cli.register({
    name: "workflow-harness",
    summary: "Declarative workflow graph engine — presets, runs, gates, artifacts, profiles, and policy",
    commands: commandDescriptors(),
    async run(argv: string[], ctx: PluginCliContext): Promise<PluginCliResult> {
      // `--help`, `-h`, `help`, and a bare invocation are not errors: they must
      // never surface as `UNKNOWN_COMMAND` (#P1-8).
      if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
        return { exitCode: 0, stdout: helpText() };
      }
      try {
        const { actionName, tokens } = resolveCommand(argv);
        const { positionals, options } = parseTokens(tokens);
        const merged: Record<string, unknown> = { ...options };
        if (positionals.length > 0) {
        if (actionName === "preset.get" || actionName === "preset.delete") merged["id"] = positionals[0];
        else if (["run.status", "run.start", "run.approve_graph", "run.pause", "run.resume", "run.cancel", "run.rollback"].includes(actionName)) merged["runId"] = positionals[0];
          else if (actionName === "run.retry_node") { merged["runId"] = positionals[0]; merged["nodeId"] = positionals[1]; }
        }
        const result = await executeAction(runtime, actionName, parseParams(merged), cliCallerContext(ctx));
        return { exitCode: 0, stdout: `${JSON.stringify(result, null, 2)}\n` };
      } catch (error) {
        // `WorkflowActionError.message` already carries the `CODE: ` prefix.
        if (error instanceof WorkflowActionError) return { exitCode: 1, stderr: `${error.message}\n` };
        return { exitCode: 1, stderr: `${error instanceof Error ? error.message : String(error)}\n` };
      }
    } });
}
