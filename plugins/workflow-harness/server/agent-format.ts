import { closeSync, mkdirSync, openSync, readdirSync, readSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { z } from "zod";
import type { WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import type { FindingState, GateCommandResult, GateLedgerRecord, ReviewRoundRecord } from "../lib/domain-types.ts";

/** Compact TOON/plain-text ACI formatters plus bounded spill-to-file handles. */

export const MAX_INLINE_CHARS = 4_000;
export const HARD_CAP = 8_000;
const MAX_SPILL_FILES = 40;
let spillSeq = 0;

export type OutputFormat = "concise" | "detailed";
export type CatalogSection = "projects" | "providers" | "skills" | "openspec";
type Out<A extends keyof typeof WORKFLOW_ACTIONS> = z.infer<(typeof WORKFLOW_ACTIONS)[A]["output"]>;

const oneLine = (value: unknown, max = 140): string => {
  const flat = (typeof value === "string" ? value : value == null ? "" : String(value)).replace(/\s+/gu, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};
const cell = (value: unknown, max = 80): string => oneLine(value, max) || "-";
const shortSha = (sha: string | null | undefined): string => (sha ? sha.slice(0, 8) : "-");
const FAILURE_LINE_RE = /(?:\(fail\)|FAIL\s|^\s*error:|Expected:|Received:|AssertionError|TS\d{4}:)/u;

function collectFailureHits(text: string, limit: number, seen: Set<string>, lineCap = 180): string[] {
  const hits: string[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || !FAILURE_LINE_RE.test(raw) || seen.has(line)) continue;
    seen.add(line);
    hits.push(oneLine(line, lineCap));
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Extract high-signal failure lines before falling back to trailing stats output. */
export function extractFailureLines(text: string, maxChars = 420): string {
  const hits = collectFailureHits(text, 8, new Set<string>());
  if (hits.length > 0) return capText(hits.join(" | "), maxChars);
  return oneLine(text.trim().slice(-400), maxChars);
}

/** Merge failure lines from full log head (<=256 KB) and outputTail so neither hides the other. */
export function extractGateFailureSummary(
  outputTail: string,
  logPath?: string | null,
  maxChars = 460,
  commandResults?: readonly GateCommandResult[],
): string {
  if (commandResults && commandResults.length > 0) {
    const failed = commandResults
      .filter((result) => result.timedOut || result.exitCode !== 0)
      .slice(0, 4)
      .map((result) => {
        const status = result.timedOut ? "timeout" : `exit=${result.exitCode ?? "-"}`;
        const excerpt = result.failureExcerpt ? `: ${oneLine(result.failureExcerpt, 180)}` : "";
        return `${oneLine(result.command, 120)} (${status})${excerpt}`;
      });
    if (failed.length > 0) return capText(failed.join(" | "), maxChars);
  }
  const seen = new Set<string>();
  let headHits: string[] = [];
  if (logPath) {
    let fd: number | null = null;
    try {
      fd = openSync(logPath, "r");
      const buf = Buffer.alloc(262_144);
      const bytes = readSync(fd, buf, 0, buf.length, 0);
      if (bytes > 0) headHits = collectFailureHits(buf.subarray(0, bytes).toString("utf8"), 4, seen, 140);
    } catch { /* fall back to outputTail */ } finally {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
    }
  }
  const tailHits = collectFailureHits(outputTail, 4, seen, 140);
  const picked = headHits.length > 0 && tailHits.length > 0
    ? [headHits[0]!, ...tailHits.slice(0, 2), ...headHits.slice(1, 3)]
    : [...headHits, ...tailHits].slice(0, 6);
  if (picked.length > 0) return capText(picked.join(" | "), maxChars);
  return oneLine(outputTail.trim().slice(-400), maxChars);
}

export function capText(text: string, limit = HARD_CAP): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 32)}\n… [truncated]`;
}

function payloadText(value: unknown): string {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value, null, 2) ?? String(value); } catch { return String(value); }
}

function pruneSpills(directory: string): void {
  try {
    const names = readdirSync(directory).filter((name) => name.endsWith(".json") || name.endsWith(".txt"));
    if (names.length <= MAX_SPILL_FILES) return;
    const rows = names.map((name) => {
      const file = path.join(directory, name);
      let mtime = 0;
      try { mtime = statSync(file).mtimeMs; } catch { /* raced away */ }
      return { file, mtime };
    }).sort((left, right) => right.mtime - left.mtime || right.file.localeCompare(left.file));
    for (const row of rows.slice(MAX_SPILL_FILES)) {
      try { unlinkSync(row.file); } catch { /* best effort */ }
    }
  } catch { /* best effort */ }
}

/** Write payloads > 4 KB atomically to `<dataDir>/spills/` and return a compact file handle. */
export function writeSpillFile(value: unknown, dataDir: string | undefined, label = "payload"): string {
  const raw = payloadText(value);
  const directory = path.join(dataDir ?? path.join(os.tmpdir(), "workflow-harness"), "spills");
  mkdirSync(directory, { recursive: true });
  spillSeq += 1;
  const safe = label.replace(/[^a-z0-9_-]+/giu, "-").slice(0, 40) || "payload";
  const ext = typeof value === "string" ? "txt" : "json";
  const file = path.join(directory, `${Date.now()}-${String(spillSeq).padStart(6, "0")}-${safe}.${ext}`);
  writeFileSync(file, raw, "utf8");
  pruneSpills(directory);
  return file;
}

export function spillPayload(value: unknown, dataDir: string | undefined, label = "payload"): string {
  const raw = payloadText(value);
  if (raw.length <= MAX_INLINE_CHARS) return capText(raw);
  const file = writeSpillFile(value, dataDir, label);
  const kb = (Buffer.byteLength(raw, "utf8") / 1024).toFixed(1);
  return `full_payload: ${file} (${kb} KB) — inspect selectively with read_file(StartLine, EndLine)`;
}

export function formatSessionDetail(detail: Out<"session.status">, format: OutputFormat = "concise", dataDir?: string): string {
  const { session, audit, phases, gateLedgers, reviewRounds, worktrees, commits, siblingActiveSessions, waveLanes } = detail;
  const header = [
    `session: ${session.sessionId} [${session.status}] audit=${audit.auditStatus} review=${audit.reviewCoverage} ${cell(session.title, 70)}`,
    `git: ${session.baseBranch} @ ${shortSha(audit.headSha)} (base ${shortSha(audit.baseSha)}, green ${shortSha(audit.latestGreenGateSha)}, treeMatch=${audit.verifiedTreeMatches})`,
    `findings: P0=${audit.openP0} P1=${audit.openP1} P2=${audit.openP2} P3=${audit.openP3}${audit.missingGateTiers.length ? ` | missing_gates=${audit.missingGateTiers.join(",")}` : ""}${audit.failedGateTiers.length ? ` | failed_gates=${audit.failedGateTiers.join(",")}` : ""}`,
  ];
  if (format === "detailed") {
    return `${header.join("\n")}\n${spillPayload(detail, dataDir, `session-${session.sessionId}`)}`;
  }
  const requiredBefore = [...header, `reason: ${oneLine(audit.reason, 160)}`];
  const optional: string[] = [];
  if (phases.length > 0) {
    optional.push(
      `phases[${phases.length}]{id,status,visits,gate}:`,
      ...phases.map((p) => `  ${p.phaseId} | ${p.status} | ${p.visitCount} | ${p.requireGateTier ?? "-"}`),
    );
  }
  const latestGate = gateLedgers[0];
  if (latestGate) {
    optional.push(`latest_gate: ${latestGate.id} ${latestGate.tier}=${latestGate.status} exit=${latestGate.exitCode ?? "-"}`);
  }
  const latestRound = reviewRounds[0];
  if (latestRound) {
    optional.push(`latest_review: ${latestRound.id} status=${latestRound.status} seats=${latestRound.seats.length}`);
  }
  const uncleaned = worktrees.filter((w) => w.state !== "cleaned");
  const latestWorktree = uncleaned[0];
  const cleanupTag = session.status === "completed" || session.status === "abandoned" ? ` [NEEDS CLEANUP: ${uncleaned.length}]` : "";
  const requiredWorktree = latestWorktree
    ? [`latest_worktree: ${latestWorktree.id} ${latestWorktree.state} ${latestWorktree.branch} ${cell(latestWorktree.path, 72)}${cleanupTag}`]
    : [];
  if (siblingActiveSessions && siblingActiveSessions.length > 0) {
    optional.push(`sibling_active[${siblingActiveSessions.length}]: ${siblingActiveSessions.slice(0, 4).map((s) => `${s.sessionId}(${s.activePhaseId ?? "-"}, ${cell(s.title, 26)})`).join(" | ")}`);
  }
  if (session.decisions.length > 0) {
    optional.push(`decisions(${session.decisions.length}): ${session.decisions.slice(-3).map((d) => `${cell(d.key, 24)}=${cell(d.value, 42)}`).join(" | ")}`);
  }
  const latestCommit = commits[0];
  const requiredCommit = latestCommit ? [`latest_commit: ${shortSha(latestCommit.sha)} ${cell(latestCommit.message, 56)} (total=${commits.length})`] : [];
  const nextLine = 'next: format="detailed" for full history/events';
  let keptOptional = optional;
  const buildCore = (): string[] => [...requiredBefore, ...keptOptional, ...requiredWorktree, ...requiredCommit];
  while (keptOptional.length > 0 && buildCore().join("\n").length + 1 + nextLine.length > 1_500) {
    keptOptional = keptOptional.slice(0, -1);
  }
  const coreLines = buildCore();
  let laneLines: string[] = [];
  if (waveLanes && waveLanes.length > 0) {
    const total = waveLanes.length;
    const headerLine = `wave_lanes[${total}]{session,label,status,audit,p0p1,wt}:`;
    const rows = waveLanes.slice(0, 4).map((lane) =>
      `  ${lane.sessionId} | ${cell(lane.waveLabel ?? lane.title, 24)} | ${lane.status} | ${lane.auditStatus} | p0p1=${lane.openBlockingCount} | wt=${lane.uncleanedWorktrees}`);
    const coreLength = coreLines.join("\n").length;
    for (let count = Math.min(4, total); count >= 1; count -= 1) {
      const overflow = count < total ? [`... (+${total - count} lanes; use format="detailed")`] : [];
      const candidate = [headerLine, ...rows.slice(0, count), ...overflow];
      if (coreLength + 1 + candidate.join("\n").length + 1 + nextLine.length <= 1_500) { laneLines = candidate; break; }
    }
    if (laneLines.length === 0) {
      const overflow = [`... (+${total} lanes; use format="detailed")`];
      if (coreLength + 1 + overflow.join("\n").length + 1 + nextLine.length <= 1_500) laneLines = overflow;
    }
  }
  return [...coreLines, ...laneLines, nextLine].join("\n");
}

export function formatSessionList(out: Out<"session.list">): string {
  return capText([
    `sessions[${out.sessions.length}/${out.total}]{sessionId,status,playbook,phase,title}:`,
    ...out.sessions.map((s) => `  ${s.sessionId} | ${s.status} | ${s.playbookId ?? "adhoc"} | ${s.activePhaseId ?? "-"} | ${cell(s.title, 60)}`),
  ].join("\n"), 1_500);
}

export function formatGateLedger(ledger: GateLedgerRecord, format: OutputFormat = "concise", dataDir?: string): string {
  const header = [
    `gate: ${ledger.id} tier=${ledger.tier} status=${ledger.status} exit=${ledger.exitCode ?? "-"} dur=${ledger.durationMs}ms${ledger.jobId ? ` job=${ledger.jobId}` : ""}${ledger.reusedFromLedgerId ? " reused=true" : ""}`,
    `head: ${shortSha(ledger.headSha)} | commands(${ledger.commands.length}): ${cell(ledger.commands.join(" && "), 120)}`,
  ];
  if (ledger.spillPath) header.push(`log: ${ledger.spillPath}`);
  if (format === "detailed") {
    return `${header.join("\n")}\n${spillPayload({ ledger, outputTail: ledger.outputTail }, dataDir, `gate-${ledger.id}`)}`;
  }
  const tail = ledger.outputTail.trim();
  if (ledger.status === "failed") {
    const summary = extractGateFailureSummary(ledger.outputTail, ledger.spillPath, 420, ledger.commandResults);
    if (summary) header.push(`summary: ${summary}`);
  } else if (tail) {
    header.push(`tail: ${oneLine(tail.slice(-300), 260)}`);
  }
  return capText(header.join("\n"), 1_500);
}

export function formatReviewRound(round: ReviewRoundRecord, format: OutputFormat = "concise", dataDir?: string): string {
  const lines = [
    `round: ${round.id} status=${round.status} diffBase=${round.diffBaseRef} minBlock=${round.minBlockingSeverity}${round.repoPath ? ` repo=${cell(round.repoPath, 80)}` : ""}`,
    ...(round.summary ? [`summary: ${oneLine(round.summary, 260)}`] : []),
    ...(round.spillPath ? [`report: ${round.spillPath}`] : []),
    `seats[${round.seats.length}]{seat,status,model,vendor,degraded,err}:`,
    ...round.seats.map((seat) =>
      `  ${seat.seatKey} | ${seat.status} | ${cell(seat.providerId && seat.model ? `${seat.providerId}/${seat.model}` : seat.model, 48)} | ${cell(seat.vendorFamily, 18)} | ${seat.degraded ? "yes" : "no"} | ${cell(seat.error, 48)}`),
  ];
  if (format === "detailed") {
    return `${lines.join("\n")}\n${spillPayload(round, dataDir, `review-${round.id}`)}`;
  }
  return capText(lines.join("\n"), 1_500);
}

export function formatFindings(
  findings: readonly FindingState[],
  counts: { readonly total?: number; readonly openP0: number; readonly openP1: number; readonly openP2: number; readonly openP3: number },
  format: OutputFormat = "concise",
  dataDir?: string,
  options: { readonly findingKey?: string | undefined } = {},
): string {
  const total = counts.total ?? findings.length;
  const header = `findings(${total}): open P0=${counts.openP0} P1=${counts.openP1} P2=${counts.openP2} P3=${counts.openP3}`;
  if (format === "detailed") {
    return `${header}\n${spillPayload(findings, dataDir, "findings")}`;
  }
  const inlineExcerpt = findings.length > 0 && (findings.length <= 5 || Boolean(options.findingKey));
  if (inlineExcerpt) {
    const lines = [
      header,
      ...findings.flatMap((f) => [
        `- ${f.findingKey} [${f.severity}/${f.status}] ${f.file ? `${f.file}:${f.line ?? 0}` : "-"} — ${oneLine(f.title, 100)}`,
        `  detail: ${oneLine(f.detail, 220)}`,
        ...(f.proof ? [`  proof: ${oneLine(f.proof, 180)}`] : []),
      ]),
      'next: pass findingKey="<key>" or format="detailed" for full details',
    ];
    return capText(lines.join("\n"), MAX_INLINE_CHARS);
  }
  const shown = findings.slice(0, 20);
  const lines = [
    header,
    `items[${shown.length}/${total}]{key,sev,status,loc,title}:`,
    ...shown.map((f) => `  ${f.findingKey} | ${f.severity} | ${f.status} | ${f.file ? `${f.file}:${f.line ?? 0}` : "-"} | ${cell(f.title, 60)}`),
  ];
  if (shown.length < total) lines.push('next: pass findingKey/severity/statusFilter/limit/offset to narrow the list');
  return capText(lines.join("\n"), 1_500);
}

export function formatPlaybooks(out: Out<"playbook.list">): string {
  return capText([
    `playbooks[${out.playbooks.length}]{id,scope,phases,title}:`,
    ...out.playbooks.map((p) => `  ${p.id} | ${p.scope} | ${p.phaseIds.join("->")} | ${cell(p.title, 50)}`),
  ].join("\n"), 1_500);
}

export function formatSkillPacks(out: Out<"skill_pack.list">): string {
  return capText([
    `packs[${out.packs.length}]{id,scope,profile,workspace,skills}:`,
    ...out.packs.map((p) => `  ${p.id} | ${p.scope} | ${p.profile} | ${p.workspaceMode} | ${p.skills.join(",") || "-"}`),
  ].join("\n"), 1_500);
}

export function formatCatalog(
  catalog: Out<"catalog.list">,
  options: { readonly sections?: readonly CatalogSection[]; readonly format?: OutputFormat; readonly projectId?: string; readonly query?: string; readonly dataDir?: string } = {},
): string {
  const detailed = options.format === "detailed";
  const showAllModels = detailed || Boolean(options.query);
  const sections = options.sections ?? ["projects", "providers", "skills", "openspec"];
  const lines: string[] = [];
  for (const section of sections) {
    if (section === "openspec") {
      lines.push(`openspec_root: ${catalog.openspecRoot ?? "-"}`, `openspec_changes(${catalog.openspecChanges.length}): ${catalog.openspecChanges.join(", ") || "-"}`);
    } else if (section === "projects") {
      const projects = options.projectId ? catalog.projects.filter((p) => p.id === options.projectId) : catalog.projects;
      lines.push(`projects[${projects.length}]{id,name,defaultPath}:`, ...projects.map((p) => `  ${p.id} | ${cell(p.name, 50)} | ${cell(p.defaultPath, 90)}`));
    } else if (section === "providers") {
      lines.push(`providers[${catalog.providers.length}]{id,available,models}:`, ...catalog.providers.map((p) => {
        const names = p.models.map((m) => m.model);
        const shown = showAllModels ? names : names.slice(0, 5);
        return `  ${p.id} | ${p.available} | ${names.length}: ${shown.join(", ") || "-"}${!showAllModels && names.length > 5 ? ` (+${names.length - 5})` : ""}`;
      }));
    } else {
      const atomic = catalog.skills.filter((s) => !s.isClassB);
      const shown = detailed ? atomic : atomic.slice(0, 40);
      lines.push(`skills_atomic(${shown.length}/${atomic.length}): ${shown.map((s) => s.name).join(", ") || "-"}`);
    }
  }
  const text = lines.join("\n");
  if (detailed && text.length > MAX_INLINE_CHARS) {
    return `catalog: sections=[${sections.join(",")}] (spilled)\n${spillPayload(catalog, options.dataDir, "catalog")}`;
  }
  return capText(text, detailed ? HARD_CAP : 1_500);
}
