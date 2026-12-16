import { matchesAnyGlob } from "../host/anti-goodhart.ts";
import type {
  AntiGoodhartReport,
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
    "#### On-Demand Read-Only Inspection Guide",
    `- For tracked changes, inspect exact hunks read-only with: \`git diff --no-ext-diff ${sanitizePromptInline(inspectRef)} -- <file>\``,
    `- For \`[NEW UNTRACKED]\` files, read the file directly (read-only) — \`git diff\` does NOT show untracked files.`,
    `- Prioritize \`[HIGH-RISK]\` files, boundary/contract seams, and files matching your assigned review lens first.`,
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
      `- Change Directory: \`${safeDir}\``,
      "- Read `proposal.md`, `design.md`, `tasks.md`, and `specs/` directly from the external path above.",
      "- NEVER create or commit an `openspec/` directory inside the target business repository; keep the target repository git diff strictly limited to business code and tests.",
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
    "Follow the domain methodology of each mounted skill below, while strictly obeying Spec Harness non-negotiable invariants (never `git push`, never mutate files during read-only stages, always submit via `spec_harness_*` tools):",
    ...mountedSkills.map((s) => {
      const safeName = sanitizePromptInline(s.name);
      const safePath = s.filePath ? sanitizePromptInline(s.filePath) : null;
      const safeDesc = s.description ? sanitizePromptInline(s.description) : null;
      return safePath
        ? `- \`${safeName}\`: read \`${safePath}\` first${safeDesc ? ` — ${safeDesc}` : ""}`
        : `- \`${safeName}\`: follow the locally available skill \`${safeName}\``;
    }),
  ];
}

function buildSettledDecisionsBlock(
  decisions: readonly SettledDecisionRecord[] | undefined,
  options?: { readonly blindReview?: boolean },
): string[] {
  if (!decisions || decisions.length === 0) return [];
  if (options?.blindReview) {
    // CE session-settled blind-review isolation: share objective confirmed behavior specs
    // without revealing user-directed/user-approved provenance so reviewers stay independent.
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
    "Treat each checkpoint below as an area to audit independently against actual repository files and diffs — NEVER as a foregone conclusion. Raise a concrete P0/P1 finding ONLY if you verify a genuine violation directly in code or tests (e.g., dirty workaround, bypassed repository layer, mutated read-only gate script, or type-escape shortcut); do NOT fabricate findings to confirm a suspicion:",
    ...cleaned.map((item, idx) => `${idx + 1}. ${item}`),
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
    `You are performing a READ-ONLY specification audit before planning or coding begins.`,
    `DO NOT modify any files in the repository.`,
    ``,
    `Inspect the OpenSpec change "${run.changeId}" (proposal.md, design.md, specs/, tasks.md) and check:`,
    `1. Are acceptance criteria concrete, testable, and unambiguous?`,
    `2. Are failure modes, boundary conditions, and out-of-scope guards specified?`,
    `3. Are tasks decomposable into clean single-writer slices without hidden shared-state conflicts?`,
    ...buildSpecLocationBlock(run),
    ``,
    `### Material Ambiguity Clarification Protocol`,
    `- Finding codebase FACTS is your job — inspect the repository first; NEVER ask the user about facts you can verify from code or OpenSpec.`,
    `- ONLY if you uncover a genuine material ambiguity that changes external behavior, compatibility, or product scope and cannot be resolved from the repo, call \`spec_harness_ask_clarification\` with 2-3 concrete options (marking one recommended) and stop waiting for the operator's answer.`,
    `- If the spec is clear (or has only concrete spec defects to log), do NOT ask clarifications — call \`spec_harness_submit_review\` directly.`,
    ...buildSettledDecisionsBlock(settledDecisions),
    ...buildMountedSkillsBlock(mountedSkills),
  ];

  if (openFindings.length > 0) {
    lines.push(
      ``,
      `### Previously Open Spec Findings (Silence NEVER Closes Them)`,
      `To close any finding below, include its \`findingId\` and concrete verification \`proof\` in \`closures\`. If a finding is STILL unresolved, re-raise it in \`findings\` referencing its \`findingId\` (and \`chainKey\`) so consensus tracking preserves its chain:`,
      ...openFindings.map(
        (f) =>
          `- [${f.id} | chainKey=${f.chainKey}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}: ${f.detail}`,
      ),
    );
  }

  lines.push(
    "",
    builtInPlaybookEnabled
      ? "Submit your audit via `spec_harness_submit_review` (pass only if zero blocking P0/P1 spec gaps remain; cite `findingId` + `proof` in `closures` to close resolved findings)."
      : "Submit your audit via `spec_harness_submit_review` with `{ verdict: 'pass'|'fail', summary, findings: [{ severity: 'P0'|'P1'|'P2', dimension: 'spec'|'code'|'convergence'|'security'|'goodhart', file?, line?, title, detail, fix?, findingId?, chainKey? }], closures: [{ findingId, proof }] }` (pass ONLY if zero blocking P0/P1 spec gaps remain; silence never closes an open finding).",
  );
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
    `Before planning and implementation begin, perform a concise READ-ONLY codebase preflight:`,
    `1. Read the OpenSpec change "${run.changeId}" (proposal, design, specs, tasks).`,
    `2. Identify 2–4 exemplar files/patterns already in this repository that implementation MUST follow.`,
    `3. Trace upstream callers, shared contracts/schemas, and downstream consumers affected by this change.`,
    `4. List key edge cases and negative test scenarios that workers MUST verify.`,
    ``,
    `Only call \`spec_harness_ask_clarification\` if an unresolvable material ambiguity blocks safe planning (never for codebase facts).`,
    ...buildSpecLocationBlock(run),
    ...buildSettledDecisionsBlock(settledDecisions),
    ...buildParentReviewFocusBlock(run.parentReviewFocus),
    ...buildMountedSkillsBlock(mountedSkills),
    waveList ? `\nInitial Wave Outline:\n${waveList}` : "",
    ``,
    `DO NOT modify any repository files. Record your findings by calling \`spec_harness_record_preflight\`.`,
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
    `Decompose OpenSpec change "${run.changeId}" into a concrete, verifiable Wave DAG execution plan.`,
    ...(scopeEnforcementMode === "strict"
      ? [
          `STRICT SCOPE ENFORCEMENT ACTIVE: Host Diff Guard hard-blocks ANY edit outside each wave's \`allowedScope\` (no \`outOfScopeJustifications\` escape hatch). List EVERY implementation file, test file, and affected compile-time caller explicitly inside the owning wave's \`allowedScope\`.`,
        ]
      : []),
    `CRITICAL READ-ONLY INVARIANT: Do NOT modify repository code or run mutations during planning.`,
    ...buildSpecLocationBlock(run),
  ];

  if (enabledFastGates.length > 0) {
    lines.push(
      "",
      "### Host Fast Gates (Automatically Executed After Each Wave / Frontier)",
      "Host automatically runs the following checks after every serial wave or parallel frontier barrier — keep EVERY wave compatible with these repo-wide checks (e.g., if `typecheck` or dead-export checks like `knip` are listed, include affected compile-time callers or dead-export cleanup inside the SAME wave's `allowedScope`), and do NOT tell intermediate workers to duplicate heavy full-repo commands in `verifyCommands`:",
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
      "No separate preflight stage ran before this step. Inspect the codebase directly in THIS single pass:",
      "1. Read 2–4 real exemplar implementation & test files so downstream waves follow exact repo conventions.",
      "2. Trace upstream callers, shared barrels/schemas, and all existing writers of touched lifecycle state to quarantine merge hotspots.",
      "3. Check package scripts / test runners to ensure every wave's `verifyCommands` are fast, slice-scoped, and safe for its execution mode (`in_place` shared checkout or `worktree` isolation), without duplicating heavy repo-wide Host Fast Gates.",
      "4. Include concise `preflight: { exemplars, callers, risks, negativeCases }` alongside `{ summary, waves }` when calling `spec_harness_submit_plan` so downstream workers inherit shared grounding automatically.",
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
          "Follow the Wave DAG Planning Playbook in your system instructions (target 3–6 cohesive waves, coalesce consecutive serial edits to the same hotspot files, choose `isolationHint: 'in_place'` vs `'worktree'` intentionally for `parallel_slices`, assign per-wave `workerTier: 'standard' | 'strong'` strictly by task shape, verify real enum/symbol literals in source code, keep intermediate waves compatible with repo-wide Fast Gates, and inspect codebase facts directly before ever calling `spec_harness_ask_clarification`). Your submitted draft will be critically pre-audited by the parent lead thread against the user's settled discussion requirements before human approval — ensure 100% traceability to OpenSpec & Settled Decisions.",
        ]
      : [
          "### Wave DAG Design Rules",
          "1. **1 Wave Object = 1 Fresh Worker Thread (Target 3–6 Cohesive Waves)**: Emit separate sibling `parallel_slices` waves with identical `dependsOn` and strictly disjoint, non-empty `allowedScope` (including BOTH source and test files; cap <=4 concurrent slices). Coalesce consecutive serial edits to the same hotspot files into 1–2 waves instead of paying N× cold-start/gate overhead.",
          "2. **Parallel Isolation Choice (`isolationHint`)**: Under `auto`, Host defaults to isolated Git worktrees (strict per-slice OS directory isolation + auto WIP foundation commit & archive squash; mandatory on `strict` track). On `standard`/`lite`, set `isolationHint: 'in_place'` when slices edit strictly disjoint files and verify via fast slice-scoped tests (zero worktree overhead, frontier-level scope isolation + post-submit sibling hash freeze, 1× Host Fast Gate at barrier); set `isolationHint: 'worktree'` (or omit) whenever strict per-slice filesystem isolation or independent repo-wide builds are required.",
          "3. **Shared Foundations & Exclusive Singletons**: Quarantine shared schemas/types, barrels, and convergence wiring in `serial` waves; use `exclusive_singleton` for DB migrations, lockfile updates, shared build artifacts, or browser/E2E suites.",
          "4. **Shape-Based `workerTier` & Bounded `ephemeralProfile`**: Route `workerTier: 'strong'` ONLY by task shape (cross-module contracts, async/lock invariants, subtle refactors), keeping exemplar-following slices on `'standard'`. When `entryMode === 'auto'` (or refining run rigor), attach a grounded `ephemeralProfile` (`difficultyTier`, `difficultySignals[]`, `rationale`, `profileOverrides?`); Host enforces the non-negotiable Safety Floor and E3 monotonic upgrade ratchets.",
          "5. **Symbol Grounding & Gate Compatibility**: Verify every existing prop/enum literal/testID in real source files; include compile-time callers or dead-export cleanups in the same wave whenever Host Fast Gates enforce repo-wide `typecheck` or zero dead exports.",
          "6. **Facts vs Decisions**: Inspect codebase facts directly; call `spec_harness_ask_clarification` ONLY for unresolvable product/API/compatibility decisions (2–3 concrete options, 1 recommended).",
        ]),
    ...(run.entryMode === "auto"
      ? [
          "",
          "### Dynamic Entrypoint Requirement (`entryMode: auto`)",
          "Because this run started via the unified dynamic entrypoint, include `ephemeralProfile: { difficultyTier, difficultySignals, rationale, recommendedDirectEdit?, profileOverrides? }` in `spec_harness_submit_plan` grounded in real repo facts (files touched, cross-module coupling, state/migration risk). Host clamps all knobs against the immutable Safety Floor and upgrades rigor monotonically via E3 ratchets if runtime evidence exceeds estimates.",
        ]
      : []),
    "When your DAG plan is ready, call `spec_harness_submit_plan` with `{ summary, waves, preflight?, ephemeralProfile? }`.",
  );

  return lines.join("\n");
}

function buildDeclaredOutOfScopeBlock(waves: readonly WaveRecord[]): string[] {
  const entries: Array<{
    readonly waveKey: string;
    readonly item: OutOfScopeJustification;
  }> = [];
  for (const w of waves) {
    const list = w.outOfScopeJustifications ?? [];
    for (const item of list) {
      entries.push({ waveKey: w.waveKey || `w${w.seq}`, item });
    }
  }
  if (entries.length === 0) return [];
  return [
    "",
    `### Declared Out-of-Scope Architectural Edits (${entries.length} — Audit Carefully)`,
    "Under 3-Tier Flexible Scope, workers declared the following cross-boundary edits rather than hacking around nominal scope. Verify each edit is architecturally clean, minimal, backward-compatible, and introduces zero gate weakening or unintended regressions:",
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
  const lines: string[] = [
    `[Spec Harness — Per-Slice Out-of-Scope Architectural Judge (Wave ${waveKey}, STRICT READ-ONLY)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `CRITICAL READ-ONLY INVARIANT: Do NOT modify, create, or delete any file in this worktree. Host verifies the Git tree fingerprint before and after your turn.`,
    ``,
    `### Your Narrow Mandate (Enable Good Architecture — Block Only Real Abuse/Regressions)`,
    `Wave \`${waveKey}\` ("${sanitizePromptInline(wave.title)}") intentionally edited ${justifiedEdits.length} non-protected file(s) outside its nominal \`allowedScope\` under 3-Tier Flexible Scope.`,
    `- **Do NOT reject merely because a file is outside nominal \`allowedScope\`** — clean cross-layer additions (DB repository helpers, shared core error/protocol types, contract extensions, affected consumer tests) are GOOD and strongly preferred over dirty in-scope workarounds!`,
    `- **Vote \`verdict: "pass"\`** when the out-of-scope edits are minimal, architecturally sound, faithful to the repo's design, and safe to merge.`,
    `- **Vote \`verdict: "fail"\`** with concrete P0/P1 findings ONLY if an out-of-scope edit weakens checks/gates (e.g. injecting build side effects into a read-only verifier), breaks callers/invariants, introduces unrelated scope creep, or hides a defective shortcut.`,
    ...buildSpecLocationBlock(run),
    ``,
    `### Nominal Wave Scope`,
    ...(wave.allowedScope.length > 0
      ? wave.allowedScope.map((s) => `- \`${sanitizePromptInline(s)}\``)
      : ["- (unscoped)"]),
    ``,
    `### Worker's Declared Out-of-Scope Justifications`,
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
    `### Out-of-Scope Unified Diff${diffTruncated ? " (truncated — inspect the listed files directly read-only)" : ""}`,
    "```diff",
    unifiedDiff.trim() || "(empty diff)",
    "```",
    ``,
    `### Submission Protocol`,
    `Call \`spec_harness_submit_review\` with \`{ verdict: "pass" | "fail", summary, findings, closures: [] }\`. Be fast, decisive, and evidence-backed.`,
  ];
  return lines.join("\n");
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
      ? "Execution Posture (Strong-Shape Slice): Deeply inspect cross-module seams, concurrency/lock ordering, and all affected callers BEFORE editing; design minimal structural invariants rather than surface patches."
      : "Execution Posture (Standard Slice): Follow the prescriptive slice brief, locked Settled Decisions, and cited repository exemplars faithfully; avoid inventing unrequested abstractions or architectural redesigns.",
  ];

  if (wave.dependsOn.length > 0) {
    sections.push(`Depends On: ${wave.dependsOn.join(", ")} (already completed)`);
  }

  if (wave.worktreePath) {
    sections.push(
      "",
      "### Isolated Slice Worktree (Parallel Execution)",
      `- Worktree Checkout: \`${wave.worktreePath}\``,
      ...(wave.branchName ? [`- Slice Branch: \`${wave.branchName}\``] : []),
      isFlexibleScope
        ? "- Work inside this isolated worktree. Treat your nominal Allowed File Scope below as your primary surface, and prioritize clean architecture over file-boundary hacks: if a proper fix requires editing a non-protected shared file outside nominal scope (e.g. core types, DB repository seam, or consumer test), make the clean minimal edit and declare EVERY out-of-scope file in `outOfScopeJustifications` on `spec_harness_submit_wave`."
        : "- Edit ONLY files inside this isolated worktree within your declared Allowed File Scope.",
      "- Do NOT touch the main integration checkout and NEVER run `git push`.",
      "- When you call `spec_harness_submit_wave`, Host will commit your slice, reverse-merge the latest integration tip, run Diff Guard (plus a targeted read-only Scope Judge if you declared out-of-scope edits), merge into integration, and independently run your slice `verifyCommands` + Host Fast Gates. If a merge conflict occurs, Host will return the conflict file list to this thread so you can resolve it inside your worktree.",
    );
  } else if (inPlaceParallel) {
    sections.push(
      "",
      "### Shared-Directory Parallel Slice (In-Place — Zero Worktree)",
      `- Active Concurrent Siblings: ${siblingWaveKeys.length > 0 ? siblingWaveKeys.join(", ") : "other disjoint parallel_slices waves"}`,
      "- Multiple workers are editing strictly disjoint files inside this SAME repository checkout right now.",
      "- **STRICT FILE BOUNDARY**: Edit ONLY files inside your declared Allowed File Scope below. Never touch sibling files or shared build artifacts.",
      "- **NEVER RUN GIT WRITE COMMANDS**: Never run `git add`, `git commit`, `git checkout`, `git reset`, `git clean`, or `git stash` (Host owns Git and will run surgical per-slice recovery if needed).",
      "- **SCOPED TESTS ONLY**: Run ONLY your slice's targeted unit/behavior tests (`verifyCommands` / files in your scope). Do NOT run repo-wide `typecheck`, full-repo uncached `lint`, or shared build outputs mid-slice (siblings may have mid-edit files); Host will automatically run the repo-wide Fast Gate + full Diff Guard ONCE when all concurrent slices reach the Frontier Barrier.",
    );
  }

  if (wave.taskItems.length > 0) {
    sections.push("", "### Assigned Tasks", ...wave.taskItems.map((t) => `- ${t}`));
  }
  if (wave.allowedScope.length > 0) {
    sections.push(
      "",
      isFlexibleScope
        ? "### Nominal Allowed File Scope (3-Tier Flexible Scope — Undeclared Edits Blocked, Justified Cross-Layer Edits Audited)"
        : "### Allowed File Scope (Strict — Enforced by Host Diff Guard)",
      ...wave.allowedScope.map((s) => `- \`${s}\``),
    );
  }
  if (protectedGlobs.length > 0) {
    sections.push(
      "",
      "### Tier 1 Protected Paths (Hard Redline — Never Edit)",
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
      "### Host-Managed Fast Gates (Do NOT Duplicate Manually)",
      `Host will automatically run these checks ${inPlaceParallel ? "once at the Frontier Barrier after all parallel slices finish" : "immediately after you call `spec_harness_submit_wave`"} — focus your local verification on your slice's targeted unit/behavior tests and avoid redundantly running heavy full-repo uncached lint/test suites inside intermediate waves:`,
      ...enabledFastGates.map(
        (g) => `- ${sanitizePromptInline(g.name)}: \`${sanitizePromptInline(g.command)}\``,
      ),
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
    ...buildSpecLocationBlock(run),
    ...buildSettledDecisionsBlock(settledDecisions),
    ...buildParentReviewFocusBlock(run.parentReviewFocus),
    ...buildMountedSkillsBlock(mountedSkills),
    "",
    "### Non-Negotiable Harness Invariants",
    "1. Never add `.skip` / `.only` / `xit`, never delete existing tests, never weaken coverage/lint/type thresholds, and never inject build/mutation side effects into read-only check scripts (Anti-Goodhart Diff Guard runs on Host).",
    isFlexibleScope
      ? "2. **Architecture First (3-Tier Flexible Scope)**: Never bypass repository architecture (raw SQL outside DB repo, `as unknown as` / `as any` contract hacks) just to stay in-scope. If a clean fix needs a non-protected file outside nominal scope, edit it cleanly and declare every exact file + reason in `outOfScopeJustifications` on `spec_harness_submit_wave` (never wildcards; undeclared edits fail closed). Reserve `spec_harness_propose_amendment` for genuine OpenSpec requirement contradictions or operator product decisions. Never run `git push`."
      : "2. Never run `git push` or silently bypass OpenSpec requirements. Do NOT introduce unrequested behavior rules outside the spec; if the spec conflicts with reality or a legitimate file outside `allowedScope` must be edited, call `spec_harness_propose_amendment` WITH structured `scopeAdditions: [\"path/to/file\"]` and `targetWaveKey` so Host atomically expands your wave scope upon approval.",
    "3. Prefer real-seam tests over mock-only tests when verifying cross-module behavior.",
    "4. When your wave edits and local checks are complete, call `spec_harness_submit_wave` with a factual summary (plus `outOfScopeJustifications` if you edited non-protected files outside nominal scope). Host will independently run Diff Guard, slice verification commands, and Fast Gates.",
  );

  return sections.join("\n");
}

function describeReviewLens(lens: ReviewLens, track: RunRecord["track"]): string[] {
  if (lens === "spec-and-edge") {
    return [
      "- Primary Lens (Spec Completeness & Edge Cases):",
      "  1. Forward check: verify every OpenSpec requirement and task is genuinely implemented with real behavior (no silent skips or mock-only tests).",
      "  2. Reverse check: flag any UNREQUESTED externally visible behavior rule introduced outside the spec as `P2` (`dimension: 'spec'`).",
      "  3. Edge & negative cases: check boundary inputs, error paths, and assertion strength.",
    ];
  }
  if (lens === "security-and-regressions") {
    return [
      "- Primary Lens (Caller Safety, Security & Regressions):",
      "  1. Inspect full diff AND read surrounding callers/interfaces to catch regressions, subtle state bugs, race conditions, and broken contracts.",
      "  2. Audit trust boundaries, input validation, data-loss risks, and Anti-Goodhart shortcuts.",
      "  3. Check error handling, cleanup, and resource lifecycles.",
    ];
  }
  if (lens === "convergence") {
    return [
      "- Primary Lens (Cross-Wave Convergence & Architecture):",
      "  1. Verify all waves integrate cleanly with consistent abstractions, no dead code, and no mismatched contracts across seams.",
      "  2. Flag brittle coupling, duplicated source of truth, or missing persistence/migration invariants.",
    ];
  }

  const isStrict = track === "strict";
  const isLite = track === "lite";
  return [
    isLite
      ? "- Single-pass review: verify spec adherence, correctness, edge cases, and test quality."
      : "- Stage A (Bidirectional Spec Compliance): verify every OpenSpec requirement is implemented AND flag any unrequested behavior rule outside spec as `P2` (`dimension: 'spec'`).",
    !isLite
      ? "- Stage B (Code Quality & Caller Safety): inspect full diff AND read surrounding callers/interfaces to catch regressions, subtle bugs, error handling gaps, and weak assertions."
      : "",
    isStrict
      ? "- Stage C (Cross-Wave Convergence): verify all waves integrate cleanly with consistent abstractions, no dead code, and no mismatched contracts."
      : "",
  ].filter(Boolean);
}

export function buildDiffReviewPrompt(params: {
  readonly run: RunRecord;
  readonly findings: readonly FindingRecord[];
  readonly settledDecisions?: readonly SettledDecisionRecord[];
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
  const openFindings = findings.filter((f) => f.status === "open");
  const waivedFindings = findings.filter((f) => f.status === "waived");
  const panelHeader =
    panelSize > 1 ? ` | Panel Reviewer #${slotIndex + 1}/${panelSize} (Lens: ${lens})` : "";

  const lines: string[] = [
    `[Spec Harness — Stage: Independent Blind Diff Review (Round #${run.reviewRound + 1}${panelHeader}, STRICT READ-ONLY)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `CRITICAL READ-ONLY INVARIANT: Do NOT modify, create, or delete any file in the workspace. Host compares the Git tree fingerprint before and after your turn; any workspace mutation immediately fails this review.`,
    ``,
    `### Audit Scope`,
    ...describeReviewLens(lens, run.track),
    ...buildSpecLocationBlock(run),
    ...buildSettledDecisionsBlock(settledDecisions, { blindReview: true }),
    ...buildMountedSkillsBlock(mountedSkills),
  ];

  if (openFindings.length > 0) {
    lines.push(
      "",
      "### Previously Open Findings (Silence NEVER Closes Them)",
      "To close any finding below, include its `findingId` and concrete verification `proof` in `closures`. If a finding is STILL unresolved, re-raise it in `findings` carrying its `findingId` (and `chainKey`) so panel consensus tracks it accurately:",
      ...openFindings.map(
        (f) =>
          `- [${f.id} | chainKey=${f.chainKey}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}: ${f.detail}`,
      ),
    );
  }

  if (waivedFindings.length > 0) {
    lines.push(
      "",
      `### Arbitrated Waivers & Settled Rulings (${waivedFindings.length} — Do NOT Re-Raise)`,
      "These findings were explicitly reviewed and waived with binding operator/human rulings. Do NOT re-raise the same settled design trade-off or verified false positive under a different title unless a new independent defect is introduced:",
      ...waivedFindings.map(
        (f) =>
          `- [${f.id}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title} | Ruling: ${f.arbitrationNote || f.closureProof || "Waived by operator"}`,
      ),
    );
  }

  lines.push(...buildDeclaredOutOfScopeBlock(waves));
  lines.push(...buildParentReviewFocusBlock(run.parentReviewFocus));

  lines.push(
    "",
    "### Diff Summary (`git diff --stat`)",
    "```text",
    diffStat.trim() || "(no diff stat)",
    "```",
  );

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
      `### Unified Diff${diffTruncated ? " (truncated — read workspace files directly for omitted hunks)" : ""}`,
      "```diff",
      unifiedDiff.trim() || "(empty diff)",
      "```",
    );
  }

  lines.push(
    "",
    "### Submission Protocol",
    builtInPlaybookEnabled
      ? "Call `spec_harness_submit_review` (`verdict: 'pass'` ONLY if zero open P0/P1 defects remain; re-raise unresolved prior findings with their `findingId` & `chainKey`, and close fixed ones via `closures` with concrete `proof`)."
      : "Call `spec_harness_submit_review` with `{ verdict: 'pass'|'fail', summary, findings: [{ severity: 'P0'|'P1'|'P2', dimension: 'spec'|'code'|'convergence'|'security'|'goodhart', file?, line?, title, detail, fix?, findingId?, chainKey? }], closures: [{ findingId, proof }] }` (`verdict: 'pass'` ONLY if zero open P0/P1 defects remain; silence never closes an open finding).",
  );

  return lines.join("\n");
}

export function buildIncrementalReverifyPrompt(params: {
  readonly run: RunRecord;
  readonly targetRound: number;
  readonly reuseCount: number;
  readonly findings: readonly FindingRecord[];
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
  const openFindings = findings.filter((f) => f.status === "open");
  const waivedFindings = findings.filter((f) => f.status === "waived");
  const panelHeader =
    panelSize > 1 ? ` | Panel Reviewer #${slotIndex + 1}/${panelSize} (Lens: ${lens})` : "";

  const lines: string[] = [
    `[Spec Harness — Incremental Re-Verification (Round #${targetRound} | Reused Thread #${reuseCount}${panelHeader}, STRICT READ-ONLY)]`,
    `Run: ${run.id} | Change: ${run.changeId} | Track: ${run.track}`,
    ``,
    `Remediation completed and passed Host Fast Gates + Anti-Goodhart Diff Guard. Re-verify ONLY what changed since Round #${targetRound - 1} plus every still-open finding below, while checking for regressions around touched seams.`,
    `CRITICAL READ-ONLY INVARIANT: Do NOT modify, create, or delete any file in the workspace. Host verifies the Git tree fingerprint before and after your turn.`,
  ];

  if (openFindings.length > 0) {
    lines.push(
      "",
      `### Open Findings Requiring Explicit Verification (${openFindings.length})`,
      "Silence NEVER closes a finding. For each fixed finding, include `{ findingId, proof }` in `closures`. For any finding still unresolved or newly regressed, re-raise it in `findings` carrying its `findingId` (and `chainKey`):",
      ...openFindings.map(
        (f) =>
          `- [${f.id} | chainKey=${f.chainKey}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}: ${f.detail}`,
      ),
    );
  }

  if (waivedFindings.length > 0) {
    lines.push(
      "",
      `### Arbitrated Waivers & Settled Rulings (${waivedFindings.length} — Do NOT Re-Raise)`,
      "These findings have binding operator/human waivers. Do NOT re-raise the same settled trade-off or false positive under a rephrased title:",
      ...waivedFindings.map(
        (f) =>
          `- [${f.id}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title} | Ruling: ${f.arbitrationNote || f.closureProof || "Waived by operator"}`,
      ),
    );
  }

  lines.push(...buildDeclaredOutOfScopeBlock(waves));
  lines.push(...buildParentReviewFocusBlock(run.parentReviewFocus));

  lines.push(
    "",
    `### Incremental Delta Since Round #${targetRound - 1} (\`git diff --stat\`)`,
    "```text",
    deltaStat.trim() || "(no tracked diff stat)",
    "```",
  );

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
      ? "Call `spec_harness_submit_review` (`verdict: 'pass'` ONLY if every P0/P1 finding is explicitly closed with concrete `proof` and no new P0/P1 regressions were introduced)."
      : "Call `spec_harness_submit_review` with `{ verdict: 'pass'|'fail', summary, findings: [{ severity: 'P0'|'P1'|'P2', dimension: 'spec'|'code'|'convergence'|'security'|'goodhart', file?, line?, title, detail, fix?, findingId?, chainKey? }], closures: [{ findingId, proof }] }`.",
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
    `Host verification failed right after your wave submission. Fix the exact failure(s) below in-place while your context is warm, then re-verify locally and call \`spec_harness_submit_wave\` again.`,
    isFlexibleScope
      ? `Hard Rules: Do NOT add \`.skip\`/\`.only\`, weaken assertions/thresholds, mutate read-only check scripts into builders, bypass Tier 1 protected paths, or run \`git push\`. If you intentionally edited a non-protected file outside nominal Allowed Scope for clean architectural reasons, pass an explicit entry in \`outOfScopeJustifications\` on \`spec_harness_submit_wave\`. If the failure repeats after warm repair, Host will escalate.`
      : `Hard Rules: Do NOT add \`.skip\`/\`.only\`, weaken assertions/thresholds, mutate read-only check scripts into builders, edit files outside your strict Allowed File Scope, or run \`git push\`. Under strict scope enforcement, Host rejects ANY edit outside \`allowedScope\` — if a missing file is genuinely required, call \`spec_harness_propose_amendment\` with structured \`scopeAdditions[]\` instead of editing out-of-scope directly. If the failure repeats after warm repair, Host will escalate.`,
  ];

  if (worktreePath) {
    lines.push(
      ``,
      `Worktree Directory (integration merge was cleanly rolled back; fix and commit/save inside this worktree): \`${sanitizePromptInline(worktreePath)}\``,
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
    "### Submission Protocol",
    isFlexibleScope
      ? "Fix the root cause(s), run your local verification commands, and call `spec_harness_submit_wave` with a brief fix summary (and `outOfScopeJustifications` for any retained cross-boundary architectural edits)."
      : "Fix the root cause(s) strictly within your Allowed Wave Scope (or propose a scope amendment if an additional file is required), run your local verification commands, and call `spec_harness_submit_wave` with a brief fix summary.",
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
          `WARNING (${run.premiseStrikes} prior Host gate/guard strike(s) on this premise): Do NOT tweak the previous failed hypothesis. Falsify the premise first, inspect all callers/writers of the affected state, rank 3–5 falsifiable hypotheses, and reproduce through a tight red-capable loop before patching.`,
          ``,
        ]
      : run.reviewRound >= 2
        ? [
            `WARNING (Review Round #${run.reviewRound} repeat remediation): Do NOT patch symptoms from the previous round. Step back, verify every caller/writer of the affected state, falsify your earlier assumption, and add a real-seam regression test before submitting.`,
            ``,
          ]
        : []),
    `Fix the root causes of every blocking issue below without introducing hacks, disabled checks, or test skips.`,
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
          `- [${f.id}] (${f.severity}/${f.dimension}) ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}${f.title}\n  Detail: ${f.detail}${f.fix ? `\n  Suggested Fix: ${f.fix}` : ""}${f.disputeStatus === "upheld" ? `\n  Arbitration Ruling (UPHELD — fix required, no further dispute allowed): ${f.arbitrationNote || "Fix required."}` : ""}`,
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
        ? `Nominal Allowed Wave Scope (3-Tier Flexible Scope — declare justified non-protected cross-layer edits in \`outOfScopeJustifications\`): ${wave.allowedScope.join(", ")}`
        : `Allowed Wave Scope (Strict): ${wave.allowedScope.join(", ")}`,
    );
  }

  lines.push(
    "",
    "### Submission Protocol",
    "When all fixes are implemented and verified locally, call `spec_harness_submit_wave` with your remediation summary. Host will re-run Fast Gates, Diff Guard, and independent Review.",
    ...(arbitrationEnabled
      ? [
          "Single-Round Dispute Escape Valve: ONLY if you verify from actual code/tests or Settled Decisions that an open P0/P1 finding (never previously disputed/upheld) is a concrete false positive or intentional design conflict, call `spec_harness_dispute_finding` with exact file:line/test evidence BEFORE mutating code unnecessarily. Max 1 dispute per finding; Host pauses for a single binding ruling.",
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
    `All blocking review findings are resolved. Perform a behavior-preserving simplification pass across the changed code files:`,
    `1. Remove dead code, redundant wrappers, and stale comments that carry no value; prioritize readable, explicit code over line count.`,
    `2. **Never simplify away safety checks**: preserve trust-boundary validation, data-loss protection, security checks, and accessibility affordances.`,
    `3. **Protect Proof Tests**: do NOT delete, weaken, skip, or rewrite the tests added/changed to verify this OpenSpec change.`,
    `4. Do NOT run \`git push\`.`,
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
    `When finished, call \`spec_harness_submit_wave\` with a brief note of simplifications made (or "no changes needed"). Host will proceed to Milestone Gates.`,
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
    ? `- Scope Enforcement Mode: ${scopeEnforcementMode}${scopeEnforcementMode === "strict" ? " (STRICT — Host rejects ANY edit outside allowedScope; NEVER rely on outOfScopeJustifications; call spec_harness_propose_amendment with scopeAdditions[] when a missing file is needed)" : " (3-Tier Flexible Scope — declare justified non-protected cross-layer edits in outOfScopeJustifications)"}`
    : role !== "scope_judge" && run.stage === "plan"
      ? `- Scope Enforcement Mode: ${scopeEnforcementMode}${scopeEnforcementMode === "strict" ? " (STRICT — every wave's allowedScope is hard-enforced by Host with zero outOfScopeJustifications; list all source, test, and caller files explicitly)" : " (3-Tier Flexible Scope — upfront scoping still prevents merge conflicts)"}`
      : null;
  return [
    role === "scope_judge"
      ? `[Spec Harness Managed Thread Context — Per-Slice Scope Judge (STRICT READ-ONLY)]`
      : `[Spec Harness Managed Thread Context]`,
    `- Run ID: ${run.id} | Change: ${run.changeId} | Track: ${run.track} | Stage: ${run.stage}${role ? ` (${role})` : ""} | Status: ${run.status}`,
    scopeEnforcementLine,
    specChangeDir
      ? `- OpenSpec Change Path (${isExternalSpec ? "EXTERNAL, do not create openspec/ in target repo" : "in-repo"}): ${sanitizePromptInline(specChangeDir)}`
      : null,
    wave
      ? `- Active Wave: #${wave.seq} (${wave.waveKey || `w${wave.seq}`}: ${wave.title})${wave.worktreePath ? ` [worktree: ${wave.worktreePath}]` : ""}`
      : null,
    `- Open Blocking Findings (P0/P1): ${openBlockingCount} | Pending Amendments: ${pendingAmendmentsCount} | Pending Clarifications: ${pendingClarificationsCount}`,
    mountedSkillNames.length > 0
      ? `- Mounted Stage Skills: ${mountedSkillNames.map(sanitizePromptInline).join(", ")} (read their SKILL.md paths from the stage prompt before acting)`
      : null,
    role === "scope_judge"
      ? `- Hard Rules: STRICT READ-ONLY (do not modify any file). Evaluate ONLY the declared out-of-scope architectural edits and submit via \`spec_harness_submit_review\`.`
      : `- Hard Rules: Never run \`git push\`. Never add skipped tests or weaken gate thresholds. Report completion strictly through \`spec_harness_*\` tools; Host verifies all checks independently.`,
    builtInPlaybook ? `\n${builtInPlaybook.content}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}
