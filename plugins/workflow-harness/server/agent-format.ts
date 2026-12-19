import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { z } from "zod";
import type { WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import type { FindingState, GateLedgerRecord, ReviewRoundRecord } from "../lib/domain-types.ts";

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
  const { session, audit, phases, gateLedgers, reviewRounds, worktrees } = detail;
  const header = [
    `session: ${session.sessionId} [${session.status}] audit=${audit.auditStatus} ${cell(session.title, 80)}`,
    `git: ${session.baseBranch} @ ${shortSha(audit.headSha)} (base ${shortSha(audit.baseSha)}, green ${shortSha(audit.latestGreenGateSha)}, treeMatch=${audit.verifiedTreeMatches})`,
    `findings: P0=${audit.openP0} P1=${audit.openP1} P2=${audit.openP2} P3=${audit.openP3}${audit.missingGateTiers.length ? ` | missing_gates=${audit.missingGateTiers.join(",")}` : ""}`,
  ];
  if (format === "detailed") {
    return `${header.join("\n")}\n${spillPayload(detail, dataDir, `session-${session.sessionId}`)}`;
  }
  const lines = [...header, `reason: ${oneLine(audit.reason, 160)}`];
  if (phases.length > 0) {
    lines.push(
      `phases[${phases.length}]{id,status,visits,gate}:`,
      ...phases.map((p) => `  ${p.phaseId} | ${p.status} | ${p.visitCount} | ${p.requireGateTier ?? "-"}`),
    );
  }
  const latestGate = gateLedgers[0];
  if (latestGate) {
    lines.push(`latest_gate: ${latestGate.id} ${latestGate.tier}=${latestGate.status} exit=${latestGate.exitCode ?? "-"}`);
  }
  const latestRound = reviewRounds[0];
  if (latestRound) {
    lines.push(`latest_review: ${latestRound.id} status=${latestRound.status} seats=${latestRound.seats.length}`);
  }
  const latestWorktree = worktrees.find((w) => w.state !== "cleaned");
  if (latestWorktree) {
    lines.push(`latest_worktree: ${latestWorktree.id} ${latestWorktree.state} ${latestWorktree.branch} ${cell(latestWorktree.path, 80)}`);
  }
  lines.push('next: format="detailed" for full history/events');
  return capText(lines.join("\n"), 1_500);
}

export function formatSessionList(out: Out<"session.list">): string {
  return capText([
    `sessions[${out.sessions.length}/${out.total}]{sessionId,status,playbook,phase,title}:`,
    ...out.sessions.map((s) => `  ${s.sessionId} | ${s.status} | ${s.playbookId ?? "adhoc"} | ${s.activePhaseId ?? "-"} | ${cell(s.title, 60)}`),
  ].join("\n"), 1_500);
}

export function formatGateLedger(ledger: GateLedgerRecord, format: OutputFormat = "concise", dataDir?: string): string {
  const header = [
    `gate: ${ledger.id} tier=${ledger.tier} status=${ledger.status} exit=${ledger.exitCode ?? "-"} dur=${ledger.durationMs}ms${ledger.jobId ? ` job=${ledger.jobId}` : ""}`,
    `head: ${shortSha(ledger.headSha)} | commands(${ledger.commands.length}): ${cell(ledger.commands.join(" && "), 120)}`,
  ];
  if (ledger.spillPath) header.push(`log: ${ledger.spillPath}`);
  if (format === "detailed") {
    return `${header.join("\n")}\n${spillPayload({ ledger, outputTail: ledger.outputTail }, dataDir, `gate-${ledger.id}`)}`;
  }
  const tail = ledger.outputTail.trim();
  if (tail) header.push(`tail: ${oneLine(tail.slice(-300), 260)}`);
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

export function formatFindings(findings: readonly FindingState[], counts: { readonly total?: number; readonly openP0: number; readonly openP1: number; readonly openP2: number; readonly openP3: number }, format: OutputFormat = "concise", dataDir?: string): string {
  const total = counts.total ?? findings.length;
  const header = `findings(${total}): open P0=${counts.openP0} P1=${counts.openP1} P2=${counts.openP2} P3=${counts.openP3}`;
  if (format === "detailed") {
    return `${header}\n${spillPayload(findings, dataDir, "findings")}`;
  }
  const shown = findings.slice(0, 20);
  const lines = [
    header,
    `items[${shown.length}/${total}]{key,sev,status,loc,title}:`,
    ...shown.map((f) => `  ${f.findingKey} | ${f.severity} | ${f.status} | ${f.file ? `${f.file}:${f.line ?? 0}` : "-"} | ${cell(f.title, 60)}`),
  ];
  if (shown.length < total) lines.push('next: pass severity/statusFilter/limit/offset to narrow the list');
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
  options: { readonly sections?: readonly CatalogSection[]; readonly format?: OutputFormat; readonly projectId?: string; readonly dataDir?: string } = {},
): string {
  const detailed = options.format === "detailed";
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
        const shown = detailed ? names : names.slice(0, 5);
        return `  ${p.id} | ${p.available} | ${names.length}: ${shown.join(", ") || "-"}${!detailed && names.length > 5 ? ` (+${names.length - 5})` : ""}`;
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
