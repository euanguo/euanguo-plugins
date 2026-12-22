import {
  formatAciOutput,
  formatKv,
  formatToonTable,
  type AciFormat,
} from "../belay-core/core/index.ts";
import type {
  AcceptanceScenario,
  DebtRecord,
  DecisionRecord,
  ReviewFindingRecord,
  SessionRecord,
} from "../belay-core/domain/index.ts";
import type { SpillPort } from "../belay-core/ports/index.ts";
import type {
  BelayRoundDetail,
  BelaySessionDetail,
} from "../lib/bb-domain.ts";

/**
 * Compact plain-text + TOON ACI formatters for all Belay agent tools and CLI commands.
 * Defaults to `concise <= 1,500` chars; `detailed > 4 KB` spills to `<dataDir>/spills/`.
 */
export interface FormatCtx {
  readonly format?: AciFormat | undefined;
  readonly spillPort?: SpillPort | undefined;
}

function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 8) : "-";
}

function finishText(text: string, spillName: string, ctx: FormatCtx): Promise<string> {
  return formatAciOutput({
    text,
    format: ctx.format ?? "concise",
    spillName,
    ...(ctx.spillPort ? { spillPort: ctx.spillPort } : {}),
  });
}

export function formatSessionDetailAci(
  detail: BelaySessionDetail,
  ctx: FormatCtx = {},
): Promise<string> {
  const { session, audit, scenarios, debts, breaker } = detail;
  const antiGoodhart = detail.antiGoodhart;
  const antiGoodhartLine = antiGoodhart
    ? formatKv([
        ["antiGoodhart", `${antiGoodhart.findings.length} finding(s)`],
        ["hasBlocking", antiGoodhart.hasBlocking],
        ["auditBase", antiGoodhart.baseRef ?? session.baseSha ?? "unborn"],
        [
          "auditDegraded",
          antiGoodhart.degradedLanguages.length > 0
            ? antiGoodhart.degradedLanguages.join(";")
            : undefined,
        ],
      ])
    : null;
  const antiGoodhartFindings = antiGoodhart?.findings ?? [];
  const blockingAntiGoodhart = antiGoodhartFindings
    .filter((finding) => finding.severity === "P0" || finding.severity === "P1" || finding.severity === "P2")
    .slice(0, 5);
  const evidenceClip = (value: string): string =>
    value.length <= 80 ? value : `${value.slice(0, 77)}...`;
  // Anti-Goodhart rows always name the offending `ruleId` + `path` so a P0/P1/P2 block is
  // actionable straight from the ACI output (concise = top blocking only).
  const antiGoodhartTable =
    antiGoodhartFindings.length === 0
      ? null
      : formatToonTable(
          "anti_goodhart",
          ["sev", "rule", "path", "line", "detail"],
          (blockingAntiGoodhart.length > 0 ? blockingAntiGoodhart : antiGoodhartFindings.slice(0, 5)).map(
            (finding) => [
              finding.severity,
              finding.ruleId,
              finding.path,
              finding.line ?? "-",
              evidenceClip(finding.evidence),
            ],
          ),
        );
  if ((ctx.format ?? "concise") === "concise") {
    const header = formatKv([
      ["session", `${session.sessionId} [${session.status}] audit=${audit.auditStatus}`],
      ["branch", `${session.targetBranch} base=${shortSha(session.baseSha)} ckpt=${shortSha(session.checkpointSha)}`],
      ["scenarios", `${audit.scenarioCounts.pass}/${audit.scenarioCounts.total} pass (fail=${audit.scenarioCounts.fail}, blocked=${audit.scenarioCounts.blocked})`],
      ["open", `blocking=${audit.openBlockingFindings} debt=${audit.openDebtCount} rounds=${audit.activeRoundCount} worktrees=${audit.activeWorktreeCount}`],
      ["breaker", `${breaker.status}${breaker.tripReason ? ` (${breaker.tripReason})` : ""}`],
      ["signoff", audit.hasSignoff ? "approved" : "none"],
    ]);
    const parts = [
      header,
      ...(antiGoodhartLine ? [antiGoodhartLine] : []),
      ...(antiGoodhartTable ? [antiGoodhartTable] : []),
    ];
    if (debts.some((d) => d.resolvedAt === null)) {
      const openDebts = debts.filter((d) => d.resolvedAt === null).slice(0, 5);
      parts.push(
        formatToonTable(
          "open_debt",
          ["debtId", "kind", "scope"],
          openDebts.map((d) => [d.debtId, d.kind, d.scopeRef]),
        ),
      );
    }
    parts.push(
      session.status === "active" && audit.scenarioCounts.total === 0
        ? "next: 0 acceptance scenarios registered — add one via belay_verify(action='scenario_add') (or use format='detailed' for full state)"
        : "next: use belay_verify(audit|scenario_list) or belay_review(findings) with format='detailed' for full state",
    );
    return finishText(parts.join("\n"), `session-${session.sessionId}`, ctx);
  }
  const sections = [
    formatKv([
      ["session", session.sessionId],
      ["title", session.title],
      ["status", session.status],
      ["audit", audit.auditStatus],
      ["repo", session.repoPath],
      ["branch", session.targetBranch],
      ["baseSha", session.baseSha ?? "-"],
      ["checkpointSha", session.checkpointSha ?? "-"],
      ["signoff", audit.hasSignoff ? `${detail.meta.signoff?.actorId ?? "verified_ui"}` : "none"],
      ["breaker", `${breaker.status} iterations=${breaker.totalIterations}`],
    ]),
    ...(antiGoodhartLine ? [antiGoodhartLine] : []),
    ...(antiGoodhartFindings.length > 0
      ? [
          formatToonTable(
            "anti_goodhart",
            ["sev", "rule", "path", "line", "symbol", "evidence", "suggestion"],
            antiGoodhartFindings.slice(0, 50).map((finding) => [
              finding.severity,
              finding.ruleId,
              finding.path,
              finding.line ?? "-",
              finding.symbol ?? "-",
              evidenceClip(finding.evidence),
              evidenceClip(finding.suggestion),
            ]),
          ),
        ]
      : []),
    formatToonTable(
      "scenarios",
      ["scenarioId", "verdict", "producer", "checks"],
      scenarios.map((s) => [s.scenarioId, s.verdict, s.expectedProducer, s.requiredChecks.join(";")]),
    ),
    formatToonTable(
      "findings",
      ["findingKey", "sev", "status", "title"],
      detail.findings.map((f) => [f.findingKey, f.severity, f.status, f.title]),
    ),
    formatToonTable(
      "debts",
      ["debtId", "kind", "scope", "resolved"],
      debts.map((d) => [d.debtId, d.kind, d.scopeRef, d.resolvedAt ? "yes" : "open"]),
    ),
    formatToonTable(
      "gates",
      ["ledgerId", "tier", "status", "head"],
      detail.gateLedgers.map((g) => [g.ledgerId, g.tier, g.status, shortSha(g.headSha)]),
    ),
    formatToonTable(
      "rounds",
      ["roundId", "status", "mode", "isolation", "seats"],
      detail.reviewRounds.map((r) => [
        r.roundId,
        r.status,
        r.mode ?? "review",
        r.isolationMode,
        r.requiredSeats.join(";"),
      ]),
    ),
  ];
  return finishText(sections.join("\n\n"), `session-${session.sessionId}-detailed`, ctx);
}

export function formatSessionListAci(
  sessions: readonly SessionRecord[],
  ctx: FormatCtx = {},
): Promise<string> {
  const table = formatToonTable(
    "sessions",
    ["sessionId", "status", "branch", "title"],
    sessions.map((s) => [s.sessionId, s.status, s.targetBranch, s.title]),
  );
  return finishText(table, "sessions-list", ctx);
}

export function formatScenariosAci(
  scenarios: readonly AcceptanceScenario[],
  ctx: FormatCtx = {},
): Promise<string> {
  const detailed = (ctx.format ?? "concise") === "detailed";
  const table = formatToonTable(
    "scenarios",
    detailed
      ? ["scenarioId", "verdict", "producer", "checks", "receipt", "title"]
      : ["scenarioId", "verdict", "producer", "title"],
    scenarios.map((s) =>
      detailed
        ? [s.scenarioId, s.verdict, s.expectedProducer, s.requiredChecks.join(";"), shortSha(s.lastReceiptDigest), s.title]
        : [s.scenarioId, s.verdict, s.expectedProducer, s.title],
    ),
  );
  return finishText(table, "scenarios-list", ctx);
}

export function formatDebtsAci(
  debts: readonly DebtRecord[],
  ctx: FormatCtx = {},
): Promise<string> {
  const detailed = (ctx.format ?? "concise") === "detailed";
  const table = formatToonTable(
    "debts",
    detailed
      ? ["debtId", "kind", "scope", "branch", "resolved", "reason"]
      : ["debtId", "kind", "scope", "resolved"],
    debts.map((d) =>
      detailed
        ? [d.debtId, d.kind, d.scopeRef, d.targetBranch, d.resolvedAt ? "yes" : "open", d.reason]
        : [d.debtId, d.kind, d.scopeRef, d.resolvedAt ? "yes" : "open"],
    ),
  );
  return finishText(table, "debts-list", ctx);
}

export function formatReviewRoundAci(
  round: BelayRoundDetail,
  ctx: FormatCtx = {},
  warnings: readonly string[] = [],
): Promise<string> {
  const header = formatKv([
    ["round", `${round.roundId} [${round.status}] mode=${round.mode ?? "review"} isolation=${round.isolationMode}`],
    ["diffScope", round.diffScope ?? "wave"],
    ["targets", round.mode === "disprove" ? (round.targetFindingKeys ?? []).join(";") || "none" : undefined],
    ["head", shortSha(round.headSha)],
    ["intent", round.intent ?? undefined],
    ["summary", round.summary ?? undefined],
  ]);
  const warningLines = warnings.map((warning) => `warning: ${warning.replace(/\s+/gu, " ").trim()}`);
  const table = formatToonTable(
    "seats",
    ["seatKey", "lens", "trust", "status", "provider", "model", "verdict"],
    round.seats.map((s) => [
      s.seatKey,
      s.lens ?? "general",
      s.guidanceTrust ?? "trusted",
      s.status,
      s.providerId,
      s.model,
      s.verdict ?? "-",
    ]),
  );
  const body = [header, ...warningLines, table].join("\n");
  return finishText(body, `review-${round.roundId}`, ctx);
}

export function formatFindingsAci(
  findings: readonly ReviewFindingRecord[],
  ctx: FormatCtx = {},
): Promise<string> {
  const detailed = (ctx.format ?? "concise") === "detailed";
  const lenses = (f: ReviewFindingRecord): string =>
    (f.raisedByLenses ?? ["general"]).join(";");
  const resolution = (f: ReviewFindingRecord): string =>
    f.resolutionKind ?? (f.status === "disproved_candidate" ? "pending_human_confirm" : "-");
  const table = formatToonTable(
    "findings",
    detailed
      ? ["findingKey", "sev", "status", "resolution", "corrob", "lenses", "file", "line", "title", "detail"]
      : ["findingKey", "sev", "status", "resolution", "corrob", "lenses", "file", "title"],
    findings.map((f) =>
      detailed
        ? [
            f.findingKey,
            f.severity,
            f.status,
            resolution(f),
            f.corroboratedCount ?? 1,
            lenses(f),
            f.file ?? "-",
            f.line ?? "-",
            f.title,
            f.detail,
          ]
        : [
            f.findingKey,
            f.severity,
            f.status,
            resolution(f),
            f.corroboratedCount ?? 1,
            lenses(f),
            f.file ?? "-",
            f.title,
          ],
    ),
  );
  const candidateHint = findings.some((f) => f.status === "disproved_candidate")
    ? "hint: disproved_candidate remains blocking until UI review.waive confirms the disproof."
    : null;
  return finishText(candidateHint ? `${table}\n${candidateHint}` : table, "findings-list", ctx);
}

export function formatSkillsAci(
  skills: readonly {
    readonly name: string;
    readonly source: string;
    readonly frontmatter: { readonly description: string };
  }[],
  ctx: FormatCtx = {},
): Promise<string> {
  const detailed = (ctx.format ?? "concise") === "detailed";
  if (!detailed) {
    const line = `skills(${skills.length}): ${skills.slice(0, 30).map((s) => `${s.name}(${s.source})`).join(", ") || "none"}`;
    return finishText(line, "skills-list", ctx);
  }
  const table = formatToonTable(
    "skills",
    ["name", "source", "description"],
    skills.map((s) => [s.name, s.source, s.frontmatter.description]),
  );
  return finishText(table, "skills-list-detailed", ctx);
}

export function formatDecisionListAci(
  decisions: readonly DecisionRecord[],
  ctx: FormatCtx = {},
): Promise<string> {
  const detailed = (ctx.format ?? "concise") === "detailed";
  const evidence = (decision: DecisionRecord): string => {
    const ref = decision.evidenceRef;
    if (ref === null) return "-";
    const sha = ref.sha !== undefined ? `@${ref.sha}` : "";
    return `${ref.kind}:${ref.ref}${sha}`;
  };
  const table = formatToonTable(
    "decisions",
    detailed
      ? ["id", "seq", "kind", "outcome", "rev", "actor", "head", "supersedes", "evidence", "title", "rationale"]
      : ["id", "seq", "kind", "outcome", "rev", "actor", "head", "title"],
    decisions.map((decision) =>
      detailed
        ? [
            decision.decisionId,
            decision.seq,
            decision.kind,
            decision.outcome,
            decision.reversibility,
            decision.actorKind,
            shortSha(decision.headSha),
            decision.supersedesId ?? "-",
            evidence(decision),
            decision.title,
            decision.rationale,
          ]
        : [
            decision.decisionId,
            decision.seq,
            decision.kind,
            decision.outcome,
            decision.reversibility,
            decision.actorKind,
            shortSha(decision.headSha),
            decision.title,
          ],
    ),
  );
  return finishText(table, "decisions-list", ctx);
}

export function formatGateLedgerAci(
  ledger: {
    readonly ledgerId: string;
    readonly tier: string;
    readonly status: string;
    readonly headSha: string | null;
    readonly logPath: string | null;
    readonly commandResults: readonly {
      readonly command: string;
      readonly exitCode: number | null;
      readonly durationMs: number;
      readonly timedOut: boolean;
      readonly failureExcerpt?: string | null | undefined;
    }[];
  },
  reused: boolean,
  ctx: FormatCtx = {},
  asyncWakeup?: boolean,
): Promise<string> {
  const header = formatKv([
    ["gate", `${ledger.ledgerId} tier=${ledger.tier} [${ledger.status}] reused=${reused}`],
    ["head", shortSha(ledger.headSha)],
    ["log", ledger.logPath ?? undefined],
    [
      "async_wakeup",
      ledger.status === "running" && asyncWakeup !== undefined
        ? asyncWakeup
          ? "enabled"
          : "disabled"
        : undefined,
    ],
  ]);
  const table = formatToonTable(
    "commands",
    ["command", "exit", "ms", "timedOut", "excerpt"],
    ledger.commandResults.map((r) => [
      r.command,
      r.exitCode ?? "-",
      r.durationMs,
      r.timedOut ? "yes" : "no",
      r.failureExcerpt ?? "-",
    ]),
  );
  return finishText(`${header}\n${table}`, `gate-${ledger.ledgerId}`, ctx);
}
