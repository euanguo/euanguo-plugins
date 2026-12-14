import type {
  AntiGoodhartReport,
  FindingRecord,
  GateRunSummary,
  RunRecord,
  WaveRecord,
} from "../lib/schemas.ts";
import { listBlockingFindings } from "./findings.ts";

export function buildSpecReviewPrompt(
  run: RunRecord,
  findings: readonly FindingRecord[] = [],
): string {
  const openFindings = findings.filter((f) => f.status === "open");
  const lines: string[] = [
    `[Spec Harness — Stage: Spec Review (Read-Only)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `You are performing a READ-ONLY specification audit before any code is written.`,
    `DO NOT modify any files in the repository.`,
    ``,
    `Inspect the OpenSpec change "${run.changeId}" (proposal.md, design.md, specs/, tasks.md) and check:`,
    `1. Are acceptance criteria concrete, testable, and unambiguous?`,
    `2. Are failure modes, boundary conditions, and out-of-scope guards specified?`,
    `3. Are tasks ordered into clean single-writer slices without hidden dependencies?`,
  ];

  if (openFindings.length > 0) {
    lines.push(
      ``,
      `### Previously Open Spec Findings (Silence NEVER Closes Them)`,
      `To close any finding below, you MUST include its \`findingId\` and concrete verification \`proof\` in \`closures\` when calling \`spec_harness_submit_review\`:`,
      ...openFindings.map(
        (f) =>
          `- [${f.id}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}: ${f.detail}`,
      ),
    );
  }

  lines.push(
    ``,
    `Submit your verdict by calling \`spec_harness_submit_review\` with:`,
    `- \`verdict\`: "pass" or "fail"`,
    `- \`findings\`: structured P0/P1/P2 spec gaps (dimension: "spec")`,
    `- \`closures\`: array of \`{ findingId, proof }\` for previously open spec findings that are now resolved`,
    `- \`summary\`: concise audit conclusion`,
  );
  return lines.join("\n");
}

export function buildPreflightPrompt(run: RunRecord, waves: readonly WaveRecord[]): string {
  const waveList = waves
    .map((w) => `- Wave #${w.seq}: ${w.title}${w.allowedScope.length ? ` (scope: ${w.allowedScope.join(", ")})` : ""}`)
    .join("\n");
  return [
    `[Spec Harness — Stage: Preflight Exploration (Read-Only)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `Before any implementation wave begins, perform a concise READ-ONLY codebase preflight:`,
    `1. Read the OpenSpec change "${run.changeId}" (proposal, design, specs, tasks).`,
    `2. Identify 2–4 exemplar files/patterns already in this repository that implementation MUST follow.`,
    `3. Trace upstream callers and downstream consumers affected by this change.`,
    `4. List key edge cases and negative test scenarios that workers MUST verify.`,
    ``,
    waveList ? `Planned Waves:\n${waveList}\n` : "",
    `DO NOT modify any repository files. Record your findings by calling \`spec_harness_record_preflight\`.`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildWaveWorkerPrompt(params: {
  readonly run: RunRecord;
  readonly wave: WaveRecord;
}): string {
  const { run, wave } = params;
  const sections: string[] = [
    `[Spec Harness — Stage: Wave #${wave.seq} Implementation]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    `Wave Title: ${wave.title}`,
  ];

  if (wave.taskItems.length > 0) {
    sections.push("", "### Assigned Tasks", ...wave.taskItems.map((t) => `- ${t}`));
  }
  if (wave.allowedScope.length > 0) {
    sections.push(
      "",
      "### Allowed File Scope (Enforced by Host Diff Guard)",
      ...wave.allowedScope.map((s) => `- \`${s}\``),
    );
  }
  const exemplars =
    wave.exemplars.length > 0 ? wave.exemplars : (run.preflight?.exemplars ?? []);
  if (exemplars.length > 0) {
    sections.push("", "### Repository Exemplars to Follow", ...exemplars.map((e) => `- ${e}`));
  }
  const negatives =
    wave.negativeCases.length > 0
      ? wave.negativeCases
      : (run.preflight?.negativeCases ?? []);
  if (negatives.length > 0) {
    sections.push("", "### Required Negative / Boundary Test Cases", ...negatives.map((n) => `- ${n}`));
  }

  sections.push(
    "",
    "### Non-Negotiable Harness Invariants",
    "1. Never add `.skip` / `.only` / `xit`, never delete existing tests, never weaken coverage/lint/type thresholds (Anti-Goodhart Diff Guard runs on Host).",
    "2. Never run `git push` or silently bypass OpenSpec requirements. If the spec conflicts with reality, call `spec_harness_propose_amendment` and wait for approval.",
    "3. When your wave edits and local checks are complete, call `spec_harness_submit_wave` with a factual summary of changed files and tests written. Host will independently run Fast Gates and Diff Guard.",
  );

  return sections.join("\n");
}

export function buildDiffReviewPrompt(params: {
  readonly run: RunRecord;
  readonly findings: readonly FindingRecord[];
  readonly diffStat: string;
  readonly unifiedDiff: string;
  readonly diffTruncated: boolean;
}): string {
  const { run, findings, diffStat, unifiedDiff, diffTruncated } = params;
  const openFindings = findings.filter((f) => f.status === "open");
  const isStrict = run.track === "strict";
  const isLite = run.track === "lite";

  const lines: string[] = [
    `[Spec Harness — Stage: Independent Diff Review (Round #${run.reviewRound + 1}, STRICT READ-ONLY)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `CRITICAL READ-ONLY INVARIANT: Do NOT modify, create, or delete any file in the workspace. Host compares the Git tree fingerprint before and after your turn; any workspace mutation immediately fails this review.`,
    ``,
    `### Audit Scope`,
    isLite
      ? `- Single-pass review: verify spec adherence, correctness, edge cases, and test quality.`
      : `- Stage A (Spec Compliance): verify every OpenSpec requirement and task in "${run.changeId}" is genuinely implemented without silent shortcuts.`,
    !isLite
      ? `- Stage B (Code Quality & Caller Safety): inspect full diff AND read surrounding callers/interfaces to catch regressions, subtle bugs, error handling gaps, and weak assertions.`
      : "",
    isStrict
      ? `- Stage C (Cross-Wave Convergence): verify all waves integrate cleanly with consistent abstractions, no dead code, and no mismatched contracts.`
      : "",
  ].filter(Boolean);

  if (openFindings.length > 0) {
    lines.push(
      "",
      "### Previously Open Findings (Silence NEVER Closes Them)",
      "To close any finding below, you MUST include its `findingId` and concrete verification `proof` in `closures` when calling `spec_harness_submit_review`:",
      ...openFindings.map(
        (f) =>
          `- [${f.id}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}: ${f.detail}`,
      ),
    );
  }

  lines.push(
    "",
    "### Diff Summary (`git diff --stat`)",
    "```text",
    diffStat.trim() || "(no diff stat)",
    "```",
    "",
    `### Unified Diff${diffTruncated ? " (truncated — read workspace files directly for omitted hunks)" : ""}`,
    "```diff",
    unifiedDiff.trim() || "(empty diff)",
    "```",
    "",
    "### Submission Protocol",
    "Call `spec_harness_submit_review` with:",
    "- `verdict`: \"pass\" ONLY if there are zero open P0/P1 defects; otherwise \"fail\".",
    "- `findings`: array of `{ severity: 'P0'|'P1'|'P2', dimension: 'spec'|'code'|'convergence'|'security'|'goodhart', file, line, title, detail, fix, chainKey? }`.",
    "- `closures`: array of `{ findingId, proof }` for previously open findings that are verifiably fixed.",
    "- `summary`: concise objective rationale.",
  );

  return lines.join("\n");
}

export function buildRemediationPrompt(params: {
  readonly run: RunRecord;
  readonly wave: WaveRecord | null;
  readonly findings: readonly FindingRecord[];
  readonly lastGateFailure: GateRunSummary | null;
  readonly lastDiffGuard: AntiGoodhartReport | null;
}): string {
  const { run, wave, findings, lastGateFailure, lastDiffGuard } = params;
  const blocking = listBlockingFindings(findings);
  const lines: string[] = [
    `[Spec Harness — Stage: Targeted Remediation]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track} | Review Round: ${run.reviewRound}`,
    ``,
    `Fix the root causes of every blocking issue below without introducing hacks, disabled checks, or test skips.`,
  ];

  if (blocking.length > 0) {
    lines.push(
      "",
      `### Open Blocking Findings (${blocking.length})`,
      ...blocking.map(
        (f) =>
          `- [${f.id}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}\n  Detail: ${f.detail}${f.fix ? `\n  Suggested Fix: ${f.fix}` : ""}`,
      ),
    );
  }

  if (lastGateFailure && (!lastGateFailure.passed || lastGateFailure.treeTampered)) {
    lines.push("", `### Failed Host Gate (${lastGateFailure.kind})`);
    if (lastGateFailure.treeTampered) {
      lines.push("- Workspace tree changed unexpectedly during read-only check execution.");
    }
    for (const r of lastGateFailure.results.filter((item) => !item.passed)) {
      lines.push(
        `- ${r.name} (\`${r.command}\`) exit=${r.exitCode}${r.timedOut ? " [TIMED OUT]" : ""}:`,
        "```text",
        r.outputTail.slice(-1500) || "(no output)",
        "```",
      );
    }
  }

  if (lastDiffGuard && !lastDiffGuard.passed) {
    lines.push(
      "",
      "### Anti-Goodhart Diff Guard Violations",
      ...lastDiffGuard.violations
        .filter((v) => v.severity === "error")
        .map(
          (v) =>
            `- [${v.ruleId}] ${v.file}${v.line ? `:${v.line}` : ""} — ${v.message}${v.excerpt ? ` (${v.excerpt})` : ""}`,
        ),
    );
  }

  if (wave && wave.allowedScope.length > 0) {
    lines.push("", `Allowed Wave Scope: ${wave.allowedScope.join(", ")}`);
  }

  lines.push(
    "",
    "### Submission Protocol",
    "When all fixes are implemented and verified locally, call `spec_harness_submit_wave` with your remediation summary. Host will re-run Fast Gates, Diff Guard, and independent Review.",
  );

  return lines.join("\n");
}

export function buildSimplifyPrompt(run: RunRecord, diffStat: string): string {
  return [
    `[Spec Harness — Stage: Simplify & Hygiene Pass]`,
    `Run: ${run.id} | Change: ${run.changeId}`,
    ``,
    `All blocking review findings are resolved. Perform a behavior-preserving simplification pass across the changed files:`,
    `1. Remove dead code, redundant wrappers, and stale comments that carry no value.`,
    `2. Keep tests sharp and focused — do NOT delete valid assertions or alter public behavior.`,
    `3. Do NOT run \`git push\`.`,
    ``,
    `Changed files:`,
    "```text",
    diffStat.trim() || "(no diff stat)",
    "```",
    ``,
    `When finished, call \`spec_harness_submit_wave\` with a brief note of simplifications made (or "no changes needed"). Host will proceed to Milestone Gates.`,
  ].join("\n");
}

export function buildManagedThreadInstructions(params: {
  readonly run: RunRecord;
  readonly wave: WaveRecord | null;
  readonly openBlockingCount: number;
  readonly pendingAmendmentsCount: number;
}): string {
  const { run, wave, openBlockingCount, pendingAmendmentsCount } = params;
  return [
    `[Spec Harness Managed Thread Context]`,
    `- Run ID: ${run.id} | Change: ${run.changeId} | Track: ${run.track} | Stage: ${run.stage} | Status: ${run.status}`,
    wave ? `- Active Wave: #${wave.seq} (${wave.title})` : null,
    `- Open Blocking Findings (P0/P1): ${openBlockingCount} | Pending Spec Amendments: ${pendingAmendmentsCount}`,
    `- Hard Rules: Never run \`git push\`. Never add skipped tests or weaken gate thresholds. Report completion strictly through \`spec_harness_*\` tools; Host verifies all checks independently.`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}
