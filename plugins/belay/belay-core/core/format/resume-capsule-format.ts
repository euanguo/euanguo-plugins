import { redactSecrets } from "../../domain/index.ts";
import { type ResumeCapsuleData, utf8ByteLength } from "../../kernel/index.ts";
import type { SpillPort } from "../../ports/index.ts";

const CONCISE_LIMIT = 1_500;
const DETAILED_LIMIT = 4_000;
const FOLDED_LINE_RESERVE = 200;
const TRIM_ORDER = [
  "decisions",
  "debts",
  "scenarios",
  "findings",
  "rounds",
  "worktrees",
  "one_way",
  "dead_ends",
] as const;
const RESERVE_ORDER = [
  "dead_ends",
  "one_way",
  "findings",
  "scenarios",
  "debts",
  "rounds",
  "worktrees",
] as const;
const RESERVE_COUNTS: Readonly<Record<(typeof RESERVE_ORDER)[number], number>> = {
  dead_ends: 2,
  one_way: 2,
  findings: 2,
  scenarios: 2,
  debts: 1,
  rounds: 1,
  worktrees: 1,
};

type Tier1 = ResumeCapsuleData["tier1"];
type FindingLine = ResumeCapsuleData["tier3"]["findings"][number];
type ScenarioLine = ResumeCapsuleData["tier3"]["scenarios"][number];
type DebtLine = ResumeCapsuleData["tier3"]["debts"][number];
type RoundLine = ResumeCapsuleData["tier4"]["rounds"][number];
type WorktreeLine = ResumeCapsuleData["tier4"]["worktrees"][number];
type DecisionLine = ResumeCapsuleData["tier5"]["deadEnds"][number];

interface Section {
  readonly name: string;
  readonly total: number;
  readonly lines: readonly string[];
}

function sanitizeLine(line: string): string {
  return redactSecrets(line.replace(/[\r\n]+/gu, " ")).trim();
}

function renderTier1(tier1: Tier1): string[] {
  const counts = tier1.counts;
  const waveBaseSha = tier1.waveBaseSha;
  return [
    `session: ${tier1.sessionId} (${tier1.sessionStatus})`,
    `title: ${tier1.sessionTitle}`,
    `branch: ${tier1.branch} repo: ${tier1.repoName}`,
    `base: ${tier1.baseSha ?? "none"} ckpt: ${tier1.checkpointSha ?? "none"} head: ${tier1.headSha ?? "none"}`,
    ...(waveBaseSha !== null && waveBaseSha !== undefined ? [`wave_base: ${waveBaseSha}`] : []),
    `audit: ${tier1.auditStatus} min: ${tier1.minBlockingSeverity}`,
    `stale: gate=${tier1.staleGateTiers.join("|") || "none"} scen=${tier1.staleScenarioIds.join("|") || "none"}`,
    `protected: ${tier1.protectedViolations.join("|") || "none"}`,
    `counts: scen=${counts.totalScenarios} pass=${counts.pass} stale=${counts.stale} fail=${counts.fail} blocked=${counts.blocked} one_way=${counts.oneWay} dec=${counts.activeDecisions}/${counts.totalDecisions} dead=${counts.deadEnds} iters=${counts.iterations} findings=${counts.blockingFindings} debts=${counts.openDebts} rounds=${counts.activeRounds} wt=${counts.activeWorktrees}`,
    `breaker: ${tier1.breakerStatus}${tier1.breakerReason !== null ? ` ${tier1.breakerReason}` : ""}`,
    `signoff: ${tier1.signoffStatus}`,
  ];
}

function renderTier2(data: ResumeCapsuleData): string[] {
  const lines: string[] = [];
  const blockers = data.tier2.blockers;
  if (data.tier2.blockersTotal === 0) {
    lines.push("blockers: none");
  } else {
    lines.push(
      `blockers[${blockers.length}/${data.tier2.blockersTotal}] open=${data.tier2.openOrDisputedCount} disproved_only=${data.tier2.disprovedOnly}:`,
    );
    for (const blocker of blockers) {
      lines.push(
        sanitizeLine(
          `- ${blocker.severity} ${blocker.findingKey} ${blocker.status} ${blocker.title}`,
        ),
      );
    }
  }
  lines.push(sanitizeLine(`next: ${data.tier2.next}`));
  return lines;
}

function renderFinding(line: FindingLine): string {
  return sanitizeLine(`- ${line.severity} ${line.findingKey} ${line.status} ${line.title}`);
}

function renderScenario(line: ScenarioLine): string {
  return sanitizeLine(
    `- ${line.scenarioId} ${line.verdict}${line.stale ? " stale" : ""} ${line.title}`,
  );
}

function renderDebt(line: DebtLine): string {
  return sanitizeLine(`- ${line.debtId} ${line.kind} ${line.scopeRef} ${line.reason}`);
}

function renderRound(line: RoundLine): string {
  return sanitizeLine(`- ${line.roundId} ${line.mode} seats=${line.requiredSeats.join("|")}`);
}

function renderWorktree(line: WorktreeLine): string {
  return sanitizeLine(`- ${line.worktreeId} ${line.branch} ${line.status}`);
}

function renderDecision(line: DecisionLine): string {
  return sanitizeLine(`- ${line.decisionId} ${line.outcome} ${line.reversibility} ${line.title}`);
}

function buildSections(data: ResumeCapsuleData): Section[] {
  return [
    {
      name: "findings",
      total: data.tier3.findings.length,
      lines: data.tier3.findings.map(renderFinding),
    },
    {
      name: "scenarios",
      total: data.tier3.scenarios.length,
      lines: data.tier3.scenarios.map(renderScenario),
    },
    {
      name: "debts",
      total: data.tier3.debts.length,
      lines: data.tier3.debts.map(renderDebt),
    },
    {
      name: "rounds",
      total: data.tier4.rounds.length,
      lines: data.tier4.rounds.map(renderRound),
    },
    {
      name: "worktrees",
      total: data.tier4.worktrees.length,
      lines: data.tier4.worktrees.map(renderWorktree),
    },
    {
      name: "dead_ends",
      total: data.tier5.deadEnds.length,
      lines: data.tier5.deadEnds.map(renderDecision),
    },
    {
      name: "one_way",
      total: data.tier5.oneWay.length,
      lines: data.tier5.oneWay.map(renderDecision),
    },
    {
      name: "decisions",
      total: data.tier5.active.length,
      lines: data.tier5.active.map(renderDecision),
    },
  ];
}

function bytesOf(lines: readonly string[]): number {
  return utf8ByteLength(lines.join("\n"));
}

function renderBody(
  tier1Lines: readonly string[],
  tier2Lines: readonly string[],
  sections: readonly Section[],
  selected: ReadonlyMap<string, number>,
): string[] {
  const lines = [...tier1Lines, ...tier2Lines];
  for (const section of sections) {
    if (section.total === 0) continue;
    const rendered = selected.get(section.name) ?? 0;
    lines.push(`${section.name}[${rendered}/${section.total}]:`);
    for (let index = 0; index < rendered; index += 1) {
      const line = section.lines[index];
      if (line !== undefined) lines.push(line);
    }
  }
  return lines;
}

function trySelect(
  section: Section,
  selected: Map<string, number>,
  bodyLimit: number,
  tier1Lines: readonly string[],
  tier2Lines: readonly string[],
  sections: readonly Section[],
): boolean {
  const rendered = selected.get(section.name) ?? 0;
  if (rendered >= section.total) return false;
  selected.set(section.name, rendered + 1);
  if (bytesOf(renderBody(tier1Lines, tier2Lines, sections, selected)) <= bodyLimit) {
    return true;
  }
  selected.set(section.name, rendered);
  return false;
}

function pack(
  bodyLimit: number,
  tier1Lines: readonly string[],
  tier2Lines: readonly string[],
  sections: readonly Section[],
): Map<string, number> {
  const selected = new Map<string, number>();
  for (const section of sections) selected.set(section.name, 0);
  for (const name of RESERVE_ORDER) {
    const section = sections.find((candidate) => candidate.name === name);
    if (section === undefined) continue;
    const reserve = RESERVE_COUNTS[name];
    for (let index = 0; index < Math.min(reserve, section.total); index += 1) {
      if (!trySelect(section, selected, bodyLimit, tier1Lines, tier2Lines, sections)) break;
    }
  }
  for (const section of sections) {
    while (trySelect(section, selected, bodyLimit, tier1Lines, tier2Lines, sections)) {
      /* fill remaining budget atomically */
    }
  }
  return selected;
}

function foldedLine(
  data: ResumeCapsuleData,
  sections: readonly Section[],
  selected: ReadonlyMap<string, number>,
): string | null {
  const entries: string[] = [];
  const blockersFolded = data.tier2.blockersTotal - data.tier2.blockers.length;
  if (blockersFolded > 0) entries.push(`blockers=${blockersFolded}`);
  for (const section of sections) {
    const rendered = selected.get(section.name) ?? 0;
    const folded = section.total - rendered;
    if (folded > 0) entries.push(`${section.name}=${folded}`);
  }
  return entries.length > 0 ? `folded: ${entries.join(" ")}` : null;
}

function clipUtf8(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  let out = "";
  let bytes = 0;
  for (const char of text) {
    const size = utf8ByteLength(char);
    if (bytes + size > maxBytes) break;
    out += char;
    bytes += size;
  }
  return out;
}

async function spillFooter(input: {
  readonly spillPort: SpillPort | undefined;
  readonly spillName: string;
  readonly data: ResumeCapsuleData;
}): Promise<string> {
  if (input.spillPort === undefined) return "spill: unavailable (truncated)";
  try {
    const spilled = await input.spillPort.writeSpill(
      input.spillName,
      redactSecrets(input.data.spillRecords.join("\n")),
    );
    return `spill: ${spilled.path}`;
  } catch {
    return "spill: unavailable (truncated)";
  }
}

/** Formats a `ResumeCapsuleData` into UTF-8 byte-budgeted concise/detailed text. */
export async function formatResumeCapsule(input: {
  readonly data: ResumeCapsuleData;
  readonly format?: "concise" | "detailed";
  readonly spillPort?: SpillPort;
  readonly spillName: string;
}): Promise<string> {
  const format = input.format ?? "concise";
  const limit = format === "detailed" ? DETAILED_LIMIT : CONCISE_LIMIT;
  const tier1Lines = renderTier1(input.data.tier1).map(sanitizeLine);
  const tier2Lines = renderTier2(input.data);
  const sections = buildSections(input.data);
  const fullSelected = new Map(sections.map((section) => [section.name, section.total]));
  const fullLines = renderBody(tier1Lines, tier2Lines, sections, fullSelected);
  const fullBytes = bytesOf(fullLines);

  let selected = pack(limit, tier1Lines, tier2Lines, sections);
  const hasFolded = sections.some((section) => (selected.get(section.name) ?? 0) < section.total);
  const needsSpill = hasFolded || (format === "detailed" && fullBytes > limit);
  if (!needsSpill) {
    return fullLines.join("\n");
  }

  const spillLine = await spillFooter({
    spillPort: input.spillPort,
    spillName: input.spillName,
    data: input.data,
  });
  const bodyLimit = Math.max(0, limit - utf8ByteLength(spillLine) - FOLDED_LINE_RESERVE);
  selected = pack(bodyLimit, tier1Lines, tier2Lines, sections);

  const assemble = (): string => {
    const lines = renderBody(tier1Lines, tier2Lines, sections, selected);
    const folded = foldedLine(input.data, sections, selected);
    return [...lines, ...(folded !== null ? [folded] : []), spillLine].join("\n");
  };

  let text = assemble();
  while (utf8ByteLength(text) > limit) {
    let dropped = false;
    for (const name of TRIM_ORDER) {
      const section = sections.find((candidate) => candidate.name === name);
      if (section === undefined) continue;
      const rendered = selected.get(section.name) ?? 0;
      if (rendered > 0) {
        selected.set(section.name, rendered - 1);
        dropped = true;
        break;
      }
    }
    if (!dropped) break;
    text = assemble();
  }
  // Unbreakable byte budget: tier1/tier2/spill lines cannot be dropped, so an extreme
  // spill path can still overflow. Clip the spill line first, then fail closed at a
  // UTF-8 boundary — `utf8ByteLength(text) <= limit` always holds.
  if (utf8ByteLength(text) > limit) {
    const folded = foldedLine(input.data, sections, selected);
    const head = [
      ...renderBody(tier1Lines, tier2Lines, sections, selected),
      ...(folded !== null ? [folded] : []),
    ].join("\n");
    const remaining = limit - utf8ByteLength(head) - 1;
    text = remaining > 0 ? `${head}\n${clipUtf8(spillLine, remaining)}` : head;
  }
  return utf8ByteLength(text) <= limit ? text : clipUtf8(text, limit);
}
