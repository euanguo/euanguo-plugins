import type { BbPluginApi, PluginCliContext, PluginCliResult } from "@get-bb/plugin-sdk";
import { formatAciError } from "../belay-core/core/index.ts";
import type { BelayActionCaller, BelayActionRuntime } from "./action-router.ts";
import { cliCaller } from "./action-router.ts";
import {
  formatDebtsAci,
  formatScenariosAci,
  formatSessionDetailAci,
  formatSkillsAci,
} from "./agent-format.ts";
import { resolveImplicitTarget } from "./run-target.ts";

/** Registers `bb belay status|audit|scenarios|debts|skills` returning compact plain text. */
function parseOption(tokens: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === flag && i + 1 < tokens.length) return tokens[i + 1];
    if (token?.startsWith(`${flag}=`)) return token.slice(flag.length + 1);
  }
  return undefined;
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
    ],
    async run(argv: string[], ctx: PluginCliContext): Promise<PluginCliResult> {
      const cmd = argv[0];
      if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
        return { exitCode: 0, stdout: helpText() };
      }
      const sessionId = parseOption(argv.slice(1), "--session");
      const repoOverride = parseOption(argv.slice(1), "--repo") ?? ctx.cwd;
      const caller = cliCaller({ threadId: ctx.threadId ?? null, projectId: ctx.projectId ?? null });
      const fmt = { format: "concise" as const, spillPort: runtime.spillPort };

      try {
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
          default:
            return { exitCode: 1, stderr: `Unknown command "${cmd}".\n${helpText()}` };
        }
      } catch (err) {
        return { exitCode: 1, stderr: `${formatAciError(err)}\n` };
      }
    },
  });
}
