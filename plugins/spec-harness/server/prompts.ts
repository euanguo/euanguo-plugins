import { matchesAnyGlob } from "../host/anti-goodhart.ts";
import type {
  AntiGoodhartReport,
  AntiGoodhartViolation,
  FindingRecord,
  GateCommand,
  GateRunSummary,
  OutOfScopeJustification,
  ParallelIsolationMode,
  ReviewLens,
  RunRecord,
  ScopeEnforcementMode,
  SettledDecisionRecord,
  WaveRecord,
} from "../lib/schemas.ts";
import { type IncomingFinding, listBlockingFindings } from "./findings.ts";
import type { BuiltInStagePlaybook } from "./stage-playbooks.ts";

export interface MountedSkillDirective {
  readonly name: string;
  readonly filePath: string | null;
  readonly description: string | null;
}

function sanitizePromptInline(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/`/g, "'").trim();
}

const HIGH_RISK_PATH_RE =
  /(?:^|\/)(?:auth|security|permission|permissions|policy|policies|migration|migrations|schema|schemas|crypto|token|tokens|secret|secrets|contract|contracts|db|database|lock|locks|lockfile)(?:\/|\.|[-_]|$)|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i;

function buildWaveGroupedFileIndex(params: {
  readonly changedFiles: readonly string[];
  readonly deletedFiles: readonly string[];
  readonly untrackedFiles: readonly string[];
  readonly waves: readonly WaveRecord[];
  readonly baseSha: string | null;
}): string[] {
  const { changedFiles, deletedFiles, untrackedFiles, waves, baseSha } = params;
  if (changedFiles.length === 0) {
    return ["(no changed files detected)"];
  }
  const deletedSet = new Set(deletedFiles);
  const untrackedSet = new Set(untrackedFiles);

  const grouped = new Map<string, string[]>();
  const sharedGroup: string[] = [];

  for (const file of changedFiles) {
    const tags: string[] = [];
    if (untrackedSet.has(file)) tags.push("[NEW UNTRACKED]");
    if (deletedSet.has(file)) tags.push("[DELETED]");
    if (HIGH_RISK_PATH_RE.test(file)) tags.push("[HIGH-RISK]");
    const entry = tags.length > 0 ? `- \`${file}\` ${tags.join(" ")}` : `- \`${file}\``;

    const owner = waves.find(
      (w) => w.allowedScope.length > 0 && matchesAnyGlob(file, w.allowedScope),
    );
    if (owner) {
      const label = `${owner.waveKey || `w${owner.seq}`} — ${sanitizePromptInline(owner.title)}`;
      const bucket = grouped.get(label) ?? [];
      bucket.push(entry);
      grouped.set(label, bucket);
    } else {
      sharedGroup.push(entry);
    }
  }

  const out: string[] = [];
  for (const [label, items] of grouped) {
    out.push(`#### Wave ${label} (${items.length} file(s))`, ...items);
  }
  if (sharedGroup.length > 0) {
    out.push(
      grouped.size > 0
        ? `#### Shared / Unscoped Files (${sharedGroup.length} file(s))`
        : `#### Changed Files (${sharedGroup.length} file(s))`,
      ...sharedGroup,
    );
  }
  const inspectRef = baseSha?.trim() || "HEAD";
  out.push(
    "",
    "#### Read-Only Inspection Guide",
    `- Tracked hunks: \`git diff --no-ext-diff ${sanitizePromptInline(inspectRef)} -- <file>\` | \`[NEW UNTRACKED]\`: read directly; prioritize \`[HIGH-RISK]\` and lens files.`,
  );
  return out;
}

function formatChangeDirectory(run: RunRecord): string | null {
  if (!run.openspecRoot?.trim()) return null;
  const trimmed = run.openspecRoot.trim().replace(/[\\/]+$/, "");
  return `${trimmed}/changes/${run.changeId}`;
}

function buildSpecLocationBlock(run: RunRecord): string[] {
  const changeDir = formatChangeDirectory(run);
  if (!changeDir) return [];
  const safeDir = sanitizePromptInline(changeDir);
  const isExternal =
    run.specLocation === "external_managed" ||
    run.specLocation === "external_custom";
  if (isExternal) {
    return [
      "",
      "### OpenSpec Storage Location (EXTERNAL — Zero Repo Intrusion)",
      `- Change Directory: \`${safeDir}\` (read \`proposal.md\`, \`design.md\`, \`tasks.md\`, \`specs/\` here; NEVER create \`openspec/\` inside target repo).`,
    ];
  }
  return [
    "",
    "### OpenSpec Storage Location (In-Repo)",
    `- Change Directory: \`${safeDir}\``,
  ];
}

function buildMountedSkillsBlock(
  mountedSkills: readonly MountedSkillDirective[] | undefined,
): string[] {
  if (!mountedSkills || mountedSkills.length === 0) return [];
  return [
    "",
    "### Mounted Stage Skills (Read Before Acting)",
    ...mountedSkills.map((s) => {
      const safeName = sanitizePromptInline(s.name);
      const safePath = s.filePath ? sanitizePromptInline(s.filePath) : null;
      const safeDesc = s.description ? sanitizePromptInline(s.description) : null;
      return safePath
        ? `- \`${safeName}\`: read \`${safePath}\`${safeDesc ? ` — ${safeDesc}` : ""}`
        : `- \`${safeName}\``;
    }),
  ];
}

function buildSettledDecisionsBlock(
  decisions: readonly SettledDecisionRecord[] | undefined,
  options?: { readonly blindReview?: boolean },
): string[] {
  if (!decisions || decisions.length === 0) return [];
  if (options?.blindReview) {
    // CE session-settled blind-review isolation: omit user-directed/user-approved provenance.
    return [
      "",
      "### Confirmed Behavior Specifications",
      ...decisions.map((d) => `- **${d.topic}**: ${d.decision}`),
    ];
  }
  return [
    "",
    "### Settled Decisions (Locked — Do NOT Re-Ask or Override)",
    ...decisions.map(
      (d) =>
        `- [${d.decisionClass}] **${d.topic}**: ${d.decision}${d.rationale ? ` (context: ${d.rationale})` : ""}`,
    ),
  ];
}

function buildParentReviewFocusBlock(
  focusItems: readonly string[] | undefined,
): string[] {
  if (!focusItems || focusItems.length === 0) return [];
  const cleaned = focusItems.map((item) => sanitizePromptInline(item)).filter(Boolean);
  if (cleaned.length === 0) return [];
  return [
    "",
    `### Mandatory Architectural Audit Focus (${cleaned.length} item(s) — Verify Independently, Anti-Anchoring)`,
    "Verify each area directly against code/diffs; raise P0/P1 ONLY for confirmed defects (never fabricate findings):",
    ...cleaned.map((item, idx) => `${idx + 1}. ${item}`),
  ];
}

const REVIEW_SCHEMA_FALLBACK =
  "{ verdict: 'pass'|'fail', summary, findings: [{ severity: 'P0'|'P1'|'P2', dimension: 'spec'|'code'|'convergence'|'security'|'goodhart', file?, line?, title, detail, fix?, findingId?, chainKey? }], closures: [{ findingId, proof }] }";

function buildRound2AntiMovingGoalpostsBlock(): string[] {
  return [
    "### Round 2+ Re-Verification Discipline (Anti-Moving-Goalposts)",
    "- Verify ONLY: (1) every previously open P0/P1 finding is genuinely fixed with code + test evidence and explicit `closures[]`; (2) this remediation delta itself introduces zero new regressions, contract breaks, or security defects.",
    "- Do NOT excavate new P1/P2 findings on untouched legacy code; on untouched code, open a new finding ONLY for a real P0 (crash, data loss/corruption, deadlock, or security bypass).",
    "",
  ];
}

function buildOpenFindingsBlock(
  openFindings: readonly FindingRecord[],
  heading: string,
): string[] {
  if (openFindings.length === 0) return [];
  return [
    "",
    `### ${heading} (Silence NEVER Closes Them)`,
    "Close fixed items in `closures: [{ findingId, proof }]`; re-raise unresolved items in `findings[]` with their `findingId` & `chainKey`:",
    ...openFindings.map(
      (f) =>
        `- [${f.id} | chainKey=${f.chainKey}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}: ${f.detail}`,
    ),
  ];
}

function buildWaivedFindingsBlock(waivedFindings: readonly FindingRecord[]): string[] {
  if (waivedFindings.length === 0) return [];
  return [
    "",
    `### Arbitrated Waivers & Settled Rulings (${waivedFindings.length} — Do NOT Re-Raise)`,
    ...waivedFindings.map(
      (f) =>
        `- [${f.id}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title} | Ruling: ${f.arbitrationNote || f.closureProof || "Waived by operator"}`,
    ),
  ];
}

export function buildSpecReviewPrompt(params: {
  readonly run: RunRecord;
  readonly findings?: readonly FindingRecord[];
  readonly settledDecisions?: readonly SettledDecisionRecord[];
  readonly mountedSkills?: readonly MountedSkillDirective[];
  readonly builtInPlaybookEnabled?: boolean;
}): string {
  const {
    run,
    findings = [],
    settledDecisions = [],
    mountedSkills = [],
    builtInPlaybookEnabled = true,
  } = params;
  const openFindings = findings.filter((f) => f.status === "open");
  const lines: string[] = [
    `[Spec Harness — Stage: Spec Review (Read-Only)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `Audit OpenSpec change "${run.changeId}" read-only (acceptance testability, failure/boundary/out-of-scope guards, single-writer wave decomposability).`,
    ...buildSpecLocationBlock(run),
    ...buildSettledDecisionsBlock(settledDecisions),
    ...buildMountedSkillsBlock(mountedSkills),
    ...buildOpenFindingsBlock(openFindings, "Previously Open Spec Findings"),
    "",
    builtInPlaybookEnabled
      ? "Call `spec_harness_submit_review` (or `spec_harness_ask_clarification` ONLY for unresolvable product/contract decisions, never repo facts)."
      : `Submit via \`spec_harness_submit_review\` with \`${REVIEW_SCHEMA_FALLBACK}\` (pass ONLY if zero blocking P0/P1 gaps remain; silence never closes an open finding; call \`spec_harness_ask_clarification\` only for unresolvable product decisions).`,
  ];
  return lines.join("\n");
}

export function buildPreflightPrompt(params: {
  readonly run: RunRecord;
  readonly waves: readonly WaveRecord[];
  readonly settledDecisions?: readonly SettledDecisionRecord[];
  readonly mountedSkills?: readonly MountedSkillDirective[];
}): string {
  const { run, waves, settledDecisions = [], mountedSkills = [] } = params;
  const waveList = waves
    .map(
      (w) =>
        `- Wave #${w.seq} (${w.waveKey || `w${w.seq}`}): ${w.title}${w.allowedScope.length ? ` (scope: ${w.allowedScope.join(", ")})` : ""}`,
    )
    .join("\n");
  return [
    `[Spec Harness — Stage: Preflight Exploration (Read-Only)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `Perform read-only preflight for "${run.changeId}": read OpenSpec, pick real repo exemplars, trace callers/state writers, and list slice-specific negative cases.`,
    ...buildSpecLocationBlock(run),
    ...buildSettledDecisionsBlock(settledDecisions),
    ...buildParentReviewFocusBlock(run.parentReviewFocus),
    ...buildMountedSkillsBlock(mountedSkills),
    waveList ? `\nInitial Wave Outline:\n${waveList}` : "",
    ``,
    `Call \`spec_harness_record_preflight\` (never mutate files; ask clarification only for unresolvable product decisions).`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildPlanPrompt(params: {
  readonly run: RunRecord;
  readonly existingWaves: readonly WaveRecord[];
  readonly settledDecisions?: readonly SettledDecisionRecord[];
  readonly operatorFeedback?: string | null;
  readonly mountedSkills?: readonly MountedSkillDirective[];
  readonly builtInPlaybookEnabled?: boolean;
  readonly fastGates?: readonly GateCommand[];
  readonly parallelIsolation?: ParallelIsolationMode;
  readonly scopeEnforcementMode?: ScopeEnforcementMode;
}): string {
  const {
    run,
    existingWaves,
    settledDecisions = [],
    operatorFeedback,
    mountedSkills = [],
    builtInPlaybookEnabled = true,
    fastGates = [],
    parallelIsolation = "auto",
    scopeEnforcementMode = "flexible",
  } = params;

  const enabledFastGates = fastGates.filter((g) => g.enabled);
  const lines: string[] = [
    `[Spec Harness — Stage: Wave DAG Planning (Read-Only)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track} | Entry Mode: ${run.entryMode ?? "explicit"} | Max Parallel Slices: ${run.maxWaveConcurrency} | Parallel Isolation Policy: ${parallelIsolation} | Scope Enforcement Mode: ${scopeEnforcementMode}`,
    ``,
    `Decompose "${run.changeId}" into an acyclic Wave DAG (strict read-only; zero file edits).`,
    ...(scopeEnforcementMode === "strict"
      ? [
          `STRICT SCOPE ENFORCEMENT ACTIVE: Host Diff Guard blocks ANY edit outside each wave's \`allowedScope\` (no \`outOfScopeJustifications\`). Include all impl, test, and compile-time caller files in each wave's \`allowedScope\`.`,
        ]
      : []),
    ...buildSpecLocationBlock(run),
  ];

  if (enabledFastGates.length > 0) {
    lines.push(
      "",
      "### Host Fast Gates (Auto-Run After Each Wave / Frontier — Do NOT Duplicate in Intermediate `verifyCommands`)",
      ...enabledFastGates.map(
        (g) => `- ${sanitizePromptInline(g.name)}: \`${sanitizePromptInline(g.command)}\`${g.required ? " [required]" : " [optional]"}`,
      ),
    );
  }

  if (operatorFeedback) {
    lines.push(
      "",
      "### Operator Revision Feedback (Must Address Before Resubmitting)",
      operatorFeedback,
    );
  }

  if (run.preflight) {
    lines.push(
      "",
      "### Preflight Context",
      `Summary: ${run.preflight.summary}`,
      ...(run.preflight.exemplars.length
        ? [`Exemplars: ${run.preflight.exemplars.join(", ")}`]
        : []),
      ...(run.preflight.callers.length
        ? [`Callers & Shared State Writers: ${run.preflight.callers.join("; ")}`]
        : []),
      ...(run.preflight.risks.length
        ? [`Risks: ${run.preflight.risks.join("; ")}`]
        : []),
      ...(run.preflight.negativeCases.length
        ? [`Negative Cases: ${run.preflight.negativeCases.join("; ")}`]
        : []),
    );
  } else {
    lines.push(
      "",
      "### Single-Pass Grounding + Wave DAG Planning",
      "Inspect the repo directly in this pass (2–4 exemplars, callers/hotspots/state writers, fast isolation-safe `verifyCommands`) and attach `preflight?: { exemplars, callers, risks, negativeCases }` in `spec_harness_submit_plan`.",
    );
  }

  if (existingWaves.length > 0) {
    lines.push(
      "",
      "### Current Task Inventory",
      ...existingWaves.flatMap((w) =>
        w.taskItems.length > 0
          ? w.taskItems.map((t) => `- ${t}`)
          : [`- ${w.title}`],
      ),
    );
  }

  lines.push(
    ...buildSettledDecisionsBlock(settledDecisions),
    ...buildMountedSkillsBlock(mountedSkills),
    "",
    ...(builtInPlaybookEnabled
      ? [
          "Follow your planning playbook (3–6 cohesive waves, intentional `isolationHint` + shape-based `workerTier`, real symbols, 100% OpenSpec/Settled-Decision traceability — draft is pre-audited by parent lead).",
        ]
      : [
          "### Wave DAG Design Rules",
          "1. **1 Wave = 1 Fresh Thread (3–6 Cohesive Waves)**: Sibling `parallel_slices` waves share `dependsOn` and need disjoint non-empty `allowedScope` (impl + tests, <= 4 concurrent).",
          "2. **Isolation (`isolationHint`) & Singletons**: Default `worktree` (recommended on `strict` when worktrees are enabled); use `in_place` on `standard`/`lite` only for strictly disjoint files + fast slice tests. Quarantine shared contracts/barrels in `serial` and migrations/lockfiles/E2E in `exclusive_singleton`.",
          "3. **Shape `workerTier` & `ephemeralProfile`**: Use `workerTier: 'strong'` only for complex contracts/locks/refactors; ground `ephemeralProfile` (`difficultyTier`, `difficultySignals[]`, `rationale`).",
          "4. **Facts vs Decisions**: Verify real symbols yourself; call `spec_harness_ask_clarification` only for unresolvable product/contract decisions.",
        ]),
    ...(run.entryMode === "auto"
      ? [
          "Include grounded `ephemeralProfile: { difficultyTier, difficultySignals, rationale, recommendedDirectEdit?, profileOverrides? }` in `spec_harness_submit_plan`.",
        ]
      : []),
    "Submit via `spec_harness_submit_plan` with `{ summary, waves, preflight?, ephemeralProfile? }`.",
  );

  return lines.join("\n");
}

function buildDeclaredOutOfScopeBlock(waves: readonly WaveRecord[]): string[] {
  const entries: Array<{
    readonly waveKey: string;
    readonly item: OutOfScopeJustification;
  }> = [];
  for (const w of waves) {
    for (const item of w.outOfScopeJustifications ?? []) {
      entries.push({ waveKey: w.waveKey || `w${w.seq}`, item });
    }
  }
  if (entries.length === 0) return [];
  return [
    "",
    `### Declared Out-of-Scope Architectural Edits (${entries.length} — Audit Carefully)`,
    ...entries.map(
      ({ waveKey, item }) =>
        `- [${sanitizePromptInline(waveKey)}] \`${sanitizePromptInline(item.file)}\` (${item.category}): ${sanitizePromptInline(item.reason)}`,
    ),
  ];
}

export function buildScopeJudgePrompt(params: {
  readonly run: RunRecord;
  readonly wave: WaveRecord;
  readonly justifiedEdits: readonly OutOfScopeJustification[];
  readonly diffStat: string;
  readonly unifiedDiff: string;
  readonly diffTruncated: boolean;
  readonly siblingOverlaps?: readonly string[];
}): string {
  const {
    run,
    wave,
    justifiedEdits,
    diffStat,
    unifiedDiff,
    diffTruncated,
    siblingOverlaps = [],
  } = params;
  const waveKey = wave.waveKey || `w${wave.seq}`;
  return [
    `[Spec Harness — Per-Slice Out-of-Scope Architectural Judge (Wave ${waveKey}, STRICT READ-ONLY)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `STRICT READ-ONLY: Do NOT modify any file. Wave \`${waveKey}\` ("${sanitizePromptInline(wave.title)}") declared ${justifiedEdits.length} out-of-scope edit(s) under 3-Tier Flexible Scope.`,
    `- Pass (\`verdict: "pass"\`) if edits are clean, minimal, architecturally sound cross-layer additions (preferable to dirty workarounds).`,
    `- Fail (\`verdict: "fail"\` with P0/P1) ONLY for gate weakening, broken callers/invariants, sibling overlap risk, or unrelated scope creep.`,
    ...buildSpecLocationBlock(run),
    ``,
    `### Nominal Wave Scope`,
    ...(wave.allowedScope.length > 0
      ? wave.allowedScope.map((s) => `- \`${sanitizePromptInline(s)}\``)
      : ["- (unscoped)"]),
    ``,
    `### Declared Out-of-Scope Justifications`,
    ...justifiedEdits.map(
      (j) =>
        `- \`${sanitizePromptInline(j.file)}\` (${j.category})${siblingOverlaps.includes(j.file) ? " [OVERLAPS ACTIVE SIBLING SCOPE]" : ""}: ${sanitizePromptInline(j.reason)}`,
    ),
    ``,
    `### Out-of-Scope Diff Summary`,
    "```text",
    diffStat.trim() || "(no diff stat)",
    "```",
    ``,
    `### Out-of-Scope Unified Diff${diffTruncated ? " (truncated — inspect listed files read-only)" : ""}`,
    "```diff",
    unifiedDiff.trim() || "(empty diff)",
    "```",
    ``,
    `Call \`spec_harness_submit_review\` with \`{ verdict: "pass" | "fail", summary, findings, closures: [] }\`.`,
  ].join("\n");
}

export function buildWaveWorkerPrompt(params: {
  readonly run: RunRecord;
  readonly wave: WaveRecord;
  readonly settledDecisions?: readonly SettledDecisionRecord[];
  readonly mountedSkills?: readonly MountedSkillDirective[];
  readonly fastGates?: readonly GateCommand[];
  readonly inPlaceParallel?: boolean;
  readonly siblingWaveKeys?: readonly string[];
  readonly scopeEnforcementMode?: ScopeEnforcementMode;
  readonly protectedGlobs?: readonly string[];
}): string {
  const {
    run,
    wave,
    settledDecisions = [],
    mountedSkills = [],
    fastGates = [],
    inPlaceParallel = wave.isolationMode === "in_place",
    siblingWaveKeys = [],
    scopeEnforcementMode = "flexible",
    protectedGlobs = [],
  } = params;
  const isFlexibleScope = scopeEnforcementMode === "flexible";
  const enabledFastGates = fastGates.filter((g) => g.enabled);
  const workerTier = wave.workerTier ?? "standard";
  const sections: string[] = [
    `[Spec Harness — Stage: Wave #${wave.seq} (${wave.waveKey || `w${wave.seq}`}) Implementation]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track} | Worker Tier: ${workerTier}${wave.shapeReason ? ` (${sanitizePromptInline(wave.shapeReason)})` : ""}`,
    `Wave Title: ${wave.title} | Mode: ${wave.executionMode}${wave.isolationMode ? ` (${wave.isolationMode})` : ""}`,
    workerTier === "strong"
      ? "Posture (Strong-Shape): Inspect cross-module seams, concurrency/lock ordering, and callers before editing."
      : "Posture (Standard): Fulfill the wave deliverables faithfully; cleanly fix obvious adjacent defects or type hazards with a brief note, avoiding unnecessary refactors.",
  ];

  if (wave.dependsOn.length > 0) {
    sections.push(`Depends On: ${wave.dependsOn.join(", ")} (completed)`);
  }

  if (wave.worktreePath) {
    sections.push(
      "",
      "### Isolated Slice Worktree",
      `- Worktree: \`${wave.worktreePath}\`${wave.branchName ? ` (branch \`${wave.branchName}\`)` : ""}`,
      isFlexibleScope
        ? "- Work inside this worktree (never touch main checkout); declare non-protected cross-layer edits in `outOfScopeJustifications` on `spec_harness_submit_wave` for blind review (hard-blocked only under `strict_block` / `strict`)."
        : "- Work inside this worktree strictly within your Allowed File Scope (never touch main checkout).",
    );
  } else if (inPlaceParallel) {
    sections.push(
      "",
      "### Shared-Directory Parallel Slice (In-Place)",
      `- Active Siblings: ${siblingWaveKeys.length > 0 ? siblingWaveKeys.join(", ") : "disjoint parallel_slices waves"}`,
      "- Edit ONLY files inside your Allowed File Scope; NEVER run `git add|commit|checkout|reset|clean|stash`; run only slice-scoped tests (Host runs Fast Gate + Diff Guard at Frontier Barrier).",
    );
  }

  if (wave.taskItems.length > 0) {
    sections.push("", "### Assigned Tasks", ...wave.taskItems.map((t) => `- ${t}`));
  }
  if (wave.allowedScope.length > 0) {
    sections.push(
      "",
      isFlexibleScope
        ? "### Nominal Allowed File Scope (3-Tier Flexible Scope)"
        : "### Allowed File Scope (Strict — Enforced by Host Diff Guard)",
      ...wave.allowedScope.map((s) => `- \`${s}\``),
    );
  }
  if (protectedGlobs.length > 0) {
    sections.push(
      "",
      "### Tier 1 Protected Paths (Never Edit)",
      ...protectedGlobs.map((g) => `- \`${g}\``),
    );
  }
  if (wave.verifyCommands.length > 0) {
    sections.push(
      "",
      "### Targeted Verification Commands",
      ...wave.verifyCommands.map((c) => `- \`${c}\``),
    );
  }
  if (enabledFastGates.length > 0) {
    sections.push(
      "",
      "### Host-Managed Fast Gates (Auto-Run by Host — Do NOT Duplicate)",
      ...enabledFastGates.map(
        (g) => `- ${sanitizePromptInline(g.name)}: \`${sanitizePromptInline(g.command)}\``,
      ),
    );
  }
  const exemplars =
    wave.exemplars.length > 0 ? wave.exemplars : (run.preflight?.exemplars ?? []);
  if (exemplars.length > 0) {
    sections.push("", "### Repository Exemplars", ...exemplars.map((e) => `- ${e}`));
  }
  const negatives =
    wave.negativeCases.length > 0
      ? wave.negativeCases
      : (run.preflight?.negativeCases ?? []);
  if (negatives.length > 0) {
    sections.push("", "### Required Negative / Boundary Cases", ...negatives.map((n) => `- ${n}`));
  }

  sections.push(
    ...buildSpecLocationBlock(run),
    ...buildSettledDecisionsBlock(settledDecisions),
    ...buildParentReviewFocusBlock(run.parentReviewFocus),
    ...buildMountedSkillsBlock(mountedSkills),
    "",
    "### Submission",
    isFlexibleScope
      ? "Run local verification checks, then call `spec_harness_submit_wave` with a factual summary (declare non-protected cross-layer edits in `outOfScopeJustifications` for blind review; use `spec_harness_propose_amendment` only for OpenSpec contradictions/product decisions)."
      : "Run local verification checks, then call `spec_harness_submit_wave` with a factual summary (or `spec_harness_propose_amendment` with `scopeAdditions[]` + `targetWaveKey` if an additional file is required).",
  );

  return sections.join("\n");
}

function describeReviewLens(lens: ReviewLens, track: RunRecord["track"]): string[] {
  if (lens === "spec-and-edge") {
    return [
      "- Primary Lens (Spec Completeness & Edge Cases): verify OpenSpec requirements/tasks have real implementations + tests, flag only genuine OpenSpec contract deviations, and check boundary/error/assertion strength.",
    ];
  }
  if (lens === "security-and-regressions") {
    return [
      "- Primary Lens (Caller Safety, Security & Regressions): trace callers/state writers for regressions and races, audit trust boundaries/Anti-Goodhart shortcuts, and check cleanup/error paths.",
    ];
  }
  if (lens === "convergence") {
    return [
      "- Primary Lens (Cross-Wave Convergence & Architecture): verify cross-wave contract parity, live entry-point wiring, persistence/migration safety, and shared SSOT.",
    ];
  }

  const isStrict = track === "strict";
  const isLite = track === "lite";
  return [
    isLite
      ? "- Single-pass review: verify spec adherence, correctness, edge cases, and test quality."
      : "- Stage A (Spec): verify OpenSpec requirements are implemented/tested and flag only genuine contract deviations.",
    !isLite
      ? "- Stage B (Code & Caller Safety): inspect diff + surrounding callers for regressions, error gaps, and weak assertions."
      : "",
    isStrict
      ? "- Stage C (Cross-Wave Convergence): verify consistent abstractions, live wiring, and contract parity."
      : "",
  ].filter(Boolean);
}

export function collectDiffGuardAuditSignals(
  waves: readonly WaveRecord[],
  runDiffGuard?: AntiGoodhartReport | null,
): AntiGoodhartViolation[] {
  const raw: AntiGoodhartViolation[] = [
    ...(runDiffGuard?.violations ?? []),
    ...waves.flatMap((w) => w.diffGuard?.violations ?? []),
  ].filter((v) => v.severity === "warn");
  const seen = new Set<string>();
  const deduped: AntiGoodhartViolation[] = [];
  for (const v of raw) {
    const key = `${v.ruleId}::${v.file}::${v.line ?? ""}::${v.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(v);
  }
  return deduped;
}

function buildAutomatedAuditSignalsBlock(
  auditSignals: readonly AntiGoodhartViolation[],
): string[] {
  const warns = auditSignals.filter((v) => v.severity === "warn");
  if (warns.length === 0) return [];
  const cap = 25;
  const shown = warns.slice(0, cap);
  const lines = [
    "## Automated Audit Signals (Verify Semantically)",
    "Verify these non-blocking static diff signals semantically — distinguish legitimate refactors, test fixtures/examples, or justified cross-layer edits from real test weakening or lazy boundary violations, and raise P0/P1 findings ONLY for genuine defects:",
    ...shown.map(
      (v) =>
        `- [${v.ruleId}] \`${sanitizePromptInline(v.file)}${v.line ? `:${v.line}` : ""}\` — ${sanitizePromptInline(v.message)}`,
    ),
  ];
  if (warns.length > cap) {
    lines.push(`- ... (+${warns.length - cap} more signal(s))`);
  }
  lines.push("");
  return lines;
}

export function buildDiffReviewPrompt(params: {
  readonly run: RunRecord;
  readonly findings: readonly FindingRecord[];
  readonly settledDecisions?: readonly SettledDecisionRecord[];
  readonly auditSignals?: readonly AntiGoodhartViolation[];
  readonly diffStat: string;
  readonly unifiedDiff: string;
  readonly diffTruncated: boolean;
  readonly diffRenderMode?: "inline" | "indexed";
  readonly changedFiles?: readonly string[];
  readonly deletedFiles?: readonly string[];
  readonly untrackedFiles?: readonly string[];
  readonly waves?: readonly WaveRecord[];
  readonly baseSha?: string | null;
  readonly lens?: ReviewLens;
  readonly slotIndex?: number;
  readonly panelSize?: number;
  readonly mountedSkills?: readonly MountedSkillDirective[];
  readonly builtInPlaybookEnabled?: boolean;
}): string {
  const {
    run,
    findings,
    settledDecisions = [],
    auditSignals,
    diffStat,
    unifiedDiff,
    diffTruncated,
    diffRenderMode = "inline",
    changedFiles = [],
    deletedFiles = [],
    untrackedFiles = [],
    waves = [],
    baseSha = run.baseSha,
    lens = "general",
    slotIndex = 0,
    panelSize = 1,
    mountedSkills = [],
    builtInPlaybookEnabled = true,
  } = params;
  const resolvedAuditSignals = auditSignals ?? collectDiffGuardAuditSignals(waves);
  const openFindings = findings.filter((f) => f.status === "open");
  const waivedFindings = findings.filter((f) => f.status === "waived");
  const panelHeader =
    panelSize > 1 ? ` | Panel Reviewer #${slotIndex + 1}/${panelSize} (Lens: ${lens})` : "";

  const lines: string[] = [
    `[Spec Harness — Stage: Independent Blind Diff Review (Round #${run.reviewRound + 1}${panelHeader}, STRICT READ-ONLY)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    ...(run.reviewRound >= 1 ? buildRound2AntiMovingGoalpostsBlock() : []),
    ...buildAutomatedAuditSignalsBlock(resolvedAuditSignals),
    `### Audit Scope`,
    ...describeReviewLens(lens, run.track),
    ...buildSpecLocationBlock(run),
    ...buildSettledDecisionsBlock(settledDecisions, { blindReview: true }),
    ...buildMountedSkillsBlock(mountedSkills),
    ...buildOpenFindingsBlock(openFindings, "Previously Open Findings"),
    ...buildWaivedFindingsBlock(waivedFindings),
    ...buildDeclaredOutOfScopeBlock(waves),
    ...buildParentReviewFocusBlock(run.parentReviewFocus),
    "",
    "### Diff Summary (`git diff --stat`)",
    "```text",
    diffStat.trim() || "(no diff stat)",
    "```",
  ];

  if (diffRenderMode === "indexed") {
    lines.push(
      "",
      `### Wave-Grouped Changed Files Index (Indexed Mode — ${changedFiles.length} file(s), read on demand)`,
      ...buildWaveGroupedFileIndex({
        changedFiles,
        deletedFiles,
        untrackedFiles,
        waves,
        baseSha,
      }),
    );
  } else {
    lines.push(
      "",
      `### Unified Diff${diffTruncated ? " (truncated — read workspace files directly)" : ""}`,
      "```diff",
      unifiedDiff.trim() || "(empty diff)",
      "```",
    );
  }

  lines.push(
    "",
    "### Submission Protocol",
    builtInPlaybookEnabled
      ? "Keep the tree unmodified. Call `spec_harness_submit_review` (`verdict: 'pass'` ONLY with zero open P0/P1 defects; re-raise unresolved findings with `findingId` & `chainKey`, close fixed ones in `closures` with `proof`)."
      : `Keep workspace strictly read-only. Call \`spec_harness_submit_review\` with \`${REVIEW_SCHEMA_FALLBACK}\` (\`verdict: 'pass'\` ONLY if zero open P0/P1 defects remain; silence never closes an open finding).`,
  );

  return lines.join("\n");
}

export function buildIncrementalReverifyPrompt(params: {
  readonly run: RunRecord;
  readonly targetRound: number;
  readonly reuseCount: number;
  readonly findings: readonly FindingRecord[];
  readonly auditSignals?: readonly AntiGoodhartViolation[];
  readonly deltaStat: string;
  readonly deltaUnifiedDiff: string;
  readonly deltaTruncated: boolean;
  readonly diffRenderMode: "inline" | "indexed";
  readonly deltaChangedFiles: readonly string[];
  readonly deltaDeletedFiles: readonly string[];
  readonly deltaUntrackedFiles: readonly string[];
  readonly deltaBaseSha: string | null;
  readonly waves: readonly WaveRecord[];
  readonly lens?: ReviewLens;
  readonly slotIndex?: number;
  readonly panelSize?: number;
  readonly builtInPlaybookEnabled?: boolean;
}): string {
  const {
    run,
    targetRound,
    reuseCount,
    findings,
    auditSignals,
    deltaStat,
    deltaUnifiedDiff,
    deltaTruncated,
    diffRenderMode,
    deltaChangedFiles,
    deltaDeletedFiles,
    deltaUntrackedFiles,
    deltaBaseSha,
    waves,
    lens = "general",
    slotIndex = 0,
    panelSize = 1,
    builtInPlaybookEnabled = true,
  } = params;
  const resolvedAuditSignals = auditSignals ?? collectDiffGuardAuditSignals(waves);
  const openFindings = findings.filter((f) => f.status === "open");
  const waivedFindings = findings.filter((f) => f.status === "waived");
  const panelHeader =
    panelSize > 1 ? ` | Panel Reviewer #${slotIndex + 1}/${panelSize} (Lens: ${lens})` : "";

  const lines: string[] = [
    `[Spec Harness — Incremental Re-Verification (Round #${targetRound} | Reused Thread #${reuseCount}${panelHeader}, STRICT READ-ONLY)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    ...buildRound2AntiMovingGoalpostsBlock(),
    ...buildAutomatedAuditSignalsBlock(resolvedAuditSignals),
    `Re-verify ONLY changes since Round #${targetRound - 1}, touched seam regressions, and every open finding below (strict read-only).`,
    ...buildOpenFindingsBlock(
      openFindings,
      `Open Findings Requiring Explicit Verification (${openFindings.length})`,
    ),
    ...buildWaivedFindingsBlock(waivedFindings),
    ...buildDeclaredOutOfScopeBlock(waves),
    ...buildParentReviewFocusBlock(run.parentReviewFocus),
    "",
    `### Incremental Delta Since Round #${targetRound - 1} (\`git diff --stat\`)`,
    "```text",
    deltaStat.trim() || "(no tracked diff stat)",
    "```",
  ];

  if (diffRenderMode === "indexed") {
    lines.push(
      "",
      `### Incremental Delta File Index (${deltaChangedFiles.length} file(s), read on demand)`,
      ...buildWaveGroupedFileIndex({
        changedFiles: deltaChangedFiles,
        deletedFiles: deltaDeletedFiles,
        untrackedFiles: deltaUntrackedFiles,
        waves,
        baseSha: deltaBaseSha,
      }),
    );
  } else {
    if (deltaDeletedFiles.length > 0 || deltaUntrackedFiles.length > 0) {
      const summaryParts: string[] = [];
      if (deltaDeletedFiles.length > 0) {
        summaryParts.push(
          `Deleted: ${deltaDeletedFiles.map((f) => `\`${f}\``).join(", ")}`,
        );
      }
      if (deltaUntrackedFiles.length > 0) {
        summaryParts.push(
          `New/Modified Untracked: ${deltaUntrackedFiles.map((f) => `\`${f}\``).join(", ")}`,
        );
      }
      lines.push("", `### Delta File Notes`, ...summaryParts.map((s) => `- ${s}`));
    }
    const trimmedDiff = deltaUnifiedDiff.trim();
    const emptyDiffFallback =
      deltaChangedFiles.length > 0
        ? `(diff hunks unavailable; changed files: ${deltaChangedFiles.join(", ")})`
        : "(no file delta since previous review round)";
    lines.push(
      "",
      `### Incremental Unified Diff Since Round #${targetRound - 1}${deltaTruncated ? " (truncated — inspect workspace files directly)" : ""}`,
      "```diff",
      trimmedDiff || emptyDiffFallback,
      "```",
    );
  }

  lines.push(
    "",
    "### Submission Protocol",
    builtInPlaybookEnabled
      ? "Call `spec_harness_submit_review` (`verdict: 'pass'` ONLY if every P0/P1 finding is closed with concrete `proof` and zero new regressions)."
      : `Call \`spec_harness_submit_review\` with \`${REVIEW_SCHEMA_FALLBACK}\`.`,
  );

  return lines.join("\n");
}

export function buildWarmWorkerFixPrompt(params: {
  readonly run: RunRecord;
  readonly wave: WaveRecord;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly fastGateFailure: GateRunSummary | null;
  readonly diffGuardFailure: AntiGoodhartReport | null;
  readonly scopeJudgeFailure?: {
    readonly summary: string;
    readonly findings: readonly IncomingFinding[];
  } | null;
  readonly worktreePath?: string | null;
  readonly scopeEnforcementMode?: ScopeEnforcementMode;
}): string {
  const {
    run,
    wave,
    attemptNumber,
    maxAttempts,
    fastGateFailure,
    diffGuardFailure,
    scopeJudgeFailure = null,
    worktreePath,
    scopeEnforcementMode = "flexible",
  } = params;
  const isFlexibleScope = scopeEnforcementMode === "flexible";
  const waveKey = wave.waveKey || `w${wave.seq}`;
  const lines: string[] = [
    `[Spec Harness — Warm-Thread In-Place Fix (Wave ${waveKey} | Attempt ${attemptNumber}/${maxAttempts})]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `Host verification failed right after wave submission. Fix root cause(s) in-place, re-verify locally, and call \`spec_harness_submit_wave\`.`,
    isFlexibleScope
      ? "Fix the root cause without weakening tests/gates or editing Tier-1 protected paths; declare non-protected cross-layer edits in `outOfScopeJustifications` (hard-blocked only under `strict_block`)."
      : "Fix the root cause without weakening tests/gates or editing Tier-1 protected paths; stay within strict Allowed File Scope and call `spec_harness_propose_amendment` with `scopeAdditions[]` if a missing file is required.",
  ];

  if (worktreePath) {
    lines.push(
      "",
      `Worktree Directory (merge rolled back; fix inside this worktree): \`${sanitizePromptInline(worktreePath)}\``,
    );
  }

  if (fastGateFailure && (!fastGateFailure.passed || fastGateFailure.treeTampered)) {
    lines.push("", `### Failed Host Fast Gate`);
    if (fastGateFailure.treeTampered) {
      lines.push("- Workspace tree changed unexpectedly during read-only check execution.");
    }
    for (const r of fastGateFailure.results.filter((item) => !item.passed)) {
      lines.push(
        `- ${r.name} (\`${r.command}\`) exit=${r.exitCode}${r.timedOut ? " [TIMED OUT]" : ""}:`,
        "```text",
        r.outputTail.slice(-1500) || "(no output)",
        "```",
      );
    }
  }

  if (diffGuardFailure && !diffGuardFailure.passed) {
    lines.push(
      "",
      "### Anti-Goodhart Diff Guard Violations",
      ...diffGuardFailure.violations
        .filter((v) => v.severity === "error")
        .map(
          (v) =>
            `- [${v.ruleId}] ${v.file}${v.line ? `:${v.line}` : ""} — ${v.message}${v.excerpt ? ` (${v.excerpt})` : ""}`,
        ),
    );
  }

  if (scopeJudgeFailure) {
    lines.push(
      "",
      "### Per-Slice Out-of-Scope Architectural Judge Feedback (Rejected Before Merge)",
      `Summary: ${scopeJudgeFailure.summary}`,
      ...scopeJudgeFailure.findings.map(
        (f) =>
          `- [${f.severity}/${f.dimension}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}: ${f.detail}${f.fix ? ` | Suggested fix: ${f.fix}` : ""}`,
      ),
    );
  }

  if (wave.allowedScope.length > 0) {
    lines.push(
      "",
      isFlexibleScope
        ? `Nominal Allowed Wave Scope (3-Tier Flexible Scope): ${wave.allowedScope.join(", ")}`
        : `Allowed Wave Scope (Strict — no out-of-scope edits permitted): ${wave.allowedScope.join(", ")}`,
    );
  }

  lines.push(
    "",
    "### Submission",
    isFlexibleScope
      ? "Run local verification checks and call `spec_harness_submit_wave` with a brief fix summary (declare non-protected cross-layer edits in `outOfScopeJustifications` for blind review)."
      : "Run local verification checks and call `spec_harness_submit_wave` strictly within Allowed Wave Scope.",
  );

  return lines.join("\n");
}

export function buildRemediationPrompt(params: {
  readonly run: RunRecord;
  readonly wave: WaveRecord | null;
  readonly findings: readonly FindingRecord[];
  readonly settledDecisions?: readonly SettledDecisionRecord[];
  readonly lastGateFailure: GateRunSummary | null;
  readonly lastDiffGuard: AntiGoodhartReport | null;
  readonly mountedSkills?: readonly MountedSkillDirective[];
  readonly arbitrationEnabled?: boolean;
  readonly scopeEnforcementMode?: ScopeEnforcementMode;
}): string {
  const {
    run,
    wave,
    findings,
    settledDecisions = [],
    lastGateFailure,
    lastDiffGuard,
    mountedSkills = [],
    arbitrationEnabled = true,
    scopeEnforcementMode = "flexible",
  } = params;
  const blocking = listBlockingFindings(findings);
  const lines: string[] = [
    `[Spec Harness — Stage: Targeted Remediation]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track} | Review Round: ${run.reviewRound} | Premise Strikes: ${run.premiseStrikes}`,
    ``,
    ...(run.premiseStrikes > 0
      ? [
          `WARNING (${run.premiseStrikes} prior Host gate/guard strike(s)): Stop patching the failed premise — verify prior assumptions and all callers/state writers before changing code.`,
          ``,
        ]
      : run.reviewRound >= 2
        ? [
            `WARNING (Review Round #${run.reviewRound} repeat remediation): Verify prior assumptions and all callers/state writers; avoid patching on an unproven premise.`,
            ``,
          ]
        : []),
    `Fix the structural root causes of every blocking issue below.`,
    ...buildSpecLocationBlock(run),
    ...buildSettledDecisionsBlock(settledDecisions),
    ...buildParentReviewFocusBlock(run.parentReviewFocus),
    ...buildMountedSkillsBlock(mountedSkills),
  ];

  if (blocking.length > 0) {
    lines.push(
      "",
      `### Open Blocking Findings (${blocking.length})`,
      ...blocking.map(
        (f) =>
          `- [${f.id}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}\n  Detail: ${f.detail}${f.fix ? `\n  Fix: ${f.fix}` : ""}${f.disputeStatus === "upheld" ? `\n  Arbitration Ruling (UPHELD — fix required): ${f.arbitrationNote || "Fix required."}` : ""}`,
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
    lines.push(
      "",
      scopeEnforcementMode === "flexible"
        ? `Nominal Allowed Wave Scope (3-Tier Flexible Scope — declare non-protected cross-layer edits in \`outOfScopeJustifications\`; hard-blocked only under strict_block/strict): ${wave.allowedScope.join(", ")}`
        : `Allowed Wave Scope (Strict): ${wave.allowedScope.join(", ")}`,
    );
  }

  lines.push(
    "",
    "### Submission Protocol",
    "After verifying locally, call `spec_harness_submit_wave` mapping every finding/gate failure to root cause, files changed, and fresh command output.",
    ...(arbitrationEnabled
      ? [
          "Dispute Escape Valve: ONLY if real code/tests or Settled Decisions prove an undisputed P0/P1 finding is a false positive, call `spec_harness_dispute_finding` (max 1 dispute per finding).",
        ]
      : []),
  );

  return lines.join("\n");
}

export function buildSimplifyPrompt(params: {
  readonly run: RunRecord;
  readonly diffStat: string;
  readonly settledDecisions?: readonly SettledDecisionRecord[];
  readonly mountedSkills?: readonly MountedSkillDirective[];
}): string {
  const { run, diffStat, settledDecisions = [], mountedSkills = [] } = params;
  return [
    `[Spec Harness — Stage: Simplify & Hygiene Pass]`,
    `Run: ${run.id} | Change: ${run.changeId}`,
    ``,
    `Run a behavior-preserving simplification pass strictly on the changed code files (preserve safety checks & proof tests; zero edits -> "no changes needed").`,
    ...buildSpecLocationBlock(run),
    ...buildSettledDecisionsBlock(settledDecisions),
    ...buildParentReviewFocusBlock(run.parentReviewFocus),
    ...buildMountedSkillsBlock(mountedSkills),
    ``,
    `Changed files:`,
    "```text",
    diffStat.trim() || "(no diff stat)",
    "```",
    ``,
    `Call \`spec_harness_submit_wave\` with a brief per-lens summary (or "no changes needed").`,
  ].join("\n");
}

export function buildManagedThreadInstructions(params: {
  readonly run: RunRecord;
  readonly wave: WaveRecord | null;
  readonly openBlockingCount: number;
  readonly pendingAmendmentsCount: number;
  readonly pendingClarificationsCount?: number;
  readonly mountedSkillNames?: readonly string[];
  readonly builtInPlaybook?: BuiltInStagePlaybook | null;
  readonly scopeEnforcementMode?: ScopeEnforcementMode;
  readonly role?: "scope_judge";
}): string {
  const {
    run,
    wave,
    openBlockingCount,
    pendingAmendmentsCount,
    pendingClarificationsCount = 0,
    mountedSkillNames = [],
    builtInPlaybook = null,
    scopeEnforcementMode = "flexible",
    role,
  } = params;
  const specChangeDir = formatChangeDirectory(run);
  const isExternalSpec =
    run.specLocation === "external_managed" ||
    run.specLocation === "external_custom";
  const isWriteStage =
    role !== "scope_judge" &&
    (run.stage === "waves" || run.stage === "remediation" || run.stage === "simplify");
  const scopeEnforcementLine = isWriteStage
    ? `- Scope Enforcement Mode: ${scopeEnforcementMode}${scopeEnforcementMode === "strict" ? " (STRICT — edits outside allowedScope rejected; use scopeAdditions[] amendment)" : " (flexible — Tier-1 protectedGlobs and in_place sibling scope are hard-blocked; declare non-protected cross-layer edits in outOfScopeJustifications; Host hard-blocks out-of-scope only under strict_block)"}`
    : role !== "scope_judge" && run.stage === "plan"
      ? `- Scope Enforcement Mode: ${scopeEnforcementMode}${scopeEnforcementMode === "strict" ? " (STRICT — list all impl, test, and caller files in each wave's allowedScope)" : " (flexible — clean scoping recommended)"}`
      : null;
  return [
    role === "scope_judge"
      ? `[Spec Harness Managed Thread Context — Per-Slice Scope Judge (STRICT READ-ONLY)]`
      : `[Spec Harness Managed Thread Context]`,
    `- Run ID: ${run.id} | Change: ${run.changeId} | Track: ${run.track} | Stage: ${run.stage}${role ? ` (${role})` : ""} | Status: ${run.status}`,
    scopeEnforcementLine,
    specChangeDir
      ? `- OpenSpec Path (${isExternalSpec ? "EXTERNAL, never create openspec/ in target repo" : "in-repo"}): ${sanitizePromptInline(specChangeDir)}`
      : null,
    wave
      ? `- Active Wave: #${wave.seq} (${wave.waveKey || `w${wave.seq}`}: ${wave.title})${wave.worktreePath ? ` [worktree: ${wave.worktreePath}]` : ""}`
      : null,
    `- Open Blocking (P0/P1): ${openBlockingCount} | Pending Amendments: ${pendingAmendmentsCount} | Pending Clarifications: ${pendingClarificationsCount}`,
    mountedSkillNames.length > 0
      ? `- Mounted Skills: ${mountedSkillNames.map(sanitizePromptInline).join(", ")}`
      : null,
    role === "scope_judge"
      ? `- Hard Rules: STRICT READ-ONLY (zero file mutations). Audit declared out-of-scope edits and submit via \`spec_harness_submit_review\`.`
      : [
          "- Host Hard Redlines:",
          "  1) Never `git push` or rewrite history; commits are local-only by Host.",
          "  2) Never edit Tier-1 `protectedGlobs` or active sibling scope in `in_place` checkouts.",
          "  3) Read-only stages must not modify any file (Host verifies tree fingerprint); never weaken tests/gates or report 0-gate green.",
          "  4) Budget/round caps and P0 waivers are Fail-Closed; submit only via `spec_harness_*` tools.",
        ].join("\n"),
    builtInPlaybook ? `\n${builtInPlaybook.content}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}