import type { PluginCliResult } from "@get-bb/plugin-sdk";
import { BelayServiceError } from "../belay-core/core/index.ts";
import {
  DecisionEvidenceRefSchema,
  DecisionInputSchema,
  type DecisionEvidenceRef,
} from "../belay-core/domain/index.ts";
import type { BelayActionCaller, BelayActionRuntime } from "./action-router.ts";
import { formatDecisionListAci } from "./agent-format.ts";
import type { BelayResolvedTarget } from "./run-target.ts";

export interface StrictOptionSpec {
  readonly values: readonly string[];
  readonly booleans: readonly string[];
}

export interface StrictParsedOptions {
  readonly values: Readonly<Record<string, string>>;
  readonly flags: ReadonlySet<string>;
}

export const DECISION_LIST_OPTION_SPEC: StrictOptionSpec = {
  values: ["--session", "--repo", "--kind", "--outcome", "--reversibility", "--limit"],
  booleans: ["--active", "--active-only", "--json"],
};
export const DECISION_ADD_OPTION_SPEC: StrictOptionSpec = {
  values: [
    "--session",
    "--repo",
    "--kind",
    "--outcome",
    "--reversibility",
    "--title",
    "--rationale",
    "--evidence",
    "--evidence-kind",
    "--evidence-ref",
    "--evidence-sha",
    "--supersedes",
  ],
  booleans: ["--json"],
};
export const VERIFY_TREE_OPTION_SPEC: StrictOptionSpec = {
  values: ["--expected-tree", "--expected-content-digest", "--session", "--repo"],
  booleans: ["--json"],
};

export function parseStrictOptions(
  tokens: readonly string[],
  spec: StrictOptionSpec,
): StrictParsedOptions {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const valueNames = new Set(spec.values);
  const boolNames = new Set(spec.booleans);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (!token.startsWith("--") || token === "--") {
      throw new BelayServiceError("INVALID_INPUT", `Unexpected positional argument "${token}".`);
    }
    const eq = token.indexOf("=");
    const name = eq >= 0 ? token.slice(0, eq) : token;
    const inline = eq >= 0 ? token.slice(eq + 1) : undefined;
    if (boolNames.has(name)) {
      if (inline !== undefined) {
        throw new BelayServiceError(
          "INVALID_INPUT",
          `Option ${name} does not accept a value.`,
        );
      }
      flags.add(name);
      continue;
    }
    if (!valueNames.has(name)) {
      throw new BelayServiceError("INVALID_INPUT", `Unknown option "${name}".`);
    }
    let value: string | undefined;
    if (inline !== undefined) {
      value = inline;
    } else {
      const next = tokens[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new BelayServiceError("INVALID_INPUT", `Option ${name} requires a value.`);
      }
      value = next;
      i += 1;
    }
    if (value === undefined || value.length === 0) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        `Option ${name} requires a non-empty value.`,
      );
    }
    values[name] = value;
  }
  return { values, flags };
}

export function requireStrictParsed(parsed: StrictParsedOptions | null): StrictParsedOptions {
  if (parsed === null) {
    throw new BelayServiceError("INVALID_INPUT", "Command option parsing failed.");
  }
  return parsed;
}

function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const parsed = Number(trimmed);
  if (!/^\d+$/u.test(trimmed) || !Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
    throw new BelayServiceError("INVALID_INPUT", "--limit must be an integer between 1 and 500.");
  }
  return parsed;
}

function parseEvidenceOption(
  values: Readonly<Record<string, string>>,
): DecisionEvidenceRef | undefined {
  const raw = values["--evidence"];
  const kindOpt = values["--evidence-kind"];
  const refOpt = values["--evidence-ref"];
  const shaOpt = values["--evidence-sha"];
  if (raw !== undefined) {
    const colon = raw.indexOf(":");
    if (colon <= 0 || colon === raw.length - 1) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        "--evidence must use <kind:ref[@sha]> format.",
      );
    }
    let ref = raw.slice(colon + 1);
    let sha = shaOpt;
    const at = ref.lastIndexOf("@");
    if (at > 0 && at < ref.length - 1) {
      sha = ref.slice(at + 1);
      ref = ref.slice(0, at);
    }
    return DecisionEvidenceRefSchema.parse({
      kind: raw.slice(0, colon),
      ref,
      ...(sha !== undefined ? { sha } : {}),
    });
  }
  if (kindOpt === undefined && refOpt === undefined && shaOpt === undefined) return undefined;
  if (kindOpt === undefined || refOpt === undefined) {
    throw new BelayServiceError(
      "INVALID_INPUT",
      "--evidence-kind and --evidence-ref must be provided together.",
    );
  }
  return DecisionEvidenceRefSchema.parse({
    kind: kindOpt,
    ref: refOpt,
    ...(shaOpt !== undefined ? { sha: shaOpt } : {}),
  });
}

export async function executeDecisionCli(args: {
  readonly sub: string | undefined;
  readonly parsedList: StrictParsedOptions | null;
  readonly parsedAdd: StrictParsedOptions | null;
  readonly runtime: BelayActionRuntime;
  readonly executeAction: (
    name: string,
    input: unknown,
    caller: BelayActionCaller,
  ) => Promise<unknown>;
  readonly caller: BelayActionCaller;
  readonly target: BelayResolvedTarget;
  readonly sessionId: string | undefined;
  readonly fmt: { readonly format: "concise"; readonly spillPort: BelayActionRuntime["spillPort"] };
}): Promise<PluginCliResult> {
  const { sub, executeAction, caller, target, sessionId, fmt } = args;
  if (sub === "list") {
    const parsed = requireStrictParsed(args.parsedList);
    const values = parsed.values;
    const limit = parseLimit(values["--limit"]);
    const kind = values["--kind"];
    const outcome = values["--outcome"];
    const reversibility = values["--reversibility"];
    const active = parsed.flags.has("--active") || parsed.flags.has("--active-only");
    const res = (await executeAction(
      "decision.list",
      {
        ...(sessionId ? { sessionId } : {}),
        ...(target.repoPath && !sessionId ? { repoPath: target.repoPath } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
        ...(reversibility !== undefined ? { reversibility } : {}),
        ...(active ? { activeOnly: true } : {}),
        ...(limit !== undefined ? { limit } : {}),
      },
      caller,
    )) as { decisions: Parameters<typeof formatDecisionListAci>[0] };
    if (parsed.flags.has("--json")) {
      return { exitCode: 0, stdout: `${JSON.stringify(res.decisions, null, 2)}\n` };
    }
    return { exitCode: 0, stdout: `${await formatDecisionListAci(res.decisions, fmt)}\n` };
  }
  if (sub === "add") {
    const parsed = requireStrictParsed(args.parsedAdd);
    const values = parsed.values;
    const kind = values["--kind"];
    const outcome = values["--outcome"];
    const reversibility = values["--reversibility"];
    const title = values["--title"];
    const rationale = values["--rationale"];
    const missing = [
      kind === undefined ? "--kind" : null,
      outcome === undefined ? "--outcome" : null,
      reversibility === undefined ? "--reversibility" : null,
      title === undefined ? "--title" : null,
      rationale === undefined ? "--rationale" : null,
    ].filter((item): item is string => item !== null);
    if (missing.length > 0) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        `decision add requires options: ${missing.join(", ")}.`,
      );
    }
    const evidenceRef = parseEvidenceOption(values);
    const supersedes = values["--supersedes"];
    const decision = DecisionInputSchema.parse({
      kind,
      outcome,
      reversibility,
      title,
      rationale,
      ...(evidenceRef !== undefined ? { evidenceRef } : {}),
      ...(supersedes !== undefined ? { supersedesId: supersedes } : {}),
    });
    const res = (await executeAction(
      "decision.add",
      {
        ...(sessionId ? { sessionId } : {}),
        ...(target.repoPath && !sessionId ? { repoPath: target.repoPath } : {}),
        decision,
      },
      caller,
    )) as {
      decision: {
        decisionId: string;
        seq: number;
        kind: string;
        outcome: string;
        reversibility: string;
      };
      warning: string | null;
    };
    if (parsed.flags.has("--json")) {
      return { exitCode: 0, stdout: `${JSON.stringify(res, null, 2)}\n` };
    }
    const line = `decision: ${res.decision.decisionId} seq=${res.decision.seq} kind=${res.decision.kind} outcome=${res.decision.outcome} rev=${res.decision.reversibility}`;
    const warningLine = res.warning !== null ? `\nwarning: ${res.warning}` : "";
    return { exitCode: 0, stdout: `${line}${warningLine}\n` };
  }
  return {
    exitCode: 1,
    stderr: `Unknown decision command "${sub ?? ""}". Use "bb belay decision list|add".\n`,
  };
}
