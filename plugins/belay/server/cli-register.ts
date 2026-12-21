import type { BbPluginApi, PluginCliContext, PluginCliResult } from "@get-bb/plugin-sdk";
import {
  BelayServiceError,
  type BelayServiceErrorCode,
  formatAciError,
} from "../belay-core/core/index.ts";
import {
  DecisionEvidenceRefSchema,
  DecisionInputSchema,
  type DecisionEvidenceRef,
} from "../belay-core/domain/index.ts";
import type { BelayActionCaller, BelayActionRuntime } from "./action-router.ts";
import { cliCaller } from "./action-router.ts";
import {
  formatDebtsAci,
  formatDecisionListAci,
  formatScenariosAci,
  formatSessionDetailAci,
  formatSkillsAci,
} from "./agent-format.ts";
import { resolveImplicitTarget } from "./run-target.ts";

/** Registers `bb belay status|audit|scenarios|debts|skills|resume|decision` CLI commands. */
function parseOption(tokens: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === flag && i + 1 < tokens.length) return tokens[i + 1];
    if (token?.startsWith(`${flag}=`)) return token.slice(flag.length + 1);
  }
  return undefined;
}

interface StrictOptionSpec {
  readonly values: readonly string[];
  readonly booleans: readonly string[];
}

interface StrictParsedOptions {
  readonly values: Readonly<Record<string, string>>;
  readonly flags: ReadonlySet<string>;
}

const RESUME_OPTION_SPEC: StrictOptionSpec = {
  values: ["--session", "--repo"],
  booleans: ["--detailed", "--json"],
};
const DECISION_LIST_OPTION_SPEC: StrictOptionSpec = {
  values: ["--session", "--repo", "--kind", "--outcome", "--reversibility", "--limit"],
  booleans: ["--active", "--active-only", "--json"],
};
const DECISION_ADD_OPTION_SPEC: StrictOptionSpec = {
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

function parseStrictOptions(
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

function requireStrictParsed(parsed: StrictParsedOptions | null): StrictParsedOptions {
  if (parsed === null) {
    throw new BelayServiceError("INVALID_INPUT", "Command option parsing failed.");
  }
  return parsed;
}

function hasSeatEnvMarker(): boolean {
  const token = process.env.BELAY_SEAT_TOKEN;
  const tokenFile = process.env.BELAY_SEAT_TOKEN_FILE;
  return (
    (typeof token === "string" && token.trim().length > 0) ||
    (typeof tokenFile === "string" && tokenFile.trim().length > 0)
  );
}

function assertCliNotReviewSeat(
  runtime: BelayActionRuntime,
  threadId: string | undefined,
): void {
  if (threadId && runtime.metaStore.findRunningSeatByActorId(threadId) !== null) {
    throw new BelayServiceError(
      "ROLE_FORBIDDEN" as BelayServiceErrorCode,
      "Review seat threads cannot invoke Belay resume or decision commands.",
    );
  }
  if (hasSeatEnvMarker()) {
    throw new BelayServiceError(
      "ROLE_FORBIDDEN" as BelayServiceErrorCode,
      "Review seat environment cannot invoke Belay resume or decision commands.",
    );
  }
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

function helpText(): string {
  return `${[
    "Belay — deterministic verification & anti-drift harness.",
    "",
    "Usage: bb belay <command> [--session <id>] [--repo <path>]",
    "",
    "Commands:",
    "  status     Compact session summary and audit status",
    "  audit      Honest verification audit status",
    "  scenarios  List flat PASS/FAIL/BLOCKED acceptance scenarios",
    "  debts      List cross-session branch debt records",
    "  skills     List discovered agentskills.io skill bundles",
    "  resume     Render compact resume capsule [--detailed] [--json]",
    "  decision   list|add immutable decisions (--json supported)",
  ].join("\n")}\n`;
}

export function registerBelayCli(
  bb: BbPluginApi,
  runtime: BelayActionRuntime,
  executeAction: (name: string, input: unknown, caller: BelayActionCaller) => Promise<unknown>,
): void {
  bb.cli.register({
    name: "belay",
    summary: "Deterministic verification, acceptance contracts, blind review, and branch debt",
    commands: [
      { name: "status", summary: "Compact session summary and audit status", usage: "bb belay status [--session <id>]" },
      { name: "audit", summary: "Honest verification audit status", usage: "bb belay audit [--session <id>]" },
      { name: "scenarios", summary: "List acceptance scenarios", usage: "bb belay scenarios [--session <id>]" },
      { name: "debts", summary: "List cross-session branch debt", usage: "bb belay debts [--session <id>]" },
      { name: "skills", summary: "List discovered agentskills.io skills", usage: "bb belay skills [--repo <path>]" },
      { name: "resume", summary: "Render compact resume capsule", usage: "bb belay resume [--session <id>] [--detailed] [--json]" },
      { name: "decision", summary: "List or append immutable decisions", usage: "bb belay decision <list|add> ..." },
    ],
    async run(argv: string[], ctx: PluginCliContext): Promise<PluginCliResult> {
      const cmd = argv[0];
      if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
        return { exitCode: 0, stdout: helpText() };
      }
      const caller = cliCaller({ threadId: ctx.threadId ?? null, projectId: ctx.projectId ?? null });
      const fmt = { format: "concise" as const, spillPort: runtime.spillPort };

      try {
        let strictResume: StrictParsedOptions | null = null;
        let strictDecisionList: StrictParsedOptions | null = null;
        let strictDecisionAdd: StrictParsedOptions | null = null;
        let decisionSub: string | undefined;
        if (cmd === "resume") {
          assertCliNotReviewSeat(runtime, ctx.threadId);
          strictResume = parseStrictOptions(argv.slice(1), RESUME_OPTION_SPEC);
        } else if (cmd === "decision") {
          assertCliNotReviewSeat(runtime, ctx.threadId);
          decisionSub = argv[1];
          if (decisionSub === "list") {
            strictDecisionList = parseStrictOptions(argv.slice(2), DECISION_LIST_OPTION_SPEC);
          } else if (decisionSub === "add") {
            strictDecisionAdd = parseStrictOptions(argv.slice(2), DECISION_ADD_OPTION_SPEC);
          }
        }
        const strictCommand = cmd === "resume" || cmd === "decision";
        const strictParsed = strictResume ?? strictDecisionList ?? strictDecisionAdd;
        const sessionId = strictCommand
          ? strictParsed?.values["--session"]
          : parseOption(argv.slice(1), "--session");
        const repoOverride =
          (strictCommand
            ? strictParsed?.values["--repo"]
            : parseOption(argv.slice(1), "--repo")) ?? ctx.cwd;
        const target = await resolveImplicitTarget(
          bb,
          { threadId: ctx.threadId ?? null, projectId: ctx.projectId ?? null },
          { repoPath: repoOverride },
          () => runtime.hosts.resolveDefaultHostId(),
        );
        switch (cmd) {
          case "status":
          case "audit": {
            const detail = await runtime.buildSessionDetail(sessionId, target.repoPath);
            return { exitCode: 0, stdout: `${await formatSessionDetailAci(detail, fmt)}\n` };
          }
          case "scenarios": {
            const detail = await runtime.buildSessionDetail(sessionId, target.repoPath);
            return { exitCode: 0, stdout: `${await formatScenariosAci(detail.scenarios, fmt)}\n` };
          }
          case "debts": {
            const detail = await runtime.buildSessionDetail(sessionId, target.repoPath);
            return { exitCode: 0, stdout: `${await formatDebtsAci(detail.debts, fmt)}\n` };
          }
          case "skills": {
            const res = (await executeAction(
              "skills.list",
              { ...(target.repoPath ? { repoPath: target.repoPath } : {}), ...(target.hostId ? { hostId: target.hostId } : {}) },
              caller,
            )) as { skills: { name: string; source: string; frontmatter: { description: string } }[] };
            return { exitCode: 0, stdout: `${await formatSkillsAci(res.skills, fmt)}\n` };
          }
          case "resume": {
            const parsed = requireStrictParsed(strictResume);
            const format = parsed.flags.has("--detailed") ? "detailed" : "concise";
            const res = (await executeAction(
              "session.resume",
              {
                ...(sessionId ? { sessionId } : {}),
                ...(target.repoPath && !sessionId ? { repoPath: target.repoPath } : {}),
                ...(target.hostId ? { hostId: target.hostId } : {}),
                format,
              },
              caller,
            )) as {
              sessionId: string;
              format: string;
              text: string;
              byteLength: number;
              folded: boolean;
              spillPath: string | null;
            };
            if (parsed.flags.has("--json")) {
              return {
                exitCode: 0,
                stdout: `${JSON.stringify(
                  {
                    sessionId: res.sessionId,
                    format: res.format,
                    capsule: res.text,
                    byteLength: res.byteLength,
                    folded: res.folded,
                    spillPath: res.spillPath,
                  },
                  null,
                  2,
                )}\n`,
              };
            }
            return { exitCode: 0, stdout: `${res.text}\n` };
          }
          case "decision": {
            const sub = decisionSub;
            if (sub === "list") {
              const parsed = requireStrictParsed(strictDecisionList);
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
              const parsed = requireStrictParsed(strictDecisionAdd);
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
          default:
            return { exitCode: 1, stderr: `Unknown command "${cmd}".\n${helpText()}` };
        }
      } catch (err) {
        return { exitCode: 1, stderr: `${formatAciError(err)}\n` };
      }
    },
  });
}
