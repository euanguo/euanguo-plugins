import {
  CLOSURE_PROOF_MIN_LEN, FINDING_SEVERITIES, FINDING_STATUSES,
  type FindingState, type ReviewVerdictOutput,
} from "../lib/domain-types.ts";
import type { ResolvedSkillText } from "../lib/skill-pack.ts";
/**
 * Pure blind review prompt compiler.
 * Contract text and example are derived directly from `lib/domain-types.ts` so
 * prompt instructions can never drift from `ReviewVerdictOutputSchema`.
 */
export const REVIEW_PROVENANCE_KEYS: ReadonlySet<string> = new Set([
  "approvedBy", "approval", "waivedBy", "waiver", "provenance", "seatKey",
  "threadId", "model", "providerId", "authorThreadId", "raisedBy", "closedBy",
]);
export const MAX_DIFF_CHARS = 16_000;
const MAX_SKILL_CHARS = 2_000;
const MAX_OPEN_FINDINGS_CHARS = 12_000;
const MAX_FINDING_DETAIL_CHARS = 700;
const MAX_FINDING_PROOF_CHARS = 300;
const FINDING_SEVERITY_ORDER: Readonly<Record<string, number>> = { P0: 0, P1: 1, P2: 2, P3: 3 };
export function redactProvenance(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redactProvenance(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (REVIEW_PROVENANCE_KEYS.has(key)) continue;
    out[key] = redactProvenance(entry, depth + 1);
  }
  return out;
}
/** Single-source JSON shape description derived from domain constants. */
export function buildReviewVerdictContractText(): string {
  const severities = FINDING_SEVERITIES.map((s) => JSON.stringify(s)).join("|");
  const statuses = FINDING_STATUSES.map((s) => JSON.stringify(s)).join("|");
  return [
    `{"verdict":"pass"|"fail","summary":"<1..4000 chars>","findings":[{"findingKey":"<^[a-z0-9][a-z0-9._:/-]{0,127}$>","chainKey":"<optional, same grammar>","severity":${severities},"status":${statuses},"title":"<1..240 chars>","detail":"<1..8000 chars>","file":"<optional repo path>","line":1,"proof":"<optional evidence>","symbolAnchor":"<optional enclosing function/class/method>"}],"closures":[{"findingKey":"<existing findingKey>","proof":"<${CLOSURE_PROOF_MIN_LEN}..8000 chars>"}]}`,
    `Rules: strict object (no unknown keys); severity must be one of ${FINDING_SEVERITIES.join(", ")} (P3 is non-blocking); closure proof must be at least ${CLOSURE_PROOF_MIN_LEN} chars; silence never closes an existing finding; optional symbolAnchor keeps finding identity stable when code moves.`,
  ].join("\n");
}
/** Canonical valid example aligned with `buildReviewVerdictContractText()`. */
export function buildReviewVerdictExample(): ReviewVerdictOutput {
  return {
    verdict: "fail",
    summary: "Found one verified boundary defect and one minor P3 note.",
    findings: [
      { findingKey: "server/example.ts:42-null-deref", chainKey: "example-null-deref", severity: "P1", status: "open", title: "Missing null check before reading value", detail: "When optional record is absent, property lookup throws TypeError.", file: "server/example.ts", line: 42, proof: "Reproduced via unit test input { record: undefined }.", symbolAnchor: "readValue" },
      { findingKey: "server/example.ts:88-comment-drift", severity: "P3", status: "open", title: "Minor comment wording drift", detail: "Comment references old parameter name; non-blocking.", file: "server/example.ts", line: 88 },
    ],
    closures: [{ findingKey: "server/prior.ts:12-missing-bound", proof: "Verified upper-bound guard added and passing test case added." }],
  };
}
export interface CompileReviewSeatPromptInput {
  readonly roundId: string;
  readonly seatKey: string;
  readonly angle: string;
  readonly fence: number;
  readonly task: string;
  readonly repoPath: string;
  readonly diffBaseRef: string;
  readonly diffStat: string;
  readonly diffPatch: string;
  readonly diffSpillPath?: string | null;
  readonly openFindings: readonly FindingState[];
  readonly skills: readonly ResolvedSkillText[];
  readonly extraInstructions?: string;
  readonly isolationMode?: "snapshot" | "inplace";
  readonly skippedUntrackedCount?: number;
  readonly incrementalDiff?: { readonly stat: string; readonly patch: string } | null;
  readonly commitWarnings?: readonly string[];
}
function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… [truncated]`;
}
function formatOpenFindingsBlock(blindFindings: readonly Record<string, unknown>[]): string {
  if (blindFindings.length === 0) return "(none)";
  const ordered = [...blindFindings].sort((left, right) =>
    (FINDING_SEVERITY_ORDER[String(left["severity"] ?? "P3")] ?? 9) -
    (FINDING_SEVERITY_ORDER[String(right["severity"] ?? "P3")] ?? 9));
  const blocks: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const finding of ordered) {
    const compact = {
      findingKey: finding["findingKey"],
      chainKey: finding["chainKey"],
      severity: finding["severity"],
      status: finding["status"],
      title: finding["title"],
      detail: clip(String(finding["detail"] ?? ""), MAX_FINDING_DETAIL_CHARS),
      file: finding["file"],
      line: finding["line"],
      proof: finding["proof"] == null ? null : clip(String(finding["proof"]), MAX_FINDING_PROOF_CHARS),
    };
    const text = JSON.stringify(compact, null, 2);
    if (blocks.length > 0 && used + text.length + 2 > MAX_OPEN_FINDINGS_CHARS) {
      omitted += 1;
      continue;
    }
    blocks.push(text);
    used += text.length + 2;
  }
  if (omitted > 0) {
    blocks.push(`... (${omitted} more open findings omitted; focus on the high-priority findings listed above and real defects in the current diff)`);
  }
  return blocks.join("\n");
}
export function compileReviewSeatPrompt(input: CompileReviewSeatPromptInput): string {
  const blindFindings = input.openFindings
    .filter((finding) => finding.status === "open")
    .map((finding) => redactProvenance({
      findingKey: finding.findingKey,
      chainKey: finding.chainKey,
      severity: finding.severity,
      status: finding.status,
      title: finding.title,
      detail: finding.detail,
      file: finding.file,
      line: finding.line,
      proof: finding.proof,
    }) as Record<string, unknown>);
  const skillsBlock = input.skills.length === 0
    ? "(no extra skills mounted)"
    : input.skills.map((skill) => `- ${skill.name} @ ${skill.path}\n${clip(skill.body.trim(), MAX_SKILL_CHARS)}`).join("\n\n");
  const rawDiff = `${input.diffStat}\n\n${input.diffPatch}`.trim();
  const clippedDiff = clip(rawDiff, MAX_DIFF_CHARS);
  const diffSection = input.diffSpillPath
    ? `${clippedDiff}\n\nFull untruncated diff: ${input.diffSpillPath} (inspect selectively with read_file if truncated above).`
    : clippedDiff;
  const openFindingsBlock = formatOpenFindingsBlock(blindFindings);
  const snapshotNotice = input.isolationMode === "snapshot"
    ? `> ISOLATED READ-ONLY SNAPSHOT: you are inspecting an isolated read-only snapshot without node_modules or build artifacts${(input.skippedUntrackedCount ?? 0) > 0 ? ` (${input.skippedUntrackedCount} oversized/unsafe untracked file(s) skipped)` : ""}. Do static read-only inspection only; never install dependencies, build, or edit files.`
    : null;
  const incrementalRaw = input.incrementalDiff
    ? `${input.incrementalDiff.stat}\n\n${input.incrementalDiff.patch}`.trim()
    : "";
  const incrementalSection = incrementalRaw.length > 0
    ? `## Changes Since Previous Round\n${clip(incrementalRaw, MAX_DIFF_CHARS)}`
    : null;
  const commitWarnings = (input.commitWarnings ?? []).filter((warning) => warning.trim().length > 0).slice(0, 8);
  const warningsSection = commitWarnings.length > 0
    ? `# Recent Anti-Goodhart Commit Warnings\nVerify each warning below and raise a finding when tests or thresholds were weakened without justification.\n${commitWarnings.map((warning) => `- ${clip(warning, 240)}`).join("\n")}`
    : null;
  return [
    "> READ-ONLY BLIND REVIEW SEAT. Do NOT edit, create, delete, or format any file in the repository.",
    ...(snapshotNotice ? [snapshotNotice] : []),
    "> Do NOT attempt to waive findings or approve commits. Your ONLY submission channel is `wh_submit_review`.",
    `# Seat\nroundId: ${input.roundId}\nseatKey: ${input.seatKey}\nfence: ${input.fence}\nangle: ${input.angle}\nrepo: ${input.repoPath}\ndiffBase: ${input.diffBaseRef}`,
    `# Task\n${input.task}`,
    `# Inspection Strategy\n1. Start from ${incrementalSection ? "## Changes Since Previous Round, " : ""}# Open Findings, and the # Diff stat/hunks before opening repository files; when the full diff is spilled to disk, read only the relevant changed-file hunks instead of dumping the entire spill file at once.\n2. Locate affected callers, contracts, and invariants with targeted search or file outlines before reading full source files; avoid fanning out many whole-file reads in a single turn (which risks mid-review context compaction and memory loss).\n3. Keep full rigor on real risk: read complete files and call chains wherever needed to prove or falsify a defect, then converge and call wh_submit_review promptly.`,
    ...(input.extraInstructions ? [`# Extra Focus\n${input.extraInstructions}`] : []),
    ...(incrementalSection ? [incrementalSection] : []),
    ...(warningsSection ? [warningsSection] : []),
    `# Diff\n${diffSection || "(empty diff)"}`,
    `# Open Findings (blind, provenance stripped)\n${openFindingsBlock}`,
    `# Skills\n${skillsBlock}`,
    `# Output Contract\n${buildReviewVerdictContractText()}`,
    `# Submit\nStay focused on the diff and listed findings—avoid reading unrelated files—and call wh_submit_review promptly.\nCall wh_submit_review({"roundId":${JSON.stringify(input.roundId)},"seatKey":${JSON.stringify(input.seatKey)},"fence":${input.fence},"output":<ReviewVerdictOutput>}).\nIf validation fails, fix the reported field path and resubmit in the same turn.`,
  ].join("\n\n");
}
