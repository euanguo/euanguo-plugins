import type { BbPluginApi, PluginCliContext, PluginCliResult } from "@get-bb/plugin-sdk";
import {
  BelayServiceError,
  type BelayServiceErrorCode,
  formatAciError,
  formatKv,
} from "../belay-core/core/index.ts";
import type { BelayActionCaller, BelayActionRuntime } from "./action-router.ts";
import { cliCaller } from "./action-router.ts";
import {
  formatDebtsAci,
  formatScenariosAci,
  formatSessionDetailAci,
  formatSkillsAci,
} from "./agent-format.ts";
import {
  DECISION_ADD_OPTION_SPEC,
  DECISION_LIST_OPTION_SPEC,
  executeDecisionCli,
  parseStrictOptions,
  requireStrictParsed,
  VERIFY_TREE_OPTION_SPEC,
  type StrictOptionSpec,
  type StrictParsedOptions,
} from "./cli-register-decision.ts";
import type { CleanupOrphanedReviewEnvironmentsResult } from "./review-env-cleanup.ts";
import { resolveImplicitTarget } from "./run-target.ts";

/** Registers `bb belay status|audit|scenarios|debts|skills|resume|decision|verify-tree|cleanup-snapshots` CLI commands. */
function parseOption(tokens: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === flag && i + 1 < tokens.length) return tokens[i + 1];
    if (token?.startsWith(`${flag}=`)) return token.slice(flag.length + 1);
  }
  return undefined;
}

const RESUME_OPTION_SPEC: StrictOptionSpec = {
  values: ["--session", "--repo"],
  booleans: ["--detailed", "--json"],
};
const CLEANUP_SNAPSHOTS_OPTION_SPEC: StrictOptionSpec = {
  values: [],
  booleans: ["--dry-run", "--json"],
};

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
      "Review seat threads cannot invoke Belay resume, decision, verify-tree, or cleanup-snapshots commands.",
    );
  }
  if (hasSeatEnvMarker()) {
    throw new BelayServiceError(
      "ROLE_FORBIDDEN" as BelayServiceErrorCode,
      "Review seat environment cannot invoke Belay resume, decision, verify-tree, or cleanup-snapshots commands.",
    );
  }
}

function helpText(): string {
  return `${[
    "Belay — deterministic verification & anti-drift harness.",
    "",
    "Usage: bb belay <command> [--session <id>] [--repo <path>]",
    "",
    "Commands:",
    "  status             Compact session summary and audit status",
    "  audit              Honest verification audit status",
    "  scenarios          List flat PASS/FAIL/BLOCKED acceptance scenarios",
    "  debts              List cross-session branch debt records",
    "  skills             List discovered agentskills.io skill bundles",
    "  resume             Render compact resume capsule [--detailed] [--json]",
    "  decision           list|add immutable decisions (--json supported)",
    "  verify-tree        Verify clean tree matches --expected-tree <sha> [--json]",
    "  cleanup-snapshots  Sweep orphaned blind-review snapshot envs and stale disk dirs [--dry-run] [--json]",
  ].join("\n")}\n`;
}

export interface BelayCliExtras {
  readonly cleanupOrphanedReviewEnvironments?: (options?: {
    readonly dryRun?: boolean;
  }) => Promise<CleanupOrphanedReviewEnvironmentsResult>;
}

export function registerBelayCli(
  bb: BbPluginApi,
  runtime: BelayActionRuntime,
  executeAction: (name: string, input: unknown, caller: BelayActionCaller) => Promise<unknown>,
  extras: BelayCliExtras = {},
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
      { name: "verify-tree", summary: "Verify clean working tree against expected tree SHA", usage: "bb belay verify-tree --expected-tree <sha> [--expected-content-digest <sha256>] [--session <id>] [--json]" },
      { name: "cleanup-snapshots", summary: "Sweep orphaned blind-review snapshot environments and stale disk snapshots", usage: "bb belay cleanup-snapshots [--dry-run] [--json]" },
    ],
    async run(argv: string[], ctx: PluginCliContext): Promise<PluginCliResult> {
      const cmd = argv[0];
      if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
        return { exitCode: 0, stdout: helpText() };
      }
      const caller = cliCaller({ threadId: ctx.threadId ?? null, projectId: ctx.projectId ?? null });
      const fmt = { format: "concise" as const, spillPort: runtime.spillPort };

      try {
        let strictVerifyTree: StrictParsedOptions | null = null;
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
        } else if (cmd === "verify-tree") {
          assertCliNotReviewSeat(runtime, ctx.threadId);
          strictVerifyTree = parseStrictOptions(argv.slice(1), VERIFY_TREE_OPTION_SPEC);
        } else if (cmd === "cleanup-snapshots") {
          assertCliNotReviewSeat(runtime, ctx.threadId);
          const parsed = parseStrictOptions(argv.slice(1), CLEANUP_SNAPSHOTS_OPTION_SPEC);
          const sweep = extras.cleanupOrphanedReviewEnvironments;
          if (sweep === undefined) {
            throw new BelayServiceError(
              "HOST_ERROR",
              "Snapshot cleanup is not available in this CLI context.",
            );
          }
          const res = await sweep({ dryRun: parsed.flags.has("--dry-run") });
          const exitCode = res.failed.length > 0 ? 1 : 0;
          if (parsed.flags.has("--json")) {
            return { exitCode, stdout: `${JSON.stringify(res, null, 2)}\n` };
          }
          const text = formatKv([
            ["dryRun", res.dryRun],
            ["matchedSnapshots", res.matchedSnapshots],
            ["deletedCount", res.deletedEnvironmentIds.length],
            [
              "deletedIds",
              res.deletedEnvironmentIds.length > 0
                ? res.deletedEnvironmentIds.join(",")
                : "none",
            ],
            ["skippedCount", res.skipped.length],
            ["failedCount", res.failed.length],
            ["prunedDiskSnapshots", res.prunedDiskSnapshots],
          ]);
          return { exitCode, stdout: `${text}\n` };
        }
        const strictCommand = cmd === "resume" || cmd === "decision" || cmd === "verify-tree";
        const strictParsed = strictResume ?? strictDecisionList ?? strictDecisionAdd ?? strictVerifyTree;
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
          case "decision":
            return await executeDecisionCli({
              sub: decisionSub,
              parsedList: strictDecisionList,
              parsedAdd: strictDecisionAdd,
              runtime,
              executeAction,
              caller,
              target,
              sessionId,
              fmt,
            });
          case "verify-tree": {
            const parsed = requireStrictParsed(strictVerifyTree);
            const expectedTree = parsed.values["--expected-tree"];
            if (expectedTree === undefined) {
              throw new BelayServiceError(
                "INVALID_INPUT",
                "verify-tree requires --expected-tree <sha>.",
              );
            }
            const expectedDigest = parsed.values["--expected-content-digest"];
            const res = (await executeAction(
              "workspace.verify_tree",
              {
                ...(sessionId ? { sessionId } : {}),
                ...(!sessionId && target.repoPath ? { repoPath: target.repoPath } : {}),
                expectedTreeSha: expectedTree,
                ...(expectedDigest !== undefined
                  ? { expectedTreeContentDigest: expectedDigest }
                  : {}),
                ...(target.hostId ? { hostId: target.hostId } : {}),
              },
              caller,
            )) as {
              ok: boolean;
              expectedTreeSha: string;
              actualTreeSha: string | null;
              dirty: boolean;
              untrackedCount: number;
              actualTreeContentDigest: string;
              reasons: string[];
            };
            const exitCode = res.ok ? 0 : 1;
            if (parsed.flags.has("--json")) {
              return { exitCode, stdout: `${JSON.stringify(res, null, 2)}\n` };
            }
            const text = formatKv([
              ["ok", res.ok],
              ["expectedTreeSha", res.expectedTreeSha],
              ["actualTreeSha", res.actualTreeSha ?? "none"],
              ["dirty", res.dirty],
              ["untrackedCount", res.untrackedCount],
              ["actualTreeContentDigest", res.actualTreeContentDigest],
              ["reasons", res.reasons.length > 0 ? res.reasons.join("; ") : "none"],
            ]);
            return { exitCode, stdout: `${text}\n` };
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
