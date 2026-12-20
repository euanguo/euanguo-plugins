import type { BbPluginApi, PluginCliCommandInfo, PluginCliContext, PluginCliResult } from "@get-bb/plugin-sdk";
import { WORKFLOW_ACTIONS, WORKFLOW_ACTION_NAMES, type WorkflowActionName } from "../lib/contracts.ts";
import { cliCallerContext, executeAction, WorkflowActionError, type WorkflowActionRuntime } from "./action-router.ts";

/**
 * `bb workflow-harness ...` CLI.
 * Top-level descriptors stay strictly kebab-case (`^[a-z0-9-]+$`).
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
    ...[...groups].map(([name, group]) => ({
      name,
      summary: group.subcommands.length > 0 ? `${name} subcommands: ${group.subcommands.join(", ")}` : group.summary,
      usage: group.subcommands.length > 0
        ? `bb workflow-harness ${name} <${group.subcommands.join("|")}> [args] --json`
        : `bb workflow-harness ${name} [options] --json`,
    })),
    { name: "call", summary: "Invoke any workflow-harness action with JSON params", usage: "bb workflow-harness call <action> --params '<json>'" },
  ];
}

function helpText(): string {
  return [
    "Workflow Harness v2 — Routing Playbooks + 4+1 deterministic primitives.",
    "",
    "Usage: bb workflow-harness <command> [args] --json",
    "       bb workflow-harness call <action> --params '<json>'",
    "",
    "Commands:",
    ...commandDescriptors().map((d) => `  ${d.usage}\n      ${d.summary}`),
    "",
    `Actions: ${WORKFLOW_ACTION_NAMES.join(", ")}`,
  ].join("\n") + "\n";
}

type JsonKind = "string" | "number" | "boolean" | "array" | "object" | "null" | "unknown";

interface ZodDefLike {
  readonly type?: string;
  readonly innerType?: unknown;
  readonly options?: readonly unknown[];
  readonly shape?: Record<string, unknown> | (() => Record<string, unknown>);
  readonly values?: readonly unknown[];
  readonly value?: unknown;
  readonly in?: unknown;
  readonly out?: unknown;
}

function zodDefOf(schema: unknown): ZodDefLike | null {
  if (typeof schema !== "object" || schema === null) return null;
  const record = schema as { readonly def?: unknown; readonly _zod?: { readonly def?: unknown } };
  const def = record.def ?? record._zod?.def;
  return typeof def === "object" && def !== null ? (def as ZodDefLike) : null;
}

function collectSchemaKinds(schema: unknown, out: Set<JsonKind>): void {
  const def = zodDefOf(schema);
  if (!def) { out.add("unknown"); return; }
  switch (def.type) {
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "readonly":
    case "nonoptional":
    case "catch":
      if (def.innerType !== undefined) collectSchemaKinds(def.innerType, out);
      else out.add("unknown");
      break;
    case "transform":
      if (def.innerType !== undefined) collectSchemaKinds(def.innerType, out);
      else out.add("unknown");
      break;
    case "pipe":
      collectSchemaKinds(def.out ?? def.in, out);
      break;
    case "string": case "email": case "url": case "uuid": case "cuid": case "cuid2":
    case "ulid": case "datetime": case "date": case "time": case "duration": case "ipv4":
    case "ipv6": case "nanoid": case "emoji": case "base64": case "base64url": case "hex":
    case "jwt": case "regex": case "hash": case "xid": case "ksuid": case "enum":
      out.add("string");
      break;
    case "number": case "int": case "bigint": case "nan":
      out.add("number");
      break;
    case "boolean":
      out.add("boolean");
      break;
    case "array": case "tuple":
      out.add("array");
      break;
    case "object": case "looseObject": case "strictObject": case "record": case "map": case "set":
      out.add("object");
      break;
    case "literal": {
      const values = Array.isArray(def.values) ? def.values : def.value === undefined ? [] : [def.value];
      if (values.length === 0) out.add("string");
      for (const value of values) {
        if (value === null) out.add("null");
        else if (typeof value === "string") out.add("string");
        else if (typeof value === "number") out.add("number");
        else if (typeof value === "boolean") out.add("boolean");
      }
      break;
    }
    case "union": case "discriminatedUnion":
      for (const option of def.options ?? []) collectSchemaKinds(option, out);
      break;
    case "any": case "unknown":
      out.add("unknown");
      break;
    case "null":
      out.add("null");
      break;
    case "undefined": case "void": case "never":
      break;
    default:
      out.add("unknown");
      break;
  }
}

function fieldKinds(schema: unknown, key: string): Set<JsonKind> {
  const out = new Set<JsonKind>();
  const seen = new Set<unknown>();
  const walk = (current: unknown): void => {
    if (typeof current !== "object" || current === null || seen.has(current)) return;
    seen.add(current);
    const def = zodDefOf(current);
    if (!def) { out.add("unknown"); return; }
    switch (def.type) {
      case "optional": case "nullable": case "default": case "prefault":
      case "readonly": case "nonoptional": case "catch": case "transform":
        if (def.innerType !== undefined) walk(def.innerType);
        else out.add("unknown");
        break;
      case "pipe":
        walk(def.out ?? def.in);
        break;
      case "union": case "discriminatedUnion":
        for (const option of def.options ?? []) walk(option);
        break;
      case "object": case "looseObject": case "strictObject": {
        const shape = typeof def.shape === "function" ? def.shape() : def.shape;
        const field = shape?.[key];
        if (field !== undefined) collectSchemaKinds(field, out);
        break;
      }
      default:
        break;
    }
  };
  walk(schema);
  return out;
}

function jsonKindOf(value: unknown): JsonKind {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "string") return "string";
  return "object";
}

function coerceOptionValue(raw: string, kinds: ReadonlySet<JsonKind>): unknown {
  const allowsJson = kinds.has("number") || kinds.has("boolean") ||
    kinds.has("array") || kinds.has("object") || kinds.has("unknown") || kinds.size === 0;
  if (!allowsJson) return raw;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return raw; }
  if (kinds.size === 0 || kinds.has("unknown")) return parsed;
  return kinds.has(jsonKindOf(parsed)) ? parsed : raw;
}

function parseTokens(
  tokens: readonly string[],
  actionName: WorkflowActionName,
): { positionals: string[]; options: Record<string, unknown> } {
  const positionals: string[] = [];
  const options: Record<string, unknown> = {};
  const inputSchema = WORKFLOW_ACTIONS[actionName].input;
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
    if (key === "params") { options[key] = raw; continue; }
    options[key] = coerceOptionValue(raw, fieldKinds(inputSchema, key));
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
    summary: "Routing Playbooks + 4+1 deterministic primitives (session, gate, review, workspace)",
    commands: commandDescriptors(),
    async run(argv: string[], ctx: PluginCliContext): Promise<PluginCliResult> {
      if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
        return { exitCode: 0, stdout: helpText() };
      }
      try {
        const { actionName, tokens } = resolveCommand(argv);
        const { positionals, options } = parseTokens(tokens, actionName);
        const merged: Record<string, unknown> = { ...options };
        const positional = positionals[0];
        const positionalRule = WORKFLOW_ACTIONS[actionName].cliPositional;
        if (positional !== undefined && positionalRule) {
          Object.assign(merged, positionalRule(positional));
        }
        const result = await executeAction(runtime, actionName, parseParams(merged), cliCallerContext(ctx));
        return { exitCode: 0, stdout: `${JSON.stringify(result, null, 2)}\n` };
      } catch (error) {
        if (error instanceof WorkflowActionError) return { exitCode: 1, stderr: `${error.message}\n` };
        return { exitCode: 1, stderr: `${error instanceof Error ? error.message : String(error)}\n` };
      }
    },
  });
}
